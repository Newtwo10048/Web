"""Account-owned canvas, card and deck data with public read-only sharing.

Works belong to one of the owner's projects (project_id) or to none; the old fixed games A/B/C stay in the
data for older pages, but the toolbox groups works by project. Cards have effect text, a free card type
(角色, 事件, 地點, …) and attributes such as 攻擊 3 or 稀有度 稀有.
"""
from functools import partial
import json
import re
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from db import now_iso, open_database
from work_schema import init_work_database


Game = Literal['A', 'B', 'C']
WorkKind = Literal['canvas', 'card', 'deck']
SINGLE_LINE_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
TEXT_CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')  # line breaks and tabs are fine
CARD_TYPES = ('角色', '法術', '道具', '事件', '資源', '地點')  # suggestions only: any short type is accepted
MAX_ATTRIBUTES = 12


def single_line(value: str) -> str:
    if SINGLE_LINE_CONTROL.search(value):
        raise ValueError('control characters')
    return value


def multi_line(value: str) -> str:
    if TEXT_CONTROL.search(value):
        raise ValueError('control characters')
    return value


CardType = Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
CardEffect = Annotated[str, Field(max_length=500), AfterValidator(multi_line)]
# '' means "not in a project"; otherwise one of the owner's project IDs (checked against the database).
ProjectRef = Annotated[str, Field(max_length=64, pattern=r'^[A-Za-z0-9_-]*$')]


class CardAttribute(BaseModel):
    """需求 72: e.g. {"name": "攻擊", "value": "3"} or {"name": "陣營", "value": "森林"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
    value: Annotated[str, Field(max_length=40), AfterValidator(single_line)] = ''


class WorkCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    kind: WorkKind
    name: str = Field(min_length=1, max_length=60)
    game: Game = 'A'
    project_id: ProjectRef = ''
    is_public: bool = False
    cost: int = Field(default=1, ge=0, le=99)
    card_type: CardType = '角色'
    symbol: str = Field(default='✧', min_length=1, max_length=8)
    effect: CardEffect = ''
    attributes: list[CardAttribute] = Field(default_factory=list, max_length=MAX_ATTRIBUTES)


class WorkUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: str | None = Field(default=None, min_length=1, max_length=60)
    game: Game | None = None
    project_id: ProjectRef | None = None
    is_public: bool | None = None
    cost: int | None = Field(default=None, ge=0, le=99)
    card_type: CardType | None = None
    symbol: str | None = Field(default=None, min_length=1, max_length=8)
    effect: CardEffect | None = None
    attributes: list[CardAttribute] | None = Field(default=None, max_length=MAX_ATTRIBUTES)

    @model_validator(mode='after')
    def changes_required(self):
        if not self.model_fields_set or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError('send at least one field, and no null values')
        return self


class CanvasNodeInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    text: str = Field(max_length=500)
    x: int = Field(ge=0, le=10000)
    y: int = Field(ge=0, le=10000)
    type: Literal['idea', 'note']


class CanvasInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    nodes: list[CanvasNodeInput] = Field(max_length=200)
    edges: list[tuple[str, str]] = Field(max_length=1000)
    updated_at: str = Field(min_length=1)

    @model_validator(mode='after')
    def valid_graph(self):
        node_ids = [node.id for node in self.nodes]
        if len(node_ids) != len(set(node_ids)):
            raise ValueError('node IDs must be unique')
        known = set(node_ids)
        edges = set()
        for source, target in self.edges:
            if source not in known or target not in known or source == target:
                raise ValueError('edges must connect two different nodes in this canvas')
            key = tuple(sorted((source, target)))
            if key in edges:
                raise ValueError('duplicate edge')
            edges.add(key)
        return self


class DeckCardInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    card_id: str = Field(min_length=1, max_length=64)
    quantity: int = Field(ge=1, le=99)


class DeckInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    cards: list[DeckCardInput] = Field(max_length=100)
    updated_at: str = Field(min_length=1)

    @model_validator(mode='after')
    def unique_cards(self):
        ids = [card.card_id for card in self.cards]
        if len(ids) != len(set(ids)):
            raise ValueError('card IDs must be unique')
        return self


CARD_FIELDS = ('cost', 'card_type', 'symbol', 'effect', 'attributes')


def attributes_json(attributes):
    return json.dumps([attribute.model_dump() for attribute in attributes or []], ensure_ascii=False)


class WorkAccess:
    """Turns a request into an owner key; visitors (None) may read public works."""

    def __init__(self, auth):
        self.auth = auth

    def viewer(self, request):
        session = self.auth.session_from_request(request)
        return self.auth.owner_key(session.user_id) if session else None

    def writer(self, request):
        return self.auth.owner_key(self.auth.require_session(request, csrf=True).user_id)


def project_for(db, project_id, owner_key):
    """'' (no project) or one of the owner's projects; anything else is refused."""
    if not project_id:
        return None
    if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, owner_key)).fetchone():
        raise HTTPException(404, '找不到你的這個專案，作品無法放進去。')
    return project_id


def visible_work(db, work_id, owner_key):
    row = db.execute('SELECT * FROM works WHERE id = ? AND (is_public = 1 OR owner_key = ?)',
                     (work_id, owner_key or '')).fetchone()
    if not row:
        raise HTTPException(404, '找不到這項公開作品。')
    return row


def serialize_work(db, row, owner_key):
    item = {
        'id': row['id'], 'kind': row['kind'], 'name': row['name'], 'game': row['game'],
        'is_public': bool(row['is_public']), 'is_owner': row['owner_key'] == owner_key,
        'updated_at': row['updated_at']
    }
    # Only the owner learns which (possibly private) project a work belongs to.
    item['project_id'] = row['project_id'] if item['is_owner'] else None
    if row['kind'] == 'canvas':
        item['nodes'] = [dict(node) for node in db.execute(
            'SELECT id, text, x, y, type FROM canvas_nodes WHERE work_id = ? ORDER BY rowid', (row['id'],))]
        item['edges'] = [[edge['source_id'], edge['target_id']] for edge in db.execute(
            'SELECT source_id, target_id FROM canvas_edges WHERE work_id = ?', (row['id'],))]
    elif row['kind'] == 'card':
        card = db.execute('SELECT cost, card_type, symbol, effect, attrs_json FROM work_cards WHERE work_id = ?',
                          (row['id'],)).fetchone()
        item.update(cost=card['cost'], type=card['card_type'], symbol=card['symbol'], effect=card['effect'],
                    attributes=json.loads(card['attrs_json'] or '[]'))
    else:
        item['cards'] = {
            card['card_id']: card['quantity'] for card in db.execute('''
                SELECT dc.card_id, dc.quantity FROM deck_cards dc
                JOIN works c ON c.id = dc.card_id
                WHERE dc.deck_id = ? AND (c.is_public = 1 OR c.owner_key = ?)
            ''', (row['id'], owner_key or ''))
        }
    return item


def check_game_change(db, row, changes):
    """A card and the decks that hold it stay in the same old game A/B/C."""
    next_game = changes.get('game', row['game'])
    if row['kind'] == 'card' and 'game' in changes:
        used_by_other_game = db.execute('''SELECT 1 FROM deck_cards dc JOIN works d ON d.id = dc.deck_id
            WHERE dc.card_id = ? AND d.game <> ? LIMIT 1''', (row['id'], next_game)).fetchone()
        if used_by_other_game:
            raise HTTPException(409, '此卡牌仍在其他遊戲分類的牌組中，請先移除後再變更分類。')
    if row['kind'] == 'deck' and 'game' in changes:
        incompatible_card = db.execute('''SELECT 1 FROM deck_cards dc JOIN works c ON c.id = dc.card_id
            WHERE dc.deck_id = ? AND c.game <> ? LIMIT 1''', (row['id'], next_game)).fetchone()
        if incompatible_card:
            raise HTTPException(409, '此牌組仍包含其他遊戲分類的卡牌，請先移除後再變更分類。')


def check_work_changes(db, row, changes):
    """Refuse changes that would leave a deck with cards it may not hold."""
    check_game_change(db, row, changes)
    if row['kind'] == 'card' and changes.get('is_public') is False:
        exposed_by_deck = db.execute('''SELECT 1 FROM deck_cards dc JOIN works d ON d.id = dc.deck_id
            WHERE dc.card_id = ? AND d.is_public = 1 LIMIT 1''', (row['id'],)).fetchone()
        if exposed_by_deck:
            raise HTTPException(409, '此卡牌仍被公開牌組使用，請先移除後再設為私人。')
    if changes.get('is_public') is True and row['kind'] == 'deck':
        private_card = db.execute('''SELECT 1 FROM deck_cards dc JOIN works c ON c.id = dc.card_id
            WHERE dc.deck_id = ? AND c.is_public = 0 LIMIT 1''', (row['id'],)).fetchone()
        if private_card:
            raise HTTPException(409, '牌組包含私人卡牌，請先公開或移除後再公開牌組。')


def save_work_changes(db, work_id, changes):
    core = {key: changes.pop(key) for key in ('name', 'game', 'is_public', 'project_id') if key in changes}
    if core:
        assignments = ', '.join(f'{key} = :{key}' for key in core)
        db.execute(f'UPDATE works SET {assignments}, updated_at = :stamp WHERE id = :id',
                   {**core, 'stamp': now_iso(), 'id': work_id})
    if changes:
        assignments = ', '.join(f'{key} = :{key}' for key in changes)
        db.execute(f'UPDATE work_cards SET {assignments} WHERE work_id = :id',
                   {**changes, 'id': work_id})
        db.execute('UPDATE works SET updated_at = ? WHERE id = ?', (now_iso(), work_id))


def add_work_routes(router, database, access):
    @router.get('')
    def list_works(request: Request):
        owner_key = access.viewer(request)
        with database() as db:
            rows = db.execute('''SELECT * FROM works WHERE is_public = 1 OR owner_key = ?
                ORDER BY updated_at DESC, id''', (owner_key or '',)).fetchall()
            return {'items': [serialize_work(db, row, owner_key) for row in rows]}

    @router.post('', status_code=201)
    def create_work(body: WorkCreate, request: Request):
        owner_key = access.writer(request)
        work_id = str(uuid4())
        stamp = now_iso()
        with database() as db:
            project_id = project_for(db, body.project_id, owner_key)
            db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (work_id, owner_key, body.kind, body.name, body.game, int(body.is_public), stamp, stamp, project_id))
            if body.kind == 'canvas':
                db.execute('INSERT INTO work_canvases VALUES (?)', (work_id,))
            elif body.kind == 'card':
                db.execute('''INSERT INTO work_cards (work_id, cost, card_type, symbol, effect, attrs_json)
                    VALUES (?, ?, ?, ?, ?, ?)''', (work_id, body.cost, body.card_type, body.symbol, body.effect,
                                                   attributes_json(body.attributes)))
            else:
                db.execute('INSERT INTO work_decks VALUES (?)', (work_id,))
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)

    @router.get('/{work_id}')
    def get_work(work_id: str, request: Request):
        owner_key = access.viewer(request)
        with database() as db:
            row = visible_work(db, work_id, owner_key)
            return serialize_work(db, row, owner_key)

    @router.patch('/{work_id}')
    def update_work(work_id: str, body: WorkUpdate, request: Request):
        owner_key = access.writer(request)
        changes = body.model_dump(exclude_unset=True)
        with database() as db:
            row = db.execute('SELECT * FROM works WHERE id = ? AND owner_key = ?', (work_id, owner_key)).fetchone()
            if not row:
                raise HTTPException(404, '找不到你擁有的這項作品。')
            if any(field in changes for field in CARD_FIELDS) and row['kind'] != 'card':
                raise HTTPException(422, '只有卡牌可以修改費用、類型、符號、效果與屬性。')
            if 'project_id' in changes:
                changes['project_id'] = project_for(db, changes['project_id'], owner_key)
            if 'attributes' in changes:
                changes['attrs_json'] = attributes_json(body.attributes)
                del changes['attributes']
            check_work_changes(db, row, changes)
            save_work_changes(db, work_id, changes)
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)

    @router.delete('/{work_id}')
    def delete_work(work_id: str, request: Request):
        owner_key = access.writer(request)
        with database() as db:
            deleted = db.execute('DELETE FROM works WHERE id = ? AND owner_key = ?', (work_id, owner_key)).rowcount
        if not deleted:
            raise HTTPException(404, '找不到你擁有的這項作品。')
        return {'id': work_id, 'deleted': True}


def add_content_routes(router, database, access):
    @router.put('/{work_id}/canvas')
    def save_canvas(work_id: str, body: CanvasInput, request: Request):
        owner_key = access.writer(request)
        with database() as db:
            row = db.execute('SELECT w.updated_at FROM work_canvases b JOIN works w ON w.id = b.work_id '
                             'WHERE b.work_id = ? AND w.owner_key = ?', (work_id, owner_key)).fetchone()
            if not row:
                raise HTTPException(404, '找不到你擁有的靈感畫布。')
            if row['updated_at'] != body.updated_at:
                raise HTTPException(409, '畫布已在其他分頁更新，請重新載入最新內容後再編輯。')
            stamp = now_iso(row['updated_at'])
            changed = db.execute('UPDATE works SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
                                 (stamp, work_id, owner_key, body.updated_at)).rowcount
            if not changed:
                raise HTTPException(409, '畫布已在其他分頁更新，請重新載入最新內容後再編輯。')
            db.execute('DELETE FROM canvas_nodes WHERE work_id = ?', (work_id,))
            db.executemany('INSERT INTO canvas_nodes (id, work_id, text, x, y, type) VALUES (?, ?, ?, ?, ?, ?)',
                           [(node.id, work_id, node.text, node.x, node.y, node.type) for node in body.nodes])
            db.executemany('INSERT INTO canvas_edges (work_id, source_id, target_id) VALUES (?, ?, ?)',
                           [(work_id, source, target) for source, target in body.edges])
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)

    @router.put('/{work_id}/deck')
    def save_deck(work_id: str, body: DeckInput, request: Request):
        owner_key = access.writer(request)
        with database() as db:
            deck = db.execute('''SELECT w.game, w.is_public, w.updated_at FROM work_decks d JOIN works w ON w.id = d.work_id
                WHERE d.work_id = ? AND w.owner_key = ?''', (work_id, owner_key)).fetchone()
            if not deck:
                raise HTTPException(404, '找不到你擁有的牌組。')
            if deck['updated_at'] != body.updated_at:
                raise HTTPException(409, '牌組已在其他分頁更新，請重新載入最新內容後再編輯。')
            # Any of your own cards, or anyone's public card, can go in a deck (projects replace games A/B/C).
            for entry in body.cards:
                card = db.execute('''SELECT w.owner_key, w.is_public FROM work_cards c
                    JOIN works w ON w.id = c.work_id WHERE c.work_id = ?''', (entry.card_id,)).fetchone()
                if not card or (card['owner_key'] != owner_key and not card['is_public']):
                    raise HTTPException(404, '牌組中的卡牌不存在或不可使用。')
                if deck['is_public'] and not card['is_public']:
                    raise HTTPException(409, '公開牌組不能包含私人卡牌。')
            stamp = now_iso(deck['updated_at'])
            changed = db.execute('UPDATE works SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
                                 (stamp, work_id, owner_key, body.updated_at)).rowcount
            if not changed:
                raise HTTPException(409, '牌組已在其他分頁更新，請重新載入最新內容後再編輯。')
            db.execute('DELETE FROM deck_cards WHERE deck_id = ?', (work_id,))
            db.executemany('INSERT INTO deck_cards (deck_id, card_id, quantity) VALUES (?, ?, ?)',
                           [(work_id, card.card_id, card.quantity) for card in body.cards])
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)


def create_work_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    init_work_database(database_path)

    def cleanup_account(db, owner_key):
        db.execute('DELETE FROM works WHERE owner_key = ?', (owner_key,))
    auth.account_cleanups.append(cleanup_account)

    router = APIRouter(prefix='/api/works', tags=['Owned works'])
    database, access = partial(open_database, database_path), WorkAccess(auth)
    add_work_routes(router, database, access)
    add_content_routes(router, database, access)
    return router
