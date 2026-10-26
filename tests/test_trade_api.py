"""Behavior tests: writes, isolation, duplication and persistence use real SQLite."""
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
import server

ALICE = {"X-Demo-Session": "11111111-1111-4111-8111-111111111111"}
BOB = {"X-Demo-Session": "22222222-2222-4222-8222-222222222222"}


class TradeAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'trade.sqlite3'
        self.client = TestClient(server.create_app(self.db) if hasattr(server, 'create_app') else server.app)

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def test_listings_are_available_without_identity(self):
        response = self.client.get('/api/trade/listings')
        self.assertEqual(response.status_code, 200)
        self.assertGreaterEqual(len(response.json()['items']), 6)
        self.assertNotIn('owner_key', response.text)

    def test_create_read_cancel_and_isolate_requests(self):
        payload = {'listing_id': 'demo-1', 'offer': '', 'message': '想了解品況 <script>alert(1)</script>'}
        result = self.client.post('/api/trade/requests', headers=ALICE, json=payload)
        self.assertEqual(result.status_code, 201)
        request_id = result.json()['id']
        self.assertEqual(self.client.get('/api/trade/requests', headers=BOB).json()['items'], [])
        self.assertEqual(self.client.delete(f'/api/trade/requests/{request_id}', headers=BOB).status_code, 404)
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json=payload).status_code, 409)
        own = self.client.get('/api/trade/requests', headers=ALICE).json()['items']
        self.assertEqual(own[0]['message'], payload['message'])
        self.assertEqual(self.client.delete(f'/api/trade/requests/{request_id}', headers=ALICE).status_code, 200)
        self.assertEqual(self.client.get('/api/trade/requests', headers=ALICE).json()['items'][0]['status'], 'cancelled')
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json=payload).status_code, 201)

    def test_invalid_requests_and_exchange_offer(self):
        self.assertEqual(self.client.post('/api/trade/requests', json={'listing_id': 'demo-1'}).status_code, 401)
        self.assertEqual(self.client.get('/api/trade/requests', headers={'X-Demo-Session': 'fake'}).status_code, 401)
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json={'listing_id': 'missing'}).status_code, 404)
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json={'listing_id': 'demo-2', 'offer': '   '}).status_code, 422)
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json={'listing_id': 'demo-2', 'offer': 'Island × 2'}).status_code, 201)

    def test_publish_validate_ownership_and_persistence(self):
        payload = {'name': '測試卡 <img src=x>', 'condition': '近全新', 'kind': 'sale', 'price': 100, 'wanted': '', 'description': '教學測試'}
        result = self.client.post('/api/trade/listings', headers=ALICE, json=payload)
        self.assertEqual(result.status_code, 201)
        listing_id = result.json()['id']
        self.assertEqual(self.client.post('/api/trade/requests', headers=ALICE, json={'listing_id': listing_id}).status_code, 409)
        self.assertEqual(self.client.post('/api/trade/requests', headers=BOB, json={'listing_id': listing_id}).status_code, 201)
        for invalid in ({'name': '  '}, {'price': -1}, {'price': 1.5}, {'price': True}, {'kind': 'unknown'}, {'description': 'x' * 501}, {'kind': 'exchange', 'wanted': ''}):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.client.post('/api/trade/listings', headers=ALICE, json={**payload, **invalid}).status_code, 422)
        with TestClient(server.create_app(self.db)) as restored:
            rows = restored.get('/api/trade/listings', headers=ALICE).json()['items']
            mine = next(row for row in rows if row['id'] == listing_id)
            self.assertEqual(mine['name'], payload['name'])
            self.assertTrue(mine['is_mine'])
            self.assertEqual(len(restored.get('/api/trade/requests', headers=BOB).json()['items']), 1)


if __name__ == '__main__':
    unittest.main()
