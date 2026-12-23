// 【說明】theme.js：深色／淺色模式的按鈕。選擇記在瀏覽器的 LocalStorage。
'use strict';

// Dark mode is a UI preference, so LocalStorage is appropriate (it never travels to the server).
const themeButton = document.querySelector('#theme-toggle');
const themeKey = 'playground-theme';
let storedTheme = null;
try { storedTheme = localStorage.getItem(themeKey); } catch {}
const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;

// 【說明】建立按鈕裡的圖示和文字。
function part(className, text) {
  const item = document.createElement('span');
  item.className = className;
  item.textContent = text;
  return item;
}

// 【說明】套用主題：在 <html> 加上 data-theme，CSS 就會換一組顏色。
function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = theme;
  const icon = part('theme-icon', dark ? '☀' : '☾');
  icon.setAttribute('aria-hidden', 'true');
  themeButton.replaceChildren(icon, part('theme-label', dark ? '淺色模式' : '深色模式'));
  themeButton.setAttribute('aria-label', `切換至${dark ? '淺色' : '深色'}模式`);
  themeButton.setAttribute('aria-pressed', String(dark));
}

applyTheme(storedTheme === 'dark' || storedTheme === 'light'
  ? storedTheme
  : systemDark ? 'dark' : 'light');

// 【說明】按一下就換成另一種，並記住。
themeButton.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem(themeKey, next); } catch {}
});
// 另一個頁面（或內嵌的卡牌框）切換時跟著換。
window.addEventListener('storage', event => {
  if (event.key === themeKey && (event.newValue === 'dark' || event.newValue === 'light')) applyTheme(event.newValue);
});
