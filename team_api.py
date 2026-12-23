# 【說明】team_api.py：團隊協作（邀請、成員、在線、分享）。【這個功能已停用】下面的 API 都在註解裡。
"""Working together on a project (需求 102–107).

- 102 invite links with a role (可編輯 / 只能看); the owner changes roles or removes people; a teammate can leave.
- 103 presence: each open workspace says where it is every 30 seconds, so others see 「小華 正在看板」.
- 104 @mentions in task comments (project_api.py) show up here and in the 🔔.
- 105 the activity log: who changed what, from the task events and GDD revisions.
- 106 「指派給我」: open tasks whose assignee is my display name, across every project I can open.
- 107 a read-only link for a teacher or a publisher: no login, nothing published to the showcase, revocable.
"""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal
import hashlib
import json
import secrets
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from access import ensure_member_tables, project_role, resolve, team_of
from auth_api import ApiProblem, FixedWindowRateLimiter

INVITE_DAYS = 7
MAX_MEMBERS = 20
PRESENCE_SECONDS = 70
PANELS = {'ideas': 'GDD', 'kanban': '看板', 'playtests': '試玩紀錄', 'devlog': '開發日誌', 'progress': '進度與統計',
          'source': '檔案與連結', 'canvas': '靈感畫布', 'decks': '卡牌與牌組'}


# 【說明】邀請連結的欄位。
class InviteInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    role: Literal['editor', 'viewer'] = 'editor'


# 【說明】修改成員角色的欄位。
class RoleInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    role: Literal['editor', 'viewer']


# 【說明】回報「我正在看哪一頁」的欄位。
class PresenceInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    panel: str = Field(default='', max_length=20, pattern=r'^[a-z]*$')


# 【說明】邀請碼只存雜湊值。
def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


# 【說明】現在時間。
def now():
    return datetime.now(timezone.utc)


# 【說明】組裝團隊的 API（現在裡面是空的）。
def create_team_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(tags=['Teams'])

    # 【說明】開資料庫。
    @contextmanager
    def database():
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys = ON')
        try:
            with connection:
                ensure_member_tables(connection)
                yield connection
        finally:
            connection.close()

    # 【說明】檢查登入、CSRF、次數。
    def caller(request, csrf=False, bucket='team', limit=60):
        session = auth.require_session(request, csrf=csrf)
        key = auth.owner_key(session.user_id)
        if csrf:
            retry_after = rate_limiter.retry_after(request, f'{bucket}:{key}', limit=limit)
            if retry_after is not None:
                raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        return session, key

    # 【說明】給前端用的成員代號，不直接給真正的 key。
    def member_id(key):
        return key[:16]

    # 【說明】這個專案的成員名單。
    def team(db, project_id, key):
        role = project_role(db, project_id, key)
        people = [{'id': member_id(person['key']), 'name': person['name'] or '（沒有名字）', 'role': person['role'],
                   'me': person['key'] == key} for person in team_of(db, project_id, auth.owner_key)]
        answer = {'my_role': role, 'people': people}
        if role == 'owner':
            answer['invites'] = [{'role': row['role'], 'expires_at': row['expires_at']} for row in db.execute(
                'SELECT role, expires_at FROM project_invites WHERE project_id = ? AND expires_at > ? ORDER BY created_at',
                (project_id, now().isoformat()))]
            share = db.execute('SELECT token, created_at FROM project_shares WHERE project_id = ?', (project_id,)).fetchone()
            answer['share'] = {'token': share['token'], 'created_at': share['created_at']} if share else None
        return answer

    # 【停用】團隊協作（成員、邀請、權限、在線、活動、指派、提及）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/api/projects/{project_id}/team')
    # def get_team(project_id: str, request: Request):
    #     _, key = caller(request)
    #     with database() as db:
    #         resolve(db, project_id, key, write=False)
    #         return team(db, project_id, key)

    # @router.post('/api/projects/{project_id}/invites', status_code=201)
    # def make_invite(project_id: str, body: InviteInput, request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         resolve(db, project_id, key, owner_only=True)
    #         db.execute('DELETE FROM project_invites WHERE expires_at <= ?', (now().isoformat(),))
    #         if db.execute('SELECT COUNT(*) FROM project_invites WHERE project_id = ?', (project_id,)).fetchone()[0] >= 20:
    #             raise HTTPException(409, '有效的邀請連結太多了，請先撤銷舊的。')
    #         token = secrets.token_urlsafe(24)
    #         expires = (now() + timedelta(days=INVITE_DAYS)).isoformat()
    #         db.execute('INSERT INTO project_invites (token_hash, project_id, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    #                    (digest(token), project_id, body.role, now().isoformat(), expires))
    #         return {'token': token, 'role': body.role, 'expires_at': expires}

    # @router.delete('/api/projects/{project_id}/invites')
    # def revoke_invites(project_id: str, request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         resolve(db, project_id, key, owner_only=True)
    #         count = db.execute('DELETE FROM project_invites WHERE project_id = ?', (project_id,)).rowcount
    #         return {'revoked': count}

    # def invite_row(db, token):
    #     row = db.execute('''SELECT i.project_id, i.role, i.expires_at, p.name, p.owner_key FROM project_invites i
    #         JOIN projects p ON p.id = i.project_id WHERE i.token_hash = ?''', (digest(token),)).fetchone()
    #     if not row or row['expires_at'] <= now().isoformat():
    #         raise HTTPException(404, '這個邀請連結不存在或已經過期，請向專案擁有者要一個新的。')
    #     return row

    # @router.get('/api/invites/{token}')
    # def read_invite(token: str, request: Request):
    #     session, key = caller(request)
    #     with database() as db:
    #         row = invite_row(db, token)
    #         owner = next((person['name'] for person in team_of(db, row['project_id'], auth.owner_key) if person['role'] == 'owner'), '')
    #         return {'project': row['name'], 'role': row['role'], 'owner': owner,
    #                 'already': project_role(db, row['project_id'], key), 'project_id': row['project_id']}

    # @router.post('/api/invites/{token}/accept')
    # def accept_invite(token: str, request: Request):
    #     session, key = caller(request, csrf=True, bucket='invite-accept', limit=20)
    #     with database() as db:
    #         row = invite_row(db, token)
    #         current = project_role(db, row['project_id'], key)
    #         if current == 'owner':
    #             raise HTTPException(409, '這是你自己的專案。')
    #         if not current:
    #             if db.execute('SELECT COUNT(*) FROM project_members WHERE project_id = ?', (row['project_id'],)).fetchone()[0] >= MAX_MEMBERS:
    #                 raise HTTPException(409, f'一個專案最多 {MAX_MEMBERS} 位隊友。')
    #             db.execute('INSERT INTO project_members (project_id, member_key, user_id, role, added_at) VALUES (?, ?, ?, ?, ?)',
    #                        (row['project_id'], key, session.user_id, row['role'], now().isoformat()))
    #         return {'project_id': row['project_id'], 'role': current or row['role']}

    # def find_member(db, project_id, target):
    #     for row in db.execute('SELECT member_key FROM project_members WHERE project_id = ?', (project_id,)):
    #         if member_id(row['member_key']) == target:
    #             return row['member_key']
    #     raise HTTPException(404, '找不到這位隊友。')

    # @router.patch('/api/projects/{project_id}/team/{target}')
    # def change_role(project_id: str, target: str, body: RoleInput, request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         resolve(db, project_id, key, owner_only=True)
    #         db.execute('UPDATE project_members SET role = ? WHERE project_id = ? AND member_key = ?',
    #                    (body.role, project_id, find_member(db, project_id, target)))
    #         return team(db, project_id, key)

    # @router.delete('/api/projects/{project_id}/team/{target}')
    # def remove_member(project_id: str, target: str, request: Request):
    #     """The owner removes a teammate; target 'me' leaves the project."""
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         if target == 'me':
    #             if project_role(db, project_id, key) in (None, 'owner'):
    #                 raise HTTPException(409, '擁有者不能離開自己的專案。')
    #             member_key = key
    #         else:
    #             resolve(db, project_id, key, owner_only=True)
    #             member_key = find_member(db, project_id, target)
    #         db.execute('DELETE FROM project_members WHERE project_id = ? AND member_key = ?', (project_id, member_key))
    #         db.execute('DELETE FROM project_presence WHERE project_id = ? AND member_key = ?', (project_id, member_key))
    #         return {'removed': True}

    # @router.post('/api/projects/{project_id}/presence')
    # def presence(project_id: str, body: PresenceInput, request: Request):
    #     """需求 103: I am here (and on this tab); who else is."""
    #     session, key = caller(request, csrf=True, bucket='presence', limit=10)
    #     stamp = now()
    #     with database() as db:
    #         resolve(db, project_id, key, write=False)
    #         db.execute('''INSERT INTO project_presence (project_id, member_key, name, panel, seen_at) VALUES (?, ?, ?, ?, ?)
    #             ON CONFLICT(project_id, member_key) DO UPDATE SET name = excluded.name, panel = excluded.panel,
    #                 seen_at = excluded.seen_at''', (project_id, key, session.display_name[:30], body.panel, stamp.isoformat()))
    #         since = (stamp - timedelta(seconds=PRESENCE_SECONDS)).isoformat()
    #         return {'others': [{'name': row['name'], 'panel': row['panel'], 'panel_name': PANELS.get(row['panel'], '')}
    #                            for row in db.execute('''SELECT name, panel FROM project_presence
    #                                WHERE project_id = ? AND member_key <> ? AND seen_at > ? ORDER BY name''',
    #                                                  (project_id, key, since))]}

    # @router.get('/api/projects/{project_id}/activity')
    # def activity(project_id: str, request: Request):
    #     """需求 105: the latest changes, with who made them."""
    #     _, key = caller(request)
    #     with database() as db:
    #         resolve(db, project_id, key, write=False)
    #         titles = {row['id']: row['title'] for row in db.execute('SELECT id, title FROM project_tasks WHERE project_id = ?', (project_id,))}
    #         items = [{'kind': row['kind'], 'detail': row['detail'], 'actor': row['actor'] if 'actor' in row.keys() else '',
    #                   'task': titles.get(row['task_id'], ''), 'at': row['created_at']} for row in db.execute(
    #             'SELECT * FROM task_events WHERE project_id = ? ORDER BY id DESC LIMIT 60', (project_id,))]
    #         try:
    #             items += [{'kind': 'comment', 'detail': row['text'][:80], 'actor': row['author'], 'task': titles.get(row['task_id'], ''),
    #                        'at': row['created_at']} for row in db.execute(
    #                 'SELECT task_id, author, text, created_at FROM task_comments WHERE project_id = ? ORDER BY created_at DESC LIMIT 30',
    #                 (project_id,))]
    #         except sqlite3.OperationalError:
    #             pass
    #         items.sort(key=lambda item: item['at'], reverse=True)
    #         return {'items': items[:60]}

    # @router.get('/api/my-tasks')
    # def my_tasks(request: Request):
    #     """需求 106: open tasks assigned to my display name, in my projects and the ones I was invited to."""
    #     session, key = caller(request)
    #     name = session.display_name.strip()
    #     if not name:
    #         return {'name': '', 'items': []}
    #     with database() as db:
    #         rows = db.execute('''SELECT t.id, t.title, t.status, t.due_date, t.priority, p.id AS project_id, p.name AS project
    #             FROM project_tasks t JOIN projects p ON p.id = t.project_id
    #             WHERE (p.owner_key = ? OR p.id IN (SELECT project_id FROM project_members WHERE member_key = ?))
    #                 AND t.status <> 'done' AND (t.archived_at IS NULL OR t.archived_at = '') AND lower(trim(t.assignee)) = lower(?)
    #             ORDER BY t.due_date IS NULL, t.due_date, p.name''', (key, key, name)).fetchall()
    #         return {'name': name, 'items': [dict(row) for row in rows]}

    # @router.get('/api/mentions')
    # def mentions(request: Request):
    #     _, key = caller(request)
    #     with database() as db:
    #         try:
    #             rows = db.execute('''SELECT m.id, m.task_id, m.author, m.text, m.created_at, p.id AS project_id, p.name AS project
    #                 FROM project_mentions m JOIN projects p ON p.id = m.project_id
    #                 WHERE m.member_key = ? AND m.seen_at IS NULL ORDER BY m.created_at DESC LIMIT 30''', (key,)).fetchall()
    #         except sqlite3.OperationalError:
    #             rows = []
    #         return {'items': [dict(row) for row in rows]}

    # @router.post('/api/mentions/seen')
    # def mentions_seen(request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         try:
    #             db.execute('UPDATE project_mentions SET seen_at = ? WHERE member_key = ? AND seen_at IS NULL', (now().isoformat(), key))
    #         except sqlite3.OperationalError:
    #             pass
    #         return {'seen': True}
    # 【停用結束】團隊協作（成員、邀請、權限、在線、活動、指派、提及）

    # ── 需求 107: a read-only link ────────────────────────────────────────────────────────────
    # 【停用】唯讀分享：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.post('/api/projects/{project_id}/share')
    # def make_share(project_id: str, request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         resolve(db, project_id, key, owner_only=True)
    #         token = secrets.token_urlsafe(18)
    #         db.execute('''INSERT INTO project_shares (project_id, token, created_at) VALUES (?, ?, ?)
    #             ON CONFLICT(project_id) DO UPDATE SET token = excluded.token, created_at = excluded.created_at''',
    #                    (project_id, token, now().isoformat()))
    #         return {'token': token}

    # @router.delete('/api/projects/{project_id}/share')
    # def stop_share(project_id: str, request: Request):
    #     _, key = caller(request, csrf=True)
    #     with database() as db:
    #         resolve(db, project_id, key, owner_only=True)
    #         db.execute('DELETE FROM project_shares WHERE project_id = ?', (project_id,))
    #         return {'shared': False}

    # @router.get('/api/shared/{token}')
    # def read_shared(token: str, request: Request):
    #     retry_after = rate_limiter.retry_after(request, 'shared-read', limit=120)
    #     if retry_after is not None:
    #         raise ApiProblem(429, '讀取太頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
    #     from export_api import ordered_sections
    #     from project_models import STAGES
    #     with database() as db:
    #         share = db.execute('SELECT project_id FROM project_shares WHERE token = ?', (token,)).fetchone()
    #         if not share or len(token) < 16:
    #             raise HTTPException(404, '這個分享連結不存在，或已經被停用。')
    #         project_id = share['project_id']
    #         project = db.execute('SELECT id, name, genre, stage, summary, updated_at FROM projects WHERE id = ?', (project_id,)).fetchone()
    #         workspace = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ?', (project_id,)).fetchone()
    #         writing = json.loads(workspace['data_json']) if workspace else {}
    #         tasks = [dict(row) for row in db.execute('''SELECT title, status, stage, due_date FROM project_tasks
    #             WHERE project_id = ? AND (archived_at IS NULL OR archived_at = '') ORDER BY status, due_date IS NULL, due_date''',
    #                                                  (project_id,))]
    #         cards = [dict(row) for row in db.execute('''SELECT w.name, c.cost, c.card_type AS type, c.effect FROM works w
    #             JOIN work_cards c ON c.work_id = w.id WHERE w.project_id = ? ORDER BY w.name''', (project_id,))]
    #         try:
    #             milestones = [dict(row) for row in db.execute(
    #                 'SELECT name, due_date, done_at IS NOT NULL AS done FROM project_milestones WHERE project_id = ? ORDER BY due_date',
    #                 (project_id,))]
    #         except sqlite3.OperationalError:
    #             milestones = []
    #         return {'project': {'name': project['name'], 'genre': project['genre'], 'stage': project['stage'],
    #                             'stage_name': STAGES.get(project['stage'], project['stage']), 'summary': project['summary'],
    #                             'updated_at': project['updated_at']},
    #                 'sections': [{'title': title, 'text': text} for _, title, text in ordered_sections(writing) if str(text).strip()],
    #                 'glossary': writing.get('glossary', []), 'tasks': tasks, 'cards': cards, 'milestones': milestones}
    # 【停用結束】唯讀分享

    return router
