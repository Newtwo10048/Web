"""W09 login/token and W10 session-cookie behavior against a real SQLite file."""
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

from auth_api import (JWT_ISSUER, AuthSettings, GOOGLE_AUTH_URL, TokenError, load_env_file, sign_jwt,
                      verify_jwt)
from server import create_app

SECRET = b'test-secret-for-hs256-signing-0123456789'
COOKIE = 's112321008_playground_session'
LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}
BOB = {'X-Demo-Session': '22222222-2222-4222-8222-222222222222'}


def b64(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b'=').decode()


def id_token(claims):
    return f"{b64({'alg': 'RS256', 'kid': 'test'})}.{b64(claims)}.signature-not-checked"


class AuthTestCase(unittest.TestCase):
    settings = AuthSettings(jwt_secret=SECRET)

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
        self.assertEqual(self.client.post('/api/auth/csrf-check').status_code, 403)
        self.assertEqual(self.client.post('/api/auth/csrf-check', headers={'X-CSRF-Token': 'wrong'}).json()['code'], 'csrf')
        self.assertEqual(self.client.post('/api/auth/csrf-check', headers={'X-CSRF-Token': 'café'.encode()}).status_code, 403)
        self.assertEqual(self.client.post('/api/auth/csrf-check', headers={'X-CSRF-Token': csrf}).status_code, 200)
        with TestClient(self.app, base_url='https://testserver') as anonymous:
            self.assertEqual(anonymous.post('/api/auth/csrf-check').status_code, 401)

    def test_member_area_requires_login_and_trade_writes_need_csrf(self):
        for path in ('/api/member/menu', '/api/member/listings'):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json()['code'], 'login_required')
        csrf = self.login()
        listing = {'name': 'Account Card', 'condition': '近全新', 'kind': 'sale', 'price': 30}
        blocked = self.client.post('/api/trade/listings', json=listing)
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.json()['code'], 'csrf')
        created = self.client.post('/api/trade/listings', json=listing, headers={'X-CSRF-Token': csrf})
        self.assertEqual(created.status_code, 201)
        self.assertTrue(created.json()['is_mine'])
        menu = self.client.get('/api/member/menu').json()['items']
        self.assertEqual([(item['cid'], item['n']) for item in menu], [('my-listings', 1), ('account', None)])
        self.assertEqual([row['name'] for row in self.client.get('/api/member/listings').json()['items']], ['Account Card'])
        # The account replaces the browser demo header: no X-Demo-Session needed while signed in.
        self.assertEqual(self.client.get('/api/trade/requests').status_code, 200)
        self.assertEqual(self.client.post('/api/trade/requests', json={'listing_id': 'demo-1'},
                                          headers={'X-CSRF-Token': csrf}).status_code, 201)
        self.assertEqual(len(self.client.get('/api/trade/requests').json()['items']), 1)
        with TestClient(self.app, base_url='https://testserver') as bob:
            mine = [row for row in bob.get('/api/trade/listings', headers=BOB).json()['items'] if row['name'] == 'Account Card']
            self.assertFalse(mine[0]['is_mine'])
            self.assertEqual(bob.get('/api/trade/requests', headers=BOB).json()['items'], [])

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
        listing = self.client.post('/api/trade/listings', headers={'X-CSRF-Token': csrf}, json={
            'name': 'Delete Me', 'condition': '近全新', 'kind': 'sale', 'price': 10}).json()
        with TestClient(self.app, base_url='https://testserver') as bob:
            self.assertEqual(bob.post('/api/trade/requests', headers=BOB, json={'listing_id': listing['id']}).status_code, 201)
        self.client.post('/api/trade/requests', json={'listing_id': 'demo-1'}, headers={'X-CSRF-Token': csrf})
        self.assertEqual(self.client.delete('/api/auth/account').status_code, 403)
        deleted = self.client.delete('/api/auth/account', headers={'X-CSRF-Token': csrf})
        self.assertEqual(deleted.status_code, 200)
        self.assertIn('Max-Age=0', deleted.headers['set-cookie'])
        self.assertEqual(self.client.get('/api/auth/me').status_code, 401)
        self.assertEqual(self.query('SELECT COUNT(*) FROM users')[0][0], 0)
        self.assertEqual(self.query('SELECT COUNT(*) FROM sessions')[0][0], 0)
        self.assertEqual(self.query("SELECT COUNT(*) FROM listings WHERE name = 'Delete Me'")[0][0], 0)
        self.assertEqual(self.query('SELECT COUNT(*) FROM requests')[0][0], 0)

    def test_config_reports_the_cookie_policy(self):
        data = self.client.get('/api/auth/config').json()
        self.assertFalse(data['google_enabled'])
        self.assertEqual(data['session_cookie'], {'name': COOKIE, 'path': '/', 'domain': None, 'http_only': True,
                                                  'secure': True, 'same_site': 'Lax', 'max_age': 28800})


class TokenLabTest(AuthTestCase):
    def test_bearer_token_flow_401_and_403(self):
        self.assertEqual(self.client.post('/api/auth/token').status_code, 401)
        csrf = self.login()
        self.assertEqual(self.client.post('/api/auth/token').status_code, 403)
        issued = self.client.post('/api/auth/token', headers={'X-CSRF-Token': csrf}).json()
        token = issued['token']
        header, payload, _ = token.split('.')
        decoded = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
        self.assertEqual(json.loads(base64.urlsafe_b64decode(header + '==')), {'alg': 'HS256', 'typ': 'JWT'})
        self.assertEqual(set(decoded), {'iss', 'sub', 'role', 'iat', 'exp'})  # no email, name or password
        self.assertEqual(decoded['exp'] - decoded['iat'], 300)
        anonymous = TestClient(self.app, base_url='https://testserver')  # no cookie: the token alone is enough
        ok = anonymous.get('/api/token-lab/profile', headers={'Authorization': f'Bearer {token}'})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()['claims']['role'], 'member')
        missing = anonymous.get('/api/token-lab/profile')
        self.assertEqual(missing.status_code, 401)
        self.assertIn('Bearer', missing.headers['www-authenticate'])
        forged = f"{header}.{b64({**decoded, 'role': 'admin'})}.{token.split('.')[2]}"
        self.assertEqual(anonymous.get('/api/token-lab/profile', headers={'Authorization': f'Bearer {forged}'}).json()['code'], 'token_invalid')
        unsigned = f"{b64({'alg': 'none', 'typ': 'JWT'})}.{b64({**decoded, 'role': 'admin'})}."
        self.assertEqual(anonymous.get('/api/token-lab/admin', headers={'Authorization': f'Bearer {unsigned}'}).status_code, 401)
        forbidden = anonymous.get('/api/token-lab/admin', headers={'Authorization': f'Bearer {token}'})
        self.assertEqual(forbidden.status_code, 403)
        expired = sign_jwt({'iss': JWT_ISSUER, 'sub': decoded['sub'], 'role': 'member', 'iat': 1, 'exp': 2}, SECRET)
        response = anonymous.get('/api/token-lab/profile', headers={'Authorization': f'Bearer {expired}'})
        self.assertEqual((response.status_code, response.json()['code']), (401, 'token_expired'))
        # Stateless JWT: logging out deletes the session, but the token stays valid until exp.
        self.client.post('/api/auth/logout', headers={'X-CSRF-Token': csrf})
        self.assertEqual(anonymous.get('/api/token-lab/profile', headers={'Authorization': f'Bearer {token}'}).status_code, 200)
        anonymous.close()

    def test_verify_jwt_rejects_bad_shapes(self):
        good = sign_jwt({'iss': JWT_ISSUER, 'sub': 'u1', 'role': 'member', 'iat': 1, 'exp': 100}, SECRET)
        self.assertEqual(verify_jwt(good, SECRET, 50)['sub'], 'u1')
        other_issuer = sign_jwt({'iss': 'someone-else', 'sub': 'u1', 'role': 'member', 'iat': 1, 'exp': 100}, SECRET)
        for token in ('abc', 'a.b', good + 'x', other_issuer, good.replace('.', '.!', 1)):
            with self.subTest(token=token[:20]):
                with self.assertRaises(TokenError):
                    verify_jwt(token, SECRET, 50)
        with self.assertRaises(TokenError) as raised:
            verify_jwt(good, SECRET, 100)
        self.assertEqual(raised.exception.code, 'token_expired')
        with self.assertRaises(TokenError):
            verify_jwt(good, b'another-secret-another-secret-12345', 50)


class GoogleOAuthTest(AuthTestCase):
    settings = AuthSettings(jwt_secret=SECRET, google_client_id='client-123.apps.googleusercontent.com',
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
        self.assertEqual(target, 'https://demo.example/s112321008/trading.html?login=google#auth')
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
        self.assertEqual(response.headers['location'], '../../../trading.html?login_error=google_not_configured#auth')


class CookieLabTest(AuthTestCase):
    def test_set_echo_and_delete_http_only_lab_cookie(self):
        response = self.client.post('/api/cookie-lab/cookie')
        header = response.headers['set-cookie']
        for attribute in ('s112321008_playground_lab=', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600'):
            self.assertIn(attribute, header)
        value = self.client.cookies.get('s112321008_playground_lab')
        self.assertNotIn(value, response.text)
        self.client.cookies.set('s112321008_playground_nickname', '%E5%B0%8F%E6%98%8E')
        self.client.cookies.set('other_student_session', 'should-not-be-listed')
        echo = self.client.get('/api/cookie-lab/echo')
        data = echo.json()
        self.assertTrue(data['lab_cookie_received'])
        self.assertFalse(data['session_cookie_received'])
        self.assertEqual(data['other_cookie_count'], 1)
        self.assertNotIn(value, echo.text)
        self.assertNotIn('other_student_session', echo.text)
        nickname = [item for item in data['cookies'] if item['name'].endswith('_nickname')][0]
        self.assertEqual(nickname['value'], '小明')
        deleted = self.client.delete('/api/cookie-lab/cookie')
        self.assertIn('Max-Age=0', deleted.headers['set-cookie'])
        self.assertFalse(self.client.get('/api/cookie-lab/echo').json()['lab_cookie_received'])


class SettingsTest(unittest.TestCase):
    def test_public_url_sets_cookie_path_and_origin(self):
        settings = AuthSettings.from_env({'PLAYGROUND_PUBLIC_URL': 'https://demo.wke.csie.ncnu.edu.tw/s112321008',
                                          'PLAYGROUND_COOKIE_SECURE': '0', 'PLAYGROUND_JWT_SECRET': 'short'})
        self.assertEqual(settings.cookie_path, '/s112321008/')
        self.assertEqual(settings.public_origin, 'https://demo.wke.csie.ncnu.edu.tw')
        self.assertFalse(settings.cookie_secure)
        self.assertEqual(len(settings.jwt_secret), 32)
        self.assertFalse(settings.google_enabled)
        self.assertEqual(AuthSettings.from_env({}).cookie_path, '/')
        self.assertEqual(AuthSettings.from_env({'PLAYGROUND_COOKIE_PATH': 'bad;path'}).cookie_path, '/')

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
