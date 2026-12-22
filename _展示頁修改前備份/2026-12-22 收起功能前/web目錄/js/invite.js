// Accept an invite link (需求 102). The token stays in the address bar only until it is read.
import { authState, refreshAuth, authJson } from './auth.js';
import { $ } from './dom.js';

const token = new URLSearchParams(location.search).get('t') || '';
const ROLE = { editor: '可以編輯', viewer: '只能看' };

async function start() {
  if (!token) { $('#invite-status').textContent = '網址裡沒有邀請碼。'; return; }
  await refreshAuth();
  if (authState().status !== 'signed-in') {
    $('#invite-status').textContent = '要先登入，才能加入專案。登入後會回到這一頁。';
    const login = $('#invite-login');
    login.href = `studio.html?next=${encodeURIComponent(`invite.html?t=${token}`)}#auth`;
    login.hidden = false;
    return;
  }
  try {
    const invite = await authJson(`api/invites/${encodeURIComponent(token)}`);
    $('#invite-title').textContent = `加入「${invite.project}」`;
    if (invite.already) {
      $('#invite-status').textContent = invite.already === 'owner' ? '這是你自己的專案。' : '你已經是這個專案的成員了。';
      const open = $('#invite-login');
      open.textContent = '打開專案';
      open.href = `project.html?id=${encodeURIComponent(invite.project_id)}`;
      open.hidden = false;
      return;
    }
    $('#invite-status').textContent = `${invite.owner || '專案擁有者'} 邀請你加入，權限是「${ROLE[invite.role]}」。加入後，你的顯示名稱會讓其他成員看到。`;
    $('#accept-invite').hidden = false;
  } catch (error) {
    $('#invite-status').textContent = error.message;
  }
}

$('#accept-invite').addEventListener('click', async () => {
  $('#accept-invite').disabled = true;
  try {
    const result = await authJson(`api/invites/${encodeURIComponent(token)}/accept`, { method: 'POST' });
    location.replace(`project.html?id=${encodeURIComponent(result.project_id)}`);
  } catch (error) {
    $('#invite-status').textContent = `加入失敗：${error.message}`;
    $('#accept-invite').disabled = false;
  }
});
void start();
