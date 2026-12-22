// Feedback form for players (需求 90、111): feedback.html?p=REF, no login. ?playtest=1 ticks 「想參加試玩」.
import { fetchJson } from './api.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const ref = (params.get('p') || '').trim();

function status(text, isError = false) {
  $('#feedback-status').textContent = text;
  $('#feedback-status').classList.toggle('error', isError);
  $('#feedback-status').hidden = !text;
}

async function load() {
  if (!/^[A-Za-z0-9]{6,20}$/.test(ref)) { status('這個回饋表連結不完整，請向設計者再要一次。', true); return; }
  try {
    const project = await fetchJson(`api/feedback-forms/${encodeURIComponent(ref)}`);
    $('#feedback-title').textContent = `「${project.name}」試玩回饋`;
    document.title = `${project.name} — 試玩回饋`;
    if (params.get('playtest') === '1') $('[name="wants_playtest"]').checked = true;
    status('');
    $('#feedback-form').hidden = false;
  } catch (error) {
    status(error.status === 404 ? '找不到這份回饋表，連結可能已失效。' : `無法載入：${error.message}`, true);
  }
}

$('#feedback-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const body = {
    name: form.get('name').trim(), liked: form.get('liked').trim(), stuck: form.get('stuck').trim(),
    message: form.get('message').trim(), wants_playtest: form.get('wants_playtest') === 'on',
    rating: form.get('rating') ? Number(form.get('rating')) : null, website: form.get('website')
  };
  const button = event.target.querySelector('button[type=submit]');
  button.disabled = true;
  $('#feedback-error').hidden = true;
  try {
    const response = await fetch(`api/feedback-forms/${encodeURIComponent(ref)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '送出失敗，請稍後再試。');
    $('#feedback-form').hidden = true;
    status('收到了，謝謝你的回饋！');
  } catch (error) {
    $('#feedback-error').textContent = error.message;
    $('#feedback-error').hidden = false;
    button.disabled = false;
  }
});

load();
