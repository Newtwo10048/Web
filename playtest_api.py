# 【說明】playtest_api.py：試玩紀錄的 API，網址是 api/projects/{專案}/playtests。
# 決定（decisions）一行一個，前端可以把每一行轉成任務。
"""Playtest records (需求 89): date, players, length, version, result, what was seen and what was decided.

Each line under 「決定」 can become a task in one click (需求 92); the task remembers the playtest through
its playtest_id (project_api.py). Records are private to the project's owner and invited teammates.
"""
from datetime import date
from functools import partial
import json
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from access import resolve
from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_models import no_control_characters, single_line

MAX_PLAYTESTS = 100
MAX_TESTERS = 200
Name = Annotated[str, Field(min_length=1, max_length=40), AfterValidator(single_line)]
RefId = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')]
LongText = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]
Version = Annotated[str, Field(max_length=80), AfterValidator(single_line)]
Result = Annotated[str, Field(max_length=200), AfterValidator(no_control_characters)]


# 【說明】一個座位的成績：座號、名字、分數、有沒有贏。
class Score(BaseModel):
    """需求 94: one seat of one game: who sat there, the score, and whether they won."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    seat: int = Field(ge=1, le=20)
    name: Annotated[str, Field(max_length=20), AfterValidator(single_line)] = ''
    score: int | None = Field(default=None, ge=-99999, le=99999)
    won: bool = False


# 【說明】測試者名單的一筆（這個功能已停用）。
class TesterInput(BaseModel):
    """需求 95: who tested which version. Contact details stay with the designer (a free note, never shown publicly)."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    name: Name
    note: Annotated[str, Field(max_length=200), AfterValidator(no_control_characters)] = ''


# 【說明】前次修改的驗證結果：哪個任務、有沒有改善、說明。
class Followup(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    task_id: RefId
    outcome: Literal['resolved', 'improved', 'unchanged', 'worse']
    note: LongText = ''


# 【說明】新增試玩紀錄時的欄位。只有日期一定要填。
class PlaytestInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    played_on: date
    players: int | None = Field(default=None, ge=1, le=20)
    minutes: int | None = Field(default=None, ge=1, le=1440)
    version: Version = ''
    result: Result = ''
    notes: LongText = ''
    decisions: LongText = ''
    deck_id: RefId | None = None          # 需求 89: which deck was played
    rounds: int | None = Field(default=None, ge=1, le=999)
    scores: list[Score] = Field(default_factory=list, max_length=20)
    # 【停用】下一行：測試者
    # tester_ids: list[RefId] = Field(default_factory=list, max_length=20)
    followups: list[Followup] = Field(default_factory=list, max_length=30)


# 【說明】修改時的欄位，加上版本時間 updated_at。
class PlaytestUpdate(BaseModel):
    """PATCH: the fields that change, plus the record's updated_at (another tab's newer save is not overwritten)."""
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    played_on: date | None = None
    players: int | None = Field(default=None, ge=1, le=20)
    minutes: int | None = Field(default=None, ge=1, le=1440)
    version: Version | None = None
    result: Result | None = None
    notes: LongText | None = None
    decisions: LongText | None = None
    deck_id: RefId | None = None
    rounds: int | None = Field(default=None, ge=1, le=999)
    scores: list[Score] | None = Field(default=None, max_length=20)
    # 【停用】下一行：測試者
    # tester_ids: list[RefId] | None = Field(default=None, max_length=20)
    followups: list[Followup] | None = Field(default=None, max_length=30)
    updated_at: str = Field(min_length=1)

    # 【說明】至少要改一個欄位；只有人數、時間、牌組、回合可以清成空值。
    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at'})
        # Players, minutes, deck and rounds may be cleared (null); the date, the texts and the lists may not.
        if not changes or any(changes[field] is None for field in changes
                              if field not in ('players', 'minutes', 'deck_id', 'rounds')):
            raise ValueError('send at least one field; only players, minutes, deck_id and rounds may be null')
        return self


# 【說明】讀取一筆試玩紀錄，並把存成 JSON 文字的分數等資料轉回陣列。
def record(db, project_id, playtest_id):
    row = db.execute('SELECT * FROM project_playtests WHERE project_id = ? AND id = ?',
                     (project_id, playtest_id)).fetchone()
    if not row:
        raise HTTPException(404, '找不到這場試玩紀錄。')
    item = dict(row)
    item['scores'] = json.loads(item.pop('scores_json', None) or '[]')
    item['tester_ids'] = json.loads(item.pop('tester_ids_json', None) or '[]')
    item['followups'] = json.loads(item.pop('followups_json', None) or '[]')
    item['task_count'] = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ? AND playtest_id = ?',
                                    (project_id, playtest_id)).fetchone()[0]
    return item


# 【說明】舊資料庫缺少的欄位在這裡補上。
def upgrade_playtests(database_path):
    """需求 89, 94, 95: the deck, rounds, each seat's score and the testers; and a tester list per project."""
    with open_database(database_path) as db:
        columns = {row[1] for row in db.execute('PRAGMA table_info(project_playtests)')}
        for column, definition in (('deck_id', 'TEXT'), ('rounds', 'INTEGER'), ('scores_json', "TEXT NOT NULL DEFAULT '[]'"),
                                   ('tester_ids_json', "TEXT NOT NULL DEFAULT '[]'"), ('followups_json', "TEXT NOT NULL DEFAULT '[]'")):
            if columns and column not in columns:
                db.execute(f'ALTER TABLE project_playtests ADD COLUMN {column} {definition}')
        db.execute('''CREATE TABLE IF NOT EXISTS project_testers (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL)''')


# 【說明】檢查紀錄裡提到的牌組、任務真的存在，而且是這個專案的。
def check_refs(db, project_id, key, values, previous_followups=()):
    """The deck must be the owner's, and every tester must be on this project's list."""
    if values.get('deck_id') and not db.execute("SELECT 1 FROM works WHERE id = ? AND owner_key = ? AND kind = 'deck'",
                                                (values['deck_id'], key)).fetchone():
        raise HTTPException(422, '找不到你的這副牌組。')
    testers = set(values.get('tester_ids') or [])
    if testers:
        marks = ', '.join('?' for _ in testers)
        found = {row[0] for row in db.execute(f'SELECT id FROM project_testers WHERE project_id = ? AND id IN ({marks})',
                                              (project_id, *testers))}
        if testers - found:
            raise HTTPException(422, '有測試者不在這個專案的名單裡。')
    followups = values.get('followups') or []
    task_ids = [item['task_id'] for item in followups]
    if len(task_ids) != len(set(task_ids)):
        raise HTTPException(422, '同一項任務只能記錄一個驗證結果。')
    for task_id in task_ids:
        if task_id not in {entry['task_id'] for entry in previous_followups} and not db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?', (project_id, task_id)).fetchone():
            raise HTTPException(422, '找不到要驗證的任務。')


# 【說明】把清單轉成 JSON 文字，準備存進資料庫。
def pack(values):
    """The score and tester lists are stored as JSON columns."""
    if 'scores' in values:
        values['scores_json'] = json.dumps([score if isinstance(score, dict) else score.model_dump()
                                            for score in values.pop('scores')], ensure_ascii=False)
    if 'tester_ids' in values:
        values['tester_ids_json'] = json.dumps(list(dict.fromkeys(values.pop('tester_ids'))))
    if 'followups' in values:
        values['followups_json'] = json.dumps(values.pop('followups'), ensure_ascii=False)
    return values


# 【說明】讀取的 API。
def add_read_routes(router, database, auth):
    # 【說明】GET：全部試玩紀錄，新的在前。
    @router.get('')
    def list_playtests(project_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            resolve(db, project_id, key)   # the owner or a teammate (需求 102)
            ids = [row[0] for row in db.execute('''SELECT id FROM project_playtests WHERE project_id = ?
                ORDER BY played_on DESC, created_at DESC''', (project_id,))]
            return {'items': [record(db, project_id, playtest_id) for playtest_id in ids]}


# 【說明】新增、修改、刪除的 API。
def add_write_routes(router, database, auth):
    rate_limiter = FixedWindowRateLimiter()

    # 【說明】改資料前的檢查：登入、CSRF、每分鐘最多 60 次。
    def writer(request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        rate_limiter.enforce(request, f'playtest-write:{key}', limit=60)
        return key

    # 【說明】POST：新增一筆試玩紀錄，最多 100 筆。
    @router.post('', status_code=201)
    def create_playtest(project_id: str, body: PlaytestInput, request: Request):
        key = writer(request)
        stamp = now_iso()
        values = pack({'tester_ids': [], **body.model_dump(), 'played_on': body.played_on.isoformat(), 'id': uuid4().hex,
                       'project_id': project_id, 'created_at': stamp, 'updated_at': stamp})
        with database() as db:
            key = resolve(db, project_id, key)   # an editor writes as the owner; a viewer gets 403
            check_refs(db, project_id, key, body.model_dump())
            count = db.execute('SELECT COUNT(*) FROM project_playtests WHERE project_id = ?', (project_id,)).fetchone()[0]
            if count >= MAX_PLAYTESTS:
                raise HTTPException(409, f'一個專案最多 {MAX_PLAYTESTS} 筆試玩紀錄。')
            db.execute('''INSERT INTO project_playtests
                (id, project_id, played_on, players, minutes, version, result, notes, decisions, created_at, updated_at,
                 deck_id, rounds, scores_json, tester_ids_json, followups_json)
                VALUES (:id, :project_id, :played_on, :players, :minutes, :version, :result, :notes, :decisions,
                        :created_at, :updated_at, :deck_id, :rounds, :scores_json, :tester_ids_json, :followups_json)''', values)
            return record(db, project_id, values['id'])

    # 【說明】PATCH：修改紀錄。版本不同就回 409。
    @router.patch('/{playtest_id}')
    def update_playtest(project_id: str, playtest_id: str, body: PlaytestUpdate, request: Request):
        key = writer(request)
        changes = body.model_dump(exclude_unset=True, exclude={'updated_at'})
        if 'played_on' in changes:
            changes['played_on'] = changes['played_on'].isoformat()
        with database() as db:
            key = resolve(db, project_id, key)
            current = record(db, project_id, playtest_id)
            if current['updated_at'] != body.updated_at:
                raise HTTPException(409, '這筆試玩紀錄已在其他分頁更新，請重新載入後再編輯。')
            check_refs(db, project_id, key, changes, current['followups'])
            changes = pack(changes)
            changes['updated_at'] = now_iso(current['updated_at'])
            # Column names come from the validated model, never from the request text.
            assignments = ', '.join(f'{column} = :{column}' for column in changes)
            db.execute(f'UPDATE project_playtests SET {assignments} WHERE project_id = :project_id AND id = :id',
                       {**changes, 'project_id': project_id, 'id': playtest_id})
            return record(db, project_id, playtest_id)

    # 【說明】DELETE：刪除紀錄；由它建立的任務會留著，只是取消連結。
    @router.delete('/{playtest_id}')
    def delete_playtest(project_id: str, playtest_id: str, request: Request):
        key = writer(request)
        with database() as db:
            resolve(db, project_id, key)
            deleted = db.execute('DELETE FROM project_playtests WHERE project_id = ? AND id = ?',
                                 (project_id, playtest_id)).rowcount
            if not deleted:
                raise HTTPException(404, '找不到這場試玩紀錄。')
            # Tasks made from it stay; they just no longer point at a playtest.
            db.execute('UPDATE project_tasks SET playtest_id = NULL WHERE project_id = ? AND playtest_id = ?',
                       (project_id, playtest_id))
        return {'id': playtest_id, 'deleted': True}


# 【停用】測試者名單：後端 API 停用（呼叫會得到 404／405）。恢復：選取這段按 Ctrl+/，再重啟伺服器。
# def add_tester_routes(router, database, auth):
#     """需求 95: /api/projects/{id}/playtests-testers — who tested which version."""
#     rate_limiter = FixedWindowRateLimiter()

#     def caller(request, csrf=False):
#         key = auth.owner_key(auth.require_session(request, csrf=csrf).user_id)
#         if csrf:
#             rate_limiter.enforce(request, f'tester-write:{key}', limit=60)
#         return key

#     @router.get('-testers')
#     def list_testers(project_id: str, request: Request):
#         key = caller(request)
#         with database() as db:
#             resolve(db, project_id, key)
#             played = {}
#             for row in db.execute('SELECT played_on, version, tester_ids_json FROM project_playtests WHERE project_id = ?', (project_id,)):
#                 for tester in json.loads(row['tester_ids_json'] or '[]'):
#                     played.setdefault(tester, []).append({'played_on': row['played_on'], 'version': row['version']})
#             rows = db.execute('SELECT id, name, note, created_at FROM project_testers WHERE project_id = ? ORDER BY name', (project_id,))
#             return {'items': [{**dict(row), 'sessions': sorted(played.get(row['id'], []), key=lambda item: item['played_on'])}
#                               for row in rows]}

#     @router.post('-testers', status_code=201)
#     def add_tester(project_id: str, body: TesterInput, request: Request):
#         key = caller(request, csrf=True)
#         with database() as db:
#             resolve(db, project_id, key)
#             if db.execute('SELECT COUNT(*) FROM project_testers WHERE project_id = ?', (project_id,)).fetchone()[0] >= MAX_TESTERS:
#                 raise HTTPException(409, f'一個專案最多 {MAX_TESTERS} 位測試者。')
#             tester = {'id': uuid4().hex, 'name': body.name, 'note': body.note, 'created_at': now_iso()}
#             db.execute('INSERT INTO project_testers (id, project_id, name, note, created_at) VALUES (?, ?, ?, ?, ?)',
#                        (tester['id'], project_id, body.name, body.note, tester['created_at']))
#             return {**tester, 'sessions': []}

#     @router.patch('-testers/{tester_id}')
#     def update_tester(project_id: str, tester_id: str, body: TesterInput, request: Request):
#         key = caller(request, csrf=True)
#         with database() as db:
#             resolve(db, project_id, key)
#             if not db.execute('UPDATE project_testers SET name = ?, note = ? WHERE project_id = ? AND id = ?',
#                               (body.name, body.note, project_id, tester_id)).rowcount:
#                 raise HTTPException(404, '找不到這位測試者。')
#             return {'id': tester_id, 'name': body.name, 'note': body.note}

#     @router.delete('-testers/{tester_id}')
#     def delete_tester(project_id: str, tester_id: str, request: Request):
#         key = caller(request, csrf=True)
#         with database() as db:
#             resolve(db, project_id, key)
#             if not db.execute('DELETE FROM project_testers WHERE project_id = ? AND id = ?', (project_id, tester_id)).rowcount:
#                 raise HTTPException(404, '找不到這位測試者。')
#             # The name also leaves the playtest records.
#             for row in db.execute('SELECT id, tester_ids_json FROM project_playtests WHERE project_id = ?', (project_id,)).fetchall():
#                 ids = json.loads(row['tester_ids_json'] or '[]')
#                 if tester_id in ids:
#                     db.execute('UPDATE project_playtests SET tester_ids_json = ? WHERE id = ?',
#                                (json.dumps([item for item in ids if item != tester_id]), row['id']))
#             return {'id': tester_id, 'deleted': True}
# 【停用結束】測試者名單


# 【說明】升級資料表並組裝試玩的 API。
def create_playtest_router(database_path: Path, auth) -> APIRouter:
    database = partial(open_database, Path(database_path))
    upgrade_playtests(Path(database_path))
    router = APIRouter(prefix='/api/projects/{project_id}/playtests', tags=['Playtests'])
    add_read_routes(router, database, auth)
    add_write_routes(router, database, auth)
    # 【停用】測試者名單：不註冊路由
    # add_tester_routes(router, database, auth)
    # 【停用結束】測試者名單
    return router
