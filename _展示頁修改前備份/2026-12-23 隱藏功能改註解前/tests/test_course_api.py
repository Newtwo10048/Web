import sqlite3
from contextlib import closing
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
from auth_api import AuthSettings
from server import create_app

COOKIE_DEMO_NAME = f'{AuthSettings().cookie_prefix}_profile_cookie_demo'


class CourseAPITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'course.sqlite3'
        self.client = TestClient(create_app(self.db, settings=AuthSettings()), base_url='https://testserver')

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def test_public_counts_and_four_column_details(self):
        response = self.client.get('/api/root')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item['cid'], item['name'], item['n']) for item in response.json()['items']],
                         [(1, '全部專案', 6), (2, '卡牌遊戲', 3), (3, '桌上遊戲', 2), (4, '電子遊戲', 1)])
        rows = self.client.get('/api/root/co/2').json()['items']
        self.assertEqual(len(rows), 3)
        # Exactly the four public columns: no summary, no owner.
        self.assertEqual(list(rows[0]), ['name', 'genre', 'stage', 'updated_at'])
        self.assertTrue(all(row['genre'] == 'card' for row in rows))
        self.assertEqual([row['updated_at'] for row in rows], sorted((row['updated_at'] for row in rows), reverse=True))
        self.assertNotIn('summary', self.client.get('/api/root/co/1').text)
        self.assertEqual(self.client.get('/api/root/co/99').status_code, 404)
        with closing(sqlite3.connect(self.db)) as db:
            db.execute('DELETE FROM projects')
            db.commit()
        self.assertEqual(self.client.get('/api/root/co/1').json()['items'], [])
        self.assertEqual([item['n'] for item in self.client.get('/api/root').json()['items']], [0, 0, 0, 0])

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

    def test_cookie_demo_sets_secure_attributes_and_checks_cookie_transmission(self):
        response = self.client.post('/api/cookie-demo/set')
        self.assertEqual(response.status_code, 200)
        header = response.headers['set-cookie']
        self.assertTrue(header.startswith(f'{COOKIE_DEMO_NAME}=practice-only;'))
        for attribute in ('Path=/', 'Max-Age=300', 'Secure', 'HttpOnly', 'SameSite=Lax'):
            self.assertIn(attribute, header)
        self.assertNotIn('Domain=', header)
        self.assertEqual(response.headers['cache-control'], 'no-store')

        check = self.client.get('/api/cookie-demo/check')
        self.assertEqual(check.json(), {'received': True})
        self.assertNotIn('practice-only', check.text)

        cleared = self.client.post('/api/cookie-demo/clear')
        self.assertEqual(cleared.status_code, 200)
        self.assertIn('Max-Age=0', cleared.headers['set-cookie'])
        self.assertEqual(self.client.get('/api/cookie-demo/check').json(), {'received': False})

    def test_form_validation_and_cookie_practice_are_integrated_in_their_feature_views(self):
        page = self.client.get('/studio.html')
        self.assertEqual(page.status_code, 200)
        self.assertIn('id="auth-panel"', page.text)
        self.assertIn('id="registration-form"', page.text)
        self.assertLess(page.text.index('id="auth-panel"'), page.text.index('id="registration-form"'))
        self.assertIn('id="account-panel"', page.text)
        self.assertIn('id="storage-title"', page.text)
        self.assertIn('id="http-cookie-title"', page.text)
        self.assertNotIn('課程實作', page.text)
        self.assertNotIn('W08', page.text)
        self.assertNotIn('W10', page.text)


if __name__ == '__main__':
    unittest.main()
