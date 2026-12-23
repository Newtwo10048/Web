# 【說明】work_schema.py：建立卡牌、牌組、畫布的資料表和示範作品。
# 結構：works 存每件作品共同的資料（名稱、擁有者、種類），再依種類到 work_cards、work_decks、canvas_nodes 存細節；deck_cards 記「哪副牌有哪張卡、幾張」。
"""Canvas, card and deck tables, the upgrade of older card tables, and the demo works."""
import sqlite3

from db import open_database

WORK_TABLES = '''
    CREATE TABLE IF NOT EXISTS works (
        id TEXT PRIMARY KEY,
        owner_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('canvas', 'card', 'deck')),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        game TEXT NOT NULL CHECK (game IN ('A', 'B', 'C')),
        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS works_visibility ON works(is_public, owner_key, game, kind);
    CREATE TABLE IF NOT EXISTS work_canvases (
        work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS canvas_nodes (
        id TEXT NOT NULL,
        work_id TEXT NOT NULL REFERENCES work_canvases(work_id) ON DELETE CASCADE,
        text TEXT NOT NULL CHECK (length(text) <= 500),
        x INTEGER NOT NULL CHECK (x >= 0),
        y INTEGER NOT NULL CHECK (y >= 0),
        type TEXT NOT NULL CHECK (type IN ('idea', 'note')),
        PRIMARY KEY (id, work_id)
    );
    CREATE TABLE IF NOT EXISTS canvas_edges (
        work_id TEXT NOT NULL REFERENCES work_canvases(work_id) ON DELETE CASCADE,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        CHECK (source_id <> target_id),
        PRIMARY KEY (work_id, source_id, target_id),
        FOREIGN KEY (source_id, work_id) REFERENCES canvas_nodes(id, work_id) ON DELETE CASCADE,
        FOREIGN KEY (target_id, work_id) REFERENCES canvas_nodes(id, work_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS work_cards (
        work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
        cost INTEGER NOT NULL CHECK (cost BETWEEN 0 AND 99),
        card_type TEXT NOT NULL CHECK (length(card_type) BETWEEN 1 AND 20),
        symbol TEXT NOT NULL CHECK (length(symbol) BETWEEN 1 AND 8),
        effect TEXT NOT NULL DEFAULT '' CHECK (length(effect) <= 500),
        attrs_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS work_decks (
        work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS deck_cards (
        deck_id TEXT NOT NULL REFERENCES work_decks(work_id) ON DELETE CASCADE,
        card_id TEXT NOT NULL REFERENCES work_cards(work_id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
        PRIMARY KEY (deck_id, card_id)
    );
'''
DEMO_STAMP = '2026-11-01T08:00:00.000000+00:00'
DEMO_WORKS = [
    ('demo-canvas-1', 'canvas', '浮空島世界觀企劃', 'C'),
    ('demo-card-c1', 'card', '星火法師', 'A'),
    ('demo-card-c2', 'card', '森林守護者', 'A'),
    ('demo-card-c3', 'card', '能量泉源', 'A'),
    ('demo-card-c4', 'card', '月光旅人', 'B'),
    ('demo-card-c5', 'card', '浮空之石', 'C'),
    ('demo-deck-d1', 'deck', '星火循環 · 控制流', 'A'),
    ('demo-deck-d2', 'deck', '月光下的冒險', 'B'),
]
DEMO_CARDS = {
    'demo-card-c1': (3, '角色', '✧'), 'demo-card-c2': (4, '角色', '♧'),
    'demo-card-c3': (1, '法術', '◈'), 'demo-card-c4': (2, '角色', '☾'),
    'demo-card-c5': (2, '道具', '◇'),
}
DEMO_NODES = [
    ('n1', '浮空島冒險\n探索失落的天空文明', 255, 155, 'idea'),
    ('n2', '世界觀\n漂浮島嶼與古代遺跡', 40, 45, 'idea'),
    ('n3', '核心玩法\n滑翔、探索與建造', 490, 65, 'idea'),
    ('n4', '下一步\n設計第一座島嶼！', 470, 280, 'note')
]
DEMO_EDGES = [('n1', 'n2'), ('n1', 'n3'), ('n1', 'n4')]
DEMO_DECK_CARDS = [
    ('demo-deck-d1', 'demo-card-c1', 3), ('demo-deck-d1', 'demo-card-c2', 2),
    ('demo-deck-d1', 'demo-card-c3', 4), ('demo-deck-d2', 'demo-card-c4', 3),
]


# 【說明】舊版的卡牌表沒有效果和屬性：建新表、搬資料、刪舊表、改名。
def migrate_card_table(database_path):
    """Older databases allowed only 角色/法術/道具 and had no effect or attributes: rebuild work_cards once.

    Foreign keys are switched off for the copy, so deck_cards rows (which point at work_cards) are kept.
    """
    connection = sqlite3.connect(database_path, timeout=10)
    try:
        schema = connection.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'work_cards'").fetchone()
        if not schema or 'attrs_json' in schema[0]:
            return
        connection.execute('PRAGMA foreign_keys = OFF')
        with connection:
            connection.execute('''CREATE TABLE work_cards_migrated (
                work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
                cost INTEGER NOT NULL CHECK (cost BETWEEN 0 AND 99),
                card_type TEXT NOT NULL CHECK (length(card_type) BETWEEN 1 AND 20),
                symbol TEXT NOT NULL CHECK (length(symbol) BETWEEN 1 AND 8),
                effect TEXT NOT NULL DEFAULT '' CHECK (length(effect) <= 500),
                attrs_json TEXT NOT NULL DEFAULT '[]'
            )''')
            connection.execute('''INSERT INTO work_cards_migrated (work_id, cost, card_type, symbol)
                SELECT work_id, cost, card_type, symbol FROM work_cards''')
            connection.execute('DROP TABLE work_cards')
            connection.execute('ALTER TABLE work_cards_migrated RENAME TO work_cards')
        problems = connection.execute('PRAGMA foreign_key_check').fetchall()
        if problems:
            raise RuntimeError(f'work_cards migration left {len(problems)} broken references')
    finally:
        connection.execute('PRAGMA foreign_keys = ON')
        connection.close()


# 【說明】放入示範作品，擁有者是 seed，任何人都不能修改。
def seed_demo_works(db):
    """Keep the original toolkit examples, now as read-only backend-owned public records."""
    for work_id, kind, name, game in DEMO_WORKS:
        db.execute('''INSERT OR IGNORE INTO works
            (id, owner_key, kind, name, game, is_public, created_at, updated_at)
            VALUES (?, 'seed', ?, ?, ?, 1, ?, ?)''', (work_id, kind, name, game, DEMO_STAMP, DEMO_STAMP))
        if kind == 'canvas':
            db.execute('INSERT OR IGNORE INTO work_canvases VALUES (?)', (work_id,))
        elif kind == 'card':
            db.execute('INSERT OR IGNORE INTO work_cards (work_id, cost, card_type, symbol) VALUES (?, ?, ?, ?)',
                       (work_id, *DEMO_CARDS[work_id]))
        else:
            db.execute('INSERT OR IGNORE INTO work_decks VALUES (?)', (work_id,))
    db.executemany('''INSERT OR IGNORE INTO canvas_nodes (id, work_id, text, x, y, type)
        VALUES (?, 'demo-canvas-1', ?, ?, ?, ?)''', DEMO_NODES)
    db.executemany("INSERT OR IGNORE INTO canvas_edges (work_id, source_id, target_id) VALUES ('demo-canvas-1', ?, ?)",
                   DEMO_EDGES)
    db.executemany('INSERT OR IGNORE INTO deck_cards VALUES (?, ?, ?)', DEMO_DECK_CARDS)


# 【說明】補上畫布的新欄位（畫布功能已停用，資料表留著）。
def upgrade_canvas_tables(db):
    """需求 24–26: node category, width, link, picture; edge labels. 需求 34: saved canvas versions."""
    for table, column, definition in (('canvas_nodes', 'category', "TEXT NOT NULL DEFAULT ''"),
                                      ('canvas_nodes', 'w', 'INTEGER'), ('canvas_nodes', 'link', "TEXT NOT NULL DEFAULT ''"),
                                      ('canvas_nodes', 'image', 'TEXT'), ('canvas_edges', 'label', "TEXT NOT NULL DEFAULT ''")):
        if column not in {row[1] for row in db.execute(f'PRAGMA table_info({table})')}:
            db.execute(f'ALTER TABLE {table} ADD COLUMN {column} {definition}')
    db.execute('''CREATE TABLE IF NOT EXISTS canvas_snapshots (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        data_json TEXT NOT NULL)''')


# 【說明】補上卡圖、關鍵字等欄位，並建立卡牌修改紀錄的表。
def upgrade_card_tables(db):
    """需求 74、85: card picture, keywords and relations; 需求 78、82: card history and deck versions."""
    card_columns = {row[1] for row in db.execute('PRAGMA table_info(work_cards)')}
    for column, definition in (('image', "TEXT NOT NULL DEFAULT ''"), ('keywords_json', "TEXT NOT NULL DEFAULT '[]'"),
                               ('relations_json', "TEXT NOT NULL DEFAULT '[]'")):
        if column not in card_columns:
            db.execute(f'ALTER TABLE work_cards ADD COLUMN {column} {definition}')
    db.executescript('''
        CREATE TABLE IF NOT EXISTS card_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
            changed_at TEXT NOT NULL,
            changes_json TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS card_history_by_card ON card_history(work_id, id);
        CREATE TABLE IF NOT EXISTS deck_versions (
            id TEXT PRIMARY KEY,
            work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL,
            cards_json TEXT NOT NULL
        );
    ''')


# 【說明】依照順序建表、升級、放示範資料；啟動時執行。
def init_work_database(database_path):
    """Create or upgrade every work table; safe to run on each start."""
    with open_database(database_path) as db:
        db.executescript(WORK_TABLES)
        work_columns = {row[1] for row in db.execute('PRAGMA table_info(works)')}
        if 'project_id' not in work_columns:
            db.execute('ALTER TABLE works ADD COLUMN project_id TEXT')
        db.execute('CREATE INDEX IF NOT EXISTS works_by_project ON works(owner_key, project_id)')
        upgrade_canvas_tables(db)
    migrate_card_table(database_path)
    with open_database(database_path) as db:
        upgrade_card_tables(db)
        seed_demo_works(db)
