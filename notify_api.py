# 【說明】notify_api.py：個人偏好（主題、文字大小、對比）和右上角的通知。Email 通知已停用。
"""Preferences (需求 122, 130) and reminders (需求 123–125).

- Preferences: default theme, text size, contrast, less motion, and which emails to get. Saved per account.
- In-site notifications: tasks due soon or overdue, milestones coming up, new player feedback.
- Email: due-date reminders, a weekly summary and new-feedback notices, sent through the SMTP server named
  in .env (PLAYGROUND_SMTP_HOST, _PORT, _USER, _PASSWORD, _FROM, _SECURITY = starttls|ssl|none).
  An address is stored only when the person turns an email on, and only a Google account has one; turning all
  emails off erases it. Without SMTP settings nothing is sent and the page says so.
"""
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Literal
import json
import os
import smtplib
import sqlite3
import ssl
import threading
import time

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict

from auth_api import ApiProblem, FixedWindowRateLimiter

TAIPEI = timezone(timedelta(hours=8))
CHECK_SECONDS = 30 * 60
DEFAULTS = {'theme': 'system', 'font_scale': 100, 'contrast': 'normal', 'reduce_motion': False,
            'email_due': False, 'email_weekly': False, 'email_feedback': False}


# 【說明】可以儲存的偏好，每一項只能是列出的值。
class Preferences(BaseModel):
    model_config = ConfigDict(extra='forbid')
    theme: Literal['system', 'light', 'dark'] = 'system'
    font_scale: Literal[90, 100, 112, 125] = 100
    contrast: Literal['normal', 'high'] = 'normal'
    # 【停用】下一行：減少動畫（送這個欄位會回 422）
    # reduce_motion: bool = False
    # 【停用】Email 通知：送這三個欄位會回 422
    # email_due: bool = False
    # email_weekly: bool = False
    # email_feedback: bool = False


# 【說明】從 .env 讀取寄信設定；沒有設定就是 None（寄信已停用）。
def smtp_settings():
    host = os.environ.get('PLAYGROUND_SMTP_HOST', '').strip()
    if not host:
        return None
    security = os.environ.get('PLAYGROUND_SMTP_SECURITY', 'starttls').strip().lower()
    default_port = {'ssl': 465, 'none': 25}.get(security, 587)
    try:
        port = int(os.environ.get('PLAYGROUND_SMTP_PORT') or default_port)
    except ValueError:
        port = default_port
    user = os.environ.get('PLAYGROUND_SMTP_USER', '').strip()
    return {'host': host, 'port': port, 'security': security, 'user': user,
            'password': os.environ.get('PLAYGROUND_SMTP_PASSWORD', ''),
            'sender': os.environ.get('PLAYGROUND_SMTP_FROM', '').strip() or user,
            'site': os.environ.get('PLAYGROUND_PUBLIC_URL', '').strip()}


# 【說明】寄一封信，失敗時回傳錯誤名稱而不是讓程式中斷（寄信已停用）。
def send_mail(to, subject, text, settings=None):
    """Send one plain-text email. Errors are returned, never raised, and never include the password."""
    settings = settings or smtp_settings()
    if not settings or not settings['sender']:
        return 'smtp_not_configured'
    message = EmailMessage()
    message['From'] = settings['sender']
    message['To'] = to
    message['Subject'] = subject
    message.set_content(text)
    try:
        if settings['security'] == 'ssl':
            server = smtplib.SMTP_SSL(settings['host'], settings['port'], context=ssl.create_default_context(), timeout=20)
        else:
            server = smtplib.SMTP(settings['host'], settings['port'], timeout=20)
        with server:
            if settings['security'] == 'starttls':
                server.starttls(context=ssl.create_default_context())
            if settings['user']:
                server.login(settings['user'], settings['password'])
            server.send_message(message)
        return None
    except (OSError, smtplib.SMTPException) as problem:
        return type(problem).__name__


# 【說明】建立偏好和寄信紀錄的表。
def ensure_tables(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS user_prefs (
            owner_key TEXT PRIMARY KEY,
            prefs_json TEXT NOT NULL DEFAULT '{}',
            email TEXT,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS notification_log (
            owner_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            ref TEXT NOT NULL,
            sent_at TEXT NOT NULL,
            PRIMARY KEY (owner_key, kind, ref)
        );
    ''')


# 【說明】遮住信箱中間的字，例如 ab•••@gmail.com。
def masked(email):
    if not email or '@' not in email:
        return ''
    name, domain = email.split('@', 1)
    return f'{name[:2]}{"•" * max(1, len(name) - 2)}@{domain}'


# 【說明】確認資料庫有沒有這張表。
def table_exists(db, name):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


# 【說明】找出需要注意的事：兩天內到期或逾期的任務、一週內的里程碑、還沒看的回饋。
def upcoming(db, owner_key, today=None):
    """What needs attention now: due or overdue tasks, milestones within a week, feedback waiting to be read."""
    today = today or datetime.now(TAIPEI).date()
    soon = (today + timedelta(days=2)).isoformat()
    tasks = [dict(row) for row in db.execute('''SELECT t.id, t.title, t.due_date, p.id AS project_id, p.name AS project
        FROM project_tasks t JOIN projects p ON p.id = t.project_id
        WHERE p.owner_key = ? AND t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date <= ?
            AND (t.archived_at IS NULL OR t.archived_at = '')
        ORDER BY t.due_date LIMIT 50''', (owner_key, soon))]
    for task in tasks:
        task['days'] = (date.fromisoformat(task['due_date']) - today).days
    milestones = []
    if table_exists(db, 'project_milestones'):
        milestones = [dict(row) for row in db.execute('''SELECT m.id, m.name, m.due_date, p.id AS project_id, p.name AS project
            FROM project_milestones m JOIN projects p ON p.id = m.project_id
            WHERE p.owner_key = ? AND m.done_at IS NULL AND m.due_date BETWEEN ? AND ? ORDER BY m.due_date''',
            (owner_key, today.isoformat(), (today + timedelta(days=7)).isoformat()))]
        for item in milestones:
            item['days'] = (date.fromisoformat(item['due_date']) - today).days
    feedback = []
    if table_exists(db, 'project_feedback'):
        feedback = [dict(row) for row in db.execute('''SELECT p.id AS project_id, p.name AS project, COUNT(*) AS pending,
                MAX(f.created_at) AS latest
            FROM project_feedback f JOIN projects p ON p.id = f.project_id
            WHERE p.owner_key = ? AND f.status = 'pending' GROUP BY p.id ORDER BY latest DESC''', (owner_key,))]
    return {'tasks': tasks, 'milestones': milestones, 'feedback': feedback}


# 【說明】把天數變成文字：今天到期、明天到期、已逾期 3 天。
def day_word(days):
    return '今天到期' if days == 0 else '明天到期' if days == 1 else f'{days} 天後到期' if days > 0 else f'已逾期 {-days} 天'


# 【說明】寄出提醒信（已停用，沒有設定 SMTP 時直接結束）。
def run_reminders(database_path, now=None, sender=send_mail):
    """One pass of the email reminders; safe to repeat (each notice is logged and sent once). Returns the count sent."""
    settings = smtp_settings()
    if not settings:
        return 0
    now = now or datetime.now(TAIPEI)
    today = now.date()
    sent = 0
    connection = sqlite3.connect(database_path, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        with connection as db:
            ensure_tables(db)
            people = db.execute("SELECT owner_key, prefs_json, email FROM user_prefs WHERE email IS NOT NULL AND email <> ''").fetchall()
        for person in people:
            prefs = {**DEFAULTS, **json.loads(person['prefs_json'] or '{}')}
            key, email = person['owner_key'], person['email']
            with connection as db:
                # 【說明】這則通知寄過了嗎？
                def logged(kind, ref):
                    return db.execute('SELECT 1 FROM notification_log WHERE owner_key = ? AND kind = ? AND ref = ?',
                                      (key, kind, ref)).fetchone() is not None

                # 【說明】記下已經寄過，避免重複寄。
                def log(kind, ref):
                    db.execute('INSERT OR IGNORE INTO notification_log VALUES (?, ?, ?, ?)', (key, kind, ref, now.isoformat()))

                state = upcoming(db, key, today)
                site = settings['site'] or ''
                if prefs['email_due'] and now.hour >= 8:
                    fresh = [task for task in state['tasks'] if task['days'] >= 0 and not logged('due', f"{task['id']}:{task['due_date']}")]
                    if fresh and not logged('due-day', today.isoformat()):
                        lines = [f"・{task['title']}（{task['project']}）— {day_word(task['days'])}" for task in fresh]
                        if not sender(email, f'PLAYGROUND：{len(fresh)} 個任務快到期了', '\n'.join(
                                ['快到期的任務：', '', *lines, '', site and f'打開專案工作室：{site}studio.html#my-projects',
                                 '', '不想收到這類信，可以在「個人設定 → 通知」關掉。'])):
                            for task in fresh:
                                log('due', f"{task['id']}:{task['due_date']}")
                            log('due-day', today.isoformat())
                            sent += 1
                week = (today - timedelta(days=today.weekday())).isoformat()
                if prefs['email_weekly'] and today.weekday() == 0 and now.hour >= 8 and not logged('weekly', week):
                    done = 0
                    if table_exists(db, 'task_events'):
                        done = db.execute('''SELECT COUNT(*) FROM task_events e JOIN projects p ON p.id = e.project_id
                            WHERE p.owner_key = ? AND e.kind = 'status' AND e.detail LIKE '%→ done' AND e.created_at >= ?''',
                                          (key, (now - timedelta(days=7)).astimezone(timezone.utc).isoformat())).fetchone()[0]
                    next_week = [dict(row) for row in db.execute('''SELECT t.title, t.due_date, p.name AS project FROM project_tasks t
                        JOIN projects p ON p.id = t.project_id WHERE p.owner_key = ? AND t.status <> 'done'
                        AND t.due_date BETWEEN ? AND ? ORDER BY t.due_date LIMIT 20''',
                                                                 (key, today.isoformat(), (today + timedelta(days=7)).isoformat()))]
                    body = [f'上週完成了 {done} 個任務。', '', '這週要到期：' if next_week else '這週沒有要到期的任務。',
                            *[f"・{item['due_date'][5:]} {item['title']}（{item['project']}）" for item in next_week],
                            *([''] + ['這週的里程碑：'] + [f"・{item['due_date'][5:]} {item['name']}（{item['project']}）"
                                                       for item in state['milestones']] if state['milestones'] else []),
                            '', '不想收到每週摘要，可以在「個人設定 → 通知」關掉。']
                    if not sender(email, 'PLAYGROUND 每週摘要', '\n'.join(body)):
                        log('weekly', week)
                        sent += 1
                if prefs['email_feedback'] and table_exists(db, 'project_feedback'):
                    new = [dict(row) for row in db.execute('''SELECT f.id, p.name AS project FROM project_feedback f
                        JOIN projects p ON p.id = f.project_id WHERE p.owner_key = ? AND f.status = 'pending'
                        AND f.created_at >= ? ORDER BY f.created_at''', (key, (now - timedelta(days=3)).astimezone(timezone.utc).isoformat()))]
                    new = [item for item in new if not logged('feedback', item['id'])]
                    if new:
                        projects = sorted({item['project'] for item in new})
                        if not sender(email, f'PLAYGROUND：收到 {len(new)} 則新的試玩回饋', '\n'.join(
                                [f"「{'」「'.join(projects)}」收到 {len(new)} 則新的試玩回饋，到工作區的「試玩紀錄」看看吧。", '',
                                 '不想收到這類信，可以在「個人設定 → 通知」關掉。'])):
                            for item in new:
                                log('feedback', item['id'])
                            sent += 1
    finally:
        connection.close()
    return sent


# 【說明】在背景每 30 分鐘檢查一次（已停用）。
def start_reminder_thread(database_path):
    """Check every 30 minutes while the server runs. Daemon thread: it stops with the server."""
    if not smtp_settings() or os.environ.get('PLAYGROUND_DISABLE_REMINDERS'):
        return None

    # 【說明】背景重複執行的內容。
    def loop():
        while True:
            try:
                run_reminders(database_path)
            except Exception:  # a broken pass must never stop the server; the next pass tries again
                pass
            time.sleep(CHECK_SECONDS)

    thread = threading.Thread(target=loop, name='playground-reminders', daemon=True)
    thread.start()
    return thread


# 【說明】組裝偏好與通知的 API。
def create_notify_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(tags=['Preferences and notifications'])

    # 【說明】開資料庫；第一次使用時順便建表。
    @contextmanager
    def database():
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            with connection:
                ensure_tables(connection)
                yield connection
        finally:
            connection.close()

    # 【說明】刪除帳號時，把偏好和通知紀錄一起刪掉。
    def remove_account_data(db, key):
        if table_exists(db, 'user_prefs'):
            db.execute('DELETE FROM user_prefs WHERE owner_key = ?', (key,))
            db.execute('DELETE FROM notification_log WHERE owner_key = ?', (key,))

    auth.account_cleanups.append(remove_account_data)

    # 【說明】組出偏好的回應；沒存過的項目用預設值。
    def answer(db, key, session):
        row = db.execute('SELECT prefs_json, email FROM user_prefs WHERE owner_key = ?', (key,)).fetchone()
        prefs = {**DEFAULTS, **(json.loads(row['prefs_json']) if row else {})}
        return {'preferences': prefs, 'email_saved': masked(row['email']) if row and row['email'] else '',
                'email_available': bool(session.email), 'smtp_configured': smtp_settings() is not None}

    # 【說明】GET api/preferences：讀取我的偏好。
    @router.get('/api/preferences')
    def get_preferences(request: Request):
        session = auth.require_session(request)
        with database() as db:
            return answer(db, auth.owner_key(session.user_id), session)

    # 【說明】PUT api/preferences：儲存我的偏好。
    @router.put('/api/preferences')
    def put_preferences(body: Preferences, request: Request):
        session = auth.require_session(request, csrf=True)
        key = auth.owner_key(session.user_id)
        retry_after = rate_limiter.retry_after(request, f'prefs:{key}', limit=30)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        # 【停用】Email 通知：原本會在打開任一種通知時保存 Google 信箱
        # wants_email = body.email_due or body.email_weekly or body.email_feedback
        # with database() as db:
        #     row = db.execute('SELECT email FROM user_prefs WHERE owner_key = ?', (key,)).fetchone()
        #     email = row['email'] if row else None
        #     if wants_email:
        #         if session.email:
        #             email = session.email  # the Google address of this sign-in, kept only while an email is on
        #         elif not email:
        #             raise ApiProblem(422, '只有用 Google 登入的帳號能收 Email 通知（示範身分沒有 Email）。', 'no_email')
        #     else:
        #         email = None  # every email off: the address is erased
        with database() as db:
            email = None  # Email 通知停用：不保存信箱，舊的也在下次儲存時刪掉
            db.execute('''INSERT INTO user_prefs (owner_key, prefs_json, email, updated_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(owner_key) DO UPDATE SET prefs_json = excluded.prefs_json, email = excluded.email,
                    updated_at = excluded.updated_at''',
                       (key, json.dumps(body.model_dump()), email, datetime.now(timezone.utc).isoformat()))
            return answer(db, key, session)

    # 【說明】GET api/notifications：右上角 🔔 的內容。
    @router.get('/api/notifications')
    def notifications(request: Request):
        session = auth.require_session(request)
        with database() as db:
            return upcoming(db, auth.owner_key(session.user_id))

    # 【停用】測試信 API（呼叫會得到 404／405）
    # @router.post('/api/preferences/test-email')
    # def test_email(request: Request):
    #     session = auth.require_session(request, csrf=True)
    #     key = auth.owner_key(session.user_id)
    #     retry_after = rate_limiter.retry_after(request, f'test-mail:{key}', limit=3)
    #     if retry_after is not None:
    #         raise ApiProblem(429, '測試信寄得太頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
    #     with database() as db:
    #         row = db.execute('SELECT email FROM user_prefs WHERE owner_key = ?', (key,)).fetchone()
    #     if not row or not row['email']:
    #         raise ApiProblem(422, '先打開一種 Email 通知並儲存，才能寄測試信。', 'no_email')
    #     problem = send_mail(row['email'], 'PLAYGROUND 測試信', '這是一封測試信：之後的到期提醒、每週摘要和回饋通知會寄到這裡。')
    #     if problem == 'smtp_not_configured':
    #         raise ApiProblem(503, '伺服器還沒有設定寄信（.env 的 PLAYGROUND_SMTP_*）。', 'smtp_not_configured')
    #     if problem:
    #         raise ApiProblem(502, '寄信失敗，請稍後再試，或請管理者檢查寄信設定。', 'smtp_failed')
    #     return {'sent': True, 'to': masked(row['email'])}

    return router
