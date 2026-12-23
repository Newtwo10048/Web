# 【說明】project_store.py：專案與任務的 SQL 都集中在這裡，API 檔案呼叫它。每個函式的 db 是已經開好的資料庫連線。
"""Reads and writes shared by the project routes. Every function takes an open database connection."""
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException

from access import actor_name
from db import now_iso
from project_models import DEFAULT_COLUMNS, JSON_TASK_FIELDS, TaskExtras

# 讀任務時要取出的欄位。寫成一個變數，幾個查詢就能共用。
TASK_COLUMNS = ('id, title, status, stage, due_date, description, links_json, playtest_id, playtest_decision, checklist_json, labels_json, '
                'priority, assignee, estimate_minutes, spent_minutes, column_id, archived_at, blocked_by_json, '
                'recurrence, position, refs_json, issue_severity, issue_frequency, issue_reproduction, created_at, updated_at, '
                "(SELECT MAX(e.created_at) FROM task_events e WHERE e.project_id = project_tasks.project_id AND e.task_id = project_tasks.id AND e.kind = 'status' AND e.detail LIKE '%→ done') AS last_completed_at")
TRASH_DAYS = 30
EMPTY_INFO = {'tags': [], 'players_min': None, 'players_max': None, 'play_minutes': None, 'age_min': None,
              'platform': '', 'target_date': None, 'archived': False, 'cover_file_id': None, 'columns': DEFAULT_COLUMNS}
RECURRENCE_DAYS = {'weekly': 7, 'biweekly': 14}


# 【說明】上傳檔案放在資料庫旁邊的 uploads 資料夾。
def uploads_dir(database_path) -> Path:
    """Where attachment bytes are kept: next to the database, so tests and the site never share them."""
    return Path(database_path).parent / 'uploads'


# 【說明】刪除符合條件的檔案：先刪資料庫的紀錄，再刪硬碟上的檔案。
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


# 【說明】專案刪除後，卡牌和牌組不跟著刪，只是變成「未分類」。
def detach_works(db, project_id):
    """A deleted project's canvases, cards and decks stay with their owner, outside any project."""
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'works'").fetchone():
        columns = {row[1] for row in db.execute('PRAGMA table_info(works)')}
        if 'project_id' in columns:
            db.execute('UPDATE works SET project_id = NULL WHERE project_id = ?', (project_id,))


# 【說明】讀取專案的標籤、人數、時長等補充資料；還沒填過就回傳預設值。
def info_of(db, project_id):
    """Project facts kept beside the project (需求 11–13、17、55): tags, players, time, age, platform, target date,
    archive, cover and the board's columns. Editing them never changes the project's version."""
    row = db.execute('SELECT * FROM project_info WHERE project_id = ?', (project_id,)).fetchone()
    if not row:
        return dict(EMPTY_INFO)
    return {'tags': json.loads(row['tags_json'] or '[]'), 'players_min': row['players_min'],
            'players_max': row['players_max'], 'play_minutes': row['play_minutes'], 'age_min': row['age_min'],
            'platform': row['platform'], 'target_date': row['target_date'], 'archived': bool(row['archived_at']),
            'cover_file_id': row['cover_file_id'],
            'columns': json.loads(row['columns_json']) if row['columns_json'] else DEFAULT_COLUMNS}


# 【說明】儲存補充資料：先拿舊的，再用新的蓋過去（{**舊, **新}）。
def save_info(db, project_id, values):
    """Merge the sent facts into the project's info row."""
    merged = {**info_of(db, project_id), **values}
    if isinstance(merged.get('target_date'), date):
        merged['target_date'] = merged['target_date'].isoformat()
    archived_at = None
    if merged['archived']:
        old = db.execute('SELECT archived_at FROM project_info WHERE project_id = ?', (project_id,)).fetchone()
        archived_at = (old and old['archived_at']) or datetime.now(timezone.utc).isoformat(timespec='seconds')
    columns = [dict(column) for column in merged['columns']]
    # ON CONFLICT … DO UPDATE：沒有這一列就新增，已經有就更新。
    db.execute('''INSERT INTO project_info (project_id, tags_json, players_min, players_max, play_minutes, age_min,
            platform, target_date, archived_at, cover_file_id, columns_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET tags_json = excluded.tags_json, players_min = excluded.players_min,
            players_max = excluded.players_max, play_minutes = excluded.play_minutes, age_min = excluded.age_min,
            platform = excluded.platform, target_date = excluded.target_date, archived_at = excluded.archived_at,
            cover_file_id = excluded.cover_file_id, columns_json = excluded.columns_json''',
        (project_id, json.dumps(merged['tags'], ensure_ascii=False), merged['players_min'], merged['players_max'],
         merged['play_minutes'], merged['age_min'], merged['platform'], merged['target_date'], archived_at,
         merged['cover_file_id'], None if columns == DEFAULT_COLUMNS else json.dumps(columns, ensure_ascii=False)))


# 【說明】整理成要回傳的專案資料，並拿掉 owner_key，不讓它離開伺服器。
def own_project(row, publication=None, info=None):
    """The owner's full view; owner_key never leaves the server."""
    item = dict(row)
    item.pop('owner_key', None)
    if publication is not None:
        item['is_public'] = bool(publication['is_public'])
        item['tagline'] = publication['tagline']
    item.update(info if info is not None else EMPTY_INFO)
    return item


# 【說明】找出「我的」專案。條件有兩個：編號相同，而且擁有者是我。
# 別人的專案也查不到，所以一樣回 404，對方不會知道這個專案存在。
def project_row(db, project_id, key):
    # SQL 裡的 ? 由後面括號的值依序填入。不自己把文字接進 SQL，就不會被 SQL Injection 攻擊。
    row = db.execute('SELECT * FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
    if not row:
        raise HTTPException(404, '找不到你的這個專案，請重新載入。')
    return row


# 【說明】檢查版本：前端看到的時間和資料庫不同，代表別的分頁先改過了，回 409。
def require_version(row, expected):
    if not expected or row['updated_at'] != expected:
        raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')


# 【說明】更新專案的版本時間。WHERE 再比對一次舊版本，避免兩個請求同時通過上面的檢查。
# .rowcount 是這次改到幾筆；0 筆代表版本已經不同了。
def touch_project(db, project_id, key, expected, stamp):
    changed = db.execute('UPDATE projects SET updated_at = ? WHERE id = ? AND owner_key = ? AND updated_at = ?',
                         (stamp, project_id, key, expected)).rowcount
    if not changed:
        raise HTTPException(409, '專案資料已在其他分頁更新，請重新載入最新內容後再編輯。')


# 【說明】讀取公開狀態；沒有紀錄就當成不公開。
def publication_of(db, project_id):
    row = db.execute('SELECT is_public, tagline FROM project_publications WHERE project_id = ?',
                     (project_id,)).fetchone()
    return row or {'is_public': 0, 'tagline': ''}


# 【說明】儲存公開狀態和一句話介紹。
def save_publication(db, project_id, values, listed):
    current = publication_of(db, project_id)
    db.execute('''INSERT INTO project_publications (project_id, is_public, listed, tagline, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET is_public = excluded.is_public, listed = excluded.listed,
            tagline = excluded.tagline, updated_at = excluded.updated_at''',
        (project_id, int(values.get('is_public', current['is_public'])), int(listed),
         values.get('tagline', current['tagline']), now_iso()))


# 【說明】把資料庫的一列任務整理成前端要的格式：清單在資料庫存成 JSON 文字，這裡轉回陣列。
def task_item(row, attachments):
    item = dict(row)
    item['links'] = json.loads(item.pop('links_json') or '[]')
    for field in JSON_TASK_FIELDS:   # checklist, labels, blocked_by, refs (需求 46、49、50、58)
        item[field] = json.loads(item.pop(f'{field}_json') or '[]')
    item['archived'] = bool(item.pop('archived_at'))
    item['attachments'] = attachments.get(item['id'], [])
    return item


# 【說明】一次讀出所有任務的附件，再依任務分組，不用每個任務各查一次。
def attachments_by_task(db, project_id, task_id=None):
    rows = db.execute('''SELECT id, task_id, name, mime, size, created_at FROM project_files
        WHERE project_id = ? AND task_id IS NOT NULL AND (? IS NULL OR task_id = ?) ORDER BY created_at, id''',
        (project_id, task_id, task_id)).fetchall()
    grouped = {}
    for row in rows:
        grouped.setdefault(row['task_id'], []).append(
            {key: row[key] for key in ('id', 'name', 'mime', 'size', 'created_at')})
    return grouped


# 【說明】這個專案的全部任務。有到期日的排前面，越早越前。
def task_rows(db, project_id):
    attachments = attachments_by_task(db, project_id)
    return [task_item(row, attachments) for row in db.execute(f'''SELECT {TASK_COLUMNS}
        FROM project_tasks WHERE project_id = ? ORDER BY due_date IS NULL, due_date, created_at, id''',
        (project_id,)).fetchall()]


# 【說明】讀取一個任務，新增或修改後用它回傳最新內容。
def one_task(db, project_id, task_id):
    row = db.execute(f'SELECT {TASK_COLUMNS} FROM project_tasks WHERE project_id = ? AND id = ?',
                     (project_id, task_id)).fetchone()
    return task_item(row, attachments_by_task(db, project_id, task_id))


# 【說明】把網址清單轉成 JSON 文字存進資料庫。ensure_ascii=False 讓中文保持原樣。
def links_json(links):
    return json.dumps([link.model_dump() for link in links], ensure_ascii=False)


# 【說明】列出所有有 project_id 欄位的表，刪除和復原專案時才不會漏掉。
def project_tables(db):
    """Every table that keeps rows for a project (they all have a project_id column), except the trash and the
    works (those outlive a deleted project, outside any project). Names come from the database, never a request."""
    names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
    return [name for name in names if name not in ('project_trash', 'works')
            and 'project_id' in {column[1] for column in db.execute(f'PRAGMA table_info("{name}")')}]


# 【說明】刪除這個專案在每張表裡的資料。
def delete_project_details(db, project_id):
    for table in project_tables(db):
        db.execute(f'DELETE FROM "{table}" WHERE project_id = ?', (project_id,))


# 【說明】把整個專案的資料打包成一份，放進垃圾桶，之後才能復原。
def snapshot_project(db, project_id):
    """All of a project's rows as plain data, so a deleted project can come back from the trash (需求 20)."""
    data = {'projects': [dict(row) for row in db.execute('SELECT * FROM projects WHERE id = ?', (project_id,))],
            'works': [row[0] for row in db.execute('SELECT id FROM works WHERE project_id = ?', (project_id,))]}
    for table in project_tables(db):
        data[table] = [dict(row) for row in db.execute(f'SELECT * FROM "{table}" WHERE project_id = ?', (project_id,))]
    return data


# 【說明】真正刪除：作品先移出來，再刪細節，最後刪專案本身。
def delete_project_rows(db, project_id):
    """Remove a project and everything that belongs to it; the works stay, outside any project."""
    detach_works(db, project_id)
    delete_project_details(db, project_id)
    db.execute('DELETE FROM projects WHERE id = ?', (project_id,))


# 【說明】從垃圾桶的那一包資料，把專案寫回資料庫。
def restore_project(db, data, owner_key):
    """Put a snapshot back: the project row first, then its other rows (only columns that still exist)."""
    # 【說明】寫回一列資料。只寫現在還存在的欄位，舊的備份才不會因為欄位不同而失敗。
    def insert(table, row):
        columns = [column[1] for column in db.execute(f'PRAGMA table_info("{table}")')]
        names = [name for name in row if name in columns]
        if names:
            db.execute(f'INSERT OR REPLACE INTO "{table}" ({", ".join(names)}) VALUES ({", ".join("?" for _ in names)})',
                       [row[name] for name in names])
    for row in data['projects']:
        insert('projects', row)
    known = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    for table, rows in data.items():
        if table in ('projects', 'works') or table not in known:
            continue
        for row in rows:
            insert(table, row)
    project_id = data['projects'][0]['id']
    for work_id in data.get('works', []):
        db.execute('UPDATE works SET project_id = ? WHERE id = ? AND owner_key = ? AND project_id IS NULL',
                   (project_id, work_id, owner_key))


# 【說明】永久刪除垃圾桶的專案和檔案；預設清掉超過 30 天的。
def purge_trash(db, uploads, where='deleted_at < ?', parameters=None):
    """Delete trash rows for good, and their attachment files (by default the ones older than 30 days)."""
    if parameters is None:
        parameters = ((datetime.now(timezone.utc) - timedelta(days=TRASH_DAYS)).isoformat(),)
    rows = db.execute(f'SELECT id, data_json FROM project_trash WHERE {where}', parameters).fetchall()
    for row in rows:
        for file in json.loads(row['data_json']).get('project_files', []):
            try:
                (uploads / file['id']).unlink()
            except FileNotFoundError:
                pass
        db.execute('DELETE FROM project_trash WHERE id = ?', (row['id'],))
    return len(rows)


# 【說明】記錄階段從哪裡換到哪裡。
def add_stage_history(db, project_id, from_stage, to_stage, stamp, reason):
    db.execute('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
        VALUES (?, ?, ?, ?, ?)''', (project_id, from_stage, to_stage, stamp, reason))


# 【說明】舊版頁面的做法：把任務整批換掉。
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


# 【說明】新增任務前的檢查：最多 100 個、編號不能重複、試玩紀錄要存在、同一個決定不能轉兩次。
def check_new_task(db, project_id, body):
    count = db.execute('SELECT COUNT(*) FROM project_tasks WHERE project_id = ?', (project_id,)).fetchone()[0]
    if count >= 100:
        raise HTTPException(409, '一個專案最多可建立 100 個待辦事項。')
    if db.execute('SELECT 1 FROM project_tasks WHERE project_id = ? AND id = ?', (project_id, body.id)).fetchone():
        raise HTTPException(409, '此待辦事項 ID 已存在。')
    if body.playtest_id:
        source = db.execute('SELECT decisions FROM project_playtests WHERE project_id = ? AND id = ?', (project_id, body.playtest_id)).fetchone()
        if not source:
            raise HTTPException(404, '找不到這場試玩紀錄。')
    if body.playtest_decision and not body.playtest_id:
        raise HTTPException(422, '試玩決定需要試玩紀錄。')
    if body.playtest_decision and body.playtest_id and db.execute('''SELECT 1 FROM project_tasks
            WHERE project_id = ? AND playtest_id = ? AND playtest_decision = ?''',
            (project_id, body.playtest_id, body.playtest_decision)).fetchone():
        raise HTTPException(409, '這個試玩決定已經轉成任務。')


# 【說明】把請求裡的欄位名稱換成資料庫的欄位名稱，清單轉成 JSON 文字。
def extras_to_columns(changes):
    """Turn the task extras of a request into column values (JSON lists, archive time)."""
    if changes.get('refs'):
        changes['refs'] = [{key: value for key, value in ref.items() if value is not None} for ref in changes['refs']]
    for field in JSON_TASK_FIELDS:
        if field in changes:
            changes[f'{field}_json'] = json.dumps(changes.pop(field), ensure_ascii=False)
    if 'archived' in changes:
        changes['archived_at'] = now_iso() if changes.pop('archived') else None
    return changes


# 【說明】記錄任務發生的事（建立、改狀態…）。「完成 v0.1」時就是靠這些紀錄計算完成幾個任務。
def log_event(db, project_id, task_id, kind, detail=''):
    """需求 60、105: what happened to a task, when, and who did it."""
    db.execute('INSERT INTO task_events (project_id, task_id, kind, detail, created_at, actor) VALUES (?, ?, ?, ?, ?, ?)',
               (project_id, task_id, kind, detail[:200], now_iso(), actor_name()[:40]))


# 【說明】重複任務的下一次日期（重複功能已停用）。
def next_due(due, recurrence):
    """需求 59: the next date of a repeating task (a monthly one keeps its day, or the month's last day)."""
    day = date.fromisoformat(due)
    if recurrence == 'monthly':
        month = day.month % 12 + 1
        year = day.year + (day.month == 12)
        for candidate in (day.day, 30, 29, 28):
            try:
                return date(year, month, candidate).isoformat()
            except ValueError:
                continue
    return (day + timedelta(days=RECURRENCE_DAYS[recurrence])).isoformat()


# 【說明】新增一個任務，並記錄「已建立」。
def insert_task(db, project_id, body, default_stage, stamp):
    db.execute('''INSERT INTO project_tasks
        (project_id, id, title, status, stage, due_date, description, links_json, playtest_id, playtest_decision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        (project_id, body.id, body.title, body.status, body.stage or default_stage,
         body.due_date.isoformat() if body.due_date else None, body.description, '[]',  # 【停用】參考網址：原本是 links_json(body.links)
         body.playtest_id, body.playtest_decision, stamp, stamp))
    # Checklist, labels, priority, assignee, times, column, dependencies, repetition, references (需求 46–59).
    extras = extras_to_columns(body.model_dump(include=set(TaskExtras.model_fields), exclude_none=True))
    if extras:
        assignments = ', '.join(f'{field} = :{field}' for field in extras)
        db.execute(f'UPDATE project_tasks SET {assignments} WHERE project_id = :project_id AND id = :id',
                   {**extras, 'project_id': project_id, 'id': body.id})
    log_event(db, project_id, body.id, 'created', body.title)


# 【說明】把任務的修改寫進資料庫（看板移動、編輯任務都會到這裡）。
def save_task_changes(db, project_id, task_id, body, stamp):
    # model_dump 把 body 變成 dict；exclude_unset=True 表示只留下前端真的有送的欄位。
    changes = extras_to_columns(body.model_dump(exclude_unset=True, exclude={'updated_at'}))
    if 'due_date' in changes:
        changes['due_date'] = changes['due_date'].isoformat() if changes['due_date'] else None
    if 'links' in changes:
        changes['links_json'] = links_json(body.links)
        del changes['links']
    changes['updated_at'] = stamp
    # Column names come from the validated model, never from the request text.
    # 組出「status = :status, updated_at = :updated_at」這樣的文字。欄位名稱來自我們的 model，不是使用者輸入。
    assignments = ', '.join(f'{field} = :{field}' for field in changes)
    # :名稱 會從後面的 dict 取值；{**changes, ...} 是把 changes 展開，再加上兩個值。
    db.execute(f'UPDATE project_tasks SET {assignments} WHERE project_id = :project_id AND id = :id',
               {**changes, 'project_id': project_id, 'id': task_id})
    return changes
