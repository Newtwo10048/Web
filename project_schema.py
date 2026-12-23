# 【說明】project_schema.py：建立資料表，並把舊版資料庫升級成新版。每次啟動都會跑，重複執行也安全。
# SQL 小抄：PRIMARY KEY 主鍵（不重複）；NOT NULL 不能是空值；CHECK 限制內容；REFERENCES … ON DELETE CASCADE 表示主資料刪掉時，跟著一起刪；INDEX 索引，讓查詢變快。
"""Project tables, upgrades of older databases, and the demo rows shown before anyone signs in."""
import json
from uuid import uuid4

from access import ensure_member_tables
from db import now_iso, open_database
from project_models import TaskInput
from project_store import purge_trash, remove_files

# Demo rows so the W07 overview has data before anyone signs in. Owner 'seed' cannot sign in.
# 還沒有人使用時，總覽上顯示的示範專案。
SEEDS = [
    ('demo-1', '星砂航線', 'card', 'prototype', '兩人對戰的航海卡牌遊戲，正在調整起手資源的數量。'),
    ('demo-2', '午夜圖書館', 'board', 'playtest', '合作解謎桌遊：玩家要在閉館前找回失蹤的書。'),
    ('demo-3', '元素競技場', 'card', 'playtest', '四種元素互相克制的牌庫構築遊戲。'),
    ('demo-4', '方塊小鎮', 'video', 'idea', '放置型城鎮建造遊戲，還在構想核心循環。'),
    ('demo-5', '茶館風雲', 'board', 'idea', '結合工人放置與談判的經營桌遊。'),
    ('demo-6', '月蝕拍賣會', 'card', 'idea', '以競標決定出牌順序的卡牌遊戲點子。'),
]
# Three fictional seed designers, so the explore view lists more than one showcase (see showcase_api.py).
SEED_OWNERS = {'demo-2': 'seed-board', 'demo-5': 'seed-board', 'demo-4': 'seed-video'}
# Start dates and stage changes, so a public showcase can show how each demo moved between stages.
SEED_CREATED = {
    'demo-1': '2026-09-20T08:00:00.000000+00:00', 'demo-2': '2026-09-12T08:00:00.000000+00:00',
    'demo-3': '2026-09-25T08:00:00.000000+00:00', 'demo-4': '2026-10-21T08:00:00.000000+00:00',
    'demo-5': '2026-10-15T08:00:00.000000+00:00', 'demo-6': '2026-10-25T08:00:00.000000+00:00',
}
SEED_HISTORY = {
    'demo-1': [('idea', 'prototype', '2026-10-18T08:00:00.000000+00:00')],
    'demo-2': [('idea', 'prototype', '2026-10-02T08:00:00.000000+00:00'),
               ('prototype', 'playtest', '2026-10-27T08:00:00.000000+00:00')],
    'demo-3': [('idea', 'prototype', '2026-10-09T08:00:00.000000+00:00'),
               ('prototype', 'playtest', '2026-10-30T08:00:00.000000+00:00')],
}

# projects：專案基本資料。project_workspaces：每個專案的 GDD（整包 JSON 存在 data_json）。
PROJECT_TABLES = '''
    CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        summary TEXT NOT NULL DEFAULT '',
        owner_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS projects_by_owner ON projects(owner_key);
    CREATE TABLE IF NOT EXISTS project_workspaces (
        project_id TEXT PRIMARY KEY,
        owner_key TEXT NOT NULL,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
'''
# 其他表：project_tasks 任務、project_playtests 試玩、project_files 檔案、project_info 補充資料、project_trash 垃圾桶、task_events 任務紀錄等。
DETAIL_TABLES = '''
    -- Completion criteria were removed from the product; the table stays so old rows are not destroyed.
    CREATE TABLE IF NOT EXISTS project_stage_criteria (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        position INTEGER NOT NULL,
        text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 120),
        completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
        PRIMARY KEY (project_id, stage, position)
    );
    CREATE TABLE IF NOT EXISTS project_stage_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        from_stage TEXT NOT NULL CHECK (from_stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        to_stage TEXT NOT NULL CHECK (to_stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        changed_at TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200)
    );
    CREATE TABLE IF NOT EXISTS project_tasks (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
        status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done')),
        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        due_date TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, id)
    );
    CREATE INDEX IF NOT EXISTS project_tasks_by_stage ON project_tasks(project_id, stage, status);
    CREATE TABLE IF NOT EXISTS project_publications (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
        listed INTEGER NOT NULL DEFAULT 1 CHECK (listed IN (0, 1)),
        tagline TEXT NOT NULL DEFAULT '' CHECK (length(tagline) <= 80),
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_publications_visible ON project_publications(is_public, listed);
    CREATE INDEX IF NOT EXISTS project_stage_history_by_project ON project_stage_history(project_id, changed_at);
    -- Task attachments (需求 47–48): the bytes live in data/uploads/<id>; files_api.py serves them.
    CREATE TABLE IF NOT EXISTS project_files (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        owner_key TEXT NOT NULL,
        task_id TEXT,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        mime TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size > 0),
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_files_by_task ON project_files(project_id, task_id);
    CREATE INDEX IF NOT EXISTS project_files_by_owner ON project_files(owner_key);
    -- Playtest records (需求 89): playtest_api.py.
    CREATE TABLE IF NOT EXISTS project_playtests (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        played_on TEXT NOT NULL,
        players INTEGER CHECK (players BETWEEN 1 AND 20),
        minutes INTEGER CHECK (minutes BETWEEN 1 AND 1440),
        version TEXT NOT NULL DEFAULT '' CHECK (length(version) <= 80),
        result TEXT NOT NULL DEFAULT '' CHECK (length(result) <= 200),
        notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
        decisions TEXT NOT NULL DEFAULT '' CHECK (length(decisions) <= 2000),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_playtests_by_project ON project_playtests(project_id, played_on);
    -- Development log (需求 112): devlog_api.py. Public entries of public projects show on the showcase.
    CREATE TABLE IF NOT EXISTS project_devlogs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
        text TEXT NOT NULL DEFAULT '' CHECK (length(text) <= 4000),
        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_devlogs_by_project ON project_devlogs(project_id, created_at);
    -- Project facts (需求 11–13、17): tags, players, time, age, platform, target date, archive, cover.
    CREATE TABLE IF NOT EXISTS project_info (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        tags_json TEXT NOT NULL DEFAULT '[]',
        players_min INTEGER CHECK (players_min BETWEEN 1 AND 99),
        players_max INTEGER CHECK (players_max BETWEEN 1 AND 99),
        play_minutes INTEGER CHECK (play_minutes BETWEEN 1 AND 1440),
        age_min INTEGER CHECK (age_min BETWEEN 0 AND 99),
        platform TEXT NOT NULL DEFAULT '' CHECK (length(platform) <= 40),
        target_date TEXT,
        archived_at TEXT,
        cover_file_id TEXT,
        columns_json TEXT
    );
    -- 需求 39: earlier versions of the GDD / ideas page.
    CREATE TABLE IF NOT EXISTS workspace_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        saved_at TEXT NOT NULL,
        data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_revisions_by_project ON workspace_revisions(project_id, id);
    -- 需求 60: comments on tasks and what happened to them.
    CREATE TABLE IF NOT EXISTS task_comments (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_comments_by_task ON task_comments(project_id, task_id, created_at);
    CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_events_by_task ON task_events(project_id, task_id, id);
    -- Deleted projects wait here for 30 days (需求 20): a snapshot of every row, files kept on disk.
    CREATE TABLE IF NOT EXISTS project_trash (
        id TEXT PRIMARY KEY,
        owner_key TEXT NOT NULL,
        name TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        data_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_trash_by_owner ON project_trash(owner_key, deleted_at);
'''


# 【說明】舊資料庫只允許四個階段：建新表、搬資料、刪舊表、改名，補上第五個。
def add_production_stage(db):
    """Older databases allowed four stages: rebuild the projects table once with 'production'."""
    project_schema = db.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'projects'"
    ).fetchone()[0]
    if "'production'" not in project_schema:
        db.execute('DROP INDEX IF EXISTS projects_by_owner')
        db.execute('''CREATE TABLE projects_migrated (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
            stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
            summary TEXT NOT NULL DEFAULT '',
            owner_key TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )''')
        db.execute('''INSERT INTO projects_migrated
            SELECT id, name, genre, stage, summary, owner_key, created_at, updated_at FROM projects''')
        db.execute('DROP TABLE projects')
        db.execute('ALTER TABLE projects_migrated RENAME TO projects')
        db.execute('CREATE INDEX projects_by_owner ON projects(owner_key)')


# 【說明】任務表缺哪個欄位就補哪個。PRAGMA table_info 可以查一張表有哪些欄位。
def add_task_columns(db):
    task_columns = {row[1] for row in db.execute('PRAGMA table_info(project_tasks)')}
    for column, definition in (('description', "TEXT NOT NULL DEFAULT ''"), ('links_json', "TEXT NOT NULL DEFAULT '[]'"),
                               ('playtest_id', 'TEXT'),
                               ('playtest_decision', "TEXT NOT NULL DEFAULT ''"),
                               ('issue_severity', "TEXT NOT NULL DEFAULT ''"),
                               ('issue_frequency', "TEXT NOT NULL DEFAULT ''"),
                               ('issue_reproduction', "TEXT NOT NULL DEFAULT ''"),
                               # 需求 46、49–59: checklist, labels, priority, assignee, time, column, archive,
                               # dependencies, repetition, order in the column, references.
                               ('checklist_json', "TEXT NOT NULL DEFAULT '[]'"), ('labels_json', "TEXT NOT NULL DEFAULT '[]'"),
                               ('priority', "TEXT NOT NULL DEFAULT ''"), ('assignee', "TEXT NOT NULL DEFAULT ''"),
                               ('estimate_minutes', 'INTEGER'), ('spent_minutes', 'INTEGER'),
                               ('column_id', "TEXT NOT NULL DEFAULT ''"), ('archived_at', 'TEXT'),
                               ('blocked_by_json', "TEXT NOT NULL DEFAULT '[]'"), ('recurrence', "TEXT NOT NULL DEFAULT ''"),
                               ('position', 'REAL'), ('refs_json', "TEXT NOT NULL DEFAULT '[]'")):
        if column not in task_columns:
            db.execute(f'ALTER TABLE project_tasks ADD COLUMN {column} {definition}')
    if 'playtest_decision' not in task_columns:
        rows = db.execute('''SELECT t.project_id, t.id, t.title, p.decisions FROM project_tasks t
            JOIN project_playtests p ON p.project_id = t.project_id AND p.id = t.playtest_id''').fetchall()
        for row in rows:
            matches = [line.strip() for line in row['decisions'].splitlines() if line.strip()[:120] == row['title']]
            if len(matches) == 1:
                db.execute('UPDATE project_tasks SET playtest_decision = ? WHERE project_id = ? AND id = ?', (matches[0], row['project_id'], row['id']))


# 【說明】檔案表補上「是否公開」和「備註」欄位。
def add_file_columns(db):
    """需求 108、110: an asset can be shown on the public showcase, with a short note."""
    file_columns = {row[1] for row in db.execute('PRAGMA table_info(project_files)')}
    for column, definition in (('is_public', 'INTEGER NOT NULL DEFAULT 0'), ('note', "TEXT NOT NULL DEFAULT ''")):
        if column not in file_columns:
            db.execute(f'ALTER TABLE project_files ADD COLUMN {column} {definition}')


# 【說明】建立團隊相關的表（團隊功能已停用，表還留著）。
def add_team_tables(db):
    """需求 102–107: teammates, invite links, read-only share links, who is online, @mentions; who did what."""
    ensure_member_tables(db)
    db.execute('''CREATE TABLE IF NOT EXISTS project_mentions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        member_key TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        seen_at TEXT)''')
    for table, column in (('task_events', 'actor'), ('task_comments', 'author_key')):
        if column not in {row[1] for row in db.execute(f'PRAGMA table_info({table})')}:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")


# 【說明】任務已經不在了，就清掉它留下的留言和紀錄。
def remove_orphan_task_notes(db):
    # Comments and history of tasks that were deleted (and not brought back with 「復原」).
    for table in ('task_comments', 'task_events'):
        db.execute(f'''DELETE FROM {table} WHERE NOT EXISTS
            (SELECT 1 FROM project_tasks t WHERE t.project_id = {table}.project_id AND t.id = {table}.task_id)''')


# 【說明】任務已經不在了，就清掉它留下的附件。
def remove_orphan_files(db, uploads):
    # A deleted task keeps its attachments until the next start, so 「復原」 can bring them back.
    remove_files(db, uploads, '''SELECT f.id FROM project_files f WHERE f.task_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM project_tasks t WHERE t.project_id = f.project_id AND t.id = f.task_id)''', ())


# 【說明】最早的版本把任務存在 GDD 裡，這裡搬到獨立的任務表。
def move_legacy_tasks(db, project_id, legacy_tasks):
    """Tasks once lived in the workspace JSON; copy them to project_tasks, renaming repeated IDs."""
    project = db.execute('SELECT stage FROM projects WHERE id = ?', (project_id,)).fetchone()
    stamp = now_iso()
    seen_task_ids = set()
    for raw_task in legacy_tasks:
        task = TaskInput.model_validate(raw_task)
        task_id = task.id
        if task_id in seen_task_ids:
            task_id = f'migrated-{uuid4().hex}'
        seen_task_ids.add(task_id)
        db.execute('''INSERT OR IGNORE INTO project_tasks
            (project_id, id, title, status, stage, due_date, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
            (project_id, task_id, task.title, task.status, task.stage or project['stage'],
             task.due_date.isoformat() if task.due_date else None, stamp, stamp))


# 【說明】檢查每個專案的 GDD，有舊任務就搬走。
def migrate_workspaces(db):
    for workspace in db.execute('SELECT project_id, data_json FROM project_workspaces').fetchall():
        saved = json.loads(workspace['data_json'])
        legacy_tasks = saved.pop('tasks', [])
        if legacy_tasks:
            move_legacy_tasks(db, workspace['project_id'], legacy_tasks)
        db.execute('UPDATE project_workspaces SET data_json = ? WHERE project_id = ?',
                   (json.dumps(saved, ensure_ascii=False), workspace['project_id']))


# 【說明】把示範專案設為公開，並補上日期和階段紀錄。
def seed_demo_showcases(db):
    """Publish the demo rows and give them owners, start dates and stage history; safe on every start."""
    for project_id, _name, _genre, _stage, summary in SEEDS:
        # Older databases kept every demo under 'seed' with created_at equal to updated_at.
        db.execute("UPDATE projects SET owner_key = ? WHERE id = ? AND owner_key = 'seed'",
                   (SEED_OWNERS.get(project_id, 'seed'), project_id))
        db.execute("UPDATE projects SET created_at = ? WHERE id = ? AND owner_key LIKE 'seed%' AND created_at = updated_at",
                   (SEED_CREATED[project_id], project_id))
        db.execute('''INSERT OR IGNORE INTO project_publications (project_id, is_public, listed, tagline, updated_at)
            SELECT id, 1, 1, ?, updated_at FROM projects WHERE id = ? AND owner_key LIKE 'seed%' ''', (summary, project_id))
        if not db.execute('SELECT 1 FROM project_stage_history WHERE project_id = ? LIMIT 1', (project_id,)).fetchone():
            db.executemany('''INSERT INTO project_stage_history (project_id, from_stage, to_stage, changed_at, reason)
                VALUES (?, ?, ?, ?, '')''', [(project_id, *change) for change in SEED_HISTORY.get(project_id, [])])


# 【說明】新增示範專案；已經有就略過（INSERT OR IGNORE）。
def seed_demo_projects(db):
    # Distinct past timestamps: a stable newest-first order, and new projects always sort above the demos.
    db.executemany('INSERT OR IGNORE INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        (*row, SEED_OWNERS.get(row[0], 'seed'), SEED_CREATED[row[0]], f'2026-11-01T08:{59 - index:02d}:00.000000+00:00')
        for index, row in enumerate(SEEDS)])
    seed_demo_showcases(db)


# 【說明】依照順序執行上面所有步驟。project_api.py 在啟動時呼叫。
def init_project_database(database_path, uploads):
    """Create or upgrade every project table; safe to run on each start."""
    with open_database(database_path) as db:
        db.executescript(PROJECT_TABLES)
        add_production_stage(db)
        db.executescript(DETAIL_TABLES)
        add_task_columns(db)
        add_file_columns(db)
        add_team_tables(db)
        remove_orphan_files(db, uploads)
        purge_trash(db, uploads)   # projects deleted more than 30 days ago (需求 20)
        remove_orphan_task_notes(db)
        migrate_workspaces(db)
        seed_demo_projects(db)
