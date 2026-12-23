// 【說明】preferences.js：個人偏好（主題、文字大小、對比）和右上角的 🔔 通知。
// Preferences (需求 122, 130) and in-site notifications (需求 123–125).
// Loaded on every page through account-menu.js. The look (theme, text size, contrast, motion) is also kept in
// localStorage so theme-boot.js can apply it before the first paint; the account copy wins once signed in.
import { authState, onAuthChange, authJson } from './auth.js';
import { $, element } from './dom.js';
import { showToast } from './toast.js';

const LOOK_KEY = 'playground-prefs';
let current = null;
let loadedFor = '';

// 【說明】把偏好套用到整個網頁，並存在瀏覽器，下次打開才不會閃一下。
export function applyLook(prefs) {
  const root = document.documentElement;
  root.style.setProperty('--font-scale', String((prefs.font_scale || 100) / 100));
  root.classList.toggle('font-scaled', (prefs.font_scale || 100) !== 100);
  root.classList.toggle('high-contrast', prefs.contrast === 'high');
  // 【停用】減少動畫
  // root.classList.toggle('reduce-motion', !!prefs.reduce_motion);
  // The theme setting is the default; the 深色模式 button still switches it for this browser.
  let chosen = null;
  try { chosen = localStorage.getItem('playground-theme'); } catch { /* storage may be blocked */ }
  if (!chosen && prefs.theme !== 'system') root.dataset.theme = prefs.theme;
  try { localStorage.setItem(LOOK_KEY, JSON.stringify({ theme: prefs.theme, font_scale: prefs.font_scale,
    contrast: prefs.contrast /* 【停用】減少動畫 , reduce_motion: prefs.reduce_motion */ })); } catch { /* storage may be blocked */ }
}

// 【停用】Email 通知的選項
// const EMAIL_KINDS = [['email_due', '任務快到期時寄信提醒（前一天和當天早上）'], ['email_weekly', '每週一寄一份摘要：上週完成了什麼、這週要到期的事'],
//   ['email_feedback', '收到新的試玩回饋時寄信通知']];

// 【說明】建立「偏好設定」卡片。
function settingsCard(data) {
  const card = element('article', 'lab-card wide prefs-card');
  card.setAttribute('aria-labelledby', 'prefs-title');
  const prefs = data.preferences;
  const option = (value, label, chosen) => `<option value="${value}" ${String(chosen) === String(value) ? 'selected' : ''}>${label}</option>`;
  card.innerHTML = `<h3 id="prefs-title">偏好設定</h3>
    <form id="prefs-form" class="prefs-form">
      <fieldset><legend>外觀</legend>
        <label>預設主題<select name="theme">${option('system', '跟著系統', prefs.theme)}${option('light', '淺色', prefs.theme)}${option('dark', '深色', prefs.theme)}</select></label>
        <label>文字大小<select name="font_scale">${option(90, '小', prefs.font_scale)}${option(100, '標準', prefs.font_scale)}${option(112, '大', prefs.font_scale)}${option(125, '特大', prefs.font_scale)}</select></label>
        <label>對比<select name="contrast">${option('normal', '標準', prefs.contrast)}${option('high', '高對比', prefs.contrast)}</select></label>
        ${/* 【停用】減少動畫 `<label class="check-field"><input type="checkbox" name="reduce_motion" ${prefs.reduce_motion ? 'checked' : ''}> 減少動畫</label>` */''}
        <p class="form-hint">語言：目前只有繁體中文。</p>
      </fieldset>
      <fieldset><legend>通知</legend>
        <p class="form-hint">站內通知會出現在右上角的 🔔。</p>
      </fieldset>${/* 【停用】Email 通知 `
        <p class="form-hint">Email 通知${data.email_available ? '會寄到你這次登入的 Google 信箱' : '只有用 Google 登入的帳號能用'}${data.smtp_configured ? '' : '；這個伺服器還沒有設定寄信，所以暫時寄不出去'}。</p>
        ${EMAIL_KINDS.map(([name, label]) => `<label class="check-field"><input type="checkbox" name="${name}" ${prefs[name] ? 'checked' : ''} ${data.email_available || data.email_saved ? '' : 'disabled'}> ${label}</label>`).join('')}
        <p class="form-hint" id="prefs-email">${data.email_saved ? `目前寄到：${data.email_saved}。打開任何一種 Email 通知時才會保存信箱；全部關掉就會刪除。` : '打開任何一種 Email 通知時才會保存信箱；全部關掉就會刪除。'}</p>
        ${data.email_saved && data.smtp_configured ? '<button type="button" class="secondary" id="test-email">寄一封測試信</button>' : ''}` */''}
      <button type="submit" class="primary">儲存偏好設定</button>
      <p id="prefs-result" role="status"></p>
    </form>`;
  const form = card.querySelector('#prefs-form');
  const values = () => ({ theme: form.elements.theme.value, font_scale: Number(form.elements.font_scale.value),
    contrast: form.elements.contrast.value /* 【停用】減少動畫 , reduce_motion: form.elements.reduce_motion.checked */ /* 【停用】Email 通知
    , ...Object.fromEntries(EMAIL_KINDS.map(([name]) => [name, form.elements[name].checked])) */ });
  // 一改選項就先預覽，還沒存到後端。
  form.addEventListener('change', event => { if (!event.target.name?.startsWith('email_')) applyLook(values()); });
  // 按儲存才送出：PUT api/preferences。
  form.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const saved = await authJson('api/preferences', { method: 'PUT', body: values() });
      current = saved;
      applyLook(saved.preferences);
      card.replaceWith(settingsCard(saved));
      showToast('偏好設定已儲存。');
    } catch (problem) {
      card.querySelector('#prefs-result').textContent = `儲存失敗：${problem.message}`;
    }
  });
  // 【停用】寄測試信
  // card.querySelector('#test-email')?.addEventListener('click', async () => {
  //   try {
  //     const result = await authJson('api/preferences/test-email', { method: 'POST' });
  //     card.querySelector('#prefs-result').textContent = `測試信已寄到 ${result.to}。`;
  //   } catch (problem) {
  //     card.querySelector('#prefs-result').textContent = problem.message;
  //   }
  // });
  return card;
}

// 【說明】把偏好設定卡片放進帳號頁；其他頁面沒有這個位置，就不做事。
function placeSettings() {
  const box = $('#account-content');
  if (!box || !current) return;
  box.querySelector('.prefs-card')?.remove();
  box.insertBefore(settingsCard(current), box.querySelector('.lab-card.wide') || null);
}

// ── 🔔 In-site notifications ─────────────────────────────────────────────────────────────────
// 【說明】把剩下的天數變成文字。
function dueText(days) {
  return days === 0 ? '今天到期' : days === 1 ? '明天到期' : days > 1 ? `${days} 天後到期` : `已逾期 ${-days} 天`;
}

// 【說明】讀取通知（GET api/notifications）並畫出 🔔 和清單。
async function drawBell() {
  const slot = $('#account-slot');
  if (!slot) return;
  let bell = $('#notify-wrap');
  if (!bell) {
    bell = element('div', 'notify-wrap');
    bell.id = 'notify-wrap';
    bell.innerHTML = '<button type="button" id="notify-button" class="notify-button" aria-expanded="false" aria-controls="notify-panel" aria-label="通知">🔔<span id="notify-count" class="notify-count" hidden></span></button><div id="notify-panel" class="notify-panel" hidden></div>';
    slot.before(bell);
    const button = bell.querySelector('#notify-button');
    const panel = bell.querySelector('#notify-panel');
    button.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      button.setAttribute('aria-expanded', String(!panel.hidden));
      // Opening the list counts as reading the mentions in it.
      // 【停用】團隊：@提及
      // if (!panel.hidden && panel.querySelector('.is-mention')) authJson('api/mentions/seen', { method: 'POST' }).catch(() => {});
    });
    document.addEventListener('click', event => {
      if (!bell.contains(event.target)) { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); button.focus(); }
    });
  }
  let data; const mentions = [];  // 【停用】@提及：永遠是空的，原本是 let
  try { data = await authJson('api/notifications'); } catch { return; }
  // 【停用】團隊：@提及
  // try { mentions = (await authJson('api/mentions')).items; } catch { /* older server */ }
  // 把任務、里程碑、回饋整理成同一種格式，下面就能一起畫。
  const items = [
    ...mentions.map(item => ({ text: `${item.author} 在留言提到你`, meta: `${item.project} · ${item.text.slice(0, 40)}`, mention: true,
      href: `project.html?id=${encodeURIComponent(item.project_id)}#kanban` })),
    ...data.tasks.map(task => ({ text: `${task.title}`, meta: `${task.project} · ${dueText(task.days)}`, late: task.days < 0,
      href: `project.html?id=${encodeURIComponent(task.project_id)}#kanban` })),
    ...data.milestones.map(item => ({ text: `◎ ${item.name}`, meta: `${item.project} · ${item.days ? `還有 ${item.days} 天` : '就是今天'}`,
      href: `project.html?id=${encodeURIComponent(item.project_id)}#progress` })),
    ...data.feedback.map(item => ({ text: `${item.pending} 則新的試玩回饋`, meta: item.project,
      href: `project.html?id=${encodeURIComponent(item.project_id)}#playtests` }))
  ];
  const count = bell.querySelector('#notify-count');
  count.hidden = !items.length;
  count.textContent = items.length > 9 ? '9+' : String(items.length);
  bell.querySelector('#notify-button').setAttribute('aria-label', items.length ? `通知：${items.length} 則` : '通知：沒有新的');
  const panel = bell.querySelector('#notify-panel');
  panel.replaceChildren(element('h2', '', '需要注意'));
  if (!items.length) { panel.append(element('p', 'form-hint', '目前沒有快到期的任務或新的回饋。')); return; }
  const list = element('ul');
  items.slice(0, 20).forEach(item => {
    const row = element('li', item.late ? 'is-late' : item.mention ? 'is-mention' : '');
    const link = element('a');
    link.href = item.href;
    link.append(element('strong', '', item.text), element('small', '', item.meta));
    row.append(link);
    list.append(row);
  });
  panel.append(list);  // 【停用】Email 通知的提示
}

// 【說明】登入狀態改變時執行：登入就讀取偏好和通知，登出就移除 🔔。
async function load(state) {
  if (state.status !== 'signed-in') {
    $('#notify-wrap')?.remove();
    loadedFor = '';
    return;
  }
  if (loadedFor === state.user.name + state.user.session_expires_at) { placeSettings(); return; }
  loadedFor = state.user.name + state.user.session_expires_at;
  try {
    current = await authJson('api/preferences');
    applyLook(current.preferences);
    placeSettings();
  } catch { /* the page works without preferences */ }
  void drawBell();
}

onAuthChange(load);
if (authState().status !== 'unknown') void load(authState());
// The account page is drawn after the session check; put the card back when it is redrawn.
new MutationObserver(() => { if ($('#account-content') && !$('#account-content .prefs-card')) placeSettings(); })
  .observe(document.body, { childList: true, subtree: true });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { /* pages work without it */ });
