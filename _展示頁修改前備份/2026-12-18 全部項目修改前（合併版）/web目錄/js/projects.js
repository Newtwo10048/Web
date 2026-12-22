// Design projects (member area): list, create, edit, publish and delete.
// Writes go through authJson, so they carry the login cookie and CSRF token.
// Projects start private; publishing shows name, genre, stage and tagline on the owner's showcase.
import { authJson, authState, onAuthChange, refreshAuth } from './auth.js';
import { prepareForm, validateForm, clearErrors, serverErrors } from './form-validation.js';
import { $, element, formatTime } from './dom.js';

// W07 dictionary: the API sends codes, the page shows words.
export const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
export const STAGES = { idea: '構想', prototype: '原型', playtest: '試玩測試', production: '製作', done: '完成' };

let projects = [], editing = null, deleting = null, busy = false, generation = 0, identity = 'unknown';
let publishing = null;  // {project, works}: private works offered for publishing with their project
let form = null;        // #project-form; other pages import only GENRES and STAGES, so it is set in setupProjects
let page = null;        // { notify, showView, currentView, onChange } from studio.js

function status(message) {
  $('#my-projects-status').textContent = message;
}

function actionButton(text, attribute, project, className = '') {
  const button = element('button', className, text);
  button.type = 'button';
  button.dataset[attribute] = project.id;
  button.setAttribute('aria-label', `${text}「${project.name}」`);
  return button;
}

function cardActions(project) {
  const actions = element('div', 'button-row');
  const workspace = element('a', 'project-workspace-link', '開啟工作區');
  // No "+" in the page name: the course host's IIS rejects URL paths that contain "+".
  workspace.href = `project.html?id=${encodeURIComponent(project.id)}`;
  const publish = actionButton(project.is_public ? '取消公開' : '設為公開', 'togglePublic', project, 'secondary');
  publish.setAttribute('aria-pressed', String(!!project.is_public));
  actions.append(workspace, actionButton('編輯', 'editProject', project), publish, actionButton('刪除', 'deleteProject', project, 'secondary'));
  return actions;
}

// Text nodes only: a project name like <img onerror=…> stays plain text.
function card(project) {
  const item = element('article', 'project-card');
  const tags = element('div', 'card-tags');
  tags.append(element('span', `tag genre-${project.genre}`, GENRES[project.genre] || project.genre),
    element('span', `tag stage-${project.stage}`, STAGES[project.stage] || project.stage),
    element('span', project.is_public ? 'tag visibility is-public' : 'tag visibility', project.is_public ? '公開' : '不公開'));
  const tagline = element('p', 'project-tagline', project.tagline ? `一句話介紹：${project.tagline}` : '');
  tagline.hidden = !project.tagline;
  const summary = element('p', project.summary ? 'project-summary' : 'project-summary is-empty', project.summary || '尚未填寫簡介。');
  const time = element('time', 'project-time', `更新於 ${formatTime(project.updated_at)}`);
  time.dateTime = project.updated_at;
  item.append(tags, element('h3', '', project.name), tagline, summary, time, cardActions(project));
  return item;
}

function render() {
  const list = $('#project-list');
  list.replaceChildren(...projects.map(card));
  if (!projects.length) list.append(element('p', 'empty-state', '還沒有專案。按「＋ 建立專案」記下第一個點子。'));
}

function showLoginPrompt() {
  const login = element('button', 'secondary', '前往登入');
  login.type = 'button';
  login.dataset.view = 'auth';
  $('#my-projects-status').replaceChildren(document.createTextNode('登入後才能建立與管理你的設計專案。 '), login);
}

async function load() {
  const current = ++generation;
  const list = $('#project-list');
  if (authState().status === 'unknown') await refreshAuth();
  if (current !== generation) return;
  if (authState().status !== 'signed-in') {
    projects = [];
    list.replaceChildren();
    showLoginPrompt();
    return;
  }
  status('正在載入我的專案…');
  list.setAttribute('aria-busy', 'true');
  try {
    const data = await authJson('api/member/projects');
    if (current !== generation) return;  // an older response must not overwrite a newer one
    if (!Array.isArray(data?.items)) throw new Error('專案資料格式有誤。');
    projects = data.items;
    render();
    status(projects.length ? `${projects.length} 個專案屬於你的帳號。` : '');
  } catch (error) {
    if (current === generation) status(error.message);
  } finally {
    if (current === generation) list.setAttribute('aria-busy', 'false');
  }
}

async function openForm(id = '') {
  if (authState().status === 'unknown') await refreshAuth();
  if (authState().status !== 'signed-in') {
    page.showView('auth');
    page.notify('請先登入，才能建立設計專案。');
    return;
  }
  editing = projects.find(project => project.id === id) || null;
  form.reset();
  clearErrors(form);
  $('#project-error').hidden = true;
  $('#project-dialog-title').textContent = editing ? '編輯設計專案' : '建立設計專案';
  form.querySelector('button[type=submit]').textContent = editing ? '儲存變更' : '建立專案';
  if (editing) fillForm(editing);
  $('#project-dialog').showModal();
}

function fillForm(project) {
  $('#project-name').value = project.name;
  $('#project-genre').value = project.genre;
  $('#project-stage').value = project.stage;
  $('#project-summary').value = project.summary;
  $('#project-tagline').value = project.tagline || '';
  $('#project-is_public').checked = !!project.is_public;
}

function formBody() {
  return { name: $('#project-name').value, genre: $('#project-genre').value,
    stage: $('#project-stage').value, summary: $('#project-summary').value,
    tagline: $('#project-tagline').value, is_public: $('#project-is_public').checked,
    ...(editing ? { updated_at: editing.updated_at } : {}) };
}

// Like a new file in a design tool, a new project opens straight in its workspace.
async function createProject(body) {
  const project = await authJson('api/projects', { method: 'POST', body });
  $('#project-dialog').close();
  location.assign(`project.html?id=${encodeURIComponent(project.id)}`);
}

async function updateProject(body) {
  const saved = await authJson(`api/projects/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body });
  const nowPublic = saved.is_public && !editing.is_public;
  $('#project-dialog').close();
  page.notify('專案已更新。');
  if (page.currentView() === 'my-projects') await load(); else page.showView('my-projects');
  page.onChange();
  if (nowPublic) await offerWorks(saved);
}

async function submitProject(event) {
  event.preventDefault();
  if (busy || !validateForm(form)) return;
  busy = true;
  const submit = form.querySelector('button[type=submit]');
  const label = submit.textContent;
  submit.disabled = true;
  submit.textContent = '正在儲存…';  // W05: the button text reflects the current state
  $('#project-error').hidden = true;
  try {
    if (editing) await updateProject(formBody());
    else await createProject(formBody());
  } catch (error) {
    serverErrors(form, error.errors);
    $('#project-error').textContent = error.message;
    $('#project-error').hidden = false;
  } finally {
    busy = false;
    submit.disabled = false;
    submit.textContent = label;
  }
}

function publishedMessage(project) {
  if (!project.is_public) return `「${project.name}」已取消公開。`;
  return authState().user?.provider === 'demo'
    ? `「${project.name}」已公開到你的展示頁（示範身分不會列入專案總覽）。`
    : `「${project.name}」已公開到你的展示頁與專案總覽。`;
}

// One click publishes or hides a project; visibility does not change the project's edit version.
async function togglePublic(id) {
  const project = projects.find(item => item.id === id);
  if (busy || !project) return;
  busy = true;
  const button = document.querySelector(`[data-toggle-public="${CSS.escape(id)}"]`);
  if (button) button.disabled = true;
  try {
    const saved = await authJson(`api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: { is_public: !project.is_public } });
    page.notify(publishedMessage(saved));
    await load();
    page.onChange();
    if (saved.is_public) {
      busy = false;
      await offerWorks(saved);
    }
  } catch (error) {
    status(`無法變更公開狀態：${error.message}`);
    if (button) button.disabled = false;
  } finally {
    busy = false;
  }
}

// 需求 114: the project is public now; its private canvases, cards and decks can follow in one click.
async function offerWorks(project) {
  let works = [];
  try {
    works = (await authJson('api/works')).items
      .filter(work => work.is_owner && work.project_id === project.id && !work.is_public);
  } catch { return; }
  if (!works.length) return;
  const names = { canvas: '畫布', card: '卡牌', deck: '牌組' };
  const parts = Object.entries(names).map(([kind, label]) => {
    const count = works.filter(work => work.kind === kind).length;
    return count ? `${label} ${count}` : '';
  }).filter(Boolean).join('、');
  publishing = { project, works };
  $('#publish-works-text').textContent = `「${project.name}」已經公開。它還有 ${works.length} 件私人作品（${parts}）；`
    + '一起公開後，會出現在你展示頁的「作品」分頁，任何人都能看到。';
  $('#publish-works-error').hidden = true;
  $('#publish-works-dialog').showModal();
  $('#confirm-publish-works').focus();
}

async function publishWorks() {
  if (busy || !publishing) return;
  busy = true;
  const button = $('#confirm-publish-works');
  button.disabled = true;
  // Cards first: a public deck may only hold public cards.
  const order = { card: 0, canvas: 1, deck: 2 };
  let done = 0, failed = 0;
  for (const work of [...publishing.works].sort((a, b) => order[a.kind] - order[b.kind])) {
    try {
      await authJson(`api/works/${encodeURIComponent(work.id)}`, { method: 'PATCH', body: { is_public: true } });
      done++;
    } catch { failed++; }
  }
  busy = false;
  button.disabled = false;
  publishing = null;
  $('#publish-works-dialog').close();
  page.notify(failed ? `已公開 ${done} 件作品；${failed} 件沒有公開（牌組裡可能有其他專案的私人卡牌）。`
    : `已公開 ${done} 件作品，可以到展示頁的「作品」分頁看看。`);
}

function askDelete(id) {
  deleting = projects.find(project => project.id === id) || null;
  if (!deleting) return;
  $('#project-delete-name').textContent = `「${deleting.name}」會從你的帳號刪除，也會從展示頁與專案總覽移除，無法復原。`;
  $('#project-delete-error').hidden = true;
  $('#project-delete-dialog').showModal();
}

async function confirmDelete() {
  if (busy || !deleting) return;
  busy = true;
  const button = $('#confirm-project-delete');
  button.disabled = true;
  try {
    await authJson(`api/projects/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
    deleting = null;
    $('#project-delete-dialog').close();
    page.notify('專案已刪除。');
    await load();
    page.onChange();
  } catch (error) {
    $('#project-delete-error').textContent = `刪除失敗：${error.message}`;
    $('#project-delete-error').hidden = false;
  } finally {
    busy = false;
    button.disabled = false;
  }
}

// Projects belong to an account: reload when a different person (or nobody) is signed in.
function followAccount(state) {
  const next = state.status === 'signed-in' ? `in:${state.user.created_at}` : state.status;
  if (next !== identity && page.currentView() === 'my-projects') load();
  identity = next;
}

export function setupProjects(options) {
  page = options;
  form = $('#project-form');
  prepareForm(form);
  form.addEventListener('submit', submitProject);
  $('#confirm-publish-works').addEventListener('click', publishWorks);
  $('#confirm-project-delete').addEventListener('click', confirmDelete);
  $('#refresh-my-projects').addEventListener('click', load);
  onAuthChange(followAccount);
  return { show: load, openForm, askDelete, togglePublic, isBusy: () => busy };
}
