"""Reads and writes shared by the project routes. Every function takes an open database connection."""
import json
from pathlib import Path

from fastapi import HTTPException

from db import now_iso

TASK_COLUMNS = 'id, title, status, stage, due_date, description, links_json, playtest_id, created_at, updated_at'
# Tables whose rows belong to one project; projects and project_workspaces are handled by their callers.
PROJECT_DETAIL_TABLES = ('project_tasks', 'project_stage_criteria', 'project_stage_history',
                         'project_publications', 'project_playtests')


def uploads_dir(database_path) -> Path:
    """Where attachment bytes are kept: next to the database, so tests and the site never share them."""
    return Path(database_path).parent / 'uploads'


def remove_files(db, uploads, query, parameters):
    """Delete the attachment rows the query selects (by id), then their bytes on disk."""
    ids = [row[0] for row in db.execute(query, parameters).fetchall()]
    for file_id in ids:
        db.execute('DELETE FROM project_files WHERE id = ?', (file_id,))
        try:
            (uploads / file_id).unlink()
        except FileNotFoundError:
            pass
    return len(ids)


def detach_works(db, project_id):
    """A deleted project's canvases, cards and decks stay with their owner, outside any project."""
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'works'").fetchone():
        columns = {row[1] for row in db.execute('PRAGMA table_info(works)')}
        if 'project_id' in columns:
            db.execute('UPDATE works SET project_id = NULL WHERE project_id = ?', (project_id,))


def own_project(row, publication=None):
    """The owner's full view; owner_key never leaves the server."""
    item = dict(row)
    item.pop('owner_key', None)
    if publication is not None:
        item['is_public'] = bool(publication['is_public'])
        item['tagline'] = publication['tagline']
    return item


def project_row(db, project_id, key):
    row = db.execute('SELECT * FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
    if not row:
        raise HTTPException(404, '找不到你的這個專案，請重新載入。')
    return row


def require_version(row, expected):
    if not expected or row['updated_at'] != expected:
        raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')


def touch_project(db, project_id, key, expected, stamp):
    changed = db.execute('UPDATE projects SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
                         (stamp, project_id, key, expected)).rowcount
    if not changed:
        raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')


def publication_of(db, project_id):
    row = db.execute('SELECT is_public, tagline FROM project_publications WHERE project_id = ?',
                     (project_id,)).fetchone()
    return row or {'is_public': 0, 'tagline': ''}


def save_publication(db, project_id, values, listed):
    current = publication_of(db, project_id)
    db.execute('''INSERT INTO project_publications (project_id, is_public, listed, tagline, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET is_public = excluded.is_public, listed = excluded.listed,
            tagline = excluded.tagline, updated_at = excluded.updated_at''',
        (project_id, int(values.get('is_public', current['is_public'])), int(listed),
         values.get('tagline', current['tagline']), now_iso()))


def task_item(row, attachments):
    item = dict(row)
    item['links'] = json.loads(item.pop('links_json') or '[]')
    item['attachments'] = attachments.get(item['id'], [])
    return item


def attachments_by_task(db, project_id, task_id=None):
    rows = db.execute('''SELECT id, task_id, name, mime, size, created_at FROM project_files
        WHERE project_id = ? AND task_id IS NOT NULL AND (? IS NULL OR task_id = ?) ORDER BY created_at, id''',
        (project_id, task_id, task_id)).fetchall()
    grouped = {}
    for row in rows:
        grouped.setdefault(row['task_id'], []).append(
            {key: row[key] for key in ('id', 'name', 'mime', 'size', 'created_at')})
    return grouped


def task_rows(db, project_id):
    attachments = attachments_by_task(db, project_id)
    return [task_item(row, attachments) for row in db.execute(f'''SELECT {TASK_COLUMNS}
        FROM project_tasks WHERE project_id = ? ORDER BY due_date IS NULL, due_date, created_at, id''',
        (project_id,)).fetchall()]


def one_task(db, project_id, task_id):
    row = db.execute(f'SELECT {TASK_COLUMNS} FROM project_tasks WHERE project_id = ? AND id = ?',
                     (project_id, task_id)).fetchone()
    return task_item(row, attachments_by_task(db, project_id, task_id))


def links_json(links):
    return json.dumps([link.model_dump() for link in links], ensure_ascii=False)


def delete_project_details(db, project_id):
    for table in PROJECT_DETAIL_TABLES:  # fixed names above, never request text
        db.execute(f'DELETE FROM {table} WHERE project_id = ?', (project_id,))


def add_stage_history(db, project_id, from_stage, to_stage, stamp, reason):
    db.execute('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
        VALUES (?, ?, ?, ?, ?)''', (project_id, from_stage, to_stage, stamp, reason))


def replace_tasks(db, project_id, tasks, default_stage, stamp):
    """Older pages send the whole task list with the workspace."""
    if len({task.id for task in tasks}) != len(tasks):
        raise HTTPException(422, '待辦事項 ID 不可重複。')
    db.execute('DELETE FROM project_tasks WHERE project_id = ?', (project_id,))
    db.executemany('''INSERT INTO project_tasks
        (project_id, id, title, status, stage, due_date, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
        [(project_id, task.id, task.title, task.status, task.stage or default_stage,
          task.due_date.isoformat() if task.due_date else None, stamp, stamp) for task in tasks])


def check_new_task(db, project_id, body):
    count = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ?', (project_id,)).fetchone()[0]
    if count >= 100:
        raise HTTPException(409, '一個專案最多可建立 100 個待辦事項。')
    if db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?', (project_id, body.id)).fetchone():
        raise HTTPException(409, '此待辦事項 ID 已存在。')
    if body.playtest_id and not db.execute('SELECT 1 FROM project_playtests WHERE project_id = ? AND id = ?',
                                           (project_id, body.playtest_id)).fetchone():
        raise HTTPException(404, '找不到這場試玩紀錄。')


def insert_task(db, project_id, body, default_stage, stamp):
    db.execute('''INSERT INTO project_tasks
        (project_id, id, title, status, stage, due_date, description, links_json, playtest_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        (project_id, body.id, body.title, body.status, body.stage or default_stage,
         body.due_date.isoformat() if body.due_date else None, body.description, links_json(body.links),
         body.playtest_id, stamp, stamp))


def save_task_changes(db, project_id, task_id, body, stamp):
    changes = body.model_dump(exclude_unset=True, exclude={'updated_at'})
    if 'due_date' in changes:
        changes['due_date'] = changes['due_date'].isoformat() if changes['due_date'] else None
    if 'links' in changes:
        changes['links_json'] = links_json(body.links)
        del changes['links']
    changes['updated_at'] = stamp
    # Column names come from the validated model, never from the request text.
    assignments = ', '.join(f'{field} = :{field}' for field in changes)
    db.execute(f'UPDATE project_tasks SET {assignments} WHERE project_id = :project_id AND id = :id',
               {**changes, 'project_id': project_id, 'id': task_id})
