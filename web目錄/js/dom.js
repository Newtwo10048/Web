// 【說明】dom.js：建立畫面元素的小工具，很多檔案都會 import。
// Shared DOM helpers.
// $ 是自己取的簡寫：用 CSS 選擇器找出頁面上的一個元素。
export const $ = selector => document.querySelector(selector);

// 【說明】建立一個元素，例如 element('p', 'note', '你好') 會得到 <p class="note">你好</p>。
export function element(tag, className = '', text = '') {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

// 【說明】把時間文字變成台灣的日期時間格式；看不懂的時間顯示「—」。
export function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-TW', { hour12: false });
}
