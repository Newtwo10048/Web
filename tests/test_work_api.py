"""Account-owned canvas, card and deck visibility and persistence."""
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from auth_api import AuthSettings
from server import create_app


LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}


class WorkAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'works.sqlite3'
        self.app = create_app(self.db, settings=AuthSettings())
        self.client = TestClient(self.app, base_url='https://testserver')

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def login(self, client=None):
        client = client or self.client
        response = client.post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return {'X-CSRF-Token': response.json()['csrf_token']}

    def create(self, headers, **values):
        return self.client.post('/api/works', headers=headers, json={
            'kind': 'canvas', 'name': '私人畫布', 'game': 'A', **values
        })

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_owner_private_and_public_canvas_visibility(self):
        alice = self.login()
        created = self.create(alice)
        self.assertEqual(created.status_code, 201, created.text)
        work_id = created.json()['id']
        self.assertFalse(created.json()['is_public'])
        self.assertTrue(created.json()['is_owner'])

        canvas = {'nodes': [
            {'id': 'idea-1', 'text': '核心玩法', 'x': 20, 'y': 30, 'type': 'idea'},
            {'id': 'note-1', 'text': '製作原型', 'x': 60, 'y': 90, 'type': 'note'}
        ], 'edges': [['idea-1', 'note-1']], 'updated_at': created.json()['updated_at']}
        self.assertEqual(self.client.put(f'/api/works/{work_id}/canvas', json=canvas).status_code, 403)
        saved = self.client.put(f'/api/works/{work_id}/canvas', headers=alice, json=canvas)
        self.assertEqual(saved.status_code, 200, saved.text)
        defaults = {'category': '', 'w': None, 'link': '', 'image': None}
        self.assertEqual(saved.json()['nodes'], [{**node, **defaults} for node in canvas['nodes']])
        self.assertEqual(saved.json()['edges'], [[*edge, ''] for edge in canvas['edges']])
        self.assertEqual(self.client.put(f'/api/works/{work_id}/canvas', headers=alice, json=canvas).status_code, 409)

        with TestClient(self.app, base_url='https://testserver') as anonymous:
            self.assertEqual(anonymous.get(f'/api/works/{work_id}').status_code, 404)
            self.assertNotIn(work_id, [item['id'] for item in anonymous.get('/api/works').json()['items']])
            bob = self.login(anonymous)
            self.assertEqual(anonymous.get(f'/api/works/{work_id}').status_code, 404)
            self.assertEqual(anonymous.patch(f'/api/works/{work_id}', headers=bob,
                                             json={'name': '改名'}).status_code, 404)
            self.assertEqual(anonymous.delete(f'/api/works/{work_id}', headers=bob).status_code, 404)

        public = self.client.patch(f'/api/works/{work_id}', headers=alice, json={'is_public': True})
        self.assertEqual(public.status_code, 200, public.text)
        with TestClient(self.app, base_url='https://testserver') as visitor:
            visible = visitor.get(f'/api/works/{work_id}')
            self.assertEqual(visible.status_code, 200)
            self.assertFalse(visible.json()['is_owner'])
            self.assertEqual(visible.json()['nodes'], [{**node, **defaults} for node in canvas['nodes']])

        with closing(sqlite3.connect(self.db)) as db:
            db.execute('PRAGMA foreign_keys = ON')
            types = {row[1]: row[2] for row in db.execute('PRAGMA table_info(works)')}
            self.assertEqual(types['is_public'], 'INTEGER')
            self.assertEqual(types['name'], 'TEXT')
            db.execute('DELETE FROM works WHERE id = ?', (work_id,))
            db.commit()
            self.assertEqual(db.execute('SELECT COUNT(*) FROM canvas_nodes WHERE work_id = ?', (work_id,)).fetchone()[0], 0)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_cards_decks_and_public_deck_privacy_rules(self):
        csrf = self.login()
        card = self.client.post('/api/works', headers=csrf, json={
            'kind': 'card', 'name': '月光旅人', 'game': 'B', 'cost': 2, 'card_type': '角色'
        })
        self.assertEqual(card.status_code, 201, card.text)
        deck = self.client.post('/api/works', headers=csrf, json={
            'kind': 'deck', 'name': '夜行牌組', 'game': 'B'
        })
        self.assertEqual(deck.status_code, 201, deck.text)
        deck_id, card_id = deck.json()['id'], card.json()['id']
        path = f'/api/works/{deck_id}/deck'
        deck_version = deck.json()['updated_at']
        saved_deck = self.client.put(path, headers=csrf, json={
            'cards': [{'card_id': card_id, 'quantity': 3}], 'updated_at': deck_version
        })
        self.assertEqual(saved_deck.status_code, 200, saved_deck.text)
        stale_deck = self.client.put(path, headers=csrf, json={
            'cards': [{'card_id': card_id, 'quantity': 4}], 'updated_at': deck_version
        })
        self.assertEqual(stale_deck.status_code, 409)
        rejected_public = self.client.patch(f'/api/works/{deck_id}', headers=csrf, json={'is_public': True})
        self.assertEqual(rejected_public.status_code, 409)
        self.assertIn('牌組包含私人卡牌', rejected_public.json()['detail'])

        self.assertEqual(self.client.patch(f'/api/works/{card_id}', headers=csrf,
                                           json={'is_public': True}).status_code, 200)
        self.assertEqual(self.client.patch(f'/api/works/{deck_id}', headers=csrf,
                                           json={'is_public': True}).status_code, 200)
        with TestClient(self.app, base_url='https://testserver') as visitor:
            public_deck = visitor.get(f'/api/works/{deck_id}')
            self.assertEqual(public_deck.status_code, 200)
            self.assertEqual(public_deck.json()['cards'], {card_id: 3})

        invalid = self.client.post('/api/works', headers=csrf, json={
            'kind': 'card', 'name': '壞資料', 'game': 'A', 'cost': 100
        })
        self.assertEqual(invalid.status_code, 422)
        other_card = self.client.post('/api/works', headers=csrf, json={
            'kind': 'card', 'name': '跨遊戲卡牌', 'game': 'A'
        }).json()
        mismatch = self.client.put(path, headers=csrf, json={
            'cards': [{'card_id': other_card['id'], 'quantity': 1}]
        })
        self.assertEqual(mismatch.status_code, 422)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_private_work_data_is_removed_when_account_is_deleted(self):
        csrf = self.login()
        created = self.create(csrf)
        work_id = created.json()['id']
        with closing(sqlite3.connect(self.db)) as db:
            owner_key = db.execute('SELECT owner_key FROM works WHERE id = ?', (work_id,)).fetchone()[0]
            self.assertTrue(owner_key)
        response = self.client.delete('/api/auth/account', headers=csrf)
        self.assertEqual(response.status_code, 200, response.text)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM works WHERE id = ?', (work_id,)).fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
