// Designer showcase (展示頁): a public, read-only page, like a channel page.
// showcase.html?u=<public id> shows one designer; showcase.html?u=me opens your own (login required).
// The API only sends what the owner published; everything is inserted as text, never as HTML.
import { authJson, authState, loginHref, refreshAuth } from './auth.js';
import { fetchJson } from './api.js';
import { $, element } from './dom.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { GENRES, STAGES } from './projects.js';
import { statsText } from './designers.js';

const STAGE_ORDER = Object.keys(STAGES);
const GAMES = { A: '遊戲 A', B: '遊戲 B', C: '遊戲 C' };
const TABS = ['overview', 'projects', 'works'];
const ID_PATTERN = /^[a-z0-9-]{2,32}$/;
let requested = (new URLSearchParams(location.search).get('u') || 'me').trim().toLowerCase();
let data = null, toastTimer;

// The header 「登入」 link brings the visitor back to this showcase after signing in.
const slot = $('#account-slot');
if (slot) slot.dataset.loginHref = loginHref(`showcase.html?u=${encodeURIComponent(ID_PATTERN.test(requested) ? requested : 'me')}`);

function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3500);
}

function dateText(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('zh-TW');
}

function link(text, href, className = '') {
  const anchor = element('a', className, text);
  anchor.href = href;
  return anchor;
}

// The five stages as a progress track: finished, current and later stages.
function stageTrack(stage) {
  const list = element('ol', 'stage-track');
  list.setAttribute('aria-label', `專案進度：目前在「${STAGES[stage] || stage}」`);
  const current = STAGE_ORDER.indexOf(stage);
  STAGE_ORDER.forEach((key, index) => {
    const item = element('li', index < current ? 'is-done' : index === current ? 'is-current' : '', STAGES[key]);
    if (index === current) item.setAttribute('aria-current', 'step');
    list.append(item);
  });
  return list;
}

// When the project started and when it changed stage (dates only; the owner's reasons stay private).
function timeline(points = []) {
  const list = element('ol', 'stage-timeline');
  list.setAttribute('aria-label', '階段紀錄');
  for (const point of points) {
    const time = element('time', '', dateText(point.at));
    time.dateTime = point.at;
    const item = element('li');
    item.append(element('b', '', STAGES[point.stage] || point.stage), time);
    list.append(item);
  }
  return list;
}

function projectCard(project, featured = false) {
  const article = element('article', featured ? 'showcase-project is-featured' : 'showcase-project');
  const tags = element('div', 'card-tags');
  tags.append(element('span', `tag genre-${project.genre}`, GENRES[project.genre] || project.genre),
    element('span', 'tag', `目前：${STAGES[project.stage] || project.stage}`));
  article.append(tags, element('h3', '', project.name));
  if (project.tagline) article.append(element('p', 'showcase-tagline', project.tagline));
  article.append(stageTrack(project.stage), timeline(project.timeline),
    element('p', 'showcase-meta', `最後更新 ${dateText(project.updated_at)}`));
  if (data.is_owner && project.id) article.append(link('開啟工作區', `project.html?id=${encodeURIComponent(project.id)}`, 'showcase-owner-link'));
  return article;
}

function workTags(kind, game) {
  const tags = element('div', 'card-tags');
  tags.append(element('span', 'tag', kind), element('span', 'tag', GAMES[game] || game));
  return tags;
}

function deckCard(deck) {
  const article = element('article', 'showcase-work');
  article.append(workTags('牌組', deck.game), element('h3', '', deck.name),
    element('p', 'showcase-meta', `${deck.total} 張卡牌 · ${deck.cards.length} 種`));
  if (deck.cards.length) {
    const list = element('ul', 'deck-list');
    for (const card of deck.cards) {
      const item = element('li');
      const glyph = element('span', 'card-glyph', card.symbol);
      glyph.setAttribute('aria-hidden', 'true');
      item.append(glyph, element('span', '', card.name), element('b', '', `× ${card.quantity}`));
      list.append(item);
    }
    article.append(list);
  }
  return article;
}

function cardItem(card) {
  const article = element('article', 'showcase-work showcase-card');
  const glyph = element('span', 'card-glyph', card.symbol);
  glyph.setAttribute('aria-hidden', 'true');
  const body = element('div');
  body.append(element('h3', '', card.name),
    element('p', 'showcase-meta', `卡牌 · ${GAMES[card.game] || card.game} · ${card.type} · 費用 ${card.cost}`));
  article.append(glyph, body);
  return article;
}

function canvasItem(canvas) {
  const article = element('article', 'showcase-work');
  article.append(workTags('靈感畫布', canvas.game), element('h3', '', canvas.name),
    element('p', 'showcase-meta', `${canvas.nodes} 個節點 · 最後更新 ${dateText(canvas.updated_at)}`),
    link('到設計工具箱查看', 'index.html#canvas', 'showcase-owner-link'));
  return article;
}

const RENDER_WORK = { deck: deckCard, card: cardItem, canvas: canvasItem };

function allWorks() {
  const { decks, cards, canvases } = data.works;
  return [...decks.map(item => ({ kind: 'deck', item })), ...cards.map(item => ({ kind: 'card', item })),
    ...canvases.map(item => ({ kind: 'canvas', item }))].sort((a, b) => b.item.updated_at.localeCompare(a.item.updated_at));
}

function section(title, items, more = null, single = false) {
  const block = element('section', 'showcase-section');
  const grid = element('div', single ? 'showcase-grid is-single' : 'showcase-grid');
  grid.append(...items);
  block.append(element('h2', '', title), grid);
  if (more) {
    const button = element('button', 'secondary more-button', more.label);
    button.type = 'button';
    button.dataset.tabTarget = more.tab;
    block.append(button);
  }
  return block;
}

function emptyText() {
  return data.is_owner ? '還沒有公開內容。在工作室把專案設為公開，或在設計工具箱公開卡牌、牌組與畫布。'
    : '這位設計者還沒有公開內容。';
}

function renderOverview() {
  const [featured, ...others] = data.projects;
  const works = allWorks();
  const parts = [];
  if (featured) parts.push(section('精選專案', [projectCard(featured, true)], null, true));
  if (others.length) parts.push(section('其他公開專案', others.slice(0, 2).map(project => projectCard(project)),
    others.length > 2 ? { tab: 'projects', label: `看全部 ${data.projects.length} 個專案` } : null));
  if (works.length) parts.push(section('最新作品', works.slice(0, 3).map(({ kind, item }) => RENDER_WORK[kind](item)),
    works.length > 3 ? { tab: 'works', label: `看全部 ${works.length} 件作品` } : null));
  $('#panel-overview').replaceChildren(...(parts.length ? parts : [element('p', 'empty-state', emptyText())]));
}

function renderProjects() {
  $('#panel-projects').replaceChildren(data.projects.length
    ? section(`公開專案（${data.projects.length}）`, data.projects.map(project => projectCard(project)))
    : element('p', 'empty-state', data.is_owner ? '還沒有公開的專案。在工作室按「設為公開」即可。' : '這位設計者還沒有公開專案。'));
}

function renderWorks() {
  const { decks, cards, canvases } = data.works;
  const parts = [];
  if (decks.length) parts.push(section(`牌組（${decks.length}）`, decks.map(deckCard)));
  if (cards.length) parts.push(section(`卡牌（${cards.length}）`, cards.map(cardItem)));
  if (canvases.length) parts.push(section(`靈感畫布（${canvases.length}）`, canvases.map(canvasItem)));
  $('#panel-works').replaceChildren(...(parts.length ? parts
    : [element('p', 'empty-state', data.is_owner ? '還沒有公開的作品。在設計工具箱把卡牌、牌組或畫布設為公開即可。' : '這位設計者還沒有公開作品。')]));
}

function renderProfile() {
  document.title = `${data.name} — PLAYGROUND 展示頁`;
  $('#showcase-crumb').textContent = data.name;
  $('#showcase-avatar').textContent = Array.from(data.name || '?')[0];
  $('#showcase-name').textContent = data.name;
  $('#showcase-stats').textContent = statsText(data.stats);
  const bio = $('#designer-bio');
  bio.textContent = data.bio || (data.is_owner ? '還沒有自我介紹。按「編輯自我介紹」寫一兩句話介紹自己。' : '');
  bio.classList.toggle('is-empty', !data.bio);
  bio.hidden = !data.bio && !data.is_owner;
  $('#owner-actions').hidden = !data.is_owner;
  $('#count-projects').textContent = String(data.stats.projects);
  $('#count-works').textContent = String(data.stats.decks + data.stats.cards + data.stats.canvases);
  const notes = [];
  if (data.is_owner) {
    notes.push(`這是你的展示頁，只顯示你設為公開的專案與作品。分享連結：${location.origin}${location.pathname}?u=${data.public_id}`);
    if (!Object.values(data.stats).some(Boolean)) notes.push('目前沒有公開內容，其他人打開連結會看到「找不到這個展示頁」。');
    if (!data.listed) notes.push('示範身分的展示頁不會列入專案總覽與設計者列表，登出後會一起刪除。');
  }
  $('#owner-notice').textContent = notes.join('\n');
  $('#owner-notice').hidden = !notes.length;
}

function render() {
  renderProfile();
  renderOverview();
  renderProjects();
  renderWorks();
  $('#showcase-profile').hidden = false;
  $('#showcase-tabs').hidden = false;
  selectTab(location.hash.slice(1));
}

function selectTab(name, focus = false) {
  if (!TABS.includes(name)) name = 'overview';
  for (const tab of TABS) {
    const selected = tab === name;
    $(`#tab-${tab}`).setAttribute('aria-selected', String(selected));
    $(`#tab-${tab}`).tabIndex = selected ? 0 : -1;
    $(`#panel-${tab}`).hidden = !selected;
  }
  if (focus) $(`#tab-${name}`).focus();
  const hash = name === 'overview' ? '' : `#${name}`;
  if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
}

function showStatus(parts) {
  const status = $('#showcase-status');
  status.replaceChildren(...parts.map(part => typeof part === 'string' ? document.createTextNode(part) : part));
  status.hidden = false;
}

function notFound() {
  showStatus(['找不到這個展示頁：網址可能有誤、對方取消了公開，或示範身分已經登出。 ',
    link('看看其他設計者', 'studio.html#designers', 'button-link')]);
}

function needLogin() {
  showStatus(['登入後就能打開自己的展示頁。 ', link('前往登入', loginHref('showcase.html?u=me'), 'button-link'), ' ',
    link('看看其他設計者', 'studio.html#designers', 'button-link')]);
}

async function load() {
  if (!ID_PATTERN.test(requested)) { notFound(); return; }
  try {
    if (requested === 'me') {
      if (authState().status === 'unknown') await refreshAuth();
      if (authState().status !== 'signed-in') { needLogin(); return; }
      data = await authJson('api/showcases/me');
      requested = data.public_id;
      history.replaceState(null, '', `${location.pathname}?u=${encodeURIComponent(data.public_id)}${location.hash}`);
    } else {
      data = await fetchJson(`api/showcases/${encodeURIComponent(requested)}`,
        { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    }
    $('#showcase-status').hidden = true;
    render();
  } catch (error) {
    if (error.status === 404) notFound();
    else if (error.status === 401) needLogin();
    else showStatus([`無法載入展示頁：${error.message}`]);
  }
}

// Tabs: click, or arrow keys / Home / End inside the tab list (W05 keyboard support).
$('#showcase-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[role=tab]');
  if (tab) selectTab(tab.id.slice(4));
});
$('#showcase-tabs').addEventListener('keydown', event => {
  const focused = TABS.indexOf(event.target.closest('[role=tab]')?.id.slice(4));
  const current = focused >= 0 ? focused : TABS.findIndex(tab => $(`#tab-${tab}`).getAttribute('aria-selected') === 'true');
  const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: TABS.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectTab(TABS[(next + TABS.length) % TABS.length], true);
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-tab-target]');
  if (!button) return;
  selectTab(button.dataset.tabTarget, true);
  $('#showcase-tabs').scrollIntoView({ block: 'nearest' });
});

// Owner only: edit the one public sentence about yourself.
const bioForm = $('#bio-form');
prepareForm(bioForm);
$('#edit-bio').addEventListener('click', () => {
  clearErrors(bioForm);
  $('#showcase-bio').value = data?.bio || '';
  $('#bio-error').hidden = true;
  bioForm.hidden = false;
  $('#showcase-bio').focus();
});
$('#cancel-bio').addEventListener('click', () => {
  bioForm.hidden = true;
  $('#edit-bio').focus();
});
bioForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = bioForm.querySelector('button[type=submit]');
  if (submit.disabled || !validateForm(bioForm)) return;
  submit.disabled = true;
  $('#bio-error').hidden = true;
  try {
    if (authState().status === 'unknown') await refreshAuth();
    data = await authJson('api/showcases/me', { method: 'PATCH', body: { bio: $('#showcase-bio').value } });
    bioForm.hidden = true;
    render();
    notify('自我介紹已更新。');
    $('#edit-bio').focus();
  } catch (error) {
    serverErrors(bioForm, error.errors);
    $('#bio-error').textContent = error.message;
    $('#bio-error').hidden = false;
  } finally {
    submit.disabled = false;
  }
});

load();
