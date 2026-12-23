# 【說明】project_tools_api.py：複製專案、建立範例專案、垃圾桶（查看、救回、永久刪除）。
"""Project tools: duplicate a project (需求 16) and the trash of deleted projects (需求 20).

A deleted project is kept for 30 days as a snapshot of all its rows (project_api.snapshot_project); it can
be restored with its tasks, GDD, playtests, dev log and attachments, or emptied for good.
"""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
import json
import sqlite3

from fastapi import APIRouter, HTTPException, Request

from auth_api import ApiProblem, FixedWindowRateLimiter
from project_api import MAX_PROJECTS
from project_store import TRASH_DAYS, info_of, purge_trash, restore_project, save_info, uploads_dir


# 【說明】現在的時間文字。
def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


# 範例專案「星砂航線」的全部內容：GDD、任務、卡牌、牌組。
SAMPLE = {
    'summary': '兩人對戰的航海卡牌遊戲：收集星砂、派出船隻，先抵達三座星港的人獲勝。這是範例專案，可以隨意修改或刪除。',
    'tagline': '在星砂之海上，搶先抵達三座星港。',
    'workspace': {
        'idea': '想做一款 25 分鐘內打完的雙人卡牌遊戲：每回合要在「收集資源」和「推進航線」之間取捨。',
        'gdd': {
            'premise': '兩位船長在星砂之海競速，先讓船隊抵達三座星港的人獲勝。',
            'world': '星砂是海面上會發光的砂，能讓船在夜裡航行。各大商會搶著把貨送到星港。',
            'gameplay': '## 一回合\n1. 抽 1 張牌\n2. 收集星砂：每座已到達的星港給 1 星砂\n3. 打出船隻或事件（支付星砂）\n4. 移動船隻，抵達星港就翻開它',
            'mechanics': '- 起手 5 張牌、2 星砂\n- **風暴**：對手移動時打出，讓一艘船停一回合\n- 手牌上限 7 張',
            'audience': '喜歡短局對戰、10 歲以上的玩家與家人。',
        },
        'sections': [{'id': 'section-faq', 'title': '常見問題', 'text': '**Q：風暴可以在自己的回合用嗎？**\nA：不行，只能在對手移動船隻時打出。'}],
        'order': [], 'hidden': [], 'section_status': {'premise': 'done', 'gameplay': 'done'},
        'glossary': [{'term': '星砂', 'definition': '遊戲的資源', 'avoid': ['金幣', '能量']}],
        'repository_url': '', 'branch': 'main',
    },
    'tasks': [
        ('列出起始牌組 20 張', 'done', None, ['規則'], ''),
        ('調整後手的起手星砂', 'doing', 2, ['平衡'], '第 1 輪試玩：後手前三回合幾乎只能抽牌。'),
        ('畫卡背草圖', 'todo', 5, ['美術'], ''),
        ('印第二版測試牌', 'todo', 7, ['印刷'], ''),
        ('寫「風暴」的時機說明', 'todo', None, ['規則'], ''),
    ],
    'cards': [
        ('小帆船', 1, '船隻', '⛵', '移動 1 格。', ['航行']),
        ('星砂商船', 2, '船隻', '🚢', '抵達星港時，多拿 1 星砂。', ['航行', '貿易']),
        ('風暴', 2, '事件', '🌀', '對手移動船隻時打出：那艘船這回合不能移動。', ['瞬間']),
        ('燈塔指引', 1, '事件', '🗼', '下一艘船多移動 1 格。', []),
        ('星港契約', 3, '資源', '📜', '每回合開始多拿 1 星砂。', ['貿易']),
    ],
    'deck': [('小帆船', 6), ('星砂商船', 4), ('風暴', 3), ('燈塔指引', 4), ('星港契約', 3)],
    'nodes': [
        ('s1', '收集星砂', 40, 60, 'idea', 'mechanic'), ('s2', '打出船隻', 300, 60, 'idea', 'mechanic'),
        ('s3', '抵達星港', 300, 240, 'idea', 'mechanic'), ('s4', '星港給更多星砂', 40, 240, 'idea', 'mechanic'),
        ('s5', '後手會不會太吃虧？', 560, 150, 'note', 'question'),
    ],
    'edges': [('s1', 's2', '支付'), ('s2', 's3', '移動'), ('s3', 's4', '翻開'), ('s4', 's1', '下一回合'), ('s3', 's5', '')],
}


# 【說明】組裝這個檔案的 API。
def create_project_tools_router(database_path: Path, auth) -> APIRouter:
    database_path = Path(database_path)
    uploads = uploads_dir(database_path)
    rate_limiter = FixedWindowRateLimiter()
    router = APIRouter(tags=['Project tools'])

    # 【說明】開資料庫；中途出錯會整批取消。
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

    # 【說明】修改前的檢查：登入、CSRF、每分鐘最多 30 次。
    def writer(request):
        key = auth.owner_key(auth.require_session(request, csrf=True).user_id)
        retry_after = rate_limiter.retry_after(request, f'project-tools:{key}', limit=30)
        if retry_after is not None:
            raise ApiProblem(429, '操作過於頻繁，請稍後再試。', 'rate_limited', {'Retry-After': str(retry_after)})
        return key

    # 【說明】專案數到上限就回 409，不能再新增。
    def room_for_one(db, key):
        if db.execute('SELECT COUNT(*) FROM projects WHERE owner_key = ?', (key,)).fetchone()[0] >= MAX_PROJECTS:
            raise HTTPException(409, f'每個帳號最多 {MAX_PROJECTS} 個專案，請先刪除不需要的專案。')

    # 【說明】POST duplicate：複製專案。GDD、任務、卡牌都複製，任務全部回到「待辦」。
    @router.post('/api/projects/{project_id}/duplicate', status_code=201)
    def duplicate(project_id: str, request: Request):
        """A private copy for a v2 or another direction: GDD, tasks (as to-do), facts and the project's works."""
        key = writer(request)
        stamp = now_iso()
        with database() as db:
            source = db.execute('SELECT * FROM projects WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
            if not source:
                raise HTTPException(404, '找不到你的這個專案，請重新載入。')
            room_for_one(db, key)
            new_id = str(uuid4())
            name = f"{source['name'][:55]}（副本）"
            db.execute('''INSERT INTO projects (id, name, genre, stage, summary, owner_key, created_at, updated_at)
                VALUES (?, ?, ?, 'idea', ?, ?, ?, ?)''', (new_id, name, source['genre'], source['summary'], key, stamp, stamp))
            db.execute('''INSERT INTO project_publications (project_id, is_public, listed, tagline, updated_at)
                VALUES (?, 0, 0, '', ?)''', (new_id, stamp))
            facts = info_of(db, project_id)
            save_info(db, new_id, {**facts, 'archived': False, 'cover_file_id': None})
            workspace = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ?', (project_id,)).fetchone()
            if workspace:
                db.execute('INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at) VALUES (?, ?, ?, ?)',
                           (new_id, key, workspace['data_json'], stamp))
            # mapping 記住「舊作品編號 → 新作品編號」，任務裡的引用才能改指到新的。
            mapping = copy_works(db, key, project_id, new_id, stamp)
            task_columns = [row[1] for row in db.execute('PRAGMA table_info(project_tasks)')]
            for task in db.execute('SELECT * FROM project_tasks WHERE project_id = ?', (project_id,)).fetchall():
                row = {name: task[name] for name in task_columns}
                row.update(project_id=new_id, id=uuid4().hex, status='todo', created_at=stamp, updated_at=stamp,
                           playtest_id=None, playtest_decision='')
                refs = json.loads(row['refs_json'] or '[]')
                for ref in refs:
                    if ref.get('work_id') in mapping:
                        ref['work_id'] = mapping[ref['work_id']]
                row['refs_json'] = json.dumps(refs, ensure_ascii=False)
                names = list(row)
                db.execute(f'INSERT INTO project_tasks ({", ".join(names)}) VALUES ({", ".join("?" for _ in names)})',
                           [row[name] for name in names])
        return {'id': new_id, 'name': name}

    # 【說明】複製卡牌、畫布、牌組。卡牌先複製，牌組才能指到新的卡牌。
    def copy_works(db, key, project_id, new_id, stamp):
        mapping = {}
        works = db.execute('''SELECT * FROM works WHERE owner_key = ? AND project_id = ?
            ORDER BY CASE kind WHEN 'card' THEN 0 WHEN 'canvas' THEN 1 ELSE 2 END''', (key, project_id)).fetchall()
        for work in works:
            copy_id = str(uuid4())
            mapping[work['id']] = copy_id
            db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)''', (copy_id, key, work['kind'], work['name'], work['game'], stamp, stamp, new_id))
            if work['kind'] == 'card':
                card_columns = [row[1] for row in db.execute('PRAGMA table_info(work_cards)') if row[1] not in ('work_id', 'relations_json')]
                db.execute(f'''INSERT INTO work_cards (work_id, {", ".join(card_columns)})
                    SELECT ?, {", ".join(card_columns)} FROM work_cards WHERE work_id = ?''', (copy_id, work['id']))
            elif work['kind'] == 'canvas':
                db.execute('INSERT INTO work_canvases (work_id) VALUES (?)', (copy_id,))
                node_columns = [row[1] for row in db.execute('PRAGMA table_info(canvas_nodes)') if row[1] != 'work_id']
                db.execute(f'''INSERT INTO canvas_nodes (work_id, {", ".join(node_columns)})
                    SELECT ?, {", ".join(node_columns)} FROM canvas_nodes WHERE work_id = ?''', (copy_id, work['id']))
                edge_columns = [row[1] for row in db.execute('PRAGMA table_info(canvas_edges)') if row[1] != 'work_id']
                db.execute(f'''INSERT INTO canvas_edges (work_id, {", ".join(edge_columns)})
                    SELECT ?, {", ".join(edge_columns)} FROM canvas_edges WHERE work_id = ?''', (copy_id, work['id']))
            else:
                db.execute('INSERT INTO work_decks (work_id) VALUES (?)', (copy_id,))
                for line in db.execute('SELECT card_id, quantity FROM deck_cards WHERE deck_id = ?', (work['id'],)).fetchall():
                    card = mapping.get(line['card_id'], line['card_id'])
                    db.execute('INSERT OR IGNORE INTO deck_cards (deck_id, card_id, quantity) VALUES (?, ?, ?)',
                               (copy_id, card, line['quantity']))
        return mapping

    # 【說明】POST api/projects/sample：建立一個內容完整的範例專案。
    @router.post('/api/projects/sample', status_code=201)
    def sample(request: Request):
        """需求 2: a full example project of your own (星砂航線) — GDD, tasks, a canvas, cards and a deck, a playtest —
        to learn from by changing it."""
        key = writer(request)
        stamp = now_iso()
        today = datetime.now(timezone.utc).date()
        with database() as db:
            room_for_one(db, key)
            project_id = str(uuid4())
            db.execute('''INSERT INTO projects (id, name, genre, stage, summary, owner_key, created_at, updated_at)
                VALUES (?, ?, 'card', 'prototype', ?, ?, ?, ?)''', (project_id, '星砂航線（範例）', SAMPLE['summary'], key, stamp, stamp))
            db.execute('''INSERT INTO project_publications (project_id, is_public, listed, tagline, updated_at)
                VALUES (?, 0, 0, ?, ?)''', (project_id, SAMPLE['tagline'], stamp))
            save_info(db, project_id, {**info_of(db, project_id), 'tags': ['範例', '雙人對戰'], 'players_min': 2, 'players_max': 2,
                                       'play_minutes': 25, 'age_min': 10, 'platform': '實體卡牌'})
            db.execute('INSERT INTO project_workspaces (project_id, owner_key, data_json, updated_at) VALUES (?, ?, ?, ?)',
                       (project_id, key, json.dumps(SAMPLE['workspace'], ensure_ascii=False), stamp))
            # 依照上面的 SAMPLE 一項一項寫進資料庫。
            for index, (title, status, days, labels, description) in enumerate(SAMPLE['tasks']):
                db.execute('''INSERT INTO project_tasks (project_id, id, title, status, stage, due_date, description, links_json,
                        playtest_id, created_at, updated_at, labels_json) VALUES (?, ?, ?, ?, 'prototype', ?, ?, '[]', NULL, ?, ?, ?)''',
                           (project_id, uuid4().hex[:16], title, status, (today + timedelta(days=days)).isoformat() if days is not None else None,
                            description, stamp, stamp, json.dumps(labels, ensure_ascii=False)))
            card_ids = {}
            for name, cost, card_type, symbol, effect, keywords in SAMPLE['cards']:
                work_id = str(uuid4())
                card_ids[name] = work_id
                db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                    VALUES (?, ?, 'card', ?, 'A', 0, ?, ?, ?)''', (work_id, key, name, stamp, stamp, project_id))
                db.execute('''INSERT INTO work_cards (work_id, cost, card_type, symbol, effect, attrs_json, keywords_json)
                    VALUES (?, ?, ?, ?, ?, '[]', ?)''', (work_id, cost, card_type, symbol, effect, json.dumps(keywords, ensure_ascii=False)))
            deck_id = str(uuid4())
            db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                VALUES (?, ?, 'deck', '起始牌組 v0.2', 'A', 0, ?, ?, ?)''', (deck_id, key, stamp, stamp, project_id))
            db.execute('INSERT INTO work_decks (work_id) VALUES (?)', (deck_id,))
            for name, quantity in SAMPLE['deck']:
                db.execute('INSERT INTO deck_cards (deck_id, card_id, quantity) VALUES (?, ?, ?)', (deck_id, card_ids[name], quantity))
            canvas_id = str(uuid4())
            db.execute('''INSERT INTO works (id, owner_key, kind, name, game, is_public, created_at, updated_at, project_id)
                VALUES (?, ?, 'canvas', '核心循環', 'A', 0, ?, ?, ?)''', (canvas_id, key, stamp, stamp, project_id))
            db.execute('INSERT INTO work_canvases (work_id) VALUES (?)', (canvas_id,))
            for node_id, text, x, y, kind, category in SAMPLE['nodes']:
                db.execute('''INSERT INTO canvas_nodes (id, work_id, text, x, y, type, category, w, link, image)
                    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '', '')''', (node_id, canvas_id, text, x, y, kind, category))
            for source, target, label in SAMPLE['edges']:
                db.execute('INSERT INTO canvas_edges (work_id, source_id, target_id, label) VALUES (?, ?, ?, ?)', (canvas_id, source, target, label))
            db.execute('''INSERT INTO project_playtests (id, project_id, played_on, players, minutes, version, result, notes, decisions,
                    created_at, updated_at) VALUES (?, ?, ?, 2, 32, '規則 v0.2', '先手勝；後手第 3 回合就落後', ?, ?, ?, ?)''',
                       (uuid4().hex, project_id, (today - timedelta(days=3)).isoformat(),
                        '後手玩家起手星砂不夠，前三回合幾乎只能抽牌。「風暴」出現時大家都會問能不能拿來擋。',
                        '後手起手多 1 星砂\n寫清楚「風暴」的時機', stamp, stamp))
            try:
                db.execute('''INSERT INTO project_milestones (id, project_id, name, due_date, done_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)''',
                           (uuid4().hex, project_id, '第二輪盲測', (today + timedelta(days=14)).isoformat(), stamp))
            except sqlite3.OperationalError:
                pass   # the progress tables appear with the first use of progress_api
        return {'id': project_id, 'name': '星砂航線（範例）'}

    # 【說明】GET api/project-trash：垃圾桶清單。順便把超過 30 天的永久刪除。
    @router.get('/api/project-trash')
    def list_trash(request: Request):
        key = auth.owner_key(auth.require_session(request).user_id)
        with database() as db:
            purge_trash(db, uploads)
            rows = db.execute('SELECT id, name, deleted_at FROM project_trash WHERE owner_key = ? ORDER BY deleted_at DESC',
                              (key,)).fetchall()
        items = []
        for row in rows:
            until = datetime.fromisoformat(row['deleted_at']) + timedelta(days=TRASH_DAYS)
            items.append({**dict(row), 'purge_on': until.date().isoformat()})
        return {'items': items, 'days': TRASH_DAYS}

    # 【說明】POST restore：把專案從垃圾桶救回來。
    @router.post('/api/project-trash/{project_id}/restore')
    def restore(project_id: str, request: Request):
        key = writer(request)
        with database() as db:
            row = db.execute('SELECT data_json FROM project_trash WHERE id = ? AND owner_key = ?', (project_id, key)).fetchone()
            if not row:
                raise HTTPException(404, '垃圾桶裡沒有這個專案。')
            if db.execute('SELECT 1 FROM projects WHERE id = ?', (project_id,)).fetchone():
                raise HTTPException(409, '這個專案已經在你的專案清單裡。')
            room_for_one(db, key)
            restore_project(db, json.loads(row['data_json']), key)
            db.execute('DELETE FROM project_trash WHERE id = ?', (project_id,))
        return {'id': project_id, 'restored': True}

    # 【說明】DELETE：永久刪除，無法再救回。
    @router.delete('/api/project-trash/{project_id}')
    def purge(project_id: str, request: Request):
        key = writer(request)
        with database() as db:
            if not purge_trash(db, uploads, 'id = ? AND owner_key = ?', (project_id, key)):
                raise HTTPException(404, '垃圾桶裡沒有這個專案。')
        return {'id': project_id, 'purged': True}

    return router
