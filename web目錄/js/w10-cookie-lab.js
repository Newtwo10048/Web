// W10: Cookie vs. LocalStorage vs. SessionStorage (Task 1), Set-Cookie test API (Task 2),
// cookie policy for a shared reverse-proxy host (Task 3) and CSRF checks (Task 4).
import { onAuthChange } from './auth.js';
import { csrfHeaders, fetchJson } from './trade-api.js';
import { prepareForm, validateForm } from './form-validation.js';
import { $, element, logResult, probe } from './lab-tools.js';

const STORAGE_KEY = 'playground-w10-nickname';
const COOKIE_PREFIX = 's112321008_playground';
const NICKNAME_COOKIE = `${COOKIE_PREFIX}_nickname`;
const LAB_COOKIE = `${COOKIE_PREFIX}_lab`;
// The app's public folder, e.g. "/" locally or "/s112321008/" behind the course reverse proxy.
const BASE_PATH = new URL('.', document.baseURI).pathname;
const SECURE = location.protocol === 'https:' ? '; Secure' : '';

function read(storage) {
  try { return storage.getItem(STORAGE_KEY); } catch { return null; }
}

function write(storage, value) {
  try {
    if (value === null) storage.removeItem(STORAGE_KEY); else storage.setItem(STORAGE_KEY, value);
    return true;
  } catch { return false; }
}

function cookieNames() {
  return document.cookie ? document.cookie.split('; ').map(part => part.split('=')[0]) : [];
}

function readCookie() {
  const prefix = `${NICKNAME_COOKIE}=`;
  const part = document.cookie.split('; ').find(item => item.startsWith(prefix));
  if (!part) return null;
  try { return decodeURIComponent(part.slice(prefix.length)); } catch { return null; }
}

function writeCookie(value) {
  // Same name, Path and attributes when deleting; otherwise the browser keeps the old cookie.
  document.cookie = value === null
    ? `${NICKNAME_COOKIE}=; Path=${BASE_PATH}; Max-Age=0; SameSite=Lax${SECURE}`
    : `${NICKNAME_COOKIE}=${encodeURIComponent(value)}; Path=${BASE_PATH}; Max-Age=604800; SameSite=Lax${SECURE}`;
}

export function setupCookieLab({ notify }) {
  const form = $('#storage-form');
  const cookieLog = $('#cookie-log');
  const csrfLog = $('#csrf-log');
  let policyLoaded = false;
  prepareForm(form);

  function renderRows() {
    const rows = [
      ['LocalStorage', read(localStorage), '保留', '保留（同網站共用）', '不會', '可以'],
      ['SessionStorage', read(sessionStorage), '保留（同一分頁）', '新分頁是空的', '不會', '可以'],
      ['Cookie', readCookie(), '保留到 Max-Age', '保留', '會：符合 Path 的請求都附上', '可以（沒有 HttpOnly）']
    ];
    $('#storage-rows').replaceChildren(...rows.map(([name, value, ...facts]) => {
      const row = element('tr');
      const head = element('th', '', name);
      head.scope = 'row';
      row.append(head, element('td', value === null ? 'empty-value' : 'stored-value', value === null ? '（空）' : value),
        ...facts.map(text => element('td', '', text)));
      return row;
    }));
  }

  function flash(button, text) {
    // W05 practice: an interaction can change the button's own text as feedback.
    const original = button.dataset.label || button.textContent;
    button.dataset.label = original;
    button.textContent = text;
    clearTimeout(button.flashTimer);
    button.flashTimer = setTimeout(() => { button.textContent = original; }, 1500);
  }

  function store(kind, button) {
    if (kind === 'clear') {
      write(localStorage, null);
      write(sessionStorage, null);
      writeCookie(null);
      renderRows();
      flash(button, '已清除');
      return;
    }
    if (!validateForm(form)) return;
    const value = $('#storage-nickname').value;
    const saved = kind === 'cookie' ? (writeCookie(value), readCookie() === value)
      : write(kind === 'local' ? localStorage : sessionStorage, value);
    renderRows();
    if (saved) flash(button, '已存入');
    else notify('這個瀏覽器不允許寫入此儲存方式（可能是隱私設定或無痕限制）。');
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    store('local', form.querySelector('[data-store="local"]'));
  });
  form.addEventListener('click', event => {
    const button = event.target.closest('button[data-store]');
    if (button && button.type === 'button') store(button.dataset.store, button);
  });
  $('#storage-reload').addEventListener('click', () => location.reload());

  async function echo() {
    const result = await probe('api/cookie-lab/echo');
    if (!result.ok) return { result, text: result.data.detail || '無法取得伺服器結果。' };
    const names = result.data.cookies.map(item => item.value !== undefined
      ? `${item.name}（值「${item.value}」）` : `${item.name}（${item.kind}，長度 ${item.length}，開頭 ${item.preview}）`);
    return { result, text: names.length ? `伺服器收到：${names.join('、')}` : '伺服器沒有收到本站的 Cookie。' };
  }

  $('#storage-echo').addEventListener('click', async () => {
    const { result, text } = await echo();
    const target = $('#storage-echo-result');
    target.hidden = false;
    target.classList.toggle('error', !result.ok);
    target.textContent = result.ok ? `${text}。LocalStorage 與 SessionStorage 的暱稱不會出現在 Request 裡。` : text;
  });

  const actions = {
    async set() {
      const result = await probe('api/cookie-lab/cookie', { method: 'POST' });
      if (result.ok) {
        $('#set-cookie-output').hidden = false;
        $('#set-cookie-output').textContent = `Set-Cookie: ${result.data.set_cookie}`;
      }
      return { request: 'POST api/cookie-lab/cookie', result, message: result.ok ? '伺服器回傳 Set-Cookie，瀏覽器已保存（值只顯示開頭）。' : result.data.detail };
    },
    async read() {
      const names = cookieNames();
      const ours = names.filter(name => name.startsWith(`${COOKIE_PREFIX}_`));
      const others = names.length - ours.length;
      const hidden = !names.includes(LAB_COOKIE);
      return { request: 'document.cookie', result: { status: 200 }, message: `JavaScript 讀到本站 ${ours.length} 個 Cookie${ours.length ? `：${ours.join('、')}` : ''}${others ? `，另有 ${others} 個同主機其他網站的 Cookie` : ''}。${hidden ? `${LAB_COOKIE} 與登入 Cookie 都不在其中，因為它們是 HttpOnly。` : ''}` };
    },
    async echo() {
      const { result, text } = await echo();
      return { request: 'GET api/cookie-lab/echo', result, message: result.ok && result.data.lab_cookie_received ? `${text}。HttpOnly Cookie 仍會送到伺服器。` : text };
    },
    async delete() {
      const result = await probe('api/cookie-lab/cookie', { method: 'DELETE' });
      $('#set-cookie-output').hidden = true;
      return { request: 'DELETE api/cookie-lab/cookie', result, message: result.ok ? '伺服器回傳 Max-Age=0，以相同名稱與 Path 刪除測試 Cookie。' : result.data.detail };
    }
  };
  $('#server-cookie-title').parentElement.addEventListener('click', async event => {
    const button = event.target.closest('[data-cookie-lab]');
    if (!button) return;
    button.disabled = true;
    const { request, result, message } = await actions[button.dataset.cookieLab]();
    button.disabled = false;
    logResult(cookieLog, { request, status: result.status, message });
  });

  $('#csrf-title').parentElement.addEventListener('click', async event => {
    const button = event.target.closest('[data-csrf-test]');
    if (!button) return;
    const withToken = button.dataset.csrfTest === 'valid';
    button.disabled = true;
    const result = await probe('api/auth/csrf-check', { method: 'POST', headers: withToken ? csrfHeaders() : {} });
    button.disabled = false;
    const explain = { 401: '沒有登入 Session，伺服器先回 401。', 403: '有 Session Cookie 但沒有正確的 X-CSRF-Token，被擋下。', 200: '同源頁面讀得到 CSRF Token，檢查通過。' };
    logResult(csrfLog, { request: `POST api/auth/csrf-check（${withToken ? '有' : '沒有'} X-CSRF-Token）`, status: result.status, message: explain[result.status] || result.data.detail || '' });
  });

  async function loadPolicy() {
    if (policyLoaded) return;
    try {
      const { session_cookie: cookie } = await fetchJson('api/auth/config');
      policyLoaded = true;
      const facts = [['名稱', cookie.name], ['Path', cookie.path], ['Domain', '不設定（Host-only）'], ['HttpOnly', cookie.http_only ? '是' : '否'],
        ['Secure', cookie.secure ? '是' : '否'], ['SameSite', cookie.same_site], ['Max-Age', `${cookie.max_age} 秒（${cookie.max_age / 3600} 小時）`]];
      $('#cookie-policy').replaceChildren(...facts.flatMap(([term, value]) => [element('dt', '', term), element('dd', '', value)]));
      const warning = $('#cookie-path-warning');
      if (!BASE_PATH.startsWith(cookie.path)) {
        warning.textContent = `Cookie Path（${cookie.path}）不包含目前網址的路徑（${BASE_PATH}），瀏覽器不會送出登入 Cookie。請在 .env 設定 PLAYGROUND_PUBLIC_URL。`;
        warning.hidden = false;
      } else if (cookie.path === '/' && BASE_PATH !== '/') {
        warning.textContent = `目前 Cookie Path 是 /，同一主機上的其他網站也會收到登入 Cookie。部署到 ${BASE_PATH} 時，請在 .env 設定 PLAYGROUND_PUBLIC_URL。`;
        warning.hidden = false;
      }
    } catch (error) {
      $('#cookie-policy').replaceChildren(element('dd', '', `無法取得設定：${error.message}`));
    }
  }

  onAuthChange(state => {
    $('#csrf-hint').textContent = state.status === 'signed-in' ? '已登入：可以比較兩種請求的結果。' : '尚未登入：兩個按鈕都會得到 401，先到「W09 登入與 Token」登入。';
  });
  renderRows();
  return {
    show() {
      renderRows();
      loadPolicy();
    }
  };
}
