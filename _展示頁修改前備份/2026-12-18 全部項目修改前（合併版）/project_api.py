"""Design projects: the studio's server-side data (replaces the W05/W06 card-trading demo).

Projects are private by default. When the owner publishes one, its name, genre, stage, last update and
one-line tagline appear on the owner's showcase (showcase_api.py) and, unless the owner is a demo identity,
on the W07 overview. Creating, editing and deleting need a login session plus the W10 CSRF token, and a
project's summary is visible only to its owner. The five stages switch freely (stage history is kept);
the former per-stage completion criteria were removed.

project_models.py has the request bodies, project_schema.py the tables, project_store.py the queries.
"""
from functools import partial
from pathlib import Path
import json
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request

from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_models import (PUBLICATION_FIELDS, ProjectInput, ProjectUpdate, StageChange, TaskCreate, TaskDelete,
                            TaskUpdate, WorkspaceInput)
from project_schema import init_project_database
from project_store import (add_stage_history, check_new_task, delete_project_details, detach_works, insert_task,
                           one_task, own_project, project_row, publication_of, remove_files, replace_tasks,
                           require_version, save_publication, save_task_changes, task_rows, touch_project, uploads_dir)

MAX_PROJECTS = 50  # per account: keeps one visitor from flooding the shared overview


class ProjectAccess:
    """Turns a request into the signed-in owner's key: 401 without login, 403 without the CSRF token."""

    def __init__(self, auth):
        self.auth = auth
        self.rate_limiter = FixedWindowRateLimiter()

    def reader(self, request):
        return self.auth.owner_key(self.auth.require_session(request).user_id)

    def writer(self, request):
        return self.publisher(request)[0]

    def publisher(self, request):
        """Like writer(), plus whether this account's public projects may be listed (demo identities are not)."""
        session = self.auth.require_session(request, csrf=True)
        key = self.auth.owner_key(session.user_id)
        self.rate_limiter.enforce(request, f'project-write:{key}', limit=60)
        return key, session.provider != 'demo'


def account_cleanup(uploads):
    """Account deletion (PDPA) and expired demo identities both remove the owner's projects."""
    def remove_account_data(db, key):
        db.execute('DELETE FROM project_workspaces WHERE owner_key = ?', (key,))
        for row in db.execute('SELECT id FROM projects WHERE owner_key = ?', (key,)).fetchall():
            delete_project_details(db, row['id'])
        remove_files(db, uploads, 'SELECT id FROM project_files WHERE owner_key = ?', (key,))
        db.execute('DELETE FROM projects WHERE owner_key = ?', (key,))
    return remove_account_data


def add_workspace_routes(router, database, access):
    @router.get('/{project_id}/workspace')
    def get_workspace(project_id: str, request: Request):
        key = access.reader(request)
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
        key = access.writer(request)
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
                replace_tasks(db, project_id, body.tasks, project['stage'], stamp)
            tasks = task_rows(db, project_id)
        return {**data, 'tasks': tasks, 'updated_at': stamp}


def add_project_routes(router, database, access, uploads):
    @router.post('', status_code=201)
    def create_project(body: ProjectInput, request: Request):
        key, listed = access.publisher(request)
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
        key, listed = access.publisher(request)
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
                    add_stage_history(db, project_id, current['stage'], changes['stage'], stamp, body.reason.strip())
            if publication:
                save_publication(db, project_id, publication, listed)
            row = db.execute('SELECT * FROM projects WHERE id = ?', (project_id,)).fetchone()
            visibility = publication_of(db, project_id)
        return own_project(row, visibility)

    @router.delete('/{project_id}')
    def delete_project(project_id: str, request: Request):
        key = access.writer(request)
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
                delete_project_details(db, project_id)
        if not deleted:
            raise HTTPException(404, '找不到你的這個專案，請重新載入。')
        return {'id': project_id, 'deleted': True}


def add_stage_routes(router, database, access):
    @router.get('/{project_id}/workflow')
    def get_workflow(project_id: str, request: Request):
        key = access.reader(request)
        with database() as db:
            project = project_row(db, project_id, key)
            history = [dict(row) for row in db.execute('''SELECT from_stage, to_stage, changed_at, reason
                FROM project_stage_history WHERE project_id = ? ORDER BY id DESC LIMIT 50''', (project_id,))]
            return {'stage': project['stage'], 'updated_at': project['updated_at'], 'history': history}

    @router.patch('/{project_id}/stage')
    def change_stage(project_id: str, body: StageChange, request: Request):
        key = access.writer(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            if body.stage == project['stage']:
                return {'stage': project['stage'], 'updated_at': project['updated_at']}
            stamp = now_iso(project['updated_at'])
            touch_project(db, project_id, key, body.updated_at, stamp)
            db.execute('UPDATE projects SET stage = ? WHERE id = ? AND owner_key = ?',
                       (body.stage, project_id, key))
            add_stage_history(db, project_id, project['stage'], body.stage, stamp, body.reason)
        return {'stage': body.stage, 'updated_at': stamp}


def add_task_routes(router, database, access):
    @router.get('/{project_id}/tasks')
    def list_tasks(project_id: str, request: Request):
        key = access.reader(request)
        with database() as db:
            project = project_row(db, project_id, key)
            return {'items': task_rows(db, project_id), 'updated_at': project['updated_at']}

    @router.post('/{project_id}/tasks', status_code=201)
    def create_task(project_id: str, body: TaskCreate, request: Request):
        key = access.writer(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            stamp = now_iso(project['updated_at'])
            check_new_task(db, project_id, body)
            touch_project(db, project_id, key, body.updated_at, stamp)
            insert_task(db, project_id, body, project['stage'], stamp)
            task = one_task(db, project_id, body.id)
        return {'task': task, 'updated_at': stamp}

    @router.patch('/{project_id}/tasks/{task_id}')
    def update_task(project_id: str, task_id: str, body: TaskUpdate, request: Request):
        key = access.writer(request)
        with database() as db:
            project = project_row(db, project_id, key)
            require_version(project, body.updated_at)
            exists = db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?',
                                (project_id, task_id)).fetchone()
            if not exists:
                raise HTTPException(404, '找不到這個待辦事項。')
            stamp = now_iso(project['updated_at'])
            touch_project(db, project_id, key, body.updated_at, stamp)
            save_task_changes(db, project_id, task_id, body, stamp)
            task = one_task(db, project_id, task_id)
        return {'task': task, 'updated_at': stamp}

    @router.delete('/{project_id}/tasks/{task_id}')
    def delete_task(project_id: str, task_id: str, body: TaskDelete, request: Request):
        key = access.writer(request)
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


def create_project_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    uploads = uploads_dir(database_path)
    init_project_database(database_path, uploads)
    auth.account_cleanups.append(account_cleanup(uploads))

    router = APIRouter(prefix='/api/projects', tags=['Design projects'])
    database = partial(open_database, database_path)
    access = ProjectAccess(auth)
    add_workspace_routes(router, database, access)
    add_project_routes(router, database, access, uploads)
    add_stage_routes(router, database, access)
    add_task_routes(router, database, access)
    return router


def create_member_router(database_path: Path, auth) -> APIRouter:
    """W07/W09 member navigation: these endpoints answer 401 until the browser has a login session."""
    database_path = Path(database_path)
    router = APIRouter(prefix='/api/member', tags=['W09 member area'])

    def rows(sql, parameters):
        with open_database(database_path) as db:
            return db.execute(sql, parameters).fetchall()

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
