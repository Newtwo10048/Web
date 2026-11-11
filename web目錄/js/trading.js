import { tradeApi, findCards } from './trade-api.js';
import { setupCourse } from './course-progress.js';
import { prepareForm, validateForm, clearErrors, serverErrors } from './form-validation.js';
import { onAuthChange } from './auth.js';
import { setupAuthView } from './w09-auth.js';
import { setupMember } from './member.js';
import { setupCookieLab } from './w10-cookie-lab.js';

const $ = selector => document.querySelector(selector);
const FAVORITES_KEY = 'playground-trade-favorites';
let listings = [], view = 'market', selectedListing = null, catalogCards = [];
let marketLoading = false, marketError = '', requestBusy = false, publishBusy = false;
let marketPending = Promise.resolve();
let requestGeneration = 0, toastTimer;
let favorites = new Set();
let signedIn = false, authKey = 'unknown';

// One entry per view: which panel it shows and the breadcrumb label. Hash (#auth) makes views linkable.
const VIEWS = {
  market: { panel: '#market-panel', label: '交易市場' },
  favorites: { panel: '#market-panel', label: '我的收藏' },
  catalog: { panel: '#catalog-panel', label: '卡牌資料庫' },
  overview: { panel: '#overview-panel', label: '市場總覽' },
  requests: { panel: '#requests-panel', label: '我的申請' },
  registration: { panel: '#registration-panel', label: 'W08 表單驗證' },
  auth: { panel: '#auth-panel', label: 'W09 登入與 Token' },
  account: { panel: '#account-panel', label: '帳號與隱私' },
  'my-listings': { panel: '#my-listings-panel', label: '我的刊登' },
  cookies: { panel: '#cookie-panel', label: 'W10 Cookie 實驗室' }
};
const PANELS = [...new Set(Object.values(VIEWS).map(item => item.panel))];
const viewHooks = {};

// Never interpolate API/user strings into HTML. Keep all data as text nodes.
function element(tag, className = '', text = '') {
  const item = document.createElement(tag);
  if (className) item.className = className;
  item.textContent = text;
  return item;
}

function button(text, attribute, value, className = '') {
  const item = element('button', className, text);
  item.type = 'button';
  item.dataset[attribute] = value;
  return item;
}

function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3500);
}

function status(selector, message, error = false) {
  const target = $(selector);
  target.textContent = message;
  target.hidden = !message;
  target.classList.toggle('error', error);
}

function storageWarning() {
  status('#storage-warning', '此瀏覽器無法保存資料，收藏或示範身分可能在重新整理後消失。', true);
}

try {
  const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
  if (Array.isArray(saved)) favorites = new Set(saved.filter(id => typeof id === 'string'));
  localStorage.setItem('playground-trade-storage-check', '1');
  localStorage.removeItem('playground-trade-storage-check');
} catch { storageWarning(); }

function toggleFavorite(id) {
  if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites])); }
  catch { storageWarning(); }
  const focused = document.activeElement;
  const wasFavoriteButton = focused?.dataset.favorite === id;
  renderListings();
  // Rerender replaces buttons: restore focus when this card is still visible.
  if (wasFavoriteButton) {
    const replacement = [...document.querySelectorAll('[data-favorite]')].find(item => item.dataset.favorite === id);
    (replacement || $('#market-search')).focus();
  }
}

function setSidebar(open, restoreFocus = false) {
  $('#sidebar').classList.toggle('is-open', open);
  $('#sidebar-backdrop').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-label', open ? '關閉導覽' : '開啟導覽');
  if (open) $('#sidebar [data-view]').focus();
  else if (restoreFocus) $('#menu-toggle').focus();
}

function setView(next, refresh = true) {
  if (!VIEWS[next]) next = 'market';
  view = next;
  document.body.dataset.currentView = next;
  $('#view-label').textContent = VIEWS[next].label;
  document.querySelectorAll('#sidebar [data-view]').forEach(item => {
    if (item.dataset.view === next) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  PANELS.forEach(panel => { $(panel).hidden = panel !== VIEWS[next].panel; });
  // The hero introduces the marketplace only; other views start with their own heading.
  $('#hero').hidden = next !== 'market';
  $('#demo-notice').hidden = !['market', 'favorites', 'requests'].includes(next);
  if (next === 'overview' && refresh) refreshCourse();
  $('#market-title').textContent = next === 'favorites' ? '我的收藏清單' : '探索交易市場';
  setSidebar(false);
  if (location.hash !== `#${next}`) history.replaceState(null, '', `${location.pathname}${location.search}#${next}`);
  if (next === 'requests') loadRequests(); else renderListings();
  viewHooks[next]?.();
}

async function loadListings() {
  if (marketLoading) {
    // A publish may finish while an older GET is in flight. Fetch again afterwards.
    await marketPending;
    return loadListings();
  }
  marketLoading = true;
  marketError = '';
  $('#refresh-market').disabled = true;
  renderListings();
  marketPending = (async () => {
    try {
      const data = await tradeApi('listings');
      if (!Array.isArray(data?.items)) throw new Error('刊登資料格式有誤。');
      listings = data.items;
    } catch (error) { marketError = error.message; }
    finally {
      marketLoading = false;
      $('#refresh-market').disabled = false;
      renderListings();
    }
  })();
  return marketPending;
}

function amount(item) {
  return item.kind === 'exchange' ? '開放交換' : `NT$ ${item.price.toLocaleString('zh-TW')}`;
}

function renderListings() {
  const grid = $('#listing-grid');
  grid.replaceChildren();
  grid.setAttribute('aria-busy', String(marketLoading));
  $('#favorite-count').textContent = favorites.size;
  if (marketLoading || marketError) {
    status('#market-status', marketLoading ? '正在向伺服器取得刊登…' : marketError, !!marketError);
    $('#market-count').textContent = marketLoading ? '載入中…' : '載入失敗，請按重新載入';
    return;
  }
  status('#market-status', '');
  const query = $('#market-search').value.trim().toLowerCase();
  const kind = $('#kind-filter').value;
  const filtered = listings.filter(item => (view !== 'favorites' || favorites.has(item.id))
    && (kind === 'all' || item.kind === kind)
    && `${item.name} ${item.wanted} ${item.description}`.toLowerCase().includes(query));
  if ($('#sort-filter').value === 'price-low') {
    // Exchange has no monetary price, so keep it after priced listings.
    filtered.sort((a, b) => (a.kind === 'exchange' ? Infinity : a.price) - (b.kind === 'exchange' ? Infinity : b.price));
  }
  $('#market-count').textContent = `${filtered.length} 筆${view === 'favorites' ? '收藏' : '刊登'}`;
  if (!filtered.length) {
    grid.append(element('p', 'empty-state', view === 'favorites'
      ? '沒有符合條件的收藏。到交易市場按下 ♡，或調整搜尋條件。'
      : '沒有符合條件的卡牌，試試其他關鍵字或交易方式。'));
  }
  filtered.forEach((item, index) => {
    const card = element('article', 'listing-card');
    const preview = element('div', `card-preview tone-${index % 4}`);
    const mini = element('div', 'mini-card');
    mini.setAttribute('aria-hidden', 'true');
    mini.append(element('small', '', item.name), element('span', '', ['✧', '✳', '◇', '✦'][index % 4]), element('b', '', 'PLAYGROUND / MTG'));
    const favorite = button(favorites.has(item.id) ? '♥' : '♡', 'favorite', item.id, 'favorite-button');
    favorite.setAttribute('aria-pressed', String(favorites.has(item.id)));
    favorite.setAttribute('aria-label', `收藏 ${item.name}`);
    preview.append(mini, element('small', 'preview-note', '示意卡面 · 非實物照片'), favorite);
    const body = element('div', 'listing-body');
    const tags = element('div', 'card-tags');
    tags.append(element('span', `tag ${item.kind}`, item.kind === 'sale' ? '出售' : '交換'), element('span', 'tag', item.condition), element('span', 'tag', 'MAGIC'));
    const bottom = element('div', 'card-bottom');
    bottom.append(element('span', 'price', amount(item)), button('查看詳情 ↗', 'open', item.id));
    body.append(tags, element('h3', '', item.name), element('p', 'card-description', item.kind === 'exchange' ? `想交換：${item.wanted}` : item.description.slice(0, 60)), bottom, element('p', 'card-seller', `${item.is_mine ? '●' : '○'} ${item.seller}`));
    card.append(preview, body);
    grid.append(card);
  });
}

function openListing(id) {
  const item = listings.find(row => row.id === id);
  if (!item) return;
  selectedListing = item;
  $('#detail-title').textContent = item.name;
  $('#detail-info').replaceChildren(element('p', 'price', amount(item)), element('p', '', `Magic: The Gathering · ${item.condition} · ${item.seller}`), element('p', '', item.description));
  if (item.kind === 'exchange') $('#detail-info').append(element('p', '', `想交換：${item.wanted}`));
  $('#request-form').reset();
  clearErrors($('#request-form'));
  status('#request-error', '');
  $('#offer-label').hidden = item.kind !== 'exchange';
  $('#request-offer').required = item.kind === 'exchange';
  $('#request-offer').disabled = item.kind !== 'exchange';
  const submit = $('#request-form button[type=submit]');
  submit.disabled = item.is_mine;
  submit.textContent = item.is_mine ? '這是我的刊登' : '送出示範申請';
  $('#detail-dialog').showModal();
}

async function submitRequest(event) {
  event.preventDefault();
  if (requestBusy || !selectedListing || selectedListing.is_mine) return;
  if (!validateForm($('#request-form'))) return;
  requestBusy = true;
  const submit = $('#request-form button[type=submit]');
  submit.disabled = true;
  submit.textContent = '正在送出…';
  status('#request-error', '');
  try {
    await tradeApi('requests', { method: 'POST', body: {
      listing_id: selectedListing.id, offer: $('#request-offer').value.trim(), message: $('#request-message').value.trim()
    } });
    $('#detail-dialog').close();
    notify('示範申請已記錄，可到「我的申請」查看。');
  } catch (error) { serverErrors($('#request-form'), error.errors); status('#request-error', error.message, true); }
  finally { requestBusy = false; submit.disabled = false; submit.textContent = '送出示範申請'; }
}

async function loadRequests() {
  const generation = ++requestGeneration;
  const list = $('#request-list');
  list.replaceChildren();
  list.setAttribute('aria-busy', 'true');
  status('#requests-status', '正在載入此瀏覽器的申請…');
  try {
    const data = await tradeApi('requests');
    if (generation !== requestGeneration) return;
    if (!Array.isArray(data?.items)) throw new Error('申請資料格式有誤。');
    status('#requests-status', '');
    if (!data.items.length) list.append(element('p', 'empty-state', '尚未提出申請。先到交易市場找一張喜歡的卡。'));
    data.items.forEach(item => {
      const card = element('article', 'request-card');
      card.append(element('span', 'tag', item.status === 'pending' ? '已送出意向' : '已取消'), element('h3', '', item.name));
      if (item.offer) card.append(element('p', '', `提出交換：${item.offer}`));
      if (item.message) card.append(element('p', '', `留言：${item.message}`));
      if (item.status === 'pending') card.append(button('取消申請', 'cancel', item.id));
      const time = element('time', '', new Date(item.created_at).toLocaleString('zh-TW'));
      time.dateTime = item.created_at;
      card.append(time);
      list.append(card);
    });
  } catch (error) { if (generation === requestGeneration) status('#requests-status', error.message, true); }
  finally { if (generation === requestGeneration) list.setAttribute('aria-busy', 'false'); }
}

async function cancelRequest(target) {
  target.disabled = true;
  try {
    await tradeApi(`requests/${encodeURIComponent(target.dataset.cancel)}`, { method: 'DELETE' });
    await loadRequests();
    notify('示範申請已取消。');
  } catch (error) { status('#requests-status', error.message, true); target.disabled = false; }
}

function setListingKind() {
  const exchange = $('#listing-kind').value === 'exchange';
  $('#price-label').hidden = exchange;
  $('#wanted-label').hidden = !exchange;
  $('#listing-price').required = !exchange;
  $('#listing-wanted').required = exchange;
  $('#listing-price').disabled = exchange;
  $('#listing-wanted').disabled = !exchange;
}

function openPublish(name = '') {
  $('#listing-form').reset();
  clearErrors($('#listing-form'));
  $('#listing-name').value = name;
  setListingKind();
  status('#listing-error', '');
  $('#listing-dialog').showModal();
}

async function publishListing(event) {
  event.preventDefault();
  if (publishBusy) return;
  if (!validateForm($('#listing-form'))) return;
  publishBusy = true;
  const submit = $('#listing-form button[type=submit]');
  submit.disabled = true;
  submit.textContent = '正在刊登…';
  status('#listing-error', '');
  const kind = $('#listing-kind').value;
  try {
    await tradeApi('listings', { method: 'POST', body: {
      name: $('#listing-name').value.trim(), condition: $('#listing-condition').value, kind,
      price: kind === 'sale' ? Number($('#listing-price').value) : 0,
      wanted: $('#listing-wanted').value.trim(), description: $('#listing-description').value.trim()
    } });
    $('#listing-dialog').close();
    $('#market-search').value = '';
    $('#kind-filter').value = 'all';
    $('#sort-filter').value = 'new';
    const stay = view === 'my-listings';
    if (!stay) setView('market');
    await loadListings();
    refreshCourse();
    if (signedIn) member.refreshMenu();
    if (stay) member.showMyListings();
    notify(signedIn ? '刊登已發布，可在「我的刊登」查看。' : '示範刊登已發布。');
  } catch (error) { serverErrors($('#listing-form'), error.errors); status('#listing-error', error.message, true); }
  finally { publishBusy = false; submit.disabled = false; submit.textContent = '發布示範刊登'; }
}

function safeUrl(value, host) {
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === host ? url.href : ''; }
  catch { return ''; }
}

function renderCatalog(items) {
  const results = $('#catalog-results');
  results.replaceChildren();
  items.forEach((item, index) => {
    const card = element('article', 'catalog-card');
    const imageUrl = safeUrl(item.image_uris?.normal || item.card_faces?.[0]?.image_uris?.normal, 'cards.scryfall.io');
    if (imageUrl) {
      const image = element('img');
      image.src = imageUrl; image.alt = item.name; image.loading = 'lazy';
      image.addEventListener('error', () => image.replaceWith(element('p', '', '卡圖暫時無法載入')));
      card.append(image);
    }
    card.append(element('h3', '', item.name), element('p', '', item.type_line || '卡牌'), element('p', '', item.set_name || ''));
    const sourceUrl = safeUrl(item.scryfall_uri, 'scryfall.com');
    if (sourceUrl) {
      const link = element('a', '', '查看 Scryfall 原始資料 ↗');
      link.href = sourceUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; card.append(link);
    }
    card.append(button('用此卡名刊登 ＋', 'import', String(index)));
    results.append(card);
  });
}

async function searchCatalog(event) {
  event.preventDefault();
  const submit = $('#catalog-form button');
  if (submit.disabled) return;
  const query = $('#catalog-query').value.trim();
  if (query.length < 2) return status('#catalog-status', '請至少輸入兩個字元。', true);
  submit.disabled = true;
  submit.textContent = '查詢中…';
  $('#catalog-results').setAttribute('aria-busy', 'true');
  catalogCards = [];
  renderCatalog([]);
  status('#catalog-status', '正在向 Scryfall 查詢卡牌…');
  const started = Date.now();
  try {
    const data = await findCards(query);
    catalogCards = data.items;
    renderCatalog(data.items);
    status('#catalog-status', data.items.length ? `找到 ${data.total} 筆資料，目前顯示前 ${data.items.length} 筆。卡牌資料不代表有人出售。` : '沒有找到卡牌，請確認英文卡名或換一個關鍵字。');
  } catch (error) { status('#catalog-status', error.message, true); }
  finally {
    // Single-flight manual searches, at least 300 ms apart; no automatic retries.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 300 - (Date.now() - started))));
    submit.disabled = false; submit.textContent = '查詢卡牌';
    $('#catalog-results').setAttribute('aria-busy', 'false');
  }
}

// W05 practice: toggle a detail panel — visual state (hidden) and accessibility state (aria-expanded).
function toggleDetail(button) {
  const panel = document.getElementById(button.dataset.toggle);
  const open = button.getAttribute('aria-expanded') !== 'true';
  panel.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

// W05 practice: navigation hover preview (mouse or keyboard focus).
function showNavigationPreview(item) {
  $('#nav-preview').textContent = item?.dataset.preview || '';
}

// W05 event delegation keeps dynamically rendered card buttons working.
document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.view) setView(target.dataset.view);
  else if (target.dataset.toggle) toggleDetail(target);
  else if (target.dataset.favorite) toggleFavorite(target.dataset.favorite);
  else if (target.dataset.open) openListing(target.dataset.open);
  else if (target.hasAttribute('data-publish')) openPublish();
  else if (target.hasAttribute('data-import')) openPublish(catalogCards[Number(target.dataset.import)]?.name || '');
  else if (target.dataset.cancel) cancelRequest(target);
  else if (target.dataset.close && !requestBusy && !publishBusy) document.getElementById(target.dataset.close).close();
});
$('#market-search').addEventListener('input', renderListings);
$('#kind-filter').addEventListener('change', renderListings);
$('#sort-filter').addEventListener('change', renderListings);
$('#refresh-market').addEventListener('click', loadListings);
$('#refresh-requests').addEventListener('click', loadRequests);
$('#request-form').addEventListener('submit', submitRequest);
$('#listing-form').addEventListener('submit', publishListing);
$('#listing-kind').addEventListener('change', setListingKind);
$('#catalog-form').addEventListener('submit', searchCatalog);
$('#menu-toggle').addEventListener('click', () => setSidebar($('#menu-toggle').getAttribute('aria-expanded') !== 'true', true));
$('#sidebar-backdrop').addEventListener('click', () => setSidebar(false, true));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#sidebar').classList.contains('is-open')) setSidebar(false, true);
});
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.addEventListener('cancel', event => { if (requestBusy || publishBusy) event.preventDefault(); });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog || requestBusy || publishBusy) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
});
matchMedia('(min-width: 960px)').addEventListener('change', () => setSidebar(false));
$('#sidebar').addEventListener('mouseover', event => showNavigationPreview(event.target.closest('[data-preview]')));
$('#sidebar').addEventListener('mouseleave', () => showNavigationPreview(null));
$('#sidebar').addEventListener('focusin', event => showNavigationPreview(event.target.closest('[data-preview]')));
window.addEventListener('hashchange', () => {
  const next = location.hash.slice(1);
  if (VIEWS[next] && next !== view) setView(next);
});
prepareForm($('#listing-form'));
prepareForm($('#request-form'));
const refreshCourse = setupCourse(setView);
const authView = setupAuthView({ notify });
const member = setupMember({ notify, currentView: () => view });
const cookieLab = setupCookieLab({ notify });
viewHooks.auth = authView.show;
viewHooks.account = member.showAccount;
viewHooks['my-listings'] = member.showMyListings;
viewHooks.cookies = cookieLab.show;

// W09: with a login session the trade API uses the account instead of this browser's demo identity.
onAuthChange(state => {
  signedIn = state.status === 'signed-in';
  $('#owner-hint').textContent = signedIn ? '帳號' : '此瀏覽器';
  $('#requests-description').textContent = signedIn
    ? '這裡顯示你的帳號提出的申請；登出後會改回顯示此瀏覽器的示範申請。'
    : '這裡只顯示此瀏覽器提出的申請。清除瀏覽器資料後無法找回；登入後會改為顯示帳號的申請。';
  $('#listing-owner-hint').textContent = signedIn
    ? `遊戲：Magic: The Gathering。刊登會屬於帳號「${state.user.name}」，並出現在共用的示範市場。`
    : '遊戲：Magic: The Gathering。刊登內容會出現在共用的示範市場。';
  const key = signedIn ? `in:${state.user.created_at}` : state.status;
  if (authKey !== 'unknown' && key !== authKey) {
    // Ownership ("我的示範刊登", 我的申請) changes with the identity, so reload what depends on it.
    loadListings();
    if (view === 'requests') loadRequests();
  }
  authKey = key;
});

const initialView = location.hash.slice(1);
setView(VIEWS[initialView] ? initialView : 'market', false);
loadListings();
