"""W06: JSON API for classroom demo listings and trade intentions (not orders).

W09: when the browser has a login session, listings and requests belong to the account;
without one they keep using the per-browser X-Demo-Session identity.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import sqlite3
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ListingInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: str = Field(min_length=1, max_length=80)
    condition: Literal['近全新', '輕微使用', '明顯使用']
    kind: Literal['sale', 'exchange']
    price: int = Field(default=0, ge=0, le=100000, strict=True, validate_default=True)
    wanted: str = Field(default='', max_length=100, validate_default=True)
    description: str = Field(default='', max_length=500)

    @field_validator('price')
    @classmethod
    def valid_price(cls, value, info):
        if info.data.get('kind') == 'sale' and value < 1:
            raise ValueError('售價須為 1–100000 元整數')
        return value

    @field_validator('wanted')
    @classmethod
    def valid_wanted(cls, value, info):
        if info.data.get('kind') == 'exchange' and not value:
            raise ValueError('請填寫想交換的卡牌')
        return value

    @model_validator(mode='after')
    def require_terms(self):
        if self.kind == 'exchange':
            self.price = 0
        else:
            self.wanted = ''
        return self


class RequestInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    listing_id: str = Field(min_length=1, max_length=80)
    offer: str = Field(default='', max_length=100)
    message: str = Field(default='', max_length=500)


SessionHeader = Annotated[str | None, Header(alias='X-Demo-Session')]


def session_key(value: str | None, required=True) -> str:
    """A demo capability, not an account. Never return this key in public JSON."""
    if not value and not required:
        return ''
    try:
        normalized = str(UUID(value or '', version=None))
        if UUID(normalized).version != 4:
            raise ValueError()
    except (ValueError, AttributeError):
        raise HTTPException(401, '示範識別碼無效，請重新整理頁面。')
    return hashlib.sha256(normalized.encode()).hexdigest()


def create_trade_router(database_path: Path, auth=None) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)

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
            CREATE TABLE IF NOT EXISTS listings (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, condition TEXT NOT NULL,
                kind TEXT NOT NULL, price INTEGER NOT NULL, wanted TEXT NOT NULL,
                description TEXT NOT NULL, owner_key TEXT NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES listings(id),
                owner_key TEXT NOT NULL, offer TEXT NOT NULL, message TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS one_pending_request
            ON requests(owner_key, listing_id) WHERE status = 'pending';
        ''')
        seeds = [
            ('demo-1', 'Lightning Bolt', '近全新', 'sale', 120, '', '紅色法術。示範刊登與價格，卡面為示意圖。'),
            ('demo-2', 'Counterspell', '輕微使用', 'exchange', 0, 'Island 或其他藍色卡牌', '想交換藍色牌組用卡，歡迎提出搭配。'),
            ('demo-3', 'Llanowar Elves', '近全新', 'sale', 45, '', '綠色生物卡。適合示範低價篩選。'),
            ('demo-4', 'Sol Ring', '輕微使用', 'sale', 180, '', '無色神器卡。示範價格不是市場行情。'),
            ('demo-5', 'Swords to Plowshares', '明顯使用', 'exchange', 0, '白色生物卡', '卡況有使用痕跡，交換前請確認品況。'),
            ('demo-6', 'Island', '近全新', 'sale', 15, '', '基本地。可先收藏，再於收藏清單查看。'),
        ]
        db.executemany('INSERT OR IGNORE INTO listings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                       [(*row, 'seed', '2026-10-20T00:00:00+00:00') for row in seeds])

    router = APIRouter(prefix='/api/trade', tags=['Course demo trading'])

    def owner_for(request, header_value, required=True, write=False):
        """Signed-in account first (cookie session, CSRF-checked for writes), else the demo header."""
        session = auth.session_from_request(request) if auth else None
        if session:
            if write:
                auth.require_csrf(request, session)
            return auth.owner_key(session.user_id)
        return session_key(header_value, required)

    if auth:
        def remove_account_data(db, key):
            db.execute('DELETE FROM requests WHERE owner_key = ? OR listing_id IN '
                       '(SELECT id FROM listings WHERE owner_key = ?)', (key, key))
            db.execute('DELETE FROM listings WHERE owner_key = ?', (key,))
        auth.account_cleanups.append(remove_account_data)

    def public_listing(row, key):
        item = dict(row)
        owner = item.pop('owner_key')
        return {**item, 'game': 'Magic: The Gathering', 'is_mine': owner == key,
                'seller': '我的示範刊登' if owner == key else ('示範賣家' if owner == 'seed' else '示範玩家')}

    @router.get('/listings')
    def list_listings(request: Request, x_demo_session: SessionHeader = None):
        key = owner_for(request, x_demo_session, required=False)
        with database() as db:
            rows = db.execute('SELECT * FROM listings ORDER BY created_at DESC, id').fetchall()
        return {'items': [public_listing(row, key) for row in rows], 'demo': True}

    @router.post('/listings', status_code=201)
    def publish_listing(body: ListingInput, request: Request, x_demo_session: SessionHeader = None):
        key = owner_for(request, x_demo_session, write=True)
        item = {'id': str(uuid4()), **body.model_dump(), 'owner_key': key,
                'created_at': datetime.now(timezone.utc).isoformat()}
        with database() as db:
            db.execute('''INSERT INTO listings
                (id, name, condition, kind, price, wanted, description, owner_key, created_at)
                VALUES (:id, :name, :condition, :kind, :price, :wanted, :description, :owner_key, :created_at)''', item)
        return public_listing(item, key)

    @router.get('/requests')
    def list_requests(request: Request, x_demo_session: SessionHeader = None):
        key = owner_for(request, x_demo_session)
        with database() as db:
            rows = db.execute('''SELECT r.id, r.listing_id, r.offer, r.message, r.status,
                r.created_at, l.name, l.kind, l.price FROM requests r
                JOIN listings l ON r.listing_id = l.id WHERE r.owner_key = ?
                ORDER BY r.created_at DESC''', (key,)).fetchall()
        return {'items': [dict(row) for row in rows], 'demo': True}

    @router.post('/requests', status_code=201)
    def submit_request(body: RequestInput, request: Request, x_demo_session: SessionHeader = None):
        key = owner_for(request, x_demo_session, write=True)
        with database() as db:
            listing = db.execute('SELECT * FROM listings WHERE id = ?', (body.listing_id,)).fetchone()
            if not listing:
                raise HTTPException(404, '找不到這筆刊登，請重新載入市場。')
            if listing['owner_key'] == key:
                raise HTTPException(409, '不能對自己的刊登提出申請。')
            if listing['kind'] == 'exchange' and not body.offer:
                return JSONResponse(status_code=422, content={
                    'detail': '請填寫你可以交換的卡牌。',
                    'errors': {'offer': '請填寫你可以交換的卡牌。'}})
            request_id = str(uuid4())
            try:
                db.execute('INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?)',
                           (request_id, body.listing_id, key, body.offer if listing['kind'] == 'exchange' else '',
                            body.message, 'pending', datetime.now(timezone.utc).isoformat()))
            except sqlite3.IntegrityError:
                raise HTTPException(409, '你已提出這張卡的申請，可到「我的申請」查看。')
        return {'id': request_id, 'status': 'pending', 'demo': True}

    @router.delete('/requests/{request_id}')
    def cancel_request(request_id: str, request: Request, x_demo_session: SessionHeader = None):
        key = owner_for(request, x_demo_session, write=True)
        with database() as db:
            row = db.execute('SELECT status FROM requests WHERE id = ? AND owner_key = ?', (request_id, key)).fetchone()
            if not row:
                raise HTTPException(404, '找不到你的申請。')
            db.execute("UPDATE requests SET status = 'cancelled' WHERE id = ? AND owner_key = ?", (request_id, key))
        return {'id': request_id, 'status': 'cancelled'}

    return router


def create_member_router(database_path: Path, auth) -> APIRouter:
    """W06/W07 member navigation: these endpoints answer 401 until the browser has a login session."""
    database_path = Path(database_path)
    router = APIRouter(prefix='/api/member', tags=['W09 member area'])

    def rows(sql, parameters):
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            return connection.execute(sql, parameters).fetchall()
        finally:
            connection.close()

    @router.get('/menu')
    def member_menu(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        listings = rows('SELECT COUNT(*) FROM listings WHERE owner_key = ?', (key,))[0][0]
        return {'items': [{'cid': 'my-listings', 'name': '我的刊登', 'n': listings},
                          {'cid': 'account', 'name': '帳號與隱私', 'n': None}]}

    @router.get('/listings')
    def member_listings(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        found = rows('SELECT id, name, condition, kind, price, created_at FROM listings '
                     'WHERE owner_key = ? ORDER BY created_at DESC, id', (key,))
        return {'items': [dict(row) for row in found]}

    return router
