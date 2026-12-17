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
from contextlib import contextmanager
from pathlib import Path
import re
import secrets
import sqlite3
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from auth_api import NO_STORE, ApiProblem, FixedWindowRateLimiter
from project_api import no_control_characters, now_iso

PUBLIC_ID = re.compile(r'[a-z0-9-]{4,32}')
# Fixed showcases for the demo rows seeded by project_api.py and work_api.py. Their owners cannot sign in.
SEED_SHOWCASES = {
    'playground': ('seed', 'PLAYGROUND 示範工作室',
                   '官方示範帳號：從構想做到試玩的卡牌遊戲，以及公開的卡牌、牌組與靈感畫布。'),
    'night-library': ('seed-board', '夜讀桌遊社', '喜歡合作與談判的桌遊設計小組，每週五晚上固定試玩。'),
    'pixel-town': ('seed-video', '方塊像素組', '兩個人的小型電子遊戲團隊，正在構想第一款放置遊戲。'),
}
TIMELINE_LIMIT = 12
NOT_FOUND = '找不到這個展示頁。'


class ShowcaseUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    bio: Annotated[str, Field(max_length=160), AfterValidator(no_control_characters)]


def create_showcase_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    rate_limiter = FixedWindowRateLimiter()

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
        # One row per account; deleting the account (or an expired demo identity) removes it as well.
        db.executescript('''
            CREATE TABLE IF NOT EXISTS showcases (
                user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                public_id TEXT NOT NULL UNIQUE,
                bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 160),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        ''')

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

    def project_items(db, owner_key, with_ids=False):
        rows = db.execute('''SELECT p.id, p.name, p.genre, p.stage, p.created_at, p.updated_at, v.tagline
            FROM projects p JOIN project_publications v ON v.project_id = p.id
            WHERE p.owner_key = ? AND v.is_public = 1 ORDER BY p.updated_at DESC, p.id''', (owner_key,)).fetchall()
        items = []
        for row in rows:
            changes = db.execute('''SELECT from_stage, to_stage, changed_at FROM project_stage_history
                WHERE project_id = ? ORDER BY id''', (row['id'],)).fetchall()
            # Stage names and dates only: the owner's reasons for each change stay private.
            timeline = [{'stage': changes[0]['from_stage'] if changes else row['stage'], 'at': row['created_at']}]
            timeline += [{'stage': change['to_stage'], 'at': change['changed_at']} for change in changes]
            item = {'name': row['name'], 'genre': row['genre'], 'stage': row['stage'], 'tagline': row['tagline'],
                    'created_at': row['created_at'], 'updated_at': row['updated_at'],
                    'timeline': timeline[-TIMELINE_LIMIT:]}
            if with_ids:  # only the owner gets IDs, for the link back to the workspace
                item['id'] = row['id']
            items.append(item)
        return items

    def work_items(db, owner_key):
        works = {'decks': [], 'cards': [], 'canvases': []}
        for row in db.execute('''SELECT id, kind, name, game, updated_at FROM works
                WHERE owner_key = ? AND is_public = 1 ORDER BY updated_at DESC, id''', (owner_key,)).fetchall():
            base = {'name': row['name'], 'game': row['game'], 'updated_at': row['updated_at']}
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

    def contents(db, owner, with_ids=False):
        projects = project_items(db, owner['owner_key'], with_ids)
        works = work_items(db, owner['owner_key'])
        stats = {'projects': len(projects), **{kind: len(group) for kind, group in works.items()}}
        return projects, works, stats

    def payload(db, owner, viewer_key):
        is_owner = viewer_key is not None and viewer_key == owner['owner_key']
        projects, works, stats = contents(db, owner, with_ids=is_owner)
        if not is_owner and not any(stats.values()):
            raise HTTPException(404, NOT_FOUND)
        return {'public_id': owner['public_id'], 'name': owner['name'], 'bio': owner['bio'], 'listed': owner['listed'],
                'is_owner': is_owner, 'stats': stats, 'projects': projects, 'works': works}

    def seed_owner(public_id):
        key, name, bio = SEED_SHOWCASES[public_id]
        return {'public_id': public_id, 'owner_key': key, 'name': name, 'bio': bio, 'listed': True}

    def account_owners(db, where, parameters=()):
        rows = db.execute(f'''SELECT s.user_id, s.public_id, s.bio, u.display_name, u.provider
            FROM showcases s JOIN users u ON u.id = s.user_id {where}''', parameters).fetchall()
        return [{'public_id': row['public_id'], 'owner_key': auth.owner_key(row['user_id']), 'name': row['display_name'],
                 'bio': row['bio'], 'listed': row['provider'] != 'demo'} for row in rows]

    def provision_publishers(db):
        """Accounts that published something are listed even if they never opened their own showcase."""
        waiting = db.execute("SELECT id FROM users WHERE provider <> 'demo' AND id NOT IN (SELECT user_id FROM showcases)").fetchall()
        if not waiting:
            return
        publishers = {row[0] for row in db.execute('''
            SELECT p.owner_key FROM projects p JOIN project_publications v ON v.project_id = p.id WHERE v.is_public = 1
            UNION SELECT owner_key FROM works WHERE is_public = 1''')}
        for row in waiting:
            if auth.owner_key(row['id']) in publishers:
                ensure_showcase(db, row['id'])

    def limit_write(request, key):
        retry_after = rate_limiter.retry_after(request, f'showcase-write:{key}', limit=30)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})

    router = APIRouter(prefix='/api/showcases', tags=['Designer showcases'])

    @router.get('')
    def explore():
        """Listed showcases with at least one public item, most recently active first."""
        items = []
        with database() as db:
            provision_publishers(db)
            owners = [seed_owner(public_id) for public_id in SEED_SHOWCASES]
            owners += account_owners(db, "WHERE u.provider <> 'demo'")
            for owner in owners:
                projects, works, stats = contents(db, owner)
                if not any(stats.values()):
                    continue
                stamps = [item['updated_at'] for item in projects] + [
                    item['updated_at'] for group in works.values() for item in group]
                featured = projects[0] if projects else None
                items.append({'public_id': owner['public_id'], 'name': owner['name'], 'bio': owner['bio'], 'stats': stats,
                              'featured': {key: featured[key] for key in ('name', 'genre', 'stage', 'tagline')}
                              if featured else None, 'updated_at': max(stamps)})
        items.sort(key=lambda item: item['updated_at'], reverse=True)
        return {'items': items}

    @router.get('/me')
    def my_showcase(request: Request):
        session = auth.require_session(request)  # 401 without login
        with database() as db:
            ensure_showcase(db, session.user_id)
            owner = account_owners(db, 'WHERE s.user_id = ?', (session.user_id,))[0]
            data = payload(db, owner, owner['owner_key'])
        return JSONResponse(data, headers=NO_STORE)

    @router.patch('/me')
    def update_my_showcase(body: ShowcaseUpdate, request: Request):
        session = auth.require_session(request, csrf=True)  # 401 without login, 403 without CSRF token
        key = auth.owner_key(session.user_id)
        limit_write(request, key)
        with database() as db:
            ensure_showcase(db, session.user_id)
            db.execute('UPDATE showcases SET bio = ?, updated_at = ? WHERE user_id = ?',
                       (body.bio, now_iso(), session.user_id))
            owner = account_owners(db, 'WHERE s.user_id = ?', (session.user_id,))[0]
            data = payload(db, owner, key)
        return JSONResponse(data, headers=NO_STORE)

    @router.get('/{public_id}')
    def showcase(public_id: str, request: Request):
        if not PUBLIC_ID.fullmatch(public_id):
            raise HTTPException(404, NOT_FOUND)
        session = auth.session_from_request(request)
        viewer = auth.owner_key(session.user_id) if session else None
        with database() as db:
            if public_id in SEED_SHOWCASES:
                owner = seed_owner(public_id)
            else:
                found = account_owners(db, 'WHERE s.public_id = ?', (public_id,))
                if not found:
                    raise HTTPException(404, NOT_FOUND)
                owner = found[0]
            data = payload(db, owner, viewer)
        return JSONResponse(data, headers=NO_STORE)

    return router
