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
        for path in ('/', '/api/root'):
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


if __name__ == '__main__':
    unittest.main()
