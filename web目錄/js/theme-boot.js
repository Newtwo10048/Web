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
  // Preferences saved with the account (preferences.js, 需求 122/130): default theme, text size, contrast, motion.
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem('playground-prefs') || '{}') || {}; } catch {}
  if (theme !== 'dark' && theme !== 'light') theme = prefs.theme === 'dark' || prefs.theme === 'light' ? prefs.theme : null;
  if (!theme) theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const scale = [90, 100, 112, 125].includes(prefs.font_scale) ? prefs.font_scale : 100;
  if (scale !== 100) {
    document.documentElement.classList.add('font-scaled');
    document.documentElement.style.setProperty('--font-scale', String(scale / 100));
  }
  if (prefs.contrast === 'high') document.documentElement.classList.add('high-contrast');
  if (prefs.reduce_motion) document.documentElement.classList.add('reduce-motion');
  document.documentElement.dataset.theme = theme;
  // The sidebar width chosen by dragging its edge (sidebar-resize.js), also set before the first paint.
  let width = null;
  try { width = Number(localStorage.getItem('playground-sidebar-width')); } catch {}
  let collapsed = false;
  try { collapsed = localStorage.getItem('playground-sidebar-collapsed') === '1'; } catch {}
  if (collapsed) {
    // A collapsed sidebar shows only icons (sidebar-resize.js has the button that toggles it).
    document.documentElement.classList.add('sidebar-collapsed');
    document.documentElement.style.setProperty('--sidebar-w', '64px');
  } else if (width >= 200 && width <= 480) {
    document.documentElement.style.setProperty('--sidebar-w', `${Math.round(width)}px`);
  }
  // index.html?embed=1 runs a design tool inside the project workspace, without the toolbox's own frame.
  if (new URLSearchParams(location.search).get('embed') === '1') document.documentElement.classList.add('embedded');
})();
