# 【說明】files_api.py：圖片的上傳與下載（目前給卡圖使用）。檔案內容存在 data/uploads，資料庫只記名稱、大小等資料。
"""Task attachments (需求 47–48): pictures and PDFs on a project's tasks.

Uploads are sent as the raw request body (no multipart parser needed): POST
api/projects/{id}/files?task=<task id>&name=<file name>. The type is read from the file's first bytes,
never from its name or the browser's Content-Type, and only PNG, JPEG, GIF, WebP and PDF are kept (no SVG
or HTML, which a browser could run as a page). Sound effects and fonts are kept for the asset library (需求 97).
Files are private to the project's owner and invited teammates (who act on the owner's files and space), except
the ones the owner shows on a public project (/api/public-files, 需求 108、110).
"""
from functools import partial
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4
import json
import re
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from access import resolve
from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_store import remove_files, uploads_dir

# 上限：單檔 5 MB、每個專案 100 個、每個帳號 100 MB、示範帳號 20 MB。
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_PROJECT_FILES = 100
MAX_OWNER_BYTES = 100 * 1024 * 1024
MAX_DEMO_BYTES = 20 * 1024 * 1024
TASK_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
NAME_CONTROL = re.compile(r'[\x00-\x1f\x7f/\\]')
EXTENSIONS = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
              'application/pdf': '.pdf', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
              'font/woff': '.woff', 'font/woff2': '.woff2', 'font/ttf': '.ttf', 'font/otf': '.otf'}
TYPE_PROBLEM = '只能上傳圖片（PNG、JPEG、GIF、WebP）。'  # 【停用】PDF、音效、字型只給素材庫用


# 【說明】看檔案最前面幾個位元組判斷真正的類型。不相信副檔名，因為副檔名可以亂改。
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
    # 【停用】素材庫與任務附件的檔案類型（PDF、音效、字型），現在只收圖片
    # if head.startswith(b'%PDF-'):
    #     return 'application/pdf'
    # # 需求 97: a project's asset library also takes sound effects and fonts.
    # if head.startswith(b'ID3') or head[:2] in (b'\xff\xfb', b'\xff\xf3', b'\xff\xf2'):
    #     return 'audio/mpeg'
    # if head.startswith(b'OggS'):
    #     return 'audio/ogg'
    # if head[:4] == b'RIFF' and head[8:12] == b'WAVE':
    #     return 'audio/wav'
    # if head.startswith(b'wOFF'):
    #     return 'font/woff'
    # if head.startswith(b'wOF2'):
    #     return 'font/woff2'
    # if head.startswith(b'\x00\x01\x00\x00'):
    #     return 'font/ttf'
    # if head.startswith(b'OTTO'):
    #     return 'font/otf'
    # 【停用結束】素材庫與任務附件的檔案類型（PDF、音效、字型），現在只收圖片
    return None


# 【說明】整理檔名：去掉特殊字元、限制長度，並換成和真正類型相符的副檔名。
def clean_name(name: str, mime: str) -> str:
    name = NAME_CONTROL.sub('', (name or '').strip())[:100].strip() or '附件'
    extension = EXTENSIONS[mime]
    stem = name.rsplit('.', 1)[0] if '.' in name else name
    return f'{stem or "附件"}{extension}'[:120]


# 【說明】修改檔案資料時可以送的欄位（素材庫已停用）。
class FileUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    is_public: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=100)
    note: str | None = Field(default=None, max_length=200)


# 【說明】把資料庫的一列整理成要回傳給前端的樣子。
def file_item(row):
    data = {key: row[key] for key in ('id', 'task_id', 'name', 'mime', 'size', 'created_at')}
    data['is_public'] = bool(row['is_public']) if 'is_public' in row.keys() else False
    data['note'] = row['note'] if 'note' in row.keys() else ''
    return data


# 【說明】讀取上傳的內容。邊讀邊算大小，超過 5 MB 就立刻停止。
# 用 async／await 是因為要等網路把檔案一段一段送來，等的時候可以先處理別人的請求。
async def read_upload(request):
    """The raw request body, stopped as soon as it passes the size limit."""
    declared = request.headers.get('content-length')
    if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
        raise HTTPException(413, '檔案太大：每個附件最多 5 MB。')
    body = bytearray()
    # 一次拿到一小段（chunk），接到 body 後面。
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_FILE_BYTES:
            raise HTTPException(413, '檔案太大：每個附件最多 5 MB。')
    if not body:
        raise HTTPException(422, '沒有收到檔案內容。')
    return bytes(body)


# 【說明】存檔前檢查：專案檔案數和帳號空間有沒有超過上限。
def check_space(db, project_id, key, task, size, limit):
    if task and not db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?',
                               (project_id, task)).fetchone():
        raise HTTPException(404, '找不到這個待辦事項。')
    count = db.execute('SELECT COUNT(*) FROM project_files WHERE project_id = ?', (project_id,)).fetchone()[0]
    if count >= MAX_PROJECT_FILES:
        raise HTTPException(409, f'一個專案最多 {MAX_PROJECT_FILES} 個附件，請先刪除不需要的附件。')
    used = db.execute('SELECT COALESCE(SUM(size), 0) FROM project_files WHERE owner_key = ?', (key,)).fetchone()[0]
    if used + size > limit:
        raise HTTPException(409, f'附件空間已滿（上限 {limit // (1024 * 1024)} MB），請先刪除不需要的附件。')


# 【說明】先把內容寫進硬碟，再把資料寫進資料庫；資料庫失敗就把檔案刪掉，兩邊才會一致。
def store_file(db, uploads, body, values, public=False):
    row = {**values, 'id': uuid4().hex, 'size': len(body), 'created_at': now_iso(), 'is_public': int(public), 'note': ''}
    path = uploads / row['id']
    path.write_bytes(body)
    try:
        db.execute('''INSERT INTO project_files (id, project_id, owner_key, task_id, name, mime, size, created_at, is_public)
            VALUES (:id, :project_id, :owner_key, :task_id, :name, :mime, :size, :created_at, :is_public)''', row)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return row


# 【說明】回傳檔案。圖片直接顯示，其他類型下載；另外加上安全標頭，避免檔案被當成網頁執行。
def file_response(path, row, cache='private, max-age=86400'):
    inline = row['mime'].startswith('image/')
    fallback = row['name'] if row['name'].isascii() else f"attachment{EXTENSIONS.get(row['mime'], '')}"
    fallback = re.sub(r'[^A-Za-z0-9._-]+', '-', fallback)
    disposition = f"{'inline' if inline else 'attachment'}; filename=\"{fallback}\"; filename*=UTF-8''{quote(row['name'])}"
    return FileResponse(path, media_type=row['mime'], headers={
        'Content-Disposition': disposition,
        'Cache-Control': cache,
        # Even a picture is opened as an inert document: no scripts, no plugins.
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"})


# 【說明】找出每個檔案用在哪裡（封面、GDD、日誌、畫布、卡牌）。給素材庫用，素材庫已停用。
def file_references(db, project_id):
    """Where each of the project's files is used, so the asset library can show it and warn before a delete:
    the cover, GDD text (Markdown links), devlogs ([[image:id]]), canvas nodes and card faces."""
    ids = {row['id'] for row in db.execute('SELECT id FROM project_files WHERE project_id = ?', (project_id,))}
    refs = {file_id: [] for file_id in ids}

    # 【說明】記下「這個檔案用在哪裡」，重複的不加。
    def add(file_id, **where):
        if file_id in refs and where not in refs[file_id]:
            refs[file_id].append(where)

    # 【說明】這段文字裡出現了哪些檔案編號。
    def found_in(text):
        return [file_id for file_id in ids if file_id in (text or '')]

    info = db.execute('SELECT cover_file_id FROM project_info WHERE project_id = ?', (project_id,)).fetchone()
    if info and info['cover_file_id']:
        add(info['cover_file_id'], kind='cover')
    workspace = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ?', (project_id,)).fetchone()
    if workspace:
        try:
            data = json.loads(workspace['data_json'])
        except ValueError:
            data = {}
        for file_id in found_in(data.get('idea') if isinstance(data.get('idea'), str) else ''):
            add(file_id, kind='gdd', key='idea')
        for key, text in (data.get('gdd') or {}).items():
            for file_id in found_in(text if isinstance(text, str) else ''):
                add(file_id, kind='gdd', key=key)
        for section in data.get('sections') or []:
            for file_id in found_in(section.get('text') if isinstance(section, dict) else ''):
                add(file_id, kind='gdd', key=section.get('id', ''), name=section.get('title', ''))
    for log in db.execute('SELECT title, text FROM project_devlogs WHERE project_id = ? ORDER BY created_at', (project_id,)):
        for file_id in found_in(log['text']):
            add(file_id, kind='devlog', name=log['title'])
    for row in db.execute('''SELECT DISTINCT w.name, n.image FROM canvas_nodes n JOIN works w ON w.id = n.work_id
                             WHERE w.project_id = ? AND n.image IS NOT NULL AND n.image <> '' ORDER BY w.name''', (project_id,)):
        add(row['image'], kind='canvas', name=row['name'])
    for row in db.execute('''SELECT w.name, c.image FROM work_cards c JOIN works w ON w.id = c.work_id
                             WHERE w.project_id = ? AND c.image <> '' ORDER BY w.name''', (project_id,)):
        add(row['image'], kind='card', name=row['name'])
    return refs


# 【說明】讀取檔案的 API。
def add_read_routes(router, database, auth, uploads):
    # 【停用】素材庫（用在哪裡、空間、清單）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/refs')
    # def references(project_id: str, request: Request):
    #     """Where each file is used (封面、GDD、日誌、畫布、卡牌), keyed by file id."""
    #     key = auth.owner_key(auth.require_session(request).user_id)
    #     with database() as db:
    #         resolve(db, project_id, key)
    #         return {'items': file_references(db, project_id)}

    # @router.get('/usage')
    # def usage(project_id: str, request: Request):
    #     """需求 101: how much attachment space the project's owner uses (all projects), and the limit."""
    #     session = auth.require_session(request)
    #     with database() as db:
    #         key = resolve(db, project_id, auth.owner_key(session.user_id))
    #         used = db.execute('SELECT COALESCE(SUM(size), 0) FROM project_files WHERE owner_key = ?', (key,)).fetchone()[0]
    #         files = db.execute('SELECT COUNT(*) FROM project_files WHERE project_id = ?', (project_id,)).fetchone()[0]
    #     return {'used': used, 'limit': MAX_DEMO_BYTES if session.provider == 'demo' else MAX_OWNER_BYTES,
    #             'project_files': files, 'project_limit': MAX_PROJECT_FILES}

    # @router.get('')
    # def list_files(project_id: str, request: Request):
    #     key = auth.owner_key(auth.require_session(request).user_id)
    #     with database() as db:
    #         resolve(db, project_id, key)   # the owner or a teammate (需求 102)
    #         rows = db.execute('SELECT * FROM project_files WHERE project_id = ? ORDER BY created_at, id',
    #                           (project_id,)).fetchall()
    #     return {'items': [file_item(row) for row in rows]}
    # 【停用結束】素材庫（用在哪裡、空間、清單）

    # 【說明】GET api/projects/{專案}/files/{檔案}：下載。要登入，而且專案要是你的。
    @router.get('/{file_id}')
    def download(project_id: str, file_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            key = resolve(db, project_id, key)   # teammates read the owner's files
            row = db.execute('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND owner_key = ?',
                             (file_id, project_id, key)).fetchone()
        path = uploads / file_id if row else None
        if not row or not path.is_file():
            raise HTTPException(404, '找不到這個附件。')
        return file_response(path, row)


# 【說明】上傳檔案的 API。
def add_write_routes(router, database, auth, uploads):
    rate_limiter = FixedWindowRateLimiter()

    # 【說明】POST：上傳圖片。順序是：登入與 CSRF → 次數限制 → 讀內容 → 判斷類型 → 檢查空間 → 存檔。
    @router.post('', status_code=201)
    async def upload(project_id: str, request: Request, task: str = '', name: str = ''):
        session = auth.require_session(request, csrf=True)
        key = auth.owner_key(session.user_id)
        rate_limiter.enforce(request, f'upload:{key}', limit=30, message='上傳得太頻繁，請稍後再試。')
        # 【停用】任務附件：原本是 if task and not TASK_ID.fullmatch(task):
        if task:
            raise HTTPException(404, '找不到這個待辦事項。')
        body = await read_upload(request)
        mime = sniff(body[:16])
        if not mime:
            raise HTTPException(415, TYPE_PROBLEM)
        limit = MAX_DEMO_BYTES if session.provider == 'demo' else MAX_OWNER_BYTES
        with database() as db:
            key = resolve(db, project_id, key)   # an editor's upload is the owner's file and uses the owner's space
            check_space(db, project_id, key, task, len(body), limit)
            # ?public=1 on an asset (not a task attachment) shows it on the public showcase right away.
            return file_item(store_file(db, uploads, body, {
                'project_id': project_id, 'owner_key': key, 'task_id': task or None,
                'name': clean_name(name, mime), 'mime': mime}, public=False))  # 【停用】公開展示：not task and request.query_params.get('public') == '1'

    # 【停用】素材庫（改名、公開展示、刪除）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.patch('/{file_id}')
    # def update(project_id: str, file_id: str, body: FileUpdate, request: Request):
    #     """Show an asset on the public showcase (需求 108、110), rename it, or add a short note."""
    #     key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
    #     changes = body.model_dump(exclude_unset=True)
    #     with database() as db:
    #         key = resolve(db, project_id, key)
    #         row = db.execute('SELECT * FROM project_files WHERE id = ? AND project_id = ? AND owner_key = ?',
    #                          (file_id, project_id, key)).fetchone()
    #         if not row:
    #             raise HTTPException(404, '找不到這個附件。')
    #         if 'name' in changes:
    #             changes['name'] = clean_name(changes['name'], row['mime'])
    #         if 'is_public' in changes:
    #             changes['is_public'] = int(changes['is_public'])
    #         if changes:
    #             # Column names come from the validated model, never from the request text.
    #             assignments = ', '.join(f'{column} = :{column}' for column in changes)
    #             db.execute(f'UPDATE project_files SET {assignments} WHERE id = :id', {**changes, 'id': file_id})
    #         return file_item(db.execute('SELECT * FROM project_files WHERE id = ?', (file_id,)).fetchone())

    # @router.delete('/{file_id}')
    # def delete(project_id: str, file_id: str, request: Request):
    #     key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
    #     with database() as db:
    #         key = resolve(db, project_id, key)
    #         removed = remove_files(db, uploads, '''SELECT id FROM project_files
    #             WHERE id = ? AND project_id = ? AND owner_key = ?''', (file_id, project_id, key))
    #     if not removed:
    #         raise HTTPException(404, '找不到這個附件。')
    #     return {'id': file_id, 'deleted': True}
    # 【停用結束】素材庫（改名、公開展示、刪除）


# 【說明】建立上傳資料夾並組裝這個檔案的 API。
def create_files_router(database_path: Path, auth) -> APIRouter:
    uploads = uploads_dir(database_path)
    uploads.mkdir(parents=True, exist_ok=True)
    database = partial(open_database, Path(database_path))
    router = APIRouter(prefix='/api/projects/{project_id}/files', tags=['Task attachments'])
    add_read_routes(router, database, auth, uploads)
    add_write_routes(router, database, auth, uploads)
    return router


# 【說明】公開檔案的 API：只給得到「公開專案裡、擁有者允許公開」的檔案。
def create_public_files_router(database_path: Path) -> APIRouter:
    """Files of a public project that its owner chose to show: the cover, screenshots, rule books (需求 108、110)."""
    database_path = Path(database_path)
    uploads = uploads_dir(database_path)
    router = APIRouter(prefix='/api/public-files', tags=['Public project files'])

    # 【說明】GET api/public-files/{檔案}：不用登入。條件寫在 SQL 裡，不符合就回 404。
    @router.get('/{file_id}')
    def public_file(file_id: str):
        if not TASK_ID.fullmatch(file_id):
            raise HTTPException(404, '找不到這個檔案。')
        with open_database(database_path) as db:
            try:
                row = db.execute('''SELECT f.* FROM project_files f
                    JOIN project_publications v ON v.project_id = f.project_id AND v.is_public = 1
                    LEFT JOIN project_info i ON i.project_id = f.project_id
                    WHERE f.id = ? AND (f.is_public = 1 OR i.cover_file_id = f.id)''', (file_id,)).fetchone()
            except sqlite3.OperationalError:   # no project_info table yet: nothing is public
                row = None
        path = uploads / file_id if row else None
        if not row or not path.is_file():
            raise HTTPException(404, '找不到這個檔案。')
        return file_response(path, row, cache='no-store')

    return router
