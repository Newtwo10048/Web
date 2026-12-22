'use strict';
// Drag the sidebar's right edge to make it wider or narrower (on desktop widths, where the sidebar sits
// beside the page). The width is remembered in this browser; theme-boot.js applies it before the first paint.
// Keyboard: focus the edge, then ← → change the width, Home / End go to the narrowest / widest, Enter resets.
(() => {
  const sidebar = document.querySelector('[data-resizable-from]');
  if (!sidebar) return;
  const KEY = 'playground-sidebar-width';
  const MIN = 200;
  const root = document.documentElement;
  const desktop = matchMedia(`(min-width: ${Number(sidebar.dataset.resizableFrom) || 900}px)`);
  const max = () => Math.max(MIN, Math.min(480, Math.round(innerWidth * 0.4)));
  const current = () => Math.round(sidebar.getBoundingClientRect().width);

  const handle = document.createElement('div');
  handle.className = 'sidebar-resizer';
  handle.tabIndex = 0;
  handle.title = '拖拉調整側欄寬度；按兩下還原';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', '側欄寬度（左右方向鍵調整，Enter 還原）');
  handle.setAttribute('aria-valuemin', String(MIN));
  document.body.append(handle);

  function place() {
    handle.hidden = !desktop.matches;
    if (handle.hidden) return;
    const box = sidebar.getBoundingClientRect();
    handle.style.left = `${Math.round(box.right)}px`;
    handle.style.top = `${Math.max(0, Math.round(box.top))}px`;
    handle.setAttribute('aria-valuemax', String(max()));
    handle.setAttribute('aria-valuenow', String(current()));
  }

  function setWidth(width) {
    root.style.setProperty('--sidebar-w', `${Math.round(Math.min(max(), Math.max(MIN, width)))}px`);
    place();
  }

  function save() {
    try { localStorage.setItem(KEY, String(current())); } catch { /* the width then lasts until the page closes */ }
  }

  function reset() {
    root.style.removeProperty('--sidebar-w');
    try { localStorage.removeItem(KEY); } catch { /* nothing saved */ }
    place();
  }

  let dragging = false;
  handle.addEventListener('pointerdown', event => {
    if (!desktop.matches || event.button !== 0) return;
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('is-resizing-sidebar');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', event => {
    if (dragging) setWidth(event.clientX - sidebar.getBoundingClientRect().left);
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('is-resizing-sidebar');
    save();
  };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', event => {
    const steps = { ArrowLeft: -16, ArrowRight: 16 };
    if (event.key in steps) setWidth(current() + steps[event.key]);
    else if (event.key === 'Home') setWidth(MIN);
    else if (event.key === 'End') setWidth(max());
    else if (event.key === 'Enter') { reset(); event.preventDefault(); return; }
    else return;
    event.preventDefault();
    save();
  });

  desktop.addEventListener('change', place);
  addEventListener('resize', place);
  addEventListener('scroll', place, { passive: true });
  new ResizeObserver(place).observe(sidebar);
  place();
})();
