// Header account area shared by every page:
// signed out → 「登入」; signed in → avatar button that opens 我的工作室 / 我的展示頁 / 個人設定 / 登出.
import { onAuthChange, refreshAuth, logout, safeAvatar, providerLabel } from './auth.js';
import { element } from './dom.js';

const slot = document.querySelector('#account-slot');
let dialog;

function confirmLogoutDialog() {
  if (dialog) return dialog;
  dialog = element('dialog', 'confirm-dialog');
  dialog.id = 'logout-dialog';
  dialog.setAttribute('aria-labelledby', 'logout-title');
  const title = element('h2', '', '確定要登出嗎？');
  title.id = 'logout-title';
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
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    confirm.textContent = '登出中…';
    error.hidden = true;
    try {
      await logout();
      window.location.reload();
    } catch (problem) {
      confirm.disabled = false;
      confirm.textContent = '登出';
      console.error('無法登出', problem);
      error.textContent = `登出失敗：${problem.message}`;
      error.hidden = false;
    }
  });
  const actions = element('div', 'dialog-actions');
  actions.append(cancel, confirm);
  dialog.append(title, element('p', '', '伺服器會刪除這次登入的 Session，這個瀏覽器的登入 Cookie 也會一併清除。'), error, actions);
  document.body.append(dialog);
  return dialog;
}

export function askLogout() {
  const confirm = confirmLogoutDialog();
  confirm.querySelector('#logout-error').hidden = true;
  confirm.showModal();
  confirm.querySelector('#confirm-logout').focus();
}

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

function menuParts() {
  return { button: slot.querySelector('#account-button'), menu: slot.querySelector('#account-menu') };
}

function setMenu(open, restoreFocus = false) {
  const { button, menu } = menuParts();
  if (!button || !menu) return;
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('a, button')?.focus();
  else if (restoreFocus) button.focus();
}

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
    element('small', '', user.email || '示範身分，未驗證 Email'));
  const studio = element('a', 'menu-item', '我的工作室');
  studio.href = 'studio.html#my-projects';
  const showcase = element('a', 'menu-item', '我的展示頁');
  showcase.href = 'showcase.html?u=me';
  const settings = element('a', 'menu-item', '個人設定');
  settings.href = slot.dataset.settingsHref || 'studio.html#account';
  [studio, showcase, settings].forEach(link => link.addEventListener('click', () => setMenu(false)));
  const out = element('button', 'menu-item', '登出');
  out.type = 'button';
  out.id = 'logout-button';
  out.addEventListener('click', () => { setMenu(false); askLogout(); });
  menu.append(info, studio, showcase, settings, out);
  slot.replaceChildren(button, menu);
}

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
