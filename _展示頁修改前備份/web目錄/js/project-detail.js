import { authJson, authState, refreshAuth } from './auth.js';
import { element } from './dom.js';

const $ = selector => document.querySelector(selector);
const projectId = new URLSearchParams(location.search).get('id') || '';
const columns = [
  { id: 'todo', title: '待辦' },
  { id: 'doing', title: '進行中' },
  { id: 'done', title: '已完成' }
];
const STAGES = ['idea', 'prototype', 'playtest', 'production', 'done'];
const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
const STAGE_NAMES = { idea: '構想', prototype: '原型', playtest: '試玩測試', production: '製作', done: '完成' };
let workspace = null;
let project = null;
let workflow = null;
let tasks = [];
let criteriaStage = 'idea';
let busy = false;
let workflowBusy = false;
let workspaceDirty = false;
const dirtyCriteriaStages = new Set();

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

function setTab(tab, focus = false, updateHash = true) {
  const tabs = [...document.querySelectorAll('[role=tab]')];
  if (!tabs.some(button => button.dataset.panel === tab)) return;
  tabs.forEach(button => {
    const selected = button.dataset.panel === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  });
  document.querySelectorAll('.workspace-panel').forEach(panel => {
    panel.hidden = panel.id !== `panel-${tab}`;
  });
  if (updateHash && location.hash !== `#${tab}`) location.hash = tab;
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
    const columnTasks = tasks.filter(task => task.status === column.id);
    const section = element('section', 'kanban-column');
    section.dataset.status = column.id;
    section.setAttribute('aria-label', column.title);
    const heading = element('h3', 'kanban-column-heading', column.title);
    heading.append(element('span', '', String(columnTasks.length)));
    const list = element('div', 'task-list');
    list.dataset.status = column.id;
    if (!columnTasks.length) list.append(element('p', 'kanban-empty', '拖曳待辦至此，或使用卡片按鈕移動。'));
    for (const task of columnTasks) {
      const card = element('article', 'task-card');
      card.draggable = true;
      card.dataset.taskId = task.id;
      card.append(element('p', '', task.title));
      card.append(element('small', 'task-meta',
        `${STAGE_NAMES[task.stage] || task.stage}${task.due_date ? ` · 到期 ${task.due_date}` : ''}`));
      const edit = element('details', 'task-edit');
      edit.append(element('summary', '', '編輯任務'));
      const editFields = element('div', 'task-edit-fields');
      const titleLabel = element('label', '', '任務名稱');
      const title = element('input');
      title.type = 'text';
      title.maxLength = 120;
      title.value = task.title;
      title.dataset.taskTitle = task.id;
      title.setAttribute('aria-label', `待辦「${task.title}」名稱`);
      titleLabel.append(title);
      const stage = element('select');
      stage.dataset.taskStage = task.id;
      stage.setAttribute('aria-label', `待辦「${task.title}」所屬階段`);
      STAGES.forEach(value => {
        const option = element('option', '', STAGE_NAMES[value]);
        option.value = value;
        option.selected = value === task.stage;
        stage.append(option);
      });
      const dueDate = element('input');
      dueDate.type = 'date';
      dueDate.value = task.due_date || '';
      dueDate.dataset.taskDueDate = task.id;
      dueDate.setAttribute('aria-label', `待辦「${task.title}」到期日`);
      const update = element('button', 'secondary', '儲存任務設定');
      update.type = 'button';
      update.dataset.saveTask = task.id;
      update.disabled = workflowBusy;
      editFields.append(titleLabel, stage, dueDate, update);
      edit.append(editFields);
      card.append(edit);
      const actions = element('div', 'task-actions');
      const next = columns[(columns.findIndex(item => item.id === task.status) + 1) % columns.length];
      const move = element('button', '', task.status === 'done' ? '重新開啟' : `移至${next.title}`);
      move.type = 'button';
      move.dataset.moveTask = task.id;
      move.dataset.toStatus = task.status === 'done' ? 'todo' : next.id;
      move.disabled = workflowBusy;
      if (task.status === 'doing') {
        const moveBack = element('button', 'secondary', '退回待辦');
        moveBack.type = 'button';
        moveBack.dataset.moveBack = task.id;
        moveBack.disabled = workflowBusy;
        actions.append(moveBack);
      }
      const remove = element('button', 'task-delete', '刪除');
      remove.type = 'button';
      remove.dataset.deleteTask = task.id;
      remove.disabled = workflowBusy;
      remove.setAttribute('aria-label', `刪除待辦：${task.title}`);
      actions.append(move, remove);
      card.append(actions);
      list.append(card);
    }
    section.append(heading, list);
    board.append(section);
  }
  $('#task-count').textContent = String(tasks.length);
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
  const completed = tasks.filter(task => task.status === 'done').length;
  $('#summary-idea').textContent = workspace.idea ? `${workspace.idea.length} 字已記錄` : '尚未撰寫';
  $('#summary-tasks').textContent = `${completed} / ${tasks.length} 項完成`;
  $('#summary-repository').textContent = workspace.repository_url ? '已連結倉庫' : '尚未連結';
}

function renderWorkspaceParts() {
  renderIdeas();
  renderRepository();
  renderOverview();
  updateSavedLabels(workspace.updated_at);
}

function render() {
  renderIdeas();
  renderWorkflow();
  renderTasks();
  renderRepository();
  renderOverview();
  updateSavedLabels(workspace.updated_at);
}

function criteriaProgress(stage) {
  const items = workflow?.criteria?.[stage] || [];
  return { completed: items.filter(item => item.completed).length, total: items.length };
}

function updateWorkflowProgress() {
  if (!workflow) return;
  const progress = $('#workflow-progress');
  progress.replaceChildren(...STAGES.map(stage => {
    const item = element('li', stage === workflow.stage ? 'is-current' : '');
    item.dataset.stage = stage;
    if (stage === workflow.stage) item.setAttribute('aria-current', 'step');
    item.append(element('strong', '', STAGE_NAMES[stage]));
    const count = criteriaProgress(stage);
    item.append(element('small', '', `${count.completed} / ${count.total} 準則`));
    return item;
  }));
  const current = criteriaProgress(workflow.stage);
  $('#stage-criteria-progress').textContent = `目前階段準則 ${current.completed} / ${current.total} 完成`;
  $('#stage-reason').required = current.completed < current.total;
}

function updateCriteriaHint() {
  const hint = $('#criteria-save-hint');
  hint.textContent = dirtyCriteriaStages.has(criteriaStage)
    ? '有變更尚未儲存'
    : '每個階段最多 20 項，每項 1–120 字。';
  hint.classList.toggle('is-dirty', dirtyCriteriaStages.has(criteriaStage));
}

function renderWorkflow() {
  if (!workflow) return;
  const options = STAGES.map(stage => {
    const option = element('option', '', STAGE_NAMES[stage]);
    option.value = stage;
    return option;
  });
  const target = $('#stage-target');
  target.replaceChildren(...options.map(option => option.cloneNode(true)));
  target.value = workflow.stage;
  $('#current-stage').textContent = STAGE_NAMES[workflow.stage];
  const taskStage = $('#task-stage');
  taskStage.replaceChildren(...options.map(option => option.cloneNode(true)));
  taskStage.value = workflow.stage;

  const select = $('#criteria-stage');
  select.replaceChildren(...options.map(option => option.cloneNode(true)));
  if (!STAGES.includes(criteriaStage)) criteriaStage = workflow.stage;
  select.value = criteriaStage;
  const list = $('#criteria-list');
  list.replaceChildren();
  for (const [index, item] of (workflow.criteria[criteriaStage] || []).entries()) {
    const row = element('div', 'criterion-row');
    const completed = element('input');
    completed.type = 'checkbox';
    completed.checked = item.completed;
    completed.dataset.criterionCompleted = String(index);
    completed.setAttribute('aria-label', `完成：${item.text}`);
    const text = element('input');
    text.type = 'text';
    text.maxLength = 120;
    text.value = item.text;
    text.dataset.criterionText = String(index);
    text.setAttribute('aria-label', `準則 ${index + 1}`);
    const remove = element('button', 'secondary', '移除');
    remove.type = 'button';
    remove.dataset.removeCriterion = String(index);
    row.append(completed, text, remove);
    list.append(row);
  }
  updateWorkflowProgress();
  updateCriteriaHint();
  const historyList = $('#stage-history-list');
  historyList.replaceChildren();
  if (!workflow.history.length) {
    historyList.append(element('li', '', '尚無階段轉換紀錄。'));
  } else {
    workflow.history.forEach(entry => {
      const reason = entry.reason ? ` · 原因：${entry.reason}` : '';
      historyList.append(element('li', '',
        `${STAGE_NAMES[entry.from_stage]} → ${STAGE_NAMES[entry.to_stage]} · ${new Date(entry.changed_at).toLocaleString('zh-TW')}${reason}`));
    });
  }
  if (workflowBusy) setWorkflowControlsDisabled(true);
}

function currentCriteriaDraft() {
  return [...$('#criteria-list').querySelectorAll('.criterion-row')].map(row => ({
    text: row.querySelector('[data-criterion-text]').value.trim(),
    completed: row.querySelector('[data-criterion-completed]').checked
  }));
}

function criteriaDraft(stage) {
  return stage === criteriaStage ? currentCriteriaDraft() : (workflow.criteria[stage] || []);
}

function validateCriteria(items) {
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    if (!item.text) {
      setStatus(`第 ${index + 1} 項準則不可空白。`, true);
      return false;
    }
    if (seen.has(item.text)) {
      setStatus(`第 ${index + 1} 項準則與前面的項目重複。`, true);
      return false;
    }
    seen.add(item.text);
  }
  return true;
}

function setWorkflowControlsDisabled(disabled) {
  document.querySelectorAll(
    '.workflow-card button, .workflow-card input, .workflow-card select, ' +
    '#task-form button, #task-form input, #task-form select, #kanban-board button, #kanban-board input, #kanban-board select'
  ).forEach(control => { control.disabled = disabled; });
}

function setWorkflowBusy(value) {
  workflowBusy = value;
  setWorkflowControlsDisabled(value);
}

async function reloadWorkflowAndTasks() {
  const [savedWorkflow, savedTasks] = await Promise.all([
    authJson(`api/projects/${encodeURIComponent(projectId)}/workflow`),
    authJson(`api/projects/${encodeURIComponent(projectId)}/tasks`)
  ]);
  workflow = savedWorkflow;
  tasks = savedTasks.items;
  criteriaStage = workflow.stage;
  dirtyCriteriaStages.clear();
  project.stage = workflow.stage;
  project.updated_at = workflow.updated_at;
  $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
  renderWorkflow();
  renderTasks();
  renderOverview();
}

async function recoverWorkflowConflict() {
  try {
    await reloadWorkflowAndTasks();
    setStatus('資料已在其他分頁更新，已載入最新內容，請再操作一次。');
  } catch (error) {
    setStatus(`重新載入最新工作流程失敗：${error.message}`, true);
  }
}

async function loadLatestWorkspace() {
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`);
    workspaceDirty = false;
    renderWorkspaceParts();
    setStatus('已載入最新版工作區。');
  } catch (error) {
    setStatus(`載入最新版工作區失敗：${error.message}`, true);
  }
}

function showWorkspaceConflict() {
  const status = $('#workspace-status');
  const button = element('button', 'secondary', '載入最新版（取代目前輸入）');
  button.type = 'button';
  button.dataset.loadLatestWorkspace = '';
  status.replaceChildren(
    document.createTextNode('工作區已在其他分頁更新；目前輸入仍保留。 '),
    button
  );
  status.classList.add('error');
  status.hidden = false;
}

async function saveTask(path, method, body) {
  if (workflowBusy) return false;
  setWorkflowBusy(true);
  try {
    const result = await authJson(path, { method, body: { ...body, updated_at: workflow.updated_at } });
    workflow.updated_at = result.updated_at;
    if (method === 'POST') tasks.push(result.task);
    else if (method === 'PATCH') tasks = tasks.map(task => task.id === result.task.id ? result.task : task);
    else tasks = tasks.filter(task => task.id !== result.id);
    renderTasks();
    renderOverview();
    setStatus('待辦事項已儲存。');
    return true;
  } catch (error) {
    if (error.status === 409) await recoverWorkflowConflict();
    else setStatus(`待辦事項儲存失敗：${error.message}`, true);
    return false;
  } finally {
    setWorkflowBusy(false);
    renderTasks();
  }
}

async function save(mutator) {
  if (busy) return false;
  const previous = JSON.parse(JSON.stringify(workspace));
  mutator();
  workspaceDirty = true;
  busy = true;
  document.querySelectorAll('#workspace-content button, #workspace-content input, #workspace-content textarea').forEach(item => { item.disabled = true; });
  setStatus('正在儲存變更…');
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`, {
      method: 'PUT',
      body: {
        idea: workspace.idea,
        gdd: workspace.gdd,
        repository_url: workspace.repository_url,
        branch: workspace.branch,
        updated_at: workspace.updated_at
      }
    });
    workspaceDirty = false;
    renderWorkspaceParts();
    setStatus('變更已儲存。');
    return true;
  } catch (error) {
    workspace = previous;
    if (error.status === 409) showWorkspaceConflict();
    else setStatus(`儲存失敗：${error.message}`, true);
    return false;
  } finally {
    busy = false;
    document.querySelectorAll('#workspace-content button, #workspace-content input, #workspace-content textarea').forEach(item => { item.disabled = false; });
  }
}

function taskId() {
  return globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

$('#stage-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (workflowBusy) return;
  const stage = $('#stage-target').value;
  if (dirtyCriteriaStages.has(workflow.stage)) {
    if (!await saveCriteria(workflow.stage)) return;
  }
  setWorkflowBusy(true);
  try {
    const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/stage`, {
      method: 'PATCH',
      body: { stage, reason: $('#stage-reason').value.trim(), updated_at: workflow.updated_at }
    });
    workflow = await authJson(`api/projects/${encodeURIComponent(projectId)}/workflow`);
    project.stage = result.stage;
    project.updated_at = result.updated_at;
    $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage]}`;
    $('#stage-reason').value = '';
    criteriaStage = workflow.stage;
    renderWorkflow();
    setStatus('專案階段已更新。');
  } catch (error) {
    if (error.status === 409) await recoverWorkflowConflict();
    else setStatus(`階段更新失敗：${error.message}`, true);
  } finally {
    setWorkflowBusy(false);
  }
});

$('#criteria-stage').addEventListener('change', event => {
  criteriaStage = event.currentTarget.value;
  renderWorkflow();
});

$('#add-criterion').addEventListener('click', () => {
  if (workflowBusy) return;
  const text = $('#criterion-text').value.trim();
  const items = currentCriteriaDraft();
  if (!text || text.length > 120 || items.length >= 20) {
    setStatus(items.length >= 20 ? '每個階段最多可設定 20 項準則。' : '準則需為 1–120 個字元。', true);
    return;
  }
  if (items.some(item => item.text === text)) {
    setStatus('同一階段不可重複新增相同準則。', true);
    return;
  }
  items.push({ text, completed: false });
  workflow.criteria[criteriaStage] = items;
  dirtyCriteriaStages.add(criteriaStage);
  $('#criterion-text').value = '';
  renderWorkflow();
});

$('#criteria-list').addEventListener('input', event => {
  if (!event.target.matches('[data-criterion-text]') || workflowBusy) return;
  workflow.criteria[criteriaStage] = currentCriteriaDraft();
  dirtyCriteriaStages.add(criteriaStage);
  updateCriteriaHint();
  updateWorkflowProgress();
});

$('#criteria-list').addEventListener('change', async event => {
  const checkbox = event.target.closest('[data-criterion-completed]');
  if (!checkbox) return;
  if (workflowBusy) {
    checkbox.checked = !checkbox.checked;
    return;
  }
  if (dirtyCriteriaStages.has(criteriaStage)) {
    checkbox.checked = !checkbox.checked;
    setStatus('請先儲存準則文字與清單變更，再更新完成狀態。', true);
    return;
  }
  const previous = !checkbox.checked;
  const stage = criteriaStage;
  workflow.criteria[stage] = currentCriteriaDraft();
  dirtyCriteriaStages.add(criteriaStage);
  const saved = await saveCriteria(stage);
  if (!saved && checkbox.isConnected) {
    checkbox.checked = previous;
    const items = currentCriteriaDraft();
    items[Number(checkbox.dataset.criterionCompleted)].completed = previous;
    workflow.criteria[stage] = items;
    dirtyCriteriaStages.delete(stage);
    updateCriteriaHint();
    updateWorkflowProgress();
  }
});

$('#criteria-list').addEventListener('click', event => {
  const button = event.target.closest('[data-remove-criterion]');
  if (!button || workflowBusy) return;
  const items = currentCriteriaDraft();
  items.splice(Number(button.dataset.removeCriterion), 1);
  workflow.criteria[criteriaStage] = items;
  dirtyCriteriaStages.add(criteriaStage);
  renderWorkflow();
});

async function saveCriteria(stage = criteriaStage) {
  if (workflowBusy) return false;
  const items = criteriaDraft(stage);
  if (!validateCriteria(items)) return false;
  setWorkflowBusy(true);
  try {
    const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/criteria/${stage}`, {
      method: 'PUT', body: { items, updated_at: workflow.updated_at }
    });
    workflow.criteria[stage] = result.items;
    workflow.updated_at = result.updated_at;
    dirtyCriteriaStages.delete(stage);
    renderWorkflow();
    setStatus('階段準則已儲存。');
    return true;
  } catch (error) {
    if (error.status === 409) await recoverWorkflowConflict();
    else setStatus(`階段準則儲存失敗：${error.message}`, true);
    return false;
  } finally {
    setWorkflowBusy(false);
  }
}

$('#criteria-form').addEventListener('submit', async event => {
  event.preventDefault();
  await saveCriteria();
});

$('#ideas-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  void save(() => {
    workspace.idea = data.get('idea').trim();
    workspace.gdd = Object.fromEntries(['premise', 'world', 'gameplay', 'mechanics', 'audience']
      .map(field => [field, data.get(field).trim()]));
  });
});

for (const form of [$('#ideas-form'), $('#source-form')]) {
  form.addEventListener('input', () => { workspaceDirty = true; });
}

window.addEventListener('beforeunload', event => {
  if (!workspaceDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

$('#workspace-status').addEventListener('click', event => {
  if (event.target.closest('[data-load-latest-workspace]')) void loadLatestWorkspace();
});

$('#task-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#task-title');
  const title = input.value.trim();
  if (!title || tasks.length >= 100) {
    setStatus(tasks.length >= 100 ? '一個專案最多可建立 100 個待辦事項。' : '請輸入待辦內容。', true);
    return;
  }
  const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
    id: taskId(), title, stage: $('#task-stage').value, due_date: $('#task-due-date').value || null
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
  if (!button || busy || workflowBusy) return;
  if (button.dataset.saveTask) {
    const card = button.closest('.task-card');
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.saveTask)}`,
      'PATCH', {
        title: card.querySelector('[data-task-title]').value.trim(),
        stage: card.querySelector('[data-task-stage]').value,
        due_date: card.querySelector('[data-task-due-date]').value || null
      });
  } else if (button.dataset.moveBack) {
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.moveBack)}`,
      'PATCH', { status: 'todo' });
  } else if (button.dataset.moveTask) {
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.moveTask)}`,
      'PATCH', { status: button.dataset.toStatus });
  } else if (button.dataset.deleteTask) {
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.deleteTask)}`,
      'DELETE', {});
  }
});

let draggedTask = '';
$('#kanban-board').addEventListener('dragstart', event => {
  const card = event.target.closest('[data-task-id]');
  if (!card || busy || workflowBusy) return;
  draggedTask = card.dataset.taskId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedTask);
});
$('#kanban-board').addEventListener('dragover', event => {
  if (event.target.closest('.kanban-column')) event.preventDefault();
});
$('#kanban-board').addEventListener('drop', event => {
  const column = event.target.closest('.kanban-column');
  if (!column || !draggedTask || busy || workflowBusy) return;
  event.preventDefault();
  const status = column.dataset.status;
  void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(draggedTask)}`,
    'PATCH', { status });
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

window.addEventListener('hashchange', () => {
  const tab = location.hash.slice(1);
  if (document.querySelector(`[role=tab][data-panel="${CSS.escape(tab)}"]`)) setTab(tab, false, false);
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
    const [savedWorkspace, savedWorkflow, savedTasks] = await Promise.all([
      authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`),
      authJson(`api/projects/${encodeURIComponent(projectId)}/workflow`),
      authJson(`api/projects/${encodeURIComponent(projectId)}/tasks`)
    ]);
    workspace = savedWorkspace;
    workflow = savedWorkflow;
    tasks = savedTasks.items;
    criteriaStage = workflow.stage;
    $('#workspace-title').textContent = project.name;
    $('#project-name').textContent = project.name;
    project.stage = workflow.stage;
    project.updated_at = workflow.updated_at;
    $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
    render();
    const tab = location.hash.slice(1);
    const requestedTab = document.querySelector(`[role=tab][data-panel="${CSS.escape(tab)}"]`);
    setTab(requestedTab ? tab : (tasks.length ? 'kanban' : 'ideas'), false);
    $('#workspace-content').hidden = false;
    setStatus('');
  } catch (error) {
    setStatus(`載入工作區失敗：${error.message}`, true);
  }
}

void load();
