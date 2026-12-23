# 【說明】server.py 是後端的入口。uvicorn 啟動時執行這個檔案，做四件事：
#   1. 讀取 .env 設定  2. 建立 app（FastAPI）  3. 裝上各檔案的 API  4. 提供網頁檔案
# import 是「拿別的檔案或套件的東西來用」：from 檔案 import 名稱。
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.exception_handlers import http_exception_handler
from starlette.exceptions import HTTPException as StarletteHTTPException
from pathlib import Path
import os
from auth_api import AuthService, AuthSettings, create_auth_router, load_env_file, register_auth_errors
from project_api import create_project_router, create_member_router
from work_api import create_work_router
from course_api import create_course_router
from showcase_api import create_showcase_router
from files_api import create_files_router, create_public_files_router
from playtest_api import create_playtest_router
from devlog_api import create_devlog_router
from progress_api import create_progress_router
from version_api import create_version_router
from notify_api import create_notify_router, start_reminder_thread
from team_api import create_team_router
from project_tools_api import create_project_tools_router
from community_api import create_community_router
from export_api import create_export_router
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
import html
import sqlite3

# __file__ 是這個檔案自己的位置，.parent 是它所在的資料夾，也就是專案根目錄。
ROOT = Path(__file__).parent
# Google client secret lives in .env, which .gitignore keeps out of git.
# Tests point PLAYGROUND_ENV_FILE at an empty file so a personal .env cannot change their results.
load_env_file(os.environ.get('PLAYGROUND_ENV_FILE') or ROOT / '.env')

# The course host's IIS reaches this server over the network, so uvicorn must listen on 0.0.0.0. Everyone
# else on that network must use the public https address: only IIS and this computer are answered.
COURSE_PROXY = '163.22.22.45'
LOOPBACK = ('127.0.0.1', '::1')

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' data: https://fonts.gstatic.com; "
    "img-src 'self' data: https://googleusercontent.com https://*.googleusercontent.com; "
    "connect-src 'self'; "
    "frame-src 'self'; "
    "frame-ancestors 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)
# What the page shows under a field that failed validation.
FIELD_MESSAGES = {
    'username': '名稱須為 2–40 個字元。', 'email': '請輸入有效的 Email（最多 254 字元）。',
    'password': '密碼須為 8–128 個字元，且不可全為空白。',
    'name': '專案名稱必填，最多 60 個字元，且不可換行。', 'genre': '請選擇遊戲類型。',
    'stage': '請選擇目前進度。', 'summary': '簡介最多 300 個字元，且不可包含控制字元。',
    'display_name': '顯示名稱須為 1–30 個字元，且不可包含控制字元。',
    'is_public': '公開設定只能是公開或不公開。', 'tagline': '一句話介紹最多 80 個字元，且不可換行。',
    'bio': '自我介紹最多 160 個字元，且不可包含控制字元。',
    'body': '請至少送出一個要修改的欄位，且值不可為 null。',
    'description': '描述最多 2,000 個字元。',
    'links': '參考網址須為 http:// 或 https:// 開頭的完整網址，標題最多 80 個字元，最多 10 個。',
    'played_on': '請填寫試玩日期。', 'players': '人數須為 1–20 人。', 'minutes': '時長須為 1–1440 分鐘。',
    'version': '版本最多 80 個字元，且不可換行。', 'result': '結果最多 200 個字元。',
    'notes': '觀察最多 2,000 個字元。', 'decisions': '決定最多 2,000 個字元。',
    'effect': '效果文字最多 500 個字元。', 'card_type': '卡牌類型須為 1–20 個字元，且不可換行。',
    'attributes': '屬性名稱須為 1–20 個字元、值最多 40 個字元，最多 12 個屬性。',
    'project_id': '請選擇你自己的專案。',
    'title': '標題須為 1–80 個字元，且不可換行。', 'text': '內容最多 4,000 個字元。',
    'tags': '標籤最多 5 個，每個 1–12 個字元。', 'players_min': '人數須為 1–99 人，最少不能大於最多。',
    'players_max': '人數須為 1–99 人，最少不能大於最多。', 'play_minutes': '遊玩時間須為 1–1440 分鐘。',
    'age_min': '建議年齡須為 0–99 歲。', 'platform': '平台最多 40 個字元。', 'target_date': '目標完成日格式不正確。',
    'cover_file_id': '請選擇這個專案裡的圖片當封面。',
}
NOT_FOUND_PAGE = ROOT / 'web目錄' / 'not-found.html'


# 【說明】決定哪些 IP 可以連進來；回傳 None 代表不限制（本機開發時）。
def allowed_clients_from_env(env=None):
    """Addresses that may connect, or None for no limit (no public URL, or PLAYGROUND_PROXY_IPS=*)."""
    env = os.environ if env is None else env
    if not env.get('PLAYGROUND_PUBLIC_URL', '').strip():
        return None
    proxies = env.get('PLAYGROUND_PROXY_IPS', '').strip() or COURSE_PROXY
    if proxies == '*':
        return None
    return frozenset(LOOPBACK) | {address.strip() for address in proxies.split(',') if address.strip()}


# 【說明】middleware（中介層）：每個請求進到 API 之前，都會先經過這裡。
# 外層是一般的 def，負責記住 allowed_clients；裡面的 async def 才是每次請求真正執行的函式。
def only_from(allowed_clients):
    # async def 是非同步函式，裡面才可以用 await。call_next(request) 是「交給下一關處理」。
    async def check_client(request, call_next):
        # request.client is the TCP peer; uvicorn ignores X-Forwarded-For unless it comes from this computer.
        if not request.client or request.client.host not in allowed_clients:
            return JSONResponse({'detail': '請從課程網址開啟本站。', 'code': 'direct_access'}, status_code=403)
        # await：等下一關處理完。等的時候，伺服器可以先去處理別人的請求。
        return await call_next(request)
    return check_client


# 【說明】middleware：回應送出去之前，統一加上安全標頭（F12 → Headers → Response Headers 看得到）。
async def browser_security_headers(request, call_next):
    # 先讓 API 處理完、拿到回應，下面再加標頭。
    response = await call_next(request)
    # setdefault: a route may send a stricter policy (task attachments are served as sandboxed documents).
    response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    # nosniff：不讓瀏覽器亂猜檔案類型；X-Frame-Options：不讓別的網站把我們的頁面嵌進去。
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    # Pages, scripts and styles are revalidated on every load (ETag -> 304 when unchanged). Without this a
    # browser may reuse an old cached module next to a new one after a deploy, and the page stops working.
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


# 【說明】格式檢查沒過時（422），把英文錯誤換成中文訊息，再回傳給前端。
async def validation_error(request, exc):
    # Never reflect submitted input (especially passwords) in error responses.
    errors = {}
    for error in exc.errors():
        location = [str(part) for part in error['loc'] if isinstance(part, str)]
        # A problem inside a list (one link, one attribute) is reported on the list itself.
        field = next((part for part in ('links', 'attributes') if part in location), location[-1] if location else 'body')
        errors[field] = FIELD_MESSAGES.get(field, '此欄位格式或長度不正確。')
    return JSONResponse(status_code=422, content={'detail': '請修正表單欄位後再送出。', 'errors': errors})


# 【說明】回傳一個「處理 404 的函式」。包一層是為了把 auth 帶進去使用。
def friendly_not_found_for(auth):
    # 【說明】打錯網頁網址時顯示好看的 404 頁；API 的 404 則照常回傳 JSON。
    async def friendly_not_found(request, exc):
        """需求 9: a page that does not exist gets an explanation and a way back; the API keeps its JSON answers."""
        # 三個條件都成立才顯示網頁：是 404、不是 API、瀏覽器要的是 HTML。
        wants_page = (exc.status_code == 404 and request.method == 'GET' and '/api/' not in request.url.path
                      and 'text/html' in request.headers.get('accept', '') and NOT_FOUND_PAGE.is_file())
        if not wants_page:
            return await http_exception_handler(request, exc)
        # A <base> makes the page's css/ and js/ links work at any depth, below the course host's prefix too.
        base = html.escape(auth.settings.cookie_path or '/', quote=True)
        page = NOT_FOUND_PAGE.read_text(encoding='utf-8').replace('<head>', f'<head>\n  <base href="{base}">', 1)
        return HTMLResponse(page, status_code=404, headers={'Cache-Control': 'no-store'})
    return friendly_not_found


# 【說明】展示頁分享到社群時的標題與圖片（展示頁已停用）。
def showcase_preview(database_path, auth, public_id):
    """Title, description and picture for a showcase link preview, or None (nothing public, or no such page)."""
    handle = public_id.lower().lstrip('@')
    if not public_id or len(handle) > 32:
        return None
    connection = sqlite3.connect(database_path, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        owner = connection.execute('''SELECT s.user_id, s.bio, u.display_name FROM showcases s JOIN users u ON u.id = s.user_id
            WHERE s.public_id = ? OR s.handle = ?''', (public_id, handle)).fetchone()
        if not owner:
            return None
        project = connection.execute('''SELECT v.tagline, i.cover_file_id FROM projects p
            JOIN project_publications v ON v.project_id = p.id AND v.is_public = 1
            LEFT JOIN project_info i ON i.project_id = p.id
            WHERE p.owner_key = ? ORDER BY i.cover_file_id IS NULL, p.updated_at DESC LIMIT 1''',
            (auth.owner_key(owner['user_id']),)).fetchone()
    except sqlite3.Error:
        return None
    finally:
        connection.close()
    if not project:
        return None
    return {'title': f"{owner['display_name']} 的遊戲設計展示頁 — PLAYGROUND",
            'description': owner['bio'] or project['tagline'] or '在 PLAYGROUND 公開的遊戲設計專案。',
            'image': f"api/public-files/{project['cover_file_id']}" if project['cover_file_id'] else None}


# 【說明】展示頁的網頁路由（展示頁已停用）。
def add_showcase_page(app, path, auth):
    # 【說明】把設計者名稱放進展示頁的 <head>，分享連結時就有預覽。
    @app.get('/showcase.html', include_in_schema=False)
    def showcase_page(u: str = ''):
        """需求 113: a shared showcase link shows the designer's name, a line about them and a picture."""
        page = (ROOT / 'web目錄' / 'showcase.html').read_text(encoding='utf-8')
        meta = showcase_preview(path, auth, u)
        if meta:
            base = auth.settings.public_url or ''
            tags = [f'<meta property="og:title" content="{html.escape(meta["title"])}">',
                    f'<meta property="og:description" content="{html.escape(meta["description"])}">',
                    '<meta property="og:type" content="profile">', '<meta name="twitter:card" content="summary_large_image">']
            if meta['image'] and base:
                tags.append(f'<meta property="og:image" content="{html.escape(base + meta["image"])}">')
            page = page.replace('<title>PLAYGROUND — 設計者展示頁</title>',
                                f'<title>{html.escape(meta["title"])}</title>\n  ' + '\n  '.join(tags), 1)
        return HTMLResponse(page, headers={'Cache-Control': 'no-cache'})


# 【說明】組裝整個後端。參數都有預設值 None，所以正式執行時不用傳；測試時可以傳入暫存資料庫。
def create_app(database_path=None, settings=None, google_exchange=None, allowed_clients=None):
    # No /docs, /redoc or /openapi.json: the public site must not list every API to visitors.
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    # A or B or C：從左到右，用第一個「有值」的。這裡依序是：傳進來的 → 環境變數 → 預設位置。
    path = Path(database_path or os.environ.get('PLAYGROUND_DB') or ROOT / 'data' / 'playground.sqlite3')
    auth = AuthService(path, settings or AuthSettings.from_env(), google_exchange=google_exchange)
    # 下面兩行是裝上 middleware。
    if allowed_clients is not None:
        app.middleware('http')(only_from(allowed_clients))
    app.middleware('http')(browser_security_headers)
    register_auth_errors(app)
    app.add_exception_handler(RequestValidationError, validation_error)
    app.add_exception_handler(StarletteHTTPException, friendly_not_found_for(auth))
    app.state.database_path = path

    # include_router：把每個檔案的 API 裝進來。漏掉一行，那個檔案的 API 就全部變成 404。
    # include_router：把每個檔案的 API 裝進網站。每一行對應一個 xxx_api.py。
    app.include_router(create_auth_router(auth))
    app.include_router(create_project_router(path, auth))
    app.include_router(create_member_router(path, auth))
    app.include_router(create_work_router(path, auth))
    app.include_router(create_course_router(path, auth.settings.cookie_path,
                                            f'{auth.settings.cookie_prefix}_profile_cookie_demo'))
    app.include_router(create_showcase_router(path, auth))
    app.include_router(create_files_router(path, auth))
    app.include_router(create_public_files_router(path))
    app.include_router(create_playtest_router(path, auth))
    app.include_router(create_devlog_router(path, auth))
    app.include_router(create_progress_router(path, auth))
    app.include_router(create_version_router(path, auth))
    app.include_router(create_notify_router(path, auth))
    app.include_router(create_team_router(path, auth))
    app.include_router(create_project_tools_router(path, auth))
    app.include_router(create_community_router(path, auth))
    app.include_router(create_export_router(path, auth))
    # 【停用】展示頁：分享連結的預覽資訊
    # add_showcase_page(app, path, auth)
    # 【停用結束】展示頁
    # API routes must come before the catch-all static mount.
    # 上面的 API 都沒對到，才把網址當成「web目錄」裡的檔案，所以這行必須放在最後。
    # 其他網址都當成檔案，到「web目錄」裡找。要放在最後，才不會搶走 API 的網址。
    app.mount("/", StaticFiles(directory=ROOT / "web目錄", html=True), name="site")
    return app


# 真正建立 app。啟動指令 uvicorn server:app 的意思就是「server.py 裡面的 app」。
app = create_app(allowed_clients=allowed_clients_from_env())
# 需求 123–125: email reminders run beside the real server only (tests build their own app and send nothing).
# 【停用】Email 通知：不啟動寄信的背景執行緒
# app.router.on_startup.append(lambda: start_reminder_thread(app.state.database_path))
