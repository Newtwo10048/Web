"""Design projects: the studio's server-side data (replaces the W05/W06 card-trading demo).

Anyone may read the W07 overview (name, genre, stage, last update). Creating, editing and deleting
need a login session plus the W10 CSRF token, and a project's summary is visible only to its owner.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import json
import re
import sqlite3
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

# The API stores codes; the page turns them into words (W07 dictionary).
GENRES = {'card': '卡牌遊戲', 'board': '桌上遊戲', 'video': '電子遊戲'}
STAGES = {'idea': '構想', 'prototype': '原型', 'playtest': '試玩測試', 'done': '完成'}
Genre = Literal['card', 'board', 'video']
Stage = Literal['idea', 'prototype', 'playtest', 'done']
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


class WorkspaceInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    idea: str = Field(default='', max_length=2000)
    gdd: GDDInput = Field(default_factory=GDDInput)
    tasks: list[TaskInput] = Field(default_factory=list, max_length=100)
    repository_url: str = Field(default='', max_length=300)
    branch: str = Field(default='main', min_length=1, max_length=80, pattern=r'^[A-Za-z0-9._/-]+$')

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


class ProjectUpdate(BaseModel):
    """PATCH: send only the fields that change, e.g. {"stage": "playtest"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: ProjectName | None = None
    genre: Genre | None = None
    stage: Stage | None = None
    summary: ProjectSummary | None = None

    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True)
        if not changes or any(value is None for value in changes.values()):
            raise ValueError('send at least one field, and no null values')
        return self


def now_iso():
    # Always with microseconds, so text order in SQLite matches time order.
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


def own_project(row):
    """The owner's full view; owner_key never leaves the server."""
    item = dict(row)
    item.pop('owner_key', None)
    return item


def create_project_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def database():
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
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
                stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'done')),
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
        # Distinct past timestamps: a stable newest-first order, and new projects always sort above the demos.
        db.executemany('INSERT OR IGNORE INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            (*row, 'seed', f'2026-11-01T08:{59 - index:02d}:00.000000+00:00', f'2026-11-01T08:{59 - index:02d}:00.000000+00:00')
            for index, row in enumerate(SEEDS)])

    def remove_account_data(db, key):
        db.execute('DELETE FROM project_workspaces WHERE owner_key = ?', (key,))
        db.execute('DELETE FROM projects WHERE owner_key = ?', (key,))
    # Account deletion (PDPA) and expired demo identities both remove the owner's projects.
    auth.account_cleanups.append(remove_account_data)

    def owner(request):
        session = auth.require_session(request, csrf=True)  # 401 without login, 403 without CSRF token
        return auth.owner_key(session.user_id)

    def workspace_owner(request, csrf=False):
        session = auth.require_session(request, csrf=csrf)
        return auth.owner_key(session.user_id)

    router = APIRouter(prefix='/api/projects', tags=['Design projects'])

    @router.get('/{project_id}/workspace')
    def get_workspace(project_id: str, request: Request):
        key = workspace_owner(request)
        with database() as db:
            if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone():
                raise HTTPException(404, '找不到你的這個專案，請重新載入。')
            row = db.execute('SELECT data_json, updated_at FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                             (project_id, key)).fetchone()
        if row:
            return {**json.loads(row['data_json']), 'updated_at': row['updated_at']}
        return {**WorkspaceInput().model_dump(), 'updated_at': None}

    @router.put('/{project_id}/workspace')
    def save_workspace(project_id: str, body: WorkspaceInput, request: Request):
        key = workspace_owner(request, csrf=True)
        stamp = now_iso()
        with database() as db:
            if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone():
                raise HTTPException(404, '找不到你的這個專案，請重新載入。')
            data = body.model_dump()
            db.execute('''INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(project_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
                WHERE project_workspaces.owner_key = excluded.owner_key''',
                (project_id, key, json.dumps(data, ensure_ascii=False), stamp))
        return {**data, 'updated_at': stamp}

    @router.post('', status_code=201)
    def create_project(body: ProjectInput, request: Request):
        key = owner(request)
        stamp = now_iso()
        item = {'id': str(uuid4()), **body.model_dump(), 'owner_key': key, 'created_at': stamp, 'updated_at': stamp}
        with database() as db:
            count = db.execute('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,)).fetchone()[0]
            if count >= MAX_PROJECTS:
                raise HTTPException(409, f'每個帳號最多 {MAX_PROJECTS} 個專案，請先刪除不需要的專案。')
            db.execute('''INSERT INTO projects (id, name, genre, stage, summary, owner_key, created_at, updated_at)
                VALUES (:id, :name, :genre, :stage, :summary, :owner_key, :created_at, :updated_at)''', item)
        return own_project(item)

    @router.patch('/{project_id}')
    def update_project(project_id: str, body: ProjectUpdate, request: Request):
        key = owner(request)
        changes = body.model_dump(exclude_unset=True)
        with database() as db:
            # Someone else's project answers 404 too: the API does not reveal who owns what.
            if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone():
                raise HTTPException(404, '找不到你的這個專案，請重新載入。')
            # Column names come from the validated model, never from the request text.
            assignments = ', '.join(f'{column} = :{column}' for column in changes)
            db.execute(f'UPDATE projects SET {assignments}, updated_at = :updated_at WHERE id = :id AND owner_key = :key',
                       {**changes, 'updated_at': now_iso(), 'id': project_id, 'key': key})
            row = db.execute('SELECT * FROM projects WHERE id = ?', (project_id,)).fetchone()
        return own_project(row)

    @router.delete('/{project_id}')
    def delete_project(project_id: str, request: Request):
        key = owner(request)
        with database() as db:
            deleted = db.execute('DELETE FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).rowcount
            if deleted:
                db.execute('DELETE FROM project_workspaces WHERE project_id = ? AND owner_key = ?', (project_id, key))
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
        found = rows('SELECT id, name, genre, stage, summary, created_at, updated_at FROM projects '
                     'WHERE owner_key = ? ORDER BY updated_at DESC, id', (key,))
        return {'items': [dict(row) for row in found]}

    return router
