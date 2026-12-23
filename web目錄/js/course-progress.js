// 【說明】course-progress.js：工作室的「專案總覽」（公開專案統計與分類表格），以及註冊表單練習。
import { fetchJson } from './api.js';
import { prepareForm, validateForm, serverErrors } from './form-validation.js';
import { formatTime } from './dom.js';
import { GENRES, STAGES } from './projects.js';
const $ = selector => document.querySelector(selector);
// 【說明】建立一個有文字的元素。用 textContent 而不是 innerHTML，輸入的內容就不會被當成程式執行。
function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
// W07 dictionary: API column names and codes -> the words shown on the page.
const COLUMN_LABELS = { name: '專案名稱', genre: '類型', stage: '進度', updated_at: '最後更新' };
const VALUE_LABELS = { genre: GENRES, stage: STAGES };
// 【說明】把 API 的代號換成中文，時間換成看得懂的格式。?? 是「左邊沒有值就用右邊」。
function cellText(column, value) {
  if (column === 'updated_at') return formatTime(value);
  return VALUE_LABELS[column]?.[value] ?? String(value ?? '—');
}
let generation = 0, summaryGeneration = 0, active = 1;
let showView = null;  // from studio.js

// W05 practice: the selected dashboard card / category gets is-selected and aria-pressed.
// 【說明】標示目前選到的分類按鈕。
function markSelected() {
  document.querySelectorAll('#overview-cards [data-category], #category-nav [data-category]').forEach(button => {
    const selected = Number(button.dataset.category) === active;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

// W07: show only the first four columns of each JSON object.
// 【說明】用公開專案清單畫出表格。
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

// 【說明】讀取一個分類的專案並顯示表格（GET api/root/co/編號）。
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
    // 等待時使用者又點了別的分類，這份舊的回應就不用了。
    if (current !== generation) return;
    if (!Array.isArray(data.items)) throw Error('分類資料格式有誤。');
    $('#overview-table').append(projectTable(data.items));
    $('#overview-status').textContent = data.items.length ? `${data.items.length} 個公開專案` : '此分類還沒有專案。';
  } catch (error) { if (current === generation) $('#overview-status').textContent = error.message; }
  finally { if (current === generation) $('#overview-table').setAttribute('aria-busy', 'false'); }
}

// W07: reuse /api/root name + n for both the sidebar categories and the dashboard cards.
// 【說明】建立一個分類按鈕，按下就載入那個分類。
function categoryButton(item, target) {
  const button = node('button', '');
  button.append(node('span', item.name), node(target === '#overview-cards' ? 'strong' : 'small', String(item.n)));
  button.type = 'button'; button.dataset.category = item.cid;
  button.addEventListener('click', () => { showView('overview', false); detail(item.cid, item.name); });
  return button;
}

// 【說明】讀取統計（GET api/root），重畫總覽卡片和分類按鈕。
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
// 【說明】註冊練習：先由前端檢查，再請後端檢查，不會真的建立帳號。
async function checkRegistration(event) {
  const form = event.currentTarget;
  // 阻止表單預設的「重新載入頁面」。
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

// 【說明】由 studio.js 呼叫，裝上這個檔案的按鈕和表單事件。
export function setupCourse(openView) {
  showView = openView;
  $('#refresh-overview').addEventListener('click', refresh);
  const form = $('#registration-form');
  prepareForm(form);
  form.addEventListener('submit', checkRegistration);
  refresh();
  return refresh;
}
