from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import os
from auth_api import AuthService, AuthSettings, create_auth_router, load_env_file, register_auth_errors
from project_api import create_project_router, create_member_router
from work_api import create_work_router
from course_api import create_course_router
from showcase_api import create_showcase_router
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

ROOT = Path(__file__).parent
# Google client secret lives in .env, which .gitignore keeps out of git.
# Tests point PLAYGROUND_ENV_FILE at an empty file so a personal .env cannot change their results.
load_env_file(os.environ.get('PLAYGROUND_ENV_FILE') or ROOT / '.env')


def create_app(database_path=None, settings=None, google_exchange=None):
    app = FastAPI()
    path = Path(database_path or os.environ.get('PLAYGROUND_DB') or ROOT / 'data' / 'playground.sqlite3')
    auth = AuthService(path, settings or AuthSettings.from_env(), google_exchange=google_exchange)

    @app.middleware("http")
    async def browser_security_headers(request, call_next):
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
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
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        # Pages, scripts and styles are revalidated on every load (ETag -> 304 when unchanged). Without this a
        # browser may reuse an old cached module next to a new one after a deploy, and the page stops working.
        response.headers.setdefault("Cache-Control", "no-cache")
        return response

    register_auth_errors(app)
    app.include_router(create_auth_router(auth))
    app.include_router(create_project_router(path, auth))
    app.include_router(create_member_router(path, auth))
    app.include_router(create_work_router(path, auth))
    app.include_router(create_course_router(path, auth.settings.cookie_path,
                                            f'{auth.settings.cookie_prefix}_profile_cookie_demo'))
    app.include_router(create_showcase_router(path, auth))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        # Never reflect submitted input (especially passwords) in error responses.
        messages = {'username': '名稱須為 2–40 個字元。', 'email': '請輸入有效的 Email（最多 254 字元）。',
                    'password': '密碼須為 8–128 個字元，且不可全為空白。',
                    'name': '專案名稱必填，最多 60 個字元，且不可換行。', 'genre': '請選擇遊戲類型。',
                    'stage': '請選擇目前進度。', 'summary': '簡介最多 300 個字元，且不可包含控制字元。',
                    'display_name': '顯示名稱須為 1–30 個字元，且不可包含控制字元。',
                    'is_public': '公開設定只能是公開或不公開。', 'tagline': '一句話介紹最多 80 個字元，且不可換行。',
                    'bio': '自我介紹最多 160 個字元，且不可包含控制字元。',
                    'body': '請至少送出一個要修改的欄位，且值不可為 null。'}
        errors = {}
        for error in exc.errors():
            field = str(error['loc'][-1])
            errors[field] = messages.get(field, '此欄位格式或長度不正確。')
        return JSONResponse(status_code=422, content={'detail': '請修正表單欄位後再送出。', 'errors': errors})
    # API routes must come before the catch-all static mount.
    app.mount("/", StaticFiles(directory=ROOT / "web目錄", html=True), name="site")
    return app


app = create_app()
