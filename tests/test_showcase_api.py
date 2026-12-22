"""Designer showcases: private by default, public fields only, demo identities unlisted, cleanup."""
from contextlib import closing
from datetime import datetime, timezone
import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from auth_api import AuthService, AuthSettings
from server import create_app

LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}
COOKIE = AuthSettings().session_cookie


class ShowcaseAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'showcase.sqlite3'
        self.app = create_app(self.db, settings=AuthSettings())
        self.client = TestClient(self.app, base_url='https://testserver')

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def login(self, client=None):
        response = (client or self.client).post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return {'X-CSRF-Token': response.json()['csrf_token']}

    def google_client(self, name):
        """A signed-in Google account without the OAuth round trip (that flow is tested in test_auth_api)."""
        auth = AuthService(self.db, AuthSettings())
        user_id, stamp = uuid4().hex, datetime.now(timezone.utc).isoformat(timespec='microseconds')
        with auth.database() as db:
            db.execute('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)', (user_id, 'google', f'subject-{user_id}', name, stamp, stamp))
            session_id = auth.create_session(db, user_id, email='student@example.com')
        client = TestClient(self.app, base_url='https://testserver')
        client.cookies.set(COOKIE, session_id)
        me = client.get('/api/auth/me')
        self.assertEqual(me.json()['provider'], 'google')
        return client, {'X-CSRF-Token': me.json()['csrf_token']}

    def counts(self):
        return [item['n'] for item in self.client.get('/api/root').json()['items']]

    def scalar(self, sql, parameters=()):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql, parameters).fetchone()[0]

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_seed_showcases_are_listed_with_public_fields_only(self):
        items = self.client.get('/api/showcases').json()['items']
        self.assertEqual([item['public_id'] for item in items], ['playground', 'night-library', 'pixel-town'])
        self.assertEqual(items[0]['stats'], {'projects': 3, 'decks': 2, 'cards': 5, 'canvases': 1})
        self.assertEqual(items[0]['featured'], {'name': '星砂航線', 'genre': 'card', 'stage': 'prototype',
                                                'tagline': '兩人對戰的航海卡牌遊戲，正在調整起手資源的數量。'})
        board = self.client.get('/api/showcases/night-library')
        self.assertEqual(board.status_code, 200)
        self.assertEqual(board.headers['cache-control'], 'no-store')
        data = board.json()
        self.assertEqual((data['name'], data['is_owner'], data['listed']), ('夜讀桌遊社', False, True))
        library = next(project for project in data['projects'] if project['name'] == '午夜圖書館')
        self.assertEqual(set(library), {'name', 'genre', 'stage', 'tagline', 'created_at', 'updated_at', 'timeline', 'devlogs',
                                        'tags', 'players_min', 'players_max', 'play_minutes', 'age_min', 'platform', 'cover',
                                        'gallery', 'downloads', 'cards', 'feedback', 'feedback_stats', 'feedback_ref'})
        self.assertEqual([step['stage'] for step in library['timeline']], ['idea', 'prototype', 'playtest'])
        for private in ('summary', 'owner_key', 'reason', 'seed-board', '"id"', 'user_id'):
            self.assertNotIn(private, board.text)
        decks = self.client.get('/api/showcases/playground').json()['works']['decks']
        control = next(deck for deck in decks if deck['name'] == '星火循環 · 控制流')
        self.assertEqual((control['total'], len(control['cards'])), (9, 3))
        for bad in ('NOPE', 'a', 'x' * 33, 'abcdef0123', 'semi;colon'):
            with self.subTest(public_id=bad):
                self.assertEqual(self.client.get(f'/api/showcases/{bad}').status_code, 404)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_projects_are_private_until_published_and_demo_showcases_are_unlisted(self):
        self.assertEqual(self.client.get('/api/showcases/me').status_code, 401)
        csrf = self.login()
        project = self.client.post('/api/projects', headers=csrf, json={
            'name': '<b>月影</b>', 'genre': 'card', 'summary': '只給自己看的筆記'}).json()
        me = self.client.get('/api/showcases/me').json()
        self.assertRegex(me['public_id'], r'^[0-9a-f]{10}$')
        self.assertEqual((me['is_owner'], me['listed'], me['projects']), (True, False, []))
        path = f"/api/showcases/{me['public_id']}"
        with TestClient(self.app, base_url='https://testserver') as visitor:
            self.assertEqual(visitor.get(path).status_code, 404)  # nothing public: the name stays hidden too

        self.assertEqual(self.client.patch(f"/api/projects/{project['id']}", headers=csrf,
                                           json={'is_public': True, 'tagline': '月光下的對決'}).status_code, 200)
        with TestClient(self.app, base_url='https://testserver') as visitor:
            public = visitor.get(path)
            self.assertEqual(public.status_code, 200)
            data = public.json()
            self.assertEqual((data['is_owner'], data['listed']), (False, False))
            self.assertEqual([(item['name'], item['tagline']) for item in data['projects']], [('<b>月影</b>', '月光下的對決')])
            self.assertNotIn('只給自己看的筆記', public.text)
            self.assertNotIn(project['id'], public.text)  # project IDs go to the owner only
            self.assertNotIn(me['public_id'], [item['public_id'] for item in visitor.get('/api/showcases').json()['items']])
        self.assertEqual(self.client.get('/api/showcases/me').json()['projects'][0]['id'], project['id'])
        self.assertEqual(self.counts(), [6, 3, 2, 1])

        self.client.patch(f"/api/projects/{project['id']}", headers=csrf, json={'is_public': False})
        with TestClient(self.app, base_url='https://testserver') as visitor:
            self.assertEqual(visitor.get(path).status_code, 404)
        self.assertEqual(self.client.post('/api/auth/logout', headers=csrf).status_code, 200)
        self.assertEqual(self.scalar('SELECT COUNT(*) FROM showcases'), 0)  # the demo identity's showcase ends too

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_google_designer_is_listed_after_publishing_and_removed_with_the_account(self):
        client, csrf = self.google_client('公開同學')
        project = client.post('/api/projects', headers=csrf, json={
            'name': '霧港貿易', 'genre': 'board', 'is_public': True, 'tagline': '港口之間的交易桌遊'}).json()
        client.post('/api/works', headers=csrf, json={'kind': 'card', 'name': '霧港商人', 'game': 'A', 'is_public': True})
        client.post('/api/works', headers=csrf, json={'kind': 'card', 'name': '私人草稿卡', 'game': 'A'})
        self.assertEqual(self.counts(), [7, 3, 3, 1])
        self.assertIn({'name': '霧港貿易', 'genre': 'board', 'stage': 'idea', 'updated_at': project['updated_at']},
                      self.client.get('/api/root/co/3').json()['items'])

        # The explore list finds the new designer even before they open their own showcase.
        listed = {item['name']: item for item in self.client.get('/api/showcases').json()['items']}
        self.assertEqual(listed['公開同學']['featured']['name'], '霧港貿易')
        self.assertEqual(listed['公開同學']['stats'], {'projects': 1, 'decks': 0, 'cards': 1, 'canvases': 0})
        path = f"/api/showcases/{listed['公開同學']['public_id']}"
        moved = client.patch(f"/api/projects/{project['id']}", headers=csrf,
                             json={'stage': 'prototype', 'reason': '不公開的原因', 'updated_at': project['updated_at']})
        self.assertEqual(moved.status_code, 200, moved.text)
        public = self.client.get(path)
        self.assertEqual([step['stage'] for step in public.json()['projects'][0]['timeline']], ['idea', 'prototype'])
        self.assertEqual([card['name'] for card in public.json()['works']['cards']], ['霧港商人'])
        self.assertNotIn('不公開的原因', public.text)
        self.assertNotIn('私人草稿卡', public.text)

        self.assertEqual(client.patch('/api/showcases/me', json={'bio': '你好'}).status_code, 403)  # CSRF token required
        for bio in ('x' * 161, 'bell\x07'):
            with self.subTest(bio=bio):
                response = client.patch('/api/showcases/me', json={'bio': bio}, headers=csrf)
                self.assertEqual(response.status_code, 422)
                self.assertIn('bio', response.json()['errors'])
        self.assertEqual(client.patch('/api/showcases/me', json={'bio': '嗨', 'public_id': 'mine'}, headers=csrf).status_code, 422)
        updated = client.patch('/api/showcases/me', json={'bio': '  喜歡港口城市。\n每週試玩一次。 '}, headers=csrf)
        self.assertEqual(updated.json()['bio'], '喜歡港口城市。\n每週試玩一次。')
        self.assertEqual(self.client.get(path).json()['bio'], '喜歡港口城市。\n每週試玩一次。')

        self.assertEqual(client.delete('/api/auth/account', headers=csrf).status_code, 200)
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.counts(), [6, 3, 2, 1])
        self.assertEqual(self.scalar('SELECT COUNT(*) FROM showcases'), 0)
        client.close()


if __name__ == '__main__':
    unittest.main()
