"""Login and server-side session behavior against a real SQLite file."""
import base64
from contextlib import closing
import hashlib
import json
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient

from auth_api import AuthSettings, GOOGLE_AUTH_URL, load_env_file
from server import create_app

COOKIE = 's112321008_playground_session'
LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}


def b64(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b'=').decode()


def id_token(claims):
    return f"{b64({'alg': 'RS256', 'kid': 'test'})}.{b64(claims)}.signature-not-checked"


class AuthTestCase(unittest.TestCase):
    settings = AuthSettings()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'auth.sqlite3'
        self.app = create_app(self.db, settings=self.settings, google_exchange=self.fake_exchange)
        self.client = TestClient(self.app, base_url='https://testserver')

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def fake_exchange(self, code, code_verifier, redirect_uri, settings):
        raise AssertionError('Google is not configured in this test case')

    def query(self, sql, parameters=()):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql, parameters).fetchall()

    def login(self, client=None):
        response = (client or self.client).post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['csrf_token']


class SessionCookieTest(AuthTestCase):
    def test_demo_login_is_rate_limited(self):
        for _ in range(10):
            self.assertEqual(self.client.post('/api/auth/demo-login', json=LOGIN).status_code, 200)
        response = self.client.post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json()['code'], 'rate_limited')
        self.assertGreaterEqual(int(response.headers['retry-after']), 1)
        self.assertLessEqual(int(response.headers['retry-after']), 60)

    def test_demo_login_sets_hardened_host_only_cookie_and_stores_only_hashes(self):
        self.assertEqual(self.client.get('/api/auth/me').status_code, 401)
        response = self.client.post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200)
        header = response.headers['set-cookie']
        self.assertTrue(header.startswith(f'{COOKIE}='))
        for attribute in ('HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=28800'):
            self.assertIn(attribute, header)
        self.assertNotIn('Domain', header)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        body = response.json()
        self.assertEqual(body['provider'], 'demo')
        self.assertIsNone(body['email'])
        self.assertNotIn(LOGIN['password'], response.text)
        self.assertNotIn(LOGIN['email'], response.text)
        raw = self.client.cookies.get(COOKIE)
        dump = json.dumps(self.query('SELECT * FROM sessions') + self.query('SELECT * FROM users'))
        self.assertNotIn(raw, dump)
        self.assertNotIn(LOGIN['email'], dump)
        self.assertIn(hashlib.sha256(raw.encode()).hexdigest(), dump)
        me = self.client.get('/api/auth/me')
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()['name'], body['name'])
        self.assertEqual(me.headers['cache-control'], 'no-store')

    def test_demo_login_validates_like_w08_and_never_echoes_password(self):
        for invalid, field in [({'email': 'bad email@x'}, 'email'), ({'password': 'short'}, 'password'),
                               ({'password': '         '}, 'password'), ({'role': 'admin'}, 'role')]:
            with self.subTest(field=field):
                response = self.client.post('/api/auth/demo-login', json={**LOGIN, **invalid})
                self.assertEqual(response.status_code, 422)
                self.assertIn(field, response.json()['errors'])
                self.assertNotIn(LOGIN['password'], response.text)
                self.assertNotIn('set-cookie', response.headers)

    def test_login_rotates_session_and_logout_invalidates_it_on_the_server(self):
        self.login()
        first = self.client.cookies.get(COOKIE)
        csrf = self.login()
        second = self.client.cookies.get(COOKIE)
        self.assertNotEqual(first, second)
        with TestClient(self.app, base_url='https://testserver') as replay:
            replay.cookies.set(COOKIE, first)
            self.assertEqual(replay.get('/api/auth/me').status_code, 401)
        self.assertEqual(self.client.post('/api/auth/logout').status_code, 403)
        self.assertEqual(self.client.get('/api/auth/me').status_code, 200)
        response = self.client.post('/api/auth/logout', headers={'X-CSRF-Token': csrf})
        self.assertEqual(response.status_code, 200)
        cleared = response.headers['set-cookie']
        self.assertIn(f'{COOKIE}=', cleared)
        self.assertIn('Max-Age=0', cleared)
        self.assertIn('Path=/', cleared)
        with TestClient(self.app, base_url='https://testserver') as replay:
            replay.cookies.set(COOKIE, second)  # a copied cookie must stop working after logout
            self.assertEqual(replay.get('/api/auth/me').status_code, 401)
        self.assertEqual(self.query("SELECT COUNT(*) FROM users WHERE provider = 'demo'")[0][0], 0)
        self.assertEqual(self.client.post('/api/auth/logout').status_code, 200)  # idempotent

    def test_expired_unknown_and_duplicate_session_cookies_are_rejected(self):
        self.login()
        raw = self.client.cookies.get(COOKIE)
        with TestClient(self.app, base_url='https://testserver') as tossed:
            response = tossed.get('/api/auth/me', headers={'Cookie': f'{COOKIE}={raw}; {COOKIE}={"x" * 43}'})
            self.assertEqual(response.status_code, 401)
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000000+00:00'")
            db.commit()
        response = self.client.get('/api/auth/me')
        self.assertEqual(response.status_code, 401)
        self.assertIn('Max-Age=0', response.headers['set-cookie'])
        self.assertEqual(self.query('SELECT COUNT(*) FROM sessions')[0][0], 0)

    def test_origin_check_blocks_login_csrf_and_cross_site_writes(self):
        evil = {'Origin': 'https://evil.example'}
        response = self.client.post('/api/auth/demo-login', json=LOGIN, headers=evil)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['code'], 'origin')
        self.assertEqual(self.client.post('/api/auth/demo-login', json=LOGIN,
                                          headers={'Origin': 'https://testserver'}).status_code, 200)
        csrf = self.client.get('/api/auth/me').json()['csrf_token']
        self.assertEqual(self.client.post('/api/auth/logout', headers={**evil, 'X-CSRF-Token': csrf}).status_code, 403)
        change = {'display_name': '安全測試'}
        self.assertEqual(self.client.patch('/api/auth/profile', json=change).status_code, 403)
        self.assertEqual(self.client.patch('/api/auth/profile', json=change,
                                           headers={'X-CSRF-Token': 'wrong'}).json()['code'], 'csrf')
        self.assertEqual(self.client.patch('/api/auth/profile', json=change,
                                           headers={'X-CSRF-Token': csrf}).status_code, 200)
        with TestClient(self.app, base_url='https://testserver') as anonymous:
            self.assertEqual(anonymous.patch('/api/auth/profile', json=change).status_code, 401)

    def test_member_area_requires_login_and_project_writes_need_csrf(self):
        for path in ('/api/member/menu', '/api/member/projects'):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json()['code'], 'login_required')
        csrf = self.login()
        project = {'name': 'Account Project', 'genre': 'card'}
        blocked = self.client.post('/api/projects', json=project)
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.json()['code'], 'csrf')
        created = self.client.post('/api/projects', json=project, headers={'X-CSRF-Token': csrf})
        self.assertEqual(created.status_code, 201)
        menu = self.client.get('/api/member/menu').json()['items']
        self.assertEqual([(item['cid'], item['n']) for item in menu], [('my-projects', 1), ('account', None)])
        self.assertEqual([row['name'] for row in self.client.get('/api/member/projects').json()['items']], ['Account Project'])
        with TestClient(self.app, base_url='https://testserver') as anonymous:
            self.assertEqual(anonymous.get('/api/member/projects').status_code, 401)
            self.assertEqual(anonymous.post('/api/projects', json=project).status_code, 401)

    def test_profile_correction_and_account_deletion(self):
        csrf = self.login()
        self.assertEqual(self.client.patch('/api/auth/profile', json={'display_name': '新名字'}).status_code, 403)
        for invalid in ('', '   ', 'x' * 31, 'bad\nname'):
            response = self.client.patch('/api/auth/profile', json={'display_name': invalid}, headers={'X-CSRF-Token': csrf})
            self.assertEqual(response.status_code, 422)
            self.assertIn('display_name', response.json()['errors'])
        renamed = self.client.patch('/api/auth/profile', json={'display_name': '  卡牌同學  '}, headers={'X-CSRF-Token': csrf})
        self.assertEqual(renamed.json()['name'], '卡牌同學')
        self.assertEqual(self.client.get('/api/auth/me').json()['name'], '卡牌同學')
        self.assertEqual(self.client.post('/api/projects', headers={'X-CSRF-Token': csrf}, json={
            'name': 'Delete Me', 'genre': 'board'}).status_code, 201)
        self.assertEqual(self.client.delete('/api/auth/account').status_code, 403)
        deleted = self.client.delete('/api/auth/account', headers={'X-CSRF-Token': csrf})
        self.assertEqual(deleted.status_code, 200)
        self.assertIn('Max-Age=0', deleted.headers['set-cookie'])
        self.assertEqual(self.client.get('/api/auth/me').status_code, 401)
        self.assertEqual(self.query('SELECT COUNT(*) FROM users')[0][0], 0)
        self.assertEqual(self.query('SELECT COUNT(*) FROM sessions')[0][0], 0)
        self.assertEqual(self.query("SELECT COUNT(*) FROM projects WHERE name = 'Delete Me'")[0][0], 0)
        self.assertEqual(self.query("SELECT COUNT(*) FROM projects WHERE owner_key LIKE 'seed%'")[0][0], 6)

    def test_config_reports_the_cookie_policy(self):
        data = self.client.get('/api/auth/config').json()
        self.assertFalse(data['google_enabled'])
        self.assertEqual(data['session_cookie'], {'name': COOKIE, 'path': '/', 'domain': None, 'http_only': True,
                                                  'secure': True, 'same_site': 'Lax', 'max_age': 28800})


class GoogleOAuthTest(AuthTestCase):
    settings = AuthSettings(google_client_id='client-123.apps.googleusercontent.com',
                            google_client_secret='server-only-secret', public_url='https://demo.example/s112321008/',
                            cookie_path='/s112321008/')

    def setUp(self):
        self.exchanges, self.claims = [], {}
        super().setUp()
        outer = FastAPI()
        outer.mount('/s112321008', self.app)  # like the reverse proxy prefix the browser sees
        self.client.close()
        self.client = TestClient(outer, base_url='https://testserver')

    def fake_exchange(self, code, code_verifier, redirect_uri, settings):
        self.exchanges.append((code, code_verifier, redirect_uri))
        return {'id_token': id_token(self.claims), 'access_token': 'not-used'}

    def test_google_login_start_is_rate_limited(self):
        for _ in range(10):
            self.assertEqual(self.client.get('/s112321008/api/auth/google/login', follow_redirects=False).status_code, 302)
        response = self.client.get('/s112321008/api/auth/google/login', follow_redirects=False)
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json()['code'], 'rate_limited')
        self.assertGreaterEqual(int(response.headers['retry-after']), 1)

    def start(self):
        response = self.client.get('/s112321008/api/auth/google/login', follow_redirects=False)
        self.assertEqual(response.status_code, 302)
        location = response.headers['location']
        self.assertTrue(location.startswith(GOOGLE_AUTH_URL))
        params = {key: values[0] for key, values in parse_qs(urlsplit(location).query).items()}
        cookie = response.headers['set-cookie']
        for attribute in ('s112321008_playground_oauth=', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=600',
                          'Path=/s112321008/api/auth/google/'):
            self.assertIn(attribute, cookie)
        self.assertNotIn('server-only-secret', location + cookie)
        self.claims = {'iss': 'https://accounts.google.com', 'aud': self.settings.google_client_id, 'sub': '10987654321',
                       'email': 'student@example.com', 'email_verified': True, 'name': '測試同學',
                       'picture': 'https://lh3.googleusercontent.com/a/test', 'nonce': params['nonce'],
                       'exp': int(time.time()) + 300}
        return params

    def callback(self, params, **overrides):
        query = {'code': 'auth-code', 'state': params['state'], **overrides}
        return self.client.get('/s112321008/api/auth/google/callback', params=query, follow_redirects=False)

    def test_authorization_code_flow_with_state_nonce_and_pkce(self):
        params = self.start()
        self.assertEqual(params['client_id'], self.settings.google_client_id)
        self.assertEqual(params['redirect_uri'], 'https://demo.example/s112321008/api/auth/google/callback')
        self.assertEqual(params['scope'], 'openid email profile')
        self.assertEqual((params['response_type'], params['code_challenge_method']), ('code', 'S256'))
        response = self.callback(params)
        self.assertEqual(response.status_code, 303)
        target = urljoin('https://demo.example/s112321008/api/auth/google/callback', response.headers['location'])
        self.assertEqual(target, 'https://demo.example/s112321008/studio.html?login=google#auth')
        cookies = response.headers.get_list('set-cookie')
        self.assertTrue(any(c.startswith(f'{COOKIE}=') and 'Path=/s112321008/' in c and 'HttpOnly' in c for c in cookies))
        code, verifier, redirect_uri = self.exchanges[0]
        self.assertEqual(code, 'auth-code')
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
        self.assertEqual(challenge, params['code_challenge'])
        me = self.client.get('/s112321008/api/auth/me').json()
        self.assertEqual((me['name'], me['email'], me['provider'], me['email_verified']),
                         ('測試同學', 'student@example.com', 'google', True))
        self.assertEqual(me['picture'], 'https://lh3.googleusercontent.com/a/test')
        stored = json.dumps(self.query('SELECT * FROM users'))
        self.assertNotIn('10987654321', stored)  # Google sub is pseudonymised
        self.assertNotIn('student@example.com', stored)  # email lives only with the session
        replay = self.callback(params)
        self.assertIn('login_error=state', replay.headers['location'])

    def test_demo_identity_becomes_the_google_account_only_when_asked(self):
        csrf = self.client.post('/s112321008/api/auth/demo-login', json=LOGIN).json()['csrf_token']
        made = self.client.post('/s112321008/api/projects', headers={'X-CSRF-Token': csrf},
                                json={'name': '示範專案', 'genre': 'card'})
        self.assertEqual(made.status_code, 201, made.text)
        response = self.client.get('/s112321008/api/auth/google/login', params={'claim': '1'}, follow_redirects=False)
        self.assertTrue(any(c.startswith('s112321008_playground_claim=1') for c in response.headers.get_list('set-cookie')))
        location = response.headers['location']
        params = {key: values[0] for key, values in parse_qs(urlsplit(location).query).items()}
        self.claims = {'iss': 'https://accounts.google.com', 'aud': self.settings.google_client_id, 'sub': '555',
                       'email': 'student@example.com', 'email_verified': True, 'name': '測試同學',
                       'nonce': params['nonce'], 'exp': int(time.time()) + 300}
        done = self.callback(params)
        self.assertIn('login=claimed', done.headers['location'])
        me = self.client.get('/s112321008/api/auth/me').json()
        self.assertEqual(me['provider'], 'google')
        projects = self.client.get('/s112321008/api/member/projects').json()
        names = [item['name'] for item in (projects.get('items') if isinstance(projects, dict) else projects)]
        self.assertIn('示範專案', names)
        self.assertEqual(self.query("SELECT COUNT(*) FROM users WHERE provider = 'demo'")[0][0], 0)

    def test_plain_google_login_does_not_take_demo_data(self):
        csrf = self.client.post('/s112321008/api/auth/demo-login', json=LOGIN).json()['csrf_token']
        self.client.post('/s112321008/api/projects', headers={'X-CSRF-Token': csrf}, json={'name': '示範專案', 'genre': 'card'})
        params = self.start()
        self.assertIn('login=google', self.callback(params).headers['location'])
        projects = self.client.get('/s112321008/api/member/projects').json()
        names = [item['name'] for item in (projects.get('items') if isinstance(projects, dict) else projects)]
        self.assertNotIn('示範專案', names)

    def test_rejects_wrong_state_unverified_email_audience_nonce_and_denial(self):
        cases = [({'state': 'attacker-state'}, {}, 'state'), ({'state': '狀態'}, {}, 'state'),
                 ({}, {'email_verified': False}, 'email_unverified'),
                 ({}, {'aud': 'someone-else'}, 'id_token'), ({}, {'nonce': 'replayed'}, 'nonce'),
                 ({'error': 'access_denied'}, {}, 'google_denied')]
        for query, claims, reason in cases:
            with self.subTest(reason=reason):
                params = self.start()
                self.claims.update(claims)
                response = self.callback(params, **query)
                self.assertIn(f'login_error={reason}', response.headers['location'])
                self.assertFalse(any(c.startswith(f'{COOKIE}=') for c in response.headers.get_list('set-cookie')))
                self.assertEqual(self.client.get('/s112321008/api/auth/me').status_code, 401)

    def test_display_name_correction_survives_the_next_google_login(self):
        self.callback(self.start())
        csrf = self.client.get('/s112321008/api/auth/me').json()['csrf_token']
        self.client.patch('/s112321008/api/auth/profile', json={'display_name': '改過的名字'}, headers={'X-CSRF-Token': csrf})
        self.client.post('/s112321008/api/auth/logout', headers={'X-CSRF-Token': csrf})
        self.callback(self.start())
        self.assertEqual(self.client.get('/s112321008/api/auth/me').json()['name'], '改過的名字')
        self.assertEqual(self.query('SELECT COUNT(*) FROM users')[0][0], 1)


class GoogleNotConfiguredTest(AuthTestCase):
    def test_login_redirects_back_with_a_readable_error(self):
        response = self.client.get('/api/auth/google/login', follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '../../../studio.html?login_error=google_not_configured#auth')


class SettingsTest(unittest.TestCase):
    def test_public_url_sets_cookie_path_and_origin(self):
        settings = AuthSettings.from_env({'PLAYGROUND_PUBLIC_URL': 'https://demo.wke.csie.ncnu.edu.tw/s112321008',
                                          'PLAYGROUND_COOKIE_SECURE': '0'})
        self.assertEqual(settings.cookie_path, '/s112321008/')
        self.assertEqual(settings.public_origin, 'https://demo.wke.csie.ncnu.edu.tw')
        self.assertFalse(settings.cookie_secure)
        self.assertFalse(settings.google_enabled)
        self.assertEqual(AuthSettings.from_env({}).cookie_path, '/')
        self.assertEqual(AuthSettings.from_env({'PLAYGROUND_COOKIE_PATH': 'bad;path'}).cookie_path, '/')

    def test_removed_course_lab_routes_are_not_exposed(self):
        with tempfile.TemporaryDirectory() as directory:
            app = create_app(Path(directory) / 'removed-labs.sqlite3', settings=AuthSettings(cookie_secure=False))
            with TestClient(app, base_url='http://testserver') as client:
                self.assertEqual(client.get('/api/auth/token').status_code, 404)
                self.assertEqual(client.post('/api/auth/token').status_code, 405)
                self.assertEqual(client.get('/api/token-lab/profile').status_code, 404)
                self.assertEqual(client.get('/api/cookie-lab/echo').status_code, 404)
                self.assertEqual(client.post('/api/auth/csrf-check').status_code, 405)

    def test_env_file_loader_keeps_existing_values(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / '.env'
            path.write_text('﻿# comment\nPLAYGROUND_TEST_A="quoted value"\nexport PLAYGROUND_TEST_B=2\n'
                            'PLAYGROUND_TEST_C=from-file\nnot a pair\n', encoding='utf-8')
            os.environ['PLAYGROUND_TEST_C'] = 'from-environment'
            try:
                load_env_file(path)
                self.assertEqual(os.environ['PLAYGROUND_TEST_A'], 'quoted value')
                self.assertEqual(os.environ['PLAYGROUND_TEST_B'], '2')
                self.assertEqual(os.environ['PLAYGROUND_TEST_C'], 'from-environment')
            finally:
                for key in ('PLAYGROUND_TEST_A', 'PLAYGROUND_TEST_B', 'PLAYGROUND_TEST_C'):
                    os.environ.pop(key, None)
        load_env_file(Path(folder) / 'missing.env')


if __name__ == '__main__':
    unittest.main()
