// Designer showcase (展示頁): a public, read-only page, like a channel page.
// showcase.html?u=<public id> shows one designer; showcase.html?u=me opens your own (login required).
// The API only sends what the owner published; everything is inserted as text, never as HTML.
import { authJson, authState, loginHref, refreshAuth } from './auth.js';
import { fetchJson } from './api.js';
import { $, element } from './dom.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { GENRES } from './projects.js';
import { stageLabel } from './phases.js';
import { statsText } from './designers.js';
import './site-nav.js';
import { renderLog } from './log-media.js';

// The track shows the three phases and 「已發佈」 at the end (js/phases.js).
const TRACK = ['idea', 'prototype', 'production', 'done'];
const TABS = ['overview', 'projects', 'works'];
const ID_PATTERN = /^@?[a-z0-9_-]{2,32}$/;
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

// The phases as a progress track: finished, current and later ones.
function stageTrack(stage, genre) {
  const list = element('ol', 'stage-track');
  list.setAttribute('aria-label', `專案進度：目前在「${stageLabel(stage, genre)}」`);
  const current = TRACK.indexOf(stage === 'playtest' ? 'prototype' : stage);
  TRACK.forEach((key, index) => {
    const item = element('li', index < current ? 'is-done' : index === current ? 'is-current' : '', stageLabel(key, genre));
    if (index === current) item.setAttribute('aria-current', 'step');
    list.append(item);
  });
  return list;
}

// When the project started and when it changed stage (dates only; the owner's reasons stay private).
function timeline(points = [], genre = '') {
  const list = element('ol', 'stage-timeline');
  list.setAttribute('aria-label', '階段紀錄');
  for (const point of points) {
    const time = element('time', '', dateText(point.at));
    time.dateTime = point.at;
    const item = element('li');
    item.append(element('b', '', stageLabel(point.stage, genre)), time);
    list.append(item);
  }
  return list;
}

// 開發日誌 (需求 112): the owner's public updates, newest first; the first three are open.
function devlogList(logs) {
  const box = element('details', 'showcase-devlog');
  box.open = true;
  box.append(element('summary', '', `開發日誌 · ${logs.length} 篇`));
  logs.forEach((log, index) => {
    const entry = element('details', 'devlog-entry');
    entry.open = index < 3;
    const summary = element('summary');
    const time = element('time', '', dateText(log.created_at));
    time.dateTime = log.created_at;
    summary.append(element('b', '', log.title), time, element('span', 'tag', stageLabel(log.stage)));
    entry.append(summary);
    if (log.text) {
      const content = element('div', 'devlog-body');
      content.append(renderLog(log.text, log.images));
      entry.append(content);
    }
    box.append(entry);
  });
  return box;
}

// 需求 109: players, time, age, platform and the designer's own tags.
function facts(project) {
  const parts = [];
  if (project.players_min || project.players_max) {
    const [low, high] = [project.players_min, project.players_max];
    parts.push(low && high && low !== high ? `${low}–${high} 人` : `${low || high} 人`);
  }
  if (project.play_minutes) parts.push(`${project.play_minutes} 分鐘`);
  if (project.age_min) parts.push(`${project.age_min} 歲以上`);
  if (project.platform) parts.push(project.platform);
  const list = element('p', 'showcase-facts');
  parts.forEach(part => list.append(element('span', 'fact', part)));
  (project.tags || []).forEach(tag => list.append(element('span', 'tag custom-tag', `#${tag}`)));
  return list;
}

function picture(src, alt, className) {
  const image = element('img', className);
  image.src = src;
  image.alt = alt;
  image.loading = 'lazy';
  return image;
}

// 需求 108、110、111: screenshots, rule books to download, the public cards, and what players said.
function projectExtras(project) {
  const box = element('div', 'showcase-extras');
  if (project.gallery?.length) {
    const gallery = element('div', 'showcase-gallery');
    gallery.setAttribute('aria-label', '截圖與美術');
    project.gallery.forEach(item => {
      const anchor = link('', item.url, 'gallery-item');
      anchor.target = '_blank';
      anchor.rel = 'noopener';
      anchor.append(picture(item.url, item.note || item.name, ''));
      gallery.append(anchor);
    });
    box.append(gallery);
  }
  if (project.cards?.length) {
    const cards = element('details', 'showcase-cards');
    cards.append(element('summary', '', `卡牌藝廊 · ${project.cards.length} 張`));
    const grid = element('div', 'card-gallery');
    project.cards.forEach(card => {
      const face = element('article', 'card-face');
      const head = element('header');
      head.append(element('span', 'card-cost', String(card.cost)), element('b', '', card.name));
      face.append(head, element('span', 'card-symbol', card.symbol), element('small', '', card.type));
      if (card.effect) face.append(element('p', '', card.effect));
      if (card.attributes?.length) face.append(element('p', 'card-attrs', card.attributes.map(item => `${item.name} ${item.value}`.trim()).join(' · ')));
      grid.append(face);
    });
    cards.append(grid);
    box.append(cards);
  }
  if (project.downloads?.length) {
    const list = element('ul', 'showcase-downloads');
    project.downloads.forEach(item => {
      const anchor = link(`↓ ${item.name}`, item.url);
      anchor.setAttribute('download', '');
      const row = element('li');
      row.append(anchor, element('small', '', ` ${(item.size / 1024 / 1024).toFixed(1)} MB${item.note ? ` · ${item.note}` : ''}`));
      list.append(row);
    });
    box.append(element('h4', '', '下載'), list);
  }
  if (project.feedback?.length) {
    const said = element('div', 'showcase-feedback');
    const stats = project.feedback_stats || {};
    said.append(element('h4', '', `玩家怎麼說${stats.average ? ` · 平均 ${stats.average} ★` : ''}`));
    project.feedback.forEach(item => {
      const quote = element('blockquote');
      quote.append(element('p', '', item.message || item.liked));
      quote.append(element('cite', '', `${item.name || '匿名玩家'}${item.rating ? ` · ${'★'.repeat(item.rating)}` : ''}`));
      said.append(quote);
    });
    box.append(said);
  }
  if (project.feedback_ref) {
    const actions = element('div', 'button-row');
    actions.append(link('想試玩', `feedback.html?p=${encodeURIComponent(project.feedback_ref)}&playtest=1`, 'project-workspace-link'),
      link('給設計者回饋', `feedback.html?p=${encodeURIComponent(project.feedback_ref)}`, 'button-link'));
    box.append(actions);
  }
  return box;
}

function projectCard(project, featured = false) {
  const article = element('article', featured ? 'showcase-project is-featured' : 'showcase-project');
  if (project.cover) article.append(picture(project.cover, `「${project.name}」封面`, 'showcase-cover'));
  const summary = element('div', 'showcase-project-summary');
  const tags = element('div', 'card-tags');
  tags.append(element('span', `tag genre-${project.genre}`, GENRES[project.genre] || project.genre),
    element('span', 'tag', `目前：${stageLabel(project.stage, project.genre)}`));
  summary.append(tags, element('h3', '', project.name));
  if (project.tagline) summary.append(element('p', 'showcase-tagline', project.tagline));
  const details = facts(project);
  if (details.childElementCount) summary.append(details);
  summary.append(stageTrack(project.stage, project.genre), timeline(project.timeline, project.genre),
    element('p', 'showcase-meta', `最後更新 ${dateText(project.updated_at)}`));
  article.append(summary);
  const supplementary = element('div', 'showcase-project-detail');
  const extras = projectExtras(project);
  if (extras.childElementCount) supplementary.append(extras);
  if (project.devlogs?.length) supplementary.append(devlogList(project.devlogs));
  if (data.is_owner && project.id) supplementary.append(link('開啟工作區', `project.html?id=${encodeURIComponent(project.id)}`, 'showcase-owner-link'));
  if (supplementary.childElementCount) article.append(supplementary);
  return article;
}

// Works carry their project's name when that project is public (the old games A/B/C are gone).
function workTags(kind, project) {
  const tags = element('div', 'card-tags');
  tags.append(element('span', 'tag', kind));
  if (project) tags.append(element('span', 'tag', project));
  return tags;
}

function deckCard(deck) {
  const article = element('article', 'showcase-work');
  article.append(workTags('牌組', deck.project), element('h3', '', deck.name),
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
    element('p', 'showcase-meta', `卡牌${card.project ? ` · ${card.project}` : ''} · ${card.type} · 費用 ${card.cost}`));
  article.append(glyph, body);
  return article;
}

function canvasItem(canvas) {
  const article = element('article', 'showcase-work');
  article.append(workTags('靈感畫布', canvas.project), element('h3', '', canvas.name),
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
  if (featured) {
    const block = section('精選專案', [projectCard(featured, true)], null, true);
    block.classList.add('overview-featured');
    parts.push(block);
  }
  if (others.length) {
    const block = section('其他公開專案', others.slice(0, 3).map(project => projectCard(project)),
      others.length > 3 ? { tab: 'projects', label: `看全部 ${data.projects.length} 個專案` } : null);
    block.classList.add('overview-projects');
    parts.push(block);
  }
  if (works.length) {
    const block = section('最新作品', works.slice(0, 6).map(({ kind, item }) => RENDER_WORK[kind](item)),
      works.length > 6 ? { tab: 'works', label: `看全部 ${works.length} 件作品` } : null);
    block.classList.add('overview-works');
    parts.push(block);
  }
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
  const banner = $('#showcase-banner');
  const coverProject = data.projects.find(project => project.cover);
  banner.replaceChildren();
  banner.hidden = !coverProject;
  if (coverProject) banner.append(picture(coverProject.cover, `「${coverProject.name}」封面`, 'showcase-banner-image'));
  $('#showcase-stats').textContent = statsText(data.stats);
  const bio = $('#designer-bio');
  bio.textContent = data.bio || (data.is_owner ? '還沒有自我介紹。按「編輯自我介紹」寫一兩句話介紹自己。' : '');
  bio.classList.toggle('is-empty', !data.bio);
  bio.hidden = !data.bio && !data.is_owner;
  $('#owner-actions').hidden = !data.is_owner;
  document.querySelectorAll('[data-global-destination]').forEach(item => {
    if (item.dataset.globalDestination === (data.is_owner ? 'my-showcase' : 'designers')) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  $('#count-projects').textContent = String(data.stats.projects);
  $('#count-works').textContent = String(data.stats.decks + data.stats.cards + data.stats.canvases);
  const notes = [];
  if (data.is_owner) {
    notes.push(`這是你的展示頁，只顯示你設為公開的專案與作品。分享連結：${shareUrl()}`);
    if (!Object.values(data.stats).some(Boolean)) notes.push('目前沒有公開內容，其他人打開連結會看到「找不到這個展示頁」。');
    if (!data.listed) notes.push('示範身分的展示頁不會列入專案總覽與設計者列表，登出後會一起刪除。');
  }
  $('#owner-notice').textContent = notes.join('\n');
  $('#owner-notice').hidden = !notes.length;
}

// 需求 113, 116: the address to share (the chosen @handle when there is one).
function shareUrl() {
  return `${location.origin}${location.pathname}?u=${data.handle ? `@${data.handle}` : encodeURIComponent(data.public_id)}`;
}

$('#copy-share').addEventListener('click', async () => {
  if (!data) return;
  try {
    await navigator.clipboard.writeText(shareUrl());
    notify('分享連結已複製。');
  } catch {
    prompt('複製這個連結：', shareUrl());
  }
});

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
  $('#showcase-handle').value = data?.handle || '';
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
    data = await authJson('api/showcases/me', { method: 'PATCH',
      body: { bio: $('#showcase-bio').value, handle: $('#showcase-handle').value.trim().toLowerCase() } });
    history.replaceState(null, '', `${location.pathname}?u=${encodeURIComponent(data.handle ? `@${data.handle}` : data.public_id)}${location.hash}`);
    bioForm.hidden = true;
    render();
    notify('自我介紹與網址已更新。');
    $('#edit-bio').focus();
  } catch (error) {
    serverErrors(bioForm, error.errors);
    $('#bio-error').textContent = error.message;
    $('#bio-error').hidden = false;
  } finally {
    submit.disabled = false;
  }
});

function setSidebar(open, restore = false) {
  $('#sidebar').classList.toggle('is-open', open);
  $('#sidebar-backdrop').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-label', open ? '關閉導覽' : '開啟導覽');
  if (open) ($('#sidebar [aria-current="page"]') || $('#sidebar a')).focus();
  else if (restore) $('#menu-toggle').focus();
}
$('#menu-toggle').addEventListener('click', () => setSidebar($('#menu-toggle').getAttribute('aria-expanded') !== 'true', true));
$('#sidebar-backdrop').addEventListener('click', () => setSidebar(false, true));
document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('#sidebar').classList.contains('is-open')) setSidebar(false, true); });
matchMedia('(min-width: 960px)').addEventListener('change', () => setSidebar(false));
load();
