"""Task details and attachments, playtests, works that belong to projects, card details, and project export."""
from contextlib import closing
from io import BytesIO
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from auth_api import AuthSettings
from server import create_app

LOGIN = {'email': 'learner@example.com', 'password': 'practice-only-123'}
PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 64
PDF = b'%PDF-1.4\n%test\n'


class ProjectExtrasTest(unittest.TestCase):
    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_asset_references_list_every_place_a_file_is_used(self):
        pid = self.project()['id']
        base = f'/api/projects/{pid}'
        used = self.upload(pid, PNG, task='', name='主視覺.png').json()['id']
        unused = self.upload(pid, PNG, task='', name='沒用到.png').json()['id']
        self.client.patch(base, headers=self.headers, json={'cover_file_id': used})
        link = f'![主視覺]({base[1:]}/files/{used})'
        saved = self.client.put(f'{base}/workspace', headers=self.headers, json={
            'idea': '', 'gdd': {'world': link}, 'sections': [{'id': 'art', 'title': '美術方向', 'text': link}], 'updated_at': None})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.client.post(f'{base}/devlogs', headers=self.headers, json={'title': '第一張圖', 'text': f'[[image:{used}]]'})
        canvas = self.client.post('/api/works', headers=self.headers, json={'kind': 'canvas', 'name': '構想板', 'project_id': pid}).json()
        self.client.put(f'/api/works/{canvas["id"]}/canvas', headers=self.headers, json={
            'nodes': [{'id': 'n1', 'text': '圖', 'x': 0, 'y': 0, 'type': 'idea', 'image': used}], 'edges': [], 'updated_at': canvas['updated_at']})
        card = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '月光旅人', 'cost': 1, 'card_type': '角色', 'project_id': pid, 'image': used})
        self.assertEqual(card.status_code, 201, card.text)
        refs = self.client.get(f'{base}/files/refs')
        self.assertEqual(refs.status_code, 200, refs.text)
        items = refs.json()['items']
        self.assertEqual(items[unused], [])
        self.assertEqual(items[used], [{'kind': 'cover'}, {'kind': 'gdd', 'key': 'world'},
                                       {'kind': 'gdd', 'key': 'art', 'name': '美術方向'}, {'kind': 'devlog', 'name': '第一張圖'},
                                       {'kind': 'canvas', 'name': '構想板'}, {'kind': 'card', 'name': '月光旅人'}])
        guest = TestClient(self.app, base_url='https://testserver')
        self.assertEqual(guest.get(f'{base}/files/refs').status_code, 401)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_shared_log_images_obey_publication_and_project_permissions(self):
        pid = self.project()['id']
        picture = self.upload(pid, PNG, task='', name='共用圖片.png').json()
        image_id = picture['id']
        base = f'/api/projects/{pid}'
        token = f'[[image:{image_id}]]'
        log = self.client.post(f'{base}/devlogs', headers=self.headers,
                               json={'title': '圖片日誌', 'text': f'修改前\n{token}\n修改後', 'is_public': True})
        self.assertEqual(log.status_code, 201, log.text)
        self.assertEqual(log.json()['images'][0]['id'], image_id)
        other = self.project()['id']
        bad = self.client.post(f'/api/projects/{other}/devlogs', headers=self.headers,
                               json={'title': '跨專案', 'text': token})
        self.assertEqual(bad.status_code, 422)
        self.client.patch(base, headers=self.headers, json={'is_public': True})
        showcase = lambda: self.client.get('/api/showcases/me').json()['projects'][0]['devlogs'][0]
        self.assertEqual(showcase()['images'], [])
        guest = TestClient(self.app, base_url='https://testserver')
        self.assertEqual(guest.get(f'/api/public-files/{image_id}').status_code, 404)
        canvas = self.client.post('/api/works', headers=self.headers, json={'kind': 'canvas', 'name': '圖片畫布', 'project_id': pid, 'is_public': True}).json()
        saved = self.client.put(f'/api/works/{canvas["id"]}/canvas', headers=self.headers,
            json={'nodes': [{'id': 'image-node', 'text': '草圖', 'x': 10, 'y': 10, 'type': 'idea', 'image': image_id}], 'edges': [], 'updated_at': canvas['updated_at']})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(guest.get(f'/api/works/{canvas["id"]}').json()['nodes'][0]['image'], '')
        self.client.patch(f'{base}/files/{image_id}', headers=self.headers, json={'is_public': True})
        self.assertEqual(showcase()['images'][0]['url'], f'api/public-files/{image_id}')
        self.assertEqual(guest.get(f'/api/works/{canvas["id"]}').json()['nodes'][0]['image_url'], f'api/public-files/{image_id}')
        self.assertEqual(guest.get(f'/api/public-files/{image_id}').content, PNG)
        self.client.patch(f'{base}/files/{image_id}', headers=self.headers, json={'is_public': False})
        self.assertEqual(showcase()['images'], [])
        self.assertEqual(guest.get(f'/api/public-files/{image_id}').status_code, 404)
        self.assertEqual(guest.get(f'/api/works/{canvas["id"]}').json()['nodes'][0]['image'], '')
        self.assertEqual(guest.get(f'{base}/files/{image_id}').status_code, 401)
        guest.close()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'extras.sqlite3'
        self.app = create_app(self.db, settings=AuthSettings())
        self.client = TestClient(self.app, base_url='https://testserver')
        self.headers = self.login(self.client)

    def tearDown(self):
        self.client.close()
        self.tmp.cleanup()

    def login(self, client):
        response = client.post('/api/auth/demo-login', json=LOGIN)
        self.assertEqual(response.status_code, 200, response.text)
        return {'X-CSRF-Token': response.json()['csrf_token']}

    def project(self, client=None, headers=None, name='月面城市'):
        client, headers = client or self.client, headers or self.headers
        created = client.post('/api/projects', headers=headers, json={'name': name, 'genre': 'card'})
        self.assertEqual(created.status_code, 201, created.text)
        return created.json()

    def version(self, project_id):
        return self.client.get(f'/api/projects/{project_id}/workflow').json()['updated_at']

    def add_task(self, project_id, task_id='t1', **values):
        response = self.client.post(f'/api/projects/{project_id}/tasks', headers=self.headers, json={
            'id': task_id, 'title': '畫卡面草圖', 'updated_at': self.version(project_id), **values})
        return response

    def upload(self, project_id, data, task='t1', name='草圖.png', client=None, headers=None):
        client, headers = client or self.client, headers or self.headers
        return client.post(f'/api/projects/{project_id}/files', params={'task': task, 'name': name},
                           headers={**headers, 'Content-Type': 'application/octet-stream'}, content=data)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_task_description_and_links(self):
        project = self.project()
        created = self.add_task(project['id'], description='第一行\n第二行',
                                links=[{'title': '參考規則', 'url': 'https://example.com/rules'}])
        self.assertEqual(created.status_code, 201, created.text)
        task = created.json()['task']
        self.assertEqual(task['description'], '第一行\n第二行')
        self.assertEqual(task['links'], [{'title': '參考規則', 'url': 'https://example.com/rules'}])
        self.assertEqual(task['attachments'], [])
        for bad in ('javascript:alert(1)', 'ftp://example.com/x', 'https://user:pw@example.com/'):
            response = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                         json={'links': [{'url': bad}], 'updated_at': created.json()['updated_at']})
            self.assertEqual(response.status_code, 422, bad)
            self.assertIn('links', response.json()['errors'])
        updated = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers, json={
            'description': '改過的描述', 'links': [], 'updated_at': created.json()['updated_at']})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()['task']['description'], updated.json()['task']['links']), ('改過的描述', []))
        listed = self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]
        self.assertEqual(listed['description'], '改過的描述')
        too_long = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                     json={'description': 'x' * 2001, 'updated_at': updated.json()['updated_at']})
        self.assertEqual(too_long.status_code, 422)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_attachments_are_private_typed_and_survive_an_undo(self):
        project = self.project()
        self.assertEqual(self.add_task(project['id']).status_code, 201)
        picture = self.upload(project['id'], PNG)
        self.assertEqual(picture.status_code, 201, picture.text)
        self.assertEqual((picture.json()['mime'], picture.json()['name'], picture.json()['task_id']),
                         ('image/png', '草圖.png', 't1'))
        document = self.upload(project['id'], PDF, name='規則草稿.txt')
        self.assertEqual((document.json()['mime'], document.json()['name']), ('application/pdf', '規則草稿.pdf'))
        for refused in (b'<svg xmlns="http://www.w3.org/2000/svg"></svg>', b'<html><script>alert(1)</script>', b'hello'):
            self.assertEqual(self.upload(project['id'], refused).status_code, 415)
        self.assertEqual(self.upload(project['id'], PNG + b'\x00' * (5 * 1024 * 1024)).status_code, 413)
        self.assertEqual(self.upload(project['id'], PNG, task='missing').status_code, 404)
        no_csrf = self.client.post(f"/api/projects/{project['id']}/files", params={'task': 't1'}, content=PNG)
        self.assertEqual(no_csrf.status_code, 403)

        served = self.client.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}")
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served.content, PNG)
        self.assertEqual(served.headers['content-type'], 'image/png')
        self.assertIn('sandbox', served.headers['content-security-policy'])
        self.assertTrue(served.headers['content-disposition'].startswith('inline'))
        pdf = self.client.get(f"/api/projects/{project['id']}/files/{document.json()['id']}")
        self.assertTrue(pdf.headers['content-disposition'].startswith('attachment'))

        task = self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]
        self.assertEqual([item['name'] for item in task['attachments']], ['草圖.png', '規則草稿.pdf'])

        with TestClient(self.app, base_url='https://testserver') as other:
            other_headers = self.login(other)
            self.assertEqual(other.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}").status_code, 404)
            self.assertEqual(self.upload(project['id'], PNG, client=other, headers=other_headers).status_code, 404)

        # Deleting the task keeps its files, so 「復原」 (the same id) brings the pictures back.
        deleted = self.client.request('DELETE', f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                      json={'updated_at': self.version(project['id'])})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.add_task(project['id']).json()['task']['attachments'][0]['name'], '草圖.png')

        removed = self.client.delete(f"/api/projects/{project['id']}/files/{picture.json()['id']}", headers=self.headers)
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}/files/{picture.json()['id']}").status_code, 404)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / picture.json()['id']).exists())

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_orphaned_attachments_go_at_the_next_start_and_projects_take_theirs(self):
        project = self.project()
        self.add_task(project['id'])
        kept = self.upload(project['id'], PNG).json()['id']
        self.client.request('DELETE', f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                            json={'updated_at': self.version(project['id'])})
        create_app(self.db, settings=AuthSettings())  # a restart
        self.assertFalse((Path(self.tmp.name) / 'uploads' / kept).exists())

        self.add_task(project['id'], task_id='t2')
        second = self.upload(project['id'], PNG, task='t2').json()['id']
        self.assertEqual(self.client.delete(f"/api/projects/{project['id']}", headers=self.headers).status_code, 200)
        # 需求 20: the project waits in the trash with its file; emptying the trash removes the file.
        self.assertTrue((Path(self.tmp.name) / 'uploads' / second).exists())
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM project_files').fetchone()[0], 0)
        self.assertEqual(self.client.delete(f"/api/project-trash/{project['id']}", headers=self.headers).status_code, 200)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / second).exists())

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_trash_restores_everything_and_duplicates_copy_the_work(self):
        project = self.project()
        pid = project['id']
        self.add_task(pid, description='筆記')
        file_id = self.upload(pid, PNG).json()['id']
        self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={
            'tags': ['TRPG'], 'players_min': 2, 'players_max': 4, 'play_minutes': 45, 'cover_file_id': file_id})
        self.client.post(f'/api/projects/{pid}/devlogs', headers=self.headers, json={'title': '第一篇'})
        card = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '氧氣', 'project_id': pid, 'cost': 1, 'card_type': '資源', 'symbol': 'O'}).json()
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '起始', 'project_id': pid}).json()
        self.client.put(f"/api/works/{deck['id']}/deck", headers=self.headers,
                        json={'cards': [{'card_id': card['id'], 'quantity': 3}], 'updated_at': deck['updated_at']})
        copy = self.client.post(f'/api/projects/{pid}/duplicate', headers=self.headers)
        self.assertEqual(copy.status_code, 201, copy.text)
        copy_id = copy.json()['id']
        mine = {item['id']: item for item in self.client.get('/api/member/projects').json()['items']}
        self.assertEqual(mine[copy_id]['name'], '月面城市（副本）')
        self.assertEqual(mine[copy_id]['tags'], ['TRPG'])
        self.assertIsNone(mine[copy_id]['cover_file_id'])
        self.assertEqual(mine[pid]['task_count'], 1)
        works = self.client.get('/api/works').json()['items']
        copied = [w for w in works if w.get('project_id') == copy_id]
        self.assertEqual(sorted(w['kind'] for w in copied), ['card', 'deck'])
        copied_deck = next(w for w in copied if w['kind'] == 'deck')
        copied_card = next(w for w in copied if w['kind'] == 'card')
        self.assertEqual(copied_deck['cards'], {copied_card['id']: 3})

        self.client.delete(f'/api/projects/{pid}', headers=self.headers)
        trash = self.client.get('/api/project-trash').json()['items']
        self.assertEqual([item['id'] for item in trash], [pid])
        self.assertEqual(self.client.get(f'/api/projects/{pid}/tasks').status_code, 404)
        self.assertIsNone(next(w for w in self.client.get('/api/works').json()['items'] if w['id'] == card['id'])['project_id'])
        restored = self.client.post(f'/api/project-trash/{pid}/restore', headers=self.headers)
        self.assertEqual(restored.status_code, 200, restored.text)
        tasks = self.client.get(f'/api/projects/{pid}/tasks').json()['items']
        self.assertEqual(tasks[0]['description'], '筆記')
        self.assertEqual(tasks[0]['attachments'][0]['id'], file_id)
        self.assertEqual(len(self.client.get(f'/api/projects/{pid}/devlogs').json()['items']), 1)
        mine = {item['id']: item for item in self.client.get('/api/member/projects').json()['items']}
        self.assertEqual((mine[pid]['players_min'], mine[pid]['cover_file_id']), (2, file_id))
        self.assertEqual(next(w for w in self.client.get('/api/works').json()['items'] if w['id'] == card['id'])['project_id'], pid)
        self.assertEqual(self.client.get('/api/project-trash').json()['items'], [])

    def test_templates_archive_and_project_facts(self):
        made = self.client.post('/api/projects', headers=self.headers, json={'name': '版圖', 'genre': 'board', 'template': True,
                                                                             'players_min': 2, 'players_max': 5})
        self.assertEqual(made.status_code, 201, made.text)
        pid = made.json()['id']
        self.assertEqual(made.json()['players_max'], 5)
        self.assertEqual(len(self.client.get(f'/api/projects/{pid}/tasks').json()['items']), 4)
        self.assertIn('配件', self.client.get(f'/api/projects/{pid}/workspace').json()['gdd']['mechanics'])
        bad = self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'players_min': 6})
        self.assertEqual(bad.status_code, 422)
        version = self.client.get(f'/api/projects/{pid}/workflow').json()['updated_at']
        archived = self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'archived': True, 'platform': 'PC'})
        self.assertTrue(archived.json()['archived'])
        self.assertEqual(self.client.get(f'/api/projects/{pid}/workflow').json()['updated_at'], version)
        cleared = self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'players_min': None})
        self.assertIsNone(cleared.json()['players_min'])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_demo_logout_removes_attachments(self):
        project = self.project()
        self.add_task(project['id'])
        file_id = self.upload(project['id'], PNG).json()['id']
        self.assertEqual(self.client.post('/api/auth/logout', headers=self.headers).status_code, 200)
        self.assertFalse((Path(self.tmp.name) / 'uploads' / file_id).exists())

    def test_playtests_and_tasks_from_them(self):
        project = self.project()
        base = f"/api/projects/{project['id']}/playtests"
        created = self.client.post(base, headers=self.headers, json={
            'played_on': '2026-12-17', 'players': 3, 'minutes': 45, 'version': '規則 v0.3',
            'result': '合作勝利', 'notes': '隕石太早出現', 'decisions': '隕石延後兩回合\n氧氣卡加一張'})
        self.assertEqual(created.status_code, 201, created.text)
        playtest = created.json()
        self.assertEqual((playtest['players'], playtest['task_count']), (3, 0))
        self.assertEqual(self.client.post(base, headers=self.headers, json={'played_on': '2026-12-18', 'players': 0}).status_code, 422)
        task = self.add_task(project['id'], title='隕石延後兩回合', playtest_id=playtest['id'], playtest_decision='隕石延後兩回合')
        self.assertEqual(task.status_code, 201, task.text)
        self.assertEqual(task.json()['task']['playtest_id'], playtest['id'])
        renamed = self.client.patch(f"/api/projects/{project['id']}/tasks/t1", headers=self.headers,
                                    json={'title': '調整隕石時機', 'status': 'done', 'issue_severity': 'major',
                                          'issue_frequency': 'often', 'issue_reproduction': '前三回合抽到隕石', 'updated_at': task.json()['updated_at']})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()['task']['playtest_decision'], '隕石延後兩回合')
        self.assertEqual(renamed.json()['task']['issue_frequency'], 'often')
        duplicate = self.add_task(project['id'], task_id='t2', playtest_id=playtest['id'], playtest_decision='隕石延後兩回合')
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(self.add_task(project['id'], task_id='t9', playtest_id='nope').status_code, 404)
        listed = self.client.get(base).json()['items']
        self.assertEqual(listed[0]['task_count'], 1)

        updated = self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                    json={'minutes': None, 'result': '失敗', 'updated_at': playtest['updated_at']})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()['minutes'], updated.json()['result']), (None, '失敗'))
        stale = self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                  json={'result': '舊分頁', 'updated_at': playtest['updated_at']})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.client.patch(f"{base}/{playtest['id']}", headers=self.headers,
                                           json={'notes': None, 'updated_at': updated.json()['updated_at']}).status_code, 422)

        with TestClient(self.app, base_url='https://testserver') as other:
            self.login(other)
            self.assertEqual(other.get(base).status_code, 404)

        followup = self.client.post(base, headers=self.headers, json={'played_on': '2026-12-18',
            'followups': [{'task_id': 't1', 'outcome': 'improved', 'note': '玩家有足夠時間準備'}]})
        self.assertEqual(followup.status_code, 201, followup.text)
        self.assertEqual(followup.json()['followups'][0]['outcome'], 'improved')
        invalid = self.client.post(base, headers=self.headers, json={'played_on': '2026-12-18',
            'followups': [{'task_id': 'unknown', 'outcome': 'resolved'}]})
        self.assertEqual(invalid.status_code, 422)

        self.assertEqual(self.client.delete(f"{base}/{playtest['id']}", headers=self.headers).status_code, 200)
        self.assertIsNone(self.client.get(f"/api/projects/{project['id']}/tasks").json()['items'][0]['playtest_id'])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_works_belong_to_projects_and_cards_have_details(self):
        project = self.project()
        card = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '氧氣補給', 'project_id': project['id'], 'card_type': '事件', 'cost': 2,
            'effect': '所有玩家回復 1 點氧氣。\n本回合不能再使用事件卡。',
            'attributes': [{'name': '稀有度', 'value': '普通'}, {'name': '陣營', 'value': '城市'}]})
        self.assertEqual(card.status_code, 201, card.text)
        body = card.json()
        self.assertEqual((body['project_id'], body['type'], body['game']), (project['id'], '事件', 'A'))
        self.assertEqual(body['attributes'][1], {'name': '陣營', 'value': '城市'})
        self.assertIn('本回合', body['effect'])
        bad = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': 'x', 'attributes': [{'name': '', 'value': '1'}]})
        self.assertEqual(bad.status_code, 422)
        self.assertIn('attributes', bad.json()['errors'])

        with TestClient(self.app, base_url='https://testserver') as other:
            other_headers = self.login(other)
            foreign = self.project(other, other_headers, name='別人的專案')
            refused = other.post('/api/works', headers=other_headers, json={
                'kind': 'canvas', 'name': '偷放', 'project_id': project['id']})
            self.assertEqual(refused.status_code, 404)
            self.assertEqual(self.client.patch(f"/api/works/{body['id']}", headers=self.headers,
                                               json={'project_id': foreign['id']}).status_code, 404)
            self.client.patch(f"/api/works/{body['id']}", headers=self.headers, json={'is_public': True})
            seen = next(item for item in other.get('/api/works').json()['items'] if item['id'] == body['id'])
            self.assertIsNone(seen['project_id'], 'other people never learn the project')
            self.assertEqual(seen['effect'], body['effect'])

        moved = self.client.patch(f"/api/works/{body['id']}", headers=self.headers,
                                  json={'project_id': '', 'card_type': '地點', 'attributes': []})
        self.assertEqual(moved.status_code, 200, moved.text)
        self.assertEqual((moved.json()['project_id'], moved.json()['type'], moved.json()['attributes']), (None, '地點', []))

        # Decks no longer care about the old games A/B/C: any own card (or public card) goes in.
        legacy = self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '舊卡', 'game': 'B'})
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '牌組', 'game': 'A',
                                                                          'project_id': project['id']}).json()
        saved = self.client.put(f"/api/works/{deck['id']}/deck", headers=self.headers, json={
            'cards': [{'card_id': legacy.json()['id'], 'quantity': 2}, {'card_id': body['id'], 'quantity': 3}],
            'updated_at': deck['updated_at']})
        self.assertEqual(saved.status_code, 200, saved.text)

        # Deleting the project keeps the works, outside any project.
        self.client.patch(f"/api/works/{body['id']}", headers=self.headers, json={'project_id': project['id']})
        self.client.delete(f"/api/projects/{project['id']}", headers=self.headers)
        kept = {item['id']: item for item in self.client.get('/api/works').json()['items']}
        self.assertIsNone(kept[body['id']]['project_id'])
        self.assertIsNone(kept[deck['id']]['project_id'])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_devlog_is_private_until_both_it_and_the_project_are_public(self):
        project = self.project()
        path = f"/api/projects/{project['id']}/devlogs"
        first = self.client.post(path, headers=self.headers, json={'title': '進入原型', 'text': '先做 12 張卡。'})
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(first.json()['stage'], 'idea')
        self.assertFalse(first.json()['is_public'])
        self.assertEqual(self.client.post(path, headers=self.headers, json={'title': ''}).status_code, 422)
        self.assertEqual(self.client.post(path, headers=self.headers, json={'title': 'a\nb'}).status_code, 422)
        second = self.client.post(path, headers=self.headers, json={'title': '第一次試玩', 'is_public': True}).json()
        self.assertEqual([log['title'] for log in self.client.get(path).json()['items']], ['第一次試玩', '進入原型'])
        showcase = lambda: self.client.get('/api/showcases/me').json()
        self.assertEqual(showcase()['projects'], [])  # the project itself is still private
        self.client.patch(f"/api/projects/{project['id']}", headers=self.headers, json={'is_public': True})
        public = showcase()['projects'][0]['devlogs']
        self.assertEqual([log['title'] for log in public], ['第一次試玩'])
        self.assertEqual(set(public[0]), {'title', 'text', 'stage', 'created_at', 'images'})
        edited = self.client.patch(f"{path}/{first.json()['id']}", headers=self.headers, json={'is_public': True, 'text': '改成 10 張。'})
        self.assertEqual(edited.json()['text'], '改成 10 張。')
        self.assertEqual(len(showcase()['projects'][0]['devlogs']), 2)
        self.assertEqual(self.client.delete(f"{path}/{second['id']}", headers=self.headers).status_code, 200)
        self.assertIn('進入原型', self.client.get(f"/api/projects/{project['id']}/export?format=md").text)
        # Someone else's project is not found, and deleting the project removes its log.
        other = TestClient(self.app, base_url='https://testserver')
        self.login(other)
        self.assertEqual(other.get(path).status_code, 404)
        other.close()
        self.client.delete(f"/api/projects/{project['id']}", headers=self.headers)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM project_devlogs').fetchone()[0], 0)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_public_files_feedback_follows_and_handles(self):
        project = self.project()
        pid = project['id']
        cover = self.upload(pid, PNG, task='', name='封面.png').json()['id']
        rules = self.client.post(f'/api/projects/{pid}/files', params={'name': '規則.pdf', 'public': '1'},
                                 headers={**self.headers, 'Content-Type': 'application/octet-stream'}, content=PDF).json()
        self.assertTrue(rules['is_public'])
        self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'cover_file_id': cover, 'tags': ['合作']})
        anonymous = TestClient(self.app, base_url='https://testserver')
        self.assertEqual(anonymous.get(f'/api/public-files/{cover}').status_code, 404)   # project still private
        self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'is_public': True})
        self.assertEqual(anonymous.get(f'/api/public-files/{cover}').status_code, 200)
        self.assertEqual(anonymous.get(f"/api/public-files/{rules['id']}").status_code, 200)
        mine = self.client.get('/api/showcases/me').json()
        shown = mine['projects'][0]
        self.assertEqual(shown['cover'], f'api/public-files/{cover}')
        self.assertEqual([item['name'] for item in shown['downloads']], ['規則.pdf'])
        self.assertEqual(shown['tags'], ['合作'])
        ref = shown['feedback_ref']
        # Anyone with the link answers; nothing shows publicly until the owner approves it.
        self.assertEqual(anonymous.get(f'/api/feedback-forms/{ref}').json()['name'], '月面城市')
        self.assertEqual(anonymous.post(f'/api/feedback-forms/{ref}', json={}).status_code, 422)
        sent = anonymous.post(f'/api/feedback-forms/{ref}', json={'name': '小明', 'rating': 4, 'liked': '節奏很快',
                                                                    'stuck': '隕石規則', 'wants_playtest': True})
        self.assertEqual(sent.status_code, 201, sent.text)
        anonymous.post(f'/api/feedback-forms/{ref}', json={'rating': 2, 'website': 'spam'})
        listed = self.client.get(f'/api/projects/{pid}/feedback').json()
        self.assertEqual(listed['summary'], {'count': 1, 'average': 4.0, 'wants_playtest': 1, 'pending': 1})
        self.assertEqual(self.client.get('/api/showcases/me').json()['projects'][0]['feedback'], [])
        self.client.patch(f"/api/projects/{pid}/feedback/{listed['items'][0]['id']}", headers=self.headers, json={'status': 'approved'})
        public = self.client.get('/api/showcases/me').json()['projects'][0]['feedback']
        self.assertEqual(set(public[0]), {'name', 'rating', 'liked', 'message', 'created_at'})
        self.assertEqual(public[0]['name'], '', 'feedback is anonymous: the name is not kept')
        only_text = anonymous.post(f'/api/feedback-forms/{ref}', json={'message': '第三回合太長了'})
        self.assertEqual(only_text.status_code, 201, only_text.text)
        # A Google Form instead of the built-in one: the public form answer points players there.
        form = 'https://docs.google.com/forms/d/e/abc123/viewform'
        for bad in ('http://docs.google.com/forms/d/x', 'https://evil.example/forms/x', 'javascript:alert(1)'):
            self.assertEqual(self.client.put(f'/api/projects/{pid}/feedback-form', headers=self.headers, json={'url': bad}).status_code, 422)
        self.assertEqual(anonymous.put(f'/api/projects/{pid}/feedback-form', json={'url': form}).status_code, 401)
        self.assertEqual(self.client.put(f'/api/projects/{pid}/feedback-form', headers=self.headers, json={'url': form}).json(), {'form_url': form})
        self.assertEqual(anonymous.get(f'/api/feedback-forms/{ref}').json()['form_url'], form)
        self.assertEqual(self.client.get(f'/api/projects/{pid}/feedback').json()['form_url'], form)
        self.client.post(f'/api/projects/{pid}/feedback-link', headers=self.headers)
        self.assertEqual(self.client.get(f'/api/projects/{pid}/feedback').json()['form_url'], form, 'a new link keeps the form')
        self.client.put(f'/api/projects/{pid}/feedback-form', headers=self.headers, json={'url': ''})
        self.assertEqual(self.client.get(f'/api/projects/{pid}/feedback').json()['form_url'], '')
        # Handles and follows
        self.assertEqual(self.client.patch('/api/showcases/me', headers=self.headers, json={'handle': 'me'}).status_code, 422)
        self.assertEqual(self.client.patch('/api/showcases/me', headers=self.headers, json={'handle': '@Moon-City'}).json()['handle'], 'moon-city')
        self.assertEqual(anonymous.get('/api/showcases/@moon-city').json()['public_id'], mine['public_id'])
        self.assertEqual(self.client.put('/api/following/playground', headers=self.headers).status_code, 200)
        self.assertEqual(self.client.get('/api/following').json()['items'], ['playground'])
        self.client.delete('/api/following/playground', headers=self.headers)
        self.assertEqual(self.client.get('/api/following').json()['items'], [])
        usage = self.client.get(f'/api/projects/{pid}/files/usage').json()
        self.assertEqual(usage['used'], len(PNG) + len(PDF))
        anonymous.close()

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_task_extras_columns_repeat_and_comments(self):
        project = self.project()
        pid = project['id']
        made = self.add_task(pid, checklist=[{'text': '畫草圖'}, {'text': '上色', 'done': True}], labels=['美術'],
                             priority='high', assignee='小安', estimate_minutes=90, recurrence='weekly',
                             due_date='2026-12-20', refs=[{'type': 'gdd', 'key': 'mechanics'}])
        self.assertEqual(made.status_code, 201, made.text)
        task = made.json()['task']
        self.assertEqual(task['checklist'], [{'text': '畫草圖', 'done': False}, {'text': '上色', 'done': True}])
        self.assertEqual((task['labels'], task['priority'], task['estimate_minutes']), (['美術'], 'high', 90))
        self.assertEqual(task['refs'], [{'type': 'gdd', 'key': 'mechanics', 'text': ''}])
        self.assertEqual(self.add_task(pid, task_id='bad', refs=[{'type': 'node'}]).status_code, 422)
        self.assertEqual(self.add_task(pid, task_id='bad', priority='urgent').status_code, 422)
        # Custom columns: each counts as to-do, doing or done.
        columns = [{'id': 'todo', 'title': '待辦', 'status': 'todo'}, {'id': 'test', 'title': '待測試', 'status': 'doing', 'limit': 3},
                   {'id': 'done', 'title': '已完成', 'status': 'done'}]
        saved = self.client.patch(f'/api/projects/{pid}', headers=self.headers, json={'columns': columns})
        self.assertEqual(saved.json()['columns'][1]['limit'], 3)
        moved = self.client.patch(f'/api/projects/{pid}/tasks/t1', headers=self.headers,
                                  json={'column_id': 'test', 'status': 'doing', 'position': 2.5, 'updated_at': self.version(pid)})
        self.assertEqual((moved.json()['task']['column_id'], moved.json()['task']['position']), ('test', 2.5))
        # Done → a weekly task comes back a week later as a new to-do with its checklist cleared.
        done = self.client.patch(f'/api/projects/{pid}/tasks/t1', headers=self.headers,
                                 json={'status': 'done', 'updated_at': self.version(pid)}).json()
        self.assertEqual(done['next_task']['due_date'], '2026-12-27')
        self.assertEqual(done['next_task']['status'], 'todo')
        self.assertFalse(any(item['done'] for item in done['next_task']['checklist']))
        self.assertEqual(done['task']['recurrence'], '')
        archived = self.client.patch(f'/api/projects/{pid}/tasks/t1', headers=self.headers,
                                     json={'archived': True, 'updated_at': self.version(pid)}).json()['task']
        self.assertTrue(archived['archived'])
        cleared = self.client.patch(f'/api/projects/{pid}/tasks/t1', headers=self.headers,
                                    json={'estimate_minutes': None, 'updated_at': self.version(pid)}).json()['task']
        self.assertIsNone(cleared['estimate_minutes'])
        # Comments and history.
        comment = self.client.post(f'/api/projects/{pid}/tasks/t1/comments', headers=self.headers, json={'text': '顏色太暗'})
        self.assertEqual(comment.status_code, 201, comment.text)
        activity = self.client.get(f'/api/projects/{pid}/tasks/t1/activity').json()
        self.assertEqual([item['text'] for item in activity['comments']], ['顏色太暗'])
        self.assertEqual([event['kind'] for event in activity['events']], ['created', 'status', 'column', 'status', 'archived'])
        self.assertEqual(self.client.delete(f"/api/projects/{pid}/tasks/t1/comments/{comment.json()['id']}",
                                            headers=self.headers).status_code, 200)
        markdown = self.client.get(f'/api/projects/{pid}/export?format=md').text
        self.assertIn('- [ ] 畫草圖', markdown)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_gdd_sections_glossary_revisions_canvas_extras_and_word(self):
        project = self.project()
        pid = project['id']
        body = {'idea': '合作求生', 'gdd': {'mechanics': '隕石每三回合落下'},
                'sections': [{'id': 'faq', 'title': '常見問題', 'text': '可以交換卡牌嗎？可以。'}],
                'order': ['faq', 'idea', 'mechanics'], 'hidden': ['audience'], 'section_status': {'idea': 'done'},
                'glossary': [{'term': '建材', 'definition': '蓋城市用的資源', 'avoid': ['材料']}], 'updated_at': None}
        saved = self.client.put(f'/api/projects/{pid}/workspace', headers=self.headers, json=body)
        self.assertEqual(saved.status_code, 200, saved.text)
        again = self.client.put(f'/api/projects/{pid}/workspace', headers=self.headers,
                                json={**body, 'idea': '合作求生 v2', 'updated_at': saved.json()['updated_at']})
        revisions = self.client.get(f'/api/projects/{pid}/workspace/revisions').json()['items']
        self.assertEqual(len(revisions), 1)   # saves within 10 minutes share one version
        old = self.client.get(f"/api/projects/{pid}/workspace/revisions/{revisions[0]['id']}").json()
        self.assertEqual(old['idea'], '合作求生 v2')
        self.assertEqual(again.json()['glossary'][0]['avoid'], ['材料'])
        markdown = self.client.get(f'/api/projects/{pid}/export?format=md').text
        self.assertLess(markdown.index('### 常見問題'), markdown.index('### 初步想法'))
        self.assertIn('| 建材 | 蓋城市用的資源 | 材料 |', markdown)
        word = self.client.get(f'/api/projects/{pid}/export?format=doc')
        self.assertEqual(word.headers['content-type'], 'application/msword; charset=utf-8')
        self.assertIn('<h2>常見問題</h2>', word.text)
        # Canvas: categories, widths, links, labelled arrows and snapshots.
        canvas = self.client.post('/api/works', headers=self.headers, json={'kind': 'canvas', 'name': '核心循環', 'project_id': pid}).json()
        nodes = [{'id': 'a', 'text': '探索', 'x': 10, 'y': 10, 'type': 'idea', 'category': 'mechanic', 'w': 200,
                  'link': 'https://example.com/ref'}, {'id': 'b', 'text': '建造', 'x': 300, 'y': 10, 'type': 'note'}]
        put = self.client.put(f"/api/works/{canvas['id']}/canvas", headers=self.headers,
                              json={'nodes': nodes, 'edges': [['a', 'b', '需要']], 'updated_at': canvas['updated_at']})
        self.assertEqual(put.status_code, 200, put.text)
        self.assertEqual(put.json()['edges'], [['a', 'b', '需要']])
        self.assertEqual(put.json()['nodes'][0]['category'], 'mechanic')
        bad = self.client.put(f"/api/works/{canvas['id']}/canvas", headers=self.headers,
                              json={'nodes': [{**nodes[0], 'image': 'nope'}], 'edges': [], 'updated_at': put.json()['updated_at']})
        self.assertEqual(bad.status_code, 422)
        snap = self.client.post(f"/api/works/{canvas['id']}/snapshots", headers=self.headers, json={'name': '第一版'})
        self.assertEqual(snap.status_code, 201, snap.text)
        listed = self.client.get(f"/api/works/{canvas['id']}/snapshots").json()['items']
        self.assertEqual((listed[0]['name'], listed[0]['nodes']), ('第一版', 2))
        read = self.client.get(f"/api/works/{canvas['id']}/snapshots/{snap.json()['id']}").json()
        self.assertEqual(read['edges'], [['a', 'b', '需要']])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_milestones_stage_names_rounds_stats_and_retro(self):
        project = self.project()
        pid = project['id']
        base = f'/api/projects/{pid}'
        made = self.client.post(f'{base}/milestones', headers=self.headers, json={'name': 'Beta 展', 'due_date': '2099-01-01'})
        self.assertEqual(made.status_code, 201, made.text)
        self.assertGreater(made.json()['days_left'], 0)
        self.assertEqual(self.client.post(f'{base}/milestones', json={'name': 'x', 'due_date': '2099-01-01'}).status_code, 403)
        done = self.client.patch(f'{base}/milestones/{made.json()["id"]}', headers=self.headers, json={'done': True})
        self.assertTrue(done.json()['done'])
        names = self.client.put(f'{base}/progress/stage-names', headers=self.headers,
                                json={'labels': {'prototype': '垂直切片', 'idea': '探索'}}).json()
        self.assertEqual(names['stage_labels'], {'prototype': '垂直切片'})
        self.assertEqual(self.client.put(f'{base}/progress/stage-names', headers=self.headers,
                                         json={'labels': {'nope': 'x'}}).status_code, 422)
        rounds = self.client.post(f'{base}/progress/rounds', headers=self.headers, json={'stage': 'prototype'}).json()
        self.assertEqual(rounds['rounds'], {'prototype': 2})
        self.assertEqual(self.add_task(pid).status_code, 201)
        moved = self.client.patch(f'{base}/tasks/t1', headers=self.headers, json={'status': 'done', 'updated_at': self.version(pid)})
        self.assertEqual(moved.status_code, 200, moved.text)
        stats = self.client.get(f'{base}/progress').json()['stats']
        self.assertEqual(stats['done_per_week'][-1]['done'], 1)
        self.assertEqual(stats['totals'], {'tasks': 1, 'done': 1, 'overdue': 0})
        self.assertEqual(len(stats['done_per_week']), 8)
        retro = self.client.put(f'{base}/progress/retro', headers=self.headers,
                                json={'good': '節奏', 'improve': '規則太長', 'notes': '1.0 上線', 'publish': True}).json()
        self.assertEqual(retro['retro']['improve'], '規則太長')
        logs = self.client.get(f'{base}/devlogs').json()['items']
        self.assertTrue(any(item['is_public'] and item['text'] == '1.0 上線' for item in logs))
        # Other people cannot see it, and the project's deletion takes the rows along.
        other = TestClient(self.app, base_url='https://testserver')
        self.login(other)
        self.assertEqual(other.get(f'{base}/progress').status_code, 404)
        other.close()
        self.assertEqual(self.client.delete(base, headers=self.headers).status_code, 200)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM project_milestones').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM project_progress').fetchone()[0], 0)
        restored = self.client.post(f'/api/project-trash/{pid}/restore', headers=self.headers)
        self.assertEqual(restored.status_code, 200, restored.text)
        again = self.client.get(f'{base}/progress').json()
        self.assertEqual(len(again['milestones']), 1)
        self.assertEqual(again['stage_labels'], {'prototype': '垂直切片'})

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_card_pictures_keywords_history_batch_import_and_deck_versions(self):
        project = self.project()
        pid = project['id']
        picture = self.client.post(f'/api/projects/{pid}/files', params={'name': '卡圖.png'},
                                   headers={**self.headers, 'Content-Type': 'application/octet-stream'}, content=PNG)
        self.assertEqual(picture.status_code, 201, picture.text)
        card = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '月光', 'project_id': pid, 'cost': 2, 'image': picture.json()['id'],
            'keywords': ['夜行']}).json()
        self.assertEqual((card['image'], card['keywords'], card['relations']), (picture.json()['id'], ['夜行'], []))
        bad = self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': 'x', 'image': 'nope'})
        self.assertEqual(bad.status_code, 422)
        other = self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '日光', 'project_id': pid}).json()
        changed = self.client.patch(f'/api/works/{card["id"]}', headers=self.headers, json={
            'cost': 3, 'reason': '太強', 'relations': [{'card_id': other['id'], 'kind': 'combo', 'note': '一起打'}]})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()['relations'][0]['kind'], 'combo')
        history = self.client.get(f'/api/works/{card["id"]}/history').json()['items']
        self.assertEqual(history[0]['reason'], '太強')
        self.assertIn({'field': 'cost', 'label': '費用', 'from': '2', 'to': '3'}, history[0]['changes'])
        only_reason = self.client.patch(f'/api/works/{card["id"]}', headers=self.headers, json={'reason': 'x'})
        self.assertEqual(only_reason.status_code, 422)
        batch = self.client.post('/api/works/cards/batch', headers=self.headers, json={
            'ids': [card['id'], other['id']], 'cost_delta': 1, 'add_keyword': '光', 'reason': '整體加強'})
        self.assertEqual(batch.status_code, 200, batch.text)
        self.assertEqual(sorted(item['cost'] for item in batch.json()['items']), [2, 4])
        self.assertTrue(all('光' in item['keywords'] for item in batch.json()['items']))
        imported = self.client.post('/api/works/cards/import', headers=self.headers, json={
            'project_id': pid, 'cards': [{'name': '甲', 'cost': 1}, {'name': '乙', 'card_type': '事件', 'effect': '抽一張'}]})
        self.assertEqual(imported.status_code, 201, imported.text)
        self.assertEqual([item['name'] for item in imported.json()['items']], ['甲', '乙'])
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '牌組', 'project_id': pid}).json()
        saved = self.client.put(f'/api/works/{deck["id"]}/deck', headers=self.headers, json={
            'cards': [{'card_id': card['id'], 'quantity': 2}], 'updated_at': deck['updated_at']})
        self.assertEqual(saved.status_code, 200, saved.text)
        version = self.client.post(f'/api/works/{deck["id"]}/versions', headers=self.headers, json={'name': 'v0.1'})
        self.assertEqual(version.status_code, 201, version.text)
        self.assertEqual(version.json()['cards'][card['id']], {'name': '月光', 'quantity': 2})
        self.assertEqual(len(self.client.get(f'/api/works/{deck["id"]}/versions').json()['items']), 1)
        stranger = TestClient(self.app, base_url='https://testserver')
        stranger_headers = self.login(stranger)
        self.assertEqual(stranger.get(f'/api/works/{card["id"]}/history').status_code, 404)
        self.assertEqual(stranger.post('/api/works/cards/batch', headers=stranger_headers, json={'ids': [card['id']], 'cost_delta': 1}).status_code, 404)
        stranger.close()

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_playtest_decks_scores_testers_and_blind_pack(self):
        project = self.project()
        pid = project['id']
        base = f'/api/projects/{pid}'
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '起始牌組', 'project_id': pid}).json()
        self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '星火', 'project_id': pid, 'keywords': ['火焰']})
        tester = self.client.post(f'{base}/playtests-testers', headers=self.headers, json={'name': '小明', 'note': 'IG 私訊'})
        self.assertEqual(tester.status_code, 201, tester.text)
        made = self.client.post(f'{base}/playtests', headers=self.headers, json={
            'played_on': '2026-12-01', 'version': 'v0.2', 'deck_id': deck['id'], 'rounds': 7,
            'scores': [{'seat': 1, 'name': '小明', 'score': 12, 'won': True}, {'seat': 2, 'score': 9}],
            'tester_ids': [tester.json()['id']]})
        self.assertEqual(made.status_code, 201, made.text)
        self.assertEqual((made.json()['deck_id'], made.json()['rounds'], made.json()['scores'][0]['won']), (deck['id'], 7, True))
        bad = self.client.post(f'{base}/playtests', headers=self.headers, json={'played_on': '2026-12-01', 'tester_ids': ['nobody']})
        self.assertEqual(bad.status_code, 422)
        testers = self.client.get(f'{base}/playtests-testers').json()['items']
        self.assertEqual(testers[0]['sessions'], [{'played_on': '2026-12-01', 'version': 'v0.2'}])
        cleared = self.client.patch(f'{base}/playtests/{made.json()["id"]}', headers=self.headers,
                                    json={'deck_id': None, 'updated_at': made.json()['updated_at']})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertIsNone(cleared.json()['deck_id'])
        self.client.delete(f'{base}/playtests-testers/{tester.json()["id"]}', headers=self.headers)
        self.assertEqual(self.client.get(f'{base}/playtests').json()['items'][0]['tester_ids'], [])
        self.client.post(f'{base}/feedback-link', headers=self.headers)
        pack = self.client.get(f'{base}/export', params={'format': 'blind'})
        self.assertEqual(pack.status_code, 200, pack.text)
        with zipfile.ZipFile(BytesIO(pack.content)) as archive:
            names = archive.namelist()
            self.assertIn('規則書.md', names)
            self.assertIn('牌組/起始牌組.csv', names)
            self.assertIn('火焰', archive.read('卡牌清單.csv').decode('utf-8-sig'))
            self.assertIn('feedback.html?p=', archive.read('給測試者的說明.txt').decode('utf-8'))
            self.assertNotIn('IG 私訊', ''.join(archive.read(name).decode('utf-8', 'ignore') for name in names))

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_versions_keep_a_snapshot_and_summary_and_open_the_next(self):
        pid = self.project()['id']
        base = f'/api/projects/{pid}/versions'
        first = self.client.get(base).json()
        self.assertEqual((first['current']['number'], first['current']['name'], first['items']), (1, 'v0.1', []))
        ready = self.client.post(f'{base}/ready', headers=self.headers, json={'number': 1})
        self.assertEqual(ready.status_code, 200, ready.text)
        self.assertEqual(self.client.get(base).json()['current']['ready_at'], ready.json()['ready_at'])
        # This version: a task done, a playtest, a card change and a GDD edit.
        created = self.add_task(pid, title='印測試版').json()
        self.client.patch(f'/api/projects/{pid}/tasks/t1', headers=self.headers,
                          json={'status': 'done', 'updated_at': created['updated_at']})
        self.client.post(f'/api/projects/{pid}/playtests', headers=self.headers,
                         json={'played_on': '2026-12-20', 'players': 3, 'result': '太長'})
        picture = self.client.post(f'/api/projects/{pid}/files', params={'name': '版本卡圖.png'},
                                   headers={**self.headers, 'Content-Type': 'application/octet-stream'}, content=PNG)
        self.assertEqual(picture.status_code, 201, picture.text)
        image_id = picture.json()['id']
        card = self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '氧氣', 'project_id': pid, 'cost': 2,
            'image': image_id, 'keywords': ['資源'], 'attributes': [{'name': '回復', 'value': '2'}]}).json()
        self.client.patch(f'/api/works/{card["id"]}', headers=self.headers, json={'cost': 1, 'reason': '太貴'})
        deck = self.client.post('/api/works', headers=self.headers, json={'kind': 'deck', 'name': '基本牌組', 'project_id': pid}).json()
        saved = self.client.put(f'/api/works/{deck["id"]}/deck', headers=self.headers,
                                json={'cards': [{'card_id': card['id'], 'quantity': 4}], 'updated_at': deck['updated_at']})
        self.assertEqual(saved.status_code, 200, saved.text)
        workspace = self.client.get(f'/api/projects/{pid}/workspace').json()
        self.client.put(f'/api/projects/{pid}/workspace', headers=self.headers,
                        json={'idea': '在月球上蓋城市', 'updated_at': workspace['updated_at']})
        counts = self.client.get(base).json()['current']['counts']
        self.assertEqual((counts['tasks_done'], counts['playtests'], counts['card_changes'], counts['tasks_made']), (1, 1, 1, 1))
        self.assertGreaterEqual(counts['gdd_edits'], 1)

        finished = self.client.post(f'{base}/finish', headers=self.headers,
                                    json={'number': 1, 'notes': '第一版能玩完一局', 'devlog': True, 'public': False,
                                          'is_release': True, 'known_issues': '先手優勢'})
        self.assertEqual(finished.status_code, 201, finished.text)
        done = finished.json()
        self.assertEqual((done['finished']['name'], done['current']['name'], done['current']['number']), ('v0.1', 'v0.2', 2))
        self.assertEqual(done['finished']['summary']['tasks_done'], ['印測試版'])
        self.assertIn('費用 2→1', done['finished']['summary']['card_changes'][0]['changes'])
        self.assertEqual(done['current']['counts']['tasks_done'], 0)   # the new version starts from zero
        logs = self.client.get(f'/api/projects/{pid}/devlogs').json()['items']
        self.assertEqual((logs[0]['title'], logs[0]['is_public']), ('v0.1 發佈', False))
        self.assertIn('印測試版', logs[0]['text'])
        snapshot = self.client.get(f"{base}/{done['finished']['id']}").json()['snapshot']
        self.assertEqual(snapshot['gdd']['idea'], '在月球上蓋城市')
        self.assertEqual(snapshot['decks'][0]['cards'], [{'name': '氧氣', 'quantity': 4}])
        self.assertEqual(snapshot['cards'][0]['cost'], 1)
        self.assertEqual(snapshot['cards'][0]['keywords'], ['資源'])
        self.assertEqual(snapshot['cards'][0]['attributes'], [{'name': '回復', 'value': '2'}])
        self.assertTrue(done['finished']['is_release'])
        self.assertEqual(done['finished']['known_issues'], '先手優勢')
        self.assertIsNone(self.client.get(base).json()['current']['ready_at'])
        self.assertEqual(self.client.delete(f'/api/projects/{pid}/files/{image_id}', headers=self.headers).status_code, 200)
        self.assertEqual(self.client.get(f"{base}/{done['finished']['id']}/images/{image_id}").content, PNG)
        downloaded = self.client.get(f"{base}/{done['finished']['id']}/download")
        self.assertEqual(downloaded.status_code, 200, downloaded.text)
        self.assertEqual(downloaded.json()['images'][0]['file_id'], image_id)
        history = self.client.get(f'{base}/history')
        self.assertEqual(history.status_code, 200, history.text)
        self.assertTrue({'gdd', 'task', 'playtest', 'version', 'card', 'devlog'} <= {item['kind'] for item in history.json()['items']})
        exported = self.client.get(f'/api/projects/{pid}/export', params={'format': 'md'}).text
        self.assertIn('### v0.1', exported)
        self.assertIn('第一版能玩完一局', exported)
        self.assertEqual(self.client.get(f'/api/projects/{pid}/export', params={'format': 'json'}).json()['versions'][0]['name'], 'v0.1')
        # A second tab finishing v0.1 again is told it is gone; names must be new; v1.0 can be chosen.
        self.assertEqual(self.client.post(f'{base}/finish', headers=self.headers, json={'number': 1}).status_code, 409)
        self.assertEqual(self.client.post(f'{base}/finish', headers=self.headers, json={'number': 2, 'next_name': 'v0.1'}).status_code, 409)
        release = self.client.post(f'{base}/finish', headers=self.headers, json={'number': 2, 'next_name': 'v1.0'}).json()
        self.assertEqual(release['current']['name'], 'v1.0')
        listed = self.client.get(base).json()
        self.assertEqual([item['name'] for item in listed['items']], ['v0.2', 'v0.1'])
        self.assertEqual(self.client.post(f'{base}/finish', headers=self.headers, json={'number': 3, 'next_name': 'a\nb'}).status_code, 422)
        # Strangers see nothing; a viewer reads but cannot finish.
        mate = TestClient(self.app, base_url='https://testserver')
        mate_headers = self.login(mate)
        self.assertEqual(mate.get(base).status_code, 404)
        token = self.client.post(f'/api/projects/{pid}/invites', headers=self.headers, json={'role': 'viewer'}).json()['token']
        mate.post(f'/api/invites/{token}/accept', headers=mate_headers)
        self.assertEqual(mate.get(base).status_code, 200)
        self.assertEqual(mate.post(f'{base}/finish', headers=mate_headers, json={'number': 3}).status_code, 403)
        mate.close()
        # Versions go to the trash with the project and come back with it.
        self.client.delete(f'/api/projects/{pid}', headers=self.headers)
        self.assertEqual(self.client.get(base).status_code, 404)
        self.assertEqual(self.client.post(f'/api/project-trash/{pid}/restore', headers=self.headers).status_code, 200)
        self.assertEqual(len(self.client.get(base).json()['items']), 2)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_project_links(self):
        pid = self.project()['id']
        base = f'/api/projects/{pid}/links'
        made = self.client.post(base, headers=self.headers, json={'label': '美術資料夾', 'url': 'https://drive.google.com/drive/x'})
        self.assertEqual(made.status_code, 201, made.text)
        self.assertEqual(made.json()['kind'], 'drive')
        self.assertEqual(self.client.post(base, headers=self.headers, json={'label': 'x', 'url': 'javascript:alert(1)'}).status_code, 422)
        self.client.post(base, headers=self.headers, json={'label': 'UI', 'url': 'https://www.figma.com/file/abc'})
        self.assertEqual([item['kind'] for item in self.client.get(base).json()['items']], ['drive', 'figma'])
        self.assertEqual(self.client.delete(f'{base}/{made.json()["id"]}', headers=self.headers).status_code, 200)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_task_import(self):
        pid = self.project()['id']
        body = {'tasks': [{'title': '畫卡背', 'status': 'doing', 'due_date': '2027-01-05', 'labels': ['美術']},
                          {'title': '寫規則', 'description': '從 Trello 來'}], 'updated_at': self.version(pid)}
        made = self.client.post(f'/api/projects/{pid}/tasks/import', headers=self.headers, json=body)
        self.assertEqual(made.status_code, 201, made.text)
        self.assertEqual([(t['title'], t['status']) for t in made.json()['tasks']], [('畫卡背', 'doing'), ('寫規則', 'todo')])
        self.assertEqual(made.json()['tasks'][0]['labels'], ['美術'])
        stale = self.client.post(f'/api/projects/{pid}/tasks/import', headers=self.headers, json=body)
        self.assertEqual(stale.status_code, 409)
        too_many = self.client.post(f'/api/projects/{pid}/tasks/import', headers=self.headers, json={
            'tasks': [{'title': f't{i}'} for i in range(99)], 'updated_at': self.version(pid)})
        self.assertEqual(too_many.status_code, 409)

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_preferences_notifications_and_reminder_emails(self):
        import notify_api
        prefs = self.client.get('/api/preferences').json()
        self.assertEqual(prefs['preferences']['theme'], 'system')
        self.assertFalse(prefs['email_available'])  # a demo identity has no email
        saved = self.client.put('/api/preferences', headers=self.headers, json={'theme': 'dark', 'font_scale': 125, 'contrast': 'high'})
        self.assertEqual(saved.json()['preferences']['font_scale'], 125)
        self.assertEqual(self.client.put('/api/preferences', headers=self.headers, json={'email_due': True}).status_code, 422)
        self.assertEqual(self.client.put('/api/preferences', headers=self.headers, json={'font_scale': 300}).status_code, 422)
        pid = self.project()['id']
        today = notify_api.datetime.now(notify_api.TAIPEI).date()
        self.client.post(f'/api/projects/{pid}/tasks/import', headers=self.headers, json={
            'tasks': [{'title': '明天交', 'due_date': (today + notify_api.timedelta(days=1)).isoformat()},
                      {'title': '下個月', 'due_date': (today + notify_api.timedelta(days=30)).isoformat()}],
            'updated_at': self.version(pid)})
        upcoming = self.client.get('/api/notifications').json()
        self.assertEqual([task['title'] for task in upcoming['tasks']], ['明天交'])
        # Pretend the account has opted in with an address, then run one reminder pass with a fake mailer.
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("UPDATE user_prefs SET email = 'me@example.com', prefs_json = ?", ('{"email_due": true}',))
            db.commit()
        sent = []
        old = dict(notify_api.os.environ)
        notify_api.os.environ.update({'PLAYGROUND_SMTP_HOST': 'smtp.invalid', 'PLAYGROUND_SMTP_FROM': 'bot@example.com'})
        try:
            morning = notify_api.datetime.combine(today, notify_api.datetime.min.time(), notify_api.TAIPEI).replace(hour=9)
            fake = lambda to, subject, text: sent.append((to, subject, text))
            self.assertEqual(notify_api.run_reminders(self.db, morning, fake), 1)
            self.assertEqual(notify_api.run_reminders(self.db, morning, fake), 0)  # once only
        finally:
            notify_api.os.environ.clear()
            notify_api.os.environ.update(old)
        self.assertEqual(sent[0][0], 'me@example.com')
        self.assertIn('明天交', sent[0][2])
        self.assertNotIn('下個月', sent[0][2])
        off = self.client.put('/api/preferences', headers=self.headers, json={'theme': 'light'})
        self.assertEqual(off.json()['email_saved'], '')
        with closing(sqlite3.connect(self.db)) as db:
            self.assertIsNone(db.execute('SELECT email FROM user_prefs').fetchone()[0])

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_team_invites_roles_presence_activity_mentions_and_share_link(self):
        pid = self.project()['id']
        base = f'/api/projects/{pid}'
        canvas = self.client.post('/api/works', headers=self.headers, json={'kind': 'canvas', 'name': '共用畫布', 'project_id': pid}).json()
        mate = TestClient(self.app, base_url='https://testserver')
        mate_headers = self.login(mate)
        mate_name = mate.get('/api/auth/me').json()['name']
        self.assertEqual(mate.get(f'{base}/tasks').status_code, 404)       # a stranger sees nothing
        invite = self.client.post(f'{base}/invites', headers=self.headers, json={'role': 'viewer'})
        self.assertEqual(invite.status_code, 201, invite.text)
        token = invite.json()['token']
        self.assertEqual(mate.get(f'/api/invites/{token}').json()['role'], 'viewer')
        self.assertEqual(mate.post(f'/api/invites/{token}/accept', headers=mate_headers).status_code, 200)
        # A viewer reads but cannot change anything.
        self.assertEqual(mate.get(f'{base}/tasks').status_code, 200)
        self.assertEqual(mate.post(f'{base}/tasks', headers=mate_headers, json={'id': 'm1', 'title': 'x', 'updated_at': self.version(pid)}).status_code, 403)
        self.assertEqual(mate.post(f'{base}/invites', headers=mate_headers, json={}).status_code, 403)
        listed = mate.get('/api/member/projects').json()['items']
        self.assertEqual([(item['id'], item['role']) for item in listed], [(pid, 'viewer')])
        works = mate.get('/api/works').json()['items']
        shared = next(item for item in works if item['id'] == canvas['id'])
        self.assertEqual((shared['role'], shared['is_owner'], shared['project_id']), ('viewer', False, pid))
        # The owner makes them an editor; now they add tasks, and the activity says who.
        team = self.client.get(f'{base}/team').json()
        member = next(person for person in team['people'] if person['role'] == 'viewer')
        self.client.patch(f'{base}/team/{member["id"]}', headers=self.headers, json={'role': 'editor'})
        made = mate.post(f'{base}/tasks', headers=mate_headers, json={'id': 'm1', 'title': '隊友的任務', 'assignee': mate_name,
                                                                    'updated_at': self.version(pid)})
        self.assertEqual(made.status_code, 201, made.text)
        edited = mate.put(f'/api/works/{canvas["id"]}/canvas', headers=mate_headers, json={
            'nodes': [{'id': 'n1', 'text': '隊友加的', 'x': 10, 'y': 10, 'type': 'idea'}], 'edges': [], 'updated_at': canvas['updated_at']})
        self.assertEqual(edited.status_code, 200, edited.text)
        activity = self.client.get(f'{base}/activity').json()['items']
        self.assertEqual(activity[0]['actor'], mate_name)
        self.assertEqual([item['title'] for item in mate.get('/api/my-tasks').json()['items']], ['隊友的任務'])
        # @mention
        owner_name = self.client.get('/api/auth/me').json()['name']
        mate.post(f'{base}/tasks/m1/comments', headers=mate_headers, json={'text': f'@{owner_name} 幫我看一下'})
        self.assertEqual(len(self.client.get('/api/mentions').json()['items']), 1)
        self.client.post('/api/mentions/seen', headers=self.headers)
        self.assertEqual(self.client.get('/api/mentions').json()['items'], [])
        # Presence
        mate.post(f'{base}/presence', headers=mate_headers, json={'panel': 'kanban'})
        others = self.client.post(f'{base}/presence', headers=self.headers, json={'panel': 'ideas'}).json()['others']
        self.assertEqual(others, [{'name': mate_name, 'panel': 'kanban', 'panel_name': '看板'}])
        # Read-only share link
        share = self.client.post(f'{base}/share', headers=self.headers).json()['token']
        anonymous = TestClient(self.app, base_url='https://testserver')
        page = anonymous.get(f'/api/shared/{share}')
        self.assertEqual(page.status_code, 200, page.text)
        self.assertEqual(page.json()['tasks'][0]['title'], '隊友的任務')
        self.assertNotIn('assignee', page.json()['tasks'][0])
        self.client.delete(f'{base}/share', headers=self.headers)
        self.assertEqual(anonymous.get(f'/api/shared/{share}').status_code, 404)
        anonymous.close()
        # Leaving
        self.assertEqual(mate.delete(f'{base}/team/me', headers=mate_headers).status_code, 200)
        self.assertEqual(mate.get(f'{base}/tasks').status_code, 404)
        mate.close()

    def test_sample_project_is_complete_and_valid(self):
        made = self.client.post('/api/projects/sample', headers=self.headers)
        self.assertEqual(made.status_code, 201, made.text)
        pid = made.json()['id']
        workspace = self.client.get(f'/api/projects/{pid}/workspace').json()
        # What the sample stored must also be accepted when the page saves it back.
        resaved = self.client.put(f'/api/projects/{pid}/workspace', headers=self.headers, json={
            key: workspace[key] for key in ('idea', 'gdd', 'sections', 'order', 'hidden', 'section_status', 'glossary', 'repository_url', 'branch')
        } | {'updated_at': workspace['updated_at']} if 'updated_at' in workspace else {
            key: workspace[key] for key in ('idea', 'gdd', 'sections', 'order', 'hidden', 'section_status', 'glossary', 'repository_url', 'branch')})
        self.assertEqual(resaved.status_code, 200, resaved.text)
        self.assertEqual(len(self.client.get(f'/api/projects/{pid}/tasks').json()['items']), 5)
        works = [item for item in self.client.get('/api/works').json()['items'] if item.get('project_id') == pid]
        self.assertEqual(sorted({item['kind'] for item in works}), ['canvas', 'card', 'deck'])
        deck = next(item for item in works if item['kind'] == 'deck')
        self.assertEqual(sum(deck['cards'].values()), 20)
        self.assertEqual(len(self.client.get(f'/api/projects/{pid}/playtests').json()['items']), 1)
        copy = self.client.post(f'/api/projects/{pid}/duplicate', headers=self.headers)
        self.assertEqual(copy.status_code, 201, copy.text)
        copied = [item for item in self.client.get('/api/works').json()['items'] if item.get('project_id') == copy.json()['id']]
        self.assertTrue(any(item.get('keywords') for item in copied if item['kind'] == 'card'))

    @unittest.skip('用到 2026-12-23 停用的功能；恢復功能後拿掉這行')
    def test_export_json_markdown_and_zip(self):
        project = self.project()
        self.client.put(f"/api/projects/{project['id']}/workspace", headers=self.headers, json={
            'idea': '合作求生', 'gdd': {'world': '月球上的城市'}, 'repository_url': '', 'branch': 'main', 'updated_at': None})
        self.add_task(project['id'], description='先畫三張', links=[{'title': '參考', 'url': 'https://example.com'}])
        self.upload(project['id'], PNG)
        self.upload(project['id'], PNG)
        self.client.post(f"/api/projects/{project['id']}/playtests", headers=self.headers,
                         json={'played_on': '2026-12-17', 'players': 3, 'decisions': '延後隕石'})
        self.client.post('/api/works', headers=self.headers, json={
            'kind': 'card', 'name': '氧氣補給', 'project_id': project['id'], 'effect': '回復 1 點氧氣 | 測試',
            'attributes': [{'name': '稀有度', 'value': '普通'}]})
        canvas = self.client.post('/api/works', headers=self.headers, json={
            'kind': 'canvas', 'name': '核心循環', 'project_id': project['id']}).json()
        self.client.put(f"/api/works/{canvas['id']}/canvas", headers=self.headers, json={
            'nodes': [{'id': 'a', 'text': '探索', 'x': 0, 'y': 0, 'type': 'idea'},
                      {'id': 'b', 'text': '建造', 'x': 200, 'y': 0, 'type': 'note'}],
            'edges': [['a', 'b']], 'updated_at': canvas['updated_at']})
        self.client.post('/api/works', headers=self.headers, json={'kind': 'card', 'name': '別的專案的卡'})

        data = self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'json'})
        self.assertEqual(data.status_code, 200, data.text)
        self.assertIn("filename*=UTF-8''", data.headers['content-disposition'])
        exported = data.json()
        self.assertEqual(exported['writing']['gdd']['world'], '月球上的城市')
        self.assertEqual(exported['tasks'][0]['links'][0]['url'], 'https://example.com')
        self.assertEqual([card['name'] for card in exported['works']['cards']], ['氧氣補給'])
        self.assertEqual(len(exported['files']), 2)

        text = self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'md'}).text
        for expected in ('# 月面城市', '### 世界觀與故事', '畫卡面草圖', '參考：[參考](https://example.com)',
                         '延後隕石', '回復 1 點氧氣 ｜ 測試', '連線：探索 → 建造'):
            self.assertIn(expected, text)

        archive = zipfile.ZipFile(BytesIO(self.client.get(f"/api/projects/{project['id']}/export").content))
        names = sorted(archive.namelist())
        self.assertEqual(names, ['README.md', 'attachments/草圖-2.png', 'attachments/草圖.png', 'project.json'])
        self.assertEqual(archive.read('attachments/草圖.png'), PNG)
        self.assertEqual(json.loads(archive.read('project.json'))['project']['name'], '月面城市')
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}/export", params={'format': 'exe'}).status_code, 422)
        with TestClient(self.app, base_url='https://testserver') as other:
            self.login(other)
            self.assertEqual(other.get(f"/api/projects/{project['id']}/export").status_code, 404)


class MigrationTest(unittest.TestCase):
    def test_an_old_database_gains_the_new_columns_and_keeps_its_decks(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'old.sqlite3'
            with closing(sqlite3.connect(path)) as db:
                db.executescript('''
                    CREATE TABLE works (id TEXT PRIMARY KEY, owner_key TEXT NOT NULL,
                        kind TEXT NOT NULL CHECK (kind IN ('canvas', 'card', 'deck')),
                        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
                        game TEXT NOT NULL CHECK (game IN ('A', 'B', 'C')),
                        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
                        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                    CREATE TABLE work_cards (work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE,
                        cost INTEGER NOT NULL CHECK (cost BETWEEN 0 AND 99),
                        card_type TEXT NOT NULL CHECK (card_type IN ('角色', '法術', '道具')),
                        symbol TEXT NOT NULL CHECK (length(symbol) BETWEEN 1 AND 8));
                    CREATE TABLE work_decks (work_id TEXT PRIMARY KEY REFERENCES works(id) ON DELETE CASCADE);
                    CREATE TABLE deck_cards (deck_id TEXT NOT NULL REFERENCES work_decks(work_id) ON DELETE CASCADE,
                        card_id TEXT NOT NULL REFERENCES work_cards(work_id) ON DELETE CASCADE,
                        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99), PRIMARY KEY (deck_id, card_id));
                    INSERT INTO works VALUES ('c1', 'k', 'card', '舊卡', 'B', 0, 't', 't');
                    INSERT INTO works VALUES ('d1', 'k', 'deck', '舊牌組', 'B', 0, 't', 't');
                    INSERT INTO work_cards VALUES ('c1', 2, '法術', '✧');
                    INSERT INTO work_decks VALUES ('d1');
                    INSERT INTO deck_cards VALUES ('d1', 'c1', 3);
                    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL,
                        genre TEXT NOT NULL CHECK (genre IN ('card', 'board', 'video')),
                        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                        summary TEXT NOT NULL DEFAULT '', owner_key TEXT NOT NULL, created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL);
                    CREATE TABLE project_tasks (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                        id TEXT NOT NULL, title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
                        status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done')),
                        stage TEXT NOT NULL CHECK (stage IN ('idea', 'prototype', 'playtest', 'production', 'done')),
                        due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, id));
                    INSERT INTO projects VALUES ('p1', '舊專案', 'card', 'idea', '', 'k', 't', 't');
                    INSERT INTO project_tasks VALUES ('p1', 'x', '舊任務', 'todo', 'idea', NULL, 't', 't');
                ''')
            create_app(path, settings=AuthSettings())
            create_app(path, settings=AuthSettings())  # a second start changes nothing
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("SELECT quantity FROM deck_cards WHERE deck_id = 'd1'").fetchall(), [(3,)])
                self.assertEqual(db.execute("SELECT card_type, effect, attrs_json FROM work_cards WHERE work_id = 'c1'").fetchone(),
                                 ('法術', '', '[]'))
                db.execute("UPDATE work_cards SET card_type = '事件' WHERE work_id = 'c1'")  # the old CHECK is gone
                self.assertIsNone(db.execute("SELECT project_id FROM works WHERE id = 'c1'").fetchone()[0])
                self.assertEqual(db.execute("SELECT description, links_json, playtest_id FROM project_tasks").fetchone(),
                                 ('', '[]', None))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])


if __name__ == '__main__':
    unittest.main()
