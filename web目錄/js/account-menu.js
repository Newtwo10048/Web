// 【說明】account-menu.js：右上角的帳號區，每一頁都會載入。沒登入顯示「登入」，登入後顯示頭像選單。
// Header account area shared by every page:
// signed out → 「登入」; signed in → avatar button that opens 我的工作室 / 我的展示頁 / 個人設定 / 登出.
import { authState, onAuthChange, refreshAuth, logout, safeAvatar, providerLabel } from './auth.js';
import { element } from './dom.js';
import { downloadMyData } from './export-data.js';
import './preferences.js';
// 【停用】全站搜尋（含 Ctrl+K、/、N、? 快捷鍵）：恢復時取消下一行註解
// import './search.js';

const slot = document.querySelector('#account-slot');
let dialog;

// 【說明】用程式建立「確定要登出嗎」的對話框。只建一次，之後重複使用。
function confirmLogoutDialog() {
  if (dialog) return dialog;
  dialog = element('dialog', 'confirm-dialog');
  dialog.id = 'logout-dialog';
  dialog.setAttribute('aria-labelledby', 'logout-title');
  const title = element('h2', '', '確定要登出嗎？');
  title.id = 'logout-title';
  const body = element('div', 'logout-body');
  body.id = 'logout-body';
  const error = element('p', 'notice error');
  error.id = 'logout-error';
  error.hidden = true;
  error.setAttribute('role', 'alert');
  const cancel = element('button', '', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  const confirm = element('button', 'primary', '登出');
  confirm.type = 'button';
  confirm.id = 'confirm-logout';
  // 按下確認：呼叫後端登出，成功就重新整理頁面；失敗則顯示原因並讓按鈕可以再按。
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    confirm.textContent = '登出中…';
    error.hidden = true;
    try {
      await logout();
      window.location.reload();
    } catch (problem) {
      confirm.disabled = false;
      confirm.textContent = confirm.dataset.label || '登出';
      console.error('無法登出', problem);
      error.textContent = `登出失敗：${problem.message}`;
      error.hidden = false;
    }
  });
  const actions = element('div', 'dialog-actions');
  actions.append(cancel, confirm);
  dialog.append(title, body, error, actions);
  document.body.append(dialog);
  return dialog;
}

// A demo identity is deleted when it logs out, together with everything it made (需求 120):
// say so before logging out, and offer a download first.
// 【說明】示範帳號登出會刪除資料，所以先提醒，並提供下載和轉成正式帳號。
function demoWarning() {
  const warning = element('p', 'logout-warning',
    '你現在用的是示範身分。登出後，這個身分建立的專案、任務、GDD、畫布、卡牌、牌組和展示頁都會刪除，無法復原。');
  const download = element('button', 'secondary', '下載我的資料');
  download.type = 'button';
  download.id = 'logout-download';
  const result = element('p', 'form-hint', '想留下內容，可以先下載一份備份（JSON 檔）。');
  result.id = 'logout-download-result';
  result.setAttribute('role', 'status');
  download.addEventListener('click', async () => {
    download.disabled = true;
    result.textContent = '正在整理資料…';
    try {
      const saved = await downloadMyData();
      result.textContent = `已下載 ${saved.file}（${saved.projects} 個專案、${saved.works} 件作品）。`;
    } catch (problem) {
      result.textContent = `下載失敗：${problem.message}`;
    } finally {
      download.disabled = false;
    }
  });
  const row = element('div', 'logout-download');
  row.append(download, result);
  // 需求 119: or keep everything by turning the demo identity into a Google account.
  const claim = element('a', 'secondary button-link', '改成轉成正式帳號（保留資料）');
  claim.href = 'api/auth/google/login?claim=1';
  const claimRow = element('p', 'form-hint');
  claimRow.append(claim, document.createTextNode(' 用 Google 登入，這些東西會移到你的 Google 帳號，不會刪除。'));
  return [warning, row, claimRow];
}

// 【說明】打開登出對話框。依照示範帳號或 Google 帳號，顯示不同的文字。
export function askLogout() {
  const confirm = confirmLogoutDialog();
  const demo = authState().user?.provider !== 'google';
  confirm.querySelector('#logout-title').textContent = demo ? '登出後，示範資料會刪除' : '確定要登出嗎？';
  confirm.querySelector('#logout-body').replaceChildren(...(demo ? demoWarning()
    : [element('p', '', '登出後要重新登入才能編輯；你的專案和作品都會保留在帳號裡。')]));
  const button = confirm.querySelector('#confirm-logout');
  button.dataset.label = demo ? '刪除資料並登出' : '登出';
  button.textContent = button.dataset.label;
  button.className = demo ? 'danger' : 'primary';
  confirm.querySelector('#logout-error').hidden = true;
  confirm.showModal();
  // The safe choice has the focus: the download for a demo identity, otherwise the logout itself.
  (demo ? confirm.querySelector('#logout-download') : button).focus();
}

// 【說明】頭像：有 Google 大頭貼就顯示圖片，沒有或載入失敗就顯示名字的第一個字。
function avatar(user) {
  const initial = element('span', 'account-avatar', Array.from(user.name || '?')[0]);
  initial.setAttribute('aria-hidden', 'true');
  const picture = safeAvatar(user.picture);
  if (!picture) return initial;
  const image = element('img', 'account-avatar');
  image.src = picture;
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => image.replaceWith(initial));
  return image;
}

// 【說明】找出選單的按鈕和內容。
function menuParts() {
  return { button: slot.querySelector('#account-button'), menu: slot.querySelector('#account-menu') };
}

// 【說明】打開或關閉選單。aria-expanded 是告訴螢幕報讀器目前開著還是關著。
function setMenu(open, restoreFocus = false) {
  const { button, menu } = menuParts();
  if (!button || !menu) return;
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('a, button')?.focus();
  else if (restoreFocus) button.focus();
}

// 【說明】依照登入狀態畫出帳號區：確認中、未登入、已登入三種。
function render(state) {
  if (!slot) return;
  if (state.status === 'unknown') {
    slot.replaceChildren(element('span', 'account-loading', '確認登入中…'));
    return;
  }
  if (state.status !== 'signed-in') {
    const link = element('a', 'login-link', '登入');
    link.id = 'login-link';
    link.href = slot.dataset.loginHref || 'studio.html#auth';
    if (state.status === 'error') link.title = '暫時無法確認登入狀態，可再試一次';
    slot.replaceChildren(link);
    return;
  }
  const user = state.user;
  const button = element('button', 'account-button');
  button.type = 'button';
  button.id = 'account-button';
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'account-menu');
  button.append(avatar(user), element('span', 'account-name', user.name), element('span', 'account-caret', '▾'));
  button.querySelector('.account-caret').setAttribute('aria-hidden', 'true');
  button.addEventListener('click', () => setMenu(button.getAttribute('aria-expanded') !== 'true'));

  const menu = element('div', 'account-menu');
  menu.id = 'account-menu';
  menu.hidden = true;
  const info = element('div', 'account-info');
  info.append(element('strong', '', user.name), element('small', '', providerLabel(user)),
    user.provider === 'google' ? element('small', '', user.email || 'Google 帳號')
      : element('small', 'account-demo-note', '示範身分：登出後資料會刪除'));
  const studio = element('a', 'menu-item', '我的工作室');
  studio.href = 'studio.html#my-projects';
  // 【停用】展示頁入口
  // const showcase = element('a', 'menu-item', '我的展示頁');
  // showcase.href = 'showcase.html?u=me';
  // 【停用結束】展示頁入口
  const settings = element('a', 'menu-item', '個人設定');
  settings.href = slot.dataset.settingsHref || 'studio.html#account';
  [studio, /* 【停用】 showcase, */ settings].forEach(link => link.addEventListener('click', () => setMenu(false)));
  const out = element('button', 'menu-item', '登出');
  out.type = 'button';
  out.id = 'logout-button';
  out.addEventListener('click', () => { setMenu(false); askLogout(); });
  menu.append(info, studio, /* 【停用】 showcase, */ settings, out);
  slot.replaceChildren(button, menu);
}

// 頁面上有帳號區才執行：點外面或按 Esc 關閉選單，並在登入狀態改變時重畫。
if (slot) {
  document.addEventListener('click', event => {
    if (!slot.contains(event.target)) setMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menuParts().menu && !menuParts().menu.hidden) setMenu(false, true);
  });
  render({ status: 'unknown' });
  onAuthChange(render);
  refreshAuth();
}
