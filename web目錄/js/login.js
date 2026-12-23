// 【說明】login.js：登入畫面（studio.html#auth），包含 Google 登入、示範登入。
// Sign-in view shared by Google OAuth and the demonstration login.
import { authState, demoLogin, onAuthChange, providerLabel, safeNext } from './auth.js';
import { fetchJson } from './api.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { $, element, formatTime } from './dom.js';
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

// Google sends the browser back to studio.html without our ?next=, so the page to return to waits here.
const NEXT_KEY = 'playground-login-next';

let form = null, config = null;
let page = null;  // { notify, showView } from studio.js

// Course practice: pretends to log in; the real login state does not change.
// 【說明】課程練習的模擬登入，只改畫面，不是真的登入。
function startSimulation() {
  $('#simulation-status').textContent = '模擬登入成功（本站實際登入狀態未變更）。';
  $('#simulation-token').textContent = `demo-token-${Date.now().toString(36)}`;
  $('#simulation-token-row').hidden = false;
  $('#simulate-login').disabled = true;
  $('#simulate-logout').hidden = false;
}

// 【說明】課程練習的模擬登出。
function endSimulation() {
  $('#simulation-token').textContent = '';
  $('#simulation-token-row').hidden = true;
  $('#simulation-status').textContent = '目前為模擬登出狀態。';
  $('#simulate-login').disabled = false;
  $('#simulate-logout').hidden = true;
}

// 【說明】取出「登入後要回到哪一頁」，取完就刪掉。
function storedNext(remove = true) {
  try {
    const value = sessionStorage.getItem(NEXT_KEY) || '';
    if (remove) sessionStorage.removeItem(NEXT_KEY);
    return value;
  } catch { return ''; }
}

// 【說明】去 Google 之前，先把要回去的頁面記在 SessionStorage。
function rememberNext() {
  const next = safeNext(new URLSearchParams(location.search).get('next') || '');
  try {
    if (next) sessionStorage.setItem(NEXT_KEY, next);
    else sessionStorage.removeItem(NEXT_KEY);
  } catch { /* storage may be unavailable; the member then lands in the studio */ }
}

// 登入後打開工作室: go back to the page that asked for the login, otherwise open 我的專案.
// 【說明】登入成功後：回到原本的頁面，沒有就打開「我的專案」。
function afterLogin() {
  const next = safeNext(new URLSearchParams(location.search).get('next') || '') || safeNext(storedNext());
  if (next) location.assign(next);
  else page.showView('my-projects');
}

// 【說明】在登入畫面顯示訊息。
function message(text, error = false) {
  $('#login-message').textContent = text;
  $('#login-message').hidden = !text;
  $('#login-message').classList.toggle('error', error);
}

// Google's callback returns to studio.html?login=google or ?login_error=…: show the result, then clean the URL.
// 【說明】從 Google 回來時，網址會帶結果（?login=google 或 ?login_error=原因）。顯示結果後把網址清乾淨。
function readLoginResult() {
  const params = new URLSearchParams(location.search);
  if (params.has('login') || params.has('login_error')) {
    const reason = params.get('login_error');
    if (reason) { message(LOGIN_ERRORS[reason] || '登入失敗，請再試一次。', true); storedNext(); }
    else if (params.get('login') === 'claimed') {
      message('已轉成 Google 帳號，示範身分做的東西都留下來了。'); page.notify('已轉成正式帳號，資料都保留了。'); queueMicrotask(afterLogin);
    } else { message('已使用 Google 帳號登入。'); page.notify('已使用 Google 帳號登入。'); queueMicrotask(afterLogin); }
    params.delete('login');
    params.delete('login_error');
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  }
}

// 【說明】問後端有沒有開放 Google 登入，決定按鈕能不能按。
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

// 【說明】登入後顯示目前的身分；沒登入就顯示登入表單。
function renderSession(state) {
  const signedIn = state.status === 'signed-in';
  $('#login-box').hidden = signedIn;
  $('#session-box').hidden = !signedIn;
  if (!signedIn) return;
  const user = state.user;
  $('#session-name').textContent = user.name;
  const facts = [
    ['登入方式', providerLabel(user)],
    ['Email', user.email ? `${user.email}（Google 已驗證）` : '未保存：示範登入不保存你輸入的 Email'],
    ['角色', `${user.role}：可以使用會員功能，但不是管理員`],
    ['Session 到期', formatTime(user.session_expires_at)]
  ];
  if (user.provider !== 'google') facts.push(['登出後', '這個示範身分和它建立的專案、作品都會刪除']);
  renderClaim(user);
  $('#session-facts').replaceChildren(...facts.flatMap(([term, value]) => [element('dt', '', term), element('dd', '', value)]));
}

// 需求 4: a demo identity can become a Google account and keep what it made.
// 【說明】示範帳號才會看到「轉成 Google 帳號」。
function renderClaim(user) {
  const claim = $('#claim-box');
  if (!claim) return;
  claim.hidden = user.provider === 'google';
  if (claim.hidden) return;
  void loadConfig().then(settings => {
    const enabled = !!settings?.google_enabled;
    $('#claim-link').toggleAttribute('aria-disabled', !enabled);
    if (enabled) $('#claim-link').href = 'api/auth/google/login?claim=1'; else $('#claim-link').removeAttribute('href');
    $('#claim-hint').textContent = enabled ? '如果這個 Google 帳號已經有自己的展示頁，會保留原本的展示頁設定。' : '這個伺服器還沒有設定 Google 登入，所以暫時無法轉換。';
  });
}

// 【說明】按「示範登入」：檢查表單、送出、成功後前往工作室。
async function submitLogin(event) {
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
    page.notify(`已登入：${user.name}`);
    afterLogin();
  } catch (error) {
    serverErrors(form, error.errors);
    $('#login-error').textContent = error.message;
    $('#login-error').hidden = false;
  } finally {
    submit.disabled = false;
    submit.textContent = '示範登入';
  }
}

// 【說明】由 studio.js 呼叫，裝上登入畫面的事件，並回傳 show() 給它使用。
export function setupLoginView(options) {
  page = options;
  form = $('#login-form');
  prepareForm(form);
  $('#simulate-login').addEventListener('click', startSimulation);
  $('#simulate-logout').addEventListener('click', endSimulation);
  readLoginResult();
  form.addEventListener('submit', submitLogin);
  $('#session-logout').addEventListener('click', askLogout);
  $('#google-login').addEventListener('click', rememberNext);
  onAuthChange(renderSession);
  return {
    show() {
      loadConfig();
      renderSession(authState());
    }
  };
}
