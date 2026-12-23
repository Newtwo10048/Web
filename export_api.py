# 【說明】export_api.py：匯出整個專案。目前只開放 ZIP（刪除專案前的下載備份會用到），其他格式已停用。
# 做法：collect() 把資料全部收集起來 → markdown() 寫成文件 → zip_archive() 包成 ZIP。
"""Export one whole project (需求 117): GET api/projects/{id}/export?format=json|md|zip.

JSON keeps every field, Markdown is a readable document (GDD, tasks, playtests, cards, decks, canvases), and
the ZIP holds both plus the task attachments. format=doc is the design document for Word (需求 40) and
format=blind a blind-test pack (需求 96). The owner and invited teammates can export it.
"""
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from urllib.parse import quote
import html
import json
import re
import sqlite3
import zipfile

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from access import acting_key
from db import open_database
from project_models import GENRES, PHASES, STAGES
from project_store import project_row, uploads_dir

STATUS = {'todo': '待辦', 'doing': '進行中', 'done': '已完成'}
GDD_LABELS = (('premise', '一句話概念'), ('world', '世界觀與故事'), ('gameplay', '核心玩法'),
              ('mechanics', '規則與系統'), ('audience', '目標玩家'))
UNSAFE_NAME = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]')


# 【說明】把專案名稱整理成可以當檔名的文字。
def file_stem(name):
    stem = UNSAFE_NAME.sub('', name).strip(' .')[:60]
    return stem or 'project'


# 【說明】組出下載用的標頭，讓中文檔名可以正常顯示。
def attachment(filename):
    """RFC 6266: a plain ASCII name for older browsers, then the real (UTF-8) name."""
    stem, _, extension = filename.rpartition('.')
    fallback = filename if filename.isascii() else f'playground-project.{extension}'
    fallback = re.sub(r'[^A-Za-z0-9._-]+', '-', fallback).strip('-') or f'playground-project.{extension}'
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename)}"


# 【說明】ZIP 裡檔名重複時，在後面加 -2、-3。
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


# 【說明】收集任務，連同附件和留言。
def collect_tasks(db, project_id, files):
    tasks = []
    for row in db.execute('''SELECT * FROM project_tasks WHERE project_id = ?
            ORDER BY due_date IS NULL, due_date, created_at, id''', (project_id,)):
        task = dict(row)
        task.pop('project_id', None)
        # links, checklist, labels, blocked_by, refs… are stored as *_json columns.
        for field in [name for name in list(task) if name.endswith('_json')]:
            task[field[:-5]] = json.loads(task.pop(field) or '[]')
        task['attachments'] = [item for item in files if item['task_id'] == task['id']]
        task['comments'] = [dict(comment) for comment in db.execute('''SELECT author, text, created_at FROM task_comments
            WHERE project_id = ? AND task_id = ? ORDER BY created_at''', (project_id, task['id']))]
        tasks.append(task)
    return tasks


# 【說明】收集里程碑和回顧。
def collect_progress(db, project_id):
    """Milestones, the project's own stage names and rounds, and the retrospective (需求 66–70)."""
    try:
        milestones = [dict(row, done=bool(row['done_at'])) for row in db.execute(
            'SELECT name, due_date, done_at FROM project_milestones WHERE project_id = ? ORDER BY due_date', (project_id,))]
        progress = db.execute('SELECT stage_labels_json, rounds_json, retro_json FROM project_progress WHERE project_id = ?',
                              (project_id,)).fetchone()
    except sqlite3.OperationalError:   # the progress tables appear with the first use of progress_api
        milestones, progress = [], None
    return milestones, {'stage_labels': json.loads(progress['stage_labels_json']) if progress else {},
                        'rounds': json.loads(progress['rounds_json']) if progress else {},
                        'retro': json.loads(progress['retro_json']) if progress and progress['retro_json'] else None}


# 【說明】收集卡牌、牌組、畫布。
def collect_works(db, project_id, key):
    works = {'canvases': [], 'cards': [], 'decks': []}
    for row in db.execute('''SELECT * FROM works WHERE owner_key = ? AND project_id = ?
            ORDER BY kind, created_at, id''', (key, project_id)):
        item = {'id': row['id'], 'name': row['name'], 'is_public': bool(row['is_public']),
                'created_at': row['created_at'], 'updated_at': row['updated_at']}
        if row['kind'] == 'canvas':
            item['nodes'] = [dict(node) for node in db.execute('''SELECT id, text, x, y, type, category, w, link, image
                FROM canvas_nodes WHERE work_id = ? ORDER BY rowid''', (row['id'],))]
            item['edges'] = [[edge[0], edge[1], edge[2]] for edge in db.execute(
                'SELECT source_id, target_id, label FROM canvas_edges WHERE work_id = ?', (row['id'],))]
            works['canvases'].append(item)
        elif row['kind'] == 'card':
            card = db.execute('SELECT * FROM work_cards WHERE work_id = ?', (row['id'],)).fetchone()
            item.update(cost=card['cost'], type=card['card_type'], symbol=card['symbol'], effect=card['effect'],
                        attributes=json.loads(card['attrs_json'] or '[]'),
                        keywords=json.loads(card['keywords_json'] or '[]') if 'keywords_json' in card.keys() else [])
            works['cards'].append(item)
        else:
            item['cards'] = [{'card_id': entry['card_id'], 'name': entry['name'], 'quantity': entry['quantity']}
                             for entry in db.execute('''SELECT dc.card_id, c.name, dc.quantity FROM deck_cards dc
                JOIN works c ON c.id = dc.card_id WHERE dc.deck_id = ? AND (c.is_public = 1 OR c.owner_key = ?)
                ORDER BY c.name''', (row['id'], key))]
            works['decks'].append(item)
    return works


# 【說明】收集完成過的版本。
def collect_versions(db, project_id):
    """Finished versions (version_api.py) with their summaries and snapshots; none on an older database."""
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_versions'").fetchone():
        return []
    return [{'name': row['name'], 'started_at': row['started_at'], 'finished_at': row['finished_at'], 'notes': row['notes'],
             'is_release': bool(row['is_release']), 'known_issues': row['known_issues'],
             'summary': json.loads(row['summary_json'] or '{}'), 'snapshot': json.loads(row['snapshot_json'] or '{}')}
            for row in db.execute('''SELECT * FROM project_versions WHERE project_id = ? AND finished_at IS NOT NULL
                ORDER BY number''', (project_id,))]


# 【說明】把專案的全部資料收集成一個大字典，後面的函式都從這裡拿資料。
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
        decisions, followups_json, created_at, updated_at FROM project_playtests WHERE project_id = ?
        ORDER BY played_on, created_at''', (project_id,))]
    for playtest in playtests:
        playtest['followups'] = json.loads(playtest.pop('followups_json') or '[]')
    devlogs = [dict(row, is_public=bool(row['is_public'])) for row in db.execute('''SELECT id, stage, title, text, is_public,
        created_at, updated_at FROM project_devlogs WHERE project_id = ? ORDER BY created_at''', (project_id,))]
    milestones, progress = collect_progress(db, project_id)
    versions = collect_versions(db, project_id)
    info = {key_: project[key_] for key_ in ('id', 'name', 'genre', 'stage', 'summary', 'created_at', 'updated_at')}
    info['is_public'] = bool(publication['is_public']) if publication else False
    info['tagline'] = publication['tagline'] if publication else ''
    return {
        'format': 'playground-project', 'version': 1,
        'exported_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'project': info,
        'writing': {'idea': writing.get('idea', ''), 'gdd': writing.get('gdd', {}),
                    'sections': writing.get('sections', []), 'order': writing.get('order', []),
                    'hidden': writing.get('hidden', []), 'section_status': writing.get('section_status', {}),
                    'glossary': writing.get('glossary', []),
                    'repository_url': writing.get('repository_url', ''), 'branch': writing.get('branch', 'main')},
        'tasks': tasks, 'stage_history': history, 'playtests': playtests, 'devlogs': devlogs,
        'works': collect_works(db, project_id, key), 'files': files, 'milestones': milestones, 'progress': progress,
        'versions': versions,
        'version_images': [dict(row) for row in db.execute('SELECT file_id, mime, data_base64 FROM project_version_images WHERE project_id = ?', (project_id,))]
    }


# 【說明】依照作者排的順序列出 GDD 章節，隱藏的不列。
def ordered_sections(writing):
    """The GDD in the author's order (需求 35): (id, title, text), built-in and own sections, hidden ones left out."""
    built_in = [('idea', '初步想法', writing.get('idea', ''))] + [
        (field, label, writing.get('gdd', {}).get(field, '')) for field, label in GDD_LABELS]
    custom = [(item['id'], item['title'], item['text']) for item in writing.get('sections', [])]
    every = {item[0]: item for item in built_in + custom}
    order = [key for key in writing.get('order', []) if key in every]
    order += [key for key in every if key not in order]
    return [every[key] for key in order if key not in writing.get('hidden', [])]


# 【說明】讓換行在 Markdown 裡也會換行。
def block(text):
    """Keep the author's line breaks in Markdown (two spaces before a newline)."""
    return '  \n'.join(line.rstrip() for line in str(text).strip().splitlines())


# 【說明】文件開頭：名稱、簡介、GDD、名詞表。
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
    sections = [item for item in ordered_sections(writing) if item[2]]
    for _key, title, text in sections:
        lines += [f'### {title}', '', block(text), '']
    if not sections:
        lines += ['（還沒有內容）', '']
    if writing.get('glossary'):
        lines += ['### 名詞表', '', '| 名詞 | 說明 | 不要寫成 |', '|---|---|---|']
        for entry in writing['glossary']:
            lines.append(f"| {entry['term']} | {entry['definition'].replace('|', '｜')} | {'、'.join(entry.get('avoid', []))} |")
        lines.append('')
    return lines


# 【說明】一個任務的文字。
def task_lines(task, playtest_dates):
    extras = [STATUS.get(task['status'], task['status'])]
    if task['due_date']:
        extras.append(f"到期 {task['due_date']}")
    if task['playtest_id'] in playtest_dates:
        extras.append(f"來自 {playtest_dates[task['playtest_id']]} 的試玩")
    if task.get('priority'):
        extras.append({'high': '高優先', 'medium': '中優先', 'low': '低優先'}.get(task['priority'], task['priority']))
    if task.get('assignee'):
        extras.append(f"負責：{task['assignee']}")
    extras += [f'#{label}' for label in task.get('labels', [])]
    lines = [f"- [{'x' if task['status'] == 'done' else ' '}] {task['title']}（{'，'.join(extras)}）"]
    if task['description']:
        lines += [f'  {line}' for line in task['description'].splitlines()]
    for link in task['links']:
        lines.append(f"  - 參考：[{link['title'] or link['url']}]({link['url']})")
    for file in task['attachments']:
        lines.append(f"  - 附件：{file['name']}")
    for item in task.get('checklist', []):
        lines.append(f"  - [{'x' if item['done'] else ' '}] {item['text']}")
    for comment in task.get('comments', []):
        lines.append(f"  - 留言（{comment['created_at'][:10]}）：{comment['text']}")
    return lines


# 【說明】任務的段落，依階段分組。
def tasks_section(data):
    lines = ['## 任務', '']
    playtest_dates = {item['id']: item['played_on'] for item in data['playtests']}
    if not data['tasks']:
        lines += ['（沒有任務）', '']
    for stage_name, stages in PHASES.items():
        stage_tasks = [task for task in data['tasks'] if task['stage'] in stages]
        if not stage_tasks:
            continue
        lines += [f'### {stage_name}', '']
        for task in stage_tasks:
            lines += task_lines(task, playtest_dates)
        lines.append('')
    return lines


# 【說明】試玩紀錄的段落。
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
        if item.get('followups'):
            names = {task['id']: task['title'] for task in data['tasks']}
            outcomes = {'resolved': '已解決', 'improved': '有改善', 'unchanged': '沒有改善', 'worse': '變得更差'}
            lines += ['**修改驗證：**', ''] + [f"- {names.get(entry['task_id'], '已刪除的任務')}：{outcomes.get(entry['outcome'], '')} {entry['note']}" for entry in item['followups']] + ['']
    return lines


# 【說明】里程碑和回顧的段落。
def progress_section(data):
    lines = []
    if data.get('milestones'):
        lines += ['## 里程碑', ''] + [f"- {'☑' if item['done'] else '☐'} {item['due_date']} {item['name']}"
                                    for item in data['milestones']] + ['']
    retro = (data.get('progress') or {}).get('retro')
    if retro:
        lines += ['## 回顧', '']
        for label, field in (('做得好的', 'good'), ('要改進的', 'improve'), ('發佈說明', 'notes')):
            if retro.get(field):
                lines += [f'**{label}：**', '', block(retro[field]), '']
    return lines


# 【說明】版本的段落。
def versions_section(data):
    if not data.get('versions'):
        return []
    lines = ['## 版本', '']
    for item in data['versions']:
        counts = item['summary'].get('counts', {})
        lines += [f"### {item['name']}（{item['started_at'][:10]} – {item['finished_at'][:10]}）", '',
                  f"完成 {counts.get('tasks_done', 0)} 個任務、試玩 {counts.get('playtests', 0)} 場、"
                  f"卡牌修改 {counts.get('card_changes', 0)} 次。", '']
        if item['notes']:
            lines += [block(item['notes']), '']
        if item.get('is_release'):
            lines += ['正式發佈版本', '']
        if item.get('known_issues'):
            lines += ['**已知問題：**', '', block(item['known_issues']), '']
        lines += [f'- {title}' for title in item['summary'].get('tasks_done', [])]
        lines += [f"- {change['card']}：{change['changes']}" for change in item['summary'].get('card_changes', [])]
        lines.append('')
    return lines


# 【說明】開發日誌的段落。
def devlog_section(data):
    lines = ['## 開發日誌', '']
    if not data['devlogs']:
        lines += ['（沒有開發日誌）', '']
    for log in data['devlogs']:
        lines += [f"### {log['created_at'][:10]} {log['title']}（{STAGES.get(log['stage'], log['stage'])}{'・公開' if log['is_public'] else ''}）", '']
        if log['text']:
            lines += [block(log['text']), '']
    return lines


# 【說明】卡牌的表格。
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


# 【說明】牌組的清單。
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


# 【說明】畫布的節點和連線。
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
        for source, target, *label in canvas['edges']:
            text = f"（{label[0]}）" if label and label[0] else ''
            lines.append(f"- 連線：{names.get(source, source)} → {names.get(target, target)}{text}")
        lines.append('')
    return lines


# 【說明】階段切換的紀錄。
def history_section(data):
    if not data['stage_history']:
        return []
    lines = ['## 階段紀錄', '']
    for change in data['stage_history']:
        lines.append(f"- {change['changed_at'][:10]}：{STAGES.get(change['from_stage'], change['from_stage'])} → "
                     f"{STAGES.get(change['to_stage'], change['to_stage'])}")
    lines.append('')
    return lines


# 【說明】把上面所有段落接成一份 README.md。
def markdown(data):
    works = data['works']
    lines = (overview_lines(data) + tasks_section(data) + playtests_section(data) + versions_section(data)
             + progress_section(data) + devlog_section(data) + cards_section(works) + decks_section(works) + canvases_section(works)
             + history_section(data))
    return '\n'.join(lines + ['---', f"由 PLAYGROUND 匯出：{data['exported_at']}", ''])


# 【說明】做成 Word 可以打開的 HTML（已停用）。
def word_document(data):
    """An HTML document with Word's markers: headings, paragraphs, the glossary and the cards."""
    esc = html.escape
    project = data['project']
    parts = [f'<h1>{esc(project["name"])}</h1>',
             f'<p>{esc(GENRES.get(project["genre"], project["genre"]))} · {esc(STAGES.get(project["stage"], project["stage"]))}</p>']
    if project.get('tagline'):
        parts.append(f'<p><i>{esc(project["tagline"])}</i></p>')
    for _key, title, text in ordered_sections(data['writing']):
        if text:
            paragraphs = ''.join(f'<p>{esc(line)}</p>' for line in text.splitlines() if line.strip())
            parts.append(f'<h2>{esc(title)}</h2>{paragraphs}')
    glossary = data['writing'].get('glossary', [])
    if glossary:
        rows = ''.join(f'<tr><td>{esc(entry["term"])}</td><td>{esc(entry["definition"])}</td>'
                       f'<td>{esc("、".join(entry.get("avoid", [])))}</td></tr>' for entry in glossary)
        parts.append(f'<h2>名詞表</h2><table border="1" cellpadding="4"><tr><th>名詞</th><th>說明</th><th>不要寫成</th></tr>{rows}</table>')
    cards = data['works']['cards']
    if cards:
        rows = ''.join(f'<tr><td>{esc(card["name"])}</td><td>{esc(card["type"])}</td><td>{card["cost"]}</td>'
                       f'<td>{esc(card["effect"])}</td></tr>' for card in cards)
        parts.append(f'<h2>卡牌</h2><table border="1" cellpadding="4"><tr><th>名稱</th><th>類型</th><th>費用</th><th>效果</th></tr>{rows}</table>')
    return ('<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">'
            f'<head><meta charset="utf-8"><title>{esc(project["name"])}</title>'
            '<style>body{font-family:"Microsoft JhengHei","Noto Sans TC",sans-serif;line-height:1.6}'
            'h1{font-size:24pt}h2{font-size:16pt;margin-top:18pt}td,th{font-size:10.5pt}</style></head>'
            f'<body>{"".join(parts)}</body></html>')


RULEBOOK_TITLES = ('配件', '遊戲準備', '範例回合', '常見問題')


# 【說明】做成 CSV 文字。
def csv_text(rows):
    # 【說明】內容有逗號、引號或換行時，用引號包起來。
    def cell(value):
        text = str(value if value is not None else '')
        return f'"{text.replace(chr(34), chr(34) * 2)}"' if any(char in text for char in ',"\r\n') else text
    return '\ufeff' + '\r\n'.join(','.join(cell(value) for value in row) for row in rows)


# 【說明】盲測包：只有規則和卡牌，不含設計者的筆記（已停用）。
def blind_pack(data, form_url=''):
    """需求 96: what a blind tester needs, and nothing of the designer's notes: rules, card lists, the feedback form."""
    project = data['project']
    sections = ordered_sections(data['writing'])
    rule_keys = {'gameplay', 'mechanics'} | {key for key, title, _ in sections if title in RULEBOOK_TITLES}
    rules = [f"# {project['name']} 規則書", '']
    if project.get('tagline'):
        rules += [f"> {project['tagline']}", '']
    for key, title, text in sections:
        if key in rule_keys and str(text).strip():
            rules += [f'## {title}', '', str(text).strip(), '']
    if len(rules) <= 3:
        rules += ['（還沒有寫規則。請在 GDD 的「核心玩法」「機制」或規則書章節寫好再產生盲測包。）', '']
    head = ['名稱', '類型', '費用', '效果', '關鍵字', '屬性']
    row = lambda card: [card['name'], card['type'], card['cost'], card['effect'], '、'.join(card.get('keywords', [])),
                        '；'.join(f"{item['name']}:{item['value']}" for item in card['attributes'])]
    cards = data['works']['cards']
    guide = [f"{project['name']} — 盲測說明", '',
             '1. 先只看「規則書.md」學會遊戲，遇到不懂的地方請記下來，不要問設計者。',
             '2. 照「卡牌清單.csv」或牌組清單準備卡牌（可以用工具箱的「列印（print-and-play）」印出）。',
             '3. 玩完後填回饋表' + (f'：{form_url}' if form_url else '（設計者還沒產生回饋表連結）。'), '',
             '這份檔案不含設計者的筆記與個人資料。']
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('給測試者的說明.txt', '\r\n'.join(guide))
        archive.writestr('規則書.md', '\n'.join(rules))
        archive.writestr('卡牌清單.csv', csv_text([head] + [row(card) for card in cards]))
        by_id = {card['id']: card for card in cards}
        used = set()
        for deck in data['works']['decks']:
            lines = [['數量', *head]] + [[entry['quantity'], *row(by_id[entry['card_id']])] if entry['card_id'] in by_id
                                         else [entry['quantity'], entry['name']] for entry in deck['cards']]
            archive.writestr(f"牌組/{unique_name(deck['name'] + '.csv', used)}", csv_text(lines))
        if form_url:
            archive.writestr('回饋表連結.url', f'[InternetShortcut]\r\nURL={form_url}\r\n')
    return buffer.getvalue()


# 【說明】在記憶體裡建立 ZIP：資料 JSON、文件、所有附件。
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


# 【說明】組裝匯出的 API。
def create_export_router(database_path: Path, auth) -> APIRouter:
    uploads = uploads_dir(database_path)
    router = APIRouter(prefix='/api/projects', tags=['Project export'])

    # 【說明】GET api/projects/{專案}/export：下載 ZIP。瀏覽器看到 Content-Disposition 就會存成檔案。
    @router.get('/{project_id}/export')
    def export_project(project_id: str, request: Request, format: str = 'zip'):
        # 【停用】其他匯出格式：原本是 ('json', 'md', 'zip', 'doc', 'blind')；zip 保留給「刪除專案前先下載」
        if format != 'zip':
            raise HTTPException(422, '匯出格式只能是 zip。')
        key = auth.owner_key(auth.require_session(request).user_id)
        key = acting_key(database_path, project_id, key)  # teammates may export too (需求 102)
        with open_database(database_path) as db:
            data = collect(db, project_id, key)
        stem = f"{file_stem(data['project']['name'])}-{data['exported_at'][:10]}"
        headers = {'Cache-Control': 'no-store'}
        # 【停用】匯出 JSON、Markdown、Word、盲測包
        # if format == 'json':
        #     content = json.dumps(data, ensure_ascii=False, indent=2).encode('utf-8')
        #     return Response(content, media_type='application/json; charset=utf-8',
        #                     headers={**headers, 'Content-Disposition': attachment(f'{stem}.json')})
        # if format == 'md':
        #     return Response(markdown(data).encode('utf-8'), media_type='text/markdown; charset=utf-8',
        #                     headers={**headers, 'Content-Disposition': attachment(f'{stem}.md')})
        # if format == 'doc':
        #     # 需求 40: the design document as a file Word (and LibreOffice, Pages) opens.
        #     return Response(word_document(data).encode('utf-8'), media_type='application/msword; charset=utf-8',
        #                     headers={**headers, 'Content-Disposition': attachment(f'{stem}-設計文件.doc')})
        # if format == 'blind':
        #     with open_database(database_path) as db:
        #         try:
        #             ref = db.execute('SELECT ref FROM project_refs WHERE project_id = ?', (project_id,)).fetchone()
        #         except sqlite3.OperationalError:
        #             ref = None
        #     form = f"{str(request.base_url).rstrip('/')}/feedback.html?p={ref['ref']}" if ref else ''
        #     return Response(blind_pack(data, form), media_type='application/zip',
        #                     headers={**headers, 'Content-Disposition': attachment(f'{stem}-盲測包.zip')})
        # 【停用結束】匯出 JSON、Markdown、Word、盲測包
        return Response(zip_archive(data, uploads), media_type='application/zip',
                        headers={**headers, 'Content-Disposition': attachment(f'{stem}.zip')})

    return router
