// Shared helpers for the W09/W10 lab pages: plain DOM text nodes only (no innerHTML).
export const $ = selector => document.querySelector(selector);

export function element(tag, className = '', text = '') {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

// Unlike fetchJson(), probe() never throws on HTTP errors: the labs want to show 401/403 as results.
export async function probe(path, { method = 'GET', headers = {}, timeout = 10000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, {
      method, credentials: 'same-origin', signal: controller.signal,
      headers: { Accept: 'application/json', ...headers }
    });
    let data = {};
    try { data = await response.json(); } catch {}
    return { status: response.status, ok: response.ok, data };
  } catch {
    return { status: 0, ok: false, data: { detail: controller.signal.aborted ? '連線逾時。' : '無法連線到伺服器。' } };
  } finally { clearTimeout(timer); }
}

export function statusText(status) {
  return { 0: '連線失敗', 200: 'OK', 201: 'Created', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 422: 'Unprocessable Content' }[status] || '';
}

// Newest result first, capped so the page does not grow without limit.
export function logResult(list, { request, status, message }) {
  const item = element('li', status >= 200 && status < 300 ? 'is-ok' : 'is-error');
  const code = element('span', 'result-status', status ? `${status} ${statusText(status)}` : statusText(0));
  item.append(code, element('code', 'result-request', request), element('span', 'result-message', message));
  list.prepend(item);
  while (list.children.length > 6) list.lastElementChild.remove();
}

export function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-TW', { hour12: false });
}
