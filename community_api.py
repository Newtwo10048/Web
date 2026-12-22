"""Feedback from players (需求 90、91、111) and following designers (需求 115).

- Each project gets a random feedback link (feedback.html?p=REF). Anyone with the link can answer without
  logging in: a rating, what they liked, where they got stuck, a message, and whether they want to playtest.
  Answers wait for the owner: approved ones appear on the public showcase (需求 111, comments are moderated).
- The owner sees a summary (count, average rating, playtest requests) and can turn an answer into a task.
- Signed-in members can follow designers' showcases and filter the designer list to the ones they follow.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4
import hashlib
import secrets
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from access import resolve
from auth_api import ApiProblem, FixedWindowRateLimiter
from project_models import no_control_characters, single_line

REF_LENGTH = 12
MAX_FEEDBACK = 500
Name = Annotated[str, Field(max_length=30), AfterValidator(single_line)]
Answer = Annotated[str, Field(max_length=1000), AfterValidator(no_control_characters)]


class FeedbackInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Name = ''
    rating: int | None = Field(default=None, ge=1, le=5)
    liked: Answer = ''
    stuck: Answer = ''
    message: Answer = ''
    wants_playtest: bool = False
    website: str = Field(default='', max_length=200)   # a field people never see: bots fill it in


# A Google Form the designer uses instead of the built-in one: only Google Forms addresses, over https.
GOOGLE_FORM = r'^(https://(docs\.google\.com/forms/|forms\.gle/)[^\s<>"]+)?$'


class FeedbackFormInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    url: str = Field(default='', max_length=500, pattern=GOOGLE_FORM)


class FeedbackUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    status: Literal['pending', 'approved', 'hidden']


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


def ensure_ref(db, project_id):
    row = db.execute('SELECT ref FROM project_refs WHERE project_id = ?', (project_id,)).fetchone()
    if row:
        return row[0]
    for _ in range(5):
        ref = secrets.token_urlsafe(9)[:REF_LENGTH].replace('-', 'x').replace('_', 'y')
        try:
            db.execute('INSERT INTO project_refs (project_id, ref) VALUES (?, ?)', (project_id, ref))
            return ref
        except sqlite3.IntegrityError:
            continue
    raise HTTPException(503, '暫時無法建立回饋表連結，請稍後再試。')


def feedback_summary(db, project_id):
    row = db.execute('''SELECT COUNT(*) AS count, AVG(rating) AS average, SUM(wants_playtest) AS wants,
            SUM(status = 'pending') AS pending FROM project_feedback WHERE project_id = ?''', (project_id,)).fetchone()
    return {'count': row['count'], 'average': round(row['average'], 1) if row['average'] is not None else None,
            'wants_playtest': row['wants'] or 0, 'pending': row['pending'] or 0}


def public_feedback(db, project_id, limit=10):
    return [dict(row) for row in db.execute('''SELECT name, rating, liked, message, created_at FROM project_feedback
        WHERE project_id = ? AND status = 'approved' ORDER BY created_at DESC LIMIT ?''', (project_id, limit))]


def create_community_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(tags=['Feedback and follows'])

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

    with database() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS project_refs (
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                ref TEXT NOT NULL UNIQUE
            );
            -- The project's own Google Form, when it uses one (kept when the feedback link is renewed).
            CREATE TABLE IF NOT EXISTS project_feedback_forms (
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                url TEXT NOT NULL CHECK (length(url) <= 500)
            );
            CREATE TABLE IF NOT EXISTS project_feedback (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 30),
                rating INTEGER CHECK (rating BETWEEN 1 AND 5),
                liked TEXT NOT NULL DEFAULT '' CHECK (length(liked) <= 1000),
                stuck TEXT NOT NULL DEFAULT '' CHECK (length(stuck) <= 1000),
                message TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 1000),
                wants_playtest INTEGER NOT NULL DEFAULT 0 CHECK (wants_playtest IN (0, 1)),
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'hidden')),
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS project_feedback_by_project ON project_feedback(project_id, created_at);
            CREATE TABLE IF NOT EXISTS showcase_follows (
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                public_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_id, public_id)
            );
        ''')

    def owned(db, project_id, key):
        resolve(db, project_id, key)   # owner or teammate (需求 102); viewers only read

    def form_url(db, project_id):
        row = db.execute('SELECT url FROM project_feedback_forms WHERE project_id = ?', (project_id,)).fetchone()
        return row[0] if row else ''

    def by_ref(db, ref):
        row = db.execute('''SELECT p.id, p.name, p.genre FROM project_refs r JOIN projects p ON p.id = r.project_id
            WHERE r.ref = ?''', (ref,)).fetchone()
        if not row:
            raise HTTPException(404, '找不到這份回饋表，連結可能已失效。')
        return row

    # ── Public: the feedback form (no login) ──────────────────────────────────────────────────
    @router.get('/api/feedback-forms/{ref}')
    def form(ref: str):
        with database() as db:
            project = by_ref(db, ref)
            # form_url: the designer collects answers in a Google Form; the page sends players there.
            return {'name': project['name'], 'genre': project['genre'], 'form_url': form_url(db, project['id'])}

    @router.post('/api/feedback-forms/{ref}', status_code=201)
    def answer(ref: str, body: FeedbackInput, request: Request):
        auth.check_origin(request)   # another site cannot post answers from its own pages
        client = hashlib.sha256((request.client.host if request.client else '').encode()).hexdigest()[:16]
        retry_after = rate_limiter.retry_after(request, f'feedback:{client}', limit=5)
        if retry_after is not None:
            raise ApiProblem(429, '送出得太頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        if not (body.rating or body.liked or body.stuck or body.message or body.wants_playtest):
            raise HTTPException(422, '請至少填一題再送出。')
        with database() as db:
            project = by_ref(db, ref)
            if body.website:   # a bot: pretend it worked
                return {'received': True}
            if db.execute('SELECT COUNT(*) FROM project_feedback WHERE project_id = ?', (project['id'],)).fetchone()[0] >= MAX_FEEDBACK:
                raise HTTPException(409, '這份回饋表已經收滿了，謝謝你！')
            db.execute('''INSERT INTO project_feedback (id, project_id, name, rating, liked, stuck, message, wants_playtest,
                    status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)''',
                       # Feedback is anonymous: a name sent by an old form is not kept.
                       (uuid4().hex, project['id'], '', body.rating, body.liked, body.stuck, body.message,
                        int(body.wants_playtest), now_iso()))
        return {'received': True}

    # ── Owner: the answers, a summary, and moderation ──────────────────────────────────────────
    @router.get('/api/projects/{project_id}/feedback')
    def list_feedback(project_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            owned(db, project_id, key)
            ref = ensure_ref(db, project_id)
            items = [dict(row, wants_playtest=bool(row['wants_playtest'])) for row in db.execute(
                'SELECT * FROM project_feedback WHERE project_id = ? ORDER BY created_at DESC', (project_id,))]
            return {'ref': ref, 'items': items, 'summary': feedback_summary(db, project_id), 'form_url': form_url(db, project_id)}

    # 【停用】改用 Google 表單收回饋、回饋公開／不公開：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.put('/api/projects/{project_id}/feedback-form')
    # def set_form(project_id: str, body: FeedbackFormInput, request: Request):
    #     """Use a Google Form for feedback (an empty url goes back to the built-in form)."""
    #     key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
    #     with database() as db:
    #         owned(db, project_id, key)
    #         db.execute('DELETE FROM project_feedback_forms WHERE project_id = ?', (project_id,))
    #         if body.url:
    #             db.execute('INSERT INTO project_feedback_forms (project_id, url) VALUES (?, ?)', (project_id, body.url))
    #     return {'form_url': body.url}

    # @router.patch('/api/projects/{project_id}/feedback/{feedback_id}')
    # def moderate(project_id: str, feedback_id: str, body: FeedbackUpdate, request: Request):
    #     key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
    #     with database() as db:
    #         owned(db, project_id, key)
    #         if not db.execute('UPDATE project_feedback SET status = ? WHERE id = ? AND project_id = ?',
    #                           (body.status, feedback_id, project_id)).rowcount:
    #             raise HTTPException(404, '找不到這則回饋。')
    #     return {'id': feedback_id, 'status': body.status}
    # 【停用結束】改用 Google 表單收回饋

    @router.delete('/api/projects/{project_id}/feedback/{feedback_id}')
    def remove(project_id: str, feedback_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        with database() as db:
            owned(db, project_id, key)
            if not db.execute('DELETE FROM project_feedback WHERE id = ? AND project_id = ?', (feedback_id, project_id)).rowcount:
                raise HTTPException(404, '找不到這則回饋。')
        return {'id': feedback_id, 'deleted': True}

    # 【停用】換一個回饋連結：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.post('/api/projects/{project_id}/feedback-link')
    # def new_link(project_id: str, request: Request):
    #     """A new link; the old one stops working (e.g. after it was shared too widely)."""
    #     key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
    #     with database() as db:
    #         owned(db, project_id, key)
    #         db.execute('DELETE FROM project_refs WHERE project_id = ?', (project_id,))
    #         return {'ref': ensure_ref(db, project_id)}
    # 【停用結束】換一個回饋連結

    # ── Following designers (需求 115) ───────────────────────────────────────────────────────
    # 【停用】追蹤設計者：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/api/following')
    # def following(request: Request):
    #     session = auth.require_session(request)
    #     with database() as db:
    #         return {'items': [row[0] for row in db.execute(
    #             'SELECT public_id FROM showcase_follows WHERE user_id = ? ORDER BY created_at DESC', (session.user_id,))]}

    # @router.put('/api/following/{public_id}')
    # def follow(public_id: str, request: Request):
    #     session = auth.require_session(request, csrf=True)
    #     if not 3 <= len(public_id) <= 32:
    #         raise HTTPException(404, '找不到這個展示頁。')
    #     with database() as db:
    #         if db.execute('SELECT COUNT(*) FROM showcase_follows WHERE user_id = ?', (session.user_id,)).fetchone()[0] >= 200:
    #             raise HTTPException(409, '最多追蹤 200 位設計者。')
    #         db.execute('INSERT OR IGNORE INTO showcase_follows (user_id, public_id, created_at) VALUES (?, ?, ?)',
    #                    (session.user_id, public_id, now_iso()))
    #     return {'public_id': public_id, 'following': True}

    # @router.delete('/api/following/{public_id}')
    # def unfollow(public_id: str, request: Request):
    #     session = auth.require_session(request, csrf=True)
    #     with database() as db:
    #         db.execute('DELETE FROM showcase_follows WHERE user_id = ? AND public_id = ?', (session.user_id, public_id))
    #     return {'public_id': public_id, 'following': False}
    # 【停用結束】追蹤設計者

    return router
