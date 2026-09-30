'use strict';

const themeButton = document.querySelector('#theme-toggle');
const themeKey = 'playground-theme';
const storedTheme = localStorage.getItem(themeKey);
const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeButton.textContent = theme === 'dark' ? '☀ 淺色模式' : '☾ 深色模式';
  themeButton.setAttribute('aria-label', `切換至${theme === 'dark' ? '淺色' : '深色'}模式`);
  themeButton.setAttribute('aria-pressed', String(theme === 'dark'));
}

applyTheme(storedTheme === 'dark' || storedTheme === 'light'
  ? storedTheme
  : systemDark ? 'dark' : 'light');

themeButton.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  localStorage.setItem(themeKey, next);
});
