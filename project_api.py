"""Design projects: the studio's server-side data (replaces the W05/W06 card-trading demo).

Projects are private by default. When the owner publishes one, its name, genre, stage, last update and
one-line tagline appear on the owner's showcase (showcase_api.py) and, unless the owner is a demo identity,
on the W07 overview. Creating, editing and deleting need a login session plus the W10 CSRF token, and a
project's summary is visible only to its owner. The five stages switch freely (stage history is kept);
the former per-stage completion criteria were removed.

Invited teammates (access.py, 需求 102) work on a project through the same routes: an editor writes as the
owner, a viewer only reads. Renaming, publishing and deleting stay with the owner.

project_models.py has the request bodies, project_schema.py the tables, project_store.py the queries.
"""
# 【說明】這個檔案放專案、GDD、任務的 API。結構分三層：
#   1. ProjectAccess：檢查登入與權限
#   2. add_xxx_routes()：把同一類的 API 放在一起（workspace、project、task…）
#   3. create_project_router()：在檔案最下面，把它們組成一個 router，交給 server.py
# 每個 API 的順序幾乎都一樣：檢查身分 → 開資料庫 → 檢查資料 → 執行 SQL → return
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Annotated
import json
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from access import resolve, shared_project_ids, team_of
from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_models import (INFO_FIELDS, PUBLICATION_FIELDS, ProjectInput, ProjectUpdate, StageChange, TaskCreate,
                            TaskDelete, TaskImport, TaskUpdate, WorkspaceInput, no_control_characters)
from project_schema import init_project_database
from project_store import (TRASH_DAYS, add_stage_history, check_new_task, delete_project_rows, info_of, insert_task,
                           log_event, next_due, one_task, own_project, project_row, publication_of, purge_trash,
                           remove_files, replace_tasks, require_version, save_info, save_publication, save_task_changes,
                           snapshot_project, task_rows, touch_project, uploads_dir)

# 每個帳號最多 50 個專案。
MAX_PROJECTS = 50  # per account: keeps one visitor from flooding the shared overview
# 需求 14: what a new project can start with, by genre (the GDD prompts are placeholders to overwrite).
# 建立專案時勾選「套用範本」，會依類型放進這些 GDD 提示和任務。
TEMPLATES = {
    'card': {'gdd': {'gameplay': '回合流程：抽牌 → 出牌 → 結算 → 棄牌。', 'mechanics': '卡牌類型：\n資源：\n勝利條件：'},
             'tasks': [('列出卡牌清單（名稱、費用、效果）', 'prototype'), ('寫一版最短的回合流程', 'prototype'),
                       ('印出 30 張測試卡', 'prototype'), ('第一次自己試玩', 'playtest')]},
    'board': {'gdd': {'gameplay': '一局怎麼開始、每回合做什麼、怎麼結束。', 'mechanics': '版圖：\n配件清單：\n勝利條件：'},
              'tasks': [('畫出版圖草圖', 'prototype'), ('列出配件清單（數量、尺寸）', 'prototype'),
                        ('寫一版規則書草稿', 'prototype'), ('約 3 位朋友試玩', 'playtest')]},
    'video': {'gdd': {'gameplay': '核心循環：玩家每 30 秒在做什麼？', 'mechanics': '操作方式：\n關卡結構：\n失敗與重來：'},
              'tasks': [('做出可以操作的角色', 'prototype'), ('完成第一個關卡的白盒', 'prototype'),
                        ('列出需要的美術與音效', 'production'), ('找 3 位玩家試玩第一關', 'playtest')]},
}


# 【說明】把「檢查登入、權限」集中在一個 class，每個 API 只要呼叫一行。
class ProjectAccess:
    """Turns a request into the signed-in owner's key: 401 without login, 403 without the CSRF token."""

    # __init__：建立物件時自動執行，把需要的東西存進 self，其他方法就能用 self.xxx 取得。
    def __init__(self, auth, database_path=None):
        self.auth = auth
        self.database_path = database_path
        self.rate_limiter = FixedWindowRateLimiter()

    # 讀取用：只要登入就好。回傳 owner_key（使用者 ID 的雜湊），代表「我是誰」。
    def reader(self, request):
        return self.auth.owner_key(self.auth.require_session(request).user_id)

    # 檢查我對「這個專案」有沒有權限：陌生人回 404，只能檢視的人想修改回 403。
    def acting(self, project_id, key, write=False):
        """The owner's key when this account may read (or, with write, change) the project: owner or teammate."""
        with open_database(self.database_path) as db:
            return resolve(db, project_id, key, write=write)

    # 寫入用：除了登入，還要 CSRF Token 正確，而且不能太頻繁。
    # [0] 是取回傳值的第一個，因為 publisher() 一次回傳兩個值。
    def writer(self, request):
        return self.publisher(request)[0]

    # 【說明】和 writer 一樣檢查登入、CSRF、次數，另外多回傳「是不是正式帳號」。
    def publisher(self, request):
        """Like writer(), plus whether this account's public projects may be listed (demo identities are not)."""
        session = self.auth.require_session(request, csrf=True)
        key = self.auth.owner_key(session.user_id)
        # 每個帳號每分鐘最多寫入 60 次，超過回 429。
        self.rate_limiter.enforce(request, f'project-write:{key}', limit=60)
        return key, session.provider != 'demo'


# 【說明】刪除帳號時要做的清理。它回傳一個函式，交給 auth 之後再執行。
def account_cleanup(uploads):
    """Account deletion (PDPA) and expired demo identities both remove the owner's projects, their trash and
    the account's places in other people's teams."""
    # 【說明】刪掉這個人的 GDD、檔案、垃圾桶、專案，以及他在別人團隊裡的位置。
    def remove_account_data(db, key):
        db.execute('DELETE FROM project_workspaces WHERE owner_key = ?', (key,))
        project_ids = [row['id'] for row in db.execute('SELECT id FROM projects WHERE owner_key = ?', (key,)).fetchall()]
        remove_files(db, uploads, 'SELECT id FROM project_files WHERE owner_key = ?', (key,))
        purge_trash(db, uploads, 'owner_key = ?', (key,))
        for project_id in project_ids:
            delete_project_rows(db, project_id)
        for table in ('project_members', 'project_presence', 'project_mentions'):
            db.execute(f'DELETE FROM {table} WHERE member_key = ?', (key,))
    return remove_account_data


# 【說明】保留 GDD 的舊版本：每 10 分鐘最多一份、最多 50 份（畫面上的版本紀錄已停用）。
def keep_revision(db, project_id, stamp, data):
    """需求 39: keep a GDD version at most every 10 minutes (the newest 50), so older text can come back."""
    text = json.dumps(data, ensure_ascii=False)
    last = db.execute('SELECT saved_at FROM workspace_revisions WHERE project_id = ? ORDER BY id DESC LIMIT 1',
                      (project_id,)).fetchone()
    if not last or datetime.fromisoformat(stamp) - datetime.fromisoformat(last['saved_at']) >= timedelta(minutes=10):
        db.execute('INSERT INTO workspace_revisions (project_id, saved_at, data_json) VALUES (?, ?, ?)', (project_id, stamp, text))
        db.execute('''DELETE FROM workspace_revisions WHERE project_id = ? AND id NOT IN
            (SELECT id FROM workspace_revisions WHERE project_id = ? ORDER BY id DESC LIMIT 50)''', (project_id, project_id))
    else:
        db.execute('''UPDATE workspace_revisions SET data_json = ? WHERE id =
            (SELECT id FROM workspace_revisions WHERE project_id = ? ORDER BY id DESC LIMIT 1)''', (text, project_id))


# 【說明】GDD（想法與規則）的 API。
# 為什麼 API 函式寫在另一個函式裡面？因為裡面的函式可以直接使用外層的 router、database、access。
def add_workspace_routes(router, database, access):
    # @router.get(網址)：裝飾器，把下面的函式登記成 API。{project_id} 會變成函式的參數。
    @router.get('/{project_id}/workspace')
    def get_workspace(project_id: str, request: Request):
        key = access.acting(project_id, access.reader(request))
        # with … as db：打開資料庫並取名為 db，離開這段縮排時自動存檔、關閉。
        with database() as db:
            project_row(db, project_id, key)
            # fetchone() 取一筆，沒有就是 None；fetchall() 會取全部。
            row = db.execute('SELECT data_json, updated_at FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                             (project_id, key)).fetchone()
            tasks = task_rows(db, project_id)
        if row:
            # 資料庫存的是文字，json.loads 轉回 dict；** 是把它展開，放進新的 dict。
            return {**json.loads(row['data_json']), 'tasks': tasks, 'updated_at': row['updated_at']}
        return {**WorkspaceInput().model_dump(exclude={'tasks', 'updated_at'}), 'tasks': tasks, 'updated_at': None}

    # 【停用】GDD 版本紀錄：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/{project_id}/workspace/revisions')
    # def list_revisions(project_id: str, request: Request):
    #     key = access.acting(project_id, access.reader(request))
    #     with database() as db:
    #         project_row(db, project_id, key)
    #         rows = db.execute('''SELECT id, saved_at, length(data_json) AS size FROM workspace_revisions
    #             WHERE project_id = ? ORDER BY id DESC''', (project_id,)).fetchall()
    #     return {'items': [dict(row) for row in rows]}

    # @router.get('/{project_id}/workspace/revisions/{revision_id}')
    # def read_revision(project_id: str, revision_id: int, request: Request):
    #     key = access.acting(project_id, access.reader(request))
    #     with database() as db:
    #         project_row(db, project_id, key)
    #         row = db.execute('SELECT id, saved_at, data_json FROM workspace_revisions WHERE project_id = ? AND id = ?',
    #                          (project_id, revision_id)).fetchone()
    #     if not row:
    #         raise HTTPException(404, '找不到這個版本。')
    #     return {'id': row['id'], 'saved_at': row['saved_at'], **json.loads(row['data_json'])}
    # 【停用結束】GDD 版本紀錄

    # 【說明】儲存 GDD。前端停止打字 0.8 秒後會自動呼叫這裡。PUT 是「整份取代」。
    @router.put('/{project_id}/workspace')
    def save_workspace(project_id: str, body: WorkspaceInput, request: Request):
        key = access.acting(project_id, access.writer(request), write=True)
        with database() as db:
            project = project_row(db, project_id, key)
            existing = db.execute('SELECT updated_at FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                                  (project_id, key)).fetchone()
            current_version = existing['updated_at'] if existing else None
            # 版本不同代表別的分頁先存了，回 409，不覆蓋別人的內容。
            if body.updated_at != current_version:
                raise HTTPException(409, '工作區已在其他分頁更新，請重新載入最新內容後再編輯。')
            stamp = now_iso(current_version)
            data = body.model_dump(exclude={'tasks', 'updated_at'}, exclude_none=True)
            # 第一次存就 INSERT；已經有資料（ON CONFLICT）就改成 UPDATE。
            changed = db.execute('''INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(project_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
                WHERE project_workspaces.owner_key = excluded.owner_key AND project_workspaces.updated_at IS ?''',
                (project_id, key, json.dumps(data, ensure_ascii=False), stamp, current_version)).rowcount
            if not changed:
                raise HTTPException(409, '工作區已在其他分頁更新，請重新載入最新內容後再編輯。')
            # 順便保留舊版本，最多每 10 分鐘一份。
            keep_revision(db, project_id, stamp, data)
            if body.tasks is not None:
                replace_tasks(db, project_id, body.tasks, project['stage'], stamp)
            tasks = task_rows(db, project_id)
        return {**data, 'tasks': tasks, 'updated_at': stamp}


# 【說明】依遊戲類型放進 GDD 提示和第一批任務。
def add_template(db, project_id, key, genre, stamp):
    """需求 14: the genre's GDD prompts and first tasks."""
    template = TEMPLATES[genre]
    db.execute('INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at) VALUES (?, ?, ?, ?)',
               (project_id, key, json.dumps({'idea': '', 'gdd': {field: template['gdd'].get(field, '')
                for field in ('premise', 'world', 'gameplay', 'mechanics', 'audience')},
                'repository_url': '', 'branch': 'main'}, ensure_ascii=False), stamp))
    for title, stage in template['tasks']:
        db.execute('''INSERT INTO project_tasks (project_id, id, title, status, stage, created_at, updated_at)
            VALUES (?, ?, ?, 'todo', ?, ?, ?)''', (project_id, uuid4().hex, title, stage, stamp, stamp))


# 【說明】封面必須是這個專案的圖片；最少人數不能大於最多人數。
def check_info(db, project_id, info):
    """The cover must be one of this project's pictures; at least as many players as at most."""
    if info.get('cover_file_id') and not db.execute('''SELECT 1 FROM project_files WHERE id = ? AND project_id = ?
            AND mime LIKE 'image/%' ''', (info['cover_file_id'], project_id)).fetchone():
        raise HTTPException(422, '封面要用這個專案裡的圖片。')
    merged = {**info_of(db, project_id), **info}
    if merged['players_min'] and merged['players_max'] and merged['players_min'] > merged['players_max']:
        raise HTTPException(422, '最少人數不能大於最多人數。')


# 【說明】專案的新增（POST）、修改（PATCH）、刪除（DELETE）。
def add_project_routes(router, database, access, uploads):
    # 路徑是空的，因為前面的 /api/projects 寫在檔案下方的 APIRouter(prefix=…)。201 代表「新增成功」。
    @router.post('', status_code=201)
    def create_project(body: ProjectInput, request: Request):
        # 一次接收兩個回傳值：key 是「我是誰」，listed 是「能不能列在公開清單」。
        key, listed = access.publisher(request)
        stamp = now_iso()
        # 簡介與階段的欄位已停用：新專案固定為空白簡介、第一個階段（idea）。
        # uuid4() 產生隨機編號，別人猜不到；**body.model_dump() 是把前端送來的欄位展開放進來。
        item = {'id': str(uuid4()), 'summary': '', 'stage': 'idea', **body.model_dump(), 'owner_key': key, 'created_at': stamp, 'updated_at': stamp}
        with database() as db:
            # 先數我有幾個專案，達到 50 個就不能再新增。
            count = db.execute('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,)).fetchone()[0]
            if count >= MAX_PROJECTS:
                # raise：立刻停止這個函式，把狀態碼和訊息回給前端。f'…{變數}…' 可以把變數放進文字。
                raise HTTPException(409, f'每個帳號最多 {MAX_PROJECTS} 個專案，請先刪除不需要的專案。')
            # 三個引號 ''' 可以換行寫長文字。:name 會從後面的 item 取出同名的值。
            db.execute('''INSERT INTO projects (id, name, genre, stage, summary, owner_key, created_at, updated_at)
                VALUES (:id, :name, :genre, :stage, :summary, :owner_key, :created_at, :updated_at)''', item)
            save_publication(db, item['id'], {'is_public': False, 'tagline': ''}, listed)  # 【停用】公開專案：原本是 body.is_public、body.tagline
            save_info(db, item['id'], {field: getattr(body, field) for field in INFO_FIELDS if field in type(body).model_fields})
            if body.template:
                add_template(db, item['id'], key, body.genre, stamp)
            info = info_of(db, item['id'])
        for field in ('template', *INFO_FIELDS):
            item.pop(field, None)
        return own_project(item, None, info) | {'is_public': False, 'tagline': ''}

    # 【說明】修改專案。PATCH 是「只改有送來的欄位」。
    @router.patch('/{project_id}')
    def update_project(project_id: str, body: ProjectUpdate, request: Request):
        key, listed = access.publisher(request)
        # exclude_unset=True：只留下前端有送的欄位，沒送的不會被蓋掉。
        changes = body.model_dump(exclude_unset=True, exclude={'updated_at', 'reason'})
        publication = {field: changes.pop(field) for field in PUBLICATION_FIELDS if field in changes}
        info = {field: changes.pop(field) for field in INFO_FIELDS if field in changes}
        with database() as db:
            current = project_row(db, project_id, key)
            if info:
                check_info(db, project_id, info)
                save_info(db, project_id, info)
            if changes:
                stage_changed = 'stage' in changes and changes['stage'] != current['stage']
                if stage_changed:
                    require_version(current, body.updated_at)  # stages switch freely; only the version is checked
                # Column names come from the validated model, never from the request text.
                assignments = ', '.join(f'{column} = :{column}' for column in changes)
                stamp = now_iso(current['updated_at'])
                version_clause = ' AND updated_at = :expected' if stage_changed else ''
                updated = db.execute(
                    f'UPDATE projects SET {assignments}, updated_at = :updated_at WHERE id = :id AND owner_key = :key{version_clause}',
                    {**changes, 'updated_at': stamp, 'id': project_id, 'key': key,
                     **({'expected': body.updated_at} if stage_changed else {})})
                if stage_changed:
                    if updated.rowcount != 1:
                        raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')
                    add_stage_history(db, project_id, current['stage'], changes['stage'], stamp, body.reason.strip())
            if publication:
                save_publication(db, project_id, publication, listed)
            row = db.execute('SELECT * FROM projects WHERE id = ?', (project_id,)).fetchone()
            visibility = publication_of(db, project_id)
            facts = info_of(db, project_id)
        return own_project(row, visibility, facts)

    # 【說明】刪除專案。先把整個專案複製到垃圾桶（project_trash），再刪除，所以 30 天內可以救回。
    @router.delete('/{project_id}')
    def delete_project(project_id: str, request: Request):
        key = access.writer(request)
        with database() as db:
            owned = db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
            if not owned:
                raise HTTPException(404, '找不到你的這個專案，請重新載入。')
            # 需求 20: the project goes to the trash for 30 days. The snapshot keeps every row; the attachment
            # files stay on disk until the trash is emptied (project_tools_api.py restores or purges it).
            snapshot = snapshot_project(db, project_id)
            db.execute('INSERT OR REPLACE INTO project_trash (id, owner_key, name, deleted_at, data_json) VALUES (?, ?, ?, ?, ?)',
                       (project_id, key, snapshot['projects'][0]['name'], now_iso(),
                        json.dumps(snapshot, ensure_ascii=False)))
            delete_project_rows(db, project_id)
        return {'id': project_id, 'deleted': True, 'in_trash': True, 'trash_days': TRASH_DAYS}


# 【說明】階段的 API，現在只剩讀取。
def add_stage_routes(router, database, access):
    # 【說明】GET workflow：回傳目前階段和 updated_at。前端用這個時間當作任務的版本。
    @router.get('/{project_id}/workflow')
    def get_workflow(project_id: str, request: Request):
        key = access.acting(project_id, access.reader(request))
        with database() as db:
            project = project_row(db, project_id, key)
            history = [dict(row) for row in db.execute('''SELECT from_stage, to_stage, changed_at, reason
                FROM project_stage_history WHERE project_id = ? ORDER BY id DESC LIMIT 50''', (project_id,))]
            return {'stage': project['stage'], 'updated_at': project['updated_at'], 'history': history}

    # 【停用】切換階段：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.patch('/{project_id}/stage')
    # def change_stage(project_id: str, body: StageChange, request: Request):
    #     key = access.acting(project_id, access.writer(request), write=True)
    #     with database() as db:
    #         project = project_row(db, project_id, key)
    #         require_version(project, body.updated_at)
    #         if body.stage == project['stage']:
    #             return {'stage': project['stage'], 'updated_at': project['updated_at']}
    #         stamp = now_iso(project['updated_at'])
    #         touch_project(db, project_id, key, body.updated_at, stamp)
    #         db.execute('UPDATE projects SET stage = ? WHERE id = ? AND owner_key = ?',
    #                    (body.stage, project_id, key))
    #         add_stage_history(db, project_id, project['stage'], body.stage, stamp, body.reason)
    #     return {'stage': body.stage, 'updated_at': stamp}
    # 【停用結束】切換階段


# 【說明】比較修改前後，有變的欄位各記一筆紀錄。
def log_task_changes(db, project_id, task_id, before, changes):
    """需求 60: record moves, renames and archiving in the task's history."""
    for field, kind in (('status', 'status'), ('column_id', 'column'), ('stage', 'stage'), ('title', 'title')):
        if field in changes and changes[field] != before[field]:
            log_event(db, project_id, task_id, kind, f'{before[field] or ""} → {changes[field]}')
    if 'archived_at' in changes and bool(changes['archived_at']) != bool(before['archived_at']):
        log_event(db, project_id, task_id, 'archived' if changes['archived_at'] else 'unarchived')


# 【說明】完成重複任務時，自動建立下一次的任務。
def repeat_task(db, project_id, task_id, before, changes, stamp):
    """需求 59: a repeating task, once done, comes back as a new to-do with the next date."""
    if not (changes.get('status') == 'done' and before['status'] != 'done' and before['recurrence']
            and (changes.get('due_date') or before['due_date'])):
        return None
    new_id = uuid4().hex
    due = next_due(changes.get('due_date') or before['due_date'], before['recurrence'])
    checklist = [{**item, 'done': False} for item in json.loads(before['checklist_json'] or '[]')]
    db.execute('''INSERT INTO project_tasks (project_id, id, title, status, stage, due_date, description,
            links_json, checklist_json, labels_json, priority, assignee, estimate_minutes, recurrence,
            refs_json, created_at, updated_at)
        SELECT project_id, ?, title, 'todo', stage, ?, description, links_json, ?, labels_json, priority,
            assignee, estimate_minutes, recurrence, refs_json, ?, ? FROM project_tasks WHERE project_id = ? AND id = ?''',
               (new_id, due, json.dumps(checklist, ensure_ascii=False), stamp, stamp, project_id, task_id))
    db.execute("UPDATE project_tasks SET recurrence = '' WHERE project_id = ? AND id = ?", (project_id, task_id))
    log_event(db, project_id, new_id, 'created', f'重複任務：{before["title"]}')
    return one_task(db, project_id, new_id)


# 【說明】任務留言的格式（留言功能已停用）。
class CommentInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    text: Annotated[str, Field(min_length=1, max_length=1000), AfterValidator(no_control_characters)]


# 【說明】確認任務存在，不存在就回 404。
def task_exists(db, project_id, task_id):
    if not db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?', (project_id, task_id)).fetchone():
        raise HTTPException(404, '找不到這個待辦事項。')


# 【說明】留言裡有「@名字」就通知那個人（團隊功能已停用）。
def notify_mentions(db, project_id, task_id, text, author, own_key, key_of):
    """需求 104: 「@名字」 in a comment tells that teammate (or the owner) in their notifications."""
    if '@' not in text:
        return
    for person in team_of(db, project_id, key_of):
        if person['name'] and f"@{person['name']}" in text and person['key'] != own_key:
            db.execute('''INSERT INTO project_mentions (id, project_id, task_id, member_key, author, text, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)''', (uuid4().hex, project_id, task_id, person['key'], author, text[:200], now_iso()))


# 【停用】任務留言與活動紀錄：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
# def add_comment_routes(router, database, access):
#     """需求 60、104、105: comments on a task (viewers may comment too) and its history."""
#     auth = access.auth

#     @router.get('/{project_id}/tasks/{task_id}/activity')
#     def task_activity(project_id: str, task_id: str, request: Request):
#         key = access.acting(project_id, access.reader(request))
#         with database() as db:
#             project_row(db, project_id, key)
#             task_exists(db, project_id, task_id)
#             comments = [dict(row) for row in db.execute('''SELECT id, author, text, created_at FROM task_comments
#                 WHERE project_id = ? AND task_id = ? ORDER BY created_at''', (project_id, task_id))]
#             events = [dict(row) for row in db.execute('''SELECT kind, detail, created_at, actor FROM task_events
#                 WHERE project_id = ? AND task_id = ? ORDER BY id''', (project_id, task_id))]
#         return {'comments': comments, 'events': events}

#     @router.post('/{project_id}/tasks/{task_id}/comments', status_code=201)
#     def add_comment(project_id: str, task_id: str, body: CommentInput, request: Request):
#         session = auth.require_session(request, csrf=True)
#         own_key = auth.owner_key(session.user_id)
#         access.rate_limiter.enforce(request, f'project-write:{own_key}', limit=60)
#         key = access.acting(project_id, own_key)   # reading is enough to comment
#         with database() as db:
#             project_row(db, project_id, key)
#             task_exists(db, project_id, task_id)
#             if db.execute('SELECT COUNT(*) FROM task_comments WHERE project_id = ? AND task_id = ?',
#                           (project_id, task_id)).fetchone()[0] >= 200:
#                 raise HTTPException(409, '一個任務最多 200 則留言。')
#             author = db.execute('SELECT display_name FROM users WHERE id = ?', (session.user_id,)).fetchone()
#             comment = {'id': uuid4().hex, 'author': (author[0] if author else '')[:40], 'text': body.text,
#                        'created_at': now_iso(), 'mine': True}
#             db.execute('''INSERT INTO task_comments (id, project_id, task_id, author, text, created_at, author_key)
#                 VALUES (?, ?, ?, ?, ?, ?, ?)''', (comment['id'], project_id, task_id, comment['author'], comment['text'],
#                                                comment['created_at'], own_key))
#             notify_mentions(db, project_id, task_id, body.text, comment['author'], own_key, auth.owner_key)
#         return comment

#     @router.delete('/{project_id}/tasks/{task_id}/comments/{comment_id}')
#     def delete_comment(project_id: str, task_id: str, comment_id: str, request: Request):
#         own_key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
#         key = access.acting(project_id, own_key)
#         with database() as db:
#             project_row(db, project_id, key)
#             # The owner removes any comment; a teammate only their own.
#             mine = '' if key == own_key else ' AND author_key = ?'
#             if not db.execute(f'DELETE FROM task_comments WHERE project_id = ? AND task_id = ? AND id = ?{mine}',
#                               (project_id, task_id, comment_id, *([own_key] if mine else []))).rowcount:
#                 raise HTTPException(404, '找不到這則留言。')
#         return {'id': comment_id, 'deleted': True}
# 【停用結束】任務留言與活動紀錄


# 【說明】看板任務的 API：讀取、新增、修改、刪除。
def add_task_routes(router, database, access):
    # 讀取任務清單：access.reader 只檢查登入，不需要 CSRF Token。
    # 【說明】GET tasks：讀取全部任務，以及目前的版本時間。
    @router.get('/{project_id}/tasks')
    def list_tasks(project_id: str, request: Request):
        key = access.acting(project_id, access.reader(request))
        with database() as db:
            project = project_row(db, project_id, key)
            return {'items': task_rows(db, project_id), 'updated_at': project['updated_at']}

    # 【說明】新增任務。
    @router.post('/{project_id}/tasks', status_code=201)
    def create_task(project_id: str, body: TaskCreate, request: Request):
        key = access.acting(project_id, access.writer(request), write=True)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            stamp = now_iso(project['updated_at'])
            check_new_task(db, project_id, body)
            touch_project(db, project_id, key, body.updated_at, stamp)
            insert_task(db, project_id, body, project['stage'], stamp)
            task = one_task(db, project_id, body.id)
        return {'task': task, 'updated_at': stamp}

    # 【停用】匯入任務：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.post('/{project_id}/tasks/import', status_code=201)
    # def import_tasks(project_id: str, body: TaskImport, request: Request):
    #     """需求 121: many tasks in one request (and one version change), into the current stage."""
    #     key = access.acting(project_id, access.writer(request), write=True)
    #     with database() as db:
    #         project = project_row(db, project_id, key)
    #         require_version(project, body.updated_at)
    #         count = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ?', (project_id,)).fetchone()[0]
    #         if count + len(body.tasks) > 100:
    #             raise HTTPException(409, f'一個專案最多 100 個待辦事項；目前有 {count} 個，這次最多再匯入 {100 - count} 個。')
    #         stamp = now_iso(project['updated_at'])
    #         touch_project(db, project_id, key, body.updated_at, stamp)
    #         made = []
    #         for item in body.tasks:
    #             task_id = uuid4().hex[:16]
    #             db.execute('''INSERT INTO project_tasks
    #                 (project_id, id, title, status, stage, due_date, description, links_json, playtest_id, created_at,
    #                  updated_at, labels_json) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?)''',
    #                 (project_id, task_id, item.title, item.status, project['stage'],
    #                  item.due_date.isoformat() if item.due_date else None, item.description, stamp, stamp,
    #                  json.dumps(list(dict.fromkeys(item.labels)), ensure_ascii=False)))
    #             log_event(db, project_id, task_id, 'created', f'匯入：{item.title}')
    #             made.append(one_task(db, project_id, task_id))
    #     return {'tasks': made, 'updated_at': stamp}
    # 【停用結束】匯入任務

    # 【說明】修改任務（看板按「進行中 →」就是到這裡）。最適合拿來示範的一段。
    @router.patch('/{project_id}/tasks/{task_id}')
    # body: TaskUpdate → FastAPI 會先檢查格式，不合就回 422，這個函式根本不會執行。
    def update_task(project_id: str, task_id: str, body: TaskUpdate, request: Request):
        # ① 檢查身分：有登入嗎？CSRF Token 對嗎？對這個專案有權限嗎？
        key = access.acting(project_id, access.writer(request), write=True)
        # ② 開資料庫
        with database() as db:
            # ③ 檢查資料：專案存在嗎？版本一樣嗎？任務存在嗎？
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            before = db.execute('SELECT * FROM project_tasks WHERE project_id = ? AND id = ?',
                                (project_id, task_id)).fetchone()
            if not before:
                raise HTTPException(404, '找不到這個待辦事項。')
            # ④ 寫入：產生新的版本時間，再更新專案和任務
            stamp = now_iso(project['updated_at'])
            touch_project(db, project_id, key, body.updated_at, stamp)
            # 真正執行 UPDATE 的地方，在 project_store.py
            changes = save_task_changes(db, project_id, task_id, body, stamp)
            log_task_changes(db, project_id, task_id, before, changes)
            next_task = repeat_task(db, project_id, task_id, before, changes, stamp)
            task = one_task(db, project_id, task_id)
        # ⑤ 回傳 dict，FastAPI 會自動轉成 JSON。最後那段的意思是：有 next_task 才加進去。
        return {'task': task, 'updated_at': stamp, **({'next_task': next_task} if next_task else {})}

    # 【說明】刪除任務。.rowcount 是刪掉幾筆，0 筆代表找不到。
    @router.delete('/{project_id}/tasks/{task_id}')
    def delete_task(project_id: str, task_id: str, body: TaskDelete, request: Request):
        key = access.acting(project_id, access.writer(request), write=True)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            stamp = now_iso(project['updated_at'])
            deleted = db.execute('DELETE FROM project_tasks WHERE project_id = ? AND id = ?',
                                 (project_id, task_id)).rowcount
            if not deleted:
                raise HTTPException(404, '找不到這個待辦事項。')
            touch_project(db, project_id, key, body.updated_at, stamp)
        return {'id': task_id, 'deleted': True, 'updated_at': stamp}


# 【說明】組裝：建立資料表、建立 router，再把上面各組 API 裝上去。server.py 會呼叫這裡。
def create_project_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    uploads = uploads_dir(database_path)
    init_project_database(database_path, uploads)
    auth.account_cleanups.append(account_cleanup(uploads))

    # prefix 是共同的網址開頭，所以上面的 '/{project_id}' 實際上是 /api/projects/{project_id}。
    router = APIRouter(prefix='/api/projects', tags=['Design projects'])
    database = partial(open_database, database_path)
    access = ProjectAccess(auth, database_path)
    add_workspace_routes(router, database, access)
    add_project_routes(router, database, access, uploads)
    add_stage_routes(router, database, access)
    add_task_routes(router, database, access)
    # 【停用】任務留言與活動紀錄：不註冊路由
    # add_comment_routes(router, database, access)
    # 【停用結束】任務留言與活動紀錄
    return router


# 【說明】會員區的 API，沒登入都會回 401。
def create_member_router(database_path: Path, auth) -> APIRouter:
    """W07/W09 member navigation: these endpoints answer 401 until the browser has a login session."""
    database_path = Path(database_path)
    router = APIRouter(prefix='/api/member', tags=['W09 member area'])

    # 【說明】執行一段查詢並回傳結果的小工具。
    def rows(sql, parameters):
        with open_database(database_path) as db:
            return db.execute(sql, parameters).fetchall()

    # 【說明】GET api/member/menu：側欄「我的專案」旁邊的數字。
    @router.get('/menu')
    def member_menu(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        count = rows('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,))[0][0]
        return {'items': [{'cid': 'my-projects', 'name': '我的專案', 'n': count},
                          {'cid': 'account', 'name': '帳號與隱私', 'n': None}]}

    # 【說明】GET api/member/projects：我的專案清單，包含任務數、完成數和下一個到期日。
    @router.get('/projects')
    def member_projects(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with open_database(database_path) as db:
            # 括號裡的 SELECT 是子查詢：順便算出每個專案的任務數量，前端不用再各問一次。
            found = db.execute('''SELECT p.id, p.name, p.genre, p.stage, p.summary, p.created_at, p.updated_at,
                    COALESCE(v.is_public, 0) AS is_public, COALESCE(v.tagline, '') AS tagline,
                    (SELECT COUNT(*) FROM project_tasks t WHERE t.project_id = p.id) AS task_count,
                    (SELECT COUNT(*) FROM project_tasks t WHERE t.project_id = p.id AND t.status = 'done') AS done_count,
                    (SELECT MIN(t.due_date) FROM project_tasks t WHERE t.project_id = p.id AND t.status <> 'done'
                        AND t.due_date IS NOT NULL) AS next_due
                FROM projects p LEFT JOIN project_publications v ON v.project_id = p.id
                WHERE p.owner_key = ? OR p.id IN (SELECT project_id FROM project_members WHERE member_key = ?)
                ORDER BY p.updated_at DESC, p.id''', (key, key)).fetchall()
            shared = shared_project_ids(db, key)
            # 需求 19: progress on each card (tasks done / all, the next due date) and the project facts.
            # 需求 102: projects a teammate invited this account to come with its role.
            return {'items': [{**dict(row), 'is_public': bool(row['is_public']), **info_of(db, row['id']),
                               'role': shared.get(row['id'], 'owner')} for row in found]}

    return router
