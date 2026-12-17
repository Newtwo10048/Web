'use strict';
// Runs in <head> before the first paint (not deferred), so a dark-mode page never flashes white
// while it loads. theme.js (deferred) still draws the toggle button and saves the choice.
(() => {
  let theme = null;
  try { theme = localStorage.getItem('playground-theme'); } catch {}
  if (theme !== 'dark' && theme !== 'light') {
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();
