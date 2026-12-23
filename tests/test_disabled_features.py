"""老師的提醒：前端隱藏不等於安全，駭客可以直接呼叫後端 API。
這裡不經過網頁，直接呼叫 API：停用的功能必須打不到，保留的主流程必須照常運作。"""
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from auth_api import AuthSettings
from server import create_app

LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}
PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 64

# {p}=專案 {t}=任務 {f}=檔案 {v}=版本 {w}=牌組 {b}=回饋
DISABLED_ROUTES = [
    ('開發日誌', 'GET', 'projects/{p}/devlogs'), ('開發日誌', 'POST', 'projects/{p}/devlogs'),
    ('開發日誌', 'PATCH', 'projects/{p}/devlogs/x'), ('開發日誌', 'DELETE', 'projects/{p}/devlogs/x'),
    ('團隊', 'GET', 'projects/{p}/team'), ('團隊', 'PATCH', 'projects/{p}/team/x'), ('團隊', 'DELETE', 'projects/{p}/team/me'),
    ('團隊', 'POST', 'projects/{p}/invites'), ('團隊', 'DELETE', 'projects/{p}/invites'), ('團隊', 'GET', 'invites/x'),
    ('團隊', 'POST', 'invites/x/accept'), ('團隊', 'POST', 'projects/{p}/presence'), ('團隊', 'GET', 'projects/{p}/activity'),
    ('團隊', 'GET', 'my-tasks'), ('團隊', 'GET', 'mentions'), ('團隊', 'POST', 'mentions/seen'),
    ('唯讀分享', 'POST', 'projects/{p}/share'), ('唯讀分享', 'DELETE', 'projects/{p}/share'), ('唯讀分享', 'GET', 'shared/x'),
    ('展示頁', 'GET', 'showcases'), ('展示頁', 'GET', 'showcases/me'), ('展示頁', 'PATCH', 'showcases/me'),
    ('展示頁', 'GET', 'showcases/playground'), ('追蹤', 'GET', 'following'), ('追蹤', 'PUT', 'following/playground'),
    ('追蹤', 'DELETE', 'following/playground'),
    ('回饋設定', 'PUT', 'projects/{p}/feedback-form'), ('回饋設定', 'POST', 'projects/{p}/feedback-link'),
    ('回饋設定', 'PATCH', 'projects/{p}/feedback/{b}'),
    ('階段', 'PATCH', 'projects/{p}/stage'), ('階段', 'PUT', 'projects/{p}/progress/stage-names'),
    ('階段', 'POST', 'projects/{p}/progress/rounds'), ('回顧', 'PUT', 'projects/{p}/progress/retro'),
    ('里程碑', 'POST', 'projects/{p}/milestones'), ('里程碑', 'PATCH', 'projects/{p}/milestones/x'),
    ('里程碑', 'DELETE', 'projects/{p}/milestones/x'),
    ('檔案與連結', 'GET', 'projects/{p}/links'), ('檔案與連結', 'POST', 'projects/{p}/links'),
    ('檔案與連結', 'DELETE', 'projects/{p}/links/x'),
    ('版本', 'GET', 'projects/{p}/versions/history'), ('版本', 'POST', 'projects/{p}/versions/ready'),
    ('版本', 'GET', 'projects/{p}/versions/{v}/download'),
    ('GDD 版本紀錄', 'GET', 'projects/{p}/workspace/revisions'), ('GDD 版本紀錄', 'GET', 'projects/{p}/workspace/revisions/1'),
    ('任務', 'GET', 'projects/{p}/tasks/{t}/activity'), ('任務', 'POST', 'projects/{p}/tasks/{t}/comments'),
    ('任務', 'DELETE', 'projects/{p}/tasks/{t}/comments/x'), ('Email 通知', 'POST', 'preferences/test-email'), ('任務', 'POST', 'projects/{p}/tasks/import'),
    ('測試者', 'GET', 'projects/{p}/playtests-testers'), ('測試者', 'POST', 'projects/{p}/playtests-testers'),
    ('測試者', 'PATCH', 'projects/{p}/playtests-testers/x'), ('測試者', 'DELETE', 'projects/{p}/playtests-testers/x'),
    ('素材庫', 'GET', 'projects/{p}/files'), ('素材庫', 'GET', 'projects/{p}/files/refs'), ('素材庫', 'GET', 'projects/{p}/files/usage'),
    ('素材庫', 'PATCH', 'projects/{p}/files/{f}'), ('素材庫', 'DELETE', 'projects/{p}/files/{f}'),
    ('牌組版本', 'GET', 'works/{w}/versions'), ('牌組版本', 'POST', 'works/{w}/versions'), ('牌組版本', 'DELETE', 'works/{w}/versions/x'),
    ('靈感畫布', 'PUT', 'works/{w}/canvas'), ('靈感畫布', 'GET', 'works/{w}/snapshots'), ('靈感畫布', 'POST', 'works/{w}/snapshots'),
    ('靈感畫布', 'GET', 'works/{w}/snapshots/x'), ('靈感畫布', 'DELETE', 'works/{w}/snapshots/x'),
]


class DisabledFeaturesTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.app = create_app(Path(self.directory.name) / 'test.sqlite3', AuthSettings())
        self.client, self.headers = self.login()

    def tearDown(self):
        self.client.close()
        self.directory.cleanup()

    def login(self):
        client = TestClient(self.app, base_url='https://testserver')
        return client, {'X-CSRF-Token': client.post('/api/auth/demo-login', json=LOGIN).json()['csrf_token']}

    def call(self, method, path, body=None, client=None, headers=None, **more):
        return (client or self.client).request(method, f'/api/{path}', headers=headers or self.headers, json=body, **more)

    def ok(self, method, path, body=None, status=200):
        answer = self.call(method, path, body)
        self.assertEqual(answer.status_code, status, answer.text)
        return answer.json()

    def upload(self, project, content, query='name=card.png'):
        return self.client.post(f'/api/projects/{project}/files?{query}', headers=self.headers, content=content)

    def make(self):
        """用保留的功能做出一整套資料：專案 → GDD → 卡牌 → 牌組 → 試玩 → 任務 → 完成版本 → 回饋。"""
        p = self.ok('POST', 'projects', {'name': '測試專案', 'genre': 'card', 'template': False}, 201)['id']
        self.ok('PUT', f'projects/{p}/workspace', {'gdd': {'premise': '一句話'}, 'updated_at': None})
        f = self.upload(p, PNG)
        self.assertEqual(f.status_code, 201, f.text)
        f = f.json()['id']
        card = self.ok('POST', 'works', {'kind': 'card', 'name': '月光', 'project_id': p, 'cost': 2, 'image': f,
                                         'attributes': [{'name': '攻擊', 'value': '3'}]}, 201)
        self.assertEqual(self.client.get('/' + card['image_url']).status_code, 200)
        self.ok('PATCH', f"works/{card['id']}", {'cost': 1, 'reason': '太貴'})
        self.assertEqual(self.ok('GET', f"works/{card['id']}/history")['items'][0]['reason'], '太貴')
        deck = self.ok('POST', 'works', {'kind': 'deck', 'name': '起始牌組', 'project_id': p}, 201)
        self.ok('PUT', f"works/{deck['id']}/deck", {'cards': [{'card_id': card['id'], 'quantity': 2}], 'updated_at': deck['updated_at']})
        test = self.ok('POST', f'projects/{p}/playtests', {'played_on': '2026-12-23', 'players': 3, 'deck_id': deck['id'],
                                                           'decisions': '降低費用'}, 201)
        flow = self.ok('GET', f'projects/{p}/workflow')
        made = self.ok('POST', f'projects/{p}/tasks', {'id': 'task-1', 'title': '降低費用', 'playtest_id': test['id'],
                                                       'playtest_decision': '降低費用', 'updated_at': flow['updated_at']}, 201)
        made = self.ok('PATCH', f'projects/{p}/tasks/task-1', {'status': 'done', 'issue_severity': 'major', 'updated_at': made['updated_at']})
        self.assertEqual(made['task']['status'], 'done')
        version = self.ok('POST', f'projects/{p}/versions/finish', {'number': 1, 'notes': '第一版'}, 201)['finished']
        self.assertEqual(self.ok('GET', f"projects/{p}/versions/{version['id']}")['snapshot']['cards'][0]['name'], '月光')
        self.assertEqual(self.client.get(f"/api/projects/{p}/versions/{version['id']}/images/{f}").status_code, 200)
        ref = self.ok('GET', f'projects/{p}/feedback')['ref']
        guest = TestClient(self.app, base_url='https://testserver')
        self.assertEqual(guest.post(f'/api/feedback-forms/{ref}', json={'message': '好玩'}).status_code, 201)
        b = self.ok('GET', f'projects/{p}/feedback')['items'][0]['id']
        return {'p': p, 't': 'task-1', 'f': f, 'v': version['id'], 'w': deck['id'], 'b': b, 'card': card['id']}

    def test_disabled_routes_do_not_exist_even_for_a_signed_in_owner(self):
        ids = self.make()
        for feature, method, path in DISABLED_ROUTES:
            with self.subTest(feature=feature, method=method, path=path):
                answer = self.call(method, path.format(**ids), None if method == 'GET' else {})
                self.assertIn(answer.status_code, (404, 405), answer.text)

    def test_public_works_are_not_listed_to_others(self):
        ids = self.make()
        db = sqlite3.connect(self.app.state.database_path)
        with db:
            db.execute('UPDATE works SET is_public = 1')
        db.close()
        guest = TestClient(self.app, base_url='https://testserver')
        self.assertEqual(guest.get('/api/works').json()['items'], [])
        self.assertIn(ids['card'], [item['id'] for item in self.ok('GET', 'works')['items']])

    def test_disabled_fields_are_rejected(self):
        ids = self.make()
        flow = self.ok('GET', f"projects/{ids['p']}/workflow")['updated_at']
        project, task = f"projects/{ids['p']}", f"projects/{ids['p']}/tasks/task-1"
        for method, path, body in [
                *[('PATCH', project, {key: value}) for key, value in {
                    'is_public': True, 'tagline': 'x', 'stage': 'done', 'summary': 'x', 'age_min': 8, 'target_date': '2027-01-01',
                    'cover_file_id': ids['f'], 'columns': [{'id': 'a', 'title': 'a', 'status': 'todo'}]}.items()],
                ('POST', 'projects', {'name': 'x', 'genre': 'card', 'is_public': True}),
                *[('PATCH', task, {key: value, 'updated_at': flow}) for key, value in {
                    'checklist': [], 'priority': 'high', 'assignee': 'x', 'estimate_minutes': 5, 'spent_minutes': 5, 'blocked_by': [],
                    'recurrence': 'weekly', 'refs': [], 'links': []}.items()],
                *[('POST', f'{project}/versions/finish', {'number': 2, key: value}) for key, value in {
                    'devlog': True, 'public': True, 'is_release': True, 'known_issues': 'x'}.items()],
                ('POST', 'works', {'kind': 'canvas', 'name': 'x'}), ('PATCH', f"works/{ids['card']}", {'relations': []}),
                ('POST', 'works', {'kind': 'deck', 'name': 'x', 'is_public': True}), ('PATCH', f"works/{ids['card']}", {'is_public': True}),
                ('POST', f'{project}/playtests', {'played_on': '2026-12-23', 'tester_ids': []})]:
            with self.subTest(path=path, body=body):
                self.assertEqual(self.call(method, path, body).status_code, 422)
        self.assertEqual(self.call('PUT', 'preferences', {'email_due': True}).status_code, 422)
        self.assertEqual(self.call('PUT', 'preferences', {'reduce_motion': True}).status_code, 422)
        for format in ('json', 'md', 'doc', 'blind'):
            self.assertEqual(self.client.get(f'/api/{project}/export?format={format}').status_code, 422)
        self.assertEqual(self.client.get(f'/api/{project}/export?format=zip').status_code, 200)
        self.assertEqual(self.upload(ids['p'], b'%PDF-1.4\n').status_code, 415)
        self.assertEqual(self.upload(ids['p'], PNG, 'task=task-1').status_code, 404)
        self.assertFalse(self.upload(ids['p'], PNG, 'name=a.png&public=1').json()['is_public'])

    def test_kept_features_still_need_login_ownership_and_csrf(self):
        ids = self.make()
        other, other_headers = self.login()
        guest = TestClient(self.app, base_url='https://testserver')
        for path in ('workspace', 'workflow', 'tasks', 'playtests', 'versions', 'feedback', 'progress', 'export', f"files/{ids['f']}"):
            with self.subTest(path=path):
                self.assertEqual(guest.get(f"/api/projects/{ids['p']}/{path}").status_code, 401)
                self.assertEqual(other.get(f"/api/projects/{ids['p']}/{path}").status_code, 404)
        for path in (f"projects/{ids['p']}", f"works/{ids['card']}"):
            self.assertEqual(self.client.request('DELETE', f'/api/{path}').status_code, 403)   # 沒有 CSRF token
            self.assertEqual(self.call('DELETE', path, client=other, headers=other_headers).status_code, 404)
            self.assertEqual(self.client.request('DELETE', f'/api/{path}', headers={**self.headers, 'Origin': 'https://evil.example'}).status_code, 403)

    def test_sample_duplicate_trash_and_restore(self):
        ids = self.make()
        self.ok('POST', 'projects/sample', status=201)
        self.ok('POST', f"projects/{ids['p']}/duplicate", status=201)
        self.ok('DELETE', f"projects/{ids['p']}")
        self.assertEqual(self.call('GET', f"projects/{ids['p']}/tasks").status_code, 404)
        self.ok('POST', f"project-trash/{ids['p']}/restore")
        self.assertEqual(len(self.ok('GET', f"projects/{ids['p']}/tasks")['items']), 1)


if __name__ == '__main__':
    unittest.main()
