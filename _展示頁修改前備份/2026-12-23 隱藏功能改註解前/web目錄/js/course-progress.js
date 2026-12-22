import { fetchJson } from './api.js';
import { prepareForm, validateForm, serverErrors } from './form-validation.js';
import { formatTime } from './dom.js';
import { GENRES, STAGES } from './projects.js';
const $ = selector => document.querySelector(selector);
function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
// W07 dictionary: API column names and codes -> the words shown on the page.
const COLUMN_LABELS = { name: '專案名稱', genre: '類型', stage: '進度', updated_at: '最後更新' };
const VALUE_LABELS = { genre: GENRES, stage: STAGES };
function cellText(column, value) {
  if (column === 'updated_at') return formatTime(value);
  return VALUE_LABELS[column]?.[value] ?? String(value ?? '—');
}
let generation = 0, summaryGeneration = 0, active = 1;
let showView = null;  // from studio.js

// W05 practice: the selected dashboard card / category gets is-selected and aria-pressed.
function markSelected() {
  document.querySelectorAll('#overview-cards [data-category], #category-nav [data-category]').forEach(button => {
    const selected = Number(button.dataset.category) === active;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

// W07: show only the first four columns of each JSON object.
function projectTable(items) {
  const columns = items.length ? Object.keys(items[0]).slice(0, 4) : Object.keys(COLUMN_LABELS);
  const table = node('table', '');
  const head = node('thead', ''), row = node('tr', '');
  columns.forEach(column => {
    const th = node('th', COLUMN_LABELS[column] || column); th.scope = 'col'; row.append(th);
  });
  head.append(row); table.append(head);
  const body = node('tbody', '');
  for (const item of items) {
    const tr = node('tr', '');
    columns.forEach(column => tr.append(node('td', cellText(column, item[column]))));
    body.append(tr);
  }
  table.append(body);
  return table;
}

async function detail(cid, name) {
  active = cid;
  markSelected();
  const current = ++generation;
  $('#overview-table').replaceChildren();
  $('#overview-detail-title').textContent = name;
  $('#overview-status').textContent = '正在載入分類…';
  $('#overview-table').setAttribute('aria-busy', 'true');
  try {
    const data = await fetchJson(`api/root/co/${cid}`);
    if (current !== generation) return;
    if (!Array.isArray(data.items)) throw Error('分類資料格式有誤。');
    $('#overview-table').append(projectTable(data.items));
    $('#overview-status').textContent = data.items.length ? `${data.items.length} 個公開專案` : '此分類還沒有專案。';
  } catch (error) { if (current === generation) $('#overview-status').textContent = error.message; }
  finally { if (current === generation) $('#overview-table').setAttribute('aria-busy', 'false'); }
}

// W07: reuse /api/root name + n for both the sidebar categories and the dashboard cards.
function categoryButton(item, target) {
  const button = node('button', '');
  button.append(node('span', item.name), node(target === '#overview-cards' ? 'strong' : 'small', String(item.n)));
  button.type = 'button'; button.dataset.category = item.cid;
  button.addEventListener('click', () => { showView('overview', false); detail(item.cid, item.name); });
  return button;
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
        $(target).append(categoryButton(item, target));
      }
    }
    $('#overview-summary-status').textContent = '統計設為公開的設計專案（含示範資料；示範登入的專案不列入）。';
    markSelected();
    const selected = data.items.find(item => item.cid === active) || data.items[0];
    if (selected) await detail(selected.cid, selected.name);
  } catch (error) { if (current === summaryGeneration) $('#overview-summary-status').textContent = error.message; }
}

// Course practice: the server checks the form but creates no account.
async function checkRegistration(event) {
  const form = event.currentTarget;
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
}

export function setupCourse(openView) {
  showView = openView;
  $('#refresh-overview').addEventListener('click', refresh);
  const form = $('#registration-form');
  prepareForm(form);
  form.addEventListener('submit', checkRegistration);
  refresh();
  return refresh;
}
