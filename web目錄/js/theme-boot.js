'use strict';
// Runs in <head> before the first paint (not deferred), so a dark-mode page never flashes white
// while it loads. theme.js (deferred) still draws the toggle button and saves the choice.
(() => {
  // The course host also answers on plain http, where the Secure login cookie is dropped and nothing is
  // encrypted: move to https first. Local development (localhost) stays on http.
  if (location.protocol === 'http:' && location.hostname === 'demo.wke.csie.ncnu.edu.tw') {
    location.replace(`https:${location.href.slice('http:'.length)}`);
    return;
  }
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
