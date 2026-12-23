# 【說明】showcase_api.py：設計者展示頁。【這個功能已停用】路由沒有裝上去，這些函式目前不會執行。
"""Designer showcases: like a channel page, each account shows only what its owner published.

- Every account gets a random public ID (never the user ID or owner_key) the first time its showcase is
  opened, or when the explore list finds that it has published something.
- Visitors see public projects (name, genre, stage, one-line tagline, start date and stage-change dates)
  and public toolbox works. Summaries, workspaces, tasks, stage-change reasons and owner keys
  never leave the server.
- Demo identities may publish and share their link, but are never listed in the explore view; their
  showcase ends with the session, like everything else they create.
- A showcase with nothing public answers 404 to everyone except its owner, so a display name is shown
  only after the owner publishes something.
"""
from functools import partial
from media_refs import log_images
from pathlib import Path
import json
import re
import secrets
import sqlite3
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from auth_api import NO_STORE, AuthService, FixedWindowRateLimiter
from community_api import ensure_ref, feedback_summary, public_feedback
from db import now_iso, open_database
from project_models import no_control_characters
from project_store import info_of

PUBLIC_ID = re.compile(r'[a-z0-9-]{4,32}')
# 需求 116: a showcase can also have a chosen address, showcase.html?u=@handle.
HANDLE = re.compile(r'[a-z0-9_-]{3,20}')
RESERVED_HANDLES = {'me', 'admin', 'api', 'playground', 'studio', 'showcase', 'night-library', 'pixel-town'}
# Fixed showcases for the demo rows seeded by project_api.py and work_api.py. Their owners cannot sign in.
SEED_SHOWCASES = {
    'playground': ('seed', 'PLAYGROUND 示範工作室',
                   '官方示範帳號：從構想做到試玩的卡牌遊戲，以及公開的卡牌、牌組與靈感畫布。'),
    'night-library': ('seed-board', '夜讀桌遊社', '喜歡合作與談判的桌遊設計小組，每週五晚上固定試玩。'),
    'pixel-town': ('seed-video', '方塊像素組', '兩個人的小型電子遊戲團隊，正在構想第一款放置遊戲。'),
}
TIMELINE_LIMIT = 12
NOT_FOUND = '找不到這個展示頁。'
# One row per account; deleting the account (or an expired demo identity) removes it as well.
SHOWCASE_TABLE = '''
    CREATE TABLE IF NOT EXISTS showcases (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        public_id TEXT NOT NULL UNIQUE,
        bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 160),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
'''


# 【說明】檢查自訂的展示頁網址名稱。
def valid_handle(value: str) -> str:
    value = value.lower().lstrip('@')
    if value and (not HANDLE.fullmatch(value) or value in RESERVED_HANDLES):
        raise ValueError('handle must be 3-20 letters, digits, _ or -')
    return value


# 【說明】修改自我介紹和網址的欄位。
class ShowcaseUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    bio: Annotated[str, Field(max_length=160), AfterValidator(no_control_characters)] | None = None
    handle: Annotated[str, Field(max_length=21), AfterValidator(valid_handle)] | None = None


# 【說明】舊資料庫補上自訂網址的欄位。
def add_handle_column(db):
    if 'handle' not in {row[1] for row in db.execute('PRAGMA table_info(showcases)')}:
        db.execute('ALTER TABLE showcases ADD COLUMN handle TEXT')
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS showcases_by_handle ON showcases(handle) WHERE handle IS NOT NULL')


# 【說明】第一次使用時產生展示頁代號。
def ensure_showcase(db, user_id):
    if db.execute('SELECT 1 FROM showcases WHERE user_id = ?', (user_id,)).fetchone():
        return
    stamp = now_iso()
    for _ in range(5):
        try:
            # 10 random hex characters: unrelated to the user ID and never equal to a seed ID or "me".
            db.execute('INSERT INTO showcases (user_id, public_id, bio, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
                       (user_id, secrets.token_hex(5), '', stamp, stamp))
            return
        except sqlite3.IntegrityError:
            continue
    raise HTTPException(503, '暫時無法建立展示頁，請稍後再試。')


# 【說明】專案的階段時間表。
def project_timeline(db, row):
    changes = db.execute('''SELECT from_stage, to_stage, changed_at FROM project_stage_history
        WHERE project_id = ? ORDER BY id''', (row['id'],)).fetchall()
    # Stage names and dates only: the owner's reasons for each change stay private.
    timeline = [{'stage': changes[0]['from_stage'] if changes else row['stage'], 'at': row['created_at']}]
    timeline += [{'stage': change['to_stage'], 'at': change['changed_at']} for change in changes]
    return timeline[-TIMELINE_LIMIT:]


# 【說明】公開的專案清單。
def project_items(db, owner_key, with_ids=False):
    rows = db.execute('''SELECT p.id, p.name, p.genre, p.stage, p.created_at, p.updated_at, v.tagline
        FROM projects p JOIN project_publications v ON v.project_id = p.id
        WHERE p.owner_key = ? AND v.is_public = 1 ORDER BY p.updated_at DESC, p.id''', (owner_key,)).fetchall()
    items = []
    for row in rows:
        item = {'name': row['name'], 'genre': row['genre'], 'stage': row['stage'], 'tagline': row['tagline'],
                'created_at': row['created_at'], 'updated_at': row['updated_at'],
                'timeline': project_timeline(db, row),
                # Public dev-log entries (需求 112), newest first.
                'devlogs': [dict(log) for log in db.execute('''SELECT title, text, stage, created_at
                    FROM project_devlogs WHERE project_id = ? AND is_public = 1
                    ORDER BY created_at DESC LIMIT 20''', (row['id'],))]}
        item.update(public_details(db, row['id']))
        for log in item['devlogs']:
            log['images'] = log_images(db, row['id'], log['text'], public=True)
        if with_ids:  # only the owner gets IDs, for the link back to the workspace
            item['id'] = row['id']
        items.append(item)
    return items


# 【說明】公開專案的詳細資料。
def public_details(db, project_id):
    """What a public project shows besides its name (需求 108–111): facts, cover, gallery, downloads, its
    public cards, approved player feedback and the link to the feedback form."""
    info = info_of(db, project_id)
    files = db.execute('''SELECT id, name, mime, size, note FROM project_files WHERE project_id = ? AND is_public = 1
        ORDER BY created_at, id''', (project_id,)).fetchall()
    url = lambda file_id: f'api/public-files/{file_id}'
    cards = []
    for card in db.execute('''SELECT w.name, c.card_type, c.cost, c.symbol, c.effect, c.attrs_json FROM works w
            JOIN work_cards c ON c.work_id = w.id WHERE w.project_id = ? AND w.is_public = 1
            ORDER BY w.created_at, w.id LIMIT 60''', (project_id,)):
        cards.append({'name': card['name'], 'type': card['card_type'], 'cost': card['cost'], 'symbol': card['symbol'],
                      'effect': card['effect'], 'attributes': json.loads(card['attrs_json'] or '[]')})
    return {
        'tags': info['tags'], 'players_min': info['players_min'], 'players_max': info['players_max'],
        'play_minutes': info['play_minutes'], 'age_min': info['age_min'], 'platform': info['platform'],
        'cover': url(info['cover_file_id']) if info['cover_file_id'] else None,
        'gallery': [{'url': url(f['id']), 'name': f['name'], 'note': f['note']} for f in files if f['mime'].startswith('image/')],
        'downloads': [{'url': url(f['id']), 'name': f['name'], 'size': f['size'], 'note': f['note']}
                      for f in files if not f['mime'].startswith('image/')],
        'cards': cards,
        'feedback': public_feedback(db, project_id),
        'feedback_stats': {key: value for key, value in feedback_summary(db, project_id).items() if key in ('count', 'average')},
        'feedback_ref': ensure_ref(db, project_id),
    }


# 【說明】公開的作品清單。
def work_items(db, owner_key):
    works = {'decks': [], 'cards': [], 'canvases': []}
    # The project a work belongs to is named only when that project is public too.
    for row in db.execute('''SELECT w.id, w.kind, w.name, w.game, w.updated_at,
                CASE WHEN v.is_public = 1 THEN p.name END AS project
            FROM works w LEFT JOIN projects p ON p.id = w.project_id AND p.owner_key = w.owner_key
            LEFT JOIN project_publications v ON v.project_id = p.id
            WHERE w.owner_key = ? AND w.is_public = 1 ORDER BY w.updated_at DESC, w.id''', (owner_key,)).fetchall():
        base = {'name': row['name'], 'game': row['game'], 'project': row['project'], 'updated_at': row['updated_at']}
        if row['kind'] == 'card':
            card = db.execute('SELECT cost, card_type, symbol FROM work_cards WHERE work_id = ?', (row['id'],)).fetchone()
            if card:
                works['cards'].append({**base, 'cost': card['cost'], 'type': card['card_type'], 'symbol': card['symbol']})
        elif row['kind'] == 'deck':
            cards = [dict(card) for card in db.execute('''SELECT c.name, k.symbol, dc.quantity FROM deck_cards dc
                JOIN works c ON c.id = dc.card_id JOIN work_cards k ON k.work_id = dc.card_id
                WHERE dc.deck_id = ? AND c.is_public = 1 ORDER BY dc.quantity DESC, c.name''', (row['id'],))]
            works['decks'].append({**base, 'cards': cards, 'total': sum(card['quantity'] for card in cards)})
        else:
            nodes = db.execute('SELECT COUNT(*) FROM canvas_nodes WHERE work_id = ?', (row['id'],)).fetchone()[0]
            works['canvases'].append({**base, 'nodes': nodes})
    return works


# 【說明】展示頁的專案加作品。
def contents(db, owner, with_ids=False):
    projects = project_items(db, owner['owner_key'], with_ids)
    works = work_items(db, owner['owner_key'])
    stats = {'projects': len(projects), **{kind: len(group) for kind, group in works.items()}}
    return projects, works, stats


# 【說明】展示頁回傳給前端的全部內容。
def payload(db, owner, viewer_key):
    is_owner = viewer_key is not None and viewer_key == owner['owner_key']
    projects, works, stats = contents(db, owner, with_ids=is_owner)
    if not is_owner and not any(stats.values()):
        raise HTTPException(404, NOT_FOUND)
    return {'public_id': owner['public_id'], 'handle': owner.get('handle'), 'name': owner['name'], 'bio': owner['bio'],
            'listed': owner['listed'], 'is_owner': is_owner, 'stats': stats, 'projects': projects, 'works': works}


# 【說明】示範設計者。
def seed_owner(public_id):
    key, name, bio = SEED_SHOWCASES[public_id]
    return {'public_id': public_id, 'owner_key': key, 'name': name, 'bio': bio, 'listed': True}


# 【說明】找出符合條件的設計者。
def account_owners(db, where, parameters=()):
    rows = db.execute(f'''SELECT s.user_id, s.public_id, s.handle, s.bio, u.display_name, u.provider
        FROM showcases s JOIN users u ON u.id = s.user_id {where}''', parameters).fetchall()
    return [{'public_id': row['public_id'], 'handle': row['handle'], 'owner_key': AuthService.owner_key(row['user_id']),
             'name': row['display_name'], 'bio': row['bio'], 'listed': row['provider'] != 'demo'} for row in rows]


# 【說明】有公開內容的人自動產生展示頁。
def provision_publishers(db):
    """Accounts that published something are listed even if they never opened their own showcase."""
    waiting = db.execute("SELECT id FROM users WHERE provider <> 'demo' AND id NOT IN (SELECT user_id FROM showcases)").fetchall()
    if not waiting:
        return
    publishers = {row[0] for row in db.execute('''
        SELECT p.owner_key FROM projects p JOIN project_publications v ON v.project_id = p.id WHERE v.is_public = 1
        UNION SELECT owner_key FROM works WHERE is_public = 1''')}
    for row in waiting:
        if AuthService.owner_key(row['id']) in publishers:
            ensure_showcase(db, row['id'])


# 【說明】用代號找出設計者。
def find_owner(db, public_id):
    if public_id in SEED_SHOWCASES:
        return seed_owner(public_id)
    found = account_owners(db, 'WHERE s.public_id = ? OR s.handle = ?', (public_id, public_id.lower().lstrip('@')))
    if not found:
        raise HTTPException(404, NOT_FOUND)
    return found[0]


# 【說明】探索頁上的一張卡片。
def explore_item(owner, projects, works, stats):
    stamps = [item['updated_at'] for item in projects] + [
        item['updated_at'] for group in works.values() for item in group]
    featured = projects[0] if projects else None
    return {'public_id': owner['public_id'], 'handle': owner.get('handle'), 'name': owner['name'], 'bio': owner['bio'],
            'stats': stats, 'genres': sorted({item['genre'] for item in projects}),
            'project_names': [item['name'] for item in projects][:10],
            'featured': {key: featured[key] for key in ('name', 'genre', 'stage', 'tagline')}
            if featured else None, 'updated_at': max(stamps)}


# 【停用】展示頁（公開讀取）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
# def add_public_routes(router, database, auth):
#     @router.get('')
#     def explore():
#         """Listed showcases with at least one public item, most recently active first."""
#         items = []
#         with database() as db:
#             provision_publishers(db)
#             owners = [seed_owner(public_id) for public_id in SEED_SHOWCASES]
#             owners += account_owners(db, "WHERE u.provider <> 'demo'")
#             for owner in owners:
#                 projects, works, stats = contents(db, owner)
#                 if not any(stats.values()):
#                     continue
#                 items.append(explore_item(owner, projects, works, stats))
#         items.sort(key=lambda item: item['updated_at'], reverse=True)
#         return {'items': items}

#     @router.get('/{public_id}')
#     def showcase(public_id: str, request: Request):
#         if not PUBLIC_ID.fullmatch(public_id) and not HANDLE.fullmatch(public_id.lower().lstrip('@')):
#             raise HTTPException(404, NOT_FOUND)
#         session = auth.session_from_request(request)
#         viewer = auth.owner_key(session.user_id) if session else None
#         with database() as db:
#             owner = find_owner(db, public_id)
#             data = payload(db, owner, viewer)
#         return JSONResponse(data, headers=NO_STORE)
# 【停用結束】展示頁（公開讀取）


# 【停用】展示頁（我的展示頁）：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
# def add_own_routes(router, database, auth):
#     rate_limiter = FixedWindowRateLimiter()

#     @router.get('/me')
#     def my_showcase(request: Request):
#         session = auth.require_session(request)  # 401 without login
#         with database() as db:
#             ensure_showcase(db, session.user_id)
#             owner = account_owners(db, 'WHERE s.user_id = ?', (session.user_id,))[0]
#             data = payload(db, owner, owner['owner_key'])
#         return JSONResponse(data, headers=NO_STORE)

#     @router.patch('/me')
#     def update_my_showcase(body: ShowcaseUpdate, request: Request):
#         session = auth.require_session(request, csrf=True)  # 401 without login, 403 without CSRF token
#         key = auth.owner_key(session.user_id)
#         rate_limiter.enforce(request, f'showcase-write:{key}', limit=30)
#         with database() as db:
#             ensure_showcase(db, session.user_id)
#             changes = body.model_dump(exclude_unset=True)
#             if 'handle' in changes:
#                 handle = changes['handle'] or None
#                 taken = handle and db.execute('SELECT 1 FROM showcases WHERE (handle = ? OR public_id = ?) AND user_id <> ?',
#                                               (handle, handle, session.user_id)).fetchone()
#                 if taken:
#                     raise HTTPException(409, '這個網址已經有人用了，換一個試試。')
#                 db.execute('UPDATE showcases SET handle = ?, updated_at = ? WHERE user_id = ?', (handle, now_iso(), session.user_id))
#             if changes.get('bio') is not None:
#                 db.execute('UPDATE showcases SET bio = ?, updated_at = ? WHERE user_id = ?',
#                            (changes['bio'], now_iso(), session.user_id))
#             owner = account_owners(db, 'WHERE s.user_id = ?', (session.user_id,))[0]
#             data = payload(db, owner, key)
#         return JSONResponse(data, headers=NO_STORE)
# 【停用結束】展示頁（我的展示頁）


# 【說明】建立展示頁的表；API 已停用，所以只剩空的 router。
def create_showcase_router(database_path: Path, auth) -> APIRouter:
    database = partial(open_database, Path(database_path))
    with database() as db:
        db.executescript(SHOWCASE_TABLE)
        add_handle_column(db)
    router = APIRouter(prefix='/api/showcases', tags=['Designer showcases'])
    # 【停用】展示頁：不註冊下面兩組路由
    # add_own_routes(router, database, auth)  # /me must be registered before /{public_id}
    # add_public_routes(router, database, auth)
    # 【停用結束】展示頁
    return router
