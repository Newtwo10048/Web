// The page's view of the login session.
// The session ID itself stays in an HttpOnly cookie that JavaScript cannot read; the browser
// attaches it to same-origin requests, and api/auth/me tells the page who is signed in.
import { ApiError, fetchJson, setCsrfToken, csrfHeaders } from './api.js';

let state = { status: 'unknown', user: null };
let pending = null;
const listeners = new Set();

function emit(next) {
  state = next;
  setCsrfToken(next.user?.csrf_token || '');
  listeners.forEach(listener => listener(state));
}

export function authState() {
  return state;
}

export function onAuthChange(listener) {
  listeners.add(listener);
  if (state.status !== 'unknown') listener(state);
  return () => listeners.delete(listener);
}

export function refreshAuth() {
  if (pending) return pending;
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
export async function authJson(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const options = {
    method, credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(method === 'GET' ? {} : csrfHeaders()),
      ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {})
  };
  try {
    return await fetchJson(path, options);
  } catch (error) {
    if (retry && error.code === 'csrf') {
      await refreshAuth();
      return authJson(path, { method, body, headers, retry: false });
    }
    if (error.status === 401 && state.status === 'signed-in') refreshAuth();
    throw error;
  }
}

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

export async function logout() {
  await authJson('api/auth/logout', { method: 'POST' });
  emit({ status: 'anonymous', user: null });
}

export async function updateProfile(displayName) {
  const user = await authJson('api/auth/profile', { method: 'PATCH', body: { display_name: displayName } });
  emit({ status: 'signed-in', user });
  return user;
}

export async function deleteAccount() {
  await authJson('api/auth/account', { method: 'DELETE' });
  emit({ status: 'anonymous', user: null });
}

export function safeAvatar(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'googleusercontent.com' || url.hostname.endsWith('.googleusercontent.com')) ? url.href : '';
  } catch { return ''; }
}

export const providerLabel = user => user?.provider === 'google' ? 'Google 登入' : '示範登入';

// After signing in, a page can ask to come back: studio.html?next=showcase.html%3Fu%3Dabc#auth.
// Only a page of this site is accepted (a bare file name such as showcase.html?u=…): never a scheme,
// a host or a path, so the login page cannot be used to send someone to another website.
export function safeNext(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+\.html(?:[?#][^\s\\]*)?$/.test(value)) return '';
  try { return new URL(value, location.href).origin === location.origin ? value : ''; }
  catch { return ''; }
}

export function loginHref(page) {
  const next = safeNext(page);
  return next ? `studio.html?next=${encodeURIComponent(next)}#auth` : 'studio.html#auth';
}
