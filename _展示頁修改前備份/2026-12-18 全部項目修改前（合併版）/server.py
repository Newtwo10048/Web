from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import os
from auth_api import AuthService, AuthSettings, create_auth_router, load_env_file, register_auth_errors
from project_api import create_project_router, create_member_router
from work_api import create_work_router
from course_api import create_course_router
from showcase_api import create_showcase_router
from files_api import create_files_router
from playtest_api import create_playtest_router
from export_api import create_export_router
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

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
}


def allowed_clients_from_env(env=None):
    """Addresses that may connect, or None for no limit (no public URL, or PLAYGROUND_PROXY_IPS=*)."""
    env = os.environ if env is None else env
    if not env.get('PLAYGROUND_PUBLIC_URL', '').strip():
        return None
    proxies = env.get('PLAYGROUND_PROXY_IPS', '').strip() or COURSE_PROXY
    if proxies == '*':
        return None
    return frozenset(LOOPBACK) | {address.strip() for address in proxies.split(',') if address.strip()}


def only_from(allowed_clients):
    async def check_client(request, call_next):
        # request.client is the TCP peer; uvicorn ignores X-Forwarded-For unless it comes from this computer.
        if not request.client or request.client.host not in allowed_clients:
            return JSONResponse({'detail': '請從課程網址開啟本站。', 'code': 'direct_access'}, status_code=403)
        return await call_next(request)
    return check_client


async def browser_security_headers(request, call_next):
    response = await call_next(request)
    # setdefault: a route may send a stricter policy (task attachments are served as sandboxed documents).
    response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    # Pages, scripts and styles are revalidated on every load (ETag -> 304 when unchanged). Without this a
    # browser may reuse an old cached module next to a new one after a deploy, and the page stops working.
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


async def validation_error(request, exc):
    # Never reflect submitted input (especially passwords) in error responses.
    errors = {}
    for error in exc.errors():
        location = [str(part) for part in error['loc'] if isinstance(part, str)]
        # A problem inside a list (one link, one attribute) is reported on the list itself.
        field = next((part for part in ('links', 'attributes') if part in location), location[-1] if location else 'body')
        errors[field] = FIELD_MESSAGES.get(field, '此欄位格式或長度不正確。')
    return JSONResponse(status_code=422, content={'detail': '請修正表單欄位後再送出。', 'errors': errors})


def create_app(database_path=None, settings=None, google_exchange=None, allowed_clients=None):
    # No /docs, /redoc or /openapi.json: the public site must not list every API to visitors.
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    path = Path(database_path or os.environ.get('PLAYGROUND_DB') or ROOT / 'data' / 'playground.sqlite3')
    auth = AuthService(path, settings or AuthSettings.from_env(), google_exchange=google_exchange)
    if allowed_clients is not None:
        app.middleware('http')(only_from(allowed_clients))
    app.middleware('http')(browser_security_headers)
    register_auth_errors(app)
    app.add_exception_handler(RequestValidationError, validation_error)

    app.include_router(create_auth_router(auth))
    app.include_router(create_project_router(path, auth))
    app.include_router(create_member_router(path, auth))
    app.include_router(create_work_router(path, auth))
    app.include_router(create_course_router(path, auth.settings.cookie_path,
                                            f'{auth.settings.cookie_prefix}_profile_cookie_demo'))
    app.include_router(create_showcase_router(path, auth))
    app.include_router(create_files_router(path, auth))
    app.include_router(create_playtest_router(path, auth))
    app.include_router(create_export_router(path, auth))
    # API routes must come before the catch-all static mount.
    app.mount("/", StaticFiles(directory=ROOT / "web目錄", html=True), name="site")
    return app


app = create_app(allowed_clients=allowed_clients_from_env())
