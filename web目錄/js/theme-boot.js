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
  // The sidebar width chosen by dragging its edge (sidebar-resize.js), also set before the first paint.
  let width = null;
  try { width = Number(localStorage.getItem('playground-sidebar-width')); } catch {}
  if (width >= 200 && width <= 480) document.documentElement.style.setProperty('--sidebar-w', `${Math.round(width)}px`);
})();
