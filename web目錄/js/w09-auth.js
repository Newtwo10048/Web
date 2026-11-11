// W09: login page (Task 1), simulated login + token (Task 2) and the JWT lab.
import { authJson, authState, demoLogin, onAuthChange, providerLabel } from './auth.js';
import { fetchJson } from './trade-api.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { $, element, formatTime, logResult, probe } from './lab-tools.js';
import { askLogout } from './account-menu.js';

const LOGIN_ERRORS = {
  google_not_configured: '伺服器尚未設定 Google OAuth：請在 .env 填入 GOOGLE_CLIENT_ID 與 GOOGLE_CLIENT_SECRET 後重新啟動。',
  google_denied: '你在 Google 取消了授權，目前尚未登入。',
  state: '登入請求已失效或不是從本站發出（state 檢查失敗），請重新按「使用 Google 帳號登入」。',
  nonce: 'Google 回傳的身分資料沒有通過 nonce 檢查，請重新登入。',
  id_token: 'Google 回傳的身分資料沒有通過驗證（id_token），請重新登入。',
  email_unverified: '這個 Google 帳號的 Email 尚未驗證，因此無法登入。',
  google_exchange: '伺服器無法向 Google 換取登入結果，請稍後再試。',
  google_unreachable: '伺服器連不到 Google，請稍後再試。'
};

function decodeSegment(segment) {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function encodeSegment(value) {
  let binary = '';
  new TextEncoder().encode(JSON.stringify(value)).forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function setupAuthView({ notify }) {
  const form = $('#login-form');
  const tokenLog = $('#token-log');
  let config = null, token = '', expiryTimer;
  prepareForm(form);

  function message(text, error = false) {
    $('#login-message').textContent = text;
    $('#login-message').hidden = !text;
    $('#login-message').classList.toggle('error', error);
  }

  // OAuth callback lands on trading.html?login=google#auth or ?login_error=<reason>#auth.
  const params = new URLSearchParams(location.search);
  if (params.has('login') || params.has('login_error')) {
    const reason = params.get('login_error');
    if (reason) message(LOGIN_ERRORS[reason] || '登入失敗，請再試一次。', true);
    else { message('已使用 Google 帳號登入。'); notify('已使用 Google 帳號登入。'); }
    params.delete('login');
    params.delete('login_error');
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  }

  async function loadConfig() {
    if (config) return config;
    const link = $('#google-login');
    try {
      config = await fetchJson('api/auth/config');
    } catch (error) {
      $('#google-hint').textContent = `無法取得登入設定：${error.message}`;
      return null;
    }
    if (config.google_enabled) {
      link.href = 'api/auth/google/login';
      link.removeAttribute('aria-disabled');
      $('#google-hint').textContent = '會前往 Google 的登入頁。本站只取得顯示名稱、Email 與大頭貼，不會拿到你的 Google 密碼。';
    } else {
      link.removeAttribute('href');
      link.setAttribute('role', 'link');
      link.setAttribute('aria-disabled', 'true');
      $('#google-hint').textContent = '此伺服器尚未設定 Google OAuth：在專案根目錄的 .env 填入 GOOGLE_CLIENT_ID 與 GOOGLE_CLIENT_SECRET，再重新啟動伺服器。目前可先用下方示範登入。';
    }
    return config;
  }

  function renderSession(state) {
    const signedIn = state.status === 'signed-in';
    $('#login-box').hidden = signedIn;
    $('#session-box').hidden = !signedIn;
    $('#token-issue').disabled = !signedIn;
    $('#token-hint').textContent = signedIn ? '' : '請先登入。';
    if (!signedIn) return;
    const user = state.user;
    $('#session-name').textContent = user.name;
    const facts = [
      ['登入方式', providerLabel(user)],
      ['Email', user.email ? `${user.email}（Google 已驗證）` : '未保存：示範登入不保存你輸入的 Email'],
      ['角色', `${user.role}：可以使用會員功能，但不是管理員`],
      ['Session 到期', formatTime(user.session_expires_at)]
    ];
    $('#session-facts').replaceChildren(...facts.flatMap(([term, value]) => [element('dt', '', term), element('dd', '', value)]));
    $('#visible-cookies').textContent = document.cookie ? `"${document.cookie}"` : '""（空字串：Session Cookie 是 HttpOnly）';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type=submit]');
    if (submit.disabled) return;
    $('#login-error').hidden = true;
    if (!validateForm(form)) return;
    submit.disabled = true;
    submit.textContent = '登入中…';
    try {
      const user = await demoLogin($('#login-email').value, $('#login-password').value);
      form.reset();
      clearErrors(form);
      message('');
      notify(`已登入：${user.name}`);
    } catch (error) {
      serverErrors(form, error.errors);
      $('#login-error').textContent = error.message;
      $('#login-error').hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = '示範登入';
    }
  });

  $('#session-logout').addEventListener('click', askLogout);

  function renderToken() {
    const [header, payload, signature] = token.split('.');
    const output = $('#token-string');
    output.replaceChildren(element('span', 'jwt-header', header), document.createTextNode('.'),
      element('span', 'jwt-payload', payload), document.createTextNode('.'), element('span', 'jwt-signature', signature));
    const claims = decodeSegment(payload);
    $('#token-header').textContent = JSON.stringify(decodeSegment(header), null, 2);
    $('#token-payload').textContent = JSON.stringify(claims, null, 2);
    $('#token-output').hidden = false;
    clearInterval(expiryTimer);
    const tick = () => {
      const left = claims.exp - Math.floor(Date.now() / 1000);
      $('#token-expiry').textContent = left > 0
        ? ` 剩 ${Math.floor(left / 60)} 分 ${String(left % 60).padStart(2, '0')} 秒過期。`
        : ' 已過期：再呼叫 API 會得到 401。';
      if (left <= 0) clearInterval(expiryTimer);
    };
    tick();
    expiryTimer = setInterval(tick, 1000);
  }

  $('#token-issue').addEventListener('click', async () => {
    const button = $('#token-issue');
    button.disabled = true;
    try {
      const data = await authJson('api/auth/token', { method: 'POST' });
      token = data.token;
      renderToken();
      logResult(tokenLog, { request: 'POST api/auth/token', status: 200, message: '取得 JWT。登出後它仍會有效到過期為止，這就是 JWT 需要撤銷機制的原因。' });
    } catch (error) {
      logResult(tokenLog, { request: 'POST api/auth/token', status: error.status, message: error.message });
    } finally {
      button.disabled = authState().status !== 'signed-in';
    }
  });

  const tests = {
    valid: () => ['api/token-lab/profile', token],
    admin: () => ['api/token-lab/admin', token],
    tampered: () => {
      // Change the readable payload without the server's key: the signature no longer matches.
      const [header, payload, signature] = token.split('.');
      return ['api/token-lab/admin', `${header}.${encodeSegment({ ...decodeSegment(payload), role: 'admin' })}.${signature}`];
    },
    missing: () => ['api/token-lab/profile', '']
  };
  $('#token-output').addEventListener('click', async event => {
    const button = event.target.closest('[data-token-test]');
    if (!button || !token) return;
    const [path, bearer] = tests[button.dataset.tokenTest]();
    button.disabled = true;
    const result = await probe(path, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });
    button.disabled = false;
    const label = bearer ? `GET ${path}（Bearer ${button.dataset.tokenTest === 'tampered' ? '竄改過的 Token' : 'Token'}）` : `GET ${path}（沒有 Authorization）`;
    logResult(tokenLog, { request: label, status: result.status, message: result.data.message || result.data.detail || '' });
  });

  onAuthChange(renderSession);
  return {
    show() {
      loadConfig();
      renderSession(authState());
    }
  };
}
