// Project workspace: ideas and GDD, kanban tasks, repository link, and the five stages, which can be
// switched freely from the left sidebar (no completion criteria, no reason required). Text fields save
// themselves; nothing on screen reports routine saves, only problems and conflicts.
import { authJson, authState, loginHref, refreshAuth } from './auth.js';
import { csrfHeaders } from './api.js';
import { element } from './dom.js';
import { showToast } from './toast.js';

const $ = selector => document.querySelector(selector);
const projectId = new URLSearchParams(location.search).get('id') || '';
const thisPage = `project.html?id=${encodeURIComponent(projectId)}`;
// The header 「登入」 link comes back to this workspace after signing in.
if ($('#account-slot')) $('#account-slot').dataset.loginHref = loginHref(thisPage);
const columns = [
  { id: 'todo', title: '待辦' },
  { id: 'doing', title: '進行中' },
  { id: 'done', title: '已完成' }
];
const STAGES = ['idea', 'prototype', 'playtest', 'production', 'done'];
const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
const STAGE_NAMES = { idea: '構想', prototype: '原型', playtest: '試玩測試', production: '製作', done: '完成' };
// Shown after switching stages, as a reminder only: nothing here is required.
const STAGE_TIPS = {
  idea: ['用一句話寫下核心體驗', '列出 2–3 款想參考的遊戲', '在靈感畫布畫出核心循環'],
  prototype: ['列出卡牌和配件清單', '寫一版最短、可以玩完一局的規則', '印出或手寫一份測試版'],
  playtest: ['找 3–5 位測試者，約好時間', '每場記下人數、時長、勝負和卡住的地方', '把回饋整理成看板任務'],
  production: ['定稿規則書和範例回合', '完成卡面和美術', '準備印刷檔或發佈版本'],
  done: ['回顧做得好的地方和要改進的地方', '更新展示頁的一句話介紹', '備份 GDD、卡牌和素材']
};
let workspace = null;
let project = null;
let workflow = null;
let tasks = [];
let workflowBusy = false;
let reminderTaskIds = [];       // the unfinished tasks the stage reminder is asking about
let playtests = [];             // playtest records, newest first (playtest_api.py)
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LINKS = 10;
// Autosave for the GDD and repository forms: no save buttons, like a design tool.
const AUTOSAVE_DELAY = 800;
const GDD_FIELDS = ['premise', 'world', 'gameplay', 'mechanics', 'audience'];
const REPOSITORY_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
let workspaceDirty = false;     // something typed is not on the server yet (beforeunload asks first)
let savedSnapshot = '';         // the form content the server has, as JSON
let autosaveTimer = 0;
let workspaceSaving = false;
let workspaceConflict = false;  // another tab saved first: autosave waits for the person to choose
let autosaveErrorShown = false;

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
  link.href = loginHref(thisPage);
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

function formContent() {
  const ideas = new FormData($('#ideas-form'));
  const source = new FormData($('#source-form'));
  return {
    idea: ideas.get('idea').trim(),
    gdd: Object.fromEntries(GDD_FIELDS.map(field => [field, ideas.get(field).trim()])),
    repository_url: source.get('repository_url').trim().replace(/\/+$/, ''),
    branch: source.get('branch').trim()
  };
}

// The server takes public HTTPS links from GitHub, GitLab or Bitbucket; a half-typed link waits instead of failing.
function repositoryProblem({ repository_url: url, branch }) {
  if (!branch) return '主要分支不可空白。';
  if (!/^[A-Za-z0-9._/-]{1,80}$/.test(branch)) return '分支名稱只能用英數字與 . _ / -。';
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && REPOSITORY_HOSTS.has(parsed.hostname) && !parsed.username
        && !parsed.password && parsed.pathname.replace(/\//g, '')) return '';
  } catch {}
  return '倉庫網址還不完整，或不是 GitHub、GitLab、Bitbucket 的 HTTPS 網址；改好後會自動儲存。';
}

// What autosave sends: while the repository fields are invalid, the GDD still saves with the last saved link.
function contentToSave() {
  const content = formContent();
  const problem = repositoryProblem(content);
  if (problem) {
    content.repository_url = workspace.repository_url;
    content.branch = workspace.branch;
  }
  return { content, problem };
}

function snapshotOf(saved) {
  return JSON.stringify({
    idea: saved.idea || '',
    gdd: Object.fromEntries(GDD_FIELDS.map(field => [field, saved.gdd?.[field] || ''])),
    repository_url: saved.repository_url || '',
    branch: saved.branch || ''
  });
}

function showSaveHints() {
  if (!workspace) return;
  const { content, problem } = contentToSave();
  workspaceDirty = JSON.stringify(content) !== savedSnapshot || Boolean(problem) || workspaceConflict;
  const hint = $('#repository-problem');
  hint.textContent = problem;
  hint.hidden = !problem;
}

function renderIdeas() {
  const form = $('#ideas-form');
  form.elements.namedItem('idea').value = workspace.idea || '';
  for (const field of ['premise', 'world', 'gameplay', 'mechanics', 'audience']) {
    form.elements.namedItem(field).value = workspace.gdd[field] || '';
  }
}

const fileUrl = file => `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`;
const isPicture = file => file.mime.startsWith('image/');
const shortDate = value => (value ? value.slice(5).replace('-', '/') : '');
const fileSize = bytes => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const webLink = value => /^https?:\/\/\S+$/i.test(value);

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

// The first picture sits on top of the card, like a cover; a click opens it full size.
function taskThumb(task) {
  const picture = (task.attachments || []).find(isPicture);
  if (!picture) return null;
  const link = element('a', 'task-thumb');
  link.href = fileUrl(picture);
  link.target = '_blank';
  link.rel = 'noopener';
  link.draggable = false;
  const image = element('img');
  image.src = fileUrl(picture);
  image.alt = `「${task.title}」的附件：${picture.name}`;
  image.loading = 'lazy';
  image.draggable = false;
  link.append(image);
  return link;
}

// Reference links, PDF attachments, more pictures and the playtest the task came from.
function taskExtras(task) {
  const box = element('div', 'task-extras');
  for (const link of task.links || []) {
    if (!webLink(link.url)) continue;
    const anchor = element('a', 'task-link', `↗ ${link.title || hostOf(link.url)}`);
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.draggable = false;
    box.append(anchor);
  }
  const pictures = (task.attachments || []).filter(isPicture);
  for (const file of (task.attachments || []).filter(file => !isPicture(file))) {
    const anchor = element('a', 'task-file', `PDF・${file.name}`);
    anchor.href = fileUrl(file);
    anchor.download = file.name;
    anchor.draggable = false;
    box.append(anchor);
  }
  if (pictures.length > 1) box.append(element('span', 'task-chip', `還有 ${pictures.length - 1} 張圖`));
  const playtest = playtests.find(item => item.id === task.playtest_id);
  if (playtest) box.append(element('span', 'task-chip', `◷ 來自 ${shortDate(playtest.played_on)} 的試玩`));
  return box.childElementCount ? box : null;
}

function linkRow(link = { title: '', url: '' }) {
  const row = element('div', 'link-row');
  const title = element('input');
  title.maxLength = 80;
  title.placeholder = '標題（選填）';
  title.value = link.title || '';
  title.dataset.linkTitle = '';
  title.setAttribute('aria-label', '參考網址的標題');
  const url = element('input');
  url.type = 'url';
  url.maxLength = 500;
  url.placeholder = 'https://…';
  url.value = link.url || '';
  url.dataset.linkUrl = '';
  url.setAttribute('aria-label', '參考網址');
  const remove = element('button', 'link-remove', '×');
  remove.type = 'button';
  remove.dataset.removeLink = '';
  remove.setAttribute('aria-label', '移除這個網址');
  row.append(title, url, remove);
  return row;
}

function renderFileEditor(box, task) {
  box.replaceChildren(element('p', 'task-field-title', '附件：圖片（PNG、JPEG、GIF、WebP）或 PDF，每個最多 5 MB'));
  const list = element('ul', 'file-list');
  for (const file of task.attachments || []) {
    const item = element('li');
    const link = element('a', '', file.name);
    link.href = fileUrl(file);
    link.target = '_blank';
    link.rel = 'noopener';
    const remove = element('button', 'link-remove', '×');
    remove.type = 'button';
    remove.dataset.removeFile = file.id;
    remove.dataset.taskId = task.id;
    remove.setAttribute('aria-label', `刪除附件：${file.name}`);
    item.append(link, element('small', '', fileSize(file.size)), remove);
    list.append(item);
  }
  if (list.childElementCount) box.append(list);
  const upload = element('label', 'upload-button', '上傳圖片或 PDF');
  const input = element('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/png,image/jpeg,image/gif,image/webp,application/pdf';
  input.dataset.uploadFor = task.id;
  upload.append(input);
  box.append(upload);
}

// After an upload or a removal only this card changes, so an open editor keeps what is being typed.
function refreshTaskCard(task) {
  const card = document.querySelector(`#kanban-board [data-task-id="${CSS.escape(task.id)}"]`);
  if (!card) return;
  card.querySelector('.task-thumb')?.remove();
  const thumb = taskThumb(task);
  if (thumb) card.prepend(thumb);
  card.querySelector('.task-extras')?.remove();
  const extras = taskExtras(task);
  if (extras) card.querySelector('.task-edit').before(extras);
  renderFileEditor(card.querySelector('[data-files-for]'), task);
}

// The form inside 「編輯任務」: name, stage, due date, notes, links and attachments (需求 45–48).
function taskTitleField(task) {
  const titleLabel = element('label', '', '任務名稱');
  const title = element('input');
  title.type = 'text';
  title.maxLength = 120;
  title.value = task.title;
  title.dataset.taskTitle = task.id;
  title.setAttribute('aria-label', `待辦「${task.title}」名稱`);
  titleLabel.append(title);
  return titleLabel;
}

function taskStageField(task) {
  const stage = element('select');
  stage.dataset.taskStage = task.id;
  stage.setAttribute('aria-label', `待辦「${task.title}」所屬階段`);
  STAGES.forEach(value => {
    const option = element('option', '', STAGE_NAMES[value]);
    option.value = value;
    option.selected = value === task.stage;
    stage.append(option);
  });
  return stage;
}

function taskDueDateField(task) {
  const dueDate = element('input');
  dueDate.type = 'date';
  dueDate.value = task.due_date || '';
  dueDate.dataset.taskDueDate = task.id;
  dueDate.setAttribute('aria-label', `待辦「${task.title}」到期日`);
  return dueDate;
}

function taskDescriptionField(task) {
  const descriptionLabel = element('label', 'task-field-wide', '描述');
  const description = element('textarea');
  description.rows = 3;
  description.maxLength = 2000;
  description.placeholder = '筆記、做法、要注意的地方…';
  description.value = task.description || '';
  description.dataset.taskDescription = task.id;
  descriptionLabel.append(description);
  return descriptionLabel;
}

function taskLinksField(task) {
  const linksBox = element('div', 'task-field-wide task-links-editor');
  linksBox.dataset.linksFor = task.id;
  linksBox.append(element('p', 'task-field-title', '參考網址'));
  (task.links || []).forEach(link => linksBox.append(linkRow(link)));
  const addLink = element('button', 'secondary add-link', '＋ 新增參考網址');
  addLink.type = 'button';
  addLink.dataset.addLink = task.id;
  linksBox.append(addLink);
  return linksBox;
}

function taskEditor(task) {
  const edit = element('details', 'task-edit');
  edit.append(element('summary', '', '編輯任務'));
  const editFields = element('div', 'task-edit-fields');
  const update = element('button', 'secondary', '儲存任務設定');
  update.type = 'button';
  update.dataset.saveTask = task.id;
  update.disabled = workflowBusy;
  const filesBox = element('div', 'task-field-wide task-files-editor');
  filesBox.dataset.filesFor = task.id;
  renderFileEditor(filesBox, task);
  editFields.append(taskTitleField(task), taskStageField(task), taskDueDateField(task),
    taskDescriptionField(task), taskLinksField(task), filesBox, update);
  edit.append(editFields);
  return edit;
}

// Move, back, and delete.
function taskActions(task) {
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
  return actions;
}

function taskCard(task) {
  const card = element('article', 'task-card');
  card.draggable = true;
  card.dataset.taskId = task.id;
  const thumb = taskThumb(task);
  if (thumb) card.append(thumb);
  card.append(element('p', 'task-title', task.title));
  card.append(element('small', 'task-meta',
    `${STAGE_NAMES[task.stage] || task.stage}${task.due_date ? ` · 到期 ${task.due_date}` : ''}`));
  if (task.description) card.append(element('p', 'task-description', task.description));
  const extras = taskExtras(task);
  if (extras) card.append(extras);
  card.append(taskEditor(task), taskActions(task));
  return card;
}

function taskColumn(column) {
  const columnTasks = tasks.filter(task => task.status === column.id);
  const section = element('section', 'kanban-column');
  section.dataset.status = column.id;
  section.setAttribute('aria-label', column.title);
  const heading = element('h3', 'kanban-column-heading', column.title);
  heading.append(element('span', '', String(columnTasks.length)));
  const list = element('div', 'task-list');
  list.dataset.status = column.id;
  if (!columnTasks.length) list.append(element('p', 'kanban-empty', '拖曳待辦至此，或使用卡片按鈕移動。'));
  list.append(...columnTasks.map(taskCard));
  section.append(heading, list);
  return section;
}

function renderTasks() {
  $('#kanban-board').replaceChildren(...columns.map(taskColumn));
  $('#task-count').textContent = String(tasks.length);
  renderPlaytests();  // 「已轉成任務」 follows the tasks
}

function renderRepository(updateFields = true) {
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
  if (!updateFields) return;  // autosave never rewrites what is being typed
  $('#source-form').elements.namedItem('repository_url').value = url;
  $('#source-form').elements.namedItem('branch').value = branch;
}

function renderWorkspaceParts() {
  renderIdeas();
  renderRepository();
  savedSnapshot = JSON.stringify(contentToSave().content);  // the fields now hold what the server has
  showSaveHints();
}

function render() {
  renderStageNav();
  renderTasks();
  renderWorkspaceParts();
}

// The five stages in the sidebar: the current one is marked, every other stage is one click away.
function renderStageNav() {
  if (!workflow) return;
  $('#stage-nav').replaceChildren(...STAGES.map(stage => {
    const current = stage === workflow.stage;
    const button = element('button', current ? 'is-current' : '');
    button.type = 'button';
    button.dataset.stage = stage;
    button.setAttribute('aria-pressed', String(current));
    const marker = element('span', '', current ? '●' : '○');
    marker.setAttribute('aria-hidden', 'true');
    button.append(marker, document.createTextNode(` ${STAGE_NAMES[stage]}`));
    if (current) button.append(element('small', '', '目前'));
    button.disabled = workflowBusy;
    return button;
  }));
  // New tasks start in the current stage.
  const taskStage = $('#task-stage');
  taskStage.replaceChildren(...STAGES.map(stage => {
    const option = element('option', '', STAGE_NAMES[stage]);
    option.value = stage;
    return option;
  }));
  taskStage.value = workflow.stage;
}

function setWorkflowControlsDisabled(disabled) {
  document.querySelectorAll(
    '#stage-nav button, #stage-reminder button, ' +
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
  project.stage = workflow.stage;
  project.updated_at = workflow.updated_at;
  $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
  renderStageNav();
  renderTasks();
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
    workspaceConflict = false;
    renderWorkspaceParts();
    setStatus('已載入最新版工作區。');
  } catch (error) {
    setStatus(`載入最新版工作區失敗：${error.message}`, true);
  }
}

// Keep this tab's text: take the newest version number, then save over it.
async function keepThisWorkspace() {
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`);
    savedSnapshot = snapshotOf(workspace);
    workspaceConflict = false;
    setStatus('');
    await autosave();
  } catch (error) {
    setStatus(`取得最新版本失敗：${error.message}`, true);
  }
}

function showWorkspaceConflict() {
  const status = $('#workspace-status');
  const latest = element('button', 'secondary', '載入最新版（取代目前輸入）');
  latest.type = 'button';
  latest.dataset.loadLatestWorkspace = '';
  const keep = element('button', 'secondary', '保留這裡的內容');
  keep.type = 'button';
  keep.dataset.keepWorkspace = '';
  status.replaceChildren(
    document.createTextNode('工作區已在其他分頁更新，自動儲存先暫停；目前輸入仍保留。 '),
    latest, document.createTextNode(' '), keep
  );
  status.classList.add('error');
  status.hidden = false;
  showSaveHints();
}

async function saveTask(path, method, body, { quiet = false } = {}) {
  if (workflowBusy) return false;
  setWorkflowBusy(true);
  try {
    const result = await authJson(path, { method, body: { ...body, updated_at: workflow.updated_at } });
    workflow.updated_at = result.updated_at;
    if (method === 'POST') tasks.push(result.task);
    else if (method === 'PATCH') tasks = tasks.map(task => task.id === result.task.id ? result.task : task);
    else tasks = tasks.filter(task => task.id !== result.id);
    renderTasks();
    setStatus(quiet ? '' : '待辦事項已儲存。');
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

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  showSaveHints();
  if (!workspaceConflict) autosaveTimer = setTimeout(() => { void autosave(); }, AUTOSAVE_DELAY);
}

async function autosave() {
  clearTimeout(autosaveTimer);
  if (!workspace || workspaceSaving || workspaceConflict) return;  // a running save checks again when it ends
  const { content } = contentToSave();
  const snapshot = JSON.stringify(content);
  if (snapshot === savedSnapshot) {
    showSaveHints();
    return;
  }
  workspaceSaving = true;
  let saved = false;
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`, {
      method: 'PUT', body: { ...content, updated_at: workspace.updated_at }
    });
    savedSnapshot = snapshot;
    saved = true;
    if (autosaveErrorShown) setStatus('');
    autosaveErrorShown = false;
    renderRepository(false);
  } catch (error) {
    if (error.status === 409) {
      workspaceConflict = true;
      showWorkspaceConflict();
    } else {
      setStatus(`自動儲存失敗：${error.message}。內容還在，繼續編輯時會再試一次。`, true);
      autosaveErrorShown = true;
    }
  } finally {
    workspaceSaving = false;
    showSaveHints();
  }
  // Text typed while the request was out goes in the next round.
  if (saved && JSON.stringify(contentToSave().content) !== savedSnapshot) scheduleAutosave();
}

// Stages switch freely: one click on a stage in the sidebar, no completion criteria and no reason.
// Afterwards a reminder lists what this stage usually involves and the tasks still open (需求 64、65).
async function changeStage(stage, { remind = true } = {}) {
  if (workflowBusy || !workflow || stage === workflow.stage || !STAGES.includes(stage)) return;
  const previous = workflow.stage;
  const hadFocus = $('#stage-nav').contains(document.activeElement);
  let switched = false;
  setWorkflowBusy(true);
  try {
    const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/stage`, {
      method: 'PATCH', body: { stage, updated_at: workflow.updated_at }
    });
    workflow.stage = result.stage;
    workflow.updated_at = result.updated_at;
    project.stage = result.stage;
    project.updated_at = result.updated_at;
    $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage]}`;
    setStatus(`專案階段已切換為「${STAGE_NAMES[project.stage]}」。`);
    switched = true;
  } catch (error) {
    if (error.status === 409) await recoverWorkflowConflict();
    else setStatus(`階段切換失敗：${error.message}`, true);
  } finally {
    setWorkflowBusy(false);
    renderStageNav();
    let waiting = 0;
    if (switched && remind) {
      waiting = showStageReminder(previous, stage);
      if (!matchMedia('(min-width: 960px)').matches) setSidebar(false);  // the drawer would cover the reminder
      $('#stage-reminder').scrollIntoView({ block: 'nearest' });
    } else if (switched) hideStageReminder();
    // Open tasks need an answer, so keyboard focus goes to the reminder; otherwise it stays on the stages.
    if (waiting) $('#stage-reminder-title').focus();
    else if (hadFocus) $(`#stage-nav [data-stage="${workflow.stage}"]`)?.focus();
  }
}

function reminderButton(text, action, className = '') {
  const button = element('button', className, text);
  button.type = 'button';
  button.dataset.reminder = action;
  return button;
}

// 「（構想 2、製作 1）」: how the open tasks spread over the stages.
function countByStage(list) {
  const parts = STAGES.map(stage => [stage, list.filter(task => task.stage === stage).length])
    .filter(([, count]) => count).map(([stage, count]) => `${STAGE_NAMES[stage]} ${count}`);
  return parts.length > 1 ? `（${parts.join('、')}）` : '';
}

function showStageReminder(previous, stage) {
  const panel = $('#stage-reminder');
  const open = tasks.filter(task => task.status !== 'done');
  // Going to 完成 asks about every open task; any other switch asks about the stage just left.
  const waiting = stage === 'done' ? open : open.filter(task => task.stage === previous);
  const heading = element('h2', '', `「${STAGE_NAMES[stage]}」階段的提醒`);
  heading.id = 'stage-reminder-title';
  heading.tabIndex = -1;
  const close = reminderButton('×', 'close', 'reminder-close');
  close.setAttribute('aria-label', '關閉提醒');
  const tips = element('ul', 'reminder-tips');
  STAGE_TIPS[stage].forEach(tip => tips.append(element('li', '', tip)));
  const parts = [close, heading, element('p', 'reminder-caption', '這個階段常做的事（參考用，不必全做）：'), tips];
  if (waiting.length) {
    const section = element('div', 'reminder-tasks');
    section.append(element('h3', '', stage === 'done'
      ? `還有 ${waiting.length} 個任務沒完成${countByStage(waiting)}：`
      : `「${STAGE_NAMES[previous]}」還有 ${waiting.length} 個任務沒完成：`));
    const list = element('ul', 'reminder-task-list');
    waiting.slice(0, 5).forEach(task => list.append(element('li', '',
      stage === 'done' ? `${task.title}（${STAGE_NAMES[task.stage] || task.stage}）` : task.title)));
    if (waiting.length > 5) list.append(element('li', 'reminder-more', `…還有 ${waiting.length - 5} 個`));
    const actions = element('div', 'reminder-actions');
    if (stage === 'done') {
      actions.append(reminderButton(`回到「${STAGE_NAMES[previous]}」`, 'back', 'primary'),
        reminderButton('查看看板', 'kanban'), reminderButton('先留著', 'keep'));
    } else {
      actions.append(reminderButton(`帶到「${STAGE_NAMES[stage]}」`, 'carry', 'primary'),
        reminderButton(`留在「${STAGE_NAMES[previous]}」`, 'keep'));
    }
    section.append(list, actions);
    parts.push(section);
  }
  panel.replaceChildren(...parts);
  panel.dataset.from = previous;
  panel.dataset.to = stage;
  reminderTaskIds = waiting.map(task => task.id);
  panel.hidden = false;
  return waiting.length;
}

function hideStageReminder() {
  const panel = $('#stage-reminder');
  panel.hidden = true;
  panel.replaceChildren();
  reminderTaskIds = [];
}

// The task part of the reminder is answered: replace the question with what happened.
function answerReminder(text) {
  $('#stage-reminder .reminder-tasks')?.replaceWith(element('p', 'reminder-answer', text));
  reminderTaskIds = [];
  $('#stage-reminder-title')?.focus();
}

// 「帶到新階段」: move the open tasks one by one (each change needs the newest version number).
async function carryTasks(stage) {
  const list = tasks.filter(task => reminderTaskIds.includes(task.id) && task.status !== 'done' && task.stage !== stage);
  let moved = 0;
  for (const task of list) {
    const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}`,
      'PATCH', { stage }, { quiet: true });
    if (!saved) break;
    moved++;
  }
  if (moved === list.length) {
    answerReminder(`已把 ${moved} 個任務帶到「${STAGE_NAMES[stage]}」。`);
    setStatus(`已把 ${moved} 個任務帶到「${STAGE_NAMES[stage]}」。`);
  } else if (moved) {
    setStatus(`已帶過去 ${moved} 個任務，其餘的沒有移動；請在看板上調整。`, true);
  }
}

$('#stage-reminder').addEventListener('click', event => {
  const button = event.target.closest('[data-reminder]');
  if (!button || workflowBusy) return;
  const panel = $('#stage-reminder');
  const { from, to } = panel.dataset;
  const action = button.dataset.reminder;
  if (action === 'close') {
    hideStageReminder();
    $(`#stage-nav [data-stage="${workflow.stage}"]`)?.focus();
  } else if (action === 'keep') {
    answerReminder(to === 'done' ? '好，未完成的任務先留著，看板上隨時可以處理。' : `好，任務留在「${STAGE_NAMES[from]}」。`);
  } else if (action === 'kanban') {
    setTab('kanban');
    $('#tab-kanban').focus();
  } else if (action === 'back') {
    void changeStage(from, { remind: false });
  } else if (action === 'carry') {
    void carryTasks(to);
  }
});

$('#stage-nav').addEventListener('click', event => {
  const button = event.target.closest('[data-stage]');
  if (button) void changeStage(button.dataset.stage);
});

// The sidebar is a drawer on small screens, like the studio's.
function setSidebar(open, restoreFocus = false) {
  $('#sidebar').classList.toggle('is-open', open);
  $('#sidebar-backdrop').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-label', open ? '關閉導覽' : '開啟導覽');
  if (open) ($('#project-nav').hidden ? $('#sidebar a') : $('#sidebar [role=tab][aria-selected=true]'))?.focus();
  else if (restoreFocus) $('#menu-toggle').focus();
}
$('#menu-toggle').addEventListener('click', () => setSidebar($('#menu-toggle').getAttribute('aria-expanded') !== 'true', true));
$('#sidebar-backdrop').addEventListener('click', () => setSidebar(false, true));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#sidebar').classList.contains('is-open')) setSidebar(false, true);
});
matchMedia('(min-width: 960px)').addEventListener('change', () => setSidebar(false));

function taskId() {
  return globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

for (const form of [$('#ideas-form'), $('#source-form')]) {
  form.addEventListener('input', scheduleAutosave);
  form.addEventListener('change', () => { void autosave(); });  // leaving a field saves right away
  form.addEventListener('submit', event => { event.preventDefault(); void autosave(); });
}
// Switching to another tab or app saves first, so a second tab starts from the newest text.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void autosave();
});

window.addEventListener('beforeunload', event => {
  if (!workspaceDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

$('#workspace-status').addEventListener('click', event => {
  if (event.target.closest('[data-load-latest-workspace]')) void loadLatestWorkspace();
  else if (event.target.closest('[data-keep-workspace]')) void keepThisWorkspace();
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

$('#kanban-board').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || workflowBusy) return;
  if (button.dataset.saveTask) {
    const card = button.closest('.task-card');
    const links = collectLinks(card);
    if (!links) return;
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.saveTask)}`,
      'PATCH', {
        title: card.querySelector('[data-task-title]').value.trim(),
        stage: card.querySelector('[data-task-stage]').value,
        due_date: card.querySelector('[data-task-due-date]').value || null,
        description: card.querySelector('[data-task-description]').value.trim(),
        links
      });
  } else if (button.dataset.addLink) {
    const box = button.closest('[data-links-for]');
    if (box.querySelectorAll('.link-row').length >= MAX_LINKS) {
      setStatus(`一個任務最多 ${MAX_LINKS} 個參考網址。`, true);
      return;
    }
    const row = linkRow();
    button.before(row);
    row.querySelector('[data-link-url]').focus();
  } else if (button.dataset.removeLink !== undefined) {
    button.closest('.link-row').remove();
  } else if (button.dataset.removeFile) {
    void removeFile(button.dataset.taskId, button.dataset.removeFile);
  } else if (button.dataset.moveBack) {
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.moveBack)}`,
      'PATCH', { status: 'todo' });
  } else if (button.dataset.moveTask) {
    void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(button.dataset.moveTask)}`,
      'PATCH', { status: button.dataset.toStatus });
  } else if (button.dataset.deleteTask) {
    void deleteTask(tasks.find(task => task.id === button.dataset.deleteTask));
  }
});

// Reference links typed in a task's editor; null (and a message) when one is not a web address.
function collectLinks(card) {
  const links = [];
  for (const row of card.querySelectorAll('.link-row')) {
    const title = row.querySelector('[data-link-title]').value.trim();
    const url = row.querySelector('[data-link-url]').value.trim();
    if (!url && !title) continue;
    if (!webLink(url)) {
      setStatus('參考網址要是完整的網址，以 http:// 或 https:// 開頭。', true);
      row.querySelector('[data-link-url]').focus();
      return null;
    }
    links.push({ title, url });
  }
  return links;
}

// Attachments go straight to the server as the raw file (no form encoding); the type is checked there.
async function uploadOne(taskId, file, retry = true) {
  const response = await fetch(`api/projects/${encodeURIComponent(projectId)}/files?task=${encodeURIComponent(taskId)}`
    + `&name=${encodeURIComponent(file.name)}`, {
    method: 'POST', credentials: 'same-origin', body: file,
    headers: { Accept: 'application/json', 'Content-Type': 'application/octet-stream', ...csrfHeaders() }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 403 && data.code === 'csrf' && retry) {
    await refreshAuth();
    return uploadOne(taskId, file, false);
  }
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `伺服器回應 HTTP ${response.status}`);
  return data;
}

async function uploadFiles(taskId, files) {
  const task = tasks.find(item => item.id === taskId);
  if (!task) return;
  let added = 0;
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      setStatus(`「${file.name}」超過 5 MB，沒有上傳。`, true);
      continue;
    }
    setStatus(`正在上傳「${file.name}」…`);
    try {
      task.attachments = [...(task.attachments || []), await uploadOne(taskId, file)];
      added++;
    } catch (error) {
      setStatus(`「${file.name}」上傳失敗：${error.message}`, true);
    }
    refreshTaskCard(task);
  }
  if (added) setStatus(`已上傳 ${added} 個附件。`);
}

async function removeFile(taskId, fileId) {
  const task = tasks.find(item => item.id === taskId);
  const file = task?.attachments?.find(item => item.id === fileId);
  if (!file || !confirm(`刪除附件「${file.name}」？刪除後無法復原。`)) return;
  try {
    await authJson(`api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
    task.attachments = task.attachments.filter(item => item.id !== fileId);
    refreshTaskCard(task);
    setStatus(`已刪除附件「${file.name}」。`);
  } catch (error) {
    setStatus(`刪除附件失敗：${error.message}`, true);
  }
}

$('#kanban-board').addEventListener('change', event => {
  const input = event.target.closest('[data-upload-for]');
  if (!input || !input.files.length) return;
  const files = [...input.files];
  input.value = '';
  void uploadFiles(input.dataset.uploadFor, files);
});

// Deleting takes one click; the message at the bottom offers 「復原」 for a few seconds (需求 57).
async function deleteTask(task) {
  if (!task) return;
  const deleted = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}`,
    'DELETE', {}, { quiet: true });
  if (deleted) showToast(`已刪除任務「${task.title}」。`, { onAction: () => { void restoreTask(task); } });
}

function whenIdle() {
  return new Promise(resolve => {
    const check = () => (workflowBusy ? setTimeout(check, 100) : resolve());
    check();
  });
}

// 「復原」 creates the task again with the same id, title, column, stage and due date.
async function restoreTask(task) {
  const body = { id: task.id, title: task.title, status: task.status, stage: task.stage, due_date: task.due_date || null,
    description: task.description || '', links: task.links || [] };
  if (playtests.some(item => item.id === task.playtest_id)) body.playtest_id = task.playtest_id;
  let restored = false;
  for (let attempt = 0; attempt < 2 && !restored; attempt++) {  // a second try after loading a newer version
    await whenIdle();
    restored = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', body, { quiet: true });
  }
  showToast(restored ? `已復原任務「${task.title}」。` : `無法復原任務「${task.title}」，請重新新增。`);
}

let draggedTask = '';
$('#kanban-board').addEventListener('dragstart', event => {
  const card = event.target.closest('[data-task-id]');
  if (!card || workflowBusy) return;
  draggedTask = card.dataset.taskId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedTask);
});
$('#kanban-board').addEventListener('dragover', event => {
  if (event.target.closest('.kanban-column')) event.preventDefault();
});
$('#kanban-board').addEventListener('drop', event => {
  const column = event.target.closest('.kanban-column');
  if (!column || !draggedTask || workflowBusy) return;
  event.preventDefault();
  const status = column.dataset.status;
  void saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(draggedTask)}`,
    'PATCH', { status });
  draggedTask = '';
});

$('#workspace-nav').addEventListener('click', event => {
  const tab = event.target.closest('[role=tab]');
  if (!tab) return;
  setTab(tab.dataset.panel);
  setSidebar(false);
});
$('#workspace-nav').addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...document.querySelectorAll('[role=tab]')];
  const current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (current + (forward ? 1 : tabs.length - 1)) % tabs.length;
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

// False, with a message on the page, when the project cannot be opened yet.
async function readyToLoad() {
  if (!projectId) {
    setStatus('網址缺少專案編號，請從「我的專案」重新開啟。', true);
    return false;
  }
  if (authState().status === 'unknown') await refreshAuth();
  if (authState().status === 'signed-in') return true;
  if (authState().status === 'anonymous') showLoginPrompt();
  else setStatus('目前無法確認登入狀態，請重新整理頁面或稍後再試。', true);
  return false;
}

async function fetchProjectData() {
  const path = `api/projects/${encodeURIComponent(projectId)}`;
  const [savedWorkspace, savedWorkflow, savedTasks, savedPlaytests] = await Promise.all(
    ['workspace', 'workflow', 'tasks', 'playtests'].map(part => authJson(`${path}/${part}`)));
  workspace = savedWorkspace;
  workflow = savedWorkflow;
  tasks = savedTasks.items;
  playtests = savedPlaytests.items;
  project.stage = workflow.stage;
  project.updated_at = workflow.updated_at;
}

function renderProjectHeader() {
  // The toolbox opens on this project's canvases, cards and decks (需求 33).
  $('#tool-canvas').href = `./?project=${encodeURIComponent(projectId)}#canvas`;
  $('#tool-decks').href = `./?project=${encodeURIComponent(projectId)}#decks`;
  for (const format of ['zip', 'md', 'json']) {
    $(`#export-${format}`).href = `api/projects/${encodeURIComponent(projectId)}/export?format=${format}`;
  }
  $('#export-menu').hidden = false;
  $('#workspace-title').textContent = project.name;
  $('#project-name').textContent = project.name;
  $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
}

function openRequestedTab() {
  const tab = location.hash.slice(1);
  const requestedTab = document.querySelector(`[role=tab][data-panel="${CSS.escape(tab)}"]`);
  setTab(requestedTab ? tab : (tasks.length ? 'kanban' : 'ideas'), false);
}

async function load() {
  if (!await readyToLoad()) return;
  try {
    const data = await authJson('api/member/projects');
    project = data.items.find(item => item.id === projectId);
    if (!project) {
      setStatus('找不到此專案，或你沒有檢視權限。', true);
      return;
    }
    await fetchProjectData();
    renderProjectHeader();
    render();
    openRequestedTab();
    $('#workspace-content').hidden = false;
    $('#project-nav').hidden = false;
    setStatus('');
  } catch (error) {
    setStatus(`載入工作區失敗：${error.message}`, true);
  }
}

// ── Playtest records (需求 89) and tasks made from their decisions (需求 92) ─────────────────────
const playtestPath = (id = '') => `api/projects/${encodeURIComponent(projectId)}/playtests${id ? `/${encodeURIComponent(id)}` : ''}`;
const decisionLines = item => item.decisions.split('\n').map(line => line.trim()).filter(Boolean);
const madeFrom = (item, line) => tasks.some(task => task.playtest_id === item.id && task.title === line.slice(0, 120));

function playtestFacts(item) {
  return [item.players ? `${item.players} 人` : '', item.minutes ? `${item.minutes} 分鐘` : '', item.version]
    .filter(Boolean).join(' · ');
}

function smallButton(text, data, className = 'secondary') {
  const button = element('button', className, text);
  button.type = 'button';
  Object.assign(button.dataset, data);
  return button;
}

function renderPlaytests() {
  const list = $('#playtest-list');
  if (!list) return;
  $('#playtest-count').textContent = String(playtests.length);
  if (!playtests.length) {
    list.replaceChildren(element('p', 'kanban-empty', '還沒有試玩紀錄。每次試玩後記一筆：人數、時長、哪裡卡住、決定改什麼。'));
    return;
  }
  list.replaceChildren(...playtests.map(item => {
    const card = element('article', 'playtest-card');
    card.dataset.playtestId = item.id;
    const head = element('div', 'playtest-head');
    const title = element('h3', '', item.played_on);
    const facts = playtestFacts(item);
    if (facts) title.append(element('small', '', facts));
    const actions = element('div', 'playtest-actions');
    actions.append(smallButton('編輯', { editPlaytest: item.id }), smallButton('刪除', { deletePlaytest: item.id }, 'task-delete'));
    head.append(title, actions);
    card.append(head);
    for (const [label, text] of [['結果', item.result], ['觀察', item.notes]]) {
      if (!text) continue;
      const block = element('div', 'playtest-block');
      block.append(element('h4', '', label), element('p', '', text));
      card.append(block);
    }
    const lines = decisionLines(item);
    if (lines.length) {
      const block = element('div', 'playtest-block playtest-decisions');
      block.append(element('h4', '', '決定'));
      const decisions = element('ul');
      for (const line of lines) {
        const row = element('li');
        row.append(element('span', '', line));
        row.append(madeFrom(item, line) ? element('small', 'made', '已轉成任務')
          : smallButton('轉成任務', { taskFrom: item.id, line }));
        decisions.append(row);
      }
      block.append(decisions);
      if (lines.filter(line => !madeFrom(item, line)).length > 1) {
        block.append(smallButton('全部轉成任務', { allTasksFrom: item.id }, 'primary'));
      }
      card.append(block);
    }
    return card;
  }));
}

function sortPlaytests() {
  playtests.sort((a, b) => b.played_on.localeCompare(a.played_on) || b.created_at.localeCompare(a.created_at));
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function resetPlaytestForm(open = false) {
  const form = $('#playtest-form');
  form.reset();
  delete form.dataset.editing;
  form.elements.namedItem('played_on').value = today();
  $('#playtest-submit').textContent = '儲存試玩紀錄';
  $('#playtest-error').hidden = true;
  $('#playtest-new').open = open;
}

function editPlaytest(id) {
  const item = playtests.find(entry => entry.id === id);
  if (!item) return;
  const form = $('#playtest-form');
  resetPlaytestForm(true);
  form.dataset.editing = id;
  for (const field of ['played_on', 'players', 'minutes', 'version', 'result', 'notes', 'decisions']) {
    form.elements.namedItem(field).value = item[field] ?? '';
  }
  $('#playtest-submit').textContent = '更新試玩紀錄';
  $('#playtest-new').scrollIntoView({ block: 'nearest' });
  form.elements.namedItem('played_on').focus();
}

async function taskFromPlaytest(item, line) {
  if (tasks.length >= 100) {
    setStatus('一個專案最多可建立 100 個待辦事項。', true);
    return false;
  }
  await whenIdle();
  const facts = playtestFacts(item);
  return saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
    id: taskId(), title: line.slice(0, 120), stage: workflow.stage, playtest_id: item.id,
    description: `來自 ${item.played_on} 的試玩${facts ? `（${facts}）` : ''}。${item.result ? `\n結果：${item.result}` : ''}`
  }, { quiet: true });
}

$('#playtest-new').addEventListener('toggle', () => {
  const form = $('#playtest-form');
  if ($('#playtest-new').open && !form.dataset.editing && !form.elements.namedItem('played_on').value) {
    form.elements.namedItem('played_on').value = today();
  }
});

$('#playtest-cancel').addEventListener('click', () => resetPlaytestForm(false));

$('#playtest-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('#playtest-submit');
  if (submit.disabled) return;
  const value = name => form.elements.namedItem(name).value.trim();
  const number = name => (value(name) === '' ? null : Number(value(name)));
  const body = { played_on: value('played_on'), players: number('players'), minutes: number('minutes'), version: value('version'),
    result: value('result'), notes: value('notes'), decisions: value('decisions') };
  const editing = form.dataset.editing;
  submit.disabled = true;
  $('#playtest-error').hidden = true;
  try {
    const saved = editing
      ? await authJson(playtestPath(editing), { method: 'PATCH',
        body: { ...body, updated_at: playtests.find(item => item.id === editing)?.updated_at || '' } })
      : await authJson(playtestPath(), { method: 'POST', body });
    playtests = editing ? playtests.map(item => (item.id === saved.id ? saved : item)) : [saved, ...playtests];
    sortPlaytests();
    resetPlaytestForm(false);
    renderPlaytests();
    setStatus(editing ? '試玩紀錄已更新。' : '試玩紀錄已儲存。決定可以在下方一鍵轉成任務。');
  } catch (error) {
    const problems = Object.values(error.errors || {});
    $('#playtest-error').textContent = problems.length ? problems.join(' ') : error.message;
    $('#playtest-error').hidden = false;
    if (error.status === 409) {
      playtests = (await authJson(playtestPath())).items;
      renderPlaytests();
    }
  } finally {
    submit.disabled = false;
  }
});

$('#playtest-list').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.editPlaytest) {
    editPlaytest(button.dataset.editPlaytest);
  } else if (button.dataset.deletePlaytest) {
    const item = playtests.find(entry => entry.id === button.dataset.deletePlaytest);
    if (!item || !confirm(`刪除 ${item.played_on} 的試玩紀錄？由它建立的任務會留著。`)) return;
    try {
      await authJson(playtestPath(item.id), { method: 'DELETE' });
      playtests = playtests.filter(entry => entry.id !== item.id);
      tasks = tasks.map(task => (task.playtest_id === item.id ? { ...task, playtest_id: null } : task));
      renderTasks();
      setStatus('試玩紀錄已刪除，由它建立的任務還在看板上。');
    } catch (error) {
      setStatus(`刪除試玩紀錄失敗：${error.message}`, true);
    }
  } else if (button.dataset.taskFrom) {
    const item = playtests.find(entry => entry.id === button.dataset.taskFrom);
    button.disabled = true;
    if (item && await taskFromPlaytest(item, button.dataset.line)) {
      setStatus(`已建立任務「${button.dataset.line.slice(0, 120)}」，在看板的「待辦」。`);
    }
    renderPlaytests();
  } else if (button.dataset.allTasksFrom) {
    const item = playtests.find(entry => entry.id === button.dataset.allTasksFrom);
    if (!item) return;
    button.disabled = true;
    let made = 0;
    for (const line of decisionLines(item).filter(text => !madeFrom(item, text))) {
      if (!await taskFromPlaytest(item, line)) break;
      made++;
    }
    renderPlaytests();
    if (made) setStatus(`已從這場試玩建立 ${made} 個任務，在看板的「待辦」。`);
  }
});

resetPlaytestForm(false);
void load();
