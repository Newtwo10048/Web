// Print view of a project's GDD or rule book (需求 40、41). Owner only; everything is inserted as text.
import { authJson, refreshAuth, authState } from './auth.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const projectId = params.get('id') || '';
let mode = params.get('mode') === 'rulebook' ? 'rulebook' : 'gdd';
const BUILT_IN = [['idea', '初步想法'], ['premise', '一句話概念'], ['world', '世界觀與故事'], ['gameplay', '核心玩法'],
  ['mechanics', '規則與系統'], ['audience', '目標玩家']];
// A rule book reads in play order: what the game is, what is in the box, setup, a turn, the rules, examples, FAQ.
const RULEBOOK_ORDER = [['premise', '遊戲概述'], ['配件'], ['遊戲準備'], ['gameplay', '遊戲流程'], ['mechanics', '規則'],
  ['範例回合'], ['常見問題'], ['world', '故事背景']];
let data = null;

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

// Plain text from the GDD's Markdown: bold and italics marks, pictures and [[卡牌]] brackets are dropped.
const plain = text => text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1（$2）').replace(/\[\[([^\]]+)\]\]/g, '「$1」');

function paragraphs(text) {
  const lines = text.split('\n');
  const out = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) { out.push(el(`h${heading[1].length + 2}`, plain(heading[2]))); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const table = el('table');
      let header = true;
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        const cells = lines[index].trim().slice(1, -1).split('|').map(cell => cell.trim());
        if (!cells.every(cell => /^:?-{2,}:?$/.test(cell))) {
          const row = el('tr');
          cells.forEach(cell => row.append(el(header ? 'th' : 'td', plain(cell))));
          table.append(row);
          header = false;
        }
        index++;
      }
      index--;
      out.push(table);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) { out.push(el('p', `• ${plain(line.replace(/^\s*([-*]|\d+\.)\s+/, ''))}`, 'bullet')); continue; }
    out.push(el('p', plain(line)));
  }
  return out;
}

function sections() {
  const { workspace } = data;
  const texts = new Map(BUILT_IN.map(([key, title]) => [key, { title, text: key === 'idea' ? workspace.idea : workspace.gdd?.[key] || '' }]));
  (workspace.sections || []).forEach(section => texts.set(section.id, { title: section.title, text: section.text }));
  const hidden = new Set(workspace.hidden || []);
  if (mode === 'rulebook') {
    const byTitle = new Map((workspace.sections || []).map(section => [section.title, section]));
    return RULEBOOK_ORDER.map(([keyOrTitle, title]) => title
      ? { title, text: texts.get(keyOrTitle)?.text || '' }
      : { title: keyOrTitle, text: byTitle.get(keyOrTitle)?.text || '' }).filter(item => item.text);
  }
  const keys = [...texts.keys()];
  const order = [...(workspace.order || []).filter(key => texts.has(key)), ...keys.filter(key => !(workspace.order || []).includes(key))];
  return order.filter(key => !hidden.has(key)).map(key => texts.get(key)).filter(item => item.text);
}

function render() {
  const { project, workspace, cards } = data;
  const doc = $('#document');
  document.title = `${project.name} — ${mode === 'rulebook' ? '規則書' : '設計文件'}`;
  const parts = [el('h1', project.name), el('p', mode === 'rulebook'
    ? [project.players_min || project.players_max ? `${project.players_min || ''}${project.players_max && project.players_max !== project.players_min ? `–${project.players_max}` : ''} 人` : '',
      project.play_minutes ? `${project.play_minutes} 分鐘` : '', project.age_min ? `${project.age_min} 歲以上` : ''].filter(Boolean).join(' · ') || '規則書'
    : `設計文件 · ${new Date().toLocaleDateString('zh-TW')}`, 'subtitle')];
  const list = sections();
  if (!list.length) parts.push(el('p', mode === 'rulebook' ? '還沒有規則書內容。在工作區按「＋ 規則書章節」加入配件、遊戲準備、範例回合和常見問題。' : '還沒有內容。'));
  for (const section of list) {
    const block = el('section');
    block.append(el('h2', section.title), ...paragraphs(section.text));
    parts.push(block);
  }
  if (workspace.glossary?.length) {
    const block = el('section');
    const table = el('table');
    table.append(Object.assign(el('tr'), { innerHTML: '' }));
    table.lastChild.append(el('th', '名詞'), el('th', '說明'));
    workspace.glossary.forEach(entry => { const row = el('tr'); row.append(el('td', entry.term), el('td', entry.definition)); table.append(row); });
    block.append(el('h2', '名詞表'), table);
    parts.push(block);
  }
  if ($('#with-cards').checked && cards.length) {
    const block = el('section', '', 'cards');
    const table = el('table');
    const head = el('tr');
    head.append(el('th', '名稱'), el('th', '類型'), el('th', '費用'), el('th', '效果'));
    table.append(head);
    cards.forEach(card => {
      const row = el('tr');
      row.append(el('td', card.name), el('td', card.type), el('td', String(card.cost)), el('td', card.effect || ''));
      table.append(row);
    });
    block.append(el('h2', '卡牌清單'), table);
    parts.push(block);
  }
  doc.replaceChildren(...parts);
}

async function load() {
  $('#back-link').href = `project.html?id=${encodeURIComponent(projectId)}#ideas`;
  document.querySelector(`[name="mode"][value="${mode}"]`).checked = true;
  if (authState().status === 'unknown') await refreshAuth();
  if (authState().status !== 'signed-in') { $('#document').replaceChildren(el('p', '請先登入。')); return; }
  try {
    const [projects, workspace, works] = await Promise.all([authJson('api/member/projects'),
      authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`), authJson('api/works')]);
    const project = projects.items.find(item => item.id === projectId);
    if (!project) throw new Error('找不到這個專案。');
    data = { project, workspace, cards: works.items.filter(work => work.kind === 'card' && work.project_id === projectId) };
    render();
  } catch (error) {
    $('#document').replaceChildren(el('p', `無法載入：${error.message}`));
  }
}

$('#print-now').addEventListener('click', () => print());
document.querySelectorAll('[name="mode"]').forEach(radio => radio.addEventListener('change', () => { mode = radio.value; if (data) render(); }));
$('#with-cards').addEventListener('change', () => { if (data) render(); });
load();
