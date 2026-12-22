// Quick capture (需求 126) with an offline queue (需求 127) and a photo from the camera (需求 128).
import { authState, onAuthChange, authJson, refreshAuth } from './auth.js';
import { $, element } from './dom.js';
import { showToast } from './toast.js';
import { csrfHeaders } from './api.js';

const QUEUE_KEY = 'playground-quick-queue';
const LAST_KEY = 'playground-quick-project';
const ACCOUNT_KEY = 'playground-quick-account';
let started = false;
let flushing = false;
let activeAccount = '';

const readQueue = () => { try { const items = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(items) ? items : []; } catch { return []; } };
const writeQueue = items => { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(items)); return true; } catch { return false; } };
const ownedQueue = () => readQueue().filter(item => !item.account || item.account === activeAccount);
const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 16) : Math.random().toString(36).slice(2, 18));

function showQueue() {
  if (authState().status === 'anonymous') {
    $('#quick-pending').hidden = true;
    $('#quick-queue').textContent = '';
    return;
  }
  const items = ownedQueue();
  $('#quick-queue').textContent = items.length ? `有 ${items.length} 個點子尚未同步。可以重試或複製內容。` : '';
  $('#quick-pending').hidden = !items.length;
  $('#quick-pending-list').replaceChildren(...items.map(item => {
    const row = element('div', 'form-hint');
    const text = element('textarea');
    text.value = item.text;
    text.readOnly = true;
    text.rows = 2;
    text.setAttribute('aria-label', '尚未同步的點子');
    const copy = element('button', 'secondary', '複製內容');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(item.text); showToast('已複製。'); }
      catch { text.focus(); text.select(); }
    });
    row.append(text, copy);
    if (item.error) row.append(element('p', 'form-hint', item.error));
    return row;
  }));
}

async function upload(projectId, file, taskId = '') {
  const query = new URLSearchParams({ name: file.name || 'photo.jpg', ...(taskId ? { task: taskId } : {}) });
  const response = await fetch(`api/projects/${encodeURIComponent(projectId)}/files?${query}`, {
    method: 'POST', credentials: 'same-origin', body: file,
    headers: { 'Content-Type': 'application/octet-stream', ...csrfHeaders() }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.detail || result.message || `HTTP ${response.status}`);
  return result;
}

async function saveIdea(item, photo = null) {
  const title = item.text.split('\n').find(line => line.trim())?.trim().slice(0, 120) || '點子';
  if (item.kind === 'note') {
    const works = (await authJson('api/works')).items;
    const previous = works.find(work => work.kind === 'canvas' && work.project_id === item.project_id && work.nodes?.some(node => node.id === item.id));
    if (previous) return `已放到「${previous.name}」畫布。`;
    let board = works.find(work => work.kind === 'canvas' && work.is_owner && work.project_id === item.project_id && work.name === '點子收件匣')
      || works.find(work => work.kind === 'canvas' && work.is_owner && work.project_id === item.project_id);
    if (!board) board = await authJson('api/works', { method: 'POST', body: { kind: 'canvas', name: '點子收件匣', project_id: item.project_id } });
    const full = await authJson(`api/works/${encodeURIComponent(board.id)}`);
    if (full.nodes.some(node => node.id === item.id)) return `已放到「${board.name}」畫布。`;
    const image = photo ? (await upload(item.project_id, photo)).id : '';
    const bottom = Math.max(24, ...full.nodes.map(node => node.y + 140));
    const node = { id: item.id, text: item.text.slice(0, 500), x: 24 + (full.nodes.length % 3) * 236, y: Math.min(bottom, 4000), type: 'note', ...(image ? { image } : {}) };
    await authJson(`api/works/${encodeURIComponent(board.id)}/canvas`, { method: 'PUT',
      body: { nodes: [...full.nodes, node], edges: full.edges, updated_at: full.updated_at } });
    return `已放到「${board.name}」畫布。`;
  }
  const flow = await authJson(`api/projects/${encodeURIComponent(item.project_id)}/workflow`);
  const existing = await authJson(`api/projects/${encodeURIComponent(item.project_id)}/tasks`);
  if (existing.items.some(task => task.id === item.id)) return '已加到看板的「待辦」。';
  await authJson(`api/projects/${encodeURIComponent(item.project_id)}/tasks`, { method: 'POST', body: {
    id: item.id, title, status: 'todo', stage: flow.stage, labels: ['點子'],
    description: item.text.length > title.length ? item.text.slice(0, 2000) : '', updated_at: flow.updated_at } });
  if (photo) await upload(item.project_id, photo, item.id);
  return '已加到看板的「待辦」。';
}

async function flush() {
  if (flushing || !navigator.onLine || authState().status !== 'signed-in') return;
  flushing = true;
  let queue = ownedQueue();
  let saved = 0;
  try {
    for (const item of [...queue]) {
      if (item.account && item.account !== activeAccount) break;
      try {
        await saveIdea(item);
        queue = readQueue().filter(entry => entry.id !== item.id);
        if (!writeQueue(queue)) break;
        saved++;
      } catch (problem) {
        if (problem.status === 404 || problem.status === 422 || problem.status === 403) {
          writeQueue(readQueue().map(entry => entry.id === item.id ? { ...entry, error: problem.message } : entry));
        } else break;
      }
    }
  } finally {
    flushing = false;
    showQueue();
    if (saved) showToast(`離線時寫的 ${saved} 個點子已經存進專案。`);
  }
}

async function start(state) {
  if (state.status === 'unknown') return;
  const offline = state.status === 'error';  // no answer from the server: probably no network
  if (state.status !== 'signed-in' && !offline) {
    started = false;
    activeAccount = '';
    $('#quick-status').replaceChildren(document.createTextNode('要先登入才能把點子存進專案。'), element('a', '', ' 前往登入'));
    $('#quick-status a').href = 'studio.html?next=quick.html#auth';
    $('#quick-form').hidden = true;
    $('#quick-pending').hidden = true;
    $('#quick-queue').textContent = '';
    return;
  }
  let nextAccount = state.user?.created_at || '';
  try {
    if (offline) nextAccount = localStorage.getItem(ACCOUNT_KEY) || '';
    else localStorage.setItem(ACCOUNT_KEY, nextAccount);
  } catch { /* storage blocked */ }
  if (nextAccount !== activeAccount) started = false;
  activeAccount = nextAccount;
  if (started) return;
  started = true;
  showQueue();
  try {
    if (offline) throw new Error('目前連不上伺服器');
    const projects = (await authJson('api/member/projects')).items || [];
    try { localStorage.setItem('playground-quick-projects', JSON.stringify(projects.map(({ id, name }) => ({ id, name })))); } catch { /* storage blocked */ }
    if (!projects.length) {
      $('#quick-status').replaceChildren(document.createTextNode('還沒有專案。'), element('a', '', ' 先建立一個專案'));
      $('#quick-status a').href = 'studio.html#my-projects';
      return;
    }
    let last = '';
    try { last = localStorage.getItem(LAST_KEY) || ''; } catch { /* storage blocked */ }
    $('#quick-project').replaceChildren(...projects.map(project => new Option(project.name, project.id)));
    if (projects.some(project => project.id === last)) $('#quick-project').value = last;
  } catch (problem) {
    // Offline: use the project list saved last time, so ideas can still be written.
    let cached = [];
    try { cached = JSON.parse(localStorage.getItem('playground-quick-projects') || '[]'); } catch { /* storage blocked */ }
    if (!cached.length) { $('#quick-status').textContent = `載入專案失敗：${problem.message}`; return; }
    $('#quick-project').replaceChildren(...cached.map(project => new Option(project.name, project.id)));
  }
  $('#quick-status').hidden = true;
  $('#quick-form').hidden = false;
  $('#quick-text').focus();
  showQueue();
  if (offline) { $('#quick-queue').textContent = '目前沒有網路：寫下的點子會先留在這支手機上。'; started = false; }
  void flush();
}

$('#quick-photo').addEventListener('change', event => {
  const file = event.target.files[0];
  $('#quick-photo-name').textContent = file ? `${file.name}（${Math.round(file.size / 1024)} KB）` : '';
  if (file && file.size > 5 * 1024 * 1024) { showToast('照片最多 5 MB。'); event.target.value = ''; $('#quick-photo-name').textContent = ''; }
});

$('#quick-form').addEventListener('submit', async event => {
  event.preventDefault();
  const item = { id: newId(), project_id: $('#quick-project').value, text: $('#quick-text').value.trim(),
    kind: event.currentTarget.elements.kind.value, created_at: new Date().toISOString(), account: activeAccount };
  if (!item.text || !item.project_id) return;
  try { localStorage.setItem(LAST_KEY, item.project_id); } catch { /* storage blocked */ }
  const photo = $('#quick-photo').files[0] || null;
  const button = $('#quick-save');
  button.disabled = true;
  try {
    if (!navigator.onLine) throw Object.assign(new Error('offline'), { offline: true });
    const message = await saveIdea(item, photo);
    showToast(message);
  } catch (problem) {
    if (problem.offline || problem.name === 'TypeError' || !problem.status || problem.status >= 500) {
      if (!writeQueue([...readQueue(), item])) {
        showToast('無法儲存在此裝置，請保留或複製輸入內容後重試。');
        button.disabled = false;
        return;
      }
      showToast(photo ? '現在沒有網路：點子先留在手機上，照片要等有網路再傳一次。' : '現在沒有網路：點子先留在手機上，連上網後會自動存進專案。');
    } else {
      showToast(`儲存失敗：${problem.message}`);
      button.disabled = false;
      return;
    }
  }
  $('#quick-text').value = '';
  $('#quick-photo').value = '';
  $('#quick-photo-name').textContent = '';
  button.disabled = false;
  showQueue();
  $('#quick-text').focus();
});

addEventListener('online', () => { void refreshAuth().then(() => flush()); });
addEventListener('storage', event => { if (event.key === QUEUE_KEY && authState().status !== 'anonymous') showQueue(); });
$('#quick-retry').addEventListener('click', () => { void refreshAuth().then(() => flush()); });
onAuthChange(start);
void refreshAuth();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* works without it */ });
