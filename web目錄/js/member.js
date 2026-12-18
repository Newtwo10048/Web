// Member navigation and personal-data rights (查詢、更正、刪除).
// Every request here needs the login session: the API answers 401 otherwise.
import { authJson, authState, deleteAccount, onAuthChange, providerLabel, updateProfile } from './auth.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { $, element, formatTime } from './dom.js';
import { downloadMyData } from './export-data.js';

const MEMBER_VIEWS = {
  'my-projects': { icon: '▣', preview: '建立、編輯與刪除你的設計專案' },
  account: { icon: '⚙', preview: '查詢、更正或刪除本站保存的個人資料' }
};

let menuGeneration = 0, profileForm = null;
let page = null;  // { notify, currentView } from studio.js

function menuButton(item) {
  const button = element('button');
  button.type = 'button';
  button.dataset.view = item.cid;
  button.dataset.preview = MEMBER_VIEWS[item.cid].preview;
  const icon = element('span', '', MEMBER_VIEWS[item.cid].icon);
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon, document.createTextNode(` ${item.name}`));
  if (Number.isInteger(item.n)) button.append(element('small', '', String(item.n)));
  if (page.currentView() === item.cid) button.setAttribute('aria-current', 'page');
  return button;
}

async function refreshMenu() {
  const nav = $('#member-navigation');
  const generation = ++menuGeneration;
  if (authState().status !== 'signed-in') {
    nav.replaceChildren();  // W07: empty until the visitor signs in
    $('#member-caption').textContent = '登入後顯示';
    return;
  }
  $('#member-caption').textContent = '已登入';
  try {
    const data = await authJson('api/member/menu');
    if (generation !== menuGeneration) return;
    if (!Array.isArray(data?.items)) throw new Error('會員選單資料格式有誤。');
    nav.replaceChildren(...data.items.filter(item => MEMBER_VIEWS[item.cid]).map(menuButton));
  } catch (error) {
    if (generation === menuGeneration) nav.replaceChildren(element('p', 'nav-error', `會員選單載入失敗：${error.message}`));
  }
}

// 查詢權: what is kept, its value, and how long.
function accountRows(user) {
  const google = user.provider === 'google';
  return [
    ['顯示名稱', user.name, '保存到你刪除帳號為止；有公開內容時會顯示在你的展示頁'],
    ['展示頁', '隨機產生的展示頁代號與自我介紹；只顯示你設為公開的專案與作品', '保存到你刪除帳號為止'],
    ['登入方式', providerLabel(user), '保存到你刪除帳號為止'],
    ['Email', user.email || '未保存', google ? '只隨登入 Session 保存，登出或逾時後刪除' : '示範登入不保存'],
    ['大頭貼', user.picture ? 'Google 大頭貼網址' : '未保存', google ? '只隨登入 Session 保存' : '示範登入不保存'],
    ['Google 帳號識別碼', google ? '已保存（SHA-256 雜湊）' : '不適用', google ? '用來辨認同一位使用者；雜湊後仍屬個資' : '示範身分在登出時刪除'],
    ['帳號建立時間', formatTime(user.created_at), '保存到你刪除帳號為止'],
    ['這次 Session 到期', formatTime(user.session_expires_at), '登出、逾時或刪除帳號時刪除']
  ];
}

function renderAccount(state) {
  const signedIn = state.status === 'signed-in';
  $('#account-content').hidden = !signedIn;
  const status = $('#account-status');
  status.hidden = signedIn;
  if (!signedIn) {
    const login = element('button', 'secondary', '前往登入');
    login.type = 'button';
    login.dataset.view = 'auth';
    status.replaceChildren(document.createTextNode(state.status === 'unknown' ? '正在確認登入狀態…' : '登入後才能查詢、更正或刪除你的帳號資料。 '), login);
    return;
  }
  const user = state.user;
  $('#account-data').replaceChildren(...accountRows(user).map(cells => {
    const row = element('tr');
    cells.forEach((cell, index) => row.append(element(index ? 'td' : 'th', '', cell)));
    row.firstElementChild.scope = 'row';
    return row;
  }));
  const input = $('#profile-display_name');
  if (document.activeElement !== input) input.value = user.name;
}

async function submitProfile(event) {
  event.preventDefault();
  const submit = profileForm.querySelector('button[type=submit]');
  if (submit.disabled) return;
  $('#profile-result').textContent = '';
  if (!validateForm(profileForm)) return;
  submit.disabled = true;
  try {
    const user = await updateProfile($('#profile-display_name').value);
    clearErrors(profileForm);
    $('#profile-result').textContent = `已更新為「${user.name}」。`;
    page.notify('顯示名稱已更新。');
  } catch (error) {
    serverErrors(profileForm, error.errors);
    $('#profile-result').textContent = error.message;
  } finally { submit.disabled = false; }
}

// The same JSON file a demo logout offers.
async function downloadData() {
  const button = $('#download-data');
  if (button.disabled) return;
  button.disabled = true;
  $('#download-result').textContent = '正在整理資料…';
  try {
    const saved = await downloadMyData();
    $('#download-result').textContent = `已下載 ${saved.file}（${saved.projects} 個專案、${saved.works} 件作品）。`;
  } catch (error) {
    $('#download-result').textContent = `下載失敗：${error.message}`;
  } finally { button.disabled = false; }
}

async function confirmDeleteAccount() {
  const button = $('#confirm-delete');
  button.disabled = true;
  try {
    await deleteAccount();
    location.hash = 'overview';
    location.reload();
  } catch (error) {
    button.disabled = false;
    $('#delete-error').textContent = `刪除失敗：${error.message}`;
    $('#delete-error').hidden = false;
  }
}

export function setupMember(options) {
  page = options;
  profileForm = $('#profile-form');
  prepareForm(profileForm);
  profileForm.addEventListener('submit', submitProfile);
  $('#download-data').addEventListener('click', downloadData);
  $('#delete-account').addEventListener('click', () => {
    $('#delete-error').hidden = true;
    $('#confirm-delete-dialog').showModal();
  });
  $('#confirm-delete').addEventListener('click', confirmDeleteAccount);
  onAuthChange(state => {
    refreshMenu();
    renderAccount(state);
  });
  return { refreshMenu, showAccount: () => renderAccount(authState()) };
}
