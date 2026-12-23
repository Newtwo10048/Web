"""Login (Google OAuth 2.0 + OpenID Connect and demonstration login) and server-side sessions.

Design notes
- Login state lives in a server-side session. The browser only holds a random session ID in an
  HttpOnly cookie; SQLite stores the SHA-256 of that ID, so a leaked database has no usable cookie.
- Cookie names use a host-specific application prefix. Domain is never set (host-only) and
  Path follows the public app path, so other student apps on the same host do not receive it.
- Requests that change data must send X-CSRF-Token and pass an Origin check.
- Google secrets come only from environment variables / .env, never from browser code.
"""
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import base64
import hashlib
import hmac
import json
from math import ceil
import os
from pathlib import Path
import re
import secrets
from threading import Lock
from time import monotonic
from typing import Callable
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from course_api import EMAIL_PATTERN
from access import CURRENT_USER
from db import open_database

STUDENT_NO = 's112321008'
APP_ID = 'playground'
# 只讀取、不改資料的請求方法。
SAFE_METHODS = {'GET', 'HEAD', 'OPTIONS'}
# 有個人資料的回應都加這個，瀏覽器就不會把它存進快取。
NO_STORE = {'Cache-Control': 'no-store'}
GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
GOOGLE_ISSUERS = {'https://accounts.google.com', 'accounts.google.com'}
OAUTH_STATE_SECONDS = 600
# OAuth/redirect pages resolve relative to /<prefix>/api/auth/google/*, keeping the reverse-proxy prefix.
LOGIN_PAGE = '../../../studio.html'


# 【說明】讀取 .env，把每一行「名稱=值」放進環境變數。setdefault：已經有的不會被蓋掉。
def load_env_file(path):
    """Read KEY=VALUE lines from .env without extra packages. Existing environment variables win."""
    try:
        lines = Path(path).read_text(encoding='utf-8-sig').splitlines()
    except (FileNotFoundError, NotADirectoryError):
        return
    for line in lines:
        line = line.strip()
        # 空行、# 開頭的註解、沒有等號的行都跳過。
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = (part.strip() for part in line.split('=', 1))
        if key.startswith('export '):
            key = key[7:].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key):
            os.environ.setdefault(key, value)


# 【說明】把 .env 的文字變成 True／False。沒填就用預設值；0、false、no、off 都算關閉。
def _flag(value, default):
    if value is None or not str(value).strip():
        return default
    return str(value).strip().lower() not in {'0', 'false', 'no', 'off'}


# 【說明】整理 Cookie 的路徑，確保頭尾都有斜線，例如 /s112321008/。
def _cookie_path(value):
    path = value.strip() or '/'
    if not path.startswith('/'):
        path = '/' + path
    if not path.endswith('/'):
        path += '/'
    return path if re.fullmatch(r'[A-Za-z0-9/_.~-]+', path) else '/'


# 【說明】登入相關的設定值。@dataclass 會自動產生 __init__，適合只用來裝資料的 class。
# frozen=True 表示建立後不能修改。
@dataclass(frozen=True)
class AuthSettings:
    public_url: str = ''
    cookie_path: str = '/'
    cookie_secure: bool = True
    # 登入有效時間：8 小時（換算成秒）。
    session_seconds: int = 8 * 60 * 60
    google_client_id: str = ''
    google_client_secret: str = field(default='', repr=False)
    demo_login: bool = True
    cookie_prefix: str = f'{STUDENT_NO}_{APP_ID}'

    # @property：讓方法可以當成變數使用，寫 settings.session_cookie，不用加括號。
    # 【說明】@property：可以寫成 settings.session_cookie，不用加括號。這是登入 Cookie 的名稱，前面加學號避免和同學的網站撞名。
    @property
    def session_cookie(self):
        return f'{self.cookie_prefix}_session'

    # 【說明】Google 登入途中使用的短期 Cookie 名稱。
    @property
    def oauth_cookie(self):
        return f'{self.cookie_prefix}_oauth'

    # 【說明】記住「這次登入是要把示範帳號轉成正式帳號」的 Cookie 名稱。
    @property
    def claim_cookie(self):
        return f'{self.cookie_prefix}_claim'

    # 【說明】上面兩個 Cookie 只在 Google 登入的網址才送出，範圍越小越安全。
    @property
    def oauth_cookie_path(self):
        # Least privilege: the state-binding cookie is only sent to /api/auth/google/*.
        return f'{self.cookie_path}api/auth/google/'

    # 【說明】.env 有填 Google 的 ID 和密鑰，才算啟用 Google 登入。
    @property
    def google_enabled(self):
        return bool(self.google_client_id and self.google_client_secret)

    # 【說明】從網站網址取出來源（協定＋網域），檢查 Origin 時要用。
    @property
    def public_origin(self):
        if not self.public_url:
            return ''
        parts = urlsplit(self.public_url)
        return f'{parts.scheme}://{parts.netloc}'

    # @classmethod：不用先建立物件就能呼叫，寫法是 AuthSettings.from_env()。這裡用來從 .env 讀設定。
    # 【說明】從環境變數建立設定。@classmethod：直接用 AuthSettings.from_env() 呼叫，不用先建立物件。
    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        public_url = env.get('PLAYGROUND_PUBLIC_URL', '').strip()
        if public_url and not public_url.endswith('/'):
            public_url += '/'
        if public_url and urlsplit(public_url).scheme not in {'http', 'https'}:
            public_url = ''
        path = env.get('PLAYGROUND_COOKIE_PATH', '') or (urlsplit(public_url).path if public_url else '/')
        return cls(
            public_url=public_url,
            cookie_path=_cookie_path(path),
            cookie_secure=_flag(env.get('PLAYGROUND_COOKIE_SECURE'), True),
            google_client_id=env.get('GOOGLE_CLIENT_ID', '').strip(),
            google_client_secret=env.get('GOOGLE_CLIENT_SECRET', '').strip(),
            demo_login=_flag(env.get('PLAYGROUND_DEMO_LOGIN'), True),
        )


# 【說明】自訂的錯誤：除了文字，還帶狀態碼和固定代號，前端就能分辨「沒登入」和「CSRF 失敗」。
class ApiProblem(Exception):
    """An HTTP error with a stable `code`, so the frontend can tell 401 login / 403 CSRF apart."""

    # 【說明】__init__ 是建立物件時自動執行的函式，把傳進來的值存到 self。
    def __init__(self, status, detail, code, headers=None):
        super().__init__(detail)
        self.status, self.detail, self.code, self.headers = status, detail, code, headers or {}


# 【說明】限制請求次數：同一個來源，一分鐘內超過 limit 次就回 429。
# 次數記在記憶體裡，所以伺服器重啟就會歸零。
class FixedWindowRateLimiter:
    # 【說明】window_seconds：每 60 秒算一輪。Lock 是鎖，避免兩個請求同時修改次數。
    def __init__(self, window_seconds=60):
        self.window_seconds = window_seconds
        self._requests: dict[tuple[str, str], tuple[int, float]] = {}
        self._next_cleanup = 0.0
        self._lock = Lock()

    # 【說明】這次可以做就回傳 None；太頻繁就回傳還要等幾秒。
    def retry_after(self, request: Request, bucket: str, limit: int):
        now = monotonic()
        client = request.client.host if request.client else 'unknown'
        key = (bucket, client)
        # 拿到鎖才能改次數；離開 with 會自動放開。
        with self._lock:
            if now >= self._next_cleanup:
                self._requests = {key: value for key, value in self._requests.items() if value[1] > now}
                self._next_cleanup = now + self.window_seconds
            count, expires_at = self._requests.get(key, (0, now + self.window_seconds))
            if expires_at <= now:
                count, expires_at = 0, now + self.window_seconds
            if count >= limit:
                return max(1, ceil(expires_at - now))
            self._requests[key] = (count + 1, expires_at)
        return None

    # 【說明】超過次數就直接回 429（請求太多）。
    def enforce(self, request: Request, bucket: str, limit: int, message='操作過於頻繁，請稍後再試。'):
        """Count this request, or answer 429 with Retry-After once the limit is used up."""
        retry_after = self.retry_after(request, bucket, limit)
        if retry_after is not None:
            raise ApiProblem(429, message, 'rate_limited', {'Retry-After': str(retry_after)})


# 【說明】告訴 FastAPI：遇到 ApiProblem 要怎麼變成回應。
def register_auth_errors(app):
    # 【說明】把 ApiProblem 轉成 JSON 回應。
    @app.exception_handler(ApiProblem)
    async def api_problem(request, exc):
        return JSONResponse({'detail': exc.detail, 'code': exc.code}, status_code=exc.status,
                            headers={**NO_STORE, **exc.headers})


# 【說明】Google 登入途中的錯誤，reason 是代號，前端 login.js 會換成中文說明。
class GoogleLoginError(Exception):
    # 【說明】記下失敗原因。
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


# 【說明】一筆登入紀錄的內容。@dataclass 會自動產生建立物件的程式。
@dataclass
class Session:
    id_hash: str
    user_id: str
    provider: str
    display_name: str
    email: str | None
    picture: str | None
    csrf_token: str
    created_at: str
    expires_at: str
    user_created_at: str
    last_login_at: str


# 三張表：users 使用者、sessions 登入紀錄、oauth_states Google 登入途中的暫存資料。
SCHEMA = '''
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, subject_hash TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL, created_at TEXT NOT NULL, last_login_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL, email TEXT, picture TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states (
    id_hash TEXT PRIMARY KEY, state TEXT NOT NULL, nonce TEXT NOT NULL,
    code_verifier TEXT NOT NULL, expires_at TEXT NOT NULL
);
'''


_MISSING = object()


# 【說明】SHA-256 雜湊：只能單向計算。資料庫只存雜湊值，就算外洩也沒有能用的 Cookie。
def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


# 【說明】把時間變成固定長度的文字，這樣用文字比大小就等於比先後。
def iso(moment):
    """Fixed-width UTC timestamps, so SQLite string comparison follows time order."""
    return moment.astimezone(timezone.utc).isoformat(timespec='microseconds')


# 【說明】比對兩個密鑰。用 compare_digest 讓比對時間固定，別人無法從快慢猜內容。
def same_secret(given, expected):
    """Constant-time comparison that also accepts non-ASCII input from headers or query strings."""
    return hmac.compare_digest(given.encode('utf-8', 'surrogatepass'), expected.encode('utf-8', 'surrogatepass'))


# 【說明】把位元組變成可以放在網址裡的文字。
def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


# 【說明】上面的相反：把文字變回位元組。
def b64url_decode(segment):
    if not re.fullmatch(r'[A-Za-z0-9_-]*', segment):
        raise ValueError('not base64url')
    return base64.urlsafe_b64decode(segment + '=' * (-len(segment) % 4))


# 【說明】檢查 Google 回傳的身分資料：是不是 Google 發的、是不是給本站的、過期了沒、nonce 對不對、Email 有沒有驗證。
def verify_google_id_token(id_token, client_id, nonce, now):
    """Validate claims of an ID token received directly from Google's token endpoint.

    The token came over TLS from https://oauth2.googleapis.com/token in exchange for our client
    secret, so Google's OpenID Connect guide allows skipping the signature check here. The claims
    (issuer, audience, expiry, nonce, verified email) are still validated server-side.
    """
    if not isinstance(id_token, str) or id_token.count('.') != 2:
        raise GoogleLoginError('id_token')
    try:
        claims = json.loads(b64url_decode(id_token.split('.')[1]))
    except (ValueError, UnicodeDecodeError):
        raise GoogleLoginError('id_token')
    if not isinstance(claims, dict):
        raise GoogleLoginError('id_token')
    audience = claims.get('aud')
    audiences = audience if isinstance(audience, list) else [audience]
    exp = claims.get('exp')
    if claims.get('iss') not in GOOGLE_ISSUERS or client_id not in audiences:
        raise GoogleLoginError('id_token')
    if not isinstance(exp, (int, float)) or exp <= now:
        raise GoogleLoginError('id_token')
    if not same_secret(str(claims.get('nonce', '')), nonce):
        raise GoogleLoginError('nonce')
    if claims.get('email_verified') not in (True, 'true') or not claims.get('email') or not claims.get('sub'):
        raise GoogleLoginError('email_unverified')
    return claims


# 【說明】用 Google 給的一次性 code 換身分資料。由後端直接連 Google，所以密鑰不會出現在瀏覽器。
def exchange_google_code(code, code_verifier, redirect_uri, settings):
    """Server-to-server request: the client secret never reaches the browser."""
    import httpx
    try:
        response = httpx.post(GOOGLE_TOKEN_URL, timeout=10, headers={'Accept': 'application/json'}, data={
            'code': code, 'client_id': settings.google_client_id, 'client_secret': settings.google_client_secret,
            'redirect_uri': redirect_uri, 'grant_type': 'authorization_code', 'code_verifier': code_verifier,
        })
        data = response.json()
    except (httpx.HTTPError, ValueError):
        raise GoogleLoginError('google_unreachable')
    if response.status_code != 200 or not isinstance(data, dict):
        raise GoogleLoginError('google_exchange')
    return data


# 【說明】去掉控制字元並限制長度。
def clean_text(value, limit):
    text = re.sub(r'[\x00-\x1f\x7f]', '', str(value or '')).strip()
    return text[:limit]


# 【說明】大頭貼網址只接受 https 的 Google 圖片主機，其他都不用。
def safe_picture(value):
    try:
        url = urlsplit(str(value or ''))
    except ValueError:
        return None
    host = url.hostname or ''
    if url.scheme == 'https' and (host == 'googleusercontent.com' or host.endswith('.googleusercontent.com')):
        return url.geturl()[:500]
    return None


# 【說明】登入的核心：建立 Session、讀 Cookie、檢查 CSRF。其他檔案的 API 都會用到它。
class AuthService:
    # 【說明】google_exchange、clock 可以換成假的，測試時就不用真的連 Google 或等時間過去。
    def __init__(self, database_path, settings, google_exchange=None, clock=None):
        self.path = Path(database_path)
        self.settings = settings
        self.google_exchange = google_exchange or exchange_google_code
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        # 其他檔案會把自己的清理函式加進來；刪除帳號時全部執行一次。
        self.account_cleanups: list[Callable] = []
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.database() as db:
            db.executescript(SCHEMA)

    # 【說明】開資料庫連線（寫在 db.py）。
    def database(self):
        return open_database(self.path)

    # 【說明】現在時間。
    def now(self):
        return self.clock()

    # @staticmethod：放在 class 裡的普通函式，不需要 self。
    # 【說明】把使用者編號雜湊成 owner_key。專案、卡牌都用它記「是誰的」，不直接存使用者編號。
    @staticmethod
    def owner_key(user_id):
        """Owner key for data saved while signed in, e.g. design projects (never the raw user ID)."""
        return digest(f'user:{user_id}')

    # 【說明】刪除使用者和他的所有資料：先跑每個模組登記的清理函式，再刪帳號。
    def forget_user(self, db, user_id):
        """Delete a user and everything other modules saved for them (their projects, ...)."""
        owner = self.owner_key(user_id)
        for cleanup in self.account_cleanups:
            cleanup(db, owner)
        db.execute('DELETE FROM users WHERE id = ?', (user_id,))  # sessions cascade

    # 【說明】示範帳號轉成 Google 帳號：把每張表裡屬於舊帳號的資料改成新帳號的，再刪掉示範帳號。
    def transfer_user(self, db, old_user_id, new_user_id):
        """需求 119: move what a demo identity made to a real account, then forget the demo identity.

        Every table that keys rows by owner_key or user_id follows the account; a row the real account already has
        (for example its own showcase profile) wins, and the demo's copy is removed with the demo user.
        """
        old_key, new_key = self.owner_key(old_user_id), self.owner_key(new_user_id)
        tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
        moved = 0
        for table in tables:
            if table in ('users', 'sessions', 'oauth_states'):
                continue
            columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
            if 'owner_key' in columns:
                moved += db.execute(f'UPDATE OR IGNORE "{table}" SET owner_key = ? WHERE owner_key = ?', (new_key, old_key)).rowcount
            if 'user_id' in columns:
                moved += db.execute(f'UPDATE OR IGNORE "{table}" SET user_id = ? WHERE user_id = ?', (new_user_id, old_user_id)).rowcount
        self.forget_user(db, old_user_id)
        return moved

    # 【說明】清掉過期的登入紀錄，以及已經沒有人在用的示範帳號。
    def cleanup(self, db):
        now = iso(self.now())
        db.execute('DELETE FROM sessions WHERE expires_at <= ?', (now,))
        db.execute('DELETE FROM oauth_states WHERE expires_at <= ?', (now,))
        # Demo identities are throwaway: once no session remains, remove them and what they created.
        # 沒有任何登入紀錄的示範帳號，等於再也進不去，所以刪除。
        stale = db.execute("SELECT id FROM users WHERE provider = 'demo' AND id NOT IN (SELECT user_id FROM sessions)")
        for row in stale.fetchall():
            self.forget_user(db, row['id'])

    # 從請求的 Cookie 標頭，找出我們網站的 Session Cookie。
    def session_cookie_values(self, request):
        """All values sent for our session cookie name. More than one means Cookie Tossing or a Path clash."""
        name = self.settings.session_cookie
        values = []
        for chunk in request.headers.get('cookie', '').split(';'):
            key, separator, value = chunk.strip().partition('=')
            if separator and key == name:
                values.append(value.strip())
        return values

    # 【說明】這個請求是誰送的？用 Cookie 裡的 Session ID 去查資料庫；沒登入就回傳 None。
    def session_from_request(self, request):
        cached = getattr(request.state, 'playground_session', _MISSING)
        if cached is not _MISSING:
            return cached
        session = None
        values = self.session_cookie_values(request)
        # Reject ambiguous duplicates instead of guessing which cookie is genuine.
        if len(values) == 1 and 20 <= len(values[0]) <= 128:
            session = self.lookup(values[0])
        request.state.playground_session = session
        return session

    # 拿 Session ID 的雜湊去查 sessions 表，JOIN 是同時把 users 表的名稱一起查出來。
    def lookup(self, session_id):
        with self.database() as db:
            row = db.execute('''SELECT s.*, u.provider, u.display_name, u.created_at AS user_created_at,
                u.last_login_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?''',
                             (digest(session_id),)).fetchone()
            if not row:
                return None
            # 過期就刪掉，當作沒登入。
            if row['expires_at'] <= iso(self.now()):
                db.execute('DELETE FROM sessions WHERE id_hash = ?', (row['id_hash'],))
                return None
        return Session(row['id_hash'], row['user_id'], row['provider'], row['display_name'], row['email'],
                       row['picture'], row['csrf_token'], row['created_at'], row['expires_at'],
                       row['user_created_at'], row['last_login_at'])

    # 【說明】登入成功時呼叫。產生隨機的 Session ID，資料庫只存它的雜湊（digest），
    # 就算資料庫外洩，別人也不能直接拿來登入。
    def create_session(self, db, user_id, email=None, picture=None):
        session_id = secrets.token_urlsafe(32)
        now = self.now()
        expires = now + timedelta(seconds=self.settings.session_seconds)
        db.execute('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)', (
            digest(session_id), user_id, secrets.token_urlsafe(32), email, picture, iso(now), iso(expires)))
        db.execute('UPDATE users SET last_login_at = ? WHERE id = ?', (iso(now), user_id))
        return session_id

    # 【說明】重新登入時，先刪掉這個瀏覽器原本的登入紀錄。
    def drop_request_sessions(self, db, request):
        # Rotate on every login: an old (possibly planted) session ID never becomes authenticated.
        for value in self.session_cookie_values(request):
            db.execute('DELETE FROM sessions WHERE id_hash = ?', (digest(value),))

    # 【說明】把 Cookie 交給瀏覽器。
    #   httponly：JavaScript 讀不到　secure：只在 HTTPS 傳送　samesite='Lax'：別的網站送 POST 時不會帶上
    def set_cookie(self, response, name, value, max_age, path=None):
        response.set_cookie(name, value, max_age=max_age, path=path or self.settings.cookie_path,
                            secure=self.settings.cookie_secure, httponly=True, samesite='Lax')

    # 【說明】請瀏覽器刪除 Cookie。名稱和路徑都要和建立時一樣。
    def clear_cookie(self, response, name, path=None):
        # Delete with the same name/Path/attributes that created it, or the browser keeps the old one.
        response.delete_cookie(name, path=path or self.settings.cookie_path,
                               secure=self.settings.cookie_secure, httponly=True, samesite='Lax')

    # 【說明】允許的來源網址：目前的主機，加上 .env 設定的公開網址。
    def allowed_origins(self, request):
        origins = {f"{request.url.scheme}://{request.headers.get('host', request.url.netloc)}"}
        if self.settings.public_origin:
            origins.add(self.settings.public_origin)
        return origins

    # 檢查請求是從哪個網站送來的，不是我們自己的網站就回 403。
    def check_origin(self, request):
        origin = request.headers.get('origin')
        # Browsers send Origin with fetch/form POST, PATCH and DELETE; curl and TestClient may omit it.
        if origin is not None and origin not in self.allowed_origins(request):
            raise ApiProblem(403, '請求來源不符（Origin 檢查失敗）。若部署在反向代理後方，請在 .env 設定 PLAYGROUND_PUBLIC_URL。', 'origin')

    # 【說明】防止 CSRF：前端要在標頭帶上 X-CSRF-Token，而且要和這次登入的 Token 一樣。
    def require_csrf(self, request, session):
        self.check_origin(request)
        token = request.headers.get('x-csrf-token', '')
        if not token or not same_secret(token, session.csrf_token):
            raise ApiProblem(403, 'CSRF 驗證失敗：缺少或不正確的 X-CSRF-Token，請重新整理頁面後再試。', 'csrf')

    # 【說明】需要登入的 API 都會先經過這裡。
    #   沒登入 → 401　Token 不對 → 403　都通過 → 回傳 session，裡面有 user_id
    # csrf=False 是預設值：讀取資料不檢查 Token，寫入時才傳 csrf=True。
    def require_session(self, request, csrf=False):
        session = self.session_from_request(request)
        if not session:
            raise ApiProblem(401, '請先登入。', 'login_required')
        if csrf:
            self.require_csrf(request, session)
        CURRENT_USER.set((session.user_id, session.display_name, self.owner_key(session.user_id), request.method))  # who did it (需求 105)
        return session

    # 回傳給前端的使用者資料。csrf_token 也從這裡給前端，前端只存在記憶體。
    # 【說明】要給前端看的使用者資料。csrf_token 也在這裡，前端之後改資料時要帶回來。
    def profile(self, session):
        return {
            'name': session.display_name, 'email': session.email, 'picture': session.picture,
            'email_verified': session.provider == 'google', 'provider': session.provider, 'role': 'member',
            'created_at': session.user_created_at, 'last_login_at': session.last_login_at,
            'session_expires_at': session.expires_at, 'csrf_token': session.csrf_token,
        }

    # 【說明】Google 登入後要回來的網址，必須和 Google 後台登記的完全相同。
    def redirect_uri(self, request):
        if self.settings.public_url:
            return f'{self.settings.public_url}api/auth/google/callback'
        return str(request.url_for('google_callback'))

# 【說明】示範登入可以送的欄位和格式。
class DemoLogin(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)

    # 檢查單一欄位。mode='before' 是在型別檢查之前先執行，這裡用來去掉前後空白。
    # 【說明】檢查前先去掉頭尾空白。
    @field_validator('email', mode='before')
    @classmethod
    def trim_email(cls, value):
        return value.strip() if isinstance(value, str) else value

    # 【說明】Email 格式不對就丟出錯誤，變成 422。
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


# 【說明】修改顯示名稱時可以送的欄位。
class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    display_name: str = Field(min_length=1, max_length=30)

    # 【說明】先去掉頭尾空白。
    @field_validator('display_name', mode='before')
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value

    # 【說明】名稱不能有換行之類看不見的字元。
    @field_validator('display_name')
    @classmethod
    def printable(cls, value):
        if re.search(r'[\x00-\x1f\x7f]', value):
            raise ValueError('control characters')
        return value


# 【說明】請瀏覽器回到登入頁，並在網址帶上結果。303 是「請改用 GET 打開另一個網址」。
def login_redirect(query):
    return RedirectResponse(f'{LOGIN_PAGE}?{query}#auth', status_code=303, headers=NO_STORE)


# 【說明】Google 身分驗證通過後：找到或建立帳號，再建立登入紀錄。
def start_google_session(auth, request, claims, demo=None):
    """Find or create the account for verified Google claims and sign it in.

    With `demo` (需求 119: 「轉成正式帳號」 from a demo session in this browser), what the demo identity made moves
    to this account. Returns the new session ID and whether that happened.
    """
    email = clean_text(claims['email'], 254)
    name = clean_text(claims.get('name'), 30) or clean_text(email.split('@')[0], 30) or 'Google 使用者'
    now = iso(auth.now())
    with auth.database() as db:
        # Google 帳號的識別碼先雜湊再存，用來認出下次還是同一個人。
        subject = digest(f"google:{claims['sub']}")  # pseudonymous; still personal data under the PDPA
        user = db.execute('SELECT id FROM users WHERE subject_hash = ?', (subject,)).fetchone()
        user_id = user['id'] if user else uuid4().hex
        if not user:
            db.execute('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', (user_id, 'google', subject, name, now, now))
        claimed = bool(demo and demo.provider == 'demo' and demo.user_id != user_id)
        if claimed:
            auth.transfer_user(db, demo.user_id, user_id)
        auth.drop_request_sessions(db, request)
        auth.cleanup(db)
        # Email and picture are kept only with this session and disappear at logout or expiry.
        return auth.create_session(db, user_id, email=email, picture=safe_picture(claims.get('picture'))), claimed


# 【說明】登入設定、我是誰、示範登入、登出。
def add_session_routes(router, auth, rate_limiter):
    settings = auth.settings

    # 【說明】GET api/auth/config：告訴前端有沒有開放 Google 登入、示範登入。不用登入，也不含密鑰。
    @router.get('/api/auth/config')
    def config():
        return {'google_enabled': settings.google_enabled, 'demo_login': settings.demo_login,
                'session_cookie': {'name': settings.session_cookie, 'path': settings.cookie_path, 'domain': None,
                                   'http_only': True, 'secure': settings.cookie_secure, 'same_site': 'Lax',
                                   'max_age': settings.session_seconds}}

    # 【說明】每個頁面一打開都會問這個：「我是誰？」沒登入回 401，這是正常的。
    @router.get('/api/auth/me')
    def me(request: Request):
        session = auth.session_from_request(request)
        if session:
            return JSONResponse(auth.profile(session), headers=NO_STORE)
        response = JSONResponse({'detail': '尚未登入。', 'code': 'login_required'}, status_code=401, headers=NO_STORE)
        if auth.session_cookie_values(request):
            auth.clear_cookie(response, settings.session_cookie)  # expired or unknown session ID
        return response

    # 【說明】示範登入：不核對帳密，只檢查格式，然後建立一個隨機身分。
    @router.post('/api/auth/demo-login')
    def demo_login(body: DemoLogin, request: Request):
        """A simulated login that checks field formats but never stores the supplied email or password."""
        if not settings.demo_login:
            raise ApiProblem(404, '此伺服器未開放示範登入。', 'demo_disabled')
        auth.check_origin(request)  # login CSRF: another site must not sign the browser in
        rate_limiter.enforce(request, 'demo-login', limit=10)
        now = iso(auth.now())
        user_id = uuid4().hex
        with auth.database() as db:
            auth.drop_request_sessions(db, request)
            auth.cleanup(db)
            # 新增使用者，再建立登入紀錄。
            db.execute('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', (
                user_id, 'demo', digest(f'demo:{uuid4()}'), f'示範玩家 {secrets.token_hex(2).upper()}', now, now))
            session_id = auth.create_session(db, user_id)
        response = JSONResponse(auth.profile(auth.lookup(session_id)), headers=NO_STORE)
        # 把 Session ID 放進 Cookie，之後瀏覽器每次請求都會自動帶上。
        auth.set_cookie(response, settings.session_cookie, session_id, settings.session_seconds)
        return response

    # 【說明】登出：刪除資料庫的登入紀錄，並清掉瀏覽器的 Cookie。
    @router.post('/api/auth/logout')
    def logout(request: Request):
        session = auth.session_from_request(request)
        if session:
            auth.require_csrf(request, session)
            with auth.database() as db:
                # Server-side invalidation: a copied cookie stops working too.
                db.execute('DELETE FROM sessions WHERE id_hash = ?', (session.id_hash,))
                if session.provider == 'demo':
                    auth.forget_user(db, session.user_id)  # a demo identity and its projects end with the session
        response = JSONResponse({'logged_out': True}, headers=NO_STORE)
        auth.clear_cookie(response, settings.session_cookie)
        return response


# 【說明】Google 登入第 1 步：產生隨機的 state 和 nonce，再把瀏覽器轉到 Google 的登入頁。
def add_google_login_route(router, auth, rate_limiter):
    settings = auth.settings

    # 【說明】GET api/auth/google/login：產生隨機的 state、nonce、verifier 並存起來，再把瀏覽器送去 Google。
    @router.get('/api/auth/google/login')
    def google_login(request: Request):
        rate_limiter.enforce(request, 'google-login', limit=10)
        if not settings.google_enabled:
            return login_redirect('login_error=google_not_configured')
        # 一次產生三個隨機字串，分別放進三個變數。
        binding, state, nonce = (secrets.token_urlsafe(32) for _ in range(3))
        verifier = secrets.token_urlsafe(64)
        expires = iso(auth.now() + timedelta(seconds=OAUTH_STATE_SECONDS))
        with auth.database() as db:
            auth.cleanup(db)
            db.execute('INSERT INTO oauth_states VALUES (?, ?, ?, ?, ?)', (digest(binding), state, nonce, verifier, expires))
        query = urlencode({
            'client_id': settings.google_client_id, 'redirect_uri': auth.redirect_uri(request),
            'response_type': 'code', 'scope': 'openid email profile', 'state': state, 'nonce': nonce,
            'code_challenge': b64url(hashlib.sha256(verifier.encode()).digest()),
            'code_challenge_method': 'S256', 'prompt': 'select_account',
        })
        response = RedirectResponse(f'{GOOGLE_AUTH_URL}?{query}', status_code=302, headers=NO_STORE)
        auth.set_cookie(response, settings.oauth_cookie, binding, OAUTH_STATE_SECONDS, settings.oauth_cookie_path)
        # 需求 119: 「轉成正式帳號」 — only asked for explicitly, and only from a demo session in this browser.
        current = auth.session_from_request(request)
        if request.query_params.get('claim') == '1' and current and current.provider == 'demo':
            auth.set_cookie(response, settings.claim_cookie, '1', OAUTH_STATE_SECONDS, settings.oauth_cookie_path)
        return response


# 【說明】Google 登入第 2 步：使用者在 Google 登入後，會帶著 code 和 state 回到這裡。
def add_google_callback_route(router, auth):
    settings = auth.settings

    # 【說明】GET api/auth/google/callback：Google 送使用者回來時執行。
    @router.get('/api/auth/google/callback', name='google_callback')
    def google_callback(request: Request, code: str = '', state: str = '', error: str = ''):
        # 【說明】登入失敗時統一處理：帶著原因回登入頁，並清掉途中的 Cookie。
        def fail(reason):
            response = login_redirect(f'login_error={reason}')
            auth.clear_cookie(response, settings.oauth_cookie, settings.oauth_cookie_path)
            auth.clear_cookie(response, settings.claim_cookie, settings.oauth_cookie_path)
            return response

        if not settings.google_enabled:
            return fail('google_not_configured')
        # 用 Cookie 找出剛才存的那筆資料，取出後馬上刪除，只能用一次。
        binding = request.cookies.get(settings.oauth_cookie, '')
        row = None
        if binding:
            with auth.database() as db:
                row = db.execute('SELECT * FROM oauth_states WHERE id_hash = ?', (digest(binding),)).fetchone()
                db.execute('DELETE FROM oauth_states WHERE id_hash = ?', (digest(binding),))  # one-time use
        if error:
            return fail('google_denied')
        # state 要和第 1 步存的一樣，不然可能是偽造的登入。
        if (not row or not code or row['expires_at'] <= iso(auth.now())
                or not same_secret(row['state'], state)):
            return fail('state')
        # 後端拿 code 和 Client Secret 向 Google 換身分資料，Client Secret 不會出現在前端。
        try:
            tokens = auth.google_exchange(code, row['code_verifier'], auth.redirect_uri(request), settings)
            claims = verify_google_id_token(tokens.get('id_token'), settings.google_client_id, row['nonce'],
                                            auth.now().timestamp())
        except GoogleLoginError as problem:
            return fail(problem.reason)
        demo = auth.session_from_request(request) if request.cookies.get(settings.claim_cookie) == '1' else None
        # 全部通過，建立登入紀錄，再用 Cookie 把登入編號交給瀏覽器。
        session_id, claimed = start_google_session(auth, request, claims, demo)
        response = login_redirect('login=claimed' if claimed else 'login=google')
        auth.set_cookie(response, settings.session_cookie, session_id, settings.session_seconds)
        auth.clear_cookie(response, settings.oauth_cookie, settings.oauth_cookie_path)
        auth.clear_cookie(response, settings.claim_cookie, settings.oauth_cookie_path)
        return response


# 【說明】修改名稱、刪除帳號。
def add_account_routes(router, auth):
    settings = auth.settings

    # 【說明】PATCH api/auth/profile：修改顯示名稱，回傳更新後的資料。
    @router.patch('/api/auth/profile')
    def update_profile(body: ProfileUpdate, request: Request):
        session = auth.require_session(request, csrf=True)
        with auth.database() as db:
            db.execute('UPDATE users SET display_name = ? WHERE id = ?', (body.display_name, session.user_id))
        values = auth.session_cookie_values(request)
        return JSONResponse(auth.profile(auth.lookup(values[0])), headers=NO_STORE)

    # 【說明】刪除帳號：連同專案、卡牌、登入紀錄一起刪除。
    @router.delete('/api/auth/account')
    def delete_account(request: Request):
        """PDPA Article 3/11 style deletion: account, sessions and design projects."""
        session = auth.require_session(request, csrf=True)
        with auth.database() as db:
            auth.forget_user(db, session.user_id)
        response = JSONResponse({'deleted': True}, headers=NO_STORE)
        auth.clear_cookie(response, settings.session_cookie)
        return response


# 【說明】組裝：把上面各組 API 裝到同一個 router，交給 server.py。
def create_auth_router(auth: AuthService) -> APIRouter:
    router = APIRouter(tags=['authentication'])
    rate_limiter = FixedWindowRateLimiter()
    add_session_routes(router, auth, rate_limiter)
    add_google_login_route(router, auth, rate_limiter)
    add_google_callback_route(router, auth)
    add_account_routes(router, auth)
    return router
