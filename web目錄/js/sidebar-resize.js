// 【說明】sidebar-resize.js：拖拉調整側欄寬度、收合側欄。只影響畫面，不會連到後端。
'use strict';
// Drag the sidebar's right edge to make it wider or narrower (on desktop widths, where the sidebar sits
// beside the page). The width is remembered in this browser; theme-boot.js applies it before the first paint.
// Keyboard: focus the edge, then ← → change the width, Home / End go to the narrowest / widest, Enter resets.
// The « button beside the edge collapses the sidebar to a row of icons (and » opens it again); that choice
// is remembered too.
(() => {
  const sidebar = document.querySelector('[data-resizable-from]');
  if (!sidebar) return;
  const KEY = 'playground-sidebar-width';
  const MIN = 200;
  const root = document.documentElement;
  const desktop = matchMedia(`(min-width: ${Number(sidebar.dataset.resizableFrom) || 900}px)`);
  const max = () => Math.max(MIN, Math.min(480, Math.round(innerWidth * 0.4)));
  const current = () => Math.round(sidebar.getBoundingClientRect().width);
  const COLLAPSED_KEY = 'playground-sidebar-collapsed';
  const collapsed = () => root.classList.contains('sidebar-collapsed');

  const handle = document.createElement('div');
  handle.className = 'sidebar-resizer';
  handle.tabIndex = 0;
  handle.title = '拖拉調整側欄寬度；按兩下還原';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', '側欄寬度（左右方向鍵調整，Enter 還原）');
  handle.setAttribute('aria-valuemin', String(MIN));
  document.body.append(handle);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'sidebar-collapse';
  document.body.append(toggle);

  // Collapsed, the links show only their icons; the name stays in a tooltip and for screen readers.
  // 【說明】收合時只顯示圖示，名稱改放在滑鼠提示。
  function labelItems() {
    sidebar.querySelectorAll('a, button').forEach(item => {
      for (const node of [...item.childNodes]) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
        const label = document.createElement('span');
        label.className = 'sidebar-item-label';
        label.textContent = node.textContent;
        node.replaceWith(label);
      }
      const text = item.textContent.replace(/\s+/g, ' ').trim();
      if (collapsed() && text) item.title = text;
      else if (item.title === item.dataset.collapsedTitle) item.removeAttribute('title');
      if (collapsed()) item.dataset.collapsedTitle = item.title;
    });
  }

  // 【說明】收合或展開側欄，並記在瀏覽器。
  function setCollapsed(value) {
    root.classList.toggle('sidebar-collapsed', value);
    try { localStorage.setItem(COLLAPSED_KEY, value ? '1' : '0'); } catch { /* lasts until the page closes */ }
    if (value) root.style.setProperty('--sidebar-w', '64px');
    else {
      let width = null;
      try { width = Number(localStorage.getItem(KEY)); } catch { /* nothing saved */ }
      if (width >= MIN && width <= 480) root.style.setProperty('--sidebar-w', `${width}px`);
      else root.style.removeProperty('--sidebar-w');
    }
    labelItems();
    place();
  }
  toggle.addEventListener('click', () => setCollapsed(!collapsed()));

  // 【說明】把拖拉線和收合按鈕放在側欄邊緣的正確位置。
  function place() {
    handle.hidden = !desktop.matches || collapsed();
    toggle.hidden = !desktop.matches;
    if (toggle.hidden) return;
    const box = sidebar.getBoundingClientRect();
    toggle.textContent = collapsed() ? '»' : '«';
    toggle.setAttribute('aria-label', collapsed() ? '展開側欄' : '收合側欄');
    toggle.title = collapsed() ? '展開側欄' : '收合側欄（只顯示圖示）';
    toggle.setAttribute('aria-expanded', String(!collapsed()));
    toggle.style.left = `${Math.round(box.right - 14)}px`;
    toggle.style.top = `${Math.max(0, Math.round(box.top)) + 12}px`;
    if (handle.hidden) return;
    handle.style.left = `${Math.round(box.right)}px`;
    handle.style.top = `${Math.max(0, Math.round(box.top))}px`;
    handle.setAttribute('aria-valuemax', String(max()));
    handle.setAttribute('aria-valuenow', String(current()));
  }

  // 【說明】改變寬度，限制在最小和最大之間。
  function setWidth(width) {
    root.style.setProperty('--sidebar-w', `${Math.round(Math.min(max(), Math.max(MIN, width)))}px`);
    place();
  }

  // 【說明】記住目前寬度。
  function save() {
    try { localStorage.setItem(KEY, String(current())); } catch { /* the width then lasts until the page closes */ }
  }

  // 【說明】回到預設寬度。
  function reset() {
    root.style.removeProperty('--sidebar-w');
    try { localStorage.removeItem(KEY); } catch { /* nothing saved */ }
    place();
  }

  let dragging = false;
  // 【說明】按下、移動、放開：三個事件合起來就是拖拉。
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
  // 【說明】不用滑鼠也能用方向鍵調整。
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
  // Sidebars that fill in later (the workspace's project links) get their tooltips too.
  new MutationObserver(() => { if (collapsed()) labelItems(); }).observe(sidebar, { childList: true, subtree: true });
  labelItems();
  place();
})();
