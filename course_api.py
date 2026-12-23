# 【說明】course_api.py：課程練習用的 API（公開專案統計、註冊表單檢查、HttpOnly Cookie 練習），和主要功能分開。
"""Public project summaries, non-persistent form checks, and browser-cookie settings."""
from contextlib import closing
import re
import sqlite3
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator


# 正規表示式：描述 Email 該長什麼樣子的規則。登入的 auth_api.py 也用這一條。
EMAIL_PATTERN = r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*"
COOKIE_DEMO_NAME = 'cookie_demo'
COOKIE_DEMO_VALUE = 'practice-only'
COOKIE_DEMO_MAX_AGE = 300


# 【說明】註冊練習表單可以送的欄位。extra='forbid'：多送其他欄位會被擋下（422）。
class RegistrationCheck(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(min_length=2, max_length=40)
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)

    # 【說明】檢查前先去掉頭尾空白。mode='before' 表示在檢查長度之前執行。
    @field_validator('username', 'email', mode='before')
    @classmethod
    def trim_text(cls, value):
        return value.strip() if isinstance(value, str) else value

    # 【說明】不符合 Email 格式就丟出 ValueError，FastAPI 會變成 422 回應。
    @field_validator('email')
    @classmethod
    def valid_email(cls, value):
        if not re.fullmatch(EMAIL_PATTERN, value):
            raise ValueError('invalid email')
        return value

    # 【說明】密碼不能全部是空白。
    @field_validator('password')
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError('blank password')
        return value


# Only projects their owners published, and not those of demo identities (listed = 0), reach the overview.
LISTED_PROJECTS = ('FROM projects p JOIN project_publications v ON v.project_id = p.id '
                   'WHERE v.is_public = 1 AND v.listed = 1 AND (? IS NULL OR p.genre = ?)')


# 【說明】建立這個檔案的 router，由 server.py 裝上去。categories 是總覽上的四個分類。
def create_course_router(path, cookie_path='/', cookie_name=COOKIE_DEMO_NAME):
    """Public project summaries (no login), read by the sidebar and dashboard cards."""
    router = APIRouter()
    categories = [(1, '全部專案', None), (2, '卡牌遊戲', 'card'), (3, '桌上遊戲', 'board'), (4, '電子遊戲', 'video')]

    # 【說明】GET api/root：每個分類各有幾個公開專案。前端 course-progress.js 用來畫總覽的卡片。
    @router.get('/api/root')
    def summaries():
        with closing(sqlite3.connect(path)) as db:
            return {'items': [dict(cid=cid, name=name, n=db.execute(
                f'SELECT COUNT(*) {LISTED_PROJECTS}', (genre, genre)
            ).fetchone()[0]) for cid, name, genre in categories]}

    # 【說明】GET api/root/co/{cid}：某個分類的公開專案清單。{cid} 是網址裡的分類編號。
    @router.get('/api/root/co/{cid}')
    def category(cid: int):
        # next(..., None)：找第一個符合的，找不到就是 None。
        selected = next((row for row in categories if row[0] == cid), None)
        if selected is None:
            raise HTTPException(404, '找不到此分類。')
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            # Exactly the four public columns; the summary and the owner stay private.
            rows = db.execute(f'SELECT p.name, p.genre, p.stage, p.updated_at {LISTED_PROJECTS} '
                              'ORDER BY p.updated_at DESC, p.id', (selected[2], selected[2])).fetchall()
            return {'items': [dict(row) for row in rows]}

    # 【說明】POST：只檢查格式並回傳結果，不會真的建立帳號，也不存密碼。
    @router.post('/api/forms/registration-check')
    def registration_check(data: RegistrationCheck):
        return {'username': data.username, 'account_created': False, 'message': '驗證成功；此練習不建立帳號，也不儲存密碼。'}

    # 【說明】POST：請瀏覽器存一個 5 分鐘的練習 Cookie。httponly=True 表示 JavaScript 讀不到它。
    @router.post('/api/cookie-demo/set')
    def set_cookie_demo():
        response = JSONResponse({'set': True}, headers={'Cache-Control': 'no-store'})
        response.set_cookie(cookie_name, COOKIE_DEMO_VALUE, max_age=COOKIE_DEMO_MAX_AGE, path=cookie_path,
                            secure=True, httponly=True, samesite='Lax')
        return response

    # 【說明】GET：看瀏覽器這次有沒有把練習 Cookie 自動帶回來。
    @router.get('/api/cookie-demo/check')
    def check_cookie_demo(request: Request):
        return JSONResponse({'received': request.cookies.get(cookie_name) == COOKIE_DEMO_VALUE},
                            headers={'Cache-Control': 'no-store'})

    # 【說明】POST：清除練習 Cookie。path 等設定要和建立時一樣，才刪得掉。
    @router.post('/api/cookie-demo/clear')
    def clear_cookie_demo():
        response = JSONResponse({'cleared': True}, headers={'Cache-Control': 'no-store'})
        response.delete_cookie(cookie_name, path=cookie_path, secure=True, httponly=True, samesite='Lax')
        return response

    return router
