"""Design projects: the studio's server-side data (replaces the W05/W06 card-trading demo).

Projects are private by default. When the owner publishes one, its name, genre, stage, last update and
one-line tagline appear on the owner's showcase (showcase_api.py) and, unless the owner is a demo identity,
on the W07 overview. Creating, editing and deleting need a login session plus the W10 CSRF token, and a
project's summary is visible only to its owner. The five stages switch freely (stage history is kept);
the former per-stage completion criteria were removed.
"""
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import json
import re
import sqlite3
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from auth_api import ApiProblem, FixedWindowRateLimiter

# The API stores codes; the page turns them into words (W07 dictionary).
GENRES = {'card': '卡牌遊戲', 'board': '桌上遊戲', 'video': '電子遊戲'}
STAGES = {'idea': '構想', 'prototype': '原型', 'playtest': '試玩測試', 'production': '製作', 'done': '完成'}
Genre = Literal['card', 'board', 'video']
Stage = Literal['idea', 'prototype', 'playtest', 'production', 'done']
MAX_PROJECTS = 50  # per account: keeps one visitor from flooding the shared overview
NAME_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
SUMMARY_CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')  # line breaks and tabs are fine

# Demo rows so the W07 overview has data before anyone signs in. Owner 'seed' cannot sign in.
SEEDS = [
    ('demo-1', '星砂航線', 'card', 'prototype', '兩人對戰的航海卡牌遊戲，正在調整起手資源的數量。'),
    ('demo-2', '午夜圖書館', 'board', 'playtest', '合作解謎桌遊：玩家要在閉館前找回失蹤的書。'),
    ('demo-3', '元素競技場', 'card', 'playtest', '四種元素互相克制的牌庫構築遊戲。'),
    ('demo-4', '方塊小鎮', 'video', 'idea', '放置型城鎮建造遊戲，還在構想核心循環。'),
    ('demo-5', '茶館風雲', 'board', 'idea', '結合工人放置與談判的經營桌遊。'),
    ('demo-6', '月蝕拍賣會', 'card', 'idea', '以競標決定出牌順序的卡牌遊戲點子。'),
]
# Three fictional seed designers, so the explore view lists more than one showcase (see showcase_api.py).
SEED_OWNERS = {'demo-2': 'seed-board', 'demo-5': 'seed-board', 'demo-4': 'seed-video'}
# Start dates and stage changes, so a public showcase can show how each demo moved between stages.
SEED_CREATED = {
    'demo-1': '2026-09-20T08:00:00.000000+00:00', 'demo-2': '2026-09-12T08:00:00.000000+00:00',
    'demo-3': '2026-09-25T08:00:00.000000+00:00', 'demo-4': '2026-10-21T08:00:00.000000+00:00',
    'demo-5': '2026-10-15T08:00:00.000000+00:00', 'demo-6': '2026-10-25T08:00:00.000000+00:00',
}
SEED_HISTORY = {
    'demo-1': [('idea', 'prototype', '2026-10-18T08:00:00.000000+00:00')],
    'demo-2': [('idea', 'prototype', '2026-10-02T08:00:00.000000+00:00'),
               ('prototype', 'playtest', '2026-10-27T08:00:00.000000+00:00')],
    'demo-3': [('idea', 'prototype', '2026-10-09T08:00:00.000000+00:00'),
               ('prototype', 'playtest', '2026-10-30T08:00:00.000000+00:00')],
}
# Fields kept in project_publications instead of projects: changing them never bumps the edit version.
PUBLICATION_FIELDS = ('is_public', 'tagline')


def single_line(value: str) -> str:
    if NAME_CONTROL.search(value):
        raise ValueError('control characters')
    return value


def no_control_characters(value: str) -> str:
    if SUMMARY_CONTROL.search(value):
        raise ValueError('control characters')
    return value


# Shared field rules for create (POST) and edit (PATCH); whitespace is stripped before the length check.
ProjectName = Annotated[str, Field(min_length=1, max_length=60), AfterValidator(single_line)]
ProjectSummary = Annotated[str, Field(max_length=300), AfterValidator(no_control_characters)]
ProjectTagline = Annotated[str, Field(max_length=80), AfterValidator(single_line)]


class GDDInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    premise: str = Field(default='', max_length=2000)
    world: str = Field(default='', max_length=4000)
    gameplay: str = Field(default='', max_length=4000)
    mechanics: str = Field(default='', max_length=4000)
    audience: str = Field(default='', max_length=1000)


class TaskInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None


class WorkspaceInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    idea: str = Field(default='', max_length=2000)
    gdd: GDDInput = Field(default_factory=GDDInput)
    tasks: list[TaskInput] | None = Field(default=None, max_length=100)
    repository_url: str = Field(default='', max_length=300)
    branch: str = Field(default='main', min_length=1, max_length=80, pattern=r'^[A-Za-z0-9._/-]+$')
    updated_at: str | None = None

    @field_validator('repository_url')
    @classmethod
    def valid_repository_url(cls, value):
        if not value:
            return value
        from urllib.parse import urlparse
        parsed = urlparse(value)
        if (parsed.scheme != 'https' or parsed.hostname not in {'github.com', 'gitlab.com', 'bitbucket.org'}
                or parsed.username or parsed.password or not parsed.path.strip('/')):
            raise ValueError('repository must be a public HTTPS URL from GitHub, GitLab, or Bitbucket')
        return value.rstrip('/')


class ProjectInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName
    genre: Genre
    stage: Stage = 'idea'
    summary: ProjectSummary = ''
    is_public: bool = False
    tagline: ProjectTagline = ''


class ProjectUpdate(BaseModel):
    """PATCH: send only the fields that change, e.g. {"stage": "playtest"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName | None = None
    genre: Genre | None = None
    stage: Stage | None = None
    summary: ProjectSummary | None = None
    is_public: bool | None = None
    tagline: ProjectTagline | None = None
    updated_at: str | None = None
    reason: str = Field(default='', max_length=200)

    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at', 'reason'})
        if not changes or any(value is None for value in changes.values()):
            raise ValueError('send at least one field, and no null values')
        return self


class StageChange(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    stage: Stage
    updated_at: str = Field(min_length=1)
    reason: str = Field(default='', max_length=200)


def web_link(value: str) -> str:
    """A reference link on a task: an http(s) address with a host and no user name or password."""
    from urllib.parse import urlparse
    parsed = urlparse(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('links must be http or https addresses')
    return value


TaskDescription = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]
TaskLinkTitle = Annotated[str, Field(max_length=80), AfterValidator(single_line)]
TaskLinkUrl = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(web_link)]
MAX_TASK_LINKS = 10


class TaskLink(BaseModel):
    """需求 46: a reference on a task, e.g. a rule from another game or a Figma page."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: TaskLinkTitle = ''
    url: TaskLinkUrl


class TaskCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    title: str = Field(min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] = 'todo'
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription = ''
    links: list[TaskLink] = Field(default_factory=list, max_length=MAX_TASK_LINKS)
    # Which playtest the task came from (需求 92); the playtest list is in playtest_api.py.
    playtest_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    updated_at: str = Field(min_length=1)


class TaskUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: str | None = Field(default=None, min_length=1, max_length=120)
    status: Literal['todo', 'doing', 'done'] | None = None
    stage: Stage | None = None
    due_date: date | None = None
    description: TaskDescription | None = None
    links: list[TaskLink] | None = Field(default=None, max_length=MAX_TASK_LINKS)
    updated_at: str = Field(min_length=1)

    @model_validator(mode='after')
    def changes_required(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at'})
        if not changes or any(value is None for key, value in changes.items() if key != 'due_date'):
            raise ValueError('send at least one field, and no null values except due_date')
        return self


class TaskDelete(BaseModel):
    model_config = ConfigDict(extra='forbid')
    updated_at: str = Field(min_length=1)


def now_iso(previous=None):
    # Keep optimistic-lock versions strictly increasing, even within one clock tick.
    current = datetime.now(timezone.utc)
    if previous:
        prior = datetime.fromisoformat(previous)
        if current <= prior:
            current = prior + timedelta(microseconds=1)
    return current.isoformat(timespec='microseconds')


def own_project(row, publication=None):
    """The owner's full view; owner_key never leaves the server."""
    item = dict(row)
    item.pop('owner_key', None)
    if publication is not None:
        item['is_public'] = bool(publication['is_public'])
        item['tagline'] = publication['tagline']
    return item


def seed_demo_showcases(db):
    """Publish the demo rows and give them owners, start dates and stage history; safe on every start."""
    for project_id, _name, _genre, _stage, summary in SEEDS:
        # Older databases kept every demo under 'seed' with created_at equal to updated_at.
        db.execute("UPDATE projects SET owner_key = ? WHERE id = ? AND owner_key = 'seed'",
                   (SEED_OWNERS.get(project_id, 'seed'), project_id))
        db.execute("UPDATE projects SET created_at = ? WHERE id = ? AND owner_key LIKE 'seed%' AND created_at = updated_at",
                   (SEED_CREATED[project_id], project_id))
        db.execute('''INSERT OR IGNORE INTO project_publications (project_id, is_public, listed, tagline, updated_at)
            SELECT id, 1, 1, ?, updated_at FROM projects WHERE id = ? AND owner_key LIKE 'seed%' ''', (summary, project_id))
        if not db.execute('SELECT 1 FROM project_stage_history WHERE project_id = ? LIMIT 1', (project_id,)).fetchone():
            db.executemany('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
                VALUES (?, ?, ?, ?, '')''', [(project_id, *change) for change in SEED_HISTORY.get(project_id, [])])


def uploads_dir(database_path) -> Path:
    """Where attachment bytes are kept: next to the database, so tests and the site never share them."""
    return Path(database_path).parent / 'uploads'


def remove_files(db, uploads, query, parameters):
    """Delete the attachment rows the query selects (by id), then their bytes on disk."""
    ids = [row[0] for row in db.execute(query, parameters).fetchall()]
    for file_id in ids:
        db.execute('DELETE FROM project_files WHERE id = ?', (file_id,))
        try:
            (uploads / file_id).unlink()
        except FileNotFoundError:
            pass
    return len(ids)


def detach_works(db, project_id):
    """A deleted project's canvases, cards and decks stay with their owner, outside any project."""
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'works'").fetchone():
        columns = {row[1] for row in db.execute('PRAGMA table_info(works)')}
        if 'project_id' in columns:
            db.execute('UPDATE works SET project_id = NULL WHERE project_id = ?', (project_id,))


def create_project_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    uploads = uploads_dir(database_path)
    rate_limiter = FixedWindowRateLimiter()

    @contextmanager
    def database():
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys = ON')
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    with database() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
                stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                summary TEXT NOT NULL DEFAULT '',
                owner_key TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS projects_by_owner ON projects(owner_key);
            CREATE TABLE IF NOT EXISTS project_workspaces (
                project_id TEXT PRIMARY KEY,
                owner_key TEXT NOT NULL,
                data_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        ''')
        project_schema = db.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'projects'"
        ).fetchone()[0]
        if "'production'" not in project_schema:
            db.execute('DROP INDEX IF EXISTS projects_by_owner')
            db.execute('''CREATE TABLE projects_migrated (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
                stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                summary TEXT NOT NULL DEFAULT '',
                owner_key TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )''')
            db.execute('''INSERT INTO projects_migrated
                SELECT id, name, genre, stage, summary, owner_key, created_at, updated_at FROM projects''')
            db.execute('DROP TABLE projects')
            db.execute('ALTER TABLE projects_migrated RENAME TO projects')
            db.execute('CREATE INDEX projects_by_owner ON projects(owner_key)')
        db.executescript('''
            -- Completion criteria were removed from the product; the table stays so old rows are not destroyed.
            CREATE TABLE IF NOT EXISTS project_stage_criteria (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                position INTEGER NOT NULL,
                text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 120),
                completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
                PRIMARY KEY (project_id, stage, position)
            );
            CREATE TABLE IF NOT EXISTS project_stage_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                from_stage TEXT NOT NULL CHECK (from_stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                to_stage TEXT NOT NULL CHECK (to_stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                changed_at TEXT NOT NULL,
                reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200)
            );
            CREATE TABLE IF NOT EXISTS project_tasks (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                id TEXT NOT NULL,
                title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
                status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done')),
                stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                due_date TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (project_id, id)
            );
            CREATE INDEX IF NOT EXISTS project_tasks_by_stage ON project_tasks(project_id, stage, status);
            CREATE TABLE IF NOT EXISTS project_publications (
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
                listed INTEGER NOT NULL DEFAULT 1 CHECK (listed IN (0, 1)),
                tagline TEXT NOT NULL DEFAULT '' CHECK (length(tagline) <= 80),
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS project_publications_visible ON project_publications(is_public, listed);
            CREATE INDEX IF NOT EXISTS project_stage_history_by_project ON project_stage_history(project_id, changed_at);
            -- Task attachments (需求 47–48): the bytes live in data/uploads/<id>; files_api.py serves them.
            CREATE TABLE IF NOT EXISTS project_files (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                owner_key TEXT NOT NULL,
                task_id TEXT,
                name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
                mime TEXT NOT NULL,
                size INTEGER NOT NULL CHECK (size > 0),
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS project_files_by_task ON project_files(project_id, task_id);
            CREATE INDEX IF NOT EXISTS project_files_by_owner ON project_files(owner_key);
            -- Playtest records (需求 89): playtest_api.py.
            CREATE TABLE IF NOT EXISTS project_playtests (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                played_on TEXT NOT NULL,
                players INTEGER CHECK (players BETWEEN 1 AND 20),
                minutes INTEGER CHECK (minutes BETWEEN 1 AND 1440),
                version TEXT NOT NULL DEFAULT '' CHECK (length(version) <= 80),
                result TEXT NOT NULL DEFAULT '' CHECK (length(result) <= 200),
                notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
                decisions TEXT NOT NULL DEFAULT '' CHECK (length(decisions) <= 2000),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS project_playtests_by_project ON project_playtests(project_id, played_on);
        ''')
        # Older databases: add the task columns for the description, reference links and playtest source.
        task_columns = {row[1] for row in db.execute('PRAGMA table_info(project_tasks)')}
        for column, definition in (('description', "TEXT NOT NULL DEFAULT ''"), ('links_json', "TEXT NOT NULL DEFAULT '[]'"),
                                   ('playtest_id', 'TEXT')):
            if column not in task_columns:
                db.execute(f'ALTER TABLE project_tasks ADD COLUMN {column} {definition}')
        # A deleted task keeps its attachments until the next start, so 「復原」 can bring them back.
        remove_files(db, uploads, '''SELECT f.id FROM project_files f WHERE f.task_id IS NOT NULL AND NOT EXISTS
            (SELECT 1 FROM project_tasks t WHERE t.project_id = f.project_id AND t.id = f.task_id)''', ())
        for workspace in db.execute('SELECT project_id, data_json FROM project_workspaces').fetchall():
            saved = json.loads(workspace['data_json'])
            legacy_tasks = saved.pop('tasks', [])
            if legacy_tasks:
                project = db.execute('SELECT stage FROM projects WHERE id = ?', (workspace['project_id'],)).fetchone()
                stamp = now_iso()
                seen_task_ids = set()
                for raw_task in legacy_tasks:
                    task = TaskInput.model_validate(raw_task)
                    task_id = task.id
                    if task_id in seen_task_ids:
                        task_id = f'migrated-{uuid4().hex}'
                    seen_task_ids.add(task_id)
                    db.execute('''INSERT OR IGNORE INTO project_tasks
                        (project_id, id, title, status, stage, due_date, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
                        (workspace['project_id'], task_id, task.title, task.status, task.stage or project['stage'],
                         task.due_date.isoformat() if task.due_date else None, stamp, stamp))
            db.execute('UPDATE project_workspaces SET data_json = ? WHERE project_id = ?',
                       (json.dumps(saved, ensure_ascii=False), workspace['project_id']))
        # Distinct past timestamps: a stable newest-first order, and new projects always sort above the demos.
        db.executemany('INSERT OR IGNORE INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            (*row, SEED_OWNERS.get(row[0], 'seed'), SEED_CREATED[row[0]], f'2026-11-01T08:{59 - index:02d}:00.000000+00:00')
            for index, row in enumerate(SEEDS)])
        seed_demo_showcases(db)

    def remove_account_data(db, key):
        db.execute('DELETE FROM project_workspaces WHERE owner_key = ?', (key,))
        project_ids = [row[0] for row in db.execute('SELECT id FROM projects WHERE owner_key = ?', (key,))]
        for project_id in project_ids:
            db.execute('DELETE FROM project_tasks WHERE project_id = ?', (project_id,))
            db.execute('DELETE FROM project_stage_criteria WHERE project_id = ?', (project_id,))
            db.execute('DELETE FROM project_stage_history WHERE project_id = ?', (project_id,))
            db.execute('DELETE FROM project_publications WHERE project_id = ?', (project_id,))
            db.execute('DELETE FROM project_playtests WHERE project_id = ?', (project_id,))
        remove_files(db, uploads, 'SELECT id FROM project_files WHERE owner_key = ?', (key,))
        db.execute('DELETE FROM projects WHERE owner_key = ?', (key,))
    # Account deletion (PDPA) and expired demo identities both remove the owner's projects.
    auth.account_cleanups.append(remove_account_data)

    def limit_project_write(request, key):
        retry_after = rate_limiter.retry_after(request, f'project-write:{key}', limit=60)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited',
                             {'Retry-After': str(retry_after)})

    def owner(request):
        session = auth.require_session(request, csrf=True)  # 401 without login, 403 without CSRF token
        key = auth.owner_key(session.user_id)
        limit_project_write(request, key)
        return key

    def publishing_owner(request):
        """Like owner(), plus whether this account's public projects may be listed (demo identities are not)."""
        session = auth.require_session(request, csrf=True)
        key = auth.owner_key(session.user_id)
        limit_project_write(request, key)
        return key, session.provider != 'demo'

    def workspace_owner(request, csrf=False):
        session = auth.require_session(request, csrf=csrf)
        key = auth.owner_key(session.user_id)
        if csrf:
            limit_project_write(request, key)
        return key

    router = APIRouter(prefix='/api/projects', tags=['Design projects'])

    def project_row(db, project_id, key):
        row = db.execute('SELECT * FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
        if not row:
            raise HTTPException(404, '找不到你的這個專案，請重新載入。')
        return row

    def require_version(row, expected):
        if not expected or row['updated_at'] != expected:
            raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')

    def touch_project(db, project_id, key, expected, stamp):
        changed = db.execute('UPDATE projects SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
                             (stamp, project_id, key, expected)).rowcount
        if not changed:
            raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')

    def publication_of(db, project_id):
        row = db.execute('SELECT is_public, tagline FROM project_publications WHERE project_id = ?',
                         (project_id,)).fetchone()
        return row or {'is_public': 0, 'tagline': ''}

    def save_publication(db, project_id, values, listed):
        current = publication_of(db, project_id)
        db.execute('''INSERT INTO project_publications (project_id, is_public, listed, tagline, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(project_id) DO UPDATE SET is_public = excluded.is_public, listed = excluded.listed,
                tagline = excluded.tagline, updated_at = excluded.updated_at''',
            (project_id, int(values.get('is_public', current['is_public'])), int(listed),
             values.get('tagline', current['tagline']), now_iso()))

    def task_item(row, attachments):
        item = dict(row)
        item['links'] = json.loads(item.pop('links_json') or '[]')
        item['attachments'] = attachments.get(item['id'], [])
        return item

    def attachments_by_task(db, project_id, task_id=None):
        rows = db.execute('''SELECT id, task_id, name, mime, size, created_at FROM project_files
            WHERE project_id = ? AND task_id IS NOT NULL AND (? IS NULL OR task_id = ?) ORDER BY created_at, id''',
            (project_id, task_id, task_id)).fetchall()
        grouped = {}
        for row in rows:
            grouped.setdefault(row['task_id'], []).append(
                {key: row[key] for key in ('id', 'name', 'mime', 'size', 'created_at')})
        return grouped

    TASK_COLUMNS = 'id, title, status, stage, due_date, description, links_json, playtest_id, created_at, updated_at'

    def task_rows(db, project_id):
        attachments = attachments_by_task(db, project_id)
        return [task_item(row, attachments) for row in db.execute(f'''SELECT {TASK_COLUMNS}
            FROM project_tasks WHERE project_id = ? ORDER BY due_date IS NULL, due_date, created_at, id''',
            (project_id,)).fetchall()]

    def one_task(db, project_id, task_id):
        row = db.execute(f'SELECT {TASK_COLUMNS} FROM project_tasks WHERE project_id = ? AND id = ?',
                         (project_id, task_id)).fetchone()
        return task_item(row, attachments_by_task(db, project_id, task_id))

    def links_json(links):
        return json.dumps([link.model_dump() for link in links], ensure_ascii=False)

    @router.get('/{project_id}/workspace')
    def get_workspace(project_id: str, request: Request):
        key = workspace_owner(request)
        with database() as db:
            project_row(db, project_id, key)
            row = db.execute('SELECT data_json, updated_at FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                             (project_id, key)).fetchone()
            tasks = task_rows(db, project_id)
        if row:
            return {**json.loads(row['data_json']), 'tasks': tasks, 'updated_at': row['updated_at']}
        return {**WorkspaceInput().model_dump(exclude={'tasks', 'updated_at'}), 'tasks': tasks, 'updated_at': None}

    @router.put('/{project_id}/workspace')
    def save_workspace(project_id: str, body: WorkspaceInput, request: Request):
        key = workspace_owner(request, csrf=True)
        with database() as db:
            project = project_row(db, project_id, key)
            existing = db.execute('SELECT updated_at FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                                  (project_id, key)).fetchone()
            current_version = existing['updated_at'] if existing else None
            if body.updated_at != current_version:
                raise HTTPException(409, '工作區已在其他分頁更新，請重新載入最新內容後再編輯。')
            stamp = now_iso(current_version)
            data = body.model_dump(exclude={'tasks', 'updated_at'}, exclude_none=True)
            changed = db.execute('''INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(project_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
                WHERE project_workspaces.owner_key = excluded.owner_key AND project_workspaces.updated_at IS ?''',
                (project_id, key, json.dumps(data, ensure_ascii=False), stamp, current_version)).rowcount
            if not changed:
                raise HTTPException(409, '工作區已在其他分頁更新，請重新載入最新內容後再編輯。')
            if body.tasks is not None:
                legacy_tasks = body.tasks
                if len({task.id for task in legacy_tasks}) != len(legacy_tasks):
                    raise HTTPException(422, '待辦事項 ID 不可重複。')
                db.execute('DELETE FROM project_tasks WHERE project_id = ?', (project_id,))
                db.executemany('''INSERT INTO project_tasks
                    (project_id, id, title, status, stage, due_date, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
                    [(project_id, task.id, task.title, task.status, task.stage or project['stage'],
                      task.due_date.isoformat() if task.due_date else None, stamp, stamp) for task in legacy_tasks])
            tasks = task_rows(db, project_id)
        return {**data, 'tasks': tasks, 'updated_at': stamp}

    @router.post('', status_code=201)
    def create_project(body: ProjectInput, request: Request):
        key, listed = publishing_owner(request)
        stamp = now_iso()
        item = {'id': str(uuid4()), **body.model_dump(), 'owner_key': key, 'created_at': stamp, 'updated_at': stamp}
        with database() as db:
            count = db.execute('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,)).fetchone()[0]
            if count >= MAX_PROJECTS:
                raise HTTPException(409, f'每個帳號最多 {MAX_PROJECTS} 個專案，請先刪除不需要的專案。')
            db.execute('''INSERT INTO projects (id, name, genre, stage, summary, owner_key, created_at, updated_at)
                VALUES (:id, :name, :genre, :stage, :summary, :owner_key, :created_at, :updated_at)''', item)
            save_publication(db, item['id'], {'is_public': body.is_public, 'tagline': body.tagline}, listed)
        return own_project(item)

    @router.patch('/{project_id}')
    def update_project(project_id: str, body: ProjectUpdate, request: Request):
        key, listed = publishing_owner(request)
        changes = body.model_dump(exclude_unset=True, exclude={'updated_at', 'reason'})
        publication = {field: changes.pop(field) for field in PUBLICATION_FIELDS if field in changes}
        with database() as db:
            current = project_row(db, project_id, key)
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
                    db.execute('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
                        VALUES (?, ?, ?, ?, ?)''',
                        (project_id, current['stage'], changes['stage'], stamp, body.reason.strip()))
            if publication:
                save_publication(db, project_id, publication, listed)
            row = db.execute('SELECT * FROM projects WHERE id = ?', (project_id,)).fetchone()
            visibility = publication_of(db, project_id)
        return own_project(row, visibility)

    @router.get('/{project_id}/workflow')
    def get_workflow(project_id: str, request: Request):
        key = workspace_owner(request)
        with database() as db:
            project = project_row(db, project_id, key)
            history = [dict(row) for row in db.execute('''SELECT from_stage, to_stage, changed_at, reason
                FROM project_stage_history WHERE project_id = ? ORDER BY id DESC LIMIT 50''', (project_id,))]
            return {'stage': project['stage'], 'updated_at': project['updated_at'], 'history': history}

    @router.patch('/{project_id}/stage')
    def change_stage(project_id: str, body: StageChange, request: Request):
        key = owner(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            if body.stage == project['stage']:
                return {'stage': project['stage'], 'updated_at': project['updated_at']}
            stamp = now_iso(project['updated_at'])
            touch_project(db, project_id, key, body.updated_at, stamp)
            db.execute('UPDATE projects SET stage = ? WHERE id = ? AND owner_key = ?',
                       (body.stage, project_id, key))
            db.execute('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
                VALUES (?, ?, ?, ?, ?)''',
                (project_id, project['stage'], body.stage, stamp, body.reason))
        return {'stage': body.stage, 'updated_at': stamp}

    @router.get('/{project_id}/tasks')
    def list_tasks(project_id: str, request: Request):
        key = workspace_owner(request)
        with database() as db:
            project = project_row(db, project_id, key)
            return {'items': task_rows(db, project_id), 'updated_at': project['updated_at']}

    @router.post('/{project_id}/tasks', status_code=201)
    def create_task(project_id: str, body: TaskCreate, request: Request):
        key = owner(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            stamp = now_iso(project['updated_at'])
            count = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ?', (project_id,)).fetchone()[0]
            if count >= 100:
                raise HTTPException(409, '一個專案最多可建立 100 個待辦事項。')
            if db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?',
                          (project_id, body.id)).fetchone():
                raise HTTPException(409, '此待辦事項 ID 已存在。')
            if body.playtest_id and not db.execute('SELECT 1 FROM project_playtests WHERE project_id = ? AND id = ?',
                                                   (project_id, body.playtest_id)).fetchone():
                raise HTTPException(404, '找不到這場試玩紀錄。')
            touch_project(db, project_id, key, body.updated_at, stamp)
            db.execute('''INSERT INTO project_tasks
                (project_id, id, title, status, stage, due_date, description, links_json, playtest_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (project_id, body.id, body.title, body.status, body.stage or project['stage'],
                 body.due_date.isoformat() if body.due_date else None, body.description, links_json(body.links),
                 body.playtest_id, stamp, stamp))
            task = one_task(db, project_id, body.id)
        return {'task': task, 'updated_at': stamp}

    @router.patch('/{project_id}/tasks/{task_id}')
    def update_task(project_id: str, task_id: str, body: TaskUpdate, request: Request):
        key = owner(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            exists = db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?',
                                (project_id, task_id)).fetchone()
            if not exists:
                raise HTTPException(404, '找不到這個待辦事項。')
            stamp = now_iso(project['updated_at'])
            changes = body.model_dump(exclude_unset=True, exclude={'updated_at'})
            touch_project(db, project_id, key, body.updated_at, stamp)
            if 'due_date' in changes:
                changes['due_date'] = changes['due_date'].isoformat() if changes['due_date'] else None
            if 'links' in changes:
                changes['links_json'] = links_json(body.links)
                del changes['links']
            changes['updated_at'] = stamp
            assignments = ', '.join(f'{field} = :{field}' for field in changes)
            db.execute(f'UPDATE project_tasks SET {assignments} WHERE project_id = :project_id AND id = :id',
                       {**changes, 'project_id': project_id, 'id': task_id})
            task = one_task(db, project_id, task_id)
        return {'task': task, 'updated_at': stamp}

    @router.delete('/{project_id}/tasks/{task_id}')
    def delete_task(project_id: str, task_id: str, body: TaskDelete, request: Request):
        key = owner(request)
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

    @router.delete('/{project_id}')
    def delete_project(project_id: str, request: Request):
        key = owner(request)
        with database() as db:
            owned = db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
            deleted = 0
            if owned:
                # Attachments first: their rows would otherwise vanish with the project (ON DELETE CASCADE)
                # before we know which files to remove from the disk.
                remove_files(db, uploads, 'SELECT id FROM project_files WHERE project_id = ?', (project_id,))
                detach_works(db, project_id)
                deleted = db.execute('DELETE FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).rowcount
                db.execute('DELETE FROM project_workspaces WHERE project_id = ? AND owner_key = ?', (project_id, key))
                db.execute('DELETE FROM project_tasks WHERE project_id = ?', (project_id,))
                db.execute('DELETE FROM project_stage_criteria WHERE project_id = ?', (project_id,))
                db.execute('DELETE FROM project_stage_history WHERE project_id = ?', (project_id,))
                db.execute('DELETE FROM project_publications WHERE project_id = ?', (project_id,))
                db.execute('DELETE FROM project_playtests WHERE project_id = ?', (project_id,))
        if not deleted:
            raise HTTPException(404, '找不到你的這個專案，請重新載入。')
        return {'id': project_id, 'deleted': True}

    return router


def create_member_router(database_path: Path, auth) -> APIRouter:
    """W07/W09 member navigation: these endpoints answer 401 until the browser has a login session."""
    database_path = Path(database_path)
    router = APIRouter(prefix='/api/member', tags=['W09 member area'])

    def rows(sql, parameters):
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            return connection.execute(sql, parameters).fetchall()
        finally:
            connection.close()

    @router.get('/menu')
    def member_menu(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        count = rows('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,))[0][0]
        return {'items': [{'cid': 'my-projects', 'name': '我的專案', 'n': count},
                          {'cid': 'account', 'name': '帳號與隱私', 'n': None}]}

    @router.get('/projects')
    def member_projects(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        found = rows('''SELECT p.id, p.name, p.genre, p.stage, p.summary, p.created_at, p.updated_at,
                COALESCE(v.is_public, 0) AS is_public, COALESCE(v.tagline, '') AS tagline
            FROM projects p LEFT JOIN project_publications v ON v.project_id = p.id
            WHERE p.owner_key = ? ORDER BY p.updated_at DESC, p.id''', (key,))
        return {'items': [{**dict(row), 'is_public': bool(row['is_public'])} for row in found]}

    return router
