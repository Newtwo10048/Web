"""Project tables, upgrades of older databases, and the demo rows shown before anyone signs in."""
import json
from uuid import uuid4

from db import now_iso, open_database
from project_models import TaskInput
from project_store import remove_files

# Demo rows so the W07 overview has data before anyone signs in. Owner 'seed' cannot sign in.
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
'''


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


def add_task_columns(db):
    task_columns = {row[1] for row in db.execute('PRAGMA table_info(project_tasks)')}
    for column, definition in (('description', "TEXT NOT NULL DEFAULT ''"), ('links_json', "TEXT NOT NULL DEFAULT '[]'"),
                               ('playtest_id', 'TEXT')):
        if column not in task_columns:
            db.execute(f'ALTER TABLE project_tasks ADD COLUMN {column} {definition}')


def remove_orphan_files(db, uploads):
    # A deleted task keeps its attachments until the next start, so 「復原」 can bring them back.
    remove_files(db, uploads, '''SELECT f.id FROM project_files f WHERE f.task_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM project_tasks t WHERE t.project_id = f.project_id AND t.id = f.task_id)''', ())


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


def migrate_workspaces(db):
    for workspace in db.execute('SELECT project_id, data_json FROM project_workspaces').fetchall():
        saved = json.loads(workspace['data_json'])
        legacy_tasks = saved.pop('tasks', [])
        if legacy_tasks:
            move_legacy_tasks(db, workspace['project_id'], legacy_tasks)
        db.execute('UPDATE project_workspaces SET data_json = ? WHERE project_id = ?',
                   (json.dumps(saved, ensure_ascii=False), workspace['project_id']))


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


def seed_demo_projects(db):
    # Distinct past timestamps: a stable newest-first order, and new projects always sort above the demos.
    db.executemany('INSERT OR IGNORE INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        (*row, SEED_OWNERS.get(row[0], 'seed'), SEED_CREATED[row[0]], f'2026-11-01T08:{59 - index:02d}:00.000000+00:00')
        for index, row in enumerate(SEEDS)])
    seed_demo_showcases(db)


def init_project_database(database_path, uploads):
    """Create or upgrade every project table; safe to run on each start."""
    with open_database(database_path) as db:
        db.executescript(PROJECT_TABLES)
        add_production_stage(db)
        db.executescript(DETAIL_TABLES)
        add_task_columns(db)
        remove_orphan_files(db, uploads)
        migrate_workspaces(db)
        seed_demo_projects(db)
