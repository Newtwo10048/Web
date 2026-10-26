from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import os
from trade_api import create_trade_router
from course_api import create_course_router
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

ROOT = Path(__file__).parent


def create_app(database_path=None):
    app = FastAPI()
    path = database_path or os.environ.get('PLAYGROUND_DB') or ROOT / 'data' / 'trade.sqlite3'
    app.include_router(create_trade_router(Path(path)))
    app.include_router(create_course_router(Path(path)))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        # Never reflect submitted input (especially passwords) in error responses.
        messages = {'username': '名稱須為 2–40 個字元。', 'email': '請輸入有效的 Email（最多 254 字元）。',
                    'password': '密碼須為 8–128 個字元，且不可全為空白。',
                    'name': '卡名必填，最多 80 個字元。', 'price': '售價須為 1–100000 的整數。',
                    'wanted': '請填寫想交換的卡牌，最多 100 個字元。'}
        errors = {}
        for error in exc.errors():
            field = str(error['loc'][-1])
            errors[field] = messages.get(field, '此欄位格式或長度不正確。')
        return JSONResponse(status_code=422, content={'detail': '請修正表單欄位後再送出。', 'errors': errors})
    # API routes must come before the catch-all static mount.
    app.mount("/", StaticFiles(directory=ROOT / "web目錄", html=True), name="site")
    return app


app = create_app()
