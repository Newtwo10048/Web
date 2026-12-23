// 【說明】member.js：「帳號與隱私」頁：查看個人資料、改名稱、下載資料、刪除帳號。
// Member navigation and personal-data rights (查詢、更正、刪除).
// Every request here needs the login session: the API answers 401 otherwise.
import { authJson, authState, deleteAccount, onAuthChange, providerLabel, updateProfile } from './auth.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { $, element, formatTime } from './dom.js';
import { downloadMyData } from './export-data.js';

let menuGeneration = 0, profileForm = null;
let page = null;  // { notify, currentView } from studio.js

// 【說明】更新側欄「我的專案」旁邊的數字。
async function refreshMenu() {
  const count = $('#member-navigation [data-view="my-projects"] small');
  const generation = ++menuGeneration;
  if (authState().status !== 'signed-in') {
    count.hidden = true;
    return;
  }
  try {
    const data = await authJson('api/member/menu');
    if (generation !== menuGeneration) return;
    if (!Array.isArray(data?.items)) throw new Error('會員選單資料格式有誤。');
    const projects = data.items.find(item => item.cid === 'my-projects');
    count.hidden = !Number.isInteger(projects?.n);
    count.textContent = String(projects?.n ?? '');
  } catch (error) {
    if (generation === menuGeneration) count.hidden = true;
  }
}

// 查詢權: what is kept, its value, and how long.
// 【說明】個資表格的內容：項目、內容、保存多久。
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

// 【說明】依照登入狀態顯示帳號資料，或是「前往登入」。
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
  // 【停用】展示頁自我介紹
  // // Only while 帳號與隱私 is open: the first read creates the showcase row, and other views never need it.
  // if (page?.currentView() === 'account') void loadShowcaseProfile();
  // 【停用結束】展示頁自我介紹
}

// 【停用】展示頁自我介紹：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // 自我介紹 and the showcase address: edited here, shown on the showcase page.
// async function loadShowcaseProfile() {
//   try {
//     const data = await authJson('api/showcases/me');
//     if (document.activeElement !== $('#showcase-bio')) $('#showcase-bio').value = data.bio || '';
//     if (document.activeElement !== $('#showcase-handle')) $('#showcase-handle').value = data.handle || '';
//   } catch { /* the rest of the account page still works */ }
// }

// async function submitBio(event) {
//   event.preventDefault();
//   const form = event.target;
//   const submit = form.querySelector('button[type=submit]');
//   if (submit.disabled) return;
//   $('#bio-result').textContent = '';
//   if (!validateForm(form)) return;
//   submit.disabled = true;
//   try {
//     const data = await authJson('api/showcases/me', { method: 'PATCH',
//       body: { bio: $('#showcase-bio').value, handle: $('#showcase-handle').value.trim().toLowerCase() } });
//     clearErrors(form);
//     $('#showcase-handle').value = data.handle || '';
//     $('#bio-result').textContent = data.handle ? `已儲存。展示頁網址：showcase.html?u=@${data.handle}` : '已儲存。';
//     page.notify('自我介紹與網址已更新。');
//   } catch (error) {
//     serverErrors(form, error.errors);
//     $('#bio-result').textContent = error.message;
//   } finally { submit.disabled = false; }
// }
// 【停用結束】展示頁自我介紹

// 【說明】儲存新的顯示名稱。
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
// 【說明】按「下載我的資料」。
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

// 【說明】確認刪除帳號，成功後回到總覽。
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

// 【說明】由 studio.js 呼叫，裝上這一頁的事件。
export function setupMember(options) {
  page = options;
  profileForm = $('#profile-form');
  prepareForm(profileForm);
  profileForm.addEventListener('submit', submitProfile);
  // 【停用】展示頁自我介紹
  // prepareForm($('#bio-form'));
  // $('#bio-form').addEventListener('submit', submitBio);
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
