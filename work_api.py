# 【說明】work_api.py：卡牌與牌組的 API，網址都是 api/works 開頭。前端是 app.js（index.html）。
"""Account-owned canvas, card and deck data with public read-only sharing.

Works belong to one of the owner's projects (project_id) or to none; the old fixed games A/B/C stay in the
data for older pages, but the toolbox groups works by project. Cards have effect text, a free card type
(角色, 事件, 地點, …) and attributes such as 攻擊 3 or 稀有度 稀有.
"""
from functools import partial
import json
import re
import sqlite3
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from access import resolve
from db import now_iso, open_database
from work_schema import init_work_database


# 舊版的遊戲分類 A／B／C，現在改用專案分類，留著是為了相容舊資料。
Game = Literal['A', 'B', 'C']
WorkKind = Literal['canvas', 'card', 'deck']
SINGLE_LINE_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
TEXT_CONTROL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')  # line breaks and tabs are fine
CARD_TYPES = ('角色', '法術', '道具', '事件', '資源', '地點')  # suggestions only: any short type is accepted
MAX_ATTRIBUTES = 12


# 【說明】單行文字不能有換行或控制字元。
def single_line(value: str) -> str:
    if SINGLE_LINE_CONTROL.search(value):
        raise ValueError('control characters')
    return value


# 【說明】多行文字可以換行，其他控制字元不行。
def multi_line(value: str) -> str:
    if TEXT_CONTROL.search(value):
        raise ValueError('control characters')
    return value


CardType = Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
CardEffect = Annotated[str, Field(max_length=500), AfterValidator(multi_line)]
# '' means "not in a project"; otherwise one of the owner's project IDs (checked against the database).
ProjectRef = Annotated[str, Field(max_length=64, pattern=r'^[A-Za-z0-9_-]*$')]


# 【說明】卡牌的一個屬性，例如「攻擊 3」。
class CardAttribute(BaseModel):
    """需求 72: e.g. {"name": "攻擊", "value": "3"} or {"name": "陣營", "value": "森林"}."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
    value: Annotated[str, Field(max_length=40), AfterValidator(single_line)] = ''


Keyword = Annotated[str, Field(min_length=1, max_length=20), AfterValidator(single_line)]
FileId = Annotated[str, Field(max_length=64, pattern=r'^[A-Za-z0-9_-]*$')]
MAX_KEYWORDS, MAX_RELATIONS = 10, 20


# 【說明】卡牌之間的組合或互斥（這個功能已停用）。
class CardRelation(BaseModel):
    """需求 85: a combo with another card, or two cards that should not be played together."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    card_id: Annotated[str, Field(min_length=1, max_length=64)]
    kind: Literal['combo', 'exclusive'] = 'combo'
    note: Annotated[str, Field(max_length=60), AfterValidator(single_line)] = ''


# 【說明】新增卡牌或牌組時可以送的欄位。kind 決定是哪一種。
class WorkCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    # 【停用】靈感畫布：不能再新增 canvas。原本是 kind: WorkKind
    kind: Literal['card', 'deck']
    name: str = Field(min_length=1, max_length=60)
    game: Game = 'A'
    project_id: ProjectRef = ''
    # 【停用】下一行：公開狀態（牌組、卡牌一律私人）
    # is_public: bool = False
    cost: int = Field(default=1, ge=0, le=99)
    card_type: CardType = '角色'
    symbol: str = Field(default='✧', min_length=1, max_length=8)
    effect: CardEffect = ''
    attributes: list[CardAttribute] = Field(default_factory=list, max_length=MAX_ATTRIBUTES)
    image: FileId = ''          # 需求 74: a picture from the owner's project assets
    keywords: list[Keyword] = Field(default_factory=list, max_length=MAX_KEYWORDS)
    # 【停用】下一行：卡牌關係
    # relations: list[CardRelation] = Field(default_factory=list, max_length=MAX_RELATIONS)


# 【說明】修改時的欄位，只要送有改的。reason 是修改原因，會寫進修改紀錄。
class WorkUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: str | None = Field(default=None, min_length=1, max_length=60)
    game: Game | None = None
    project_id: ProjectRef | None = None
    # 【停用】下一行：公開狀態
    # is_public: bool | None = None
    cost: int | None = Field(default=None, ge=0, le=99)
    card_type: CardType | None = None
    symbol: str | None = Field(default=None, min_length=1, max_length=8)
    effect: CardEffect | None = None
    attributes: list[CardAttribute] | None = Field(default=None, max_length=MAX_ATTRIBUTES)
    image: FileId | None = None
    keywords: list[Keyword] | None = Field(default=None, max_length=MAX_KEYWORDS)
    # 【停用】下一行：卡牌關係
    # relations: list[CardRelation] | None = Field(default=None, max_length=MAX_RELATIONS)
    reason: Annotated[str, Field(max_length=120), AfterValidator(single_line)] | None = None  # 需求 78: why it changed

    # 【說明】除了原因以外，至少要改一個欄位，而且不能是空值。
    @model_validator(mode='after')
    def changes_required(self):
        if not self.model_fields_set - {'reason'} or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError('send at least one field, and no null values')
        return self


# 【說明】批次修改：選幾張卡一起改費用、類型或加關鍵字。
class CardBatch(BaseModel):
    """需求 77: one change to many cards at once, e.g. every cost +1."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    ids: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(min_length=1, max_length=200)
    cost_delta: int = Field(default=0, ge=-20, le=20)
    card_type: CardType | None = None
    add_keyword: Keyword | None = None
    project_id: ProjectRef | None = None
    reason: Annotated[str, Field(max_length=120), AfterValidator(single_line)] = ''


# 【說明】CSV 匯入的一張卡。
class CardImportRow(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: str = Field(min_length=1, max_length=60)
    cost: int = Field(default=1, ge=0, le=99)
    card_type: CardType = '角色'
    symbol: str = Field(default='✧', min_length=1, max_length=8)
    effect: CardEffect = ''
    attributes: list[CardAttribute] = Field(default_factory=list, max_length=MAX_ATTRIBUTES)
    keywords: list[Keyword] = Field(default_factory=list, max_length=MAX_KEYWORDS)


# 【說明】一次匯入最多 200 張。
class CardImport(BaseModel):
    """需求 76: cards from a CSV file or a spreadsheet, made in one request."""
    model_config = ConfigDict(extra='forbid')
    project_id: ProjectRef = ''
    cards: list[CardImportRow] = Field(min_length=1, max_length=200)


# 【說明】牌組版本名稱（這個功能已停用）。
class DeckVersionInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Annotated[str, Field(min_length=1, max_length=40), AfterValidator(single_line)]


NODE_CATEGORIES = Literal['', 'mechanic', 'character', 'world', 'question', 'art', 'rule']


# 【說明】畫布節點的網址檢查（畫布已停用）。
def node_link(value: str) -> str:
    """A node's web link: http(s) only, no user name or password."""
    from urllib.parse import urlparse
    parsed = urlparse(value)
    if value and (parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password):
        raise ValueError('links must be http or https addresses')
    return value


# 【說明】畫布上的一個節點（畫布已停用）。
class CanvasNodeInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')
    text: str = Field(max_length=500)
    x: int = Field(ge=0, le=10000)
    y: int = Field(ge=0, le=10000)
    type: Literal['idea', 'note']
    # 需求 23–25: a category (and its colour), a width, a web link and a picture from the project's assets.
    category: NODE_CATEGORIES = ''
    w: int | None = Field(default=None, ge=120, le=600)
    link: Annotated[str, Field(max_length=500), AfterValidator(node_link)] = ''
    image: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')


# 【說明】儲存整張畫布的格式（畫布已停用）。
class CanvasInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    nodes: list[CanvasNodeInput] = Field(max_length=200)
    # [source, target] or [source, target, label] (需求 26: arrows go from source to target, with a short label).
    edges: list[tuple[str, str] | tuple[str, str, str]] = Field(max_length=1000)
    updated_at: str = Field(min_length=1)

    # 【說明】檢查節點不重複、連線兩端都存在。
    @model_validator(mode='after')
    def valid_graph(self):
        node_ids = [node.id for node in self.nodes]
        if len(node_ids) != len(set(node_ids)):
            raise ValueError('node IDs must be unique')
        known = set(node_ids)
        edges = set()
        for edge in self.edges:
            source, target = edge[0], edge[1]
            if len(edge) == 3 and len(edge[2]) > 40:
                raise ValueError('edge labels are at most 40 characters')
            if source not in known or target not in known or source == target:
                raise ValueError('edges must connect two different nodes in this canvas')
            key = tuple(sorted((source, target)))
            if key in edges:
                raise ValueError('duplicate edge')
            edges.add(key)
        return self


# 【說明】牌組裡的一種卡和張數（1 到 99）。
class DeckCardInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    card_id: str = Field(min_length=1, max_length=64)
    quantity: int = Field(ge=1, le=99)


# 【說明】儲存牌組內容：整份卡牌清單，加上版本時間。
class DeckInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    cards: list[DeckCardInput] = Field(max_length=100)
    updated_at: str = Field(min_length=1)

    # 【說明】同一張卡在清單裡只能出現一次，張數用 quantity 表示。
    @model_validator(mode='after')
    def unique_cards(self):
        ids = [card.card_id for card in self.cards]
        if len(ids) != len(set(ids)):
            raise ValueError('card IDs must be unique')
        return self


CARD_FIELDS = ('cost', 'card_type', 'symbol', 'effect', 'attributes', 'image', 'keywords', 'relations')


# 【說明】把關係清單轉成 JSON 文字。
def relations_json(relations):
    return json.dumps([relation.model_dump() for relation in relations or []], ensure_ascii=False)


# 【說明】把屬性清單轉成 JSON 文字，存進資料庫的一個欄位。
def attributes_json(attributes):
    return json.dumps([attribute.model_dump() for attribute in attributes or []], ensure_ascii=False)




# 【說明】檢查這個請求是誰。三種用法：訪客也可以、要登入、要登入而且能修改。
class WorkAccess:
    """Turns a request into an owner key; visitors (None) may read public works."""

    # 【說明】記住 auth，後面的方法才能用。
    def __init__(self, auth):
        self.auth = auth

    # 【說明】有登入就回傳 owner_key，沒登入回傳 None，不會擋下來。
    def viewer(self, request):
        session = self.auth.session_from_request(request)
        return self.auth.owner_key(session.user_id) if session else None

    # 【說明】一定要登入，否則 401。讀取用，所以不檢查 CSRF。
    def member(self, request):
        """A signed-in reader (no CSRF check: GET requests)."""
        return self.auth.owner_key(self.auth.require_session(request).user_id)

    # 【說明】一定要登入，還要通過 CSRF 檢查。修改資料的 API 都用這個。
    def writer(self, request):
        return self.auth.owner_key(self.auth.require_session(request, csrf=True).user_id)


# 【說明】卡圖必須是自己專案裡的圖片，不能填別人的檔案編號。
def check_image(db, file_id, owner_key):
    if file_id and not db.execute("SELECT 1 FROM project_files WHERE id = ? AND owner_key = ? AND mime LIKE 'image/%'",
                                  (file_id, owner_key)).fetchone():
        raise HTTPException(422, '卡圖要用你自己專案裡的圖片素材。')

HISTORY_FIELDS = (('name', '名稱'), ('cost', '費用'), ('type', '類型'), ('effect', '效果'), ('attributes', '屬性'),
                  ('keywords', '關鍵字'))

# 【說明】比較卡牌修改前後，把不同的地方記下來（例如費用 3 → 2）。
def record_history(db, before, after, reason=''):
    changes = []
    for field, label in HISTORY_FIELDS:
        if before.get(field) != after.get(field):
            show = lambda value: '、'.join(f"{item['name']} {item['value']}".strip() for item in value) if field == 'attributes' \
                else '、'.join(value) if field == 'keywords' else str(value)
            changes.append({'field': field, 'label': label, 'from': show(before.get(field))[:200], 'to': show(after.get(field))[:200]})
    if changes:
        db.execute('INSERT INTO card_history (work_id, changed_at, changes_json, reason) VALUES (?, ?, ?, ?)',
                   (after['id'], now_iso(), json.dumps(changes, ensure_ascii=False), reason or ''))

# 【說明】作品要放進的專案必須是自己的；空字串表示不放進任何專案。
def project_for(db, project_id, owner_key):
    """'' (no project) or one of the owner's projects; anything else is refused."""
    if not project_id:
        return None
    if not db.execute('SELECT 1 FROM projects WHERE id = ? AND owner_key = ?', (project_id, owner_key)).fetchone():
        raise HTTPException(404, '找不到你的這個專案，作品無法放進去。')
    return project_id

# 【說明】如果是隊友的作品，回傳我的角色（團隊功能已停用，現在通常是 None）。
def team_role(db, row, owner_key):
    """The viewer's role on the work's project when they are a teammate (需求 102), else None."""
    if not owner_key or not row['project_id'] or row['owner_key'] == owner_key:
        return None
    try:
        member = db.execute('SELECT role FROM project_members WHERE project_id = ? AND member_key = ?',
                            (row['project_id'], owner_key)).fetchone()
    except sqlite3.OperationalError:
        return None
    return member['role'] if member else None

# 【說明】作品在共用專案裡時，以擁有者的身分操作；不是隊友就維持自己的身分。
def as_owner(database, owner_key, work_id):
    """A teammate edits (editor) or reads (viewer) a work of a shared project as if they were its owner."""
    with database() as db:
        row = db.execute('SELECT owner_key, project_id FROM works WHERE id = ?', (work_id,)).fetchone()
        if not row or row['owner_key'] == owner_key or not row['project_id']:
            return owner_key
        try:
            return resolve(db, row['project_id'], owner_key)
        except HTTPException:
            return owner_key   # not a teammate: the usual "not yours" answer follows

# 【說明】找出我可以看的作品，看不到就回 404。
def visible_work(db, work_id, owner_key):
    # 【停用】公開作品：原本是 AND (is_public = 1 OR owner_key = ?)
    row = db.execute('SELECT * FROM works WHERE id = ? AND owner_key = ?',
                     (work_id, owner_key or '')).fetchone()
    if not row:
        candidate = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
        if candidate and team_role(db, candidate, owner_key):
            row = candidate
    if not row:
        raise HTTPException(404, '找不到這項公開作品。')
    return row

# 【說明】把資料庫的內容組成前端要的物件。畫布、卡牌、牌組各多帶不同的欄位。
def serialize_work(db, row, owner_key):
    item = {
        'id': row['id'], 'kind': row['kind'], 'name': row['name'], 'game': row['game'],
        'is_public': bool(row['is_public']), 'is_owner': row['owner_key'] == owner_key,
        'updated_at': row['updated_at']
    }
    role = team_role(db, row, owner_key)
    item['role'] = 'owner' if item['is_owner'] else role
    if role == 'editor':
        item['is_owner'] = True   # an editor works on it like the owner (the page decides what to show by this)
    if role:
        owner_key = row['owner_key']   # a teammate sees the owner's private cards and pictures in it
    # Only the owner and teammates learn which (possibly private) project a work belongs to.
    item['project_id'] = row['project_id'] if item['is_owner'] or role else None
    if row['kind'] == 'canvas':
        item['nodes'] = [dict(node) for node in db.execute(
            'SELECT id, text, x, y, type, category, w, link, image FROM canvas_nodes WHERE work_id = ? ORDER BY rowid', (row['id'],))]
        for node in item['nodes']:
            if node['image'] and not item['is_owner'] and not role:
                file = db.execute('''SELECT f.project_id FROM project_files f LEFT JOIN project_publications v ON v.project_id = f.project_id
                    WHERE f.id = ? AND (f.owner_key = ? OR (f.is_public = 1 AND v.is_public = 1))''', (node['image'], owner_key)).fetchone()
                if file:
                    node['image_url'] = f"api/public-files/{node['image']}"
                elif not item['is_owner'] and not role:
                    node['image'] = ''
        item['edges'] = [[edge['source_id'], edge['target_id'], edge['label']] for edge in db.execute(
            'SELECT source_id, target_id, label FROM canvas_edges WHERE work_id = ?', (row['id'],))]
    elif row['kind'] == 'card':
        card = db.execute('SELECT * FROM work_cards WHERE work_id = ?', (row['id'],)).fetchone()
        item.update(cost=card['cost'], type=card['card_type'], symbol=card['symbol'], effect=card['effect'],
                    attributes=json.loads(card['attrs_json'] or '[]'),
                    image=card['image'] if 'image' in card.keys() else '',
                    keywords=json.loads(card['keywords_json'] or '[]') if 'keywords_json' in card.keys() else [],
                    relations=json.loads(card['relations_json'] or '[]') if 'relations_json' in card.keys() else [])
        # Where the picture can be fetched: the owner's own file route, or the public route for everyone else.
        # 有卡圖就附上可以讀取圖片的網址。
        item['image_url'] = ''
        if item['image']:
            if item['is_owner'] or role:
                owned = db.execute('SELECT project_id FROM project_files WHERE id = ?', (item['image'],)).fetchone()
                item['image_url'] = f"api/projects/{owned['project_id']}/files/{item['image']}" if owned else ''
            else:
                item['image_url'] = f"api/public-files/{item['image']}"
    else:
        # 牌組的內容：「卡牌編號 → 張數」的字典。
        item['cards'] = {
            card['card_id']: card['quantity'] for card in db.execute('''
                SELECT dc.card_id, dc.quantity FROM deck_cards dc
                JOIN works c ON c.id = dc.card_id
                WHERE dc.deck_id = ? AND (c.is_public = 1 OR c.owner_key = ?)
            ''', (row['id'], owner_key or ''))
        }
    return item


# 【說明】作品的新增、讀取、修改、刪除。
def add_work_routes(router, database, access):
    # 【說明】GET api/works：我的全部作品。前端再依 kind 分成卡牌和牌組。
    @router.get('')
    def list_works(request: Request):
        owner_key = access.viewer(request)
        with database() as db:
            try:
                # 【停用】公開作品：原本的條件開頭是 WHERE is_public = 1 OR owner_key = ?
                rows = db.execute('''SELECT * FROM works WHERE owner_key = ?
                    OR project_id IN (SELECT project_id FROM project_members WHERE member_key = ?)
                    ORDER BY updated_at DESC, id''', (owner_key or '', owner_key or '')).fetchall()
            except sqlite3.OperationalError:
                rows = db.execute('SELECT * FROM works WHERE owner_key = ? ORDER BY updated_at DESC, id',
                                  (owner_key or '',)).fetchall()
            return {'items': [serialize_work(db, row, owner_key) for row in rows]}

    # 【說明】POST api/works：新增卡牌或牌組。先寫 works，再寫各自的細節表。
    @router.post('', status_code=201)
    def create_work(body: WorkCreate, request: Request):
        owner_key = access.writer(request)
        work_id = str(uuid4())
        stamp = now_iso()
        with database() as db:
            if body.project_id:
                owner_key = resolve(db, body.project_id, owner_key)   # an editor adds works to the owner's project (需求 102)
            project_id = project_for(db, body.project_id, owner_key)
            db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (work_id, owner_key, body.kind, body.name, body.game, 0, stamp, stamp, project_id))  # 【停用】公開狀態：0 原本是 int(body.is_public)
            # 【停用】靈感畫布
            # if body.kind == 'canvas':
            #     db.execute('INSERT INTO work_canvases VALUES (?)', (work_id,))
            # 【停用結束】靈感畫布（恢復時下一行改回 elif）
            if body.kind == 'card':
                check_image(db, body.image, owner_key)
                db.execute('''INSERT INTO work_cards (work_id, cost, card_type, symbol, effect, attrs_json, image,
                        keywords_json, relations_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                           (work_id, body.cost, body.card_type, body.symbol, body.effect, attributes_json(body.attributes),
                            body.image, json.dumps(body.keywords, ensure_ascii=False), '[]'))  # 【停用】卡牌關係：relations_json(body.relations)
            else:
                db.execute('INSERT INTO work_decks VALUES (?)', (work_id,))
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)

    # 【說明】GET api/works/{編號}：讀取一件作品。
    @router.get('/{work_id}')
    def get_work(work_id: str, request: Request):
        owner_key = access.viewer(request)
        with database() as db:
            row = visible_work(db, work_id, owner_key)
            return serialize_work(db, row, owner_key)

    # 【說明】PATCH api/works/{編號}：修改名稱、費用、效果等。
    @router.patch('/{work_id}')
    def update_work(work_id: str, body: WorkUpdate, request: Request):
        owner_key = access.writer(request)
        owner_key = as_owner(database, owner_key, work_id)
        changes = body.model_dump(exclude_unset=True)
        reason = changes.pop('reason', None) or ''
        with database() as db:
            row = db.execute('SELECT * FROM works WHERE id = ? AND owner_key = ?', (work_id, owner_key)).fetchone()
            if not row:
                raise HTTPException(404, '找不到你擁有的這項作品。')
            # 先記住修改前的樣子，最後才能寫修改紀錄。
            before = serialize_work(db, row, owner_key)
            if any(field in changes for field in CARD_FIELDS) and row['kind'] != 'card':
                raise HTTPException(422, '只有卡牌可以修改費用、類型、符號、效果與屬性。')
            if 'project_id' in changes:
                changes['project_id'] = project_for(db, changes['project_id'], owner_key)
            if 'attributes' in changes:
                changes['attrs_json'] = attributes_json(body.attributes)
                del changes['attributes']
            if 'image' in changes:
                check_image(db, changes['image'], owner_key)
            if 'keywords' in changes:
                changes['keywords_json'] = json.dumps(changes.pop('keywords'), ensure_ascii=False)
            # 【停用】卡牌關係
            # if 'relations' in changes:
            #     changes['relations_json'] = relations_json(body.relations)
            #     del changes['relations']
            # 【停用結束】卡牌關係
            next_game = changes.get('game', row['game'])
            if row['kind'] == 'card' and 'game' in changes:
                used_by_other_game = db.execute('''SELECT 1 FROM deck_cards dc JOIN works d ON d.id = dc.deck_id
                    WHERE dc.card_id = ? AND d.game <> ? LIMIT 1''', (work_id, next_game)).fetchone()
                if used_by_other_game:
                    raise HTTPException(409, '此卡牌仍在其他遊戲分類的牌組中，請先移除後再變更分類。')
            if row['kind'] == 'deck' and 'game' in changes:
                incompatible_card = db.execute('''SELECT 1 FROM deck_cards dc JOIN works c ON c.id = dc.card_id
                    WHERE dc.deck_id = ? AND c.game <> ? LIMIT 1''', (work_id, next_game)).fetchone()
                if incompatible_card:
                    raise HTTPException(409, '此牌組仍包含其他遊戲分類的卡牌，請先移除後再變更分類。')
            if row['kind'] == 'card' and changes.get('is_public') is False:
                exposed_by_deck = db.execute('''SELECT 1 FROM deck_cards dc JOIN works d ON d.id = dc.deck_id
                    WHERE dc.card_id = ? AND d.is_public = 1 LIMIT 1''', (work_id,)).fetchone()
                if exposed_by_deck:
                    raise HTTPException(409, '此卡牌仍被公開牌組使用，請先移除後再設為私人。')
            if changes.get('is_public') is True and row['kind'] == 'deck':
                private_card = db.execute('''SELECT 1 FROM deck_cards dc JOIN works c ON c.id = dc.card_id
                    WHERE dc.deck_id = ? AND c.is_public = 0 LIMIT 1''', (work_id,)).fetchone()
                if private_card:
                    raise HTTPException(409, '牌組包含私人卡牌，請先公開或移除後再公開牌組。')
            # 名稱、專案存在 works 表，其他欄位存在 work_cards 表，所以要分兩次更新。
            core = {key: changes.pop(key) for key in ('name', 'game', 'is_public', 'project_id') if key in changes}
            if core:
                # 組出「欄位 = :欄位」。欄位名稱只會來自上面檢查過的清單，值仍用參數帶入，所以安全。
                assignments = ', '.join(f'{key} = :{key}' for key in core)
                db.execute(f'UPDATE works SET {assignments}, updated_at = :stamp WHERE id = :id',
                           {**core, 'stamp': now_iso(), 'id': work_id})
            if changes:
                assignments = ', '.join(f'{key if key != "card_type" else "card_type"} = :{key}' for key in changes)
                db.execute(f'UPDATE work_cards SET {assignments} WHERE work_id = :id',
                           {**changes, 'id': work_id})
                db.execute('UPDATE works SET updated_at = ? WHERE id = ?', (now_iso(), work_id))
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            after = serialize_work(db, row, owner_key)
            if row['kind'] == 'card':
                record_history(db, before, after, reason)
            return after

    # 【說明】GET history：這張卡改過什麼、什麼時候改、為什麼改。
    @router.get('/{work_id}/history')
    def card_history(work_id: str, request: Request):
        """需求 78: what changed on a card, from what to what, and why."""
        owner_key = access.member(request)
        owner_key = as_owner(database, owner_key, work_id)
        with database() as db:
            if not db.execute("SELECT 1 FROM works WHERE id = ? AND owner_key = ? AND kind = 'card'", (work_id, owner_key)).fetchone():
                raise HTTPException(404, '找不到你擁有的這張卡牌。')
            return {'items': [{'changed_at': item['changed_at'], 'reason': item['reason'],
                               'changes': json.loads(item['changes_json'])} for item in db.execute(
                'SELECT * FROM card_history WHERE work_id = ? ORDER BY id DESC LIMIT 100', (work_id,))]}

    # 【說明】POST cards/batch：批次修改。有一張不是自己的，就全部不改。
    @router.post('/cards/batch')
    def batch_cards(body: CardBatch, request: Request):
        owner_key = access.writer(request)
        with database() as db:
            rows = db.execute(f'''SELECT * FROM works WHERE owner_key = ? AND kind = 'card'
                AND id IN ({", ".join("?" for _ in body.ids)})''', (owner_key, *body.ids)).fetchall()
            if len(rows) != len(set(body.ids)):
                raise HTTPException(404, '有些卡牌不是你的，或已被刪除。')
            project_id = project_for(db, body.project_id, owner_key) if body.project_id is not None else None
            stamp = now_iso()
            for row in rows:
                before = serialize_work(db, row, owner_key)
                keywords = before['keywords'] + ([body.add_keyword] if body.add_keyword and body.add_keyword not in before['keywords'] else [])
                db.execute('UPDATE work_cards SET cost = ?, card_type = ?, keywords_json = ? WHERE work_id = ?',
                           # max、min 把費用限制在 0 到 99。
                           (max(0, min(99, before['cost'] + body.cost_delta)), body.card_type or before['type'],
                            json.dumps(keywords[:MAX_KEYWORDS], ensure_ascii=False), row['id']))
                db.execute('UPDATE works SET updated_at = ?, project_id = ? WHERE id = ?',
                           (stamp, project_id if body.project_id is not None else row['project_id'], row['id']))
                after = serialize_work(db, db.execute('SELECT * FROM works WHERE id = ?', (row['id'],)).fetchone(), owner_key)
                record_history(db, before, after, body.reason)
            return {'items': [serialize_work(db, db.execute('SELECT * FROM works WHERE id = ?', (row['id'],)).fetchone(), owner_key)
                              for row in rows]}

    # 【說明】POST cards/import：把 CSV 解析好的卡一次新增。
    @router.post('/cards/import', status_code=201)
    def import_cards(body: CardImport, request: Request):
        owner_key = access.writer(request)
        with database() as db:
            if body.project_id:
                owner_key = resolve(db, body.project_id, owner_key)   # an editor imports into the owner's project
            project_id = project_for(db, body.project_id, owner_key)
            made = []
            for card in body.cards:
                work_id, stamp = str(uuid4()), now_iso()
                db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                    VALUES (?, ?, 'card', ?, 'A', 0, ?, ?, ?)''', (work_id, owner_key, card.name, stamp, stamp, project_id))
                db.execute('''INSERT INTO work_cards (work_id, cost, card_type, symbol, effect, attrs_json, keywords_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?)''', (work_id, card.cost, card.card_type, card.symbol, card.effect,
                                                  attributes_json(card.attributes), json.dumps(card.keywords, ensure_ascii=False)))
                made.append(work_id)
            return {'items': [serialize_work(db, db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone(), owner_key)
                              for work_id in made]}

    # 【說明】找出自己的牌組，找不到就 404。
    def own_deck(db, work_id, owner_key):
        row = db.execute('''SELECT w.* FROM work_decks d JOIN works w ON w.id = d.work_id
            WHERE d.work_id = ? AND w.owner_key = ?''', (work_id, owner_key)).fetchone()
        if not row:
            raise HTTPException(404, '找不到你擁有的牌組。')
        return row

    # 【停用】牌組版本與比較：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/{work_id}/versions')
    # def deck_versions(work_id: str, request: Request):
    #     """需求 82: saved versions of a deck (v0.1, v0.2…) to compare."""
    #     owner_key = access.member(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         own_deck(db, work_id, owner_key)
    #         return {'items': [{'id': row['id'], 'name': row['name'], 'created_at': row['created_at'],
    #                            'cards': json.loads(row['cards_json'])} for row in db.execute(
    #             'SELECT * FROM deck_versions WHERE work_id = ? ORDER BY created_at DESC', (work_id,))]}

    # @router.post('/{work_id}/versions', status_code=201)
    # def save_deck_version(work_id: str, body: DeckVersionInput, request: Request):
    #     owner_key = access.writer(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         deck = serialize_work(db, own_deck(db, work_id, owner_key), owner_key)
    #         names = {card['id']: card['name'] for card in (dict(row) for row in db.execute(
    #             'SELECT id, name FROM works WHERE id IN (SELECT card_id FROM deck_cards WHERE deck_id = ?)', (work_id,)))}
    #         cards = {card_id: {'name': names.get(card_id, ''), 'quantity': quantity} for card_id, quantity in deck['cards'].items()}
    #         version = {'id': uuid4().hex, 'name': body.name, 'created_at': now_iso(), 'cards': cards}
    #         db.execute('INSERT INTO deck_versions (id, work_id, name, created_at, cards_json) VALUES (?, ?, ?, ?, ?)',
    #                    (version['id'], work_id, body.name, version['created_at'], json.dumps(cards, ensure_ascii=False)))
    #         old = [row[0] for row in db.execute('SELECT id FROM deck_versions WHERE work_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET 20', (work_id,))]
    #         db.executemany('DELETE FROM deck_versions WHERE id = ?', [(item,) for item in old])
    #         return version

    # @router.delete('/{work_id}/versions/{version_id}')
    # def delete_deck_version(work_id: str, version_id: str, request: Request):
    #     owner_key = access.writer(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         own_deck(db, work_id, owner_key)
    #         if not db.execute('DELETE FROM deck_versions WHERE work_id = ? AND id = ?', (work_id, version_id)).rowcount:
    #             raise HTTPException(404, '找不到這個牌組版本。')
    #         return {'id': version_id, 'deleted': True}
    # 【停用結束】牌組版本與比較

    # 【說明】DELETE：刪除作品。細節表設了 CASCADE，會跟著一起刪。
    @router.delete('/{work_id}')
    def delete_work(work_id: str, request: Request):
        owner_key = access.writer(request)
        owner_key = as_owner(database, owner_key, work_id)
        with database() as db:
            deleted = db.execute('DELETE FROM works WHERE id = ? AND owner_key = ?', (work_id, owner_key)).rowcount
        if not deleted:
            raise HTTPException(404, '找不到你擁有的這項作品。')
        return {'id': work_id, 'deleted': True}


# 【說明】作品「內容」的 API：現在是牌組裡的卡牌（畫布的部分已停用）。
def add_content_routes(router, database, access):
    # 【停用】靈感畫布（儲存、快照）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.put('/{work_id}/canvas')
    # def save_canvas(work_id: str, body: CanvasInput, request: Request):
    #     owner_key = access.writer(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         row = db.execute('SELECT w.updated_at FROM work_canvases b JOIN works w ON w.id = b.work_id '
    #                          'WHERE b.work_id = ? AND w.owner_key = ?', (work_id, owner_key)).fetchone()
    #         if not row:
    #             raise HTTPException(404, '找不到你擁有的靈感畫布。')
    #         if row['updated_at'] != body.updated_at:
    #             raise HTTPException(409, '畫布已在其他分頁更新，請重新載入最新內容後再編輯。')
    #         stamp = now_iso(row['updated_at'])
    #         changed = db.execute('UPDATE works SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
    #                              (stamp, work_id, owner_key, body.updated_at)).rowcount
    #         if not changed:
    #             raise HTTPException(409, '畫布已在其他分頁更新，請重新載入最新內容後再編輯。')
    #         images = {node.image for node in body.nodes if node.image}
    #         if images:
    #             found = {row[0] for row in db.execute(f'''SELECT id FROM project_files WHERE owner_key = ?
    #                 AND id IN ({", ".join("?" for _ in images)})''', (owner_key, *images))}
    #             if images - found:
    #                 raise HTTPException(422, '節點的圖片要用你自己專案裡的素材。')
    #         db.execute('DELETE FROM canvas_nodes WHERE work_id = ?', (work_id,))
    #         db.executemany('''INSERT INTO canvas_nodes (id, work_id, text, x, y, type, category, w, link, image)
    #             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
    #                        [(node.id, work_id, node.text, node.x, node.y, node.type, node.category, node.w, node.link,
    #                          node.image) for node in body.nodes])
    #         db.executemany('INSERT INTO canvas_edges (work_id, source_id, target_id, label) VALUES (?, ?, ?, ?)',
    #                        [(work_id, edge[0], edge[1], edge[2].strip() if len(edge) == 3 else '') for edge in body.edges])
    #         row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
    #         return serialize_work(db, row, owner_key)

    # def own_canvas(db, work_id, owner_key):
    #     row = db.execute('''SELECT w.* FROM work_canvases b JOIN works w ON w.id = b.work_id
    #         WHERE b.work_id = ? AND w.owner_key = ?''', (work_id, owner_key)).fetchone()
    #     if not row:
    #         raise HTTPException(404, '找不到你擁有的靈感畫布。')
    #     return row

    # class SnapshotInput(BaseModel):
    #     model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    #     name: Annotated[str, Field(max_length=40)] = ''

    # @router.get('/{work_id}/snapshots')
    # def list_snapshots(work_id: str, request: Request):
    #     """需求 34: saved versions of a canvas, newest first."""
    #     owner_key = access.member(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         own_canvas(db, work_id, owner_key)
    #         return {'items': [dict(row) for row in db.execute('''SELECT id, name, created_at,
    #             json_array_length(data_json, '$.nodes') AS nodes FROM canvas_snapshots WHERE work_id = ?
    #             ORDER BY created_at DESC''', (work_id,))]}

    # @router.post('/{work_id}/snapshots', status_code=201)
    # def save_snapshot(work_id: str, body: SnapshotInput, request: Request):
    #     owner_key = access.writer(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         row = own_canvas(db, work_id, owner_key)
    #         current = serialize_work(db, row, owner_key)
    #         snapshot = {'id': uuid4().hex, 'name': body.name or '', 'created_at': now_iso()}
    #         db.execute('INSERT INTO canvas_snapshots (id, work_id, name, created_at, data_json) VALUES (?, ?, ?, ?, ?)',
    #                    (snapshot['id'], work_id, snapshot['name'], snapshot['created_at'],
    #                     json.dumps({'nodes': current['nodes'], 'edges': current['edges']}, ensure_ascii=False)))
    #         # Keep the newest 20.
    #         db.execute('''DELETE FROM canvas_snapshots WHERE work_id = ? AND id NOT IN
    #             (SELECT id FROM canvas_snapshots WHERE work_id = ? ORDER BY created_at DESC LIMIT 20)''', (work_id, work_id))
    #     return {**snapshot, 'nodes': len(current['nodes'])}

    # @router.get('/{work_id}/snapshots/{snapshot_id}')
    # def read_snapshot(work_id: str, snapshot_id: str, request: Request):
    #     owner_key = access.member(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         own_canvas(db, work_id, owner_key)
    #         row = db.execute('SELECT * FROM canvas_snapshots WHERE work_id = ? AND id = ?', (work_id, snapshot_id)).fetchone()
    #         if not row:
    #             raise HTTPException(404, '找不到這個快照。')
    #         return {'id': row['id'], 'name': row['name'], 'created_at': row['created_at'], **json.loads(row['data_json'])}

    # @router.delete('/{work_id}/snapshots/{snapshot_id}')
    # def delete_snapshot(work_id: str, snapshot_id: str, request: Request):
    #     owner_key = access.writer(request)
    #     owner_key = as_owner(database, owner_key, work_id)
    #     with database() as db:
    #         own_canvas(db, work_id, owner_key)
    #         if not db.execute('DELETE FROM canvas_snapshots WHERE work_id = ? AND id = ?', (work_id, snapshot_id)).rowcount:
    #             raise HTTPException(404, '找不到這個快照。')
    #     return {'id': snapshot_id, 'deleted': True}
    # 【停用結束】靈感畫布（儲存、快照）

    # 【說明】PUT api/works/{編號}/deck：儲存牌組內容。PUT 是把整份內容換掉。
    @router.put('/{work_id}/deck')
    def save_deck(work_id: str, body: DeckInput, request: Request):
        owner_key = access.writer(request)
        owner_key = as_owner(database, owner_key, work_id)
        with database() as db:
            deck = db.execute('''SELECT w.game, w.is_public, w.updated_at FROM work_decks d JOIN works w ON w.id = d.work_id
                WHERE d.work_id = ? AND w.owner_key = ?''', (work_id, owner_key)).fetchone()
            if not deck:
                raise HTTPException(404, '找不到你擁有的牌組。')
            # 版本不同，代表別的分頁先存過，回 409。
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
            # 先清空再全部寫入，比逐一比對差異簡單。兩步在同一個交易裡，失敗會一起取消。
            db.execute('DELETE FROM deck_cards WHERE deck_id = ?', (work_id,))
            db.executemany('INSERT INTO deck_cards (deck_id, card_id, quantity) VALUES (?, ?, ?)',
                           [(work_id, card.card_id, card.quantity) for card in body.cards])
            row = db.execute('SELECT * FROM works WHERE id = ?', (work_id,)).fetchone()
            return serialize_work(db, row, owner_key)


# 【說明】建立資料表並組裝作品的 API。
def create_work_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    init_work_database(database_path)

    # 【說明】刪除帳號時，把他的作品一起刪掉。
    def cleanup_account(db, owner_key):
        db.execute('DELETE FROM works WHERE owner_key = ?', (owner_key,))
    auth.account_cleanups.append(cleanup_account)

    router = APIRouter(prefix='/api/works', tags=['Owned works'])
    database, access = partial(open_database, database_path), WorkAccess(auth)
    add_work_routes(router, database, access)
    add_content_routes(router, database, access)
    return router
