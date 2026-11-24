"""W07 public summaries and W08 non-persistent form validation."""
from contextlib import closing
import re
import sqlite3
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator


EMAIL_PATTERN = r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*"


class RegistrationCheck(BaseModel):
    model_config = ConfigDict(extra='forbid')
    username: str = Field(min_length=2, max_length=40)
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)

    @field_validator('username', 'email', mode='before')
    @classmethod
    def trim_text(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator('email')
    @classmethod
    def valid_email(cls, value):
        if not re.fullmatch(EMAIL_PATTERN, value):
            raise ValueError('invalid email')
        return value

    @field_validator('password')
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError('blank password')
        return value


def create_course_router(path):
    """W07: public summary of the design projects (no login), read by the sidebar and the dashboard cards."""
    router = APIRouter()
    categories = [(1, '全部專案', None), (2, '卡牌遊戲', 'card'), (3, '桌上遊戲', 'board'), (4, '電子遊戲', 'video')]

    @router.get('/api/root')
    def summaries():
        with closing(sqlite3.connect(path)) as db:
            return {'items': [dict(cid=cid, name=name, n=db.execute(
                'SELECT COUNT(*) FROM projects WHERE (? IS NULL OR genre = ?)', (genre, genre)
            ).fetchone()[0]) for cid, name, genre in categories]}

    @router.get('/api/root/co/{cid}')
    def category(cid: int):
        selected = next((row for row in categories if row[0] == cid), None)
        if selected is None:
            raise HTTPException(404, '找不到此分類。')
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            # Exactly the four public columns; the summary and the owner stay private.
            rows = db.execute('SELECT name, genre, stage, updated_at FROM projects WHERE (? IS NULL OR genre = ?) '
                              'ORDER BY updated_at DESC, id', (selected[2], selected[2])).fetchall()
            return {'items': [dict(row) for row in rows]}

    @router.post('/api/forms/registration-check')
    def registration_check(data: RegistrationCheck):
        return {'username': data.username, 'account_created': False, 'message': '驗證成功；此練習不建立帳號，也不儲存密碼。'}

    return router
