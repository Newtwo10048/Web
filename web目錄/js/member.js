// W06/W07 member navigation and W09 personal-data rights (查詢、更正、刪除).
// Every request here needs the login session: the API answers 401 otherwise.
import { authJson, authState, deleteAccount, onAuthChange, providerLabel, refreshAuth, updateProfile } from './auth.js';
import { prepareForm, validateForm, serverErrors, clearErrors } from './form-validation.js';
import { $, element, formatTime } from './lab-tools.js';

const MEMBER_VIEWS = {
  'my-listings': { icon: '▣', preview: '登入期間發布的刊登' },
  account: { icon: '⚙', preview: '查詢、更正或刪除本站保存的個人資料' }
};

export function setupMember({ notify, currentView }) {
  let menuGeneration = 0, listingGeneration = 0;
  const profileForm = $('#profile-form');
  prepareForm(profileForm);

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
      nav.replaceChildren(...data.items.filter(item => MEMBER_VIEWS[item.cid]).map(item => {
        const button = element('button');
        button.type = 'button';
        button.dataset.view = item.cid;
        button.dataset.preview = MEMBER_VIEWS[item.cid].preview;
        const icon = element('span', '', MEMBER_VIEWS[item.cid].icon);
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon, document.createTextNode(` ${item.name}`));
        if (Number.isInteger(item.n)) button.append(element('small', '', String(item.n)));
        if (currentView() === item.cid) button.setAttribute('aria-current', 'page');
        return button;
      }));
    } catch (error) {
      if (generation === menuGeneration) nav.replaceChildren(element('p', 'nav-error', `會員選單載入失敗：${error.message}`));
    }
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
    const google = user.provider === 'google';
    const rows = [
      ['顯示名稱', user.name, '保存到你刪除帳號為止'],
      ['登入方式', providerLabel(user), '保存到你刪除帳號為止'],
      ['Email', user.email || '未保存', google ? '只隨登入 Session 保存，登出或逾時後刪除' : '示範登入不保存'],
      ['大頭貼', user.picture ? 'Google 大頭貼網址' : '未保存', google ? '只隨登入 Session 保存' : '示範登入不保存'],
      ['Google 帳號識別碼', google ? '已保存（SHA-256 雜湊）' : '不適用', google ? '用來辨認同一位使用者；雜湊後仍屬個資' : '示範身分在登出時刪除'],
      ['帳號建立時間', formatTime(user.created_at), '保存到你刪除帳號為止'],
      ['這次 Session 到期', formatTime(user.session_expires_at), '登出、逾時或刪除帳號時刪除']
    ];
    $('#account-data').replaceChildren(...rows.map(cells => {
      const row = element('tr');
      cells.forEach((cell, index) => row.append(element(index ? 'td' : 'th', '', cell)));
      row.firstElementChild.scope = 'row';
      return row;
    }));
    const input = $('#profile-display_name');
    if (document.activeElement !== input) input.value = user.name;
  }

  async function showMyListings() {
    const generation = ++listingGeneration;
    const table = $('#my-listings-table');
    const status = $('#my-listings-status');
    if (authState().status === 'unknown') await refreshAuth();
    if (authState().status !== 'signed-in') {
      table.replaceChildren();
      status.textContent = '登入後才能查看「我的刊登」。';
      return;
    }
    status.textContent = '正在載入我的刊登…';
    table.setAttribute('aria-busy', 'true');
    try {
      const data = await authJson('api/member/listings');
      if (generation !== listingGeneration) return;
      if (!Array.isArray(data?.items)) throw new Error('刊登資料格式有誤。');
      const grid = element('table');
      const head = element('tr');
      ['卡牌名稱', '卡況', '交易方式', '示範售價', '刊登時間'].forEach(label => {
        const cell = element('th', '', label);
        cell.scope = 'col';
        head.append(cell);
      });
      const thead = element('thead');
      thead.append(head);
      const body = element('tbody');
      data.items.forEach(item => {
        const row = element('tr');
        [item.name, item.condition, item.kind === 'sale' ? '出售' : '交換', item.kind === 'sale' ? `NT$ ${item.price}` : '—', formatTime(item.created_at)]
          .forEach(value => row.append(element('td', '', value)));
        body.append(row);
      });
      grid.append(thead, body);
      table.replaceChildren(...(data.items.length ? [grid] : []));
      status.textContent = data.items.length ? `${data.items.length} 筆刊登屬於你的帳號。` : '還沒有刊登。按「＋ 刊登卡牌」發布第一張。';
    } catch (error) {
      if (generation === listingGeneration) status.textContent = error.message;
    } finally {
      if (generation === listingGeneration) table.setAttribute('aria-busy', 'false');
    }
  }

  profileForm.addEventListener('submit', async event => {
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
      notify('顯示名稱已更新。');
    } catch (error) {
      serverErrors(profileForm, error.errors);
      $('#profile-result').textContent = error.message;
    } finally { submit.disabled = false; }
  });

  $('#delete-account').addEventListener('click', () => {
    $('#delete-error').hidden = true;
    $('#confirm-delete-dialog').showModal();
  });
  $('#confirm-delete').addEventListener('click', async () => {
    const button = $('#confirm-delete');
    button.disabled = true;
    try {
      await deleteAccount();
      location.hash = 'market';
      location.reload();
    } catch (error) {
      button.disabled = false;
      $('#delete-error').textContent = `刪除失敗：${error.message}`;
      $('#delete-error').hidden = false;
    }
  });

  onAuthChange(state => {
    refreshMenu();
    renderAccount(state);
    if (currentView() === 'my-listings') showMyListings();
  });
  return { refreshMenu, showMyListings, showAccount: () => renderAccount(authState()) };
}
