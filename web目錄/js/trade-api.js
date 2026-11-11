// W06: one boundary for timeout, HTTP errors, JSON parsing and API requests.
const SESSION_KEY = 'playground-trade-demo-session';
let memorySession;
// W10: the CSRF token comes from api/auth/me (auth.js). It is kept in memory, never in storage.
let csrfToken = '';
let refreshCsrf = null;

export function setCsrfToken(token, refresher) {
  csrfToken = token || '';
  if (refresher) refreshCsrf = refresher;
}

export function csrfHeaders() {
  return csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
}

export function demoSession() {
  if (memorySession) return memorySession;
  let stored;
  try { stored = localStorage.getItem(SESSION_KEY); } catch {}
  const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const generated = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  memorySession = valid.test(stored || '') ? stored : generated;
  try { localStorage.setItem(SESSION_KEY, memorySession); } catch {}
  return memorySession;
}

export class ApiError extends Error {
  constructor(message, status = 0, errors = {}, code = '') { super(message); this.status = status; this.errors = errors; this.code = code; }
}

export async function fetchJson(url, options = {}, timeout = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    let data;
    try { data = await response.json(); }
    catch {
      if (!response.ok) throw new ApiError(`服務回應 HTTP ${response.status}，請稍後重試。`, response.status);
      throw new ApiError('服務回傳的資料格式有誤，請稍後重試。');
    }
    if (!response.ok) {
      const message = typeof data?.detail === 'string' ? data.detail
        : response.status === 422 ? '請確認必填欄位、文字長度與整數價格。'
          : `服務回應 HTTP ${response.status}，請稍後重試。`;
      throw new ApiError(message, response.status, data?.errors || {}, typeof data?.code === 'string' ? data.code : '');
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new ApiError('連線逾時，請稍後再試。');
    if (error instanceof ApiError) throw error;
    throw new ApiError('無法取得資料，請檢查網路；若為外部服務，也可能是 CORS 限制。');
  } finally { clearTimeout(timer); }
}

export async function tradeApi(path, { method = 'GET', body } = {}, retry = true) {
  // Relative URL preserves /student-id/ reverse-proxy deployment. The session cookie is same-origin,
  // so the browser attaches it automatically; writes also prove they come from this page (CSRF token).
  try {
    return await fetchJson(`api/trade/${path}`, {
      method, credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Demo-Session': demoSession(),
        ...(method === 'GET' ? {} : csrfHeaders()),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  } catch (error) {
    // A token from an older session (e.g. another tab logged in again): refresh once, then retry.
    if (retry && error.code === 'csrf' && refreshCsrf) {
      await refreshCsrf();
      return tradeApi(path, { method, body }, false);
    }
    throw error;
  }
}

export async function findCards(query) {
  const url = new URL('https://api.scryfall.com/cards/search');
  url.searchParams.set('q', query);
  url.searchParams.set('unique', 'cards');
  try {
    const data = await fetchJson(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
    if (!Array.isArray(data?.data) || !data.data.every(card => typeof card?.name === 'string' && card.name.length)) {
      throw new ApiError('卡牌資料格式不正確，請稍後重試。');
    }
    return { items: data.data.slice(0, 12), total: Number.isInteger(data.total_cards) ? data.total_cards : data.data.length };
  } catch (error) {
    if (error.status === 404) return { items: [], total: 0 };
    if (error.status === 429) throw new ApiError('查詢過於頻繁，請稍候再按查詢。', 429);
    throw error;
  }
}
