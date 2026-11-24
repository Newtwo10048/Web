// W06: one boundary for timeout, HTTP errors and JSON parsing. Every API call on the site goes through here.
// W10: the CSRF token comes from api/auth/me (auth.js). It is kept in memory, never in storage.
let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export function csrfHeaders() {
  return csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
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
        : response.status === 422 ? '請確認必填欄位與文字長度。'
          : `服務回應 HTTP ${response.status}，請稍後重試。`;
      throw new ApiError(message, response.status, data?.errors || {}, typeof data?.code === 'string' ? data.code : '');
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new ApiError('連線逾時，請稍後再試。');
    if (error instanceof ApiError) throw error;
    throw new ApiError('無法取得資料，請檢查網路連線。');
  } finally { clearTimeout(timer); }
}
