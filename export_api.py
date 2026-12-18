"""Export one whole project (需求 117): GET api/projects/{id}/export?format=json|md|zip.

JSON keeps every field, Markdown is a readable document (GDD, tasks, playtests, cards, decks, canvases), and
the ZIP holds both plus the task attachments. Only the project's owner can export it.
"""
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from urllib.parse import quote
import json
import re
import zipfile

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from db import open_database
from project_models import GENRES, STAGES
from project_store import project_row, uploads_dir

STATUS = {'todo': '待辦', 'doing': '進行中', 'done': '已完成'}
GDD_LABELS = (('premise', '一句話概念'), ('world', '世界觀與故事'), ('gameplay', '核心玩法'),
              ('mechanics', '規則與系統'), ('audience', '目標玩家'))
UNSAFE_NAME = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]')


def file_stem(name):
    stem = UNSAFE_NAME.sub('', name).strip(' .')[:60]
    return stem or 'project'


def attachment(filename):
    """RFC 6266: a plain ASCII name for older browsers, then the real (UTF-8) name."""
    stem, _, extension = filename.rpartition('.')
    fallback = filename if filename.isascii() else f'playground-project.{extension}'
    fallback = re.sub(r'[^A-Za-z0-9._-]+', '-', fallback).strip('-') or f'playground-project.{extension}'
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename)}"


def unique_name(name, used):
    """A safe file name inside the ZIP; a second 「草圖.png」 becomes 「草圖-2.png」."""
    stem, dot, extension = name.rpartition('.')
    if not dot:
        stem, extension = name, ''
    stem = file_stem(stem)
    candidate, number = (f'{stem}.{extension}' if extension else stem), 2
    while candidate in used:
        candidate = f'{stem}-{number}.{extension}' if extension else f'{stem}-{number}'
        number += 1
    used.add(candidate)
    return candidate


def collect_tasks(db, project_id, files):
    tasks = []
    for row in db.execute('''SELECT id, title, status, stage, due_date, description, links_json, playtest_id,
            created_at, updated_at FROM project_tasks WHERE project_id = ?
            ORDER BY due_date IS NULL, due_date, created_at, id''', (project_id,)):
        task = dict(row)
        task['links'] = json.loads(task.pop('links_json') or '[]')
        task['attachments'] = [item for item in files if item['task_id'] == task['id']]
        tasks.append(task)
    return tasks


def collect_works(db, project_id, key):
    works = {'canvases': [], 'cards': [], 'decks': []}
    for row in db.execute('''SELECT * FROM works WHERE owner_key = ? AND project_id = ?
            ORDER BY kind, created_at, id''', (key, project_id)):
        item = {'id': row['id'], 'name': row['name'], 'is_public': bool(row['is_public']),
                'created_at': row['created_at'], 'updated_at': row['updated_at']}
        if row['kind'] == 'canvas':
            item['nodes'] = [dict(node) for node in db.execute(
                'SELECT id, text, x, y, type FROM canvas_nodes WHERE work_id = ? ORDER BY rowid', (row['id'],))]
            item['edges'] = [[edge[0], edge[1]] for edge in db.execute(
                'SELECT source_id, target_id FROM canvas_edges WHERE work_id = ?', (row['id'],))]
            works['canvases'].append(item)
        elif row['kind'] == 'card':
            card = db.execute('SELECT cost, card_type, symbol, effect, attrs_json FROM work_cards WHERE work_id = ?',
                              (row['id'],)).fetchone()
            item.update(cost=card['cost'], type=card['card_type'], symbol=card['symbol'], effect=card['effect'],
                        attributes=json.loads(card['attrs_json'] or '[]'))
            works['cards'].append(item)
        else:
            item['cards'] = [{'card_id': entry['card_id'], 'name': entry['name'], 'quantity': entry['quantity']}
                             for entry in db.execute('''SELECT dc.card_id, c.name, dc.quantity FROM deck_cards dc
                JOIN works c ON c.id = dc.card_id WHERE dc.deck_id = ? AND (c.is_public = 1 OR c.owner_key = ?)
                ORDER BY c.name''', (row['id'], key))]
            works['decks'].append(item)
    return works


def collect(db, project_id, key):
    project = project_row(db, project_id, key)
    publication = db.execute('SELECT is_public, tagline FROM project_publications WHERE project_id = ?',
                             (project_id,)).fetchone()
    workspace = db.execute('SELECT data_json FROM project_workspaces WHERE project_id = ? AND owner_key = ?',
                           (project_id, key)).fetchone()
    writing = json.loads(workspace['data_json']) if workspace else {}
    files = [dict(row) for row in db.execute('''SELECT id, task_id, name, mime, size, created_at FROM project_files
        WHERE project_id = ? ORDER BY created_at, id''', (project_id,))]
    tasks = collect_tasks(db, project_id, files)
    history = [dict(row) for row in db.execute('''SELECT from_stage, to_stage, changed_at, reason
        FROM project_stage_history WHERE project_id = ? ORDER BY id''', (project_id,))]
    playtests = [dict(row) for row in db.execute('''SELECT id, played_on, players, minutes, version, result, notes,
        decisions, created_at, updated_at FROM project_playtests WHERE project_id = ?
        ORDER BY played_on, created_at''', (project_id,))]
    info = {key_: project[key_] for key_ in ('id', 'name', 'genre', 'stage', 'summary', 'created_at', 'updated_at')}
    info['is_public'] = bool(publication['is_public']) if publication else False
    info['tagline'] = publication['tagline'] if publication else ''
    return {
        'format': 'playground-project', 'version': 1,
        'exported_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'project': info,
        'writing': {'idea': writing.get('idea', ''), 'gdd': writing.get('gdd', {}),
                    'repository_url': writing.get('repository_url', ''), 'branch': writing.get('branch', 'main')},
        'tasks': tasks, 'stage_history': history, 'playtests': playtests, 'works': collect_works(db, project_id, key), 'files': files
    }


def block(text):
    """Keep the author's line breaks in Markdown (two spaces before a newline)."""
    return '  \n'.join(line.rstrip() for line in str(text).strip().splitlines())


def overview_lines(data):
    project = data['project']
    lines = [f"# {project['name']}", '',
             f"{GENRES.get(project['genre'], project['genre'])} · 目前階段：{STAGES.get(project['stage'], project['stage'])}"
             f" · {'公開' if project['is_public'] else '不公開'}", '']
    if project['tagline']:
        lines += [f"> {project['tagline']}", '']
    if project['summary']:
        lines += ['## 簡介', '', block(project['summary']), '']
    writing = data['writing']
    lines += ['## 想法與 GDD', '']
    if writing['idea']:
        lines += ['### 初步想法', '', block(writing['idea']), '']
    for field, label in GDD_LABELS:
        text = writing['gdd'].get(field, '')
        if text:
            lines += [f'### {label}', '', block(text), '']
    if not writing['idea'] and not any(writing['gdd'].get(field) for field, _ in GDD_LABELS):
        lines += ['（還沒有內容）', '']
    return lines


def task_lines(task, playtest_dates):
    extras = [STATUS.get(task['status'], task['status'])]
    if task['due_date']:
        extras.append(f"到期 {task['due_date']}")
    if task['playtest_id'] in playtest_dates:
        extras.append(f"來自 {playtest_dates[task['playtest_id']]} 的試玩")
    lines = [f"- [{'x' if task['status'] == 'done' else ' '}] {task['title']}（{'，'.join(extras)}）"]
    if task['description']:
        lines += [f'  {line}' for line in task['description'].splitlines()]
    for link in task['links']:
        lines.append(f"  - 參考：[{link['title'] or link['url']}]({link['url']})")
    for file in task['attachments']:
        lines.append(f"  - 附件：{file['name']}")
    return lines


def tasks_section(data):
    lines = ['## 任務', '']
    playtest_dates = {item['id']: item['played_on'] for item in data['playtests']}
    if not data['tasks']:
        lines += ['（沒有任務）', '']
    for stage, stage_name in STAGES.items():
        stage_tasks = [task for task in data['tasks'] if task['stage'] == stage]
        if not stage_tasks:
            continue
        lines += [f'### {stage_name}', '']
        for task in stage_tasks:
            lines += task_lines(task, playtest_dates)
        lines.append('')
    return lines


def playtests_section(data):
    lines = ['## 試玩紀錄', '']
    if not data['playtests']:
        lines += ['（沒有試玩紀錄）', '']
    for item in data['playtests']:
        facts = [fact for fact in (f"{item['players']} 人" if item['players'] else '',
                                   f"{item['minutes']} 分鐘" if item['minutes'] else '',
                                   f"版本：{item['version']}" if item['version'] else '') if fact]
        lines += [f"### {item['played_on']}" + (f"（{'、'.join(facts)}）" if facts else ''), '']
        if item['result']:
            lines += [f"**結果：** {block(item['result'])}", '']
        if item['notes']:
            lines += ['**觀察：**', '', block(item['notes']), '']
        if item['decisions']:
            lines += ['**決定：**', ''] + [f'- {line.strip()}' for line in item['decisions'].splitlines() if line.strip()] + ['']
    return lines


def cards_section(works):
    lines = ['## 卡牌', '']
    if works['cards']:
        lines += ['| 名稱 | 類型 | 費用 | 效果 | 屬性 |', '|---|---|---|---|---|']
        for card in works['cards']:
            attributes = '、'.join(f"{item['name']} {item['value']}".strip() for item in card['attributes'])
            effect = card['effect'].replace('|', '｜').replace('\n', '<br>')
            lines.append(f"| {card['name']} | {card['type']} | {card['cost']} | {effect} | {attributes} |")
        lines.append('')
    else:
        lines += ['（這個專案沒有卡牌）', '']
    return lines


def decks_section(works):
    lines = ['## 牌組', '']
    if not works['decks']:
        lines += ['（這個專案沒有牌組）', '']
    for deck in works['decks']:
        total = sum(entry['quantity'] for entry in deck['cards'])
        lines += [f"### {deck['name']}（{total} 張）", '']
        lines += [f"- {entry['name']} × {entry['quantity']}" for entry in deck['cards']] or ['（還沒有卡牌）']
        lines.append('')
    return lines


def canvases_section(works):
    lines = ['## 靈感畫布', '']
    if not works['canvases']:
        lines += ['（這個專案沒有畫布）', '']
    for canvas in works['canvases']:
        names = {node['id']: node['text'].splitlines()[0] if node['text'].strip() else '（空白）' for node in canvas['nodes']}
        lines += [f"### {canvas['name']}", '']
        for node in canvas['nodes']:
            kind = '便利貼' if node['type'] == 'note' else '概念'
            lines.append(f"- {kind}：{block(node['text']) or '（空白）'}")
        for source, target in canvas['edges']:
            lines.append(f"- 連線：{names.get(source, source)} — {names.get(target, target)}")
        lines.append('')
    return lines


def history_section(data):
    if not data['stage_history']:
        return []
    lines = ['## 階段紀錄', '']
    for change in data['stage_history']:
        lines.append(f"- {change['changed_at'][:10]}：{STAGES.get(change['from_stage'], change['from_stage'])} → "
                     f"{STAGES.get(change['to_stage'], change['to_stage'])}")
    lines.append('')
    return lines


def markdown(data):
    works = data['works']
    lines = (overview_lines(data) + tasks_section(data) + playtests_section(data) + cards_section(works)
             + decks_section(works) + canvases_section(works) + history_section(data))
    return '\n'.join(lines + ['---', f"由 PLAYGROUND 匯出：{data['exported_at']}", ''])


def zip_archive(data, uploads):
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('project.json', json.dumps(data, ensure_ascii=False, indent=2))
        archive.writestr('README.md', markdown(data))
        used = set()
        for file in data['files']:
            path = uploads / file['id']
            if path.is_file():
                archive.write(path, f"attachments/{unique_name(file['name'], used)}")
    return buffer.getvalue()


def create_export_router(database_path: Path, auth) -> APIRouter:
    uploads = uploads_dir(database_path)
    router = APIRouter(prefix='/api/projects', tags=['Project export'])

    @router.get('/{project_id}/export')
    def export_project(project_id: str, request: Request, format: str = 'zip'):
        if format not in ('json', 'md', 'zip'):
            raise HTTPException(422, '匯出格式只能是 json、md 或 zip。')
        key = auth.owner_key(auth.require_session(request).user_id)
        with open_database(database_path) as db:
            data = collect(db, project_id, key)
        stem = f"{file_stem(data['project']['name'])}-{data['exported_at'][:10]}"
        headers = {'Cache-Control': 'no-store'}
        if format == 'json':
            content = json.dumps(data, ensure_ascii=False, indent=2).encode('utf-8')
            return Response(content, media_type='application/json; charset=utf-8',
                            headers={**headers, 'Content-Disposition': attachment(f'{stem}.json')})
        if format == 'md':
            return Response(markdown(data).encode('utf-8'), media_type='text/markdown; charset=utf-8',
                            headers={**headers, 'Content-Disposition': attachment(f'{stem}.md')})
        return Response(zip_archive(data, uploads), media_type='application/zip',
                        headers={**headers, 'Content-Disposition': attachment(f'{stem}.zip')})

    return router
