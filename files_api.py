"""Task attachments (需求 47–48): pictures and PDFs on a project's tasks.

Uploads are sent as the raw request body (no multipart parser needed): POST
api/projects/{id}/files?task=<task id>&name=<file name>. The type is read from the file's first bytes,
never from its name or the browser's Content-Type, and only PNG, JPEG, GIF, WebP and PDF are kept (no SVG
or HTML, which a browser could run as a page). Files are private: only the project's owner can read them.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4
import re
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

from auth_api import ApiProblem, FixedWindowRateLimiter
from project_api import remove_files, uploads_dir

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_PROJECT_FILES = 100
MAX_OWNER_BYTES = 100 * 1024 * 1024
MAX_DEMO_BYTES = 20 * 1024 * 1024
TASK_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
NAME_CONTROL = re.compile(r'[\x00-\x1f\x7f/\\]')
EXTENSIONS = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
              'application/pdf': '.pdf'}


def sniff(head: bytes):
    """The real type from the first bytes; None for anything that is not a picture or a PDF."""
    if head.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if head.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if head[:6] in (b'GIF87a', b'GIF89a'):
        return 'image/gif'
    if head[:4] == b'RIFF' and head[8:12] == b'WEBP':
        return 'image/webp'
    if head.startswith(b'%PDF-'):
        return 'application/pdf'
    return None


def clean_name(name: str, mime: str) -> str:
    name = NAME_CONTROL.sub('', (name or '').strip())[:100].strip() or '附件'
    extension = EXTENSIONS[mime]
    stem = name.rsplit('.', 1)[0] if '.' in name else name
    return f'{stem or "附件"}{extension}'[:120]


def create_files_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    uploads = uploads_dir(database_path)
    uploads.mkdir(parents=True, exist_ok=True)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(prefix='/api/projects/{project_id}/files', tags=['Task attachments'])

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

    def own_project(db, project_id, key):
        if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone():
            raise HTTPException(404, '找不到你的這個專案，請重新載入。')

    def item(row):
        return {key: row[key] for key in ('id', 'task_id', 'name', 'mime', 'size', 'created_at')}

    @router.get('')
    def list_files(project_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            own_project(db, project_id, key)
            rows = db.execute('SELECT * FROM project_files WHERE project_id = ? ORDER BY created_at, id',
                              (project_id,)).fetchall()
        return {'items': [item(row) for row in rows]}

    @router.post('', status_code=201)
    async def upload(project_id: str, request: Request, task: str = '', name: str = ''):
        session = auth.require_session(request, csrf=True)
        key = auth.owner_key(session.user_id)
        retry_after = rate_limiter.retry_after(request, f'upload:{key}', limit=30)
        if retry_after is not None:
            raise ApiProblem(429, '上傳得太頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        if task and not TASK_ID.fullmatch(task):
            raise HTTPException(404, '找不到這個待辦事項。')
        declared = request.headers.get('content-length')
        if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
            raise HTTPException(413, '檔案太大：每個附件最多 5 MB。')
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_FILE_BYTES:
                raise HTTPException(413, '檔案太大：每個附件最多 5 MB。')
        if not body:
            raise HTTPException(422, '沒有收到檔案內容。')
        mime = sniff(bytes(body[:16]))
        if not mime:
            raise HTTPException(415, '只能上傳圖片（PNG、JPEG、GIF、WebP）或 PDF。')
        limit = MAX_DEMO_BYTES if session.provider == 'demo' else MAX_OWNER_BYTES
        with database() as db:
            own_project(db, project_id, key)
            if task and not db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?',
                                       (project_id, task)).fetchone():
                raise HTTPException(404, '找不到這個待辦事項。')
            count = db.execute('SELECT COUNT(*) FROM project_files WHERE project_id = ?', (project_id,)).fetchone()[0]
            if count >= MAX_PROJECT_FILES:
                raise HTTPException(409, f'一個專案最多 {MAX_PROJECT_FILES} 個附件，請先刪除不需要的附件。')
            used = db.execute('SELECT COALESCE(SUM(size), 0) FROM project_files WHERE owner_key = ?', (key,)).fetchone()[0]
            if used + len(body) > limit:
                raise HTTPException(409, f'附件空間已滿（上限 {limit // (1024 * 1024)} MB），請先刪除不需要的附件。')
            file_id = uuid4().hex
            (uploads / file_id).write_bytes(bytes(body))
            row = {'id': file_id, 'project_id': project_id, 'owner_key': key, 'task_id': task or None,
                   'name': clean_name(name, mime), 'mime': mime, 'size': len(body),
                   'created_at': datetime.now(timezone.utc).isoformat(timespec='microseconds')}
            try:
                db.execute('''INSERT INTO project_files (id, project_id, owner_key, task_id, name, mime, size, created_at)
                    VALUES (:id, :project_id, :owner_key, :task_id, :name, :mime, :size, :created_at)''', row)
            except Exception:
                (uploads / file_id).unlink(missing_ok=True)
                raise
        return item(row)

    @router.get('/{file_id}')
    def download(project_id: str, file_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            row = db.execute('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND owner_key = ?',
                             (file_id, project_id, key)).fetchone()
        path = uploads / file_id if row else None
        if not row or not path.is_file():
            raise HTTPException(404, '找不到這個附件。')
        inline = row['mime'].startswith('image/')
        fallback = row['name'] if row['name'].isascii() else f"attachment{EXTENSIONS[row['mime']]}"
        fallback = re.sub(r'[^A-Za-z0-9._-]+', '-', fallback)
        disposition = f"{'inline' if inline else 'attachment'}; filename=\"{fallback}\"; filename*=UTF-8''{quote(row['name'])}"
        return FileResponse(path, media_type=row['mime'], headers={
            'Content-Disposition': disposition,
            'Cache-Control': 'private, max-age=86400',
            # Even a picture is opened as an inert document: no scripts, no plugins.
            'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"})

    @router.delete('/{file_id}')
    def delete(project_id: str, file_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        with database() as db:
            removed = remove_files(db, uploads, '''SELECT id FROM project_files
                WHERE id = ? AND project_id = ? AND owner_key = ?''', (file_id, project_id, key))
        if not removed:
            raise HTTPException(404, '找不到這個附件。')
        return {'id': file_id, 'deleted': True}

    return router
