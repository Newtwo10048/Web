"""Playtest records (需求 89): date, players, length, version, result, what was seen and what was decided.

Each line under 「決定」 can become a task in one click (需求 92); the task remembers the playtest through
its playtest_id (project_api.py). Records are private to the project's owner.
"""
from datetime import date
from functools import partial
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from auth_api import FixedWindowRateLimiter
from db import now_iso, open_database
from project_models import no_control_characters, single_line
from project_store import project_row

MAX_PLAYTESTS = 100
LongText = Annotated[str, Field(max_length=2000), AfterValidator(no_control_characters)]
Version = Annotated[str, Field(max_length=80), AfterValidator(single_line)]
Result = Annotated[str, Field(max_length=200), AfterValidator(no_control_characters)]


class PlaytestInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    played_on: date
    players: int | None = Field(default=None, ge=1, le=20)
    minutes: int | None = Field(default=None, ge=1, le=1440)
    version: Version = ''
    result: Result = ''
    notes: LongText = ''
    decisions: LongText = ''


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
    updated_at: str = Field(min_length=1)

    @model_validator(mode='after')
    def something_to_change(self):
        changes = self.model_dump(exclude_unset=True, exclude={'updated_at'})
        # Players and minutes may be cleared (null); the date and the texts may not.
        if not changes or any(changes[field] is None for field in changes if field not in ('players', 'minutes')):
            raise ValueError('send at least one field; only players and minutes may be null')
        return self


def record(db, project_id, playtest_id):
    row = db.execute('SELECT * FROM project_playtests WHERE project_id = ? AND id = ?',
                     (project_id, playtest_id)).fetchone()
    if not row:
        raise HTTPException(404, '找不到這場試玩紀錄。')
    item = dict(row)
    item['task_count'] = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ? AND playtest_id = ?',
                                    (project_id, playtest_id)).fetchone()[0]
    return item


def add_read_routes(router, database, auth):
    @router.get('')
    def list_playtests(project_id: str, request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            project_row(db, project_id, key)
            ids = [row[0] for row in db.execute('''SELECT id FROM project_playtests WHERE project_id = ?
                ORDER BY played_on DESC, created_at DESC''', (project_id,))]
            return {'items': [record(db, project_id, playtest_id) for playtest_id in ids]}


def add_write_routes(router, database, auth):
    rate_limiter = FixedWindowRateLimiter()

    def writer(request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        rate_limiter.enforce(request, f'playtest-write:{key}', limit=60)
        return key

    @router.post('', status_code=201)
    def create_playtest(project_id: str, body: PlaytestInput, request: Request):
        key = writer(request)
        stamp = now_iso()
        values = {**body.model_dump(), 'played_on': body.played_on.isoformat(), 'id': uuid4().hex,
                  'project_id': project_id, 'created_at': stamp, 'updated_at': stamp}
        with database() as db:
            project_row(db, project_id, key)
            count = db.execute('SELECT COUNT(*) FROM project_playtests WHERE project_id = ?', (project_id,)).fetchone()[0]
            if count >= MAX_PLAYTESTS:
                raise HTTPException(409, f'一個專案最多 {MAX_PLAYTESTS} 筆試玩紀錄。')
            db.execute('''INSERT INTO project_playtests
                (id, project_id, played_on, players, minutes, version, result, notes, decisions, created_at, updated_at)
                VALUES (:id, :project_id, :played_on, :players, :minutes, :version, :result, :notes, :decisions,
                        :created_at, :updated_at)''', values)
            return record(db, project_id, values['id'])

    @router.patch('/{playtest_id}')
    def update_playtest(project_id: str, playtest_id: str, body: PlaytestUpdate, request: Request):
        key = writer(request)
        changes = body.model_dump(exclude_unset=True, exclude={'updated_at'})
        if 'played_on' in changes:
            changes['played_on'] = changes['played_on'].isoformat()
        with database() as db:
            project_row(db, project_id, key)
            current = record(db, project_id, playtest_id)
            if current['updated_at'] != body.updated_at:
                raise HTTPException(409, '這筆試玩紀錄已在其他分頁更新，請重新載入後再編輯。')
            changes['updated_at'] = now_iso(current['updated_at'])
            # Column names come from the validated model, never from the request text.
            assignments = ', '.join(f'{column} = :{column}' for column in changes)
            db.execute(f'UPDATE project_playtests SET {assignments} WHERE project_id = :project_id AND id = :id',
                       {**changes, 'project_id': project_id, 'id': playtest_id})
            return record(db, project_id, playtest_id)

    @router.delete('/{playtest_id}')
    def delete_playtest(project_id: str, playtest_id: str, request: Request):
        key = writer(request)
        with database() as db:
            project_row(db, project_id, key)
            deleted = db.execute('DELETE FROM project_playtests WHERE project_id = ? AND id = ?',
                                 (project_id, playtest_id)).rowcount
            if not deleted:
                raise HTTPException(404, '找不到這場試玩紀錄。')
            # Tasks made from it stay; they just no longer point at a playtest.
            db.execute('UPDATE project_tasks SET playtest_id = NULL WHERE project_id = ? AND playtest_id = ?',
                       (project_id, playtest_id))
        return {'id': playtest_id, 'deleted': True}


def create_playtest_router(database_path: Path, auth) -> APIRouter:
    database = partial(open_database, Path(database_path))
    router = APIRouter(prefix='/api/projects/{project_id}/playtests', tags=['Playtests'])
    add_read_routes(router, database, auth)
    add_write_routes(router, database, auth)
    return router
