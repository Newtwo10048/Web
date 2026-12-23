// 【說明】projects.js：「我的專案」（studio.html#my-projects）：清單、搜尋、建立、編輯、複製、封存、垃圾桶。
// Design projects (member area): list, create, edit, publish and delete.
// Writes go through authJson, so they carry the login cookie and CSRF token.
// Projects start private; publishing shows name, genre, stage and tagline on the owner's showcase.
import { authJson, authState, onAuthChange, refreshAuth } from './auth.js';
import { prepareForm, validateForm, clearErrors, serverErrors } from './form-validation.js';
import { $, element, formatTime } from './dom.js';
import { STAGE_LABELS, phaseOf, stageLabel } from './phases.js';
import { formatPlayers, parsePlayers } from './players.js';

// W07 dictionary: the API sends codes, the page shows words.
export const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
// Stage names come from js/phases.js: three phases on screen, the five stage keys on the server.
export const STAGES = STAGE_LABELS;
const FACT_FIELDS = ['players_min', 'players_max', 'play_minutes', 'platform' /* 【停用】, 'age_min', 'target_date' */];

let projects = [], editing = null, deleting = null, busy = false, generation = 0, identity = 'unknown';
// let publishing = null;  // 【停用】公開專案
//   // {project, works}: private works offered for publishing with their project
let form = null;        // #project-form; other pages import only GENRES and STAGES, so it is set in setupProjects
let page = null;        // { notify, showView, currentView, onChange } from studio.js

// 【說明】顯示清單上方的訊息。
function status(message) {
  $('#my-projects-status').textContent = message;
}

// 【說明】建立卡片上的按鈕，並用 data- 屬性記住是哪個專案；點擊由 studio.js 統一處理。
function actionButton(text, attribute, project, className = '') {
  const button = element('button', className, text);
  button.type = 'button';
  button.dataset[attribute] = project.id;
  button.setAttribute('aria-label', `${text}「${project.name}」`);
  return button;
}

// 【說明】卡片下方的按鈕：開啟工作區、編輯，以及「⋯」選單。
function cardActions(project) {
  const actions = element('div', 'button-row');
  const workspace = element('a', 'project-workspace-link', '開啟工作區');
  // No "+" in the page name: the course host's IIS rejects URL paths that contain "+".
  workspace.href = `project.html?id=${encodeURIComponent(project.id)}`;
  // 【停用】公開專案
  // const publish = actionButton(project.is_public ? '取消公開' : '設為公開', 'togglePublic', project, 'secondary');
  // publish.setAttribute('aria-pressed', String(!!project.is_public));
  // 【停用結束】公開專案
  // Less common actions sit in a small menu: duplicate (需求 16), archive (需求 17), delete.
  const more = element('details', 'more-menu');
  const summaryButton = element('summary', '', '⋯');
  summaryButton.setAttribute('aria-label', `「${project.name}」的更多動作`);
  const menu = element('div', 'more-menu-items');
  menu.append(actionButton('複製成新專案', 'duplicateProject', project),
    actionButton(project.archived ? '取消封存' : '封存', 'archiveProject', project),
    actionButton('刪除', 'deleteProject', project, 'danger-text'));
  more.append(summaryButton, menu);
  if (project.role && project.role !== 'owner') actions.append(workspace);   // the owner keeps publishing, renaming and deleting
  else actions.append(workspace, actionButton('編輯', 'editProject', project), /* 【停用】 publish, */ more);
  return actions;
}

// 需求 19: how far the project is — tasks done out of all, and the next due date.
// 【說明】進度條和下一個到期日。
function progress(project) {
  const box = element('div', 'project-progress');
  if (project.task_count) {
    const bar = element('span', 'progress-bar');
    const fill = element('span');
    fill.style.width = `${Math.round(project.done_count / project.task_count * 100)}%`;
    bar.append(fill);
    bar.setAttribute('aria-hidden', 'true');
    box.append(bar, element('span', '', `任務 ${project.done_count}／${project.task_count}`));
  } else box.append(element('span', '', '還沒有任務'));
  if (project.next_due) {
    const late = project.next_due < new Date().toISOString().slice(0, 10);
    box.append(element('span', late ? 'due is-late' : 'due', `${late ? '已逾期' : '下一個到期'}：${project.next_due.slice(5).replace('-', '/')}`));
  }
  return box;
}

// Text nodes only: a project name like <img onerror=…> stays plain text.
// 【說明】一張專案卡片。
function card(project) {
  const item = element('article', project.archived ? 'project-card is-archived' : 'project-card');
  const tags = element('div', 'card-tags');
  tags.append(element('span', `tag genre-${project.genre}`, GENRES[project.genre] || project.genre));
    // 【停用】階段、公開標籤
    // element('span', `tag stage-${phaseOf(project.stage)}`, stageLabel(project.stage, project.genre, project.stage_labels)),
    // element('span', project.is_public ? 'tag visibility is-public' : 'tag visibility', project.is_public ? '公開' : '不公開'));
    // 【停用結束】階段、公開標籤
  if (project.archived) tags.append(element('span', 'tag', '已封存'));
  // 需求 102: a project someone invited me to.
  if (project.role && project.role !== 'owner') tags.append(element('span', 'tag shared-tag', project.role === 'editor' ? '隊友・可編輯' : '隊友・只能看'));
  (project.tags || []).forEach(tag => tags.append(element('span', 'tag custom-tag', `#${tag}`)));
  const tagline = element('p', 'project-tagline', project.tagline ? `一句話介紹：${project.tagline}` : '');
  tagline.hidden = !project.tagline;
  const summary = element('p', project.summary ? 'project-summary' : 'project-summary is-empty', project.summary || '');  // 【停用】簡介：沒有舊內容就不顯示
  summary.hidden = !project.summary;
  const time = element('time', 'project-time', `更新於 ${formatTime(project.updated_at)}`);
  time.dateTime = project.updated_at;
  item.append(tags, element('h3', '', project.name), tagline, summary, progress(project), time, cardActions(project));
  return item;
}

// 【說明】依照搜尋文字、類型、封存、排序，算出要顯示的專案。資料已經在前端，所以不用再問後端。
function visibleProjects() {
  const query = $('#project-search').value.trim().toLowerCase();
  const genre = $('#project-filter-genre').value;
  const showArchived = $('#project-show-archived').checked;
  const sorters = {
    updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
    created: (a, b) => b.created_at.localeCompare(a.created_at),
    name: (a, b) => a.name.localeCompare(b.name, 'zh-Hant'),
    due: (a, b) => (a.next_due || '9999').localeCompare(b.next_due || '9999')
  };
  return projects.filter(project => (showArchived || !project.archived)
    // 【停用】依階段篩選
    // && (!stage || (stage === 'done' ? project.stage === 'done' : stage === 'release' ? project.stage === 'production' : phaseOf(project.stage) === stage))
    && (!genre || project.genre === genre)
    && (!query || [project.name, project.summary, project.tagline, ...(project.tags || [])].join(' ').toLowerCase().includes(query)))
    .sort(sorters[$('#project-sort').value] || sorters.updated);
}

// 【說明】重畫專案清單。
function render() {
  const list = $('#project-list');
  const shown = visibleProjects();
  const archived = projects.filter(project => project.archived).length;
  $('#archived-count').textContent = archived ? `（${archived}）` : '';
  list.replaceChildren(...shown.map(card));
  if (!projects.length) list.append(element('p', 'empty-state', '還沒有專案。按「＋ 建立專案」記下第一個點子。'));
  else if (!shown.length) list.append(element('p', 'empty-state', '沒有符合條件的專案。'));
}

// 需求 1: three first steps, ticked off as they are done; 需求 3: the last project and the latest edits.
// 【說明】新手的三個步驟，以及「繼續上次的專案」。
async function loadWelcome() {
  let works = [];
  try { works = (await authJson('api/works')).items.filter(work => work.is_owner); } catch { /* shown without works */ }
  const latest = [...projects].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  let closed = false;
  try { closed = localStorage.getItem('playground-welcome-closed') === '1'; } catch { /* storage blocked */ }
  let wrote = false;
  if (latest && !closed) {
    try {
      const workspace = await authJson(`api/projects/${encodeURIComponent(latest.id)}/workspace`);
      wrote = Boolean(String(workspace.idea || '').trim() || Object.values(workspace.gdd || {}).some(text => String(text).trim()));
    } catch { /* treated as not yet written */ }
  }
  const steps = [
    { done: projects.length > 0, title: '建立專案', text: '幫你的遊戲取個名字，選類型。', action: '＋ 建立專案', run: () => document.querySelector('[data-create-project]')?.click() },
    { done: wrote, title: '寫下想法', text: '在專案的「想法與 GDD」寫一句話概念和核心玩法。', action: '打開 GDD',
      href: latest ? `project.html?id=${encodeURIComponent(latest.id)}#ideas` : '' },
    { done: works.some(work => work.kind === 'card'), title: '做第一張卡牌', text: '在「卡牌與牌組」做卡。', action: '去做卡牌',
      href: latest ? `index.html?view=all&project=${encodeURIComponent(latest.id)}#decks` : '' }
  ];
  const box = $('#welcome-box');
  box.hidden = closed || steps.every(step => step.done);
  $('#welcome-steps').replaceChildren(...steps.map((step, position) => {
    const row = element('li', step.done ? 'is-done' : '');
    row.append(element('span', 'step-mark', step.done ? '✓' : String(position + 1)));
    const text = element('div');
    text.append(element('strong', '', step.title), element('small', '', step.text));
    row.append(text);
    if (!step.done && (step.href || step.run)) {
      const action = step.href ? element('a', 'secondary button-link', step.action) : element('button', 'secondary', step.action);
      if (step.href) action.href = step.href; else { action.type = 'button'; action.addEventListener('click', step.run); }
      row.append(action);
    }
    return row;
  }));
  const resume = $('#resume-box');
  resume.hidden = !latest;
  if (!latest) return;
  const open = element('a', 'resume-project');
  open.href = `project.html?id=${encodeURIComponent(latest.id)}`;
  open.append(element('strong', '', latest.name), element('small', '', `更新於 ${formatTime(latest.updated_at)}`));
  const recent = element('ul', 'resume-recent');
  const KIND = { canvas: '畫布', card: '卡牌', deck: '牌組' };
  works.filter(work => work.kind !== 'canvas').sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 4).forEach(work => {
    const row = element('li');
    const link = element('a', '', `${KIND[work.kind] || work.kind}：${work.name}`);
    link.href = `index.html?view=all${work.project_id ? `&project=${encodeURIComponent(work.project_id)}` : ''}#${work.kind === 'canvas' ? 'canvas' : 'decks'}`;
    row.append(link, element('small', '', formatTime(work.updated_at)));
    recent.append(row);
  });
  $('#resume-body').replaceChildren(open, ...(recent.children.length ? [element('p', 'form-hint', '最近編輯'), recent] : []));
}

// 【停用】指派給我的任務
// // 需求 106: open tasks assigned to me (by display name), in every project I can open.
// async function loadMyTasks() {
//   const box = $('#my-tasks');
//   if (!box) return;
//   try {
//     const data = await authJson('api/my-tasks');
//     box.hidden = !data.items.length;
//     $('#my-tasks-list').replaceChildren(...data.items.map(task => {
//       const row = element('li');
//       const link = element('a', '', task.title);
//       link.href = `project.html?id=${encodeURIComponent(task.project_id)}#kanban`;
//       row.append(link, element('small', '', `${task.project}${task.due_date ? ` · ${task.due_date.slice(5)} 到期` : ''}${task.status === 'doing' ? ' · 進行中' : ''}`));
//       return row;
//     }));
//     $('#my-tasks-title').textContent = `指派給我（${data.name}）的任務`;
//   } catch { box.hidden = true; }
// }
// 【停用結束】指派給我的任務
// 【說明】還沒登入時顯示「前往登入」。
function showLoginPrompt() {
  const login = element('button', 'secondary', '前往登入');
  login.type = 'button';
  login.dataset.view = 'auth';
  $('#my-projects-status').replaceChildren(document.createTextNode('登入後才能建立與管理你的設計專案。 '), login);
}

// 【說明】讀取我的專案（GET api/member/projects）並畫出來。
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
    authJson('api/project-trash').then(trash => {
      $('#trash-count').textContent = trash.items.length ? `（${trash.items.length}）` : '';
    }).catch(() => {});
    const shared = projects.filter(project => project.role && project.role !== 'owner').length;
    status('');  // 這行狀態只留給錯誤與載入訊息
    // void loadMyTasks();  // 【停用】指派給我的任務
    void loadWelcome();
  } catch (error) {
    if (current === generation) status(error.message);
  } finally {
    if (current === generation) list.setAttribute('aria-busy', 'false');
  }
}

// 【說明】打開專案表單。有 id 是編輯，沒有就是建立，兩者用同一個對話框。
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
  $('#project-template-row').hidden = Boolean(editing);
  $('#project-dialog').showModal();
}

// 【說明】編輯時，把專案原本的資料填進表單。
function fillForm(project) {
  $('#project-name').value = project.name;
  $('#project-genre').value = project.genre;
  // 【停用】階段、簡介、公開設定
  // $('#project-stage').value = project.stage === 'playtest' ? 'prototype' : project.stage;
  // $('#project-summary').value = project.summary;
  // $('#project-tagline').value = project.tagline || '';
  // $('#project-is_public').checked = !!project.is_public;
  // 【停用結束】階段、簡介、公開設定
  $('#project-tags').value = (project.tags || []).join('、');
  for (const field of FACT_FIELDS) $(`#project-${field}`).value = project[field] ?? '';
  $('#project-players').value = formatPlayers(project.players_min, project.players_max);
}

// 【說明】把表單整理成要送給後端的物件。
function formBody() {
  const players = parsePlayers($('#project-players').value);
  if (!players) throw new Error('人數請填像「1~4」或「4」。');
  $('#project-players_min').value = players.min;
  $('#project-players_max').value = players.max;
  const facts = Object.fromEntries(FACT_FIELDS.map(field => {
    const value = $(`#project-${field}`).value.trim();
    return [field, value === '' ? null : field === 'platform' || field === 'target_date' ? value : Number(value)];
  }));
  if (facts.platform === null) facts.platform = '';
  const tags = [...new Set($('#project-tags').value.split(/[,，、\s]+/).map(tag => tag.trim()).filter(Boolean))];
  return { name: $('#project-name').value, genre: $('#project-genre').value,
    // 【停用】階段、簡介、公開設定
    // stage: $('#project-stage').value, summary: $('#project-summary').value,
    // tagline: $('#project-tagline').value, is_public: $('#project-is_public').checked,
    tags, ...facts,
    ...(editing ? { updated_at: editing.updated_at } : { template: $('#project-template').checked }) };
}

// Like a new file in a design tool, a new project opens straight in its workspace.
// 【說明】建立專案（POST api/projects），成功後直接打開新專案的工作區。
async function createProject(body) {
  const project = await authJson('api/projects', { method: 'POST', body });
  $('#project-dialog').close();
  location.assign(`project.html?id=${encodeURIComponent(project.id)}#ideas`);
}

// 【說明】修改專案（PATCH api/projects/編號），成功後重新讀取清單。
async function updateProject(body) {
  await authJson(`api/projects/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body });
  // 【停用】公開專案
  // const nowPublic = saved.is_public && !editing.is_public;
  // const nowPrivate = !saved.is_public && editing.is_public;
  // 【停用結束】公開專案
  $('#project-dialog').close();
  page.notify('專案已更新。');
  if (page.currentView() === 'my-projects') await load(); else page.showView('my-projects');
  page.onChange();
  // 【停用】公開專案
  // if (nowPublic) await offerWorks(saved);
  // if (nowPrivate) await warnPublicWorks(saved);
  // 【停用結束】公開專案
}

// 【說明】表單送出時執行，依情況呼叫上面兩個函式。busy 避免連按兩次送出兩份。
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

// 【停用】公開專案、一起公開作品：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// function publishedMessage(project) {
//   if (!project.is_public) return `「${project.name}」已取消公開。`;
//   return authState().user?.provider === 'demo'
//     ? `「${project.name}」已公開到你的展示頁（示範身分不會列入專案總覽）。`
//     : `「${project.name}」已公開到你的展示頁與專案總覽。`;
// }

// // One click publishes or hides a project; visibility does not change the project's edit version.
// async function togglePublic(id) {
//   const project = projects.find(item => item.id === id);
//   if (busy || !project) return;
//   busy = true;
//   const button = document.querySelector(`[data-toggle-public="${CSS.escape(id)}"]`);
//   if (button) button.disabled = true;
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: { is_public: !project.is_public } });
//     page.notify(publishedMessage(saved));
//     await load();
//     page.onChange();
//     if (saved.is_public) {
//       busy = false;
//       await offerWorks(saved);
//     } else await warnPublicWorks(saved);
//   } catch (error) {
//     status(`無法變更公開狀態：${error.message}`);
//     if (button) button.disabled = false;
//   } finally {
//     busy = false;
//   }
// }

// async function warnPublicWorks(project) {
//   try {
//     const works = (await authJson('api/works')).items.filter(work => work.is_owner && work.project_id === project.id && work.is_public);
//     if (!works.length) return;
//     $('#private-works-list').replaceChildren(...works.map(work => {
//       const row = element('li');
//       const label = { card: '卡牌', deck: '牌組', canvas: '畫布' }[work.kind];
//       const link = element('a', '', `${label} · ${work.name}`);
//       const params = new URLSearchParams({ project: project.id, view: 'all', ...(work.kind === 'card' ? { card: work.id } : {}) });
//       link.href = `index.html?${params}#${work.kind === 'canvas' ? 'canvas' : 'decks'}`;
//       row.append(link);
//       return row;
//     }));
//     $('#private-works-link').href = `index.html?project=${encodeURIComponent(project.id)}&view=all`;
//     $('#private-works-dialog').showModal();
//   } catch (error) { page.notify(`專案已取消公開，作品公開狀態無法確認：${error.message}`); }
// }

// // 需求 114: the project is public now; its private canvases, cards and decks can follow in one click.
// async function offerWorks(project) {
//   let works = [];
//   try {
//     works = (await authJson('api/works')).items
//       .filter(work => work.is_owner && work.project_id === project.id && !work.is_public);
//   } catch { return; }
//   if (!works.length) return;
//   const names = { canvas: '畫布', card: '卡牌', deck: '牌組' };
//   const parts = Object.entries(names).map(([kind, label]) => {
//     const count = works.filter(work => work.kind === kind).length;
//     return count ? `${label} ${count}` : '';
//   }).filter(Boolean).join('、');
//   publishing = { project, works };
//   $('#publish-works-text').textContent = `「${project.name}」已經公開。它還有 ${works.length} 件私人作品（${parts}）；`
//     + '一起公開後，會出現在你展示頁的「作品」分頁，任何人都能看到。';
//   $('#publish-works-error').hidden = true;
//   $('#publish-works-dialog').showModal();
//   $('#confirm-publish-works').focus();
// }

// async function publishWorks() {
//   if (busy || !publishing) return;
//   busy = true;
//   const button = $('#confirm-publish-works');
//   button.disabled = true;
//   // Cards first: a public deck may only hold public cards.
//   const order = { card: 0, canvas: 1, deck: 2 };
//   let done = 0, failed = 0;
//   for (const work of [...publishing.works].sort((a, b) => order[a.kind] - order[b.kind])) {
//     try {
//       await authJson(`api/works/${encodeURIComponent(work.id)}`, { method: 'PATCH', body: { is_public: true } });
//       done++;
//     } catch { failed++; }
//   }
//   busy = false;
//   button.disabled = false;
//   publishing = null;
//   $('#publish-works-dialog').close();
//   page.notify(failed ? `已公開 ${done} 件作品；${failed} 件沒有公開（牌組裡可能有其他專案的私人卡牌）。`
//     : `已公開 ${done} 件作品，可以到展示頁的「作品」分頁看看。`);
// }
// 【停用結束】公開專案、一起公開作品

// 【說明】打開刪除確認對話框，並提供先下載備份的連結。
function askDelete(id) {
  deleting = projects.find(project => project.id === id) || null;
  if (!deleting) return;
  $('#project-delete-name').textContent = `「${deleting.name}」會移到垃圾桶，並從展示頁與專案總覽移除；30 天內可以從垃圾桶救回，之後就會永久刪除。`;
  $('#project-delete-export').href = `api/projects/${encodeURIComponent(deleting.id)}/export?format=zip`;
  $('#project-delete-error').hidden = true;
  $('#project-delete-dialog').showModal();
}

// 【說明】確認刪除（DELETE），專案會移到垃圾桶。
async function confirmDelete() {
  if (busy || !deleting) return;
  busy = true;
  const button = $('#confirm-project-delete');
  button.disabled = true;
  try {
    await authJson(`api/projects/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
    deleting = null;
    $('#project-delete-dialog').close();
    page.notify('專案已移到垃圾桶，30 天內可以救回。');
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

// 需求 16: a private copy of the project (GDD, tasks as to-do, facts, its canvases, cards and decks).
// 【說明】複製專案（POST duplicate）。
async function duplicate(id) {
  const project = projects.find(item => item.id === id);
  if (busy || !project) return;
  busy = true;
  try {
    const copy = await authJson(`api/projects/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });
    page.notify(`已複製成「${copy.name}」。`);
    await load();
    page.onChange();
  } catch (error) {
    status(`無法複製：${error.message}`);
  } finally {
    busy = false;
  }
}

// 需求 17: archived projects leave the list (and the counts) but keep everything.
// 【說明】封存或取消封存（PATCH archived）。
async function archive(id) {
  const project = projects.find(item => item.id === id);
  if (busy || !project) return;
  busy = true;
  try {
    await authJson(`api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: { archived: !project.archived } });
    page.notify(project.archived ? `「${project.name}」已取消封存。` : `「${project.name}」已封存，勾選「顯示封存」就能找到。`);
    await load();
  } catch (error) {
    status(`無法封存：${error.message}`);
  } finally {
    busy = false;
  }
}

// 需求 20: the trash — restore a project, or delete it for good.
// 【說明】打開垃圾桶並讀取清單（GET api/project-trash）。
async function showTrash() {
  const list = $('#trash-list');
  list.replaceChildren(element('p', 'form-hint', '正在載入…'));
  $('#trash-dialog').showModal();
  try {
    const data = await authJson('api/project-trash');
    $('#trash-count').textContent = data.items.length ? `（${data.items.length}）` : '';
    if (!data.items.length) {
      list.replaceChildren(element('p', 'empty-state', '垃圾桶是空的。'));
      return;
    }
    list.replaceChildren(...data.items.map(item => {
      const row = element('div', 'trash-row');
      const restore = element('button', 'secondary', '救回');
      restore.type = 'button';
      restore.dataset.restore = item.id;
      const purge = element('button', 'danger-text', '永久刪除');
      purge.type = 'button';
      purge.dataset.purge = item.id;
      purge.dataset.name = item.name;
      row.append(element('div', '', ''), restore, purge);
      row.firstChild.append(element('b', '', item.name), element('small', '', `刪除於 ${formatTime(item.deleted_at)}，${item.purge_on} 會永久刪除`));
      return row;
    }));
  } catch (error) {
    list.replaceChildren(element('p', 'notice error', `載入失敗：${error.message}`));
  }
}

// 【說明】垃圾桶裡的「救回」和「永久刪除」。
async function trashAction(event) {
  const button = event.target.closest('button');
  if (!button || busy) return;
  busy = true;
  button.disabled = true;
  try {
    if (button.dataset.restore) {
      await authJson(`api/project-trash/${encodeURIComponent(button.dataset.restore)}/restore`, { method: 'POST' });
      page.notify('專案已救回。');
    } else if (button.dataset.purge && confirm(`永久刪除「${button.dataset.name}」？這個動作無法復原。`)) {
      await authJson(`api/project-trash/${encodeURIComponent(button.dataset.purge)}`, { method: 'DELETE' });
      page.notify('已永久刪除。');
    }
    busy = false;
    await showTrash();
    await load();
    page.onChange();
  } catch (error) {
    page.notify(`操作失敗：${error.message}`);
  } finally {
    busy = false;
    button.disabled = false;
  }
}

// 【說明】關閉新手步驟，並記在瀏覽器，下次不再顯示。
function closeWelcome() {
  try { localStorage.setItem('playground-welcome-closed', '1'); } catch { /* storage blocked */ }
  $('#welcome-box').hidden = true;
}

// 【說明】建立範例專案（POST api/projects/sample）並打開它。
async function makeSample(event) {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const made = await authJson('api/projects/sample', { method: 'POST' });
    location.href = `project.html?id=${encodeURIComponent(made.id)}&guide=1`;
  } catch (error) {
    status(`建立範例專案失敗：${error.message}`);
    button.disabled = false;
  }
}

// Projects belong to an account: reload when a different person (or nobody) is signed in.
// 【說明】換了登入身分時，重新讀取清單。
function followAccount(state) {
  const next = state.status === 'signed-in' ? `in:${state.user.created_at}` : state.status;
  if (next !== identity && page.currentView() === 'my-projects') load();
  identity = next;
}

// 【說明】由 studio.js 呼叫，裝上事件，並回傳讓它使用的函式。
export function setupProjects(options) {
  page = options;
  form = $('#project-form');
  prepareForm(form);
  form.addEventListener('submit', submitProject);
  // 【停用】公開專案
  // $('#confirm-publish-works').addEventListener('click', publishWorks);
  $('#confirm-project-delete').addEventListener('click', confirmDelete);
  $('#refresh-my-projects').addEventListener('click', load);
  ['#project-search', /* 【停用】 '#project-filter-stage', */ '#project-filter-genre', '#project-sort', '#project-show-archived']
    .forEach(selector => $(selector).addEventListener('input', render));
  $('#close-welcome').addEventListener('click', closeWelcome);
  $('#make-sample').addEventListener('click', makeSample);
  $('#open-trash').addEventListener('click', showTrash);
  $('#trash-list').addEventListener('click', trashAction);
  onAuthChange(followAccount);
  return { show: load, openForm, askDelete, /* 【停用】 togglePublic, */ duplicate, archive, isBusy: () => busy };
}
