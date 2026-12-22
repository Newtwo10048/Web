"""Who may open a project (需求 102–107).

Roles
- owner  : the account that made the project. Only the owner renames, publishes, deletes, invites and shares.
- editor : an invited teammate; works on the GDD, tasks, playtests, files, progress and the project's toolbox works.
- viewer : an invited teammate who only reads.

Every module still keys rows by the owner's owner_key. `acting_key` checks the caller's role and hands back the
owner's key, so the existing queries (… AND owner_key = ?) keep working for teammates without being rewritten.
Anyone without a role gets the same 404 as for a project that does not exist.

The person behind each request (CURRENT_USER, set by AuthService.require_session) is recorded with task
events, comments and GDD revisions, so the activity log can say who changed what (需求 105).
"""
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
import sqlite3

from fastapi import HTTPException

ROLES = ('editor', 'viewer')
NOT_FOUND = '找不到你的這個專案，請重新載入。'
CURRENT_USER: ContextVar = ContextVar('playground_current_user', default=None)  # (user_id, name, owner_key, method)


def ensure_member_tables(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS project_members (
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            member_key TEXT NOT NULL,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
            added_at TEXT NOT NULL,
            PRIMARY KEY (project_id, member_key)
        );
        CREATE INDEX IF NOT EXISTS project_members_by_member ON project_members(member_key);
        CREATE TABLE IF NOT EXISTS project_invites (
            token_hash TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_shares (
            project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
            token TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_presence (
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            member_key TEXT NOT NULL,
            name TEXT NOT NULL,
            panel TEXT NOT NULL DEFAULT '',
            seen_at TEXT NOT NULL,
            PRIMARY KEY (project_id, member_key)
        );
    ''')


def project_role(db, project_id, key):
    """'owner', 'editor', 'viewer' or None."""
    row = db.execute('SELECT owner_key FROM projects WHERE id = ?', (project_id,)).fetchone()
    if not row:
        return None
    if row['owner_key'] == key:
        return 'owner'
    try:
        member = db.execute('SELECT role FROM project_members WHERE project_id = ? AND member_key = ?',
                            (project_id, key)).fetchone()
    except sqlite3.OperationalError:
        return None
    return member['role'] if member else None


def resolve(db, project_id, key, write=None, owner_only=False):
    """The owner's key when the caller may do this; 404 for strangers, 403 for a teammate without the right.

    write=None decides from the request: GET and HEAD read, everything else writes.
    """
    if write is None:
        user = CURRENT_USER.get()
        write = not user or len(user) < 4 or user[3] not in ('GET', 'HEAD')
    role = project_role(db, project_id, key)
    if role is None:
        raise HTTPException(404, NOT_FOUND)
    if owner_only and role != 'owner':
        raise HTTPException(403, '只有專案擁有者可以做這件事。')
    if write and role == 'viewer':
        raise HTTPException(403, '你在這個專案只能檢視，不能修改。')
    if role == 'owner':
        return key
    return db.execute('SELECT owner_key FROM projects WHERE id = ?', (project_id,)).fetchone()['owner_key']


@contextmanager
def _connect(path):
    connection = sqlite3.connect(Path(path), timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
    finally:
        connection.close()


def acting_key(database_path, project_id, key, write=None, owner_only=False):
    with _connect(database_path) as db:
        return resolve(db, project_id, key, write=write, owner_only=owner_only)


def actor_name():
    user = CURRENT_USER.get()
    return user[1] if user else ''


def shared_project_ids(db, key):
    """Projects this account was invited to, with the role."""
    try:
        return {row['project_id']: row['role'] for row in db.execute(
            'SELECT project_id, role FROM project_members WHERE member_key = ?', (key,))}
    except sqlite3.OperationalError:
        return {}


def team_of(db, project_id, key_of):
    """The owner and the teammates of a project: key, display name, role (key_of turns a user ID into its key)."""
    owner_key = db.execute('SELECT owner_key FROM projects WHERE id = ?', (project_id,)).fetchone()[0]
    try:
        people = [{'key': row['member_key'], 'name': row['display_name'] or '', 'role': row['role'], 'user_id': row['user_id'],
                   'added_at': row['added_at']}
                  for row in db.execute('''SELECT m.member_key, m.role, m.user_id, m.added_at, u.display_name FROM project_members m
                      LEFT JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.added_at''', (project_id,))]
    except sqlite3.OperationalError:
        people = []
    owner_name = ''
    for row in db.execute('SELECT id, display_name FROM users'):
        if key_of(row['id']) == owner_key:
            owner_name = row['display_name']
            break
    return [{'key': owner_key, 'name': owner_name, 'role': 'owner', 'user_id': None, 'added_at': None}] + people
