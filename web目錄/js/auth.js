// 【說明】前端的登入狀態：記住「現在是誰」，並提供登入、登出、送請求的函式。
// import { … } from：從 api.js 拿需要的函式。
// The page's view of the login session.
// The session ID itself stays in an HttpOnly cookie that JavaScript cannot read; the browser
// attaches it to same-origin requests, and api/auth/me tells the page who is signed in.
import { ApiError, fetchJson, setCsrfToken, csrfHeaders } from './api.js';

// state 記住目前狀態：unknown（還不知道）、signed-in（已登入）、anonymous（訪客）。
let state = { status: 'unknown', user: null };
let pending = null;
const listeners = new Set();

// 【說明】登入狀態改變時：更新 state、記住 CSRF Token、通知所有正在等的畫面。
function emit(next) {
  state = next;
  setCsrfToken(next.user?.csrf_token || '');
  listeners.forEach(listener => listener(state));
}

// 【說明】給其他檔案讀取目前的登入狀態。
export function authState() {
  return state;
}

// 【說明】別的檔案用它登記：「登入狀態改變時，請執行我這個函式」。
export function onAuthChange(listener) {
  listeners.add(listener);
  if (state.status !== 'unknown') listener(state);
  return () => listeners.delete(listener);
}

// 【說明】問後端「我是誰」（GET api/auth/me）。
export function refreshAuth() {
  // 已經在問了就共用同一個結果，不重複送請求。
  if (pending) return pending;
  // (async () => { … })()：建立一個非同步函式，並且馬上執行。
  pending = (async () => {
    try {
      const user = await fetchJson('api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      emit({ status: 'signed-in', user });
    } catch (error) {
      emit(error.status === 401 ? { status: 'anonymous', user: null } : { status: 'error', user: null, error });
    } finally {
      pending = null;
    }
    return state;
  })();
  return pending;
}

// Same-origin JSON request for auth/member APIs. Writes carry an X-CSRF-Token.
// 【說明】需要登入的請求都用這個。它在 fetchJson 外面多加了 CSRF Token。
// ({ method = 'GET', body, … } = {}) 是解構：從傳入的物件取出這幾個值，沒給就用預設值。
export async function authJson(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  // credentials: 'same-origin'：請求送到自己的網站時，帶上 Cookie。
  // ...(條件 ? {} : 物件)：條件式地把內容展開進來。GET 不加 Token，其他都加。
  // JSON.stringify：把 JS 物件轉成 JSON 文字，才能送出去。
  const options = {
    method, credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(method === 'GET' ? {} : csrfHeaders()),
      ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {})
  };
  try {
    return await fetchJson(path, options);
  } catch (error) {
    // Token 過期時，重新取得 Token，再試一次（只試一次）。
    if (retry && error.code === 'csrf') {
      await refreshAuth();
      return authJson(path, { method, body, headers, retry: false });
    }
    if (error.status === 401 && state.status === 'signed-in') refreshAuth();
    throw error;
  }
}

// 【說明】示範登入：送出帳密，再確認瀏覽器有沒有存到 Cookie。
export async function demoLogin(email, password) {
  await fetchJson('api/auth/demo-login', {
    method: 'POST', credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  // Set-Cookie is invisible to JavaScript, so ask the server whether the browser kept the cookie.
  const confirmed = await refreshAuth();
  if (confirmed.status !== 'signed-in') {
    throw new ApiError('伺服器已建立登入 Session，但瀏覽器沒有保存 Cookie。Secure Cookie 需要 HTTPS 或 localhost，也請確認 Cookie Path 與網址相符。');
  }
  return confirmed.user;
}

// 【說明】登出：後端刪除登入紀錄，前端把狀態改回訪客。
export async function logout() {
  await authJson('api/auth/logout', { method: 'POST' });
  emit({ status: 'anonymous', user: null });
}

// 【說明】修改顯示名稱（PATCH api/auth/profile），成功後更新畫面上的名字。
export async function updateProfile(displayName) {
  const user = await authJson('api/auth/profile', { method: 'PATCH', body: { display_name: displayName } });
  emit({ status: 'signed-in', user });
  return user;
}

// 【說明】刪除帳號（DELETE api/auth/account），成功後變回訪客。
export async function deleteAccount() {
  await authJson('api/auth/account', { method: 'DELETE' });
  emit({ status: 'anonymous', user: null });
}

// 【說明】大頭貼網址再檢查一次，只接受 Google 的圖片。
export function safeAvatar(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'googleusercontent.com' || url.hostname.endsWith('.googleusercontent.com')) ? url.href : '';
  } catch { return ''; }
}

// 箭頭函式：user => … 等於 function (user) { return … }，只有一行時可以省略大括號和 return。
export const providerLabel = user => user?.provider === 'google' ? 'Google 登入' : '示範登入';

// After signing in, a page can ask to come back: studio.html?next=showcase.html%3Fu%3Dabc#auth.
// Only a page of this site is accepted (a bare file name such as showcase.html?u=…): never a scheme,
// a host or a path, so the login page cannot be used to send someone to another website.
// 【說明】登入後要回去的頁面，只接受本站的網頁，避免被帶到別的網站。
export function safeNext(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+\.html(?:[?#][^\s\\]*)?$/.test(value)) return '';
  try { return new URL(value, location.href).origin === location.origin ? value : ''; }
  catch { return ''; }
}

// 【說明】組出登入頁的網址，並記住登入後要回到哪一頁。
export function loginHref(page) {
  const next = safeNext(page);
  return next ? `studio.html?next=${encodeURIComponent(next)}#auth` : 'studio.html#auth';
}
