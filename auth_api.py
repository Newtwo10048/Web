"""W09 login (Google OAuth 2.0 + OpenID Connect, course demo login), JWT lab and W10 session cookies.

Design notes
- Login state lives in a server-side session. The browser only holds a random session ID in an
  HttpOnly cookie; SQLite stores the SHA-256 of that ID, so a leaked database has no usable cookie.
- Cookie names follow the course rule <student_no>_<app_id>_*. Domain is never set (host-only) and
  Path follows the public app path, so other student apps on the same host do not receive it.
- Requests that change data must send X-CSRF-Token and pass an Origin check.
- Google secrets come only from environment variables / .env, never from browser code.
"""
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
from typing import Annotated, Callable
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from course_api import EMAIL_PATTERN

STUDENT_NO = 's112321008'
APP_ID = 'playground'
SAFE_METHODS = {'GET', 'HEAD', 'OPTIONS'}
NO_STORE = {'Cache-Control': 'no-store'}
GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
GOOGLE_ISSUERS = {'https://accounts.google.com', 'accounts.google.com'}
JWT_ISSUER = f'{APP_ID}-{STUDENT_NO}'
TOKEN_SECONDS = 300
OAUTH_STATE_SECONDS = 600
# OAuth/redirect pages resolve relative to /<prefix>/api/auth/google/*, keeping the reverse-proxy prefix.
LOGIN_PAGE = '../../../studio.html'


def load_env_file(path):
    """Read KEY=VALUE lines from .env without extra packages. Existing environment variables win."""
    try:
        lines = Path(path).read_text(encoding='utf-8-sig').splitlines()
    except (FileNotFoundError, NotADirectoryError):
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = (part.strip() for part in line.split('=', 1))
        if key.startswith('export '):
            key = key[7:].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', key):
            os.environ.setdefault(key, value)


def _flag(value, default):
    if value is None or not str(value).strip():
        return default
    return str(value).strip().lower() not in {'0', 'false', 'no', 'off'}


def _cookie_path(value):
    path = value.strip() or '/'
    if not path.startswith('/'):
        path = '/' + path
    if not path.endswith('/'):
        path += '/'
    return path if re.fullmatch(r'[A-Za-z0-9/_.~-]+', path) else '/'


@dataclass(frozen=True)
class AuthSettings:
    public_url: str = ''
    cookie_path: str = '/'
    cookie_secure: bool = True
    session_seconds: int = 8 * 60 * 60
    google_client_id: str = ''
    google_client_secret: str = field(default='', repr=False)
    jwt_secret: bytes = field(default_factory=lambda: secrets.token_bytes(32), repr=False)
    demo_login: bool = True
    cookie_prefix: str = f'{STUDENT_NO}_{APP_ID}'

    @property
    def session_cookie(self):
        return f'{self.cookie_prefix}_session'

    @property
    def oauth_cookie(self):
        return f'{self.cookie_prefix}_oauth'

    @property
    def lab_cookie(self):
        return f'{self.cookie_prefix}_lab'

    @property
    def oauth_cookie_path(self):
        # Least privilege: the state-binding cookie is only sent to /api/auth/google/*.
        return f'{self.cookie_path}api/auth/google/'

    @property
    def google_enabled(self):
        return bool(self.google_client_id and self.google_client_secret)

    @property
    def public_origin(self):
        if not self.public_url:
            return ''
        parts = urlsplit(self.public_url)
        return f'{parts.scheme}://{parts.netloc}'

    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        public_url = env.get('PLAYGROUND_PUBLIC_URL', '').strip()
        if public_url and not public_url.endswith('/'):
            public_url += '/'
        if public_url and urlsplit(public_url).scheme not in {'http', 'https'}:
            public_url = ''
        path = env.get('PLAYGROUND_COOKIE_PATH', '') or (urlsplit(public_url).path if public_url else '/')
        secret = env.get('PLAYGROUND_JWT_SECRET', '')
        return cls(
            public_url=public_url,
            cookie_path=_cookie_path(path),
            cookie_secure=_flag(env.get('PLAYGROUND_COOKIE_SECURE'), True),
            google_client_id=env.get('GOOGLE_CLIENT_ID', '').strip(),
            google_client_secret=env.get('GOOGLE_CLIENT_SECRET', '').strip(),
            # Shorter secrets are ignored: HS256 needs a long random key.
            jwt_secret=secret.encode() if len(secret) >= 32 else secrets.token_bytes(32),
            demo_login=_flag(env.get('PLAYGROUND_DEMO_LOGIN'), True),
        )


class ApiProblem(Exception):
    """An HTTP error with a stable `code`, so the frontend can tell 401 login / 403 CSRF apart."""

    def __init__(self, status, detail, code, headers=None):
        super().__init__(detail)
        self.status, self.detail, self.code, self.headers = status, detail, code, headers or {}


def register_auth_errors(app):
    @app.exception_handler(ApiProblem)
    async def api_problem(request, exc):
        return JSONResponse({'detail': exc.detail, 'code': exc.code}, status_code=exc.status,
                            headers={**NO_STORE, **exc.headers})


class GoogleLoginError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


class TokenError(Exception):
    def __init__(self, message, code='token_invalid'):
        super().__init__(message)
        self.message, self.code = message, code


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


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def iso(moment):
    """Fixed-width UTC timestamps, so SQLite string comparison follows time order."""
    return moment.astimezone(timezone.utc).isoformat(timespec='microseconds')


def same_secret(given, expected):
    """Constant-time comparison that also accepts non-ASCII input from headers or query strings."""
    return hmac.compare_digest(given.encode('utf-8', 'surrogatepass'), expected.encode('utf-8', 'surrogatepass'))


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def b64url_decode(segment):
    if not re.fullmatch(r'[A-Za-z0-9_-]*', segment):
        raise ValueError('not base64url')
    return base64.urlsafe_b64decode(segment + '=' * (-len(segment) % 4))


def sign_jwt(claims, secret):
    header = b64url(json.dumps({'alg': 'HS256', 'typ': 'JWT'}, separators=(',', ':')).encode())
    payload = b64url(json.dumps(claims, separators=(',', ':')).encode())
    signature = hmac.new(secret, f'{header}.{payload}'.encode(), hashlib.sha256).digest()
    return f'{header}.{payload}.{b64url(signature)}'


def verify_jwt(token, secret, now):
    parts = token.split('.')
    if len(parts) != 3:
        raise TokenError('Token 格式錯誤：JWT 應由 header.payload.signature 三段組成。')
    try:
        header = json.loads(b64url_decode(parts[0]))
        claims = json.loads(b64url_decode(parts[1]))
        signature = b64url_decode(parts[2])
    except (ValueError, UnicodeDecodeError):
        raise TokenError('Token 無法解析。')
    if not isinstance(header, dict) or not isinstance(claims, dict) or header.get('alg') != 'HS256':
        # Never trust the token to choose its algorithm (blocks alg=none downgrades).
        raise TokenError('Token 使用不接受的簽章演算法。')
    expected = hmac.new(secret, f'{parts[0]}.{parts[1]}'.encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(signature, expected):
        raise TokenError('簽章驗證失敗：Token 內容可能遭到竄改。')
    if claims.get('iss') != JWT_ISSUER or not isinstance(claims.get('sub'), str):
        raise TokenError('Token 的發行者或使用者識別碼不正確。')
    exp = claims.get('exp')
    if not isinstance(exp, int) or exp <= now:
        raise TokenError('Token 已過期，請重新取得。', 'token_expired')
    return claims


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


def clean_text(value, limit):
    text = re.sub(r'[\x00-\x1f\x7f]', '', str(value or '')).strip()
    return text[:limit]


def safe_picture(value):
    try:
        url = urlsplit(str(value or ''))
    except ValueError:
        return None
    host = url.hostname or ''
    if url.scheme == 'https' and (host == 'googleusercontent.com' or host.endswith('.googleusercontent.com')):
        return url.geturl()[:500]
    return None


class AuthService:
    def __init__(self, database_path, settings, google_exchange=None, clock=None):
        self.path = Path(database_path)
        self.settings = settings
        self.google_exchange = google_exchange or exchange_google_code
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self.account_cleanups: list[Callable] = []
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.database() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def database(self):
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys = ON')
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def now(self):
        return self.clock()

    @staticmethod
    def owner_key(user_id):
        """Owner key for data saved while signed in, e.g. design projects (never the raw user ID)."""
        return digest(f'user:{user_id}')

    def forget_user(self, db, user_id):
        """Delete a user and everything other modules saved for them (their projects, ...)."""
        owner = self.owner_key(user_id)
        for cleanup in self.account_cleanups:
            cleanup(db, owner)
        db.execute('DELETE FROM users WHERE id = ?', (user_id,))  # sessions cascade

    def cleanup(self, db):
        now = iso(self.now())
        db.execute('DELETE FROM sessions WHERE expires_at <= ?', (now,))
        db.execute('DELETE FROM oauth_states WHERE expires_at <= ?', (now,))
        # Demo identities are throwaway: once no session remains, remove them and what they created.
        stale = db.execute("SELECT id FROM users WHERE provider = 'demo' AND id NOT IN (SELECT user_id FROM sessions)")
        for row in stale.fetchall():
            self.forget_user(db, row['id'])

    def session_cookie_values(self, request):
        """All values sent for our session cookie name. More than one means Cookie Tossing or a Path clash."""
        name = self.settings.session_cookie
        values = []
        for chunk in request.headers.get('cookie', '').split(';'):
            key, separator, value = chunk.strip().partition('=')
            if separator and key == name:
                values.append(value.strip())
        return values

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

    def lookup(self, session_id):
        with self.database() as db:
            row = db.execute('''SELECT s.*, u.provider, u.display_name, u.created_at AS user_created_at,
                u.last_login_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?''',
                             (digest(session_id),)).fetchone()
            if not row:
                return None
            if row['expires_at'] <= iso(self.now()):
                db.execute('DELETE FROM sessions WHERE id_hash = ?', (row['id_hash'],))
                return None
        return Session(row['id_hash'], row['user_id'], row['provider'], row['display_name'], row['email'],
                       row['picture'], row['csrf_token'], row['created_at'], row['expires_at'],
                       row['user_created_at'], row['last_login_at'])

    def create_session(self, db, user_id, email=None, picture=None):
        session_id = secrets.token_urlsafe(32)
        now = self.now()
        expires = now + timedelta(seconds=self.settings.session_seconds)
        db.execute('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)', (
            digest(session_id), user_id, secrets.token_urlsafe(32), email, picture, iso(now), iso(expires)))
        db.execute('UPDATE users SET last_login_at = ? WHERE id = ?', (iso(now), user_id))
        return session_id

    def drop_request_sessions(self, db, request):
        # Rotate on every login: an old (possibly planted) session ID never becomes authenticated.
        for value in self.session_cookie_values(request):
            db.execute('DELETE FROM sessions WHERE id_hash = ?', (digest(value),))

    def set_cookie(self, response, name, value, max_age, path=None):
        response.set_cookie(name, value, max_age=max_age, path=path or self.settings.cookie_path,
                            secure=self.settings.cookie_secure, httponly=True, samesite='Lax')

    def clear_cookie(self, response, name, path=None):
        # Delete with the same name/Path/attributes that created it, or the browser keeps the old one.
        response.delete_cookie(name, path=path or self.settings.cookie_path,
                               secure=self.settings.cookie_secure, httponly=True, samesite='Lax')

    def allowed_origins(self, request):
        origins = {f"{request.url.scheme}://{request.headers.get('host', request.url.netloc)}"}
        if self.settings.public_origin:
            origins.add(self.settings.public_origin)
        return origins

    def check_origin(self, request):
        origin = request.headers.get('origin')
        # Browsers send Origin with fetch/form POST, PATCH and DELETE; curl and TestClient may omit it.
        if origin is not None and origin not in self.allowed_origins(request):
            raise ApiProblem(403, '請求來源不符（Origin 檢查失敗）。若部署在反向代理後方，請在 .env 設定 PLAYGROUND_PUBLIC_URL。', 'origin')

    def require_csrf(self, request, session):
        self.check_origin(request)
        token = request.headers.get('x-csrf-token', '')
        if not token or not same_secret(token, session.csrf_token):
            raise ApiProblem(403, 'CSRF 驗證失敗：缺少或不正確的 X-CSRF-Token，請重新整理頁面後再試。', 'csrf')

    def require_session(self, request, csrf=False):
        session = self.session_from_request(request)
        if not session:
            raise ApiProblem(401, '請先登入。', 'login_required')
        if csrf:
            self.require_csrf(request, session)
        return session

    def profile(self, session):
        return {
            'name': session.display_name, 'email': session.email, 'picture': session.picture,
            'email_verified': session.provider == 'google', 'provider': session.provider, 'role': 'member',
            'created_at': session.user_created_at, 'last_login_at': session.last_login_at,
            'session_expires_at': session.expires_at, 'csrf_token': session.csrf_token,
        }

    def redirect_uri(self, request):
        if self.settings.public_url:
            return f'{self.settings.public_url}api/auth/google/callback'
        return str(request.url_for('google_callback'))

    def bearer_claims(self, authorization):
        if not authorization or not authorization.startswith('Bearer '):
            raise ApiProblem(401, '缺少 Authorization: Bearer Token。', 'token_missing',
                             {'WWW-Authenticate': 'Bearer realm="playground"'})
        try:
            return verify_jwt(authorization[7:].strip(), self.settings.jwt_secret, int(self.now().timestamp()))
        except TokenError as error:
            raise ApiProblem(401, error.message, error.code,
                             {'WWW-Authenticate': 'Bearer realm="playground", error="invalid_token"'})


class DemoLogin(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)

    @field_validator('email', mode='before')
    @classmethod
    def trim_email(cls, value):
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


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    display_name: str = Field(min_length=1, max_length=30)

    @field_validator('display_name', mode='before')
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator('display_name')
    @classmethod
    def printable(cls, value):
        if re.search(r'[\x00-\x1f\x7f]', value):
            raise ValueError('control characters')
        return value


AuthorizationHeader = Annotated[str | None, Header()]


def create_auth_router(auth: AuthService) -> APIRouter:
    settings = auth.settings
    router = APIRouter(tags=['W09 login and W10 session'])

    def login_redirect(query):
        return RedirectResponse(f'{LOGIN_PAGE}?{query}#auth', status_code=303, headers=NO_STORE)

    @router.get('/api/auth/config')
    def config():
        return {'google_enabled': settings.google_enabled, 'demo_login': settings.demo_login,
                'session_cookie': {'name': settings.session_cookie, 'path': settings.cookie_path, 'domain': None,
                                   'http_only': True, 'secure': settings.cookie_secure, 'same_site': 'Lax',
                                   'max_age': settings.session_seconds}}

    @router.get('/api/auth/me')
    def me(request: Request):
        session = auth.session_from_request(request)
        if session:
            return JSONResponse(auth.profile(session), headers=NO_STORE)
        response = JSONResponse({'detail': '尚未登入。', 'code': 'login_required'}, status_code=401, headers=NO_STORE)
        if auth.session_cookie_values(request):
            auth.clear_cookie(response, settings.session_cookie)  # expired or unknown session ID
        return response

    @router.post('/api/auth/demo-login')
    def demo_login(body: DemoLogin, request: Request):
        """W09 Task 2: simulated login. Only formats are checked; email and password are not stored."""
        if not settings.demo_login:
            raise ApiProblem(404, '此伺服器未開放示範登入。', 'demo_disabled')
        auth.check_origin(request)  # login CSRF: another site must not sign the browser in
        now = iso(auth.now())
        user_id = uuid4().hex
        with auth.database() as db:
            auth.drop_request_sessions(db, request)
            auth.cleanup(db)
            db.execute('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', (
                user_id, 'demo', digest(f'demo:{uuid4()}'), f'示範玩家 {secrets.token_hex(2).upper()}', now, now))
            session_id = auth.create_session(db, user_id)
        response = JSONResponse(auth.profile(auth.lookup(session_id)), headers=NO_STORE)
        auth.set_cookie(response, settings.session_cookie, session_id, settings.session_seconds)
        return response

    @router.get('/api/auth/google/login')
    def google_login(request: Request):
        if not settings.google_enabled:
            return login_redirect('login_error=google_not_configured')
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
        return response

    @router.get('/api/auth/google/callback', name='google_callback')
    def google_callback(request: Request, code: str = '', state: str = '', error: str = ''):
        def fail(reason):
            response = login_redirect(f'login_error={reason}')
            auth.clear_cookie(response, settings.oauth_cookie, settings.oauth_cookie_path)
            return response

        if not settings.google_enabled:
            return fail('google_not_configured')
        binding = request.cookies.get(settings.oauth_cookie, '')
        row = None
        if binding:
            with auth.database() as db:
                row = db.execute('SELECT * FROM oauth_states WHERE id_hash = ?', (digest(binding),)).fetchone()
                db.execute('DELETE FROM oauth_states WHERE id_hash = ?', (digest(binding),))  # one-time use
        if error:
            return fail('google_denied')
        if (not row or not code or row['expires_at'] <= iso(auth.now())
                or not same_secret(row['state'], state)):
            return fail('state')
        try:
            tokens = auth.google_exchange(code, row['code_verifier'], auth.redirect_uri(request), settings)
            claims = verify_google_id_token(tokens.get('id_token'), settings.google_client_id, row['nonce'],
                                            auth.now().timestamp())
        except GoogleLoginError as problem:
            return fail(problem.reason)
        email = clean_text(claims['email'], 254)
        name = clean_text(claims.get('name'), 30) or clean_text(email.split('@')[0], 30) or 'Google 使用者'
        now = iso(auth.now())
        with auth.database() as db:
            subject = digest(f"google:{claims['sub']}")  # pseudonymous; still personal data under the PDPA
            user = db.execute('SELECT id FROM users WHERE subject_hash = ?', (subject,)).fetchone()
            user_id = user['id'] if user else uuid4().hex
            if not user:
                db.execute('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', (user_id, 'google', subject, name, now, now))
            auth.drop_request_sessions(db, request)
            auth.cleanup(db)
            # Email and picture are kept only with this session and disappear at logout or expiry.
            session_id = auth.create_session(db, user_id, email=email, picture=safe_picture(claims.get('picture')))
        response = login_redirect('login=google')
        auth.set_cookie(response, settings.session_cookie, session_id, settings.session_seconds)
        auth.clear_cookie(response, settings.oauth_cookie, settings.oauth_cookie_path)
        return response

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

    @router.patch('/api/auth/profile')
    def update_profile(body: ProfileUpdate, request: Request):
        session = auth.require_session(request, csrf=True)
        with auth.database() as db:
            db.execute('UPDATE users SET display_name = ? WHERE id = ?', (body.display_name, session.user_id))
        values = auth.session_cookie_values(request)
        return JSONResponse(auth.profile(auth.lookup(values[0])), headers=NO_STORE)

    @router.delete('/api/auth/account')
    def delete_account(request: Request):
        """PDPA Article 3/11 style deletion: account, sessions and design projects."""
        session = auth.require_session(request, csrf=True)
        with auth.database() as db:
            auth.forget_user(db, session.user_id)
        response = JSONResponse({'deleted': True}, headers=NO_STORE)
        auth.clear_cookie(response, settings.session_cookie)
        return response

    @router.post('/api/auth/csrf-check')
    def csrf_check(request: Request):
        """W10 lab: the same protection as real writes, without changing any data."""
        auth.require_session(request, csrf=True)
        return {'ok': True, 'message': 'CSRF Token 與 Origin 檢查通過。'}

    @router.post('/api/auth/token')
    def issue_token(request: Request):
        """W09 lab: a short-lived JWT. It carries a random user ID, never email, name or password."""
        session = auth.require_session(request, csrf=True)
        issued = int(auth.now().timestamp())
        claims = {'iss': JWT_ISSUER, 'sub': session.user_id, 'role': 'member', 'iat': issued,
                  'exp': issued + TOKEN_SECONDS}
        return JSONResponse({'token': sign_jwt(claims, settings.jwt_secret), 'token_type': 'Bearer',
                             'expires_in': TOKEN_SECONDS}, headers=NO_STORE)

    @router.get('/api/token-lab/profile')
    def token_profile(authorization: AuthorizationHeader = None):
        claims = auth.bearer_claims(authorization)
        return JSONResponse({'message': 'Token 有效：伺服器只驗證簽章與期限，沒有查詢 Session。',
                             'claims': {key: claims[key] for key in ('sub', 'role', 'iat', 'exp') if key in claims}},
                            headers=NO_STORE)

    @router.get('/api/token-lab/admin')
    def token_admin(authorization: AuthorizationHeader = None):
        claims = auth.bearer_claims(authorization)
        if claims.get('role') != 'admin':
            raise ApiProblem(403, f"Token 有效，但角色 {claims.get('role')} 沒有管理員權限（403 Forbidden）。", 'forbidden')
        return {'message': '管理員示範資料'}

    return router
