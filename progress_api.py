# 【說明】progress_api.py：專案進度。目前只剩讀取（里程碑、統計），修改的 API 都已停用。
"""Progress of a project (需求 66–70): milestones with countdowns, stage names of the project's own,
rounds such as 「原型 v2」, a statistics view, and a retrospective when the project is done.

The five stage keys stay the same everywhere (the board, history, showcase); a project only renames
them for display, so the existing API keeps working. Rows live in tables with a project_id column,
so deleting, trashing and restoring a project (project_api.py) takes them along.
"""
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from uuid import uuid4
import json
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from access import resolve
from auth_api import ApiProblem, FixedWindowRateLimiter
from project_models import STAGES, Stage, no_control_characters, single_line

MAX_MILESTONES = 30
Name = Annotated[str, Field(min_length=1, max_length=40), AfterValidator(single_line)]
Label = Annotated[str, Field(min_length=1, max_length=16), AfterValidator(single_line)]
Long = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]

# 需求 67: stage names that fit other kinds of games, offered as presets in the workspace.
STAGE_PRESETS = {
    'video': {'idea': '原型', 'prototype': '垂直切片', 'playtest': 'Alpha', 'production': 'Beta', 'done': '上線'},
    'board': {'idea': '構想', 'prototype': '紙本原型', 'playtest': '盲測', 'production': '美術與印刷', 'done': '出版'},
}


MAX_LINKS = 50
LINK_KINDS = (('drive.google.com', 'drive'), ('docs.google.com', 'drive'), ('figma.com', 'figma'), ('notion.so', 'notion'),
              ('notion.site', 'notion'), ('discord.gg', 'discord'), ('discord.com', 'discord'), ('github.com', 'git'),
              ('gitlab.com', 'git'), ('bitbucket.org', 'git'), ('itch.io', 'itch'), ('miro.com', 'miro'), ('trello.com', 'trello'))


# 【說明】外部連結（這個功能已停用）。
class LinkInput(BaseModel):
    """需求 99: one place for the project's outside links (Google Drive, Figma, Notion, Discord…)."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    label: Annotated[str, Field(min_length=1, max_length=40), AfterValidator(single_line)]
    url: Annotated[str, Field(min_length=8, max_length=500, pattern=r'^https?://[^\s<>"]+$')]


# 【說明】從網址判斷是哪個服務（這個功能已停用）。
def link_kind(url):
    host = url.split('/')[2].lower().split(':')[0] if url.count('/') >= 2 else ''
    for domain, kind in LINK_KINDS:
        if host == domain or host.endswith('.' + domain):
            return kind
    return 'link'


# 【說明】里程碑的欄位（修改功能已停用）。
class MilestoneInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Name
    due_date: date
    done: bool = False


# 【說明】修改里程碑的欄位（已停用）。
class MilestoneUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Name | None = None
    due_date: date | None = None
    done: bool | None = None

    # 【說明】至少要改一個欄位。
    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True)
        if not changes or any(value is None for value in changes.values()):
            raise ValueError('send at least one field, none of them null')
        return self


# 【說明】自訂階段名稱（已停用）。
class StageNames(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    labels: dict[Stage, Label] = Field(default_factory=dict)


# 【說明】階段的輪數（已停用）。
class RoundInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    stage: Stage


# 【說明】專案回顧（已停用）。
class RetroInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    good: Long = ''
    improve: Long = ''
    notes: Long = ''
    publish: bool = False   # also post the release notes as a public development-log entry


# 【說明】現在的時間文字。
def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


# 【說明】建立里程碑、連結、進度的表；已經有就跳過。
def ensure_progress_tables(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS project_milestones (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            due_date TEXT NOT NULL,
            done_at TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS project_milestones_by_project ON project_milestones(project_id, due_date);
        CREATE TABLE IF NOT EXISTS project_links (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            label TEXT NOT NULL,
            url TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_progress (
            project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
            stage_labels_json TEXT NOT NULL DEFAULT '{}',
            rounds_json TEXT NOT NULL DEFAULT '{}',
            retro_json TEXT
        );
    ''')


# 【說明】讀取自訂的階段名稱、輪數和回顧；沒有就給空的。
def progress_row(db, project_id):
    row = db.execute('SELECT * FROM project_progress WHERE project_id = ?', (project_id,)).fetchone()
    if not row:
        return {'labels': {}, 'rounds': {}, 'retro': None}
    return {'labels': json.loads(row['stage_labels_json'] or '{}'), 'rounds': json.loads(row['rounds_json'] or '{}'),
            'retro': json.loads(row['retro_json']) if row['retro_json'] else None}


# 【說明】儲存上面那些資料。
def save_progress(db, project_id, data):
    db.execute('''INSERT INTO project_progress (project_id, stage_labels_json, rounds_json, retro_json) VALUES (?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET stage_labels_json = excluded.stage_labels_json,
            rounds_json = excluded.rounds_json, retro_json = excluded.retro_json''',
               (project_id, json.dumps(data['labels'], ensure_ascii=False), json.dumps(data['rounds']),
                json.dumps(data['retro'], ensure_ascii=False) if data['retro'] else None))


# 【說明】這個專案使用的階段名稱，沒有自訂就用預設。
def stage_labels(db, project_id):
    """Each stage key with this project's name for it (used by the export and the showcase)."""
    try:
        labels = progress_row(db, project_id)['labels']
    except sqlite3.OperationalError:
        labels = {}
    return {key: labels.get(key) or name for key, name in STAGES.items()}


# 【說明】整理一個里程碑，並算出還剩幾天。
def milestone(row):
    item = dict(row)
    item.pop('project_id', None)
    item['done'] = bool(item.pop('done_at'))
    item['days_left'] = (date.fromisoformat(item['due_date']) - date.today()).days
    return item


# 【說明】算出某一天所屬那一週的星期一。
def week_start(day):
    return day - timedelta(days=day.weekday())


# 【說明】統計：最近 8 週每週完成幾個任務、每個階段待了幾天、任務總數與逾期數。
def project_stats(db, project_id, stage, created_at):
    """需求 69: tasks finished per week (last 8 weeks), days spent in each stage, and task totals."""
    today = date.today()
    weeks = [week_start(today) - timedelta(weeks=offset) for offset in range(7, -1, -1)]
    done_per_week = {week.isoformat(): 0 for week in weeks}
    for row in db.execute('''SELECT created_at FROM task_events WHERE project_id = ? AND kind = 'status'
            AND detail LIKE '%→ done' ''', (project_id,)):
        try:
            day = datetime.fromisoformat(row['created_at']).date()
        except ValueError:
            continue
        key = week_start(day).isoformat()
        if key in done_per_week:
            done_per_week[key] += 1
    # Days in each stage: from the history of switches, the current stage counted until today.
    days = {key: 0 for key in STAGES}
    switches = [dict(row) for row in db.execute('''SELECT from_stage, to_stage, changed_at FROM project_stage_history
        WHERE project_id = ? ORDER BY changed_at, id''', (project_id,))]
    try:
        cursor = datetime.fromisoformat(created_at)
    except (TypeError, ValueError):
        cursor = None
    current = switches[0]['from_stage'] if switches and switches[0]['from_stage'] in days else stage
    # 照時間順序走過每次切換，把中間的天數加到當時的階段。
    for switch in switches:
        try:
            when = datetime.fromisoformat(switch['changed_at'])
        except ValueError:
            continue
        if cursor and current in days:
            days[current] += max(0, (when - cursor).days)
        cursor, current = when, switch['to_stage']
    if cursor and current in days:
        days[current] += max(0, (datetime.now(cursor.tzinfo or timezone.utc) - cursor).days)
    tasks = [dict(row) for row in db.execute(
        'SELECT status, stage, due_date, archived_at FROM project_tasks WHERE project_id = ?', (project_id,))]
    by_stage = {key: {'total': 0, 'done': 0} for key in STAGES}
    overdue = 0
    for task in tasks:
        bucket = by_stage.get(task['stage'] or stage)
        if bucket is not None:
            bucket['total'] += 1
            bucket['done'] += task['status'] == 'done'
        if task['status'] != 'done' and task['due_date'] and task['due_date'] < today.isoformat():
            overdue += 1
    return {'done_per_week': [{'week': key, 'done': value} for key, value in done_per_week.items()],
            'stage_days': days, 'tasks_by_stage': by_stage,
            'totals': {'tasks': len(tasks), 'done': sum(task['status'] == 'done' for task in tasks), 'overdue': overdue}}


# 【說明】組裝進度的 API。
def create_progress_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(prefix='/api/projects/{project_id}', tags=['Project progress'])

    # 【說明】開資料庫；第一次使用時順便建表。
    @contextmanager
    def database():
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys = ON')
        try:
            with connection:
                ensure_progress_tables(connection)
                yield connection
        finally:
            connection.close()

    # 【說明】讀取：要登入。
    def reader(request):
        return auth.owner_key(auth.require_session(request).user_id)

    # 【說明】修改：要登入、CSRF、限制次數。
    def writer(request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        retry_after = rate_limiter.retry_after(request, f'progress-write:{key}', limit=60)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        return key

    # 【說明】確認權限後，讀出專案的名稱、階段、建立時間。
    def own_project(db, project_id, key):
        resolve(db, project_id, key)   # owner or teammate (需求 102); viewers only read
        return db.execute('SELECT id, name, stage, created_at FROM projects WHERE id = ?', (project_id,)).fetchone()

    # 【說明】這個專案的里程碑，依日期排序。
    def milestones(db, project_id):
        return [milestone(row) for row in db.execute(
            'SELECT * FROM project_milestones WHERE project_id = ? ORDER BY due_date, created_at', (project_id,))]

    # 【說明】把里程碑、階段名稱和統計組成一份回應。
    def summary(db, project):
        data = progress_row(db, project['id'])
        return {'milestones': milestones(db, project['id']), 'stage_labels': data['labels'],
                'rounds': data['rounds'], 'retro': data['retro'], 'presets': STAGE_PRESETS,
                'stats': project_stats(db, project['id'], project['stage'], project['created_at'])}

    # 【說明】GET progress：前端 project-detail.js 的 loadProgress() 呼叫。
    @router.get('/progress')
    def get_progress(project_id: str, request: Request):
        key = reader(request)
        with database() as db:
            return summary(db, own_project(db, project_id, key))

    # 【停用】階段名稱、輪次、回顧：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.put('/progress/stage-names')
    # def put_stage_names(project_id: str, body: StageNames, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         project = own_project(db, project_id, key)
    #         data = progress_row(db, project_id)
    #         data['labels'] = {stage: label for stage, label in body.labels.items() if label != STAGES[stage]}
    #         save_progress(db, project_id, data)
    #         return summary(db, project)

    # @router.post('/progress/rounds')
    # def next_round(project_id: str, body: RoundInput, request: Request):
    #     """需求 68: start another round of a stage, e.g. 「原型 v2」 or 「試玩第 3 輪」."""
    #     key = writer(request)
    #     with database() as db:
    #         project = own_project(db, project_id, key)
    #         data = progress_row(db, project_id)
    #         data['rounds'][body.stage] = min(99, int(data['rounds'].get(body.stage, 1)) + 1)
    #         save_progress(db, project_id, data)
    #         return summary(db, project)

    # @router.put('/progress/retro')
    # def put_retro(project_id: str, body: RetroInput, request: Request):
    #     """需求 70: what went well, what to improve and the release notes, written when the project is done."""
    #     key = writer(request)
    #     with database() as db:
    #         project = own_project(db, project_id, key)
    #         data = progress_row(db, project_id)
    #         stamp = now_iso()
    #         data['retro'] = {'good': body.good, 'improve': body.improve, 'notes': body.notes, 'updated_at': stamp}
    #         save_progress(db, project_id, data)
    #         if body.publish and body.notes:
    #             db.execute('''CREATE TABLE IF NOT EXISTS project_devlogs (
    #                 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    #                 stage TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
    #                 is_public INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)''')
    #             db.execute('''INSERT INTO project_devlogs (id, project_id, stage, title, text, is_public, created_at, updated_at)
    #                 VALUES (?, ?, ?, ?, ?, 1, ?, ?)''',
    #                        (uuid4().hex, project_id, project['stage'], f'{project["name"][:60]} 發佈說明',
    #                         body.notes[:4000], stamp, stamp))
    #         return summary(db, project)
    # 【停用結束】階段名稱、輪次、回顧

    # 【停用】外部連結（檔案與連結）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # def links(db, project_id):
    #     return [{**dict(row), 'kind': link_kind(row['url'])} for row in db.execute(
    #         'SELECT id, label, url, created_at FROM project_links WHERE project_id = ? ORDER BY created_at', (project_id,))]

    # @router.get('/links')
    # def list_links(project_id: str, request: Request):
    #     key = reader(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         return {'items': links(db, project_id)}

    # @router.post('/links', status_code=201)
    # def add_link(project_id: str, body: LinkInput, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         if db.execute('SELECT COUNT(*) FROM project_links WHERE project_id = ?', (project_id,)).fetchone()[0] >= MAX_LINKS:
    #             raise HTTPException(409, f'一個專案最多 {MAX_LINKS} 個連結。')
    #         link_id = uuid4().hex
    #         db.execute('INSERT INTO project_links (id, project_id, label, url, created_at) VALUES (?, ?, ?, ?, ?)',
    #                    (link_id, project_id, body.label, body.url, now_iso()))
    #         return next(item for item in links(db, project_id) if item['id'] == link_id)

    # @router.delete('/links/{link_id}')
    # def delete_link(project_id: str, link_id: str, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         if not db.execute('DELETE FROM project_links WHERE project_id = ? AND id = ?', (project_id, link_id)).rowcount:
    #             raise HTTPException(404, '找不到這個連結。')
    #         return {'id': link_id, 'deleted': True}
    # 【停用結束】外部連結（檔案與連結）

    # 【停用】里程碑：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.post('/milestones', status_code=201)
    # def create_milestone(project_id: str, body: MilestoneInput, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         if db.execute('SELECT COUNT(*) FROM project_milestones WHERE project_id = ?', (project_id,)).fetchone()[0] >= MAX_MILESTONES:
    #             raise HTTPException(409, f'一個專案最多 {MAX_MILESTONES} 個里程碑。')
    #         item_id = uuid4().hex
    #         db.execute('INSERT INTO project_milestones (id, project_id, name, due_date, done_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    #                    (item_id, project_id, body.name, body.due_date.isoformat(), now_iso() if body.done else None, now_iso()))
    #         return milestone(db.execute('SELECT * FROM project_milestones WHERE id = ?', (item_id,)).fetchone())

    # @router.patch('/milestones/{milestone_id}')
    # def update_milestone(project_id: str, milestone_id: str, body: MilestoneUpdate, request: Request):
    #     key = writer(request)
    #     changes = body.model_dump(exclude_unset=True)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         row = db.execute('SELECT * FROM project_milestones WHERE project_id = ? AND id = ?', (project_id, milestone_id)).fetchone()
    #         if not row:
    #             raise HTTPException(404, '找不到這個里程碑。')
    #         values = {'name': changes.get('name', row['name']),
    #                   'due_date': changes['due_date'].isoformat() if 'due_date' in changes else row['due_date'],
    #                   'done_at': (row['done_at'] or now_iso()) if changes.get('done', bool(row['done_at'])) else None}
    #         db.execute('UPDATE project_milestones SET name = ?, due_date = ?, done_at = ? WHERE id = ?',
    #                    (values['name'], values['due_date'], values['done_at'], milestone_id))
    #         return milestone(db.execute('SELECT * FROM project_milestones WHERE id = ?', (milestone_id,)).fetchone())

    # @router.delete('/milestones/{milestone_id}')
    # def delete_milestone(project_id: str, milestone_id: str, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         if not db.execute('DELETE FROM project_milestones WHERE project_id = ? AND id = ?', (project_id, milestone_id)).rowcount:
    #             raise HTTPException(404, '找不到這個里程碑。')
    #         return {'id': milestone_id, 'deleted': True}
    # 【停用結束】里程碑

    return router
