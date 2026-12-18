import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from server import create_app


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


if __name__ == '__main__':
    unittest.main()
