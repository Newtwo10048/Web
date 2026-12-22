// The read-only project page (需求 107): no login, nothing editable. Text is placed with textContent only.
import { $, element } from './dom.js';
import { fetchJson } from './api.js';

const token = new URLSearchParams(location.search).get('t') || '';
const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
const STATUS = { todo: '待辦', doing: '進行中', done: '完成' };

function section(title, ...children) {
  const box = element('section', 'share-section');
  box.append(element('h2', '', title), ...children);
  return box;
}

async function start() {
  if (!token) { $('#share-status').textContent = '網址裡沒有分享碼。'; return; }
  try {
    const data = await fetchJson(`api/shared/${encodeURIComponent(token)}`);
    const body = $('#share-body');
    document.title = `${data.project.name} — PLAYGROUND（唯讀）`;
    const head = element('header', 'share-head');
    head.append(element('h1', '', data.project.name),
      element('p', '', `${GENRES[data.project.genre] || data.project.genre} · 目前階段：${data.project.stage_name} · 最後更新 ${data.project.updated_at.slice(0, 10)}`));
    if (data.project.summary) head.append(element('p', 'share-summary', data.project.summary));
    body.append(head);
    if (data.milestones.length) {
      const list = element('ul');
      data.milestones.forEach(item => list.append(element('li', '', `${item.done ? '☑' : '☐'} ${item.due_date} ${item.name}`)));
      body.append(section('里程碑', list));
    }
    data.sections.forEach(item => body.append(section(item.title, element('p', 'share-text', item.text))));
    if (data.glossary.length) {
      const list = element('dl', 'share-glossary');
      data.glossary.forEach(entry => list.append(element('dt', '', entry.term), element('dd', '', entry.definition || '')));
      body.append(section('名詞表', list));
    }
    if (data.tasks.length) {
      const table = element('table', 'share-table');
      const headRow = element('tr');
      ['任務', '狀態', '到期日'].forEach(text => headRow.append(element('th', '', text)));
      table.append(headRow);
      data.tasks.forEach(task => {
        const row = element('tr');
        [task.title, STATUS[task.status] || task.status, task.due_date || '—'].forEach(text => row.append(element('td', '', text)));
        table.append(row);
      });
      body.append(section(`任務（${data.tasks.filter(task => task.status === 'done').length}／${data.tasks.length} 完成）`, table));
    }
    if (data.cards.length) {
      const list = element('ul', 'share-cards');
      data.cards.forEach(card => {
        const item = element('li');
        item.append(element('strong', '', `${card.name}`), element('small', '', ` ${card.type} · 費用 ${card.cost}`));
        if (card.effect) item.append(element('p', '', card.effect));
        list.append(item);
      });
      body.append(section(`卡牌（${data.cards.length} 張）`, list));
    }
    body.append(element('p', 'form-hint', '這是設計者分享的唯讀頁面，內容可能還在修改中。'));
    $('#share-status').hidden = true;
    body.hidden = false;
  } catch (error) {
    $('#share-status').textContent = error.status === 404 ? '這個分享連結不存在，或設計者已經停用。' : `載入失敗：${error.message}`;
  }
}
void start();
