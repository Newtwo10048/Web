# 【說明】devlog_api.py：開發日誌。【這個功能已停用】下面的 API 都在註解裡，留著是為了以後可以恢復。
"""Development log (需求 112): short dated updates per project, written e.g. right after a stage switch.

Entries are private until marked public; public entries of a public project appear on the designer's
showcase (showcase_api.py). The stage is taken from the project when the entry is written.
"""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from uuid import uuid4
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from access import resolve
from auth_api import ApiProblem, FixedWindowRateLimiter
from project_models import no_control_characters, single_line
from media_refs import log_images, validate_log_images

MAX_DEVLOGS = 200
Title = Annotated[str, Field(min_length=1, max_length=80), AfterValidator(single_line)]
Text = Annotated[str, Field(max_length=4000), AfterValidator(no_control_characters)]


# 【說明】新增日誌的欄位。
class DevlogInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: Title
    text: Text = ''
    is_public: bool = False


# 【說明】修改日誌的欄位。
class DevlogUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: Title | None = None
    text: Text | None = None
    is_public: bool | None = None

    # 【說明】至少要改一個欄位。
    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True)
        if not changes or any(value is None for value in changes.values()):
            raise ValueError('send at least one field, none of them null')
        return self


# 【說明】現在的時間文字；和上一次相同時會往後推一點，確保版本時間不重複。
def now_iso(previous=None):
    current = datetime.now(timezone.utc)
    if previous:
        prior = datetime.fromisoformat(previous)
        if current <= prior:
            current = prior + timedelta(microseconds=1)
    return current.isoformat(timespec='microseconds')


# 【說明】整理一筆日誌。
def entry(row):
    item = dict(row)
    item['is_public'] = bool(item['is_public'])
    return item


# 【說明】組裝日誌的 API（現在裡面是空的）。
def create_devlog_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(prefix='/api/projects/{project_id}/devlogs', tags=['Development log'])

    # 【說明】開資料庫。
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

    # 【說明】讀取：要登入。
    def reader(request):
        return auth.owner_key(auth.require_session(request).user_id)

    # 【說明】修改：要登入、CSRF、限制次數。
    def writer(request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        retry_after = rate_limiter.retry_after(request, f'devlog-write:{key}', limit=60)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        return key

    # 【說明】確認權限並讀出專案。
    def own_project(db, project_id, key):
        resolve(db, project_id, key)   # owner or teammate (需求 102); viewers only read
        return db.execute('SELECT stage FROM projects WHERE id = ?', (project_id,)).fetchone()['stage']

    # 【說明】讀取一筆日誌。
    def one(db, project_id, log_id):
        row = db.execute('SELECT * FROM project_devlogs WHERE project_id = ? AND id = ?', (project_id, log_id)).fetchone()
        if not row:
            raise HTTPException(404, '找不到這篇開發日誌。')
        item = entry(row)
        item['images'] = log_images(db, project_id, item['text'])
        return item

    # 【停用】開發日誌：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('')
    # def list_devlogs(project_id: str, request: Request):
    #     key = reader(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         return {'items': [one(db, project_id, row['id']) for row in db.execute(
    #             'SELECT * FROM project_devlogs WHERE project_id = ? ORDER BY created_at DESC', (project_id,))]}

    # @router.post('', status_code=201)
    # def create_devlog(project_id: str, body: DevlogInput, request: Request):
    #     key = writer(request)
    #     stamp = now_iso()
    #     with database() as db:
    #         stage = own_project(db, project_id, key)
    #         validate_log_images(db, project_id, body.text)
    #         if db.execute('SELECT COUNT(*) FROM project_devlogs WHERE project_id = ?', (project_id,)).fetchone()[0] >= MAX_DEVLOGS:
    #             raise HTTPException(409, f'一個專案最多 {MAX_DEVLOGS} 篇開發日誌。')
    #         log_id = uuid4().hex
    #         db.execute('''INSERT INTO project_devlogs (id, project_id, stage, title, text, is_public, created_at, updated_at)
    #             VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
    #                    (log_id, project_id, stage, body.title, body.text, int(body.is_public), stamp, stamp))
    #         return one(db, project_id, log_id)

    # @router.patch('/{log_id}')
    # def update_devlog(project_id: str, log_id: str, body: DevlogUpdate, request: Request):
    #     key = writer(request)
    #     changes = body.model_dump(exclude_unset=True)
    #     if 'is_public' in changes:
    #         changes['is_public'] = int(changes['is_public'])
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         current = one(db, project_id, log_id)
    #         validate_log_images(db, project_id, changes.get('text', current['text']), current['text'])
    #         changes['updated_at'] = now_iso(current['updated_at'])
    #         assignments = ', '.join(f'{column} = :{column}' for column in changes)
    #         db.execute(f'UPDATE project_devlogs SET {assignments} WHERE project_id = :project_id AND id = :id',
    #                    {**changes, 'project_id': project_id, 'id': log_id})
    #         return one(db, project_id, log_id)

    # @router.delete('/{log_id}')
    # def delete_devlog(project_id: str, log_id: str, request: Request):
    #     key = writer(request)
    #     with database() as db:
    #         own_project(db, project_id, key)
    #         if not db.execute('DELETE FROM project_devlogs WHERE project_id = ? AND id = ?', (project_id, log_id)).rowcount:
    #             raise HTTPException(404, '找不到這篇開發日誌。')
    #     return {'id': log_id, 'deleted': True}
    # 【停用結束】開發日誌

    return router
