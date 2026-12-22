// Search everything (需求 5, Ctrl+K) and the keyboard shortcuts (需求 6: N new, / search, ? the list).
// Loaded on every page through account-menu.js. The index is built the first time the search opens, from the
// same read APIs the pages use, and kept for 2 minutes.
import { authState, authJson, onAuthChange } from './auth.js';
import { element } from './dom.js';

const KINDS = { project: '專案', gdd: 'GDD', task: '任務', card: '卡牌', canvas: '畫布', deck: '牌組', node: '畫布節點' };
let index = null;
let builtAt = 0;
let dialog = null;
let help = null;

const typing = target => target?.closest?.('input, textarea, select, [contenteditable="true"]');

async function buildIndex() {
  if (index && Date.now() - builtAt < 120000) return index;
  const entries = [];
  const [projectData, workData] = await Promise.all([authJson('api/member/projects'), authJson('api/works')]);
  const projects = projectData.items || [];
  const names = Object.fromEntries(projects.map(project => [project.id, project.name]));
  for (const project of projects) {
    entries.push({ kind: 'project', title: project.name, text: `${project.summary || ''} ${project.tagline || ''} ${(project.tags || []).join(' ')}`,
      href: `project.html?id=${encodeURIComponent(project.id)}` });
  }
  // The newest 15 projects: their tasks and the GDD text.
  await Promise.all(projects.slice(0, 15).map(async project => {
    const base = `api/projects/${encodeURIComponent(project.id)}`;
    const [tasks, workspace] = await Promise.all([authJson(`${base}/tasks`).catch(() => ({ items: [] })), authJson(`${base}/workspace`).catch(() => null)]);
    for (const task of tasks.items || []) {
      entries.push({ kind: 'task', title: task.title, text: `${task.description || ''} ${(task.labels || []).join(' ')} ${task.assignee || ''}`,
        where: project.name, href: `project.html?id=${encodeURIComponent(project.id)}#kanban` });
    }
    if (workspace) {
      const gdd = workspace.gdd || {};
      const parts = [['初步想法', workspace.idea], ['一句話概念', gdd.premise], ['世界觀與故事', gdd.world], ['核心玩法', gdd.gameplay],
        ['規則與系統', gdd.mechanics], ['目標玩家', gdd.audience], ...(workspace.sections || []).map(item => [item.title, item.text])];
      for (const [title, text] of parts) {
        if (text && String(text).trim()) entries.push({ kind: 'gdd', title, text: String(text), where: project.name, href: `project.html?id=${encodeURIComponent(project.id)}#ideas` });
      }
    }
  }));
  for (const work of workData.items || []) {
    if (!work.is_owner && !work.role) continue;   // search my own things, not every public example
    const where = work.project_id ? names[work.project_id] || '' : '未分類';
    const query = work.project_id ? `&project=${encodeURIComponent(work.project_id)}` : '';
    if (work.kind === 'canvas') continue;  // 【停用】靈感畫布：不列入搜尋
    const page = 'decks';  // 原本是 work.kind === 'canvas' ? 'canvas' : 'decks'
    entries.push({ kind: work.kind, title: work.name, text: `${work.effect || ''} ${work.type || ''} ${(work.keywords || []).join(' ')}`,
      where, href: `index.html?view=all${query}#${page}` });
    // 【停用】畫布節點搜尋
    // for (const node of work.nodes || []) {
    //   entries.push({ kind: 'node', title: String(node.text).split('\n')[0].slice(0, 60), text: node.text, where: `${where} · ${work.name}`,
    //     href: `index.html?view=all${query}#canvas` });
    // }
    // 【停用結束】畫布節點搜尋
  }
  index = entries;
  builtAt = Date.now();
  return index;
}

function snippet(text, query) {
  const flat = String(text).replace(/\s+/g, ' ');
  const at = flat.toLowerCase().indexOf(query);
  if (at < 0) return flat.slice(0, 80);
  return `${at > 30 ? '…' : ''}${flat.slice(Math.max(0, at - 30), at + 60)}${at + 60 < flat.length ? '…' : ''}`;
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = element('dialog', 'search-dialog');
  dialog.setAttribute('aria-labelledby', 'global-search-title');
  dialog.innerHTML = `<h2 id="global-search-title" class="visually-hidden">搜尋全部</h2>
    <input id="global-search" type="search" autocomplete="off" placeholder="搜尋專案、GDD、任務、卡牌…" aria-label="搜尋全部" aria-controls="global-results">
    <p id="global-status" class="form-hint" role="status"></p>
    <ul id="global-results" class="global-results" role="listbox" aria-label="搜尋結果"></ul>
    <p class="form-hint">↑↓ 選擇，Enter 打開，Esc 關閉。按 ? 看所有快捷鍵。</p>`;
  document.body.append(dialog);
  const input = dialog.querySelector('#global-search');
  const list = dialog.querySelector('#global-results');
  let active = -1;
  const mark = () => list.querySelectorAll('[role=option]').forEach((item, position) => {
    item.setAttribute('aria-selected', String(position === active));
    if (position === active) item.scrollIntoView({ block: 'nearest' });
  });
  const draw = async () => {
    const query = input.value.trim().toLowerCase();
    active = -1;
    if (!query) { list.replaceChildren(); dialog.querySelector('#global-status').textContent = ''; return; }
    let entries;
    try { entries = await buildIndex(); }
    catch (problem) { dialog.querySelector('#global-status').textContent = `搜尋失敗：${problem.message}`; return; }
    if (input.value.trim().toLowerCase() !== query) return;
    const words = query.split(/\s+/);
    const found = entries.map(entry => {
      const title = entry.title.toLowerCase(), body = `${entry.text} ${entry.where || ''}`.toLowerCase();
      if (!words.every(word => title.includes(word) || body.includes(word))) return null;
      return { entry, score: (title.includes(query) ? 10 : 0) + (title.startsWith(query) ? 5 : 0) + (entry.kind === 'project' ? 2 : 0) };
    }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 30);
    dialog.querySelector('#global-status').textContent = found.length ? `找到 ${found.length}${found.length === 30 ? '+' : ''} 筆` : '沒有找到。';
    list.replaceChildren(...found.map(({ entry }) => {
      const item = element('li');
      item.setAttribute('role', 'option');
      const link = element('a');
      link.href = entry.href;
      link.tabIndex = -1;
      link.append(element('span', `result-kind kind-${entry.kind}`, KINDS[entry.kind] || entry.kind), element('strong', '', entry.title),
        element('small', '', [entry.where, snippet(entry.text, words[0])].filter(Boolean).join(' · ')));
      item.append(link);
      return item;
    }));
  };
  let timer = 0;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(draw, 120); });
  input.addEventListener('keydown', event => {
    const items = list.querySelectorAll('[role=option]');
    if (event.key === 'ArrowDown') { event.preventDefault(); active = Math.min(items.length - 1, active + 1); mark(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); active = Math.max(0, active - 1); mark(); }
    else if (event.key === 'Escape') { event.preventDefault(); dialog.close(); }
    else if (event.key === 'Enter') { const link = items[Math.max(0, active)]?.querySelector('a'); if (link) { event.preventDefault(); location.href = link.href; } }
  });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  return dialog;
}

export function openSearch() {
  if (authState().status !== 'signed-in') return false;
  const box = ensureDialog();
  if (!box.open) box.showModal();
  const input = box.querySelector('#global-search');
  input.select();
  void buildIndex().catch(() => {});
  return true;
}

function showHelp() {
  if (!help) {
    help = element('dialog', 'search-dialog shortcut-dialog');
    help.setAttribute('aria-labelledby', 'shortcut-title');
    help.innerHTML = `<h2 id="shortcut-title">快捷鍵</h2><table class="shortcut-table"><tbody>
      <tr><th><kbd>Ctrl</kbd> + <kbd>K</kbd></th><td>搜尋全部（專案、GDD、任務、卡牌）</td></tr>
      <tr><th><kbd>/</kbd></th><td>搜尋（工具箱裡是篩選目前的列表）</td></tr>
      <tr><th><kbd>N</kbd></th><td>新增：工作室裡新增專案、看板裡新增任務、工具箱裡新增作品</td></tr>
      <tr><th><kbd>?</kbd></th><td>顯示這張表</td></tr>
      <tr><th><kbd>Esc</kbd></th><td>關閉視窗或選單</td></tr>
      ${/* 【停用】靈感畫布 `<tr><th>畫布</th><td>雙擊空白處新增；<kbd>Ctrl</kbd>+<kbd>Z</kbd>／<kbd>Ctrl</kbd>+<kbd>Y</kbd> 復原、重做；<kbd>Delete</kbd> 刪除；方向鍵移動；<kbd>L</kbd> 拉線</td></tr>` */''}
      </tbody></table>${/* 【停用】使用說明 `<p class="form-hint">更多說明在 <a href="help.html">使用說明與常見問題</a>。</p>` */''}<div class="form-buttons"><button type="button" class="primary" data-close-help>知道了</button></div>`;
    document.body.append(help);
    help.addEventListener('click', event => { if (event.target === help || event.target.closest('[data-close-help]')) help.close(); });
  }
  if (!help.open) help.showModal();
}

function newThing() {
  const target = document.querySelector('[data-create-project]:not([hidden])')
    || (document.querySelector('#panel-kanban:not([hidden])') && document.querySelector('#new-task-title, #task-form input[name="title"], #task-title'))
    || document.querySelector('#create-button');
  if (!target) return false;
  if (target.matches('input')) target.focus(); else target.click();
  return true;
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.altKey) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    if (openSearch()) event.preventDefault();
    return;
  }
  if (event.ctrlKey || event.metaKey || typing(event.target) || document.querySelector('dialog[open]')) return;
  if (event.key === '?') { event.preventDefault(); showHelp(); }
  else if (event.key === '/' && !document.querySelector('#search')) { if (openSearch()) event.preventDefault(); }
  else if (event.key.toLowerCase() === 'n' && !event.shiftKey) { if (newThing()) event.preventDefault(); }
});

// A visible way in, for people who do not use shortcuts.
function placeButton(state) {
  const slot = document.querySelector('#account-slot');
  let button = document.querySelector('#search-button');
  if (state.status !== 'signed-in') { button?.remove(); index = null; return; }
  if (!slot || button) return;
  button = element('button', 'notify-button search-button', '⌕');
  button.type = 'button';
  button.id = 'search-button';
  button.title = '搜尋全部（Ctrl+K）';
  button.setAttribute('aria-label', '搜尋全部（Ctrl+K）');
  button.addEventListener('click', () => openSearch());
  slot.before(button);
}
onAuthChange(placeButton);
if (authState().status !== 'unknown') placeButton(authState());
