// 【說明】所有請求最後都會經過這個檔案的 fetchJson()，真正的 fetch() 就在這裡。
// export：讓別的檔案可以用 import 拿去用。
// W06: one boundary for timeout, HTTP errors and JSON parsing. Every API call on the site goes through here.
// The CSRF token comes from api/auth/me (auth.js). It is kept in memory, never in storage.
// let 是之後可以改的變數，const 是不能重新指定的變數。
let csrfToken = '';

// 【說明】記住後端給的 CSRF Token，之後改資料的請求都會帶上。
export function setCsrfToken(token) {
  csrfToken = token || '';
}

// 【說明】有 Token 就回傳要加的標頭，沒有就回傳空物件。A ? B : C 是「A 成立用 B，否則用 C」。
export function csrfHeaders() {
  return csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
}

// 【說明】自己定義的錯誤。繼承內建的 Error，多存 status（狀態碼）等資料，畫面才知道是 401 還是 409。
// super(message) 是先執行 Error 原本的建立動作。
export class ApiError extends Error {
  constructor(message, status = 0, errors = {}, code = '') { super(message); this.status = status; this.errors = errors; this.code = code; }
}

// 【說明】送出請求，並把回應轉成 JS 物件。options = {}、timeout = 12000 是沒傳時的預設值。
// async function：裡面可以用 await，等待時畫面不會卡住。
export async function fetchJson(url, options = {}, timeout = 12000) {
  // 12 秒沒回應，就用 controller 取消這個請求。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    // 送出請求，等後端回應。F12 → Network 看到的就是這一行送出的。
    const response = await fetch(url, { ...options, signal: controller.signal });
    let data;
    // 把 JSON 文字轉成 JS 物件；轉換失敗就到下面的 catch。
    try { data = await response.json(); }
    catch {
      if (!response.ok) throw new ApiError(`服務回應 HTTP ${response.status}，請稍後重試。`, response.status);
      throw new ApiError('服務回傳的資料格式有誤，請稍後重試。');
    }
    // response.ok 代表狀態碼是 2xx。fetch 遇到 404、500 不會自動出錯，所以要自己檢查。
    if (!response.ok) {
      // 決定要顯示的訊息：優先用後端給的 detail。data?.detail 的 ?. 是「data 沒有值也不會出錯」。
      const message = typeof data?.detail === 'string' ? data.detail
        : response.status === 422 ? '請確認必填欄位與文字長度。'
          : `服務回應 HTTP ${response.status}，請稍後重試。`;
      throw new ApiError(message, response.status, data?.errors || {}, typeof data?.code === 'string' ? data.code : '');
    }
    return data;
  // catch：上面任何一步出錯都會到這裡，轉成看得懂的中文訊息再丟出去。
  } catch (error) {
    if (controller.signal.aborted) throw new ApiError('連線逾時，請稍後再試。');
    if (error instanceof ApiError) throw error;
    throw new ApiError('無法取得資料，請檢查網路連線。');
  } finally { clearTimeout(timer); }
}
