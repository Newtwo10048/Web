import sqlite3
from contextlib import closing
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
from server import create_app


class CourseAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'course.sqlite3'
        self.client = TestClient(create_app(self.db))

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def test_public_counts_and_four_column_details(self):
        response = self.client.get('/api/root')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item['n'] for item in response.json()['items']], [6, 4, 2])
        rows = self.client.get('/api/root/co/2').json()['items']
        self.assertEqual(len(rows), 4)
        self.assertEqual(list(rows[0]), ['name', 'condition', 'kind', 'price'])
        self.assertTrue(all(row['kind'] == 'sale' for row in rows))
        self.assertEqual(self.client.get('/api/root/co/99').status_code, 404)
        headers = {'X-Demo-Session': '11111111-1111-4111-8111-111111111111'}
        self.assertEqual(self.client.post('/api/trade/listings', headers=headers, json={
            'name': 'New Card', 'condition': '近全新', 'kind': 'sale', 'price': 12
        }).status_code, 201)
        self.assertEqual([item['n'] for item in self.client.get('/api/root').json()['items']], [7, 5, 2])
        with closing(sqlite3.connect(self.db)) as db:
            db.execute('DELETE FROM listings')
            db.commit()
        self.assertEqual(self.client.get('/api/root/co/1').json()['items'], [])

    def test_registration_validation_does_not_create_account_or_echo_password(self):
        payload = {'username': '  同學  ', 'email': ' learner@example.com ', 'password': 'course-only-123'}
        result = self.client.post('/api/forms/registration-check', json=payload)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()['username'], '同學')
        self.assertFalse(result.json()['account_created'])
        self.assertNotIn('password', result.text)
        self.assertNotIn(payload['password'], result.text)
        for invalid, field in [({'username': '  '}, 'username'), ({'username': '甲'}, 'username'),
                               ({'email': 'bad email@x'}, 'email'), ({'email': 'bad'}, 'email'),
                               ({'password': 'short'}, 'password'), ({'password': '        '}, 'password'),
                               ({'password': 'x' * 129}, 'password')]:
            with self.subTest(field=field, invalid=invalid):
                response = self.client.post('/api/forms/registration-check', json={**payload, **invalid})
                self.assertEqual(response.status_code, 422)
                self.assertIn(field, response.json()['errors'])
                self.assertNotIn('course-only-123', response.text)
                self.assertNotIn('"input"', response.text)
        self.assertIn(self.client.get('/api/forms/registration-check').status_code, (404, 405))

    def test_invalid_listing_returns_field_errors_without_input(self):
        result = self.client.post('/api/trade/listings', json={
            'name': '', 'condition': '近全新', 'kind': 'sale', 'price': -1
        })
        self.assertEqual(result.status_code, 422)
        self.assertIn('name', result.json()['errors'])
        self.assertIn('price', result.json()['errors'])
        self.assertNotIn('"input"', result.text)

    def test_conditional_rules_return_field_errors(self):
        for payload, field in [({'kind': 'sale', 'price': 0}, 'price'),
                               ({'kind': 'exchange', 'wanted': ''}, 'wanted')]:
            response = self.client.post('/api/trade/listings', json={
                'name': 'Test', 'condition': '近全新', **payload})
            self.assertEqual(response.status_code, 422)
            self.assertIn(field, response.json()['errors'])
        response = self.client.post('/api/trade/requests', headers={
            'X-Demo-Session': '11111111-1111-4111-8111-111111111111'
        }, json={'listing_id': 'demo-2', 'offer': ' '})
        self.assertEqual(response.status_code, 422)
        self.assertIn('offer', response.json()['errors'])


if __name__ == '__main__':
    unittest.main()
