import { authJson, authState, refreshAuth } from './auth.js';
import { element } from './lab-tools.js';

const $ = selector => document.querySelector(selector);
const projectId = new URLSearchParams(location.search).get('id') || '';
const columns = [
  { id: 'todo', title: '待辦' },
  { id: 'doing', title: '進行中' },
  { id: 'done', title: '已完成' }
];
let workspace = null;
let project = null;
let busy = false;

function setStatus(message, isError = false) {
  const status = $('#workspace-status');
  status.textContent = message;
  status.classList.toggle('error', isError);
  status.hidden = !message;
}

function showLoginPrompt() {
  const status = $('#workspace-status');
  status.replaceChildren(document.createTextNode('登入後才能查看與編輯專案工作區。 '));
  const link = element('a', '', '前往登入');
  link.href = 'studio.html#auth';
  status.append(link);
  status.hidden = false;
}

function setTab(tab, focus = false) {
  document.querySelectorAll('[role=tab]').forEach(button => {
    const selected = button.dataset.panel === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  });
  document.querySelectorAll('.workspace-panel').forEach(panel => {
    panel.hidden = panel.id !== `panel-${tab}`;
  });
}

function updateSavedLabels(value) {
  const label = value ? `上次儲存：${new Date(value).toLocaleString('zh-TW', { hour12: false })}` : '尚未儲存';
  document.querySelectorAll('[data-save-time]').forEach(item => { item.textContent = label; });
}

function renderIdeas() {
  const form = $('#ideas-form');
  form.elements.namedItem('idea').value = workspace.idea || '';
  for (const field of ['premise', 'world', 'gameplay', 'mechanics', 'audience']) {
    form.elements.namedItem(field).value = workspace.gdd[field] || '';
  }
}

function renderTasks() {
  const board = $('#kanban-board');
  board.replaceChildren();
  for (const column of columns) {
    const tasks = workspace.tasks.filter(task => task.status === column.id);
    const section = element('section', 'kanban-column');
    section.dataset.status = column.id;
    section.setAttribute('aria-label', column.title);
    const heading = element('h3', 'kanban-column-heading', column.title);
    heading.append(element('span', '', String(tasks.length)));
    const list = element('div', 'task-list');
    list.dataset.status = column.id;
    if (!tasks.length) list.append(element('p', 'kanban-empty', '拖曳待辦至此，或使用卡片按鈕移動。'));
    for (const task of tasks) {
      const card = element('article', 'task-card');
      card.draggable = true;
      card.dataset.taskId = task.id;
      card.append(element('p', '', task.title));
      const actions = element('div', 'task-actions');
      const next = columns[(columns.findIndex(item => item.id === task.status) + 1) % columns.length];
      const move = element('button', '', task.status === 'done' ? '重新開啟' : `移至${next.title}`);
      move.type = 'button';
      move.dataset.moveTask = task.id;
      move.dataset.toStatus = task.status === 'done' ? 'todo' : next.id;
      const remove = element('button', 'task-delete', '刪除');
      remove.type = 'button';
      remove.dataset.deleteTask = task.id;
      remove.setAttribute('aria-label', `刪除待辦：${task.title}`);
      actions.append(move, remove);
      card.append(actions);
      list.append(card);
    }
    section.append(heading, list);
    board.append(section);
  }
  $('#task-count').textContent = String(workspace.tasks.length);
}

function renderRepository() {
  const { repository_url: url, branch } = workspace;
  const link = $('#repository-link');
  const name = url ? url.replace(/\/$/, '').split('/').slice(-2).join('/') : '';
  $('#repository-name').textContent = name || '尚未連結倉庫';
  $('#repository-description').textContent = url ? `遠端倉庫已連結 · 主要分支 ${branch}` : '連結倉庫後，可以從這裡開啟並複製常用 Git 指令。';
  if (url) {
    link.href = url;
    link.hidden = false;
  } else {
    link.removeAttribute('href');
    link.hidden = true;
  }
  const commands = [
    `git switch ${branch}`,
    'git add .',
    'git commit -m "Describe your changes"',
    `git push origin ${branch}`
  ].join('\n');
  $('#git-commands').textContent = commands;
  $('#source-form').elements.namedItem('repository_url').value = url;
  $('#source-form').elements.namedItem('branch').value = branch;
}

function renderOverview() {
  const completed = workspace.tasks.filter(task => task.status === 'done').length;
  $('#summary-idea').textContent = workspace.idea ? `${workspace.idea.length} 字已記錄` : '尚未撰寫';
  $('#summary-tasks').textContent = `${completed} / ${workspace.tasks.length} 項完成`;
  $('#summary-repository').textContent = workspace.repository_url ? '已連結倉庫' : '尚未連結';
}

function render() {
  renderIdeas();
  renderTasks();
  renderRepository();
  renderOverview();
  updateSavedLabels(workspace.updated_at);
}

async function save(mutator) {
  if (busy) return false;
  const previous = JSON.parse(JSON.stringify(workspace));
  mutator();
  busy = true;
  document.querySelectorAll('#workspace-content button, #workspace-content input, #workspace-content textarea').forEach(item => { item.disabled = true; });
  setStatus('正在儲存變更…');
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`, {
      method: 'PUT',
      body: {
        idea: workspace.idea,
        gdd: workspace.gdd,
        tasks: workspace.tasks,
        repository_url: workspace.repository_url,
        branch: workspace.branch
      }
    });
    render();
    setStatus('變更已儲存。');
    return true;
  } catch (error) {
    workspace = previous;
    render();
    setStatus(`儲存失敗：${error.message}`, true);
    return false;
  } finally {
    busy = false;
    document.querySelectorAll('#workspace-content button, #workspace-content input, #workspace-content textarea').forEach(item => { item.disabled = false; });
  }
}

function taskId() {
  return globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

$('#ideas-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  void save(() => {
    workspace.idea = data.get('idea').trim();
    workspace.gdd = Object.fromEntries(['premise', 'world', 'gameplay', 'mechanics', 'audience']
      .map(field => [field, data.get(field).trim()]));
  });
});

$('#task-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#task-title');
  const title = input.value.trim();
  if (!title || workspace.tasks.length >= 100) {
    setStatus(workspace.tasks.length >= 100 ? '一個專案最多可建立 100 個待辦事項。' : '請輸入待辦內容。', true);
    return;
  }
  const saved = await save(() => {
    workspace.tasks.push({ id: taskId(), title, status: 'todo' });
  });
  if (saved) input.value = '';
});

$('#source-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  void save(() => {
    workspace.repository_url = data.get('repository_url').trim().replace(/\/+$/, '');
    workspace.branch = data.get('branch').trim();
  });
});

$('#kanban-board').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || busy) return;
  if (button.dataset.moveTask) {
    void save(() => {
      const task = workspace.tasks.find(item => item.id === button.dataset.moveTask);
      if (task) task.status = button.dataset.toStatus;
    });
  } else if (button.dataset.deleteTask) {
    void save(() => {
      workspace.tasks = workspace.tasks.filter(item => item.id !== button.dataset.deleteTask);
    });
  }
});

let draggedTask = '';
$('#kanban-board').addEventListener('dragstart', event => {
  const card = event.target.closest('[data-task-id]');
  if (!card || busy) return;
  draggedTask = card.dataset.taskId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedTask);
});
$('#kanban-board').addEventListener('dragover', event => {
  if (event.target.closest('.kanban-column')) event.preventDefault();
});
$('#kanban-board').addEventListener('drop', event => {
  const column = event.target.closest('.kanban-column');
  if (!column || !draggedTask || busy) return;
  event.preventDefault();
  const status = column.dataset.status;
  void save(() => {
    const task = workspace.tasks.find(item => item.id === draggedTask);
    if (task) task.status = status;
  });
  draggedTask = '';
});

document.querySelector('.workspace-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[role=tab]');
  if (tab) setTab(tab.dataset.panel);
});
document.querySelector('.workspace-tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...document.querySelectorAll('[role=tab]')];
  const current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  event.preventDefault();
  setTab(tabs[index].dataset.panel, true);
});

$('#copy-commands').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#git-commands').textContent);
    setStatus('Git 指令已複製。');
  } catch {
    setStatus('無法存取剪貼簿；請選取指令區塊並手動複製。', true);
  }
});

async function load() {
  if (!projectId) {
    setStatus('網址缺少專案編號，請從「我的專案」重新開啟。', true);
    return;
  }
  if (authState().status === 'unknown') await refreshAuth();
  if (authState().status === 'anonymous') {
    showLoginPrompt();
    return;
  }
  if (authState().status !== 'signed-in') {
    setStatus('目前無法確認登入狀態，請重新整理頁面或稍後再試。', true);
    return;
  }
  try {
    const data = await authJson('api/member/projects');
    project = data.items.find(item => item.id === projectId);
    if (!project) {
      setStatus('找不到此專案，或你沒有檢視權限。', true);
      return;
    }
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`);
    $('#workspace-title').textContent = project.name;
    $('#project-name').textContent = project.name;
    const genres = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
    const stages = { idea: '構想', prototype: '原型', playtest: '試玩測試', done: '完成' };
    $('#project-meta').textContent = `${genres[project.genre] || project.genre} · ${stages[project.stage] || project.stage}`;
    render();
    $('#workspace-content').hidden = false;
    setStatus('');
  } catch (error) {
    setStatus(`載入工作區失敗：${error.message}`, true);
  }
}

void load();
