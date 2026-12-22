"""Design projects: login + CSRF for writes, owner-only edits, private summaries and projects, W07 counts."""
from contextlib import closing
from datetime import datetime
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from auth_api import AuthService, AuthSettings
from project_api import MAX_PROJECTS
from server import create_app

LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}


class ProjectAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'projects.sqlite3'
        self.app = create_app(self.db, settings=AuthSettings())
        self.client = TestClient(self.app, base_url='https://testserver')

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def login(self, client=None):
        response = (client or self.client).post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return {'X-CSRF-Token': response.json()['csrf_token']}

    def create(self, headers, client=None, **fields):
        return (client or self.client).post('/api/projects', json={'name': '星海卡牌', 'genre': 'card', **fields}, headers=headers)

    def counts(self):
        return [item['n'] for item in self.client.get('/api/root').json()['items']]

    def scalar(self, sql, parameters=()):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql, parameters).fetchone()[0]

    def test_writes_need_login_csrf_token_and_same_origin(self):
        anonymous = self.create({})
        self.assertEqual((anonymous.status_code, anonymous.json()['code']), (401, 'login_required'))
        for path in ('/api/member/menu', '/api/member/projects'):
            self.assertEqual(self.client.get(path).status_code, 401)
        csrf = self.login()
        blocked = self.create({})
        self.assertEqual((blocked.status_code, blocked.json()['code']), (403, 'csrf'))
        cross_site = self.create({**csrf, 'Origin': 'https://evil.example'})
        self.assertEqual((cross_site.status_code, cross_site.json()['code']), (403, 'origin'))
        self.assertEqual(self.create(csrf).status_code, 201)

    def test_project_writes_are_rate_limited(self):
        csrf = self.login()
        project = self.create(csrf).json()
        path = f"/api/projects/{project['id']}"
        for attempt in range(60):
            response = self.client.patch(path, headers=csrf, json={'name': f'限流測試 {attempt}'})
            if attempt < 59:
                self.assertEqual(response.status_code, 200, response.text)
            else:
                self.assertEqual(response.status_code, 429, response.text)
                self.assertEqual(response.json()['detail'], '操作過於頻繁，請稍後再試。')
                self.assertEqual(response.json()['code'], 'rate_limited')
                self.assertGreaterEqual(int(response.headers['Retry-After']), 1)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_create_patch_delete_update_menu_and_overview(self):
        csrf = self.login()
        self.assertEqual(self.counts(), [6, 3, 2, 1])
        created = self.create(csrf, name='  午後實驗室  ', genre='board', summary='第一行\n第二行')
        self.assertEqual(created.status_code, 201)
        project = created.json()
        self.assertEqual((project['name'], project['stage'], project['summary']), ('午後實驗室', 'idea', '第一行\n第二行'))
        self.assertNotIn('owner_key', created.text)
        self.assertEqual((project['is_public'], project['tagline']), (False, ''))
        self.assertEqual(self.counts(), [6, 3, 2, 1])  # projects start private
        menu = self.client.get('/api/member/menu').json()['items']
        self.assertEqual([(item['cid'], item['n']) for item in menu], [('my-projects', 1), ('account', None)])

        # PATCH changes only the fields it sends and moves updated_at forward.
        patched = self.client.patch(f"/api/projects/{project['id']}",
                                    json={'stage': 'playtest', 'updated_at': project['updated_at']}, headers=csrf)
        self.assertEqual(patched.status_code, 200)
        self.assertEqual((patched.json()['stage'], patched.json()['name'], patched.json()['genre']), ('playtest', '午後實驗室', 'board'))
        self.assertGreaterEqual(datetime.fromisoformat(patched.json()['updated_at']), datetime.fromisoformat(project['updated_at']))
        moved = self.client.patch(f"/api/projects/{project['id']}", json={'genre': 'video'}, headers=csrf).json()
        self.assertEqual(moved['genre'], 'video')
        # Publishing changes visibility only: the project's edit version (updated_at) stays the same.
        published = self.client.patch(f"/api/projects/{project['id']}", headers=csrf,
                                      json={'is_public': True, 'tagline': '  午後的合作解謎  '}).json()
        self.assertEqual((published['is_public'], published['tagline'], published['updated_at']),
                         (True, '午後的合作解謎', moved['updated_at']))
        # A demo identity's public project is unlisted: it stays off the shared overview.
        self.assertEqual(self.counts(), [6, 3, 2, 1])
        self.assertNotIn('午後實驗室', self.client.get('/api/root/co/1').text)
        mine = self.client.get('/api/member/projects').json()['items']
        self.assertEqual([(item['name'], item['is_public'], item['tagline']) for item in mine],
                         [('午後實驗室', True, '午後的合作解謎')])

        workspace_path = f"/api/projects/{project['id']}/workspace"
        empty_workspace = self.client.get(workspace_path).json()
        self.assertEqual(self.client.put(workspace_path, json={'idea': '待刪除', 'updated_at': empty_workspace['updated_at']},
                                         headers=csrf).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/projects/{project['id']}").status_code, 403)
        deleted = self.client.delete(f"/api/projects/{project['id']}", headers=csrf)
        self.assertEqual(deleted.json(), {'id': project['id'], 'deleted': True, 'in_trash': True, 'trash_days': 30})
        self.assertEqual(self.scalar('SELECT COUNT(*) FROM project_workspaces WHERE project_id = ?', (project['id'],)), 0)
        self.assertEqual(self.scalar('SELECT COUNT(*) FROM project_publications WHERE project_id = ?', (project['id'],)), 0)
        self.assertEqual(self.client.delete(f"/api/projects/{project['id']}", headers=csrf).status_code, 404)
        self.assertEqual(self.counts(), [6, 3, 2, 1])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_only_the_owner_can_change_a_project_and_the_summary_stays_private(self):
        alice = self.login()
        project = self.create(alice, summary='只有我看得到的設計筆記').json()
        with TestClient(self.app, base_url='https://testserver') as other:
            bob = self.login(other)
            # Someone else's project looks exactly like a missing one.
            self.assertEqual(other.patch(f"/api/projects/{project['id']}", json={'name': '偷改'}, headers=bob).status_code, 404)
            self.assertEqual(other.patch(f"/api/projects/{project['id']}", json={'is_public': True}, headers=bob).status_code, 404)
            self.assertEqual(other.delete(f"/api/projects/{project['id']}", headers=bob).status_code, 404)
            self.assertEqual(other.get('/api/member/projects').json()['items'], [])
        self.assertEqual(self.client.patch('/api/projects/demo-1', json={'name': 'x'}, headers=alice).status_code, 404)
        public = self.client.get('/api/root/co/1').text
        self.assertNotIn(project['name'], public)  # private until the owner publishes it
        self.assertNotIn('只有我看得到的設計筆記', public)
        self.assertNotIn('owner', public)
        self.assertEqual(self.scalar('SELECT name FROM projects WHERE id = ?', (project['id'],)), '星海卡牌')

    def test_workspace_is_private_persistent_and_csrf_protected(self):
        csrf = self.login()
        project_id = self.create(csrf).json()['id']
        path = f'/api/projects/{project_id}/workspace'
        with TestClient(self.app, base_url='https://testserver') as anonymous:
            self.assertEqual(anonymous.get(path).status_code, 401)
        workspace = {
            'idea': '玩家在月面城市競逐有限資源。',
            'gdd': {'premise': '月面城市的生存競賽', 'world': '月球殖民地', 'gameplay': '輪流配置工人',
                    'mechanics': '能源與氧氣管理', 'audience': '喜歡策略遊戲的玩家'},
            'tasks': [{'id': 'task-1', 'title': '設計第一個關卡', 'status': 'doing'}],
            'repository_url': 'https://github.com/example/moon-game',
            'branch': 'main'
        }
        workspace['updated_at'] = self.client.get(path).json()['updated_at']
        self.assertEqual(self.client.put(path, json=workspace).status_code, 403)
        saved = self.client.put(path, json=workspace, headers=csrf)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['idea'], workspace['idea'])
        stored_tasks = self.client.get(path).json()['tasks']
        self.assertEqual((stored_tasks[0]['id'], stored_tasks[0]['title'], stored_tasks[0]['status']),
                         (workspace['tasks'][0]['id'], workspace['tasks'][0]['title'], workspace['tasks'][0]['status']))
        self.assertEqual(stored_tasks[0]['stage'], 'idea')
        self.assertIsNone(stored_tasks[0]['due_date'])
        self.assertIsNotNone(self.client.get(path).json()['updated_at'])
        stale = self.client.put(path, json=workspace, headers=csrf)
        self.assertEqual(stale.status_code, 409)
        workspace['updated_at'] = self.client.get(path).json()['updated_at']

        with TestClient(self.app, base_url='https://testserver') as other:
            bob = self.login(other)
            self.assertEqual(other.get(path).status_code, 404)
            self.assertEqual(other.put(path, json=workspace, headers=bob).status_code, 404)

        invalid = {**workspace, 'repository_url': 'javascript:alert(1)'}
        self.assertEqual(self.client.put(path, json=invalid, headers=csrf).status_code, 422)
        invalid = {**workspace, 'tasks': [{'id': 'task-2', 'title': 'bad', 'status': 'blocked'}]}
        self.assertEqual(self.client.put(path, json=invalid, headers=csrf).status_code, 422)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_stages_switch_freely_with_history_and_stage_aware_tasks(self):
        csrf = self.login()
        project = self.create(csrf).json()
        base = f"/api/projects/{project['id']}"
        workflow = self.client.get(f'{base}/workflow').json()
        self.assertEqual(set(workflow), {'stage', 'updated_at', 'history'})  # completion criteria were removed
        self.assertIn(self.client.put(f'{base}/criteria/idea', headers=csrf,
                                      json={'items': [], 'updated_at': workflow['updated_at']}).status_code, (404, 405))
        # Criteria rows left by the old version no longer block a switch, and no reason is needed.
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("INSERT INTO project_stage_criteria VALUES (?, 'idea', 0, '舊的未完成準則', 0)", (project['id'],))
            db.commit()
        moved = self.client.patch(f'{base}/stage', headers=csrf,
                                  json={'stage': 'production', 'updated_at': workflow['updated_at']})
        self.assertEqual(moved.status_code, 200, moved.text)
        self.assertEqual(moved.json()['stage'], 'production')
        stale_stage = self.client.patch(f'{base}/stage', headers=csrf,
                                        json={'stage': 'idea', 'updated_at': workflow['updated_at']})
        self.assertEqual(stale_stage.status_code, 409)  # the optimistic-lock version check stays
        back = self.client.patch(f'{base}/stage', headers=csrf,
                                 json={'stage': 'prototype', 'updated_at': moved.json()['updated_at']})
        self.assertEqual(back.status_code, 200, back.text)
        history = self.client.get(f'{base}/workflow').json()['history']
        self.assertEqual([(entry['from_stage'], entry['to_stage']) for entry in history],
                         [('production', 'prototype'), ('idea', 'production')])
        # The studio's edit form switches stages the same way, without a reason.
        edited = self.client.patch(base, headers=csrf, json={'stage': 'playtest', 'updated_at': back.json()['updated_at']})
        self.assertEqual(edited.status_code, 200, edited.text)
        version = edited.json()['updated_at']

        task = self.client.post(f'{base}/tasks', headers=csrf, json={
            'id': 'task-1', 'title': '試玩原型', 'stage': 'prototype',
            'due_date': '2027-01-15', 'updated_at': version
        })
        self.assertEqual(task.status_code, 201, task.text)
        self.assertEqual((task.json()['task']['stage'], task.json()['task']['due_date']),
                         ('prototype', '2027-01-15'))
        stale = self.client.post(f'{base}/tasks', headers=csrf, json={
            'id': 'task-2', 'title': '過期資料', 'updated_at': version
        })
        self.assertEqual(stale.status_code, 409)
        updated = self.client.patch(f'{base}/tasks/task-1', headers=csrf, json={
            'status': 'done', 'due_date': None, 'updated_at': task.json()['updated_at']
        })
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()['task']['status'], updated.json()['task']['due_date']), ('done', None))
        deleted = self.client.request('DELETE', f'{base}/tasks/task-1', headers=csrf,
                                      json={'updated_at': updated.json()['updated_at']})
        self.assertEqual(deleted.json()['deleted'], True)
        self.assertEqual(self.client.get(f'{base}/tasks').json()['items'], [])

    def test_existing_database_migrates_stage_constraint_and_json_tasks(self):
        legacy_db = Path(self.tmp.name) / 'legacy.sqlite3'
        stamp = '2026-01-01T00:00:00.000000+00:00'
        with closing(sqlite3.connect(legacy_db)) as db:
            db.executescript('''
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, genre TEXT NOT NULL,
                    stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'done')),
                    summary TEXT NOT NULL DEFAULT '', owner_key TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE INDEX projects_by_owner ON projects(owner_key);
                CREATE TABLE project_workspaces (
                    project_id TEXT PRIMARY KEY, owner_key TEXT NOT NULL,
                    data_json TEXT NOT NULL, updated_at TEXT NOT NULL
                );
            ''')
            db.execute('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                       ('legacy-project', '舊專案', 'card', 'idea', '', 'owner', stamp, stamp))
            db.execute('INSERT INTO project_workspaces VALUES (?, ?, ?, ?)', (
                'legacy-project', 'owner',
                '{"idea":"舊想法","gdd":{},"tasks":[{"id":"legacy-task","title":"舊待辦","status":"doing"}],"repository_url":"","branch":"main"}',
                stamp
            ))
            db.commit()

        app = create_app(legacy_db, settings=AuthSettings())
        with closing(sqlite3.connect(legacy_db)) as db:
            db.execute("UPDATE projects SET stage = 'production' WHERE id = 'legacy-project'")
            migrated = db.execute('SELECT title, status, stage FROM project_tasks WHERE id = ?',
                                  ('legacy-task',)).fetchone()
            workspace_data = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ?',
                                        ('legacy-project',)).fetchone()[0]
            db.commit()
        self.assertEqual(migrated, ('舊待辦', 'doing', 'idea'))
        self.assertNotIn('"tasks"', workspace_data)

    def test_validation_errors_name_the_fields_without_echoing_input(self):
        csrf = self.login()
        bad = self.client.post('/api/projects', headers=csrf, json={
            'name': '   ', 'genre': 'chess', 'stage': 'someday', 'summary': 'x' * 301})
        self.assertEqual(bad.status_code, 422)
        self.assertEqual(set(bad.json()['errors']), {'name', 'genre', 'stage', 'summary'})
        self.assertNotIn('someday', bad.text)
        self.assertNotIn('"input"', bad.text)
        for name in ('a' * 61, 'line\nbreak', 'tab\there'):
            with self.subTest(name=name):
                response = self.client.post('/api/projects', headers=csrf, json={'name': name, 'genre': 'card'})
                self.assertIn('name', response.json()['errors'])
        self.assertIn('summary', self.create(csrf, summary='bell\x07').json()['errors'])
        for tagline in ('x' * 81, '兩行\n介紹'):
            with self.subTest(tagline=tagline):
                self.assertIn('tagline', self.create(csrf, tagline=tagline).json()['errors'])
        self.assertEqual(self.create(csrf, owner_key='seed').status_code, 422)  # extra fields are refused
        project = self.create(csrf).json()
        for body in ({}, {'name': None}, {'stage': 'later'}, {'name': ''}, {'is_public': None}, {'tagline': None}):
            with self.subTest(body=body):
                self.assertEqual(self.client.patch(f"/api/projects/{project['id']}", json=body, headers=csrf).status_code, 422)

    def test_each_account_has_a_project_limit(self):
        csrf = self.login()
        owner = AuthService.owner_key(self.scalar('SELECT id FROM users'))
        stamp = '2026-01-01T00:00:00.000000+00:00'
        with closing(sqlite3.connect(self.db)) as db:
            db.executemany('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
                (f'bulk-{n}', f'專案 {n}', 'card', 'idea', '', owner, stamp, stamp) for n in range(MAX_PROJECTS)])
            db.commit()
        refused = self.create(csrf)
        self.assertEqual(refused.status_code, 409)
        self.assertIn(str(MAX_PROJECTS), refused.json()['detail'])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_demo_projects_end_with_the_demo_identity(self):
        csrf = self.login()
        project = self.create(csrf, name='登出就消失', is_public=True).json()
        self.assertTrue(project['is_public'])
        self.assertEqual(self.counts()[0], 6)  # demo identities are never listed on the overview
        published = 'SELECT COUNT(*) FROM project_publications WHERE project_id = ?'
        self.assertEqual(self.scalar(published, (project['id'],)), 1)
        self.assertEqual(self.client.post('/api/auth/logout', headers=csrf).status_code, 200)
        self.assertEqual(self.scalar(published, (project['id'],)), 0)
        self.assertEqual(self.counts()[0], 6)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM projects WHERE name = '登出就消失'"), 0)
        csrf = self.login()
        self.create(csrf, name='逾時也消失')
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00+00:00'")
            db.commit()
        # The next login runs the cleanup: the expired demo identity and its project are removed.
        with TestClient(self.app, base_url='https://testserver') as other:
            self.login(other)
        self.assertEqual(self.scalar("SELECT COUNT(*) FROM projects WHERE name = '逾時也消失'"), 0)
        self.assertEqual(self.counts()[0], 6)


if __name__ == '__main__':
    unittest.main()
