// 【說明】studio.js：工作室頁面（studio.html）的入口。負責切換畫面，並把點擊交給對應的檔案處理。
// 專案清單在 projects.js、登入在 login.js、帳號在 member.js、總覽在 course-progress.js。
import { onAuthChange } from './auth.js';
import { setupCourse } from './course-progress.js';
// 【停用】設計者展示頁
// import { setupDesigners } from './designers.js';
import { setupLoginView } from './login.js';
import { setupMember } from './member.js';
import { setupProjects } from './projects.js';
import './site-nav.js';

const $ = selector => document.querySelector(selector);
let view = 'overview', toastTimer;

// One entry per view: which panel it shows and the breadcrumb label.
const VIEWS = {
  overview: { panel: '#overview-panel', label: '專案總覽' },
  // 【停用】設計者展示頁
  // designers: { panel: '#designers-panel', label: '設計者展示頁' },
  'my-projects': { panel: '#my-projects-panel', label: '我的專案' },
  auth: { panel: '#auth-panel', label: '登入' },
  account: { panel: '#account-panel', label: '帳號與隱私' },
};
const PANELS = [...new Set(Object.values(VIEWS).map(item => item.panel))];
const viewHooks = {};

// 【說明】畫面下方的短訊息，3.5 秒後消失。
function notify(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3500);
}

// 【說明】手機版打開或關閉側欄。
function setSidebar(open, restoreFocus = false) {
  $('#sidebar').classList.toggle('is-open', open);
  $('#sidebar-backdrop').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-label', open ? '關閉導覽' : '開啟導覽');
  if (open) ($('#sidebar [data-view][aria-current="page"]') || $('#sidebar [data-view]')).focus();
  else if (restoreFocus) $('#menu-toggle').focus();
}

// 【說明】切換畫面：把其他區塊 hidden，並更新網址的 #。沒有換頁，也不會重新載入。
function setView(next, refresh = true) {
  if (!VIEWS[next]) next = 'overview';
  view = next;
  document.body.dataset.currentView = next;
  $('#view-label').textContent = VIEWS[next].label;
  document.querySelectorAll('#sidebar [data-view]').forEach(item => {
    if (item.dataset.view === next) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  PANELS.forEach(panel => { $(panel).hidden = panel !== VIEWS[next].panel; });
  $('#demo-notice').hidden = !['overview', 'designers', 'my-projects'].includes(next);
  if (next === 'overview' && refresh) refreshCourse();
  setSidebar(false);
  if (location.hash !== `#${next}`) history.replaceState(null, '', `${location.pathname}${location.search}#${next}`);
  viewHooks[next]?.();
}

// W05 practice: toggle a detail panel — visual state (hidden) and accessibility state (aria-expanded).
// 【說明】展開或收合說明區塊。
function toggleDetail(button) {
  const panel = document.getElementById(button.dataset.toggle);
  const open = button.getAttribute('aria-expanded') !== 'true';
  panel.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

// W05 practice: navigation hover preview (mouse or keyboard focus).
// 【說明】滑鼠移到導覽項目時，顯示一句說明。
function showNavigationPreview(item) {
  $('#nav-preview').textContent = item?.dataset.preview || '';
}

// 【說明】是否正在儲存。
const busy = () => projects.isBusy();

// W05 event delegation: one listener also covers buttons rendered later (project cards, member menu).
// 【說明】事件委派：整個頁面只有一個點擊監聽，再看按鈕身上的 data- 是什麼，決定要做什麼。
// 好處是後來才產生的卡片按鈕也能用，不用每個都裝。
document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.view) setView(target.dataset.view);
  else if (target.dataset.toggle) toggleDetail(target);
  else if (target.hasAttribute('data-create-project')) projects.openForm();
  else if (target.dataset.editProject) projects.openForm(target.dataset.editProject);
  else if (target.dataset.deleteProject) projects.askDelete(target.dataset.deleteProject);
  // 【停用】公開專案
  // else if (target.dataset.togglePublic) projects.togglePublic(target.dataset.togglePublic);
  else if (target.dataset.duplicateProject) projects.duplicate(target.dataset.duplicateProject);
  else if (target.dataset.archiveProject) projects.archive(target.dataset.archiveProject);
  else if (target.dataset.close && !busy()) document.getElementById(target.dataset.close).close();
});
// 【說明】手機版的選單按鈕、點背景關閉、按 Esc 關閉。
$('#menu-toggle').addEventListener('click', () => setSidebar($('#menu-toggle').getAttribute('aria-expanded') !== 'true', true));
// 【說明】點背景關閉側欄。
$('#sidebar-backdrop').addEventListener('click', () => setSidebar(false, true));
// 【說明】按 Esc 關閉側欄。
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#sidebar').classList.contains('is-open')) setSidebar(false, true);
});
// 【說明】所有對話框：正在儲存時不能關；點對話框外面可以關。
document.querySelectorAll('dialog').forEach(dialog => {
  // While a save or delete is in flight, keep the dialog open (Escape and backdrop clicks are ignored).
  dialog.addEventListener('cancel', event => { if (busy()) event.preventDefault(); });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog || busy()) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
});
// 【說明】視窗變寬時收起手機版側欄；滑鼠或鍵盤移到導覽項目時顯示說明。
matchMedia('(min-width: 960px)').addEventListener('change', () => setSidebar(false));
// 【說明】滑鼠移到導覽項目，顯示說明。
$('#sidebar').addEventListener('mouseover', event => showNavigationPreview(event.target.closest('[data-preview]')));
// 【說明】滑鼠離開，清除說明。
$('#sidebar').addEventListener('mouseleave', () => showNavigationPreview(null));
// 【說明】用 Tab 鍵移到項目時，也顯示說明。
$('#sidebar').addEventListener('focusin', event => showNavigationPreview(event.target.closest('[data-preview]')));
// 【說明】網址的 # 改變時（例如按上一頁）切換畫面。
window.addEventListener('hashchange', () => {
  const next = location.hash.slice(1);
  if (VIEWS[next] && next !== view) setView(next);
});

// 【說明】依序啟動各個檔案，並把需要的函式交給它們。
const refreshCourse = setupCourse(setView);
const loginView = setupLoginView({ notify, showView: setView });
// const designers = setupDesigners();  // 【停用】設計者展示頁
const member = setupMember({ notify, currentView: () => view });
const projects = setupProjects({
  notify, showView: setView, currentView: () => view,
  // A new, edited or deleted project changes the member menu count and the W07 overview.
  onChange: () => { member.refreshMenu(); refreshCourse(); }
});
viewHooks.auth = loginView.show;
// viewHooks.designers = designers.show;  // 【停用】設計者展示頁
viewHooks.account = member.showAccount;
viewHooks['my-projects'] = projects.show;

// 【說明】第一次打開時要顯示哪個畫面：網址有指定就用網址的，否則登入的人看「我的專案」。
const initialView = location.hash.slice(1);
setView(VIEWS[initialView] ? initialView : 'overview', false);
if (!VIEWS[initialView]) {
  // No view in the address: visitors start at the public overview, signed-in members at their studio.
  let decided = false;
  onAuthChange(state => {
    if (decided || state.status === 'unknown') return;
    decided = true;
    if (state.status === 'signed-in' && view === 'overview') setView('my-projects');
  });
}
