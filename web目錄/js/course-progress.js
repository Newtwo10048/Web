import { fetchJson } from './trade-api.js';
import { prepareForm, validateForm, serverErrors } from './form-validation.js';
const $ = selector => document.querySelector(selector);
function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
export function setupCourse(showView) {
  let generation = 0, summaryGeneration = 0, active = 1;
  async function detail(cid, name) {
    active = cid;
    const current = ++generation;
    $('#overview-table').replaceChildren();
    $('#overview-detail-title').textContent = name;
    $('#overview-status').textContent = '正在載入分類…';
    $('#overview-table').setAttribute('aria-busy', 'true');
    try {
      const data = await fetchJson(`api/root/co/${cid}`);
      if (current !== generation) return;
      if (!Array.isArray(data.items)) throw Error('分類資料格式有誤。');
      const table = node('table', '');
      const head = node('thead', ''), row = node('tr', '');
      ['卡牌名稱', '卡況', '交易方式', '示範售價'].forEach(label => {
        const th = node('th', label); th.scope = 'col'; row.append(th);
      });
      head.append(row); table.append(head);
      const body = node('tbody', '');
      for (const item of data.items) {
        const tr = node('tr', '');
        [item.name, item.condition, item.kind === 'sale' ? '出售' : '交換', item.kind === 'sale' ? `NT$ ${item.price}` : '—'].forEach(value => tr.append(node('td', value)));
        body.append(tr);
      }
      table.append(body); $('#overview-table').append(table);
      $('#overview-status').textContent = data.items.length ? `${data.items.length} 筆公開刊登` : '此分類尚無刊登。';
    } catch (error) { if (current === generation) $('#overview-status').textContent = error.message; }
    finally { if (current === generation) $('#overview-table').setAttribute('aria-busy', 'false'); }
  }
  async function refresh() {
    const current = ++summaryGeneration;
    $('#overview-summary-status').textContent = '正在更新統計…';
    try {
      const data = await fetchJson('api/root');
      if (current !== summaryGeneration) return;
      if (!Array.isArray(data.items)) throw Error('統計資料格式有誤。');
      $('#overview-cards').replaceChildren(); $('#category-nav').replaceChildren();
      for (const item of data.items) {
        for (const target of ['#overview-cards', '#category-nav']) {
          const button = node('button', `${item.name} · ${item.n}`);
          button.type = 'button'; button.dataset.category = item.cid;
          button.addEventListener('click', () => { showView('overview', false); detail(item.cid, item.name); });
          $(target).append(button);
        }
      }
      $('#overview-summary-status').textContent = '統計來自目前的共用示範市場。';
      const selected = data.items.find(item => item.cid === active) || data.items[0];
      if (selected) await detail(selected.cid, selected.name);
    } catch (error) { if (current === summaryGeneration) $('#overview-summary-status').textContent = error.message; }
  }
  $('#refresh-overview').addEventListener('click', refresh);
  const form = $('#registration-form');
  prepareForm(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type=submit]');
    if (submit.disabled) return;
    $('#registration-result').textContent = '';
    if (!validateForm(form)) return;
    submit.disabled = true;
    try {
      const data = await fetchJson('api/forms/registration-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        username: $('#registration-username').value, email: $('#registration-email').value, password: $('#registration-password').value
      }) });
      $('#registration-result').textContent = `${data.username}，${data.message}`;
      $('#registration-password').value = '';
    } catch (error) { serverErrors(form, error.errors); $('#registration-result').textContent = error.message; }
    finally { submit.disabled = false; }
  });
  refresh();
  return refresh;
}
