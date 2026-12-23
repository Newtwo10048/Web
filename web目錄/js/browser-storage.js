// 【說明】browser-storage.js：課程練習。比較 LocalStorage、SessionStorage、Cookie 三種瀏覽器儲存方式，和專案資料無關。
// LocalStorage 關掉瀏覽器還在；SessionStorage 關掉分頁就消失；Cookie 每次請求都會自動送給伺服器。
const nicknameInput = document.querySelector('#nickname');
const storageStatus = document.querySelector('#storage-status');
const storageKeys = {
  local: 'profile_practice_nickname',
  session: 'profile_practice_nickname',
  cookie: 'profile_practice_nickname',
};
const labels = { local: 'LocalStorage', session: 'SessionStorage', cookie: 'Cookie' };

// 【說明】document.cookie 是一整串文字，要自己切開才能找到想要的那一個。
function readCookie(name) {
  const prefix = `${name}=`;
  const match = document.cookie.split(/;\s*/).find((part) => part.startsWith(prefix));
  return match ? decodeURIComponent(match.slice(prefix.length)) : null;
}

// 【說明】依照種類，從對應的地方讀出暱稱。
function readStorage(kind) {
  if (kind === 'local') return localStorage.getItem(storageKeys.local);
  if (kind === 'session') return sessionStorage.getItem(storageKeys.session);
  return readCookie(storageKeys.cookie);
}

// 【說明】把讀到的內容顯示在畫面上。
function renderStorage(kind) {
  const output = document.querySelector(`#${kind}-value`);
  try {
    output.textContent = readStorage(kind) || '尚未儲存';
  } catch {
    output.textContent = '此儲存方式目前無法使用';
  }
}

for (const kind of Object.keys(storageKeys)) renderStorage(kind);

// 【說明】三個「儲存」按鈕共用同一段程式，用 data-save 分辨是哪一種。
document.querySelectorAll('[data-save]').forEach((button) => {
  button.addEventListener('click', () => {
    const kind = button.dataset.save;
    const nickname = nicknameInput.value.trim();
    if (!nickname) {
      storageStatus.textContent = '請先輸入暱稱。';
      nicknameInput.focus();
      return;
    }

    try {
      if (kind === 'local') localStorage.setItem(storageKeys.local, nickname);
      else if (kind === 'session') sessionStorage.setItem(storageKeys.session, nickname);
      else document.cookie = `${storageKeys.cookie}=${encodeURIComponent(nickname)}; Path=/; Max-Age=604800; SameSite=Lax`;
      if (readStorage(kind) !== nickname) throw new Error('storage unavailable');
      renderStorage(kind);
      storageStatus.textContent = `已儲存到 ${labels[kind]}。重新整理頁面觀察是否保留。`;
    } catch {
      storageStatus.textContent = `無法使用 ${labels[kind]}，請檢查瀏覽器儲存設定。`;
    }
  });
});

// 【說明】清除三種練習資料。Max-Age=0 會讓 Cookie 立刻過期。
document.querySelector('#clear-storage').addEventListener('click', () => {
  const errors = [];
  try { localStorage.removeItem(storageKeys.local); } catch { errors.push('LocalStorage'); }
  try { sessionStorage.removeItem(storageKeys.session); } catch { errors.push('SessionStorage'); }
  document.cookie = `${storageKeys.cookie}=; Path=/; Max-Age=0; SameSite=Lax`;
  for (const kind of Object.keys(storageKeys)) renderStorage(kind);
  storageStatus.textContent = errors.length
    ? `已清除可用資料；無法清除：${errors.join('、')}。`
    : '已清除三種練習資料。';
});

const httpCookieStatus = document.querySelector('#http-cookie-status');

// 【說明】呼叫後端的 Cookie 練習 API。credentials: 'same-origin' 表示請求會帶 Cookie。
async function requestCookieDemo(path, method = 'GET') {
  const response = await fetch(`api/cookie-demo/${path}`, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const result = await response.json();
  if (!response.ok) throw new Error('API 回應失敗，請確認伺服器正在執行。');
  return result;
}

// 【說明】HttpOnly Cookie 用 JavaScript 讀不到，所以問後端有沒有收到。
async function checkHttpCookie() {
  const result = await requestCookieDemo('check');
  httpCookieStatus.textContent = result.received
    ? 'API 收到 HttpOnly Cookie。'
    : 'API 未收到 Cookie；請檢查 Secure 屬性、本機 HTTPS 與 DevTools 設定。';
}

// 【說明】請後端設定 Cookie，再確認有沒有收到。
document.querySelector('#set-http-cookie').addEventListener('click', async () => {
  httpCookieStatus.textContent = '正在設定練習 Cookie…';
  try {
    await requestCookieDemo('set', 'POST');
    await checkHttpCookie();
  } catch (error) {
    httpCookieStatus.textContent = error.message;
  }
});

// 【說明】只檢查。
document.querySelector('#check-http-cookie').addEventListener('click', async () => {
  httpCookieStatus.textContent = '正在檢查…';
  try {
    await checkHttpCookie();
  } catch (error) {
    httpCookieStatus.textContent = error.message;
  }
});

// 【說明】請後端清除 Cookie。
document.querySelector('#clear-http-cookie').addEventListener('click', async () => {
  httpCookieStatus.textContent = '正在清除練習 Cookie…';
  try {
    await requestCookieDemo('clear', 'POST');
    httpCookieStatus.textContent = '練習 Cookie 已清除。';
  } catch (error) {
    httpCookieStatus.textContent = error.message;
  }
});
