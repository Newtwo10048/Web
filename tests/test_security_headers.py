import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from server import allowed_clients_from_env, create_app


class BrowserSecurityHeadersTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.client = TestClient(create_app(Path(self.tmp.name) / 'security.sqlite3'))

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def test_html_and_api_responses_have_security_headers(self):
        for path in ('/', '/api/root', '/showcase.html', '/api/showcases'):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 200)
                policy = response.headers['content-security-policy']
                directives = dict(
                    directive.strip().split(None, 1)
                    for directive in policy.split(';') if directive.strip()
                )
                self.assertEqual(directives['script-src'], "'self'")
                self.assertIn("'self'", directives['frame-ancestors'])
                self.assertIn("'none'", directives['object-src'])
                self.assertEqual(response.headers['x-content-type-options'], 'nosniff')
                self.assertEqual(response.headers['x-frame-options'], 'SAMEORIGIN')
                self.assertEqual(response.headers['referrer-policy'], 'strict-origin-when-cross-origin')

    def test_static_files_are_revalidated_and_private_api_answers_stay_uncached(self):
        for path in ('/studio.html', '/js/auth.js', '/css/studio.css'):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.headers['cache-control'], 'no-cache')
                unchanged = self.client.get(path, headers={'If-None-Match': response.headers['etag']})
                self.assertEqual(unchanged.status_code, 304)  # revalidation is cheap when nothing changed
        self.assertEqual(self.client.get('/api/auth/me').headers['cache-control'], 'no-store')

    def test_api_documentation_is_not_public(self):
        for path in ('/docs', '/redoc', '/openapi.json'):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 404)

    def test_only_the_course_proxy_and_this_computer_may_connect(self):
        allowed = allowed_clients_from_env({'PLAYGROUND_PUBLIC_URL': 'https://example.test/app/'})
        app = create_app(Path(self.tmp.name) / 'gate.sqlite3', allowed_clients=allowed)
        for host, status in (('163.22.22.45', 200), ('127.0.0.1', 200), ('163.22.22.46', 403), ('10.0.0.8', 403)):
            for path in ('/', '/api/root'):
                with self.subTest(host=host, path=path):
                    client = TestClient(app, client=(host, 50000))
                    # A visitor cannot pretend to be the proxy with a header.
                    response = client.get(path, headers={'X-Forwarded-For': '163.22.22.45'})
                    self.assertEqual(response.status_code, status)

    def test_connection_limit_settings(self):
        public = {'PLAYGROUND_PUBLIC_URL': 'https://example.test/app/'}
        self.assertIsNone(allowed_clients_from_env({}))  # local development
        self.assertIsNone(allowed_clients_from_env({**public, 'PLAYGROUND_PROXY_IPS': '*'}))
        self.assertEqual(allowed_clients_from_env({**public, 'PLAYGROUND_PROXY_IPS': '10.0.0.1, 10.0.0.2'}),
                         {'127.0.0.1', '::1', '10.0.0.1', '10.0.0.2'})


if __name__ == '__main__':
    unittest.main()
