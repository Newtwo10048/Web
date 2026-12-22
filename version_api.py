"""Versions of a project: the 做 → 測 → 改 loop, one turn of it at a time (v0.1, v0.2 …).

The current version is the open one (finished_at is NULL); before the first 「完成這一版」 there is no row and
the version is v0.1, counted from the day the project was made. Finishing a version keeps a snapshot of the
GDD, the project's cards and decks, and a summary built from what happened since it started (tasks done,
playtests, card changes, GDD edits), then opens the next one. It may also post the summary as a
development-log entry (devlog_api.py).

Everything a version counts comes from tables that already exist, by time: nothing else needs a version
column. The table has a project_id column, so trash, restore and delete (project_store.py) take it along.
"""
from functools import partial
from pathlib import Path
from typing import Annotated
from uuid import uuid4
import base64
import json
import re

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from access import resolve
from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_models import no_control_characters, single_line
from project_store import uploads_dir

MAX_VERSIONS = 200
VersionName = Annotated[str, Field(min_length=1, max_length=16), AfterValidator(single_line)]
Notes = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]

VERSION_TABLE = '''
    CREATE TABLE IF NOT EXISTS project_versions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        name TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        summary_json TEXT NOT NULL DEFAULT '{}',
        snapshot_json TEXT NOT NULL DEFAULT '{}',
        devlog_id TEXT,
        ready_at TEXT,
        is_release INTEGER NOT NULL DEFAULT 0,
        known_issues TEXT NOT NULL DEFAULT '',
        UNIQUE (project_id, number)
    );
    CREATE INDEX IF NOT EXISTS project_versions_by_project ON project_versions(project_id, number);
    CREATE TABLE IF NOT EXISTS project_version_images (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_id TEXT NOT NULL,
        mime TEXT NOT NULL,
        data_base64 TEXT NOT NULL,
        PRIMARY KEY (project_id, file_id)
    );
'''


class FinishInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    number: int = Field(ge=1, le=MAX_VERSIONS)   # the version being finished: a second tab gets 409
    notes: Notes = ''
    next_name: VersionName | None = None         # e.g. 「v1.0」 for a release; otherwise the number goes up by 0.1
    # 【停用】完成版本時的開發日誌、正式發佈、已知問題：欄位停用（送這個欄位會得到 422）。
    # devlog: bool = False                         # also write the summary as a development-log entry
    # public: bool = False                         # …and show that entry on the showcase
    # is_release: bool = False
    # known_issues: Notes = ''
    # 【停用結束】完成版本時的開發日誌、正式發佈、已知問題


class ReadyInput(BaseModel):
    number: int = Field(ge=1, le=MAX_VERSIONS)


def next_version_name(name, number):
    """v0.3 → v0.4, v0.9 → v0.10, v1.2 → v1.3; anything else becomes v0.<number>."""
    found = re.fullmatch(r'(v?)(\d+)\.(\d+)', name)
    if found:
        return f'{found[1]}{found[2]}.{int(found[3]) + 1}'
    return f'v0.{number}'


def project_of(db, project_id):
    return db.execute('SELECT id, name, stage, created_at, owner_key FROM projects WHERE id = ?', (project_id,)).fetchone()


def current_version(db, project):
    """The open version, or v0.1 from the project's start when none was ever finished."""
    row = db.execute('SELECT * FROM project_versions WHERE project_id = ? AND finished_at IS NULL ORDER BY number DESC LIMIT 1',
                     (project['id'],)).fetchone()
    if row:
        return dict(row)
    last = db.execute('SELECT number, name, finished_at FROM project_versions WHERE project_id = ? ORDER BY number DESC LIMIT 1',
                      (project['id'],)).fetchone()
    if last:   # finished rows exist but no open one (should not happen): continue after the last
        return {'id': None, 'number': last['number'] + 1, 'name': next_version_name(last['name'], last['number'] + 1),
                'started_at': last['finished_at'], 'finished_at': None, 'notes': ''}
    return {'id': None, 'number': 1, 'name': 'v0.1', 'started_at': project['created_at'], 'finished_at': None, 'notes': ''}


def table_exists(db, name):
    return bool(db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone())


def window(column, until):
    return f'{column} >= ?' + (f' AND {column} < ?' if until else '')


def counts(db, project_id, since, until=None):
    """How much happened in [since, until): the numbers shown on 「今天」 and kept with a finished version."""
    span = (since, until) if until else (since,)
    done = db.execute(f'''SELECT COUNT(DISTINCT task_id) FROM task_events WHERE project_id = ? AND kind = 'status'
        AND detail LIKE '%→ done' AND {window('created_at', until)}''', (project_id, *span)).fetchone()[0]
    made = db.execute(f'SELECT COUNT(*) FROM project_tasks WHERE project_id = ? AND {window("created_at", until)}',
                      (project_id, *span)).fetchone()[0]
    playtests = db.execute(f'SELECT COUNT(*) FROM project_playtests WHERE project_id = ? AND {window("created_at", until)}',
                           (project_id, *span)).fetchone()[0]
    revisions = db.execute(f'SELECT COUNT(*) FROM workspace_revisions WHERE project_id = ? AND {window("saved_at", until)}',
                           (project_id, *span)).fetchone()[0]
    card_changes = 0
    if table_exists(db, 'card_history'):
        card_changes = db.execute(f'''SELECT COUNT(*) FROM card_history h JOIN works w ON w.id = h.work_id
            WHERE w.project_id = ? AND {window('h.changed_at', until)}''', (project_id, *span)).fetchone()[0]
    return {'tasks_done': done, 'tasks_made': made, 'playtests': playtests, 'gdd_edits': revisions,
            'card_changes': card_changes}


def summary_of(db, project_id, since, until):
    """What changed in this version, in words people can read back later."""
    span = (since, until)
    done = [row[0] for row in db.execute('''SELECT t.title FROM project_tasks t WHERE t.project_id = ? AND t.id IN
        (SELECT task_id FROM task_events WHERE project_id = ? AND kind = 'status' AND detail LIKE '%→ done'
         AND created_at >= ? AND created_at < ?) ORDER BY t.updated_at''', (project_id, project_id, *span))]
    playtests = [{'played_on': row['played_on'], 'players': row['players'], 'minutes': row['minutes'],
                  'result': row['result'][:200]} for row in db.execute(
        '''SELECT played_on, players, minutes, result FROM project_playtests WHERE project_id = ?
           AND created_at >= ? AND created_at < ? ORDER BY played_on''', (project_id, *span))]
    cards = []
    if table_exists(db, 'card_history'):
        for row in db.execute('''SELECT w.name, h.changes_json, h.reason FROM card_history h JOIN works w ON w.id = h.work_id
                WHERE w.project_id = ? AND h.changed_at >= ? AND h.changed_at < ? ORDER BY h.id''', (project_id, *span)):
            changes = json.loads(row['changes_json'] or '[]')
            text = '、'.join(f"{item.get('label', '')} {item.get('from', '')}→{item.get('to', '')}" for item in changes
                            if isinstance(item, dict))
            cards.append({'card': row['name'], 'changes': text[:300], 'reason': row['reason']})
    return {'tasks_done': done[:100], 'playtests': playtests[:50], 'card_changes': cards[:100],
            'counts': counts(db, project_id, since, until)}


def snapshot_of(db, project_id, uploads):
    """The GDD and the project's cards and decks as they are now (the canvas is left out: it has its own history)."""
    workspace = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ?', (project_id,)).fetchone()
    gdd = json.loads(workspace['data_json']) if workspace else {}
    gdd.pop('tasks', None)
    owner = project_of(db, project_id)['owner_key']
    cards = [{'id': row['id'], 'name': row['name'], 'cost': row['cost'], 'type': row['card_type'], 'effect': row['effect'],
              'symbol': row['symbol'], 'image': row['image'], 'attributes': json.loads(row['attrs_json']),
              'keywords': json.loads(row['keywords_json']), 'relations': json.loads(row['relations_json']),
              'external': row['project_id'] != project_id}
             for row in db.execute('''SELECT w.id, w.name, w.project_id, c.* FROM works w JOIN work_cards c ON c.work_id = w.id
                WHERE w.kind = 'card' AND (w.project_id = ? OR ((w.owner_key = ? OR w.is_public = 1) AND w.id IN
                    (SELECT dc.card_id FROM deck_cards dc JOIN works d ON d.id = dc.deck_id WHERE d.project_id = ?)))
                ORDER BY w.name, w.id''', (project_id, owner, project_id))]
    names = {card['id']: card['name'] for card in cards}
    for card in cards:
        if not card['image']:
            continue
        image_id = card['image']
        if not db.execute('SELECT 1 FROM project_version_images WHERE project_id = ? AND file_id = ?', (project_id, image_id)).fetchone():
            image = db.execute('''SELECT f.mime FROM project_files f
                LEFT JOIN project_publications v ON v.project_id = f.project_id
                LEFT JOIN project_info i ON i.project_id = f.project_id
                WHERE f.id = ? AND (f.owner_key = ? OR (v.is_public = 1 AND (f.is_public = 1 OR i.cover_file_id = f.id)))''',
                (image_id, owner)).fetchone()
            if image and image['mime'].startswith('image/') and (uploads / image_id).is_file():
                db.execute('INSERT INTO project_version_images VALUES (?, ?, ?, ?)',
                           (project_id, image_id, image['mime'], base64.b64encode((uploads / image_id).read_bytes()).decode('ascii')))
    decks = []
    for deck in db.execute("SELECT id, name FROM works WHERE project_id = ? AND kind = 'deck' ORDER BY name", (project_id,)):
        rows = db.execute('''SELECT d.card_id, d.quantity, w.name FROM deck_cards d JOIN works w ON w.id = d.card_id
            WHERE d.deck_id = ? AND (w.owner_key = ? OR w.is_public = 1) ORDER BY w.name, w.id''', (deck['id'], owner)).fetchall()
        decks.append({'id': deck['id'], 'name': deck['name'], 'cards': [{'name': names.get(row['card_id'], row['name']), 'quantity': row['quantity']}
                                                      for row in rows],
                      'card_ids': [{'id': row['card_id'], 'quantity': row['quantity']} for row in rows],
                      'total': sum(row['quantity'] for row in rows)})
    return {'gdd': gdd, 'cards': cards, 'decks': decks}


def devlog_text(version, summary, notes):
    lines = []
    if notes:
        lines += [notes, '']
    c = summary['counts']
    lines.append(f'這一版完成 {c["tasks_done"]} 個任務、試玩 {c["playtests"]} 場、改了 {c["card_changes"]} 次卡牌。')
    if summary['tasks_done']:
        lines += ['', '完成的事：'] + [f'- {title}' for title in summary['tasks_done'][:20]]
    if summary['playtests']:
        lines += ['', '試玩：'] + [f'- {item["played_on"]}' + (f'：{item["result"]}' if item['result'] else '')
                                  for item in summary['playtests'][:10]]
    return '\n'.join(lines)[:4000]


def version_item(row, with_snapshot=False):
    item = {key: row[key] for key in ('id', 'number', 'name', 'started_at', 'finished_at', 'notes', 'devlog_id')}
    item['summary'] = json.loads(row['summary_json'] or '{}')
    item['is_release'] = bool(row['is_release'])
    item['known_issues'] = row['known_issues']
    if with_snapshot:
        item['snapshot'] = json.loads(row['snapshot_json'] or '{}')
    return item


class VersionAccess:
    def __init__(self, auth):
        self.auth = auth
        self.rate_limiter = FixedWindowRateLimiter()

    def reader(self, request):
        return self.auth.owner_key(self.auth.require_session(request).user_id)

    def writer(self, request):
        key = self.auth.owner_key(self.auth.require_session(request, csrf=True).user_id)
        self.rate_limiter.enforce(request, f'version-write:{key}', limit=20)
        return key


def readable_project(db, project_id, key, write=False):
    resolve(db, project_id, key, write=write)   # owner or teammate (需求 102); viewers only read
    return project_of(db, project_id)


def add_version_routes(router, database, access, uploads):
    @router.get('')
    def list_versions(project_id: str, request: Request):
        key = access.reader(request)
        with database() as db:
            project = readable_project(db, project_id, key)
            current = current_version(db, project)
            finished = [version_item(row) for row in db.execute(
                'SELECT * FROM project_versions WHERE project_id = ? AND finished_at IS NOT NULL ORDER BY number DESC',
                (project_id,))]
            return {'current': {'id': current['id'], 'number': current['number'], 'name': current['name'],
                                'started_at': current['started_at'],
                                'ready_at': current.get('ready_at'),
                                'counts': counts(db, project_id, current['started_at'])},
                    'items': finished}

    # 【停用】開發歷程、確認可以試玩：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/history')
    # def development_history(project_id: str, request: Request):
    #     key = access.reader(request)
    #     with database() as db:
    #         readable_project(db, project_id, key)
    #         queries = [
    #             "SELECT 'gdd' AS kind, saved_at AS stamp, 'GDD 修訂' AS title, '' AS detail FROM workspace_revisions WHERE project_id = ?",
    #             "SELECT 'task', e.created_at, COALESCE(t.title, '已刪除的任務'), e.detail FROM task_events e LEFT JOIN project_tasks t ON t.project_id = e.project_id AND t.id = e.task_id WHERE e.project_id = ? AND e.kind IN ('created', 'status')",
    #             "SELECT 'playtest', created_at, played_on || ' 試玩', result FROM project_playtests WHERE project_id = ?",
    #             "SELECT 'devlog', created_at, title, substr(text, 1, 200) FROM project_devlogs WHERE project_id = ?",
    #             "SELECT 'card', h.changed_at, w.name, h.reason FROM card_history h JOIN works w ON w.id = h.work_id WHERE w.project_id = ?",
    #             "SELECT 'canvas', s.created_at, w.name, s.name FROM canvas_snapshots s JOIN works w ON w.id = s.work_id WHERE w.project_id = ?",
    #             "SELECT 'deck', d.created_at, w.name, d.name FROM deck_versions d JOIN works w ON w.id = d.work_id WHERE w.project_id = ?",
    #             "SELECT 'version', finished_at, name, notes FROM project_versions WHERE project_id = ? AND finished_at IS NOT NULL",
    #         ]
    #         sql = ' UNION ALL '.join(queries) + ' ORDER BY stamp DESC LIMIT 200'
    #         return {'items': [dict(row) for row in db.execute(sql, (project_id,) * len(queries))]}

    # @router.post('/ready')
    # def mark_ready(project_id: str, body: ReadyInput, request: Request):
    #     key = access.writer(request)
    #     with database() as db:
    #         db.execute('BEGIN IMMEDIATE')
    #         project = readable_project(db, project_id, key, write=True)
    #         current = current_version(db, project)
    #         if body.number != current['number']:
    #             raise HTTPException(409, '版本已更新，請重新載入。')
    #         stamp = current.get('ready_at') or now_iso()
    #         if current['id']:
    #             db.execute('UPDATE project_versions SET ready_at = ? WHERE id = ?', (stamp, current['id']))
    #         else:
    #             db.execute('''INSERT INTO project_versions (id, project_id, number, name, started_at, ready_at)
    #                 VALUES (?, ?, ?, ?, ?, ?)''', (uuid4().hex, project_id, current['number'], current['name'], current['started_at'], stamp))
    #         return {'ready_at': stamp}
    # 【停用結束】開發歷程、確認可以試玩

    @router.get('/{version_id}')
    def read_version(project_id: str, version_id: str, request: Request):
        key = access.reader(request)
        with database() as db:
            readable_project(db, project_id, key)
            row = db.execute('SELECT * FROM project_versions WHERE project_id = ? AND id = ? AND finished_at IS NOT NULL',
                             (project_id, version_id)).fetchone()
            if not row:
                raise HTTPException(404, '找不到這個版本。')
            return version_item(row, with_snapshot=True)

    # 【停用】下載版本 JSON：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
    # @router.get('/{version_id}/download')
    # def download_version(project_id: str, version_id: str, request: Request):
    #     key = access.reader(request)
    #     with database() as db:
    #         readable_project(db, project_id, key)
    #         row = db.execute('SELECT * FROM project_versions WHERE project_id = ? AND id = ? AND finished_at IS NOT NULL', (project_id, version_id)).fetchone()
    #         if not row:
    #             raise HTTPException(404, '找不到這個版本。')
    #         data = version_item(row, with_snapshot=True)
    #         ids = {card.get('image') for card in data['snapshot'].get('cards', [])}
    #         data['images'] = [dict(image) for image in db.execute('SELECT file_id, mime, data_base64 FROM project_version_images WHERE project_id = ?', (project_id,)) if image['file_id'] in ids]
    #     return Response(json.dumps(data, ensure_ascii=False), media_type='application/json', headers={'Cache-Control': 'no-store', 'Content-Disposition': f'attachment; filename="version-{row["number"]}.json"'})
    # 【停用結束】下載版本 JSON

    @router.get('/{version_id}/images/{file_id}')
    def read_image(project_id: str, version_id: str, file_id: str, request: Request):
        key = access.reader(request)
        with database() as db:
            readable_project(db, project_id, key)
            version = db.execute('SELECT snapshot_json FROM project_versions WHERE project_id = ? AND id = ? AND finished_at IS NOT NULL', (project_id, version_id)).fetchone()
            if not version or file_id not in {card.get('image') for card in json.loads(version['snapshot_json']).get('cards', [])}:
                raise HTTPException(404, '找不到這個版本的卡圖。')
            image = db.execute('SELECT mime, data_base64 FROM project_version_images WHERE project_id = ? AND file_id = ?', (project_id, file_id)).fetchone()
            if not image:
                raise HTTPException(404, '此版本沒有保存卡圖。')
            return Response(base64.b64decode(image['data_base64']), media_type=image['mime'], headers={'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox"})

    @router.post('/finish', status_code=201)
    def finish_version(project_id: str, body: FinishInput, request: Request):
        """「完成這一版」: keep the snapshot and summary, optionally post them as a devlog entry, open the next one."""
        key = access.writer(request)
        with database() as db:
            db.execute('BEGIN IMMEDIATE')
            project = readable_project(db, project_id, key, write=True)
            current = current_version(db, project)
            if body.number != current['number']:
                raise HTTPException(409, f'{current["name"]} 已經在別的分頁完成了，請重新載入。')
            if current['number'] >= MAX_VERSIONS:
                raise HTTPException(409, f'一個專案最多 {MAX_VERSIONS} 個版本。')
            number = current['number'] + 1
            name = body.next_name or next_version_name(current['name'], number)
            if db.execute('SELECT 1 FROM project_versions WHERE project_id = ? AND name = ?', (project_id, name)).fetchone() \
                    or name == current['name']:
                raise HTTPException(409, f'已經有叫「{name}」的版本，請換一個名稱。')
            stamp = now_iso(current['started_at'])
            summary = summary_of(db, project_id, current['started_at'], stamp)
            snapshot = snapshot_of(db, project_id, uploads)
            version_id = current['id'] or uuid4().hex
            devlog_id = None
            # 【停用】完成版本時同時寫開發日誌
            # if body.devlog:
            #     devlog_id = uuid4().hex
            #     db.execute('''INSERT INTO project_devlogs (id, project_id, stage, title, text, is_public, created_at, updated_at)
            #         VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
            #                (devlog_id, project_id, project['stage'], f'{current["name"]} {"發佈" if body.is_release else "完成"}',
            #                 devlog_text(current, summary, body.notes + (f'\n\n已知問題：\n{body.known_issues}' if body.known_issues else '')), int(body.public), stamp, stamp))
            # 【停用結束】完成版本時同時寫開發日誌
            values = (stamp, body.notes, json.dumps(summary, ensure_ascii=False), json.dumps(snapshot, ensure_ascii=False),
                      devlog_id)
            if current['id']:
                db.execute('''UPDATE project_versions SET finished_at = ?, notes = ?, summary_json = ?, snapshot_json = ?,
                    devlog_id = ? WHERE id = ? AND finished_at IS NULL''', (*values, version_id))
            else:
                db.execute('''INSERT INTO project_versions (id, project_id, number, name, started_at, finished_at, notes,
                    summary_json, snapshot_json, devlog_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                           (version_id, project_id, current['number'], current['name'], current['started_at'], *values))
            db.execute('''INSERT INTO project_versions (id, project_id, number, name, started_at) VALUES (?, ?, ?, ?, ?)''',
                       (uuid4().hex, project_id, number, name, stamp))
            # 【停用】正式發佈、已知問題
            # db.execute('UPDATE project_versions SET is_release = ?, known_issues = ? WHERE id = ?', (int(body.is_release), body.known_issues, version_id))
            # 【停用結束】正式發佈、已知問題
            row = db.execute('SELECT * FROM project_versions WHERE id = ?', (version_id,)).fetchone()
            return {'finished': version_item(row), 'current': {'number': number, 'name': name, 'started_at': stamp,
                                                              'counts': counts(db, project_id, stamp)},
                    'devlog_id': devlog_id}


def init_version_database(database_path):
    with open_database(database_path) as db:
        db.executescript(VERSION_TABLE)
        if 'ready_at' not in {row['name'] for row in db.execute('PRAGMA table_info(project_versions)')}:
            db.execute('ALTER TABLE project_versions ADD COLUMN ready_at TEXT')
        for column, definition in [('is_release', 'INTEGER NOT NULL DEFAULT 0'), ('known_issues', "TEXT NOT NULL DEFAULT ''")]:
            if column not in {row['name'] for row in db.execute('PRAGMA table_info(project_versions)')}:
                db.execute(f'ALTER TABLE project_versions ADD COLUMN {column} {definition}')


def create_version_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    init_version_database(database_path)
    router = APIRouter(prefix='/api/projects/{project_id}/versions', tags=['Project versions'])
    add_version_routes(router, partial(open_database, database_path), VersionAccess(auth), uploads_dir(database_path))
    return router

