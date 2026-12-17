"""Task details and attachments, playtests, works that belong to projects, card details, and project export."""
from contextlib import closing
from io import BytesIO
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from auth_api import AuthSettings
from server import create_app

LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}
PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 64
PDF = b'%PDF-1.4\n%test\n'


class ProjectExtrasTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'extras.sqlite3'
        self.app = create_app(self.db, settings=AuthSettings())
        self.client = TestClient(self.app, base_url='https://testserver')
        self.headers = self.login(self.client)

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def login(self, client):
        response = client.post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return {'X-CSRF-Token': response.json()['csrf_token']}

    def project(self, client=None, headers=None, name='月面城市'):
        client, headers = client or self.client, headers or self.headers
        created = client.post('/api/projects', headers=headers, json={'name': name, 'genre': 'card'})
        self.assertEqual(created.status_code, 201, created.text)
        return created.json()

    def version(self, project_id):
        return self.client.get(f'/api/projects/{project_id}/workflow').json()['updated_at']

    def add_task(self, project_id, task_id='t1', **values):
        response = self.client.post(f'/api/projects/{project_id}/tasks', headers=self.headers, json={
            'id': task_id, 'title': '畫卡面草圖', 'updated_at': self.version(project_id), **values})
        return response

    def upload(self, project_id, data, task='t1', name='草圖.png', client=None, headers=None):
        client, headers = client or self.client, headers or self.headers
        return client.post(f'/api/projects/{project_id}/files', params={'task': task, 'name': name},
                           headers={**headers, 'Content-Type': 'application/octet-stream'}, content=data)

    def test_task_description_and_links(self):
        project = self.project()
        created = self.add_task(project['id'], description='第一行\n第二行',
                                links=[{'title': '參考規則', 'url': 'https://example.com/rules'}])
        self.assertEqual(created.status_code, 201, created.text)
        task = created.json()['task']
        self.assertEqual(task['description'], '第一行\n第二行')
        self.assertEqual(task['links'], [{'title': '參考規則', 'url': 'https://example.com/rules'}])
        self.assertEqual(task['attachments'], [])
        for bad in ('javascript:alert(1)', 'ftp://example.com/x', 'https://user:pw@example.com/'):
            response = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                         json={'links': [{'url': bad}], 'updated_at': created.json()['updated_at']})
            self.assertEqual(response.status_code, 422, bad)
            self.assertIn('links', response.json()['errors'])
        updated = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers, json={
            'description': '改過的描述', 'links': [], 'updated_at': created.json()['updated_at']})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()['task']['description'], updated.json()['task']['links']), ('改過的描述', []))
        listed = self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]
        self.assertEqual(listed['description'], '改過的描述')
        too_long = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                     json={'description': 'x' * 2001, 'updated_at': updated.json()['updated_at']})
        self.assertEqual(too_long.status_code, 422)

    def test_attachments_are_private_typed_and_survive_an_undo(self):
        project = self.project()
        self.assertEqual(self.add_task(project['id']).status_code, 201)
        picture = self.upload(project['id'], PNG)
        self.assertEqual(picture.status_code, 201, picture.text)
        self.assertEqual((picture.json()['mime'], picture.json()['name'], picture.json()['task_id']),
                         ('image/png', '草圖.png', 't1'))
        document = self.upload(project['id'], PDF, name='規則草稿.txt')
        self.assertEqual((document.json()['mime'], document.json()['name']), ('application/pdf', '規則草稿.pdf'))
        for refused in (b'<svg xmlns="http://www.w3.org/2000/svg"></svg>', b'<html><script>alert(1)</script>', b'hello'):
            self.assertEqual(self.upload(project['id'], refused).status_code, 415)
        self.assertEqual(self.upload(project['id'], PNG + b'\x00' * (5 * 1024 * 1024)).status_code, 413)
        self.assertEqual(self.upload(project['id'], PNG, task='missing').status_code, 404)
        no_csrf = self.client.post(f"/api/projects/{project['id']}/files", params={'task': 't1'}, content=PNG)
        self.assertEqual(no_csrf.status_code, 403)

        served = self.client.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}")
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served.content, PNG)
        self.assertEqual(served.headers['content-type'], 'image/png')
        self.assertIn('sandbox', served.headers['content-security-policy'])
        self.assertTrue(served.headers['content-disposition'].startswith('inline'))
        pdf = self.client.get(f"/api/projects/{project['id']}/files/{document.json()['id']}")
        self.assertTrue(pdf.headers['content-disposition'].startswith('attachment'))

        task = self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]
        self.assertEqual([item['name'] for item in task['attachments']], ['草圖.png', '規則草稿.pdf'])

        with TestClient(self.app, base_url='https://testserver') as other:
            other_headers = self.login(other)
            self.assertEqual(other.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}").status_code, 404)
            self.assertEqual(self.upload(project['id'], PNG, client=other, headers=other_headers).status_code, 404)

        # Deleting the task keeps its files, so 「復原」 (the same id) brings the pictures back.
        deleted = self.client.request('DELETE', f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                      json={'updated_at': self.version(project['id'])})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.add_task(project['id']).json()['task']['attachments'][0]['name'], '草圖.png')

        removed = self.client.delete(f"/api/projects/{project['id']}/files/{picture.json()['id']}", headers=self.headers)
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}").status_code, 404)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / picture.json()['id']).exists())

    def test_orphaned_attachments_go_at_the_next_start_and_projects_take_theirs(self):
        project = self.project()
        self.add_task(project['id'])
        kept = self.upload(project['id'], PNG).json()['id']
        self.client.request('DELETE', f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                            json={'updated_at': self.version(project['id'])})
        create_app(self.db, settings=AuthSettings())  # a restart
        self.assertFalse((Path(self.tmp.name) / 'uploads' / kept).exists())

        self.add_task(project['id'], task_id='t2')
        second = self.upload(project['id'], PNG, task='t2').json()['id']
        self.assertEqual(self.client.delete(f"/api/projects/{project['id']}", headers=self.headers).status_code, 200)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / second).exists())
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM project_files').fetchone()[0], 0)

    def test_demo_logout_removes_attachments(self):
        project = self.project()
        self.add_task(project['id'])
        file_id = self.upload(project['id'], PNG).json()['id']
        self.assertEqual(self.client.post('/api/auth/logout', headers=self.headers).status_code, 200)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / file_id).exists())

    def test_playtests_and_tasks_from_them(self):
        project = self.project()
        base = f"/api/projects/{project['id']}/playtests"
        created = self.client.post(base, headers=self.headers, json={
            'played_on': '2026-12-17', 'players': 3, 'minutes': 45, 'version': '規則 v0.3',
            'result': '合作勝利', 'notes': '隕石太早出現', 'decisions': '隕石延後兩回合\n氧氣卡加一張'})
        self.assertEqual(created.status_code, 201, created.text)
        playtest = created.json()
        self.assertEqual((playtest['players'], playtest['task_count']), (3, 0))
        self.assertEqual(self.client.post(base, headers=self.headers, json={'played_on': '2026-12-18', 'players': 0}).status_code, 422)
        task = self.add_task(project['id'], title='隕石延後兩回合', playtest_id=playtest['id'])
        self.assertEqual(task.status_code, 201, task.text)
        self.assertEqual(task.json()['task']['playtest_id'], playtest['id'])
        self.assertEqual(self.add_task(project['id'], task_id='t9', playtest_id='nope').status_code, 404)
        listed = self.client.get(base).json()['items']
        self.assertEqual(listed[0]['task_count'], 1)

        updated = self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                    json={'minutes': None, 'result': '失敗', 'updated_at': playtest['updated_at']})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()['minutes'], updated.json()['result']), (None, '失敗'))
        stale = self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                  json={'result': '舊分頁', 'updated_at': playtest['updated_at']})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                           json={'notes': None, 'updated_at': updated.json()['updated_at']}).status_code, 422)

        with TestClient(self.app, base_url='https://testserver') as other:
            self.login(other)
            self.assertEqual(other.get(base).status_code, 404)

        self.assertEqual(self.client.delete(f"{base}/{playtest['id']}", headers=self.headers).status_code, 200)
        self.assertIsNone(self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]['playtest_id'])

    def test_works_belong_to_projects_and_cards_have_details(self):
        project = self.project()
        card = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '氧氣補給', 'project_id': project['id'], 'card_type': '事件', 'cost': 2,
            'effect': '所有玩家回復 1 點氧氣。\n本回合不能再使用事件卡。',
            'attributes': [{'name': '稀有度', 'value': '普通'}, {'name': '陣營', 'value': '城市'}]})
        self.assertEqual(card.status_code, 201, card.text)
        body = card.json()
        self.assertEqual((body['project_id'], body['type'], body['game']), (project['id'], '事件', 'A'))
        self.assertEqual(body['attributes'][1], {'name': '陣營', 'value': '城市'})
        self.assertIn('本回合', body['effect'])
        bad = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': 'x', 'attributes': [{'name': '', 'value': '1'}]})
        self.assertEqual(bad.status_code, 422)
        self.assertIn('attributes', bad.json()['errors'])

        with TestClient(self.app, base_url='https://testserver') as other:
            other_headers = self.login(other)
            foreign = self.project(other, other_headers, name='別人的專案')
            refused = other.post('/api/works', headers=other_headers, json={
                'kind': 'canvas', 'name': '偷放', 'project_id': project['id']})
            self.assertEqual(refused.status_code, 404)
            self.assertEqual(self.client.patch(f"/api/works/{body['id']}", headers=self.headers,
                                               json={'project_id': foreign['id']}).status_code, 404)
            self.client.patch(f"/api/works/{body['id']}", headers=self.headers, json={'is_public': True})
            seen = next(item for item in other.get('/api/works').json()['items'] if item['id'] == body['id'])
            self.assertIsNone(seen['project_id'], 'other people never learn the project')
            self.assertEqual(seen['effect'], body['effect'])

        moved = self.client.patch(f"/api/works/{body['id']}", headers=self.headers,
                                  json={'project_id': '', 'card_type': '地點', 'attributes': []})
        self.assertEqual(moved.status_code, 200, moved.text)
        self.assertEqual((moved.json()['project_id'], moved.json()['type'], moved.json()['attributes']), (None, '地點', []))

        # Decks no longer care about the old games A/B/C: any own card (or public card) goes in.
        legacy = self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '舊卡', 'game': 'B'})
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '牌組', 'game': 'A',
                                                                          'project_id': project['id']}).json()
        saved = self.client.put(f"/api/works/{deck['id']}/deck", headers=self.headers, json={
            'cards': [{'card_id': legacy.json()['id'], 'quantity': 2}, {'card_id': body['id'], 'quantity': 3}],
            'updated_at': deck['updated_at']})
        self.assertEqual(saved.status_code, 200, saved.text)

        # Deleting the project keeps the works, outside any project.
        self.client.patch(f"/api/works/{body['id']}", headers=self.headers, json={'project_id': project['id']})
        self.client.delete(f"/api/projects/{project['id']}", headers=self.headers)
        kept = {item['id']: item for item in self.client.get('/api/works').json()['items']}
        self.assertIsNone(kept[body['id']]['project_id'])
        self.assertIsNone(kept[deck['id']]['project_id'])

    def test_export_json_markdown_and_zip(self):
        project = self.project()
        self.client.put(f"/api/projects/{project['id']}/workspace", headers=self.headers, json={
            'idea': '合作求生', 'gdd': {'world': '月球上的城市'}, 'repository_url': '', 'branch': 'main', 'updated_at': None})
        self.add_task(project['id'], description='先畫三張', links=[{'title': '參考', 'url': 'https://example.com'}])
        self.upload(project['id'], PNG)
        self.upload(project['id'], PNG)
        self.client.post(f"/api/projects/{project['id']}/playtests", headers=self.headers,
                         json={'played_on': '2026-12-17', 'players': 3, 'decisions': '延後隕石'})
        self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '氧氣補給', 'project_id': project['id'], 'effect': '回復 1 點氧氣 | 測試',
            'attributes': [{'name': '稀有度', 'value': '普通'}]})
        canvas = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'canvas', 'name': '核心循環', 'project_id': project['id']}).json()
        self.client.put(f"/api/works/{canvas['id']}/canvas", headers=self.headers, json={
            'nodes': [{'id': 'a', 'text': '探索', 'x': 0, 'y': 0, 'type': 'idea'},
                      {'id': 'b', 'text': '建造', 'x': 200, 'y': 0, 'type': 'note'}],
            'edges': [['a', 'b']], 'updated_at': canvas['updated_at']})
        self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '別的專案的卡'})

        data = self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'json'})
        self.assertEqual(data.status_code, 200, data.text)
        self.assertIn("filename*=UTF-8''", data.headers['content-disposition'])
        exported = data.json()
        self.assertEqual(exported['writing']['gdd']['world'], '月球上的城市')
        self.assertEqual(exported['tasks'][0]['links'][0]['url'], 'https://example.com')
        self.assertEqual([card['name'] for card in exported['works']['cards']], ['氧氣補給'])
        self.assertEqual(len(exported['files']), 2)

        text = self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'md'}).text
        for expected in ('# 月面城市', '### 世界觀與故事', '畫卡面草圖', '參考：[參考](https://example.com)',
                         '延後隕石', '回復 1 點氧氣 ｜ 測試', '連線：探索 — 建造'):
            self.assertIn(expected, text)

        archive = zipfile.ZipFile(BytesIO(self.client.get(f"/api/projects/{project['id']}/export").content))
        names = sorted(archive.namelist())
        self.assertEqual(names, ['README.md', 'attachments/草圖-2.png', 'attachments/草圖.png', 'project.json'])
        self.assertEqual(archive.read('attachments/草圖.png'), PNG)
        self.assertEqual(json.loads(archive.read('project.json'))['project']['name'], '月面城市')
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'exe'}).status_code, 422)
        with TestClient(self.app, base_url='https://testserver') as other:
            self.login(other)
            self.assertEqual(other.get(f"/api/projects/{project['id']}/export").status_code, 404)


class MigrationTest(unittest.TestCase):
    def test_an_old_database_gains_the_new_columns_and_keeps_its_decks(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'old.sqlite3'
            with closing(sqlite3.connect(path)) as db:
                db.executescript('''
                    CREATE TABLE works (id TEXT PRIMARY KEY, owner_key TEXT NOT NULL,
                        kind TEXT NOT NULL CHECK (kind IN ('canvas', 'card', 'deck')),
                        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
                        game TEXT NOT NULL CHECK (game IN ('A', 'B', 'C')),
                        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
                        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                    CREATE TABLE work_cards (work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
                        cost INTEGER NOT NULL CHECK (cost BETWEEN 0 AND 99),
                        card_type TEXT NOT NULL CHECK (card_type IN ('角色', '法術', '道具')),
                        symbol TEXT NOT NULL CHECK (length(symbol) BETWEEN 1 AND 8));
                    CREATE TABLE work_decks (work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE);
                    CREATE TABLE deck_cards (deck_id TEXT NOT NULL REFERENCES work_decks(work_id) ON DELETE CASCADE,
                        card_id TEXT NOT NULL REFERENCES work_cards(work_id) ON DELETE CASCADE,
                        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99), PRIMARY KEY (deck_id, card_id));
                    INSERT INTO works VALUES ('c1', 'k', 'card', '舊卡', 'B', 0, 't', 't');
                    INSERT INTO works VALUES ('d1', 'k', 'deck', '舊牌組', 'B', 0, 't', 't');
                    INSERT INTO work_cards VALUES ('c1', 2, '法術', '✧');
                    INSERT INTO work_decks VALUES ('d1');
                    INSERT INTO deck_cards VALUES ('d1', 'c1', 3);
                    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                        genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
                        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                        summary TEXT NOT NULL DEFAULT '', owner_key TEXT NOT NULL, created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL);
                    CREATE TABLE project_tasks (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                        id TEXT NOT NULL, title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
                        status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done')),
                        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                        due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, id));
                    INSERT INTO projects VALUES ('p1', '舊專案', 'card', 'idea', '', 'k', 't', 't');
                    INSERT INTO project_tasks VALUES ('p1', 'x', '舊任務', 'todo', 'idea', NULL, 't', 't');
                ''')
            create_app(path, settings=AuthSettings())
            create_app(path, settings=AuthSettings())  # a second start changes nothing
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("SELECT quantity FROM deck_cards WHERE deck_id = 'd1'").fetchall(), [(3,)])
                self.assertEqual(db.execute("SELECT card_type, effect, attrs_json FROM work_cards WHERE work_id = 'c1'").fetchone(),
                                 ('法術', '', '[]'))
                db.execute("UPDATE work_cards SET card_type = '事件' WHERE work_id = 'c1'")  # the old CHECK is gone
                self.assertIsNone(db.execute("SELECT project_id FROM works WHERE id = 'c1'").fetchone()[0])
                self.assertEqual(db.execute("SELECT description, links_json, playtest_id FROM project_tasks").fetchone(),
                                 ('', '[]', None))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])


if __name__ == '__main__':
    unittest.main()
