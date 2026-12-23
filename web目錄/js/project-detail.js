// 【說明】專案工作區（project.html）的程式。檔案很長，但結構重複，照分頁看就好：
//   設定與變數 → GDD → 看板 → 存檔 → 載入 → 試玩 → 回饋 → 版本 → 總覽
// 函式名稱的規則：
//   render… 把資料畫到畫面　　load… 向後端讀資料　　save… 存到後端　　addEventListener 等使用者操作
// Project workspace: 「今天」 (where the project is and the one next step), ideas and GDD, kanban tasks, playtests,
// versions, and three phases (js/phases.js) that switch freely from the left sidebar (no criteria, no reason). Text fields save
// themselves; nothing on screen reports routine saves, only problems and conflicts.
import { authJson, authState, loginHref, refreshAuth } from './auth.js';
import { csrfHeaders } from './api.js';
import { element } from './dom.js';
import { PHASES, PHASE_STAGE, STAGE_LABELS, phaseNames, phaseOf, stageLabel, defaultPhaseNames } from './phases.js';
import { showToast } from './toast.js';
import './site-nav.js';
// import { renderLog } from './log-media.js';  // 【停用】開發日誌
import { formatPlayers, parsePlayers } from './players.js';

// $ 是自己取的簡寫：$('#task-form') 就是找出 id 為 task-form 的元素。
const $ = selector => document.querySelector(selector);
// 從網址 project.html?id=xxx 取出專案編號。|| '' 是「沒有就用空字串」。
const projectId = new URLSearchParams(location.search).get('id') || '';
const thisPage = `project.html?id=${encodeURIComponent(projectId)}`;
// The header 「登入」 link comes back to this workspace after signing in.
if ($('#account-slot')) $('#account-slot').dataset.loginHref = loginHref(thisPage);
const columns = [
  { id: 'todo', title: '待辦' },
  { id: 'doing', title: '進行中' },
  { id: 'done', title: '已完成' }
];
const STAGES = ['idea', 'prototype', 'playtest', 'production', 'done'];
const GENRES = { card: '卡牌遊戲', board: '桌上遊戲', video: '電子遊戲' };
// Five stage keys on the server, three phases on screen: STAGE_NAMES follows the game type and the project's own
// phase names (需求 67), e.g. prototype and playtest are both 「原型迭代」, production is 「發佈準備中」.
const STAGE_NAMES = { ...STAGE_LABELS };
let versions = null;             // { current: {number, name, started_at, counts}, items: [finished…] } (version_api.py)
let progress = null;             // milestones, stage names, rounds, stats and the retrospective (progress_api.py)
// 【停用】階段提醒的內容
// // Shown after switching stages, as a reminder only: nothing here is required.
// const STAGE_TIPS = {
//   explore: ['用一句話寫下核心體驗', '列出 2–3 款想參考的遊戲', '在靈感畫布畫出核心循環'],
//   iterate: ['做出一版最短、可以玩完一局的原型', '找 3–5 位測試者試玩，每場記下卡住的地方', '把試玩決定轉成任務，改完就完成這一版'],
//   release: ['定稿規則書和範例回合', '完成卡面和美術', '準備印刷檔，更新展示頁的介紹'],
//   done: ['回顧做得好的地方和要改進的地方', '更新展示頁的一句話介紹', '之後的更新也可以一版一版做']
// };
// const VIDEO_TIPS = {
//   iterate: ['做出能玩的核心循環（垂直切片）', '找人實際玩一輪，記下卡住和出錯的地方', '把回饋轉成任務，修完就完成這一版'],
//   release: ['修掉會擋住遊玩的錯誤', '準備商店頁、截圖和預告', '打包上線版本，更新展示頁']
// };
// // What a phase usually involves, in the words of this project's game type.
// function stageTips(stage) {
//   const key = stage === 'done' ? 'done' : phaseOf(stage);
//   return (project?.genre === 'video' && VIDEO_TIPS[key]) || STAGE_TIPS[key];
// }
// 【停用結束】階段提醒的內容
// 以下是這一頁共用的資料：workspace 是 GDD、project 是專案基本資料、workflow 有階段和版本時間、tasks 是任務。
let workspace = null;
let project = null;
let workflow = null;
let tasks = [];
let workflowBusy = false;
// let reminderTaskIds = [];  // 【停用】階段提醒
//        // the unfinished tasks the stage reminder is asking about
let playtests = [];             // playtest records, newest first (playtest_api.py)
// 【停用】開發日誌
// let devlogs = [];               // development log, newest first (devlog_api.py)
// let editingDevlog = null;       // the entry the form is editing, or null for a new one
const TOOL_PANELS = { /* 【停用】靈感畫布 canvas: 'canvas', */ decks: 'decks' };  // tabs that show a design tool in a frame
// const MAX_FILE_BYTES = 5 * 1024 * 1024;  // 【停用】素材庫、任務附件
// const MAX_LINKS = 10;  // 【停用】任務參考網址
// Autosave for the GDD and repository forms: no save buttons, like a design tool.
// 停止打字 800 毫秒（0.8 秒）後自動儲存。
const AUTOSAVE_DELAY = 800;
const GDD_FIELDS = ['premise', 'world', 'gameplay', 'mechanics', 'audience'];
// 【停用】版本控制
// const REPOSITORY_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
let workspaceDirty = false;     // something typed is not on the server yet (beforeunload asks first)
let savedSnapshot = '';         // the form content the server has, as JSON
let autosaveTimer = 0;
let workspaceSaving = false;
let workspaceConflict = false;  // another tab saved first: autosave waits for the person to choose
let autosaveErrorShown = false;

// 【說明】在頁面上方顯示訊息；isError = true 時用錯誤樣式。
function setStatus(message, isError = false) {
  const status = $('#workspace-status');
  status.textContent = message;
  status.dataset.message = message;  // 讓 mvp.css 能收起特定訊息
  status.classList.toggle('error', isError);
  status.hidden = !message;
}

// 【說明】還沒登入時，顯示「前往登入」的連結。
function showLoginPrompt() {
  const status = $('#workspace-status');
  status.replaceChildren(document.createTextNode('登入後才能查看與編輯專案工作區。 '));
  const link = element('a', '', '前往登入');
  link.href = loginHref(thisPage);
  status.append(link);
  status.hidden = false;
}

// 【說明】切換分頁：只是把其他分頁 hidden，並沒有換頁。
function setTab(tab, focus = false, updateHash = true) {
  // querySelectorAll 找出全部符合的元素，[...] 把它們放進陣列。
  const tabs = [...document.querySelectorAll('[role=tab]')];
  if (!tabs.some(button => button.dataset.panel === tab)) return;
  tabs.forEach(button => {
    const selected = button.dataset.panel === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  });
  document.querySelectorAll('.workspace-panel').forEach(panel => {
    panel.hidden = panel.id !== `panel-${tab}`;
  });
  document.body.classList.toggle('tool-open', tab in TOOL_PANELS);
  if (tab in TOOL_PANELS) openTool(tab);
  if (tab === 'progress' && progress) void loadProgress();
  if ((tab === 'today' || tab === 'progress') && versions) void loadVersions();   // the counts move as work is done
  // 【停用】開發歷程、素材庫、團隊
  // if (tab === 'progress') void loadDevelopmentHistory();
  // if (tab === 'assets') void loadAssets();   // 「用在」 follows edits made in the GDD, canvas or cards
  // if (tab === 'team' && teamData) { void loadTeam(); void loadTeamActivity(); }
  // 【停用結束】開發歷程、素材庫、團隊
  if (updateHash && location.hash !== `#${tab}`) location.hash = tab;
}

// The canvas and the cards & decks run in a frame (index.html?embed=1), filtered to this project, so the
// tools work inside the workspace without a page change. The frame is made the first time it is shown.
// 【說明】「卡牌與牌組」分頁：第一次打開時，才用 iframe 把 index.html 嵌進來。
function openTool(tab) {
  const panel = $(`#panel-${tab}`);
  if (!panel || panel.querySelector('iframe') || !projectId) return;
  const frame = document.createElement('iframe');
  frame.className = 'tool-frame';
  frame.title = tab === 'canvas' ? '靈感畫布' : '卡牌與牌組';
  frame.src = `./?embed=1&project=${encodeURIComponent(projectId)}#${TOOL_PANELS[tab]}`;
  panel.append(frame);
}

// 【說明】把 GDD 表單上的內容收集成一個物件，準備送給後端。
function formContent() {
  const ideas = $('#ideas-form');
  // const source = new FormData($('#source-form'));  // 【停用】版本控制
  const value = name => (ideas.elements.namedItem(name)?.value || '').trim();
  const sections = [...ideas.querySelectorAll('.gdd-section[data-custom]')].map(section => ({
    id: section.dataset.key, title: section.querySelector('[data-section-title]').value.trim() || '未命名章節',
    text: section.querySelector('textarea').value.trim() }));
  return normalizeWriting({
    idea: value('idea'),
    gdd: Object.fromEntries(GDD_FIELDS.map(field => [field, value(field)])),
    sections,
    order: [...ideas.querySelectorAll('.gdd-section')].map(section => section.dataset.key),
    hidden: [...gddState.hidden],
    section_status: { ...gddState.status },
    glossary: [...ideas.querySelectorAll('.glossary-row')].map(row => ({
      term: row.querySelector('[data-term]').value.trim(), definition: row.querySelector('[data-definition]').value.trim(),
      avoid: row.querySelector('[data-avoid]').value.split(/[,，、\s]+/).map(word => word.trim()).filter(Boolean).slice(0, 5)
    })).filter(entry => entry.term),
    // 【停用】版本控制：表單收起了，原樣送回已儲存的值，資料才不會被清掉
    // repository_url: source.get('repository_url').trim().replace(/\/+$/, ''),
    // branch: source.get('branch').trim()
    repository_url: workspace.repository_url || '', branch: workspace.branch || 'main'
  });
}

// The same shape for what is on screen and what the server has, so "nothing changed" compares equal:
// the default order and only the marks of sections that exist.
// 【說明】把 GDD 整理成固定的格式。畫面上的和伺服器給的都經過它，才能直接比較有沒有改過。
function normalizeWriting(data) {
  const keys = [...BUILT_IN_SECTIONS.map(([key]) => key), ...(data.sections || []).map(section => section.id)];
  const order = (data.order || []).filter(key => keys.includes(key));
  const full = [...order, ...keys.filter(key => !order.includes(key))];
  const status = Object.fromEntries(Object.entries(data.section_status || {}).filter(([key, value]) => keys.includes(key) && value === 'done').sort());
  return {
    idea: data.idea || '', gdd: Object.fromEntries(GDD_FIELDS.map(field => [field, data.gdd?.[field] || ''])),
    sections: (data.sections || []).map(({ id, title, text }) => ({ id, title, text: text || '' })),
    order: full.join() === keys.join() ? [] : full,
    hidden: (data.hidden || []).filter(key => keys.includes(key)).sort(),
    section_status: status,
    glossary: (data.glossary || []).map(({ term, definition, avoid }) => ({ term, definition: definition || '', avoid: avoid || [] })),
    repository_url: data.repository_url || '', branch: data.branch || ''
  };
}

// 【停用】版本控制：倉庫網址檢查
// // The server takes public HTTPS links from GitHub, GitLab or Bitbucket; a half-typed link waits instead of failing.
// function repositoryProblem({ repository_url: url, branch }) {
//   if (!branch) return '主要分支不可空白。';
//   if (!/^[A-Za-z0-9._/-]{1,80}$/.test(branch)) return '分支名稱只能用英數字與 . _ / -。';
//   if (!url) return '';
//   try {
//     const parsed = new URL(url);
//     if (parsed.protocol === 'https:' && REPOSITORY_HOSTS.has(parsed.hostname) && !parsed.username
//         && !parsed.password && parsed.pathname.replace(/\//g, '')) return '';
//   } catch {}
//   return '倉庫網址還不完整，或不是 GitHub、GitLab、Bitbucket 的 HTTPS 網址；改好後會自動儲存。';
// }

// // What autosave sends: while the repository fields are invalid, the GDD still saves with the last saved link.
// function contentToSave() {
//   const content = formContent();
//   const problem = repositoryProblem(content);
//   if (problem) {
//     content.repository_url = workspace.repository_url;
//     content.branch = workspace.branch;
//   }
//   return { content, problem };
// }
// 【停用結束】版本控制：倉庫網址檢查

// 【說明】目前表單上要儲存的內容。
const contentToSave = () => ({ content: formContent(), problem: '' });  // 停用倉庫欄位後的版本

// 【說明】變成 JSON 文字，方便比較兩份內容是否相同。
function snapshotOf(saved) {
  return JSON.stringify(normalizeWriting(saved));
}

// 【說明】比較目前內容和上次儲存的內容，更新「儲存中／已儲存／失敗」的文字。
function showSaveHints() {
  if (!workspace) return;
  const { content, problem } = contentToSave();
  workspaceDirty = JSON.stringify(content) !== savedSnapshot || Boolean(problem) || workspaceConflict;
  // 【停用】版本控制
  // const hint = $('#repository-problem');
  // hint.textContent = problem;
  // hint.hidden = !problem;
  // 【停用結束】版本控制
  const saveState = $('#workspace-save-state');
  saveState.hidden = false;
  saveState.textContent = workspaceConflict ? '有儲存衝突' : autosaveErrorShown ? '儲存失敗，內容尚在此頁' : workspaceSaving ? '儲存中…' : workspaceDirty ? '有尚未儲存的變更' : '已儲存';
}

// ── GDD sections (需求 35–44) ──────────────────────────────────────────────────────────────────
const BUILT_IN_SECTIONS = [['idea', '初步想法', 2000, '這個遊戲最想帶給玩家什麼體驗？'],
  ['premise', '一句話概念', 2000, '用一句話描述遊戲的核心概念。'], ['world', '世界觀與故事', 4000, '世界背景、角色、衝突與故事脈絡。'],
  ['gameplay', '核心玩法', 4000, '玩家做什麼？遊戲如何開始、進行與結束？'], ['mechanics', '規則與系統', 4000, '主要規則、資源、成長與勝敗條件。'],
  ['audience', '目標玩家', 1000, '目標族群、遊玩情境與平台。']];
// 【停用】規則書章節
// const RULEBOOK_SECTIONS = ['配件', '遊戲準備', '範例回合', '常見問題'];
const gddState = { hidden: new Set(), status: {}, preview: new Set() };

// 【說明】建立一個 GDD 章節：標題、字數、預覽按鈕、文字框。
function sectionElement(key, title, text, { custom = false, max = 8000, placeholder = '' } = {}) {
  const section = element('section', 'gdd-section');
  section.dataset.key = key;
  if (custom) section.dataset.custom = '';
  const head = element('header', 'gdd-section-head');
  if (custom) {
    const name = element('input', 'gdd-section-title');
    name.value = title;
    name.maxLength = 40;
    name.dataset.sectionTitle = key;
    name.setAttribute('aria-label', '章節名稱');
    head.append(name);
  } else head.append(element('h3', '', title));
  // 【停用】GDD 章節的草稿／完成
  // const done = gddState.status[key] === 'done';
  // const status = smallButton(done ? '✓ 完成' : '草稿', { sectionStatus: key }, done ? 'secondary is-done' : 'secondary');
  // status.setAttribute('aria-pressed', String(done));
  // status.title = '切換「草稿／完成」';
  // 【停用結束】GDD 章節的草稿／完成
  head.append(element('small', 'gdd-count'), // 【停用】草稿／完成 status,
    smallButton(gddState.preview.has(key) ? '編輯' : '預覽', { sectionPreview: key }),
    // 【停用】章節順序、插入圖片
    // smallButton('↑', { sectionUp: key }), smallButton('↓', { sectionDown: key }),
    // smallButton('插入圖片', { sectionImage: key }),
    smallButton(custom ? '刪除' : '隱藏', { [custom ? 'sectionDelete' : 'sectionHide']: key }));
  const area = element('textarea');
  area.name = custom ? `section-${key}` : key;
  area.rows = key === 'idea' || key === 'premise' || key === 'audience' ? 3 : 5;
  area.maxLength = max;
  area.placeholder = placeholder || 'Markdown 可用：# 標題、- 清單、**粗體**、| 表格 |；[[卡牌名稱]] 會連到卡牌。';
  area.value = text;
  area.setAttribute('aria-label', title);
  const preview = element('div', 'gdd-preview');
  preview.hidden = !gddState.preview.has(key);
  area.hidden = gddState.preview.has(key);
  const foot = element('div', 'gdd-section-foot');
  // 【停用】GDD 選取文字轉成任務
  // const toTask = element('button', 'link-button gdd-task', '→ 選取的文字轉成任務');
  // toTask.type = 'button';
  // toTask.dataset.gddTask = custom ? `section-${key}` : key;
  // 【停用結束】GDD 選取文字轉成任務
  foot.append(/* 【停用】 toTask, */ element('span', 'gdd-warnings'));
  section.append(head, area, preview, foot);
  if (preview.hidden === false) preview.replaceChildren(...renderMarkdown(text));
  return section;
}

// 【說明】依照順序畫出所有 GDD 章節和名詞表。
function renderIdeas() {
  gddState.hidden = new Set(workspace.hidden || []);
  gddState.status = { ...(workspace.section_status || {}) };
  const sections = new Map(BUILT_IN_SECTIONS.map(([key, title, max, placeholder]) => [key,
    sectionElement(key, title, key === 'idea' ? workspace.idea || '' : workspace.gdd?.[key] || '', { max, placeholder })]));
  (workspace.sections || []).forEach(section => sections.set(section.id, sectionElement(section.id, section.title, section.text, { custom: true })));
  const order = [...(workspace.order || []).filter(key => sections.has(key)), ...[...sections.keys()].filter(key => !(workspace.order || []).includes(key))];
  $('#gdd-sections').replaceChildren(...order.map(key => sections.get(key)));
  renderGlossary(workspace.glossary || []);
  refreshGdd();
}

// 【說明】名詞表的一列。
function glossaryRow(entry = { term: '', definition: '', avoid: [] }) {
  const row = element('div', 'glossary-row');
  const term = element('input');
  term.dataset.term = '';
  term.maxLength = 20;
  term.placeholder = '名詞';
  term.value = entry.term;
  const definition = element('input');
  definition.dataset.definition = '';
  definition.maxLength = 200;
  definition.placeholder = '說明';
  definition.value = entry.definition || '';
  const avoid = element('input');
  avoid.dataset.avoid = '';
  avoid.maxLength = 110;
  avoid.placeholder = '不要寫成（逗號分開）';
  avoid.value = (entry.avoid || []).join('、');
  const remove = element('button', 'link-remove', '×');
  remove.type = 'button';
  remove.dataset.removeTerm = '';
  remove.setAttribute('aria-label', '移除這個名詞');
  row.append(term, definition, avoid, remove);
  return row;
}

// 【說明】畫出整個名詞表。
function renderGlossary(entries) {
  $('#glossary-rows').replaceChildren(...entries.map(glossaryRow));
  $('#glossary-count').textContent = entries.length ? `${entries.length} 個名詞` : '';
}

// 需求 44: characters (a CJK character counts as one word) and reading time at about 400 words a minute.
// 【說明】計算字數：中文一個字算一個，英文一個單字算一個。
function wordCount(text) {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const latin = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

// 【說明】打字時更新：每章字數、名詞用錯的提醒、隱藏了幾章。
function refreshGdd() {
  const glossary = formContent().glossary;
  // let total = 0, done = 0, shown = 0;  // 【停用】GDD 字數統計
  for (const section of document.querySelectorAll('#gdd-sections .gdd-section')) {
    const key = section.dataset.key;
    const text = section.querySelector('textarea').value;
    const words = wordCount(text);
    // total += gddState.hidden.has(key) ? 0 : words;  // 【停用】GDD 字數統計
    section.hidden = gddState.hidden.has(key);
    // 【停用】GDD 字數統計
    // if (!section.hidden && getComputedStyle(section).display !== 'none') { shown++; if (gddState.status[key] === 'done') done++; }
    section.querySelector('.gdd-count').textContent = words ? `${words} 字` : '';
    // 需求 42: words the glossary says not to use.
    const warnings = glossary.flatMap(entry => entry.avoid.filter(word => text.includes(word)).map(word => `「${word}」應寫成「${entry.term}」`));
    section.querySelector('.gdd-warnings').textContent = warnings.length ? `⚠ ${warnings.join('、')}` : '';
  }
  // 【停用】GDD 字數統計
  // const statusButton = document.querySelector('#gdd-sections [data-section-status]');
  // const statusShown = !statusButton || getComputedStyle(statusButton).display !== 'none';
  // 【停用結束】GDD 字數統計
  const hiddenCount = gddState.hidden.size;
  $('#gdd-summary').replaceChildren();
  // 【停用】GDD 字數統計
  // $('#gdd-summary').replaceChildren(document.createTextNode(`共 ${total.toLocaleString()} 字，約 ${Math.max(1, Math.ceil(total / 400))} 分鐘讀完${statusShown ? ` · 完成 ${done}/${shown} 章` : ` · ${shown} 章`}`));
  if (hiddenCount) {
    const show = smallButton(`顯示隱藏的 ${hiddenCount} 章`, { showHidden: '1' }, 'link-button');
    $('#gdd-summary').append(show);
  }
  $('#glossary-count').textContent = glossary.length ? `${glossary.length} 個名詞` : '';
}

// 需求 36、37、43: a small Markdown preview — headings, lists, bold, italics, tables, links, pictures from this
// project's files, and [[卡牌名稱]] pointing at a card. Everything is built as elements, never as HTML.
let projectCards = null;
// 【說明】處理一行文字裡的 Markdown：粗體、斜體、連結、圖片、[[卡牌名稱]]。
// pattern 是正規表示式，while 會一個一個找出符合的地方。
function inline(text) {
  const nodes = [];
  const pattern = /(\*\*([^*]+)\*\*|\*([^*]+)\*|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\[\[([^\]]+)\]\])/g;
  let last = 0, match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(document.createTextNode(text.slice(last, match.index)));
    if (match[2]) nodes.push(element('strong', '', match[2]));
    else if (match[3]) nodes.push(element('em', '', match[3]));
    else if (match[5] !== undefined) {
      const own = match[5].startsWith(`api/projects/${encodeURIComponent(projectId)}/files/`);
      if (own) {
        const image = element('img', 'gdd-image');
        image.src = match[5];
        image.alt = match[4];
        nodes.push(image);
      } else nodes.push(document.createTextNode(`［圖片：${match[4] || '外部圖片不顯示'}］`));
    } else if (match[7]) {
      const anchor = element('a', '', match[6]);
      anchor.href = match[7];
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      nodes.push(anchor);
    } else if (match[8]) {
      const card = projectCards?.find(item => item.name === match[8].trim());
      const button = element('button', card ? 'task-chip card-ref' : 'task-chip card-ref is-missing', `▱ ${match[8]}`);
      button.type = 'button';
      button.dataset.openCards = '1';
      button.title = card ? `${card.type} · 費用 ${card.cost}${card.effect ? ` · ${card.effect}` : ''}` : '這個專案還沒有這張卡';
      nodes.push(button);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) nodes.push(document.createTextNode(text.slice(last)));
  return nodes;
}

// 【說明】把整段 Markdown 變成標題、清單、表格、段落。用建立元素的方式，不用 innerHTML，比較安全。
function renderMarkdown(text) {
  const blocks = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) { blocks.push(element(`h${heading[1].length + 2}`, '', '')); blocks.at(-1).append(...inline(heading[2])); continue; }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const list = element(ordered ? 'ol' : 'ul');
      while (index < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[index])) {
        const item = element('li');
        item.append(...inline(lines[index].replace(/^\s*([-*]|\d+\.)\s+/, '')));
        list.append(item);
        index++;
      }
      index--;
      blocks.push(list);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const table = element('table', 'gdd-table');
      let header = true;
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        const cells = lines[index].trim().slice(1, -1).split('|').map(cell => cell.trim());
        if (cells.every(cell => /^:?-{2,}:?$/.test(cell))) { index++; continue; }
        const row = element('tr');
        cells.forEach(cell => { const box = element(header ? 'th' : 'td'); box.append(...inline(cell)); row.append(box); });
        table.append(row);
        header = false;
        index++;
      }
      index--;
      blocks.push(table);
      continue;
    }
    const paragraph = element('p');
    paragraph.append(...inline(line));
    blocks.push(paragraph);
  }
  return blocks.length ? blocks : [element('p', 'empty-note', '（這一章還是空的）')];
}

// 【說明】需要時才讀取卡牌，讀過就不再讀。
async function ensureCards() {
  if (projectCards) return;
  try {
    projectCards = (await authJson('api/works')).items.filter(work => work.kind === 'card' && work.project_id === projectId);
  } catch { projectCards = []; }
}

// 【說明】以下是小工具：檔案網址、是不是圖片、短日期、檔案大小、是不是網址。
const fileUrl = file => `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`;
// 【說明】是不是圖片。
const isPicture = file => file.mime.startsWith('image/');
// 【說明】2026-12-23 變成 12/23。
const shortDate = value => (value ? value.slice(5).replace('-', '/') : '');
// 【說明】檔案大小用 KB 或 MB 表示。
const fileSize = bytes => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
// 【說明】是不是 http 或 https 開頭的網址。
const webLink = value => /^https?:\/\/\S+$/i.test(value);

// 【說明】取出網址的主機名稱。
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

// The first picture sits on top of the card, like a cover; a click opens it full size.
// 【說明】任務卡片上方的圖片（附件功能已停用，舊資料還會顯示）。
function taskThumb(task) {
  const picture = (task.attachments || []).find(isPicture);
  if (!picture) return null;
  const link = element('a', 'task-thumb');
  link.href = fileUrl(picture);
  link.target = '_blank';
  link.rel = 'noopener';
  link.draggable = false;
  const image = element('img');
  image.src = fileUrl(picture);
  image.alt = `「${task.title}」的附件：${picture.name}`;
  image.loading = 'lazy';
  image.draggable = false;
  link.append(image);
  return link;
}

// Reference links, PDF attachments, more pictures and the playtest the task came from.
// 【說明】任務的網址、附件，以及來自哪場試玩。
function taskExtras(task) {
  const box = element('div', 'task-extras');
  for (const link of task.links || []) {
    if (!webLink(link.url)) continue;
    const anchor = element('a', 'task-link', `↗ ${link.title || hostOf(link.url)}`);
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.draggable = false;
    box.append(anchor);
  }
  const pictures = (task.attachments || []).filter(isPicture);
  for (const file of (task.attachments || []).filter(file => !isPicture(file))) {
    const anchor = element('a', 'task-file', `PDF・${file.name}`);
    anchor.href = fileUrl(file);
    anchor.download = file.name;
    anchor.draggable = false;
    box.append(anchor);
  }
  if (pictures.length > 1) box.append(element('span', 'task-chip', `還有 ${pictures.length - 1} 張圖`));
  const playtest = playtests.find(item => item.id === task.playtest_id);
  if (playtest) box.append(element('span', 'task-chip', `◷ 來自 ${shortDate(playtest.played_on)} 的試玩`));
  return box.childElementCount ? box : null;
}

// 【停用】任務參考網址、附件的編輯欄位
// function linkRow(link = { title: '', url: '' }) {
//   const row = element('div', 'link-row');
//   const title = element('input');
//   title.maxLength = 80;
//   title.placeholder = '標題（選填）';
//   title.value = link.title || '';
//   title.dataset.linkTitle = '';
//   title.setAttribute('aria-label', '參考網址的標題');
//   const url = element('input');
//   url.type = 'url';
//   url.maxLength = 500;
//   url.placeholder = 'https://…';
//   url.value = link.url || '';
//   url.dataset.linkUrl = '';
//   url.setAttribute('aria-label', '參考網址');
//   const remove = element('button', 'link-remove', '×');
//   remove.type = 'button';
//   remove.dataset.removeLink = '';
//   remove.setAttribute('aria-label', '移除這個網址');
//   row.append(title, url, remove);
//   return row;
// }

// function renderFileEditor(box, task) {
//   box.replaceChildren(element('p', 'task-field-title', '附件：圖片（PNG、JPEG、GIF、WebP）或 PDF，每個最多 5 MB'));
//   const list = element('ul', 'file-list');
//   for (const file of task.attachments || []) {
//     const item = element('li');
//     const link = element('a', '', file.name);
//     link.href = fileUrl(file);
//     link.target = '_blank';
//     link.rel = 'noopener';
//     const remove = element('button', 'link-remove', '×');
//     remove.type = 'button';
//     remove.dataset.removeFile = file.id;
//     remove.dataset.taskId = task.id;
//     remove.setAttribute('aria-label', `刪除附件：${file.name}`);
//     item.append(link, element('small', '', fileSize(file.size)), remove);
//     list.append(item);
//   }
//   if (list.childElementCount) box.append(list);
//   const upload = element('label', 'upload-button', '上傳圖片或 PDF');
//   const input = element('input');
//   input.type = 'file';
//   input.multiple = true;
//   input.accept = 'image/png,image/jpeg,image/gif,image/webp,application/pdf';
//   input.dataset.uploadFor = task.id;
//   upload.append(input);
//   box.append(upload);
// }

// // After an upload or a removal only this card changes, so an open editor keeps what is being typed.
// function refreshTaskCard(task) {
//   const card = document.querySelector(`#kanban-board [data-task-id="${CSS.escape(task.id)}"]`);
//   if (!card) return;
//   card.querySelector('.task-thumb')?.remove();
//   const thumb = taskThumb(task);
//   if (thumb) card.prepend(thumb);
//   card.querySelector('.task-extras')?.remove();
//   const extras = taskExtras(task);
//   if (extras) card.querySelector('.task-edit').before(extras);
//   renderFileEditor(card.querySelector('[data-files-for]'), task);
// }
// 【停用結束】任務參考網址、附件的編輯欄位

// ── Kanban (需求 46、49–63) ─────────────────────────────────────────────────────────────────────
const DEFAULT_COLUMNS = [{ id: 'todo', title: '待辦', status: 'todo', limit: null },
  { id: 'doing', title: '進行中', status: 'doing', limit: null }, { id: 'done', title: '已完成', status: 'done', limit: null }];
const PRIORITY = { high: '高', medium: '中', low: '低' };
const RECURRENCE = { weekly: '每週', biweekly: '每兩週', monthly: '每月' };
const GDD_NAMES = { idea: '初步想法', premise: '一句話概念', world: '世界觀與故事', gameplay: '核心玩法', mechanics: '規則與系統', audience: '目標玩家' };
const LABEL_COLORS = 6;
const boardFilters = { query: '', stage: '', label: '', priority: '', archived: false, view: 'board', month: '' };
// let canvasNodes = [];  // 【停用】引用畫布節點
//    // this project's canvas nodes, for 「引用畫布節點」 (loaded when an editor opens)

// 【說明】以下是看板的小工具：有哪些欄、任務在哪一欄、標籤顏色、今天日期、剩幾天、時間文字、還沒完成的前置任務。
const boardColumns = () => (project?.columns?.length ? project.columns : DEFAULT_COLUMNS);
// 【說明】任務在哪一欄：先看 column_id，沒有就看狀態。
const columnOf = task => boardColumns().find(column => column.id === task.column_id)
  || boardColumns().find(column => column.status === task.status) || boardColumns()[0];
// 【說明】用標籤文字算出固定的顏色，同一個標籤永遠同色。
const labelClass = name => `label-chip label-${[...name].reduce((sum, char) => sum + char.codePointAt(0), 0) % LABEL_COLORS}`;
// 【說明】今天的日期，格式是 2026-12-23。
const todayIso = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; };
// 【說明】距離到期日還有幾天，負數代表逾期。86400000 是一天的毫秒數。
const daysUntil = due => Math.round((new Date(`${due}T00:00:00`) - new Date(`${todayIso()}T00:00:00`)) / 86400000);
// 【說明】分鐘數變成「小時」或「分」。
const hours = minutes => (minutes >= 60 ? `${+(minutes / 60).toFixed(1)} 小時` : `${minutes} 分`);
// 【說明】還沒完成的前置任務（設定功能已停用，舊資料還會提醒）。
const openBlockers = task => (task.blocked_by || []).map(id => tasks.find(item => item.id === id))
  .filter(item => item && item.status !== 'done');

// 【說明】任務是否符合目前的搜尋和篩選。
function taskMatches(task) {
  const { query, stage, label, priority, archived } = boardFilters;
  if (!archived && task.archived) return false;
  if (stage === 'current' ? phaseOf(task.stage) !== phaseOf(workflow?.stage) : stage && phaseOf(task.stage) !== phaseOf(stage)) return false;
  if (label && !(task.labels || []).includes(label)) return false;
  if (priority && task.priority !== priority) return false;
  if (query) {
    const text = [task.title, task.description, task.assignee, ...(task.labels || []),
      ...(task.checklist || []).map(item => item.text)].join(' ').toLowerCase();
    if (!text.includes(query.toLowerCase())) return false;
  }
  return true;
}

// Order inside a column: a dragged task keeps the position it was dropped at; others follow the list order.
// 【說明】排序：拖拉過的用拖放的位置，其他照原本順序。
function orderedTasks(list) {
  const index = new Map(tasks.map((task, position) => [task.id, position]));
  const key = task => (task.position ?? 1e6 + index.get(task.id) * 1000);
  return [...list].sort((a, b) => key(a) - key(b));
}

// 【說明】建立一個小標籤。
function chip(text, className = 'task-chip') { return element('span', className, text); }

// 【說明】到期日標籤：逾期、今天、三天內會用不同的樣式。
function dueChip(task) {
  if (!task.due_date) return null;
  const days = daysUntil(task.due_date);
  const done = task.status === 'done';
  const text = done ? `到期 ${shortDate(task.due_date)}` : days < 0 ? `逾期 ${-days} 天` : days === 0 ? '今天到期'
    : days <= 3 ? `${days} 天後到期` : `到期 ${shortDate(task.due_date)}`;
  return chip(text, `task-chip due-chip${!done && days < 0 ? ' is-late' : !done && days <= 3 ? ' is-soon' : ''}`);
}

// 【停用】任務引用標籤
// const sectionName = key => GDD_NAMES[key] || workspace?.sections?.find(section => section.id === key)?.title || '已刪除的章節';

// function refChip(ref) {
//   const button = element('button', 'task-chip ref-chip', ref.type === 'gdd' ? `§ ${sectionName(ref.key)}` : ref.type === 'card' ? `▱ ${ref.text || '卡牌'}` : `⌘ ${ref.text || '畫布節點'}`);
//   button.type = 'button';
//   button.dataset.openRef = JSON.stringify(ref);
//   return button;
// }
// 【停用結束】任務引用標籤

// 【說明】畫出一張任務卡片。
function taskCard(task) {
  const card = element('article', `task-card${task.archived ? ' is-archived' : ''}${openBlockers(task).length ? ' is-blocked' : ''}`);
  card.draggable = true;
  card.dataset.taskId = task.id;
  const thumb = taskThumb(task);
  if (thumb) card.append(thumb);
  const top = element('div', 'task-top');
  if (task.priority) top.append(chip(`${PRIORITY[task.priority]}優先`, `task-chip priority-${task.priority}`));
  (task.labels || []).forEach(label => top.append(chip(label, labelClass(label))));
  if (top.childElementCount) card.append(top);
  card.append(element('p', 'task-title', task.title));
  const meta = element('div', 'task-meta-row');
  // meta.append(chip(phaseLabel(phaseOf(task.stage)), 'task-meta'));  // 【停用】任務的階段標籤
  const due = dueChip(task);
  if (due) meta.append(due);
  const checklist = task.checklist || [];
  if (checklist.length) meta.append(chip(`☑ ${checklist.filter(item => item.done).length}/${checklist.length}`));
  if (task.estimate_minutes || task.spent_minutes) {
    meta.append(chip(`⏱ ${task.spent_minutes ? hours(task.spent_minutes) : '0'}${task.estimate_minutes ? ` / ${hours(task.estimate_minutes)}` : ''}`,
      `task-chip${task.estimate_minutes && task.spent_minutes > task.estimate_minutes ? ' is-late' : ''}`));
  }
  if (task.recurrence) meta.append(chip(`↻ ${RECURRENCE[task.recurrence]}`));
  card.append(meta);
  const blockers = openBlockers(task);
  if (blockers.length) card.append(element('p', 'task-blocked', `⛔ 等待：${blockers.map(item => item.title).join('、')}`));
  if (task.description) card.append(element('p', 'task-description', task.description));
  if (checklist.length) {
    const bar = element('span', 'progress-bar task-progress');
    const fill = element('span');
    fill.style.width = `${Math.round(checklist.filter(item => item.done).length / checklist.length * 100)}%`;
    bar.append(fill);
    card.append(bar);
  }
  const extras = taskExtras(task) || element('div', 'task-extras');
  // (task.refs || []).forEach(ref => extras.append(refChip(ref)));  // 【停用】引用標籤
  if (extras.childElementCount) card.append(extras);
  card.append(taskEditor(task), taskActions(task));
  return card;
}

// 【說明】建立「文字＋輸入元件」的一組。
function field(labelText, control, wide = false) {
  const label = element('label', wide ? 'task-field-wide' : '', labelText);
  label.append(control);
  return label;
}

// 【說明】建立一個輸入框。
function input(type, value, data, extra = {}) {
  const control = element('input');
  control.type = type;
  control.value = value ?? '';
  Object.assign(control.dataset, data);
  Object.assign(control, extra);
  return control;
}

// 【說明】建立一個下拉選單。options 是 [值, 文字] 的陣列。
function select(options, value, data) {
  const control = element('select');
  Object.assign(control.dataset, data);
  for (const [optionValue, text] of options) {
    const option = element('option', '', text);
    option.value = optionValue;
    option.selected = optionValue === value;
    control.append(option);
  }
  return control;
}

// 【停用】任務檢查清單
// function checklistRow(item = { text: '', done: false }) {
//   const row = element('div', 'checklist-row');
//   const box = input('checkbox', '', { checkDone: '' });
//   box.checked = item.done;
//   box.setAttribute('aria-label', '完成');
//   const text = input('text', item.text, { checkText: '' }, { maxLength: 120, placeholder: '小步驟' });
//   const remove = element('button', 'link-remove', '×');
//   remove.type = 'button';
//   remove.dataset.removeCheck = '';
//   remove.setAttribute('aria-label', '移除這個步驟');
//   row.append(box, text, remove);
//   return row;
// }
// 【停用結束】任務檢查清單

// 【說明】任務卡片裡「編輯任務」展開後的欄位。由試玩建立的任務會多出問題嚴重程度等欄位。
function taskEditor(task) {
  const edit = element('details', 'task-edit');
  edit.dataset.editor = task.id;
  edit.append(element('summary', '', '編輯任務'));
  const fields = element('div', 'task-edit-fields');
  const title = input('text', task.title, { taskTitle: task.id }, { maxLength: 120 });
  // 【停用】任務階段
  // const stage = select(PHASES.map(phase => [PHASE_STAGE[phase], phaseLabel(phase)]), taskStageValue(task.stage), { taskStage: task.id });
  const dueDate = input('date', task.due_date || '', { taskDueDate: task.id });
  const description = element('textarea');
  description.rows = 3;
  description.maxLength = 2000;
  description.placeholder = '筆記、做法、要注意的地方…';
  description.value = task.description || '';
  description.dataset.taskDescription = task.id;
  // 【停用】任務的檢查清單、標籤、優先順序、負責人、時間、重複、先後任務、引用、參考網址、附件：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
  // // 需求 49: a checklist of small steps.
  // const checklist = element('div', 'task-field-wide checklist-editor');
  // checklist.append(element('p', 'task-field-title', '檢查清單'));
  // (task.checklist || []).forEach(item => checklist.append(checklistRow(item)));
  // const addCheck = element('button', 'secondary add-link', '＋ 新增步驟');
  // addCheck.type = 'button';
  // addCheck.dataset.addCheck = task.id;
  // checklist.append(addCheck);
  // const labels = input('text', (task.labels || []).join('、'), { taskLabels: task.id }, { placeholder: '例如：美術、規則', maxLength: 70 });
  // const priority = select([['', '不設定'], ['high', '高'], ['medium', '中'], ['low', '低']], task.priority || '', { taskPriority: task.id });
  // const assignee = input('text', task.assignee || '', { taskAssignee: task.id }, { maxLength: 30, placeholder: '名字' });
  // const estimate = input('number', task.estimate_minutes ?? '', { taskEstimate: task.id }, { min: 1, max: 100000, placeholder: '分鐘' });
  // const spent = input('number', task.spent_minutes ?? '', { taskSpent: task.id }, { min: 0, max: 100000, placeholder: '分鐘' });
  // const recurrence = select([['', '不重複'], ['weekly', '每週'], ['biweekly', '每兩週'], ['monthly', '每月']], task.recurrence || '', { taskRecurrence: task.id });
  // // 需求 58: tasks that must be finished first.
  // const blockers = element('details', 'task-field-wide blockers-editor');
  // blockers.append(element('summary', '', `要先完成的任務（${(task.blocked_by || []).length}）`));
  // const others = tasks.filter(item => item.id !== task.id && !item.archived);
  // if (!others.length) blockers.append(element('p', 'form-hint', '沒有其他任務。'));
  // others.forEach(item => {
  //   const label = element('label', 'check-field');
  //   const box = input('checkbox', '', { blockedBy: item.id });
  //   box.checked = (task.blocked_by || []).includes(item.id);
  //   label.append(box, document.createTextNode(` ${item.title}`));
  //   blockers.append(label);
  // });
  // // 需求 46: point at a GDD section or a canvas node.
  // const refs = element('div', 'task-field-wide refs-editor');
  // refs.dataset.refsFor = task.id;
  // refs.append(element('p', 'task-field-title', '引用'));
  // const refList = element('div', 'ref-list');
  // (task.refs || []).forEach(ref => refList.append(refRow(ref)));
  // const gdd = select([['', '＋ 引用 GDD 章節…'], ...Object.entries(GDD_NAMES),
  //   ...(workspace?.sections || []).map(section => [section.id, section.title])], '', { addGddRef: task.id });
  // const node = select([['', '＋ 引用畫布節點…']], '', { addNodeRef: task.id });
  // const cardRef = select([['', '＋ 引用要修改的卡牌…']], '', { addCardRef: task.id });
  // refs.append(refList, gdd, node, cardRef);
  // const linksBox = element('div', 'task-field-wide task-links-editor');
  // linksBox.dataset.linksFor = task.id;
  // linksBox.append(element('p', 'task-field-title', '參考網址'));
  // (task.links || []).forEach(link => linksBox.append(linkRow(link)));
  // const addLink = element('button', 'secondary add-link', '＋ 新增參考網址');
  // addLink.type = 'button';
  // addLink.dataset.addLink = task.id;
  // linksBox.append(addLink);
  // const filesBox = element('div', 'task-field-wide task-files-editor');
  // filesBox.dataset.filesFor = task.id;
  // renderFileEditor(filesBox, task);
  // 【停用結束】任務的檢查清單、標籤、優先順序、負責人、時間、重複、先後任務、引用、參考網址、附件
  const update = element('button', 'primary', '儲存任務設定');
  update.type = 'button';
  update.dataset.saveTask = task.id;
  update.disabled = workflowBusy;
  // 【停用】任務留言與紀錄：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
  // // 需求 60: comments and history, loaded when the editor opens.
  // const activity = element('div', 'task-field-wide task-activity');
  // activity.dataset.activityFor = task.id;
  // 【停用結束】任務留言與紀錄
  fields.append(field('任務名稱', title, true), field('到期日', dueDate), field('描述', description, true), update);
  // 【停用】完整版的欄位排列（恢復時取代上一行）
  /* fields.append(field('任務名稱', title, true), field('所屬階段', stage), field('到期日', dueDate),
    field('描述', description, true), checklist, field('標籤（逗號分開）', labels), field('優先順序', priority),
    Object.assign(field('負責人', assignee), { className: 'collab-only' }), field('重複', recurrence), field('預估時間（分鐘）', estimate), field('已花時間（分鐘）', spent),
    blockers, refs, linksBox, filesBox, update, activity); */
  if (task.playtest_id || task.issue_severity || task.issue_frequency || task.issue_reproduction) {
    const severity = select([['', '未設定'], ['minor', '輕微'], ['major', '重大'], ['blocking', '無法繼續遊玩']], task.issue_severity || '', { issueSeverity: '' });
    const frequency = select([['', '未設定'], ['once', '一次'], ['sometimes', '偶爾'], ['often', '經常'], ['always', '每次']], task.issue_frequency || '', { issueFrequency: '' });
    const reproduce = element('textarea');
    reproduce.dataset.issueReproduction = '';
    reproduce.value = task.issue_reproduction || '';
    reproduce.maxLength = 2000;
    reproduce.rows = 3;
    fields.insertBefore(field('問題嚴重程度', severity), update);
    fields.insertBefore(field('發生頻率', frequency), update);
    fields.insertBefore(field('重現問題的步驟', reproduce, true), update);
  }
  edit.append(fields);
  return edit;
}

// 【停用】任務引用
// function refRow(ref) {
//   const row = element('div', 'ref-row');
//   row.dataset.ref = JSON.stringify(ref);
//   row.append(element('span', '', ref.type === 'gdd' ? `§ ${sectionName(ref.key)}` : ref.type === 'card' ? `▱ ${ref.text || '卡牌'}` : `⌘ ${ref.text || '畫布節點'}`));
//   const remove = element('button', 'link-remove', '×');
//   remove.type = 'button';
//   remove.dataset.removeRef = '';
//   remove.setAttribute('aria-label', '移除這個引用');
//   row.append(remove);
//   return row;
// }
// 【停用結束】任務引用

// 【說明】任務卡片下方的按鈕：移到上一欄、下一欄、刪除。
function taskActions(task) {
  const actions = element('div', 'task-actions');
  const columnsList = boardColumns();
  const here = columnsList.indexOf(columnOf(task));
  if (here > 0) {
    const back = element('button', 'secondary', `← ${columnsList[here - 1].title}`);
    back.type = 'button';
    back.dataset.moveColumn = task.id;
    back.dataset.toColumn = columnsList[here - 1].id;
    back.disabled = workflowBusy;
    actions.append(back);
  }
  if (here < columnsList.length - 1) {
    const forward = element('button', '', `${columnsList[here + 1].title} →`);
    forward.type = 'button';
    forward.dataset.moveColumn = task.id;
    forward.dataset.toColumn = columnsList[here + 1].id;
    forward.disabled = workflowBusy;
    actions.append(forward);
  }
  // 【停用】封存按鈕（「封存已完成」保留）
  // const archive = element('button', 'secondary', task.archived ? '取消封存' : '封存');
  // archive.type = 'button';
  // archive.dataset.archiveTask = task.id;
  // archive.disabled = workflowBusy;
  // 【停用結束】封存按鈕（「封存已完成」保留）
  const remove = element('button', 'task-delete', '刪除');
  remove.type = 'button';
  remove.dataset.deleteTask = task.id;
  remove.disabled = workflowBusy;
  remove.setAttribute('aria-label', `刪除待辦：${task.title}`);
  actions.append(/* 【停用】 archive, */ remove);
  return actions;
}

// 【說明】更新看板工具列（封存數量、目前的檢視方式）。
function renderBoardToolbar() {
  // 【停用】看板標籤篩選
  // const labels = [...new Set(tasks.flatMap(task => task.labels || []))].sort();
  // const labelSelect = $('#filter-label');
  // const keep = boardFilters.label;
  // labelSelect.replaceChildren(...[['', '所有標籤'], ...labels.map(label => [label, `#${label}`])].map(([value, text]) => {
  //   const option = element('option', '', text);
  //   option.value = value;
  //   option.selected = value === keep;
  //   return option;
  // }));
  // 【停用結束】看板標籤篩選
  const archived = tasks.filter(task => task.archived).length;
  $('#archived-tasks').textContent = archived ? `（${archived}）` : '';
  document.querySelectorAll('[data-board-view]').forEach(button =>
    button.setAttribute('aria-pressed', String(button.dataset.boardView === boardFilters.view)));
}

// 【說明】重畫看板。先清空，再依照 tasks 陣列，一欄一欄、一張一張畫出來。
function renderTasks() {
  const board = $('#kanban-board');
  board.replaceChildren();
  renderBoardToolbar();
  board.dataset.view = boardFilters.view;
  board.style.setProperty('--columns', String(boardColumns().length));
  // filter：留下符合條件的任務，原本的陣列不會改變。
  const shown = tasks.filter(taskMatches);
  if (boardFilters.view === 'calendar') renderCalendar(board, shown);
  else if (boardFilters.view === 'timeline') renderTimeline(board, shown);
  else {
    // for…of：依序處理每一欄（待辦、進行中、已完成）。
    for (const column of boardColumns()) {
      const columnTasks = orderedTasks(shown.filter(task => columnOf(task) === column));
      const section = element('section', 'kanban-column');
      section.dataset.status = column.status;
      section.dataset.column = column.id;
      section.setAttribute('aria-label', column.title);
      const heading = element('h3', 'kanban-column-heading', column.title);
      const count = tasks.filter(task => !task.archived && columnOf(task) === column).length;
      const over = column.limit && count > column.limit;
      heading.append(element('span', over ? 'is-over' : '', column.limit ? `${count}/${column.limit}` : String(columnTasks.length)));
      const list = element('div', 'task-list');
      list.dataset.status = column.status;
      list.dataset.column = column.id;
      if (!columnTasks.length) list.append(element('p', 'kanban-empty', '拖曳待辦至此，或使用卡片按鈕移動。'));
      // forEach：每個任務都做一張卡片，加到這一欄。
      columnTasks.forEach(task => list.append(taskCard(task)));
      section.append(heading, list);
      board.append(section);
    }
  }
  $('#task-count').textContent = String(tasks.filter(task => !task.archived).length);
  // 【停用】顯示幾個任務
  // $('#board-summary').textContent = shown.length === tasks.length ? '' : `顯示 ${shown.length} / ${tasks.length} 個任務`;
  renderPlaytests();  // 「已轉成任務」 follows the tasks
}

// 需求 56: a month calendar of due dates, and a timeline grouped by week.
// 【說明】月曆檢視：把任務放在到期日的格子裡。
function renderCalendar(board, shown) {
  const month = boardFilters.month || todayIso().slice(0, 7);
  const [year, monthIndex] = month.split('-').map(Number);
  const first = new Date(year, monthIndex - 1, 1);
  const days = new Date(year, monthIndex, 0).getDate();
  const head = element('div', 'calendar-head');
  const previous = element('button', 'secondary', '‹ 上個月');
  previous.type = 'button';
  previous.dataset.calendarMove = '-1';
  const next = element('button', 'secondary', '下個月 ›');
  next.type = 'button';
  next.dataset.calendarMove = '1';
  head.append(previous, element('h3', '', `${year} 年 ${monthIndex} 月`), next);
  const grid = element('div', 'calendar-grid');
  ['日', '一', '二', '三', '四', '五', '六'].forEach(day => grid.append(element('b', 'calendar-weekday', day)));
  for (let blank = 0; blank < first.getDay(); blank++) grid.append(element('div', 'calendar-day is-blank'));
  for (let day = 1; day <= days; day++) {
    const iso = `${month}-${String(day).padStart(2, '0')}`;
    const cell = element('div', `calendar-day${iso === todayIso() ? ' is-today' : ''}`);
    cell.append(element('span', 'calendar-date', String(day)));
    shown.filter(task => task.due_date === iso).forEach(task => {
      const item = element('button', `calendar-task status-${task.status}${task.status !== 'done' && daysUntil(iso) < 0 ? ' is-late' : ''}`, task.title);
      item.type = 'button';
      item.dataset.focusTask = task.id;
      cell.append(item);
    });
    grid.append(cell);
  }
  const undated = shown.filter(task => !task.due_date && task.status !== 'done').length;
  board.append(head, grid, element('p', 'form-hint', undated ? `另有 ${undated} 個未完成的任務沒有到期日。` : ''));
}

// 【說明】時間軸檢視：依到期日的那一週分組。
function renderTimeline(board, shown) {
  const dated = shown.filter(task => task.due_date).sort((a, b) => a.due_date.localeCompare(b.due_date));
  if (!dated.length) { board.append(element('p', 'empty-note', '還沒有設定到期日的任務。')); return; }
  const weekOf = iso => { const day = new Date(`${iso}T00:00:00`); day.setDate(day.getDate() - day.getDay()); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`; };
  const groups = new Map();
  dated.forEach(task => { const key = weekOf(task.due_date); groups.set(key, [...(groups.get(key) || []), task]); });
  const list = element('ol', 'timeline-list');
  for (const [week, items] of groups) {
    const row = element('li');
    const end = new Date(`${week}T00:00:00`);
    end.setDate(end.getDate() + 6);
    const endIso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
    row.append(element('h4', '', `${shortDate(week)} ~ ${shortDate(endIso)}`));
    const inner = element('ul');
    items.forEach(task => {
      const item = element('li', `status-${task.status}`);
      const button = element('button', 'link-button', task.title);
      button.type = 'button';
      button.dataset.focusTask = task.id;
      item.append(element('span', 'timeline-date', shortDate(task.due_date)), button);
      const due = dueChip(task);
      if (due) item.append(due);
      inner.append(item);
    });
    row.append(inner);
    list.append(row);
  }
  board.append(list);
}

// 【停用】版本控制
// function renderRepository(updateFields = true) {
//   const { repository_url: url, branch } = workspace;
//   const link = $('#repository-link');
//   const name = url ? url.replace(/\/$/, '').split('/').slice(-2).join('/') : '';
//   $('#repository-name').textContent = name || '尚未連結倉庫';
//   $('#repository-description').textContent = url ? `遠端倉庫已連結 · 主要分支 ${branch}` : '連結倉庫後，可以從這裡開啟並複製常用 Git 指令。';
//   if (url) {
//     link.href = url;
//     link.hidden = false;
//   } else {
//     link.removeAttribute('href');
//     link.hidden = true;
//   }
//   const commands = [
//     `git switch ${branch}`,
//     'git add .',
//     'git commit -m "Describe your changes"',
//     `git push origin ${branch}`
//   ].join('\n');
//   $('#git-commands').textContent = commands;
//   if (!updateFields) return;  // autosave never rewrites what is being typed
//   $('#source-form').elements.namedItem('repository_url').value = url;
//   $('#source-form').elements.namedItem('branch').value = branch;
// }
// 【停用結束】版本控制

// 【說明】重畫 GDD，並記住「這是伺服器上的內容」。
function renderWorkspaceParts() {
  renderIdeas();
  // renderRepository();  // 【停用】版本控制
  savedSnapshot = JSON.stringify(contentToSave().content);  // the fields now hold what the server has
  showSaveHints();
}

// 【說明】重畫整個工作區。
function render() {
  renderStageNav();
  renderTasks();
  renderWorkspaceParts();
  renderToday();
}

// The three phases in the sidebar: the current one is marked, every other phase is one click away. Each button
// carries the stage it switches to; the current one carries the project's own stage.
// 【說明】階段的顯示名稱。
const phaseLabel = phase => phaseNames(project?.genre, progress?.stage_labels)[phase];
// 【說明】階段代號轉換。
const taskStageValue = stage => PHASE_STAGE[phaseOf(stage)];
// 【停用】階段名稱（提醒用）
// // A phase by name in reminders: 「原型迭代」, 「發佈」, or 「已發佈」 once it is done.
// const stageWord = stage => (stage === 'done' ? `已${phaseLabel('release')}` : phaseLabel(phaseOf(stage)));
// 【停用結束】階段名稱（提醒用）

// 【停用】側欄三階段、任務的階段選單
// function renderStageNav() {
//   if (!workflow) return;
//   const current = phaseOf(workflow.stage);
//   const nav = $('#stage-nav');
//   nav.replaceChildren(...PHASES.map((phase, index) => {
//     const isCurrent = phase === current;
//     const button = element('button', `phase-step${isCurrent ? ' is-current' : ''}${index < PHASES.indexOf(current) ? ' is-past' : ''}`);
//     button.type = 'button';
//     button.dataset.phase = phase;
//     button.dataset.stage = isCurrent ? workflow.stage : PHASE_STAGE[phase];
//     button.setAttribute('aria-pressed', String(isCurrent));
//     button.append(element('span', 'phase-dot'), element('span', 'phase-name', phaseLabel(phase)));
//     if (isCurrent && phase === 'iterate' && versions) button.append(element('small', '', versions.current.name));
//     else if (isCurrent && workflow.stage === 'done') button.append(element('small', '', '已完成'));
//     else if (isCurrent) button.append(element('small', '', '目前'));
//     button.title = isCurrent ? `目前在「${phaseLabel(phase)}」：按一下看這個階段常做的事` : `切換到「${phaseLabel(phase)}」`;
//     button.disabled = workflowBusy;
//     return button;
//   }));
//   // New tasks start in the current phase.
//   const taskStage = $('#task-stage');
//   taskStage.replaceChildren(...PHASES.map(phase => {
//     const option = element('option', '', phaseLabel(phase));
//     option.value = PHASE_STAGE[phase];
//     return option;
//   }));
//   taskStage.value = taskStageValue(workflow.stage);
// }
// 【停用結束】側欄三階段、任務的階段選單

// 【說明】側欄階段切換（已停用）。
function renderStageNav() { /* 側欄階段已停用，留空讓其他地方照常呼叫 */ }

// 【說明】儲存中先鎖住任務的按鈕和輸入框，避免重複按。
function setWorkflowControlsDisabled(disabled) {
  document.querySelectorAll(
    '#stage-nav button, #stage-reminder button, ' +
    '#task-form button, #task-form input, #task-form select, #kanban-board button, #kanban-board input, #kanban-board select'
  ).forEach(control => { control.disabled = disabled; });
}

// 【說明】記住「正在儲存」，並鎖住或解開。
function setWorkflowBusy(value) {
  workflowBusy = value;
  setWorkflowControlsDisabled(value);
}

// 【說明】重新讀取任務和版本時間。
async function reloadWorkflowAndTasks() {
  const [savedWorkflow, savedTasks] = await Promise.all([
    authJson(`api/projects/${encodeURIComponent(projectId)}/workflow`),
    authJson(`api/projects/${encodeURIComponent(projectId)}/tasks`)
  ]);
  workflow = savedWorkflow;
  tasks = savedTasks.items;
  project.stage = workflow.stage;
  project.updated_at = workflow.updated_at;
  $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
  renderStageNav();
  renderTasks();
}

// 【說明】任務發生 409 衝突時：載入最新內容，請使用者再做一次。
async function recoverWorkflowConflict() {
  try {
    await reloadWorkflowAndTasks();
    setStatus('資料已在其他分頁更新，已載入最新內容，請再操作一次。');
  } catch (error) {
    setStatus(`重新載入最新工作流程失敗：${error.message}`, true);
  }
}

// 【說明】GDD 衝突時選「載入最新版」。
async function loadLatestWorkspace() {
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`);
    workspaceConflict = false;
    renderWorkspaceParts();
    setStatus('已載入最新版工作區。');
  } catch (error) {
    setStatus(`載入最新版工作區失敗：${error.message}`, true);
  }
}

// Keep this tab's text: take the newest version number, then save over it.
// 【說明】GDD 衝突時選「保留這裡的內容」：先取得新的版本時間，再存一次。
async function keepThisWorkspace() {
  try {
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`);
    savedSnapshot = snapshotOf(workspace);
    workspaceConflict = false;
    setStatus('');
    await autosave();
  } catch (error) {
    setStatus(`取得最新版本失敗：${error.message}`, true);
  }
}

// 【說明】顯示 GDD 衝突的提示和兩個選擇。
function showWorkspaceConflict() {
  const status = $('#workspace-status');
  const latest = element('button', 'secondary', '載入最新版（取代目前輸入）');
  latest.type = 'button';
  latest.dataset.loadLatestWorkspace = '';
  const keep = element('button', 'secondary', '保留這裡的內容');
  keep.type = 'button';
  keep.dataset.keepWorkspace = '';
  status.replaceChildren(
    document.createTextNode('工作區已在其他分頁更新，自動儲存先暫停；目前輸入仍保留。 '),
    latest, document.createTextNode(' '), keep
  );
  status.classList.add('error');
  status.hidden = false;
  showSaveHints();
}

// 【說明】新增、修改、刪除任務都經過這裡。path 是網址，method 是 POST／PATCH／DELETE，body 是要送的資料。
async function saveTask(path, method, body, { quiet = false } = {}) {
  if (workflowBusy) return false;
  // 先鎖住按鈕，避免連按兩次。
  setWorkflowBusy(true);
  try {
    // 送出請求。{ ...body, updated_at } 是把 body 展開，再加上「我看到的版本時間」。
    const result = await authJson(path, { method, body: { ...body, updated_at: workflow.updated_at } });
    workflow.updated_at = result.updated_at;
    // 後端成功後，才更新前端的 tasks 陣列。push 是加到最後；map 是只換掉改過的那一筆。
    if (method === 'POST') tasks.push(result.task);
    else if (method === 'PATCH') tasks = tasks.map(task => task.id === result.task.id ? result.task : task);
    if (result.next_task) {
      // 需求 59: a repeating task came back with its next date.
      tasks.push(result.next_task);
      showToast(`下一次「${result.next_task.title}」已排在 ${result.next_task.due_date}。`);
    }
    else tasks = tasks.filter(task => task.id !== result.id);
    // 重畫看板，不用重新整理網頁。
    renderTasks();
    setStatus(quiet ? '' : '待辦事項已儲存。');
    return true;
  } catch (error) {
    // 409：別的分頁先改了，載入最新內容；其他錯誤就顯示訊息。
    if (error.status === 409) await recoverWorkflowConflict();
    else setStatus(`待辦事項儲存失敗：${error.message}`, true);
    return false;
  } finally {
    // finally 裡的程式不管成功或失敗都會執行，所以按鈕一定會解鎖。
    setWorkflowBusy(false);
    renderTasks();
  }
}

// 【說明】每打一個字就取消上一次計時、重新計時，停下來才會真的儲存。這種做法叫 debounce。
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  showSaveHints();
  if (!workspaceConflict) autosaveTimer = setTimeout(() => { void autosave(); }, AUTOSAVE_DELAY);
}

// 【說明】自動儲存 GDD：PUT api/projects/{id}/workspace。
async function autosave() {
  clearTimeout(autosaveTimer);
  if (!workspace || workspaceSaving || workspaceConflict) return;  // a running save checks again when it ends
  const { content } = contentToSave();
  const snapshot = JSON.stringify(content);
  // 內容跟上次儲存的一樣，就不送請求。
  if (snapshot === savedSnapshot) {
    showSaveHints();
    return;
  }
  workspaceSaving = true;
  showSaveHints();
  let saved = false;
  try {
    // encodeURIComponent：把特殊字元轉成網址可以用的形式。
    workspace = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace`, {
      method: 'PUT', body: { ...content, updated_at: workspace.updated_at }
    });
    savedSnapshot = snapshot;
    saved = true;
    if (autosaveErrorShown) setStatus('');
    autosaveErrorShown = false;
    // renderRepository(false);  // 【停用】版本控制
  } catch (error) {
    if (error.status === 409) {
      workspaceConflict = true;
      showWorkspaceConflict();
    } else {
      setStatus(`自動儲存失敗：${error.message}。內容還在，繼續編輯時會再試一次。`, true);
      autosaveErrorShown = true;
    }
  } finally {
    workspaceSaving = false;
    showSaveHints();
  }
  // Text typed while the request was out goes in the next round.
  if (saved && JSON.stringify(contentToSave().content) !== savedSnapshot) scheduleAutosave();
}

// 【停用】切換階段與提醒：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // Stages switch freely: one click on a stage in the sidebar, no completion criteria and no reason.
// // Afterwards a reminder lists what this stage usually involves and the tasks still open (需求 64、65).
// async function changeStage(stage, { remind = true } = {}) {
//   if (workflowBusy || !workflow || stage === workflow.stage || !STAGES.includes(stage)) return;
//   const previous = workflow.stage;
//   const hadFocus = $('#stage-nav').contains(document.activeElement);
//   let switched = false;
//   setWorkflowBusy(true);
//   try {
//     const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/stage`, {
//       method: 'PATCH', body: { stage, updated_at: workflow.updated_at }
//     });
//     workflow.stage = result.stage;
//     workflow.updated_at = result.updated_at;
//     project.stage = result.stage;
//     project.updated_at = result.updated_at;
//     $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage]}`;
//     switched = true;
//   } catch (error) {
//     if (error.status === 409) await recoverWorkflowConflict();
//     else setStatus(`階段切換失敗：${error.message}`, true);
//   } finally {
//     setWorkflowBusy(false);
//     renderStageNav();
//     renderProgress();
//     let waiting = 0;
//     if (switched && remind) {
//       waiting = showStageReminder(previous, stage);
//       if (!matchMedia('(min-width: 960px)').matches) setSidebar(false);  // the drawer would cover the reminder
//       placeReminder(stage);
//     } else if (switched) hideStageReminder();
//     // Open tasks need an answer, so keyboard focus goes to the reminder; otherwise it stays on the stages.
//     if (waiting) $('#stage-reminder-title').focus();
//     else if (hadFocus) $(`#stage-nav [data-stage="${workflow.stage}"]`)?.focus();
//   }
// }

// function reminderButton(text, action, className = '') {
//   const button = element('button', className, text);
//   button.type = 'button';
//   button.dataset.reminder = action;
//   return button;
// }

// // 「（構想 2、製作 1）」: how the open tasks spread over the stages.
// function countByStage(list) {
//   const parts = PHASES.map(phase => [phase, list.filter(task => phaseOf(task.stage) === phase).length])
//     .filter(([, count]) => count).map(([phase, count]) => `${phaseLabel(phase)} ${count}`);
//   return parts.length > 1 ? `（${parts.join('、')}）` : '';
// }

// function showStageReminder(previous, stage) {
//   const panel = $('#stage-reminder');
//   const open = tasks.filter(task => task.status !== 'done');
//   // Going to 完成 asks about every open task; any other switch asks about the stage just left.
//   const waiting = previous === null ? [] : stage === 'done' ? open
//     : phaseOf(previous) === phaseOf(stage) ? [] : open.filter(task => phaseOf(task.stage) === phaseOf(previous));
//   const heading = element('h2', '', `「${stageWord(stage)}」階段的提醒`);
//   heading.id = 'stage-reminder-title';
//   heading.tabIndex = -1;
//   const close = reminderButton('×', 'close', 'reminder-close');
//   close.setAttribute('aria-label', '關閉提醒');
//   const tips = element('ul', 'reminder-tips');
//   stageTips(stage).forEach(tip => tips.append(element('li', '', tip)));
//   const parts = [close, heading, element('p', 'reminder-caption', '這個階段常做的事（參考用，不必全做）：'), tips];
//   if (previous !== null) {
//     const log = element('p', 'reminder-log');
//     log.append(reminderButton('✎ 寫一段開發日誌', 'devlog', 'link-button'));
//     if (stage === 'done') log.append(reminderButton('◔ 寫回顧', 'retro', 'link-button'));
//     parts.push(log);
//   }
//   if (waiting.length) {
//     const section = element('div', 'reminder-tasks');
//     section.append(element('h3', '', stage === 'done'
//       ? `還有 ${waiting.length} 個任務沒完成${countByStage(waiting)}：`
//       : `「${stageWord(previous)}」還有 ${waiting.length} 個任務沒完成：`));
//     const list = element('ul', 'reminder-task-list');
//     waiting.slice(0, 5).forEach(task => list.append(element('li', '',
//       stage === 'done' ? `${task.title}（${phaseLabel(phaseOf(task.stage))}）` : task.title)));
//     if (waiting.length > 5) list.append(element('li', 'reminder-more', `…還有 ${waiting.length - 5} 個`));
//     const actions = element('div', 'reminder-actions');
//     if (stage === 'done') {
//       actions.append(reminderButton(`回到「${stageWord(previous)}」`, 'back', 'primary'),
//         reminderButton('查看看板', 'kanban'), reminderButton('先留著', 'keep'));
//     } else {
//       actions.append(reminderButton(`帶到「${stageWord(stage)}」`, 'carry', 'primary'),
//         reminderButton(`留在「${stageWord(previous)}」`, 'keep'));
//     }
//     section.append(list, actions);
//     parts.push(section);
//   }
//   panel.replaceChildren(...parts);
//   panel.dataset.from = previous ?? stage;
//   panel.dataset.to = stage;
//   reminderTaskIds = waiting.map(task => task.id);
//   panel.hidden = false;
//   return waiting.length;
// }

// function hideStageReminder() {
//   const panel = $('#stage-reminder');
//   panel.hidden = true;
//   panel.replaceChildren();
//   reminderTaskIds = [];
// }

// // The task part of the reminder is answered: replace the question with what happened.
// function answerReminder(text) {
//   $('#stage-reminder .reminder-tasks')?.replaceWith(element('p', 'reminder-answer', text));
//   reminderTaskIds = [];
//   $('#stage-reminder-title')?.focus();
// }

// // 「帶到新階段」: move the open tasks one by one (each change needs the newest version number).
// async function carryTasks(stage) {
//   const list = tasks.filter(task => reminderTaskIds.includes(task.id) && task.status !== 'done' && phaseOf(task.stage) !== phaseOf(stage));
//   let moved = 0;
//   for (const task of list) {
//     const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}`,
//       'PATCH', { stage: taskStageValue(stage) }, { quiet: true });
//     if (!saved) break;
//     moved++;
//   }
//   if (moved === list.length) {
//     answerReminder(`已把 ${moved} 個任務帶到「${stageWord(stage)}」。`);
//     setStatus(`已把 ${moved} 個任務帶到「${stageWord(stage)}」。`);
//   } else if (moved) {
//     setStatus(`已帶過去 ${moved} 個任務，其餘的沒有移動；請在看板上調整。`, true);
//   }
// }

// $('#stage-reminder').addEventListener('click', event => {
//   const button = event.target.closest('[data-reminder]');
//   if (!button || workflowBusy) return;
//   const panel = $('#stage-reminder');
//   const { from, to } = panel.dataset;
//   const action = button.dataset.reminder;
//   if (action === 'close') {
//     hideStageReminder();
//     $(`#stage-nav [data-stage="${workflow.stage}"]`)?.focus();
//   } else if (action === 'keep') {
//     answerReminder(to === 'done' ? '好，未完成的任務先留著，看板上隨時可以處理。' : `好，任務留在「${stageWord(from)}」。`);
//   } else if (action === 'kanban') {
//     setTab('kanban');
//     $('#tab-kanban').focus();
//   } else if (action === 'back') {
//     void changeStage(from, { remind: false });
//   } else if (action === 'carry') {
//     void carryTasks(to);
//   } else if (action === 'retro') {
//     hideStageReminder();
//     setTab('progress');
//     $('#retro-title').focus();
//   } else if (action === 'devlog') {
//     hideStageReminder();
//     startDevlog(`進入「${stageWord(to)}」階段`);
//   }
// });

// // On a wide screen the reminder floats beside the stage that was clicked; on a phone it sits above the panels.
// function placeReminder(stage) {
//   const panel = $('#stage-reminder');
//   const button = $(`#stage-nav [data-stage="${stage}"]`);
//   if (panel.hidden) return;
//   if (matchMedia('(min-width: 960px)').matches && button) {
//     const top = Math.min(button.getBoundingClientRect().top, innerHeight - panel.offsetHeight - 16);
//     panel.style.top = `${Math.max(76, top)}px`;
//     panel.classList.add('is-floating');
//   } else {
//     panel.classList.remove('is-floating');
//     panel.style.top = '';
//     panel.scrollIntoView({ block: 'nearest' });
//   }
// }

// // Escape or a click elsewhere closes the floating reminder once its question (if any) is answered.
// document.addEventListener('keydown', event => {
//   if (event.key === 'Escape' && !$('#stage-reminder').hidden && !reminderTaskIds.length) hideStageReminder();
// });
// document.addEventListener('click', event => {
//   const panel = $('#stage-reminder');
//   if (panel.hidden || reminderTaskIds.length || !panel.classList.contains('is-floating')) return;
//   // A button that answered the question is gone from the page by now: that click was inside, not elsewhere.
//   if (!event.target.isConnected) return;
//   if (!panel.contains(event.target) && !event.target.closest('#stage-nav')) hideStageReminder();
// });

// $('#stage-nav').addEventListener('click', event => {
//   const button = event.target.closest('[data-stage]');
//   if (!button || !workflow) return;
//   if (button.dataset.stage === workflow.stage) {
//     // The current stage: show (or hide) what this stage usually involves.
//     const panel = $('#stage-reminder');
//     if (!panel.hidden && panel.dataset.to === workflow.stage && !reminderTaskIds.length) hideStageReminder();
//     else { showStageReminder(null, workflow.stage); placeReminder(workflow.stage); }
//     return;
//   }
//   void changeStage(button.dataset.stage);
// });
// 【停用結束】切換階段與提醒

// The sidebar is a drawer on small screens, like the studio's.
// 【說明】手機版打開或關閉側欄。
function setSidebar(open, restoreFocus = false) {
  $('#sidebar').classList.toggle('is-open', open);
  $('#sidebar-backdrop').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-label', open ? '關閉導覽' : '開啟導覽');
  if (open) ($('#project-nav').hidden ? $('#sidebar a') : $('#sidebar [role=tab][aria-selected=true]'))?.focus();
  else if (restoreFocus) $('#menu-toggle').focus();
}
// 【說明】選單按鈕、點背景、按 Esc、視窗變寬：都會開關側欄。
$('#menu-toggle').addEventListener('click', () => setSidebar($('#menu-toggle').getAttribute('aria-expanded') !== 'true', true));
// 【說明】點背景關閉側欄。
$('#sidebar-backdrop').addEventListener('click', () => setSidebar(false, true));
// 【說明】按 Esc 關閉側欄。
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#sidebar').classList.contains('is-open')) setSidebar(false, true);
});
// 【說明】視窗變寬時收起手機版側欄。
matchMedia('(min-width: 960px)').addEventListener('change', () => setSidebar(false));

// 【說明】產生新任務的編號（由前端產生，後端會檢查有沒有重複）。
function taskId() {
  return globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// 在 GDD 表單打字（input）就開始計時；離開欄位（change）就馬上儲存。
// 【說明】GDD 表單：打字就排自動儲存，離開欄位馬上存。
for (const form of [$('#ideas-form') /* 【停用】版本控制 , $('#source-form') */]) {
  form.addEventListener('input', scheduleAutosave);
  form.addEventListener('change', () => { void autosave(); });  // leaving a field saves right away
  form.addEventListener('submit', event => { event.preventDefault(); void autosave(); });
}
// Switching to another tab or app saves first, so a second tab starts from the newest text.
// 【說明】切到別的分頁時馬上存。
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void autosave();
});

// 【說明】還有沒存的內容就關閉頁面時，瀏覽器會先詢問。
window.addEventListener('beforeunload', event => {
  if (!workspaceDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

// 【說明】衝突提示上的兩個按鈕。
$('#workspace-status').addEventListener('click', event => {
  if (event.target.closest('[data-load-latest-workspace]')) void loadLatestWorkspace();
  else if (event.target.closest('[data-keep-workspace]')) void keepThisWorkspace();
});

// 【說明】按「新增待辦」。addEventListener(事件, 函式)：事件發生時執行這個函式。
$('#task-form').addEventListener('submit', async event => {
  // 阻止表單原本的動作（重新整理頁面），改成自己送請求。
  event.preventDefault();
  const input = $('#task-title');
  const title = input.value.trim();
  if (!title || tasks.length >= 100) {
    setStatus(tasks.length >= 100 ? '一個專案最多可建立 100 個待辦事項。' : '請輸入待辦內容。', true);
    return;
  }
  // 物件裡只寫 title，等於 title: title。
  const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
    id: taskId(), title, stage: workflow.stage /* 【停用】$('#task-stage').value */, due_date: $('#task-due-date').value || null
  });
  if (saved) input.value = '';
});

// 【說明】一個任務的 API 網址。encodeURIComponent 把特殊符號轉成網址可以用的格式。
const taskPath = id => `api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(id)}`;

// Everything in a task's editor, as the API wants it (null when a link is not a web address).
// 【說明】把任務編輯欄位的內容收集成物件。
function collectTask(card, id) {
  // 【停用】參考網址、時間
  // const links = collectLinks(card);
  // if (!links) return null;
  // const number = selector => { const value = card.querySelector(selector).value.trim(); return value === '' ? null : Number(value); };
  return {
    title: card.querySelector('[data-task-title]').value.trim(),
    // stage: card.querySelector('[data-task-stage]').value,  // 【停用】任務階段
    due_date: card.querySelector('[data-task-due-date]').value || null,
    description: card.querySelector('[data-task-description]').value.trim(),
    // 【停用】任務的其他欄位
    // links,
    // checklist: [...card.querySelectorAll('.checklist-row')].map(row => ({
    //   text: row.querySelector('[data-check-text]').value.trim(), done: row.querySelector('[data-check-done]').checked
    // })).filter(item => item.text),
    // labels: [...new Set(card.querySelector('[data-task-labels]').value.split(/[,，、\s]+/).map(label => label.trim()).filter(Boolean))].slice(0, 5),
    // priority: card.querySelector('[data-task-priority]').value,
    // assignee: card.querySelector('[data-task-assignee]').value.trim(),
    // recurrence: card.querySelector('[data-task-recurrence]').value,
    // estimate_minutes: number('[data-task-estimate]'),
    // spent_minutes: number('[data-task-spent]'),
    // blocked_by: [...card.querySelectorAll('[data-blocked-by]:checked')].map(box => box.dataset.blockedBy),
    // refs: [...card.querySelectorAll('.ref-row')].map(row => JSON.parse(row.dataset.ref)),
    // 【停用結束】任務的其他欄位
    ...(card.querySelector('[data-issue-severity]') ? {
      issue_severity: card.querySelector('[data-issue-severity]').value,
      issue_frequency: card.querySelector('[data-issue-frequency]').value,
      issue_reproduction: card.querySelector('[data-issue-reproduction]').value.trim()
    } : {})
  };
}

// 【說明】把任務移到另一欄（按「進行中 →」或拖曳都會到這裡）。
async function moveToColumn(taskIdValue, columnId, position) {
  // find：找出第一個符合條件的，找不到就是 undefined。
  const task = tasks.find(item => item.id === taskIdValue);
  const column = boardColumns().find(item => item.id === columnId);
  if (!task || !column) return;
  const blockers = openBlockers(task);
  if (column.status === 'done' && blockers.length
      && !confirm(`「${task.title}」還在等：${blockers.map(item => item.title).join('、')}。確定要移到「${column.title}」嗎？`)) return;
  const body = { status: column.status, column_id: column.id };
  if (position !== undefined) body.position = position;
  // 送出 PATCH，只包含 status 和 column_id。
  const saved = await saveTask(taskPath(task.id), 'PATCH', body, { quiet: true });
  if (saved && column.limit) {
    const count = tasks.filter(item => !item.archived && columnOf(item) === column).length;
    if (count > column.limit) showToast(`「${column.title}」已經有 ${count} 個任務，超過上限 ${column.limit}。`);
  }
}

// 【說明】看板上所有按鈕的點擊都在這裡處理（事件委派）。
// 卡片是後來才產生的，所以監聽放在外層的看板，不用每張卡片各綁一次。
$('#kanban-board').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || workflowBusy) return;
  // dataset：按鈕身上 data- 開頭的屬性，例如 data-move-column 就是 dataset.moveColumn。
  const { dataset } = button;
  if (dataset.saveTask) {
    const body = collectTask(button.closest('.task-card'), dataset.saveTask);
    if (body) void saveTask(taskPath(dataset.saveTask), 'PATCH', body);
  // 【停用】參考網址、檢查清單、引用、附件的按鈕
  // } else if (dataset.addLink) {
  //   const box = button.closest('[data-links-for]');
  //   if (box.querySelectorAll('.link-row').length >= MAX_LINKS) {
  //     setStatus(`一個任務最多 ${MAX_LINKS} 個參考網址。`, true);
  //     return;
  //   }
  //   const row = linkRow();
  //   button.before(row);
  //   row.querySelector('[data-link-url]').focus();
  // } else if (dataset.removeLink !== undefined) {
  //   button.closest('.link-row').remove();
  // } else if (dataset.addCheck) {
  //   if (button.parentElement.querySelectorAll('.checklist-row').length >= 30) return;
  //   const row = checklistRow();
  //   button.before(row);
  //   row.querySelector('[data-check-text]').focus();
  // } else if (dataset.removeCheck !== undefined) {
  //   button.closest('.checklist-row').remove();
  // } else if (dataset.removeRef !== undefined) {
  //   button.closest('.ref-row').remove();
  // } else if (dataset.openRef) {
  //   openRef(JSON.parse(dataset.openRef));
  // } else if (dataset.removeFile) {
  //   void removeFile(dataset.taskId, dataset.removeFile);
  // 【停用結束】參考網址、檢查清單、引用、附件的按鈕
  } else if (dataset.moveColumn) {
    // 按「進行中 →」。void 表示不等它做完，也不使用回傳值。
    void moveToColumn(dataset.moveColumn, dataset.toColumn);
  // 【停用】封存按鈕
  // } else if (dataset.archiveTask) {
  //   const task = tasks.find(item => item.id === dataset.archiveTask);
  //   if (task) void saveTask(taskPath(task.id), 'PATCH', { archived: !task.archived }, { quiet: true });
  // 【停用結束】封存按鈕
  } else if (dataset.deleteTask) {
    void deleteTask(tasks.find(task => task.id === dataset.deleteTask));
  } else if (dataset.calendarMove) {
    const [year, month] = (boardFilters.month || todayIso().slice(0, 7)).split('-').map(Number);
    const moved = new Date(year, month - 1 + Number(dataset.calendarMove), 1);
    boardFilters.month = `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, '0')}`;
    renderTasks();
  } else if (dataset.focusTask) {
    focusTask(dataset.focusTask);
  // 【停用】刪除留言
  // } else if (dataset.deleteComment) {
  //   void deleteComment(dataset.taskId, dataset.deleteComment);
  // 【停用結束】刪除留言
  }
});

// 【停用】點引用標籤
// // 需求 46: a GDD reference opens that section; a node reference opens the canvas.
// function openRef(ref) {
//   if (ref.type === 'gdd') {
//     setTab('ideas');
//     gddState.hidden.delete(ref.key);
//     refreshGdd();
//     const target = $(`#ideas-form [name="${CSS.escape(ref.key)}"]`) || $(`#ideas-form [name="section-${CSS.escape(ref.key)}"]`);
//     target?.scrollIntoView({ block: 'center' });
//     target?.focus();
//   } else if (ref.type === 'card') {
//     window.open(`index.html?project=${encodeURIComponent(projectId)}&card=${encodeURIComponent(ref.work_id)}#decks`, '_blank', 'noopener');
//   } else setTab('canvas');
// }
// 【停用結束】點引用標籤

// 【說明】跳到看板上的某個任務，展開並閃一下。
function focusTask(id) {
  boardFilters.view = 'board';
  if (!taskMatches(tasks.find(task => task.id === id) || {})) Object.assign(boardFilters, { query: '', stage: '', label: '', priority: '', archived: true });
  syncBoardControls();
  renderTasks();
  const card = $(`#kanban-board [data-task-id="${CSS.escape(id)}"]`);
  if (card) {
    card.scrollIntoView({ block: 'center' });
    card.querySelector('.task-edit').open = true;
    card.classList.add('is-flash');
    setTimeout(() => card.classList.remove('is-flash'), 1600);
  }
}

// 【停用】任務引用選單、展開任務時載入留言與畫布節點：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// $('#kanban-board').addEventListener('change', event => {
//   const target = event.target;
//   if (target.dataset.addGddRef !== undefined && target.value) {
//     target.closest('.refs-editor').querySelector('.ref-list').append(refRow({ type: 'gdd', key: target.value }));
//     target.value = '';
//   } else if (target.dataset.addNodeRef !== undefined && target.value) {
//     const node = canvasNodes.find(item => `${item.work_id}:${item.node_id}` === target.value);
//     if (node) target.closest('.refs-editor').querySelector('.ref-list').append(refRow({ type: 'node', ...node }));
//     target.value = '';
//   } else if (target.dataset.addCardRef !== undefined && target.value) {
//     const label = target.options[target.selectedIndex].textContent;
//     target.closest('.refs-editor').querySelector('.ref-list').append(refRow({ type: 'card', work_id: target.value, text: label }));
//     target.value = '';
//   }
// });

// // Opening a task's editor loads its comments and history, and the canvas nodes it can point at.
// $('#kanban-board').addEventListener('toggle', event => {
//   const editor = event.target;
//   if (!editor.matches?.('.task-edit') || !editor.open) return;
//   void loadActivity(editor.dataset.editor);
//   void loadCanvasNodes(editor);
// }, true);

// async function loadCanvasNodes(editor) {
//   try {
//     const cards = (await authJson('api/works')).items.filter(work => work.kind === 'card' && work.project_id === projectId);
//     const cardPicker = editor.querySelector('[data-add-card-ref]');
//     if (cardPicker) cardPicker.replaceChildren(new Option('＋ 引用要修改的卡牌…', ''), ...cards.map(card => new Option(card.name, card.id)));
//     if (!canvasNodes.length) {
//       const works = (await authJson('api/works')).items.filter(work => work.kind === 'canvas' && work.project_id === projectId);
//       canvasNodes = works.flatMap(work => work.nodes.map(node => ({ work_id: work.id, node_id: node.id,
//         text: `${work.name}：${node.text}`.replace(/\s+/g, ' ').slice(0, 120) })));
//     }
//     const pick = editor.querySelector('[data-add-node-ref]');
//     if (pick && pick.options.length === 1) {
//       canvasNodes.forEach(node => {
//         const option = element('option', '', node.text);
//         option.value = `${node.work_id}:${node.node_id}`;
//         pick.append(option);
//       });
//       if (!canvasNodes.length) pick.options[0].textContent = '（這個專案還沒有畫布節點）';
//     }
//   } catch { /* references to GDD sections still work */ }
// }

// const EVENT_TEXT = { created: '建立', status: '狀態', column: '移動欄位', stage: '換階段', title: '改名', archived: '封存', unarchived: '取消封存' };
// 【停用結束】任務引用選單、展開任務時載入留言與畫布節點
const STATUS_TEXT = { todo: '待辦', doing: '進行中', done: '已完成' };

// 【停用】任務留言與紀錄、附件上傳：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// async function loadActivity(id) {
//   const box = $(`#kanban-board [data-activity-for="${CSS.escape(id)}"]`);
//   if (!box) return;
//   try {
//     const { comments, events } = await authJson(`${taskPath(id)}/activity`);
//     const list = element('ul', 'activity-list');
//     comments.forEach(comment => {
//       const item = element('li', 'is-comment');
//       item.append(element('b', '', comment.author || '我'), element('time', '', comment.created_at.slice(0, 16).replace('T', ' ')),
//         element('p', '', comment.text));
//       const remove = element('button', 'link-remove', '×');
//       remove.type = 'button';
//       remove.dataset.deleteComment = comment.id;
//       remove.dataset.taskId = id;
//       remove.setAttribute('aria-label', '刪除這則留言');
//       item.append(remove);
//       list.append(item);
//     });
//     const history = element('details', 'activity-history');
//     history.append(element('summary', '', `活動紀錄（${events.length}）`));
//     const eventsList = element('ul');
//     events.forEach(item => eventsList.append(element('li', '', `${item.created_at.slice(5, 16).replace('T', ' ')} ${item.actor ? `${item.actor} ` : ''}${EVENT_TEXT[item.kind] || item.kind}`
//       + (item.detail ? `：${item.detail.replace(/\b(todo|doing|done)\b/g, word => STATUS_TEXT[word])}` : ''))));
//     history.append(eventsList);
//     const form = element('form', 'comment-form');
//     form.dataset.commentFor = id;
//     const text = element('textarea');
//     text.rows = 2;
//     text.maxLength = 1000;
//     text.placeholder = '留言或備註…';
//     text.name = 'text';
//     const send = element('button', 'secondary', '留言');
//     send.type = 'submit';
//     form.append(text, send);
//     box.replaceChildren(element('p', 'task-field-title', `留言（${comments.length}）`), list, form, history);
//   } catch { box.replaceChildren(); }
// }

// $('#kanban-board').addEventListener('submit', async event => {
//   const form = event.target.closest('[data-comment-for]');
//   if (!form) return;
//   event.preventDefault();
//   const text = form.text.value.trim();
//   if (!text) return;
//   try {
//     await authJson(`${taskPath(form.dataset.commentFor)}/comments`, { method: 'POST', body: { text } });
//     await loadActivity(form.dataset.commentFor);
//   } catch (problem) { showToast(`留言失敗：${problem.message}`); }
// });

// async function deleteComment(id, commentId) {
//   try {
//     await authJson(`${taskPath(id)}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
//     await loadActivity(id);
//   } catch (problem) { showToast(`刪除失敗：${problem.message}`); }
// }

// // Reference links typed in a task's editor; null (and a message) when one is not a web address.
// function collectLinks(card) {
//   const links = [];
//   for (const row of card.querySelectorAll('.link-row')) {
//     const title = row.querySelector('[data-link-title]').value.trim();
//     const url = row.querySelector('[data-link-url]').value.trim();
//     if (!url && !title) continue;
//     if (!webLink(url)) {
//       setStatus('參考網址要是完整的網址，以 http:// 或 https:// 開頭。', true);
//       row.querySelector('[data-link-url]').focus();
//       return null;
//     }
//     links.push({ title, url });
//   }
//   return links;
// }

// // Attachments go straight to the server as the raw file (no form encoding); the type is checked there.
// async function uploadOne(taskId, file, retry = true) {
//   const response = await fetch(`api/projects/${encodeURIComponent(projectId)}/files?task=${encodeURIComponent(taskId)}`
//     + `&name=${encodeURIComponent(file.name)}`, {
//     method: 'POST', credentials: 'same-origin', body: file,
//     headers: { Accept: 'application/json', 'Content-Type': 'application/octet-stream', ...csrfHeaders() }
//   });
//   const data = await response.json().catch(() => ({}));
//   if (response.status === 403 && data.code === 'csrf' && retry) {
//     await refreshAuth();
//     return uploadOne(taskId, file, false);
//   }
//   if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `伺服器回應 HTTP ${response.status}`);
//   return data;
// }

// async function uploadFiles(taskId, files) {
//   const task = tasks.find(item => item.id === taskId);
//   if (!task) return;
//   let added = 0;
//   for (const file of files) {
//     if (file.size > MAX_FILE_BYTES) {
//       setStatus(`「${file.name}」超過 5 MB，沒有上傳。`, true);
//       continue;
//     }
//     setStatus(`正在上傳「${file.name}」…`);
//     try {
//       task.attachments = [...(task.attachments || []), await uploadOne(taskId, file)];
//       added++;
//     } catch (error) {
//       setStatus(`「${file.name}」上傳失敗：${error.message}`, true);
//     }
//     refreshTaskCard(task);
//   }
//   if (added) setStatus(`已上傳 ${added} 個附件。`);
// }

// async function removeFile(taskId, fileId) {
//   const task = tasks.find(item => item.id === taskId);
//   const file = task?.attachments?.find(item => item.id === fileId);
//   if (!file || !confirm(`刪除附件「${file.name}」？刪除後無法復原。`)) return;
//   try {
//     await authJson(`api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
//     task.attachments = task.attachments.filter(item => item.id !== fileId);
//     refreshTaskCard(task);
//     setStatus(`已刪除附件「${file.name}」。`);
//   } catch (error) {
//     setStatus(`刪除附件失敗：${error.message}`, true);
//   }
// }

// $('#kanban-board').addEventListener('change', event => {
//   const input = event.target.closest('[data-upload-for]');
//   if (!input || !input.files.length) return;
//   const files = [...input.files];
//   input.value = '';
//   void uploadFiles(input.dataset.uploadFor, files);
// });
// 【停用結束】任務留言與紀錄、附件上傳

// Deleting takes one click; the message at the bottom offers 「復原」 for a few seconds (需求 57).
// 【說明】刪除任務，並提供「復原」。
async function deleteTask(task) {
  if (!task) return;
  const deleted = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}`,
    'DELETE', {}, { quiet: true });
  if (deleted) showToast(`已刪除任務「${task.title}」。`, { onAction: () => { void restoreTask(task); } });
}

// 【說明】等到沒有在儲存為止。
function whenIdle() {
  return new Promise(resolve => {
    const check = () => (workflowBusy ? setTimeout(check, 100) : resolve());
    check();
  });
}

// 「復原」 creates the task again with the same id, title, column, stage and due date.
// 【說明】復原刪掉的任務：用原本的內容重新新增一次。
async function restoreTask(task) {
  const body = { id: task.id, title: task.title, status: task.status, stage: task.stage, due_date: task.due_date || null,
    description: task.description || '', labels: task.labels || [], column_id: task.column_id || '' };
    /* 【停用】這些欄位後端不收了：links: task.links || [], checklist: task.checklist || [],
    priority: task.priority || '', assignee: task.assignee || '',
    estimate_minutes: task.estimate_minutes ?? null, spent_minutes: task.spent_minutes ?? null,
    blocked_by: task.blocked_by || [], recurrence: task.recurrence || '', refs: task.refs || [] */
  if (task.position != null) body.position = task.position;
  body.issue_severity = task.issue_severity || '';
  body.issue_frequency = task.issue_frequency || '';
  body.issue_reproduction = task.issue_reproduction || '';
  if (playtests.some(item => item.id === task.playtest_id)) {
    body.playtest_id = task.playtest_id;
    body.playtest_decision = task.playtest_decision || '';
  }
  let restored = false;
  for (let attempt = 0; attempt < 2 && !restored; attempt++) {  // a second try after loading a newer version
    await whenIdle();
    restored = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', body, { quiet: true });
  }
  showToast(restored ? `已復原任務「${task.title}」。` : `無法復原任務「${task.title}」，請重新新增。`);
}

let draggedTask = '';
// 【說明】拖拉任務。dragstart：開始拖，記住是哪一張。
$('#kanban-board').addEventListener('dragstart', event => {
  const card = event.target.closest('[data-task-id]');
  if (!card || workflowBusy) return;
  draggedTask = card.dataset.taskId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedTask);
});
// 【說明】dragover：拖到欄位上方。要 preventDefault，瀏覽器才允許放下。
$('#kanban-board').addEventListener('dragover', event => {
  if (event.target.closest('.kanban-column')) event.preventDefault();
});
// 需求 62: dropping onto a card puts the task just before it; dropping on the column puts it at the end.
// 【說明】drop：放下。算出要排在哪兩張中間，再呼叫 moveToColumn 儲存。
$('#kanban-board').addEventListener('drop', event => {
  const column = event.target.closest('.kanban-column');
  if (!column || !draggedTask || workflowBusy) return;
  event.preventDefault();
  const columnTasks = orderedTasks(tasks.filter(task => taskMatches(task) && columnOf(task).id === column.dataset.column
    && task.id !== draggedTask));
  const index = new Map(tasks.map((task, position) => [task.id, position]));
  const key = task => (task.position ?? 1e6 + index.get(task.id) * 1000);
  const before = event.target.closest('.task-card');
  const at = before ? columnTasks.findIndex(task => task.id === before.dataset.taskId) : columnTasks.length;
  const previous = columnTasks[at - 1], next = columnTasks[at];
  const position = previous && next ? (key(previous) + key(next)) / 2 : previous ? key(previous) + 1000 : next ? key(next) - 1000 : 1000;
  void moveToColumn(draggedTask, column.dataset.column, position);
  draggedTask = '';
});

// 需求 63: on a phone, swipe a card left or right to move it to the neighbouring column.
let swipe = null;
// 【說明】手機：左右滑動任務卡片可以換欄。記下手指開始的位置。
$('#kanban-board').addEventListener('touchstart', event => {
  const card = event.target.closest('.task-card');
  if (!card || event.target.closest('.task-edit, input, textarea, select, button, a')) return;
  swipe = { id: card.dataset.taskId, x: event.touches[0].clientX, y: event.touches[0].clientY, card };
}, { passive: true });
// 【說明】滑動時卡片跟著移動一點。
$('#kanban-board').addEventListener('touchmove', event => {
  if (!swipe) return;
  const dx = event.touches[0].clientX - swipe.x;
  if (Math.abs(dx) > Math.abs(event.touches[0].clientY - swipe.y)) swipe.card.style.transform = `translateX(${dx / 3}px)`;
}, { passive: true });
// 【說明】放開時，左右距離夠大才換欄，避免和上下捲動搞混。
$('#kanban-board').addEventListener('touchend', event => {
  if (!swipe) return;
  const { id, x, y, card } = swipe;
  swipe = null;
  card.style.transform = '';
  const dx = event.changedTouches[0].clientX - x, dy = event.changedTouches[0].clientY - y;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  const list = boardColumns();
  const task = tasks.find(item => item.id === id);
  const target = list[list.indexOf(columnOf(task)) + (dx > 0 ? 1 : -1)];
  if (target) void moveToColumn(id, target.id);
});

// Board toolbar: search, filters, views, 「封存已完成」 and the column settings.
// 【說明】讓工具列上的欄位和目前的篩選一致。
function syncBoardControls() {
  $('#filter-query').value = boardFilters.query;
  // $('#filter-stage').value = boardFilters.stage;  // 【停用】依階段篩選
  $('#filter-priority').value = boardFilters.priority;
  $('#filter-archived').checked = boardFilters.archived;
}
// 【說明】改變搜尋或篩選，只重畫畫面，不用連後端。
$('#board-toolbar').addEventListener('input', event => {
  const target = event.target;
  if (target.id === 'filter-query') boardFilters.query = target.value.trim();
  // 【停用】依階段、標籤篩選
  // else if (target.id === 'filter-stage') boardFilters.stage = target.value;
  // else if (target.id === 'filter-label') boardFilters.label = target.value;
  // 【停用結束】依階段、標籤篩選
  else if (target.id === 'filter-priority') boardFilters.priority = target.value;
  else if (target.id === 'filter-archived') boardFilters.archived = target.checked;
  else return;
  renderTasks();
});
// 【說明】切換看板／月曆／時間軸，以及封存已完成的任務。
$('#board-toolbar').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.boardView) {
    boardFilters.view = button.dataset.boardView;
    renderTasks();
  } else if (button.id === 'archive-done') {
    const done = tasks.filter(task => task.status === 'done' && !task.archived);
    if (!done.length) { showToast('沒有可以封存的已完成任務。'); return; }
    let archived = 0;
    for (const task of done) {
      await whenIdle();
      if (await saveTask(taskPath(task.id), 'PATCH', { archived: true }, { quiet: true })) archived++;
    }
    showToast(`已封存 ${archived} 個已完成的任務，勾選「顯示封存」就能看到。`);
  } // 【停用】欄位設定 else if (button.id === 'edit-columns') openColumnEditor();
});

// 【停用】看板欄位設定
// // 需求 55: columns of your own (e.g. 待測試、卡住了), each counted as to-do, doing or done, with a limit.
// function columnRow(column = { id: '', title: '', status: 'doing', limit: null }) {
//   const row = element('div', 'column-row');
//   row.dataset.columnId = column.id || `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
//   const title = input('text', column.title, { columnTitle: '' }, { maxLength: 20, required: true, placeholder: '欄位名稱' });
//   const status = select([['todo', '算待辦'], ['doing', '算進行中'], ['done', '算已完成']], column.status, { columnStatus: '' });
//   const limit = input('number', column.limit ?? '', { columnLimit: '' }, { min: 1, max: 100, placeholder: '上限' });
//   const up = element('button', 'link-remove', '↑');
//   up.type = 'button';
//   up.dataset.columnUp = '';
//   up.setAttribute('aria-label', '往前移');
//   const remove = element('button', 'link-remove', '×');
//   remove.type = 'button';
//   remove.dataset.columnRemove = '';
//   remove.setAttribute('aria-label', '移除這個欄位');
//   row.append(title, status, limit, up, remove);
//   return row;
// }

// function openColumnEditor() {
//   $('#column-rows').replaceChildren(...boardColumns().map(columnRow));
//   $('#column-error').hidden = true;
//   $('#column-dialog').showModal();
// }

// $('#column-dialog').addEventListener('click', event => {
//   const button = event.target.closest('button');
//   if (!button) return;
//   if (button.id === 'add-column') {
//     if ($('#column-rows').children.length < 8) $('#column-rows').append(columnRow());
//   } else if (button.dataset.columnRemove !== undefined) button.closest('.column-row').remove();
//   else if (button.dataset.columnUp !== undefined) {
//     const row = button.closest('.column-row');
//     row.previousElementSibling?.before(row);
//   } else if (button.dataset.close) $('#column-dialog').close();
// });

// $('#column-form').addEventListener('submit', async event => {
//   event.preventDefault();
//   const list = [...$('#column-rows').children].map(row => {
//     const limit = row.querySelector('[data-column-limit]').value.trim();
//     return { id: row.dataset.columnId, title: row.querySelector('[data-column-title]').value.trim(),
//       status: row.querySelector('[data-column-status]').value, limit: limit ? Number(limit) : null };
//   });
//   const error = $('#column-error');
//   if (!list.length || !list.some(column => column.status === 'todo') || !list.some(column => column.status === 'done')) {
//     error.textContent = '至少要有一個「算待辦」和一個「算已完成」的欄位。';
//     error.hidden = false;
//     return;
//   }
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: { columns: list } });
//     project.columns = saved.columns;
//     if (workflow) workflow.updated_at = saved.updated_at;
//     $('#column-dialog').close();
//     renderTasks();
//     showToast('看板欄位已更新。');
//   } catch (problem) {
//     error.textContent = `儲存失敗：${problem.message}`;
//     error.hidden = false;
//   }
// });
// 【停用結束】看板欄位設定

// 【說明】點側欄的分頁。
$('#project-nav').addEventListener('click', event => {
  const tab = event.target.closest('[role=tab]');
  if (!tab) return;
  setTab(tab.dataset.panel);
  setSidebar(false);
});
// 【說明】用方向鍵切換分頁。
$('#project-nav').addEventListener('keydown', event => {
  if (!event.target.closest('[role=tab]')) return;
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...document.querySelectorAll('[role=tab]')].filter(tab => getComputedStyle(tab).display !== 'none');  // css/mvp.css 收起的不算
  const current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (current + (forward ? 1 : tabs.length - 1)) % tabs.length;
  event.preventDefault();
  setTab(tabs[index].dataset.panel, true);
});

// 【說明】網址的 # 改變時切換分頁。
window.addEventListener('hashchange', () => {
  const tab = location.hash.slice(1);
  if (document.querySelector(`[role=tab][data-panel="${CSS.escape(tab)}"]`)) setTab(tab, false, false);
});

// 【停用】版本控制：複製指令
// $('#copy-commands').addEventListener('click', async () => {
//   try {
//     await navigator.clipboard.writeText($('#git-commands').textContent);
//     setStatus('Git 指令已複製。');
//   } catch {
//     setStatus('無法存取剪貼簿；請選取指令區塊並手動複製。', true);
//   }
// });
// 【停用結束】版本控制：複製指令

// False, with a message on the page, when the project cannot be opened yet.
// 【說明】載入前的檢查：網址有沒有專案編號？有沒有登入？
async function readyToLoad() {
  if (!projectId) {
    setStatus('網址缺少專案編號，請從「我的專案」重新開啟。', true);
    return false;
  }
  if (authState().status === 'unknown') await refreshAuth();
  if (authState().status === 'signed-in') return true;
  if (authState().status === 'anonymous') showLoginPrompt();
  else setStatus('目前無法確認登入狀態，請重新整理頁面或稍後再試。', true);
  return false;
}

// 【說明】一次讀取 GDD、版本時間、任務、試玩。
// Promise.all：同時送出全部請求，等全部回來再繼續，比一個一個等快。
async function fetchProjectData() {
  const path = `api/projects/${encodeURIComponent(projectId)}`;
  const [savedWorkspace, savedWorkflow, savedTasks, savedPlaytests /* 【停用】, savedDevlogs */] = await Promise.all(
    ['workspace', 'workflow', 'tasks', 'playtests' /* 【停用】, 'devlogs' */].map(part => authJson(`${path}/${part}`)));
  workspace = savedWorkspace;
  workflow = savedWorkflow;
  tasks = savedTasks.items;
  playtests = savedPlaytests.items;
  // devlogs = savedDevlogs.items;  // 【停用】開發日誌
  project.stage = workflow.stage;
  project.updated_at = workflow.updated_at;
}

// 【說明】顯示專案名稱、類型和階段。
function renderProjectHeader() {
  applyStageNames();
  // 【停用】匯出專案、下載 Word、列印、規則書、盲測包
  // // The canvas and card tools are tabs of this page now; the export menu also offers Word, print and a blind pack.
  // $('#blind-pack').href = `api/projects/${encodeURIComponent(projectId)}/export?format=blind`;
  // for (const format of ['zip', 'md', 'json']) {
  //   $(`#export-${format}`).href = `api/projects/${encodeURIComponent(projectId)}/export?format=${format}`;
  // }
  // $('#export-menu').hidden = false;
  // $('#export-word').href = `api/projects/${encodeURIComponent(projectId)}/export?format=doc`;
  // $('#print-gdd').href = `print.html?id=${encodeURIComponent(projectId)}`;
  // $('#print-rulebook').href = `print.html?id=${encodeURIComponent(projectId)}&mode=rulebook`;
  // 【停用結束】匯出專案、下載 Word、列印、規則書、盲測包
  $('#workspace-title').textContent = project.name;
  $('#project-name').textContent = project.name;
  $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage] || project.stage}`;
}

// 【說明】打開網址指定的分頁，沒有指定就打開總覽。
function openRequestedTab() {
  const tab = location.hash.slice(1);
  const requestedTab = document.querySelector(`[role=tab][data-panel="${CSS.escape(tab)}"]`);
  setTab(requestedTab ? tab : 'today', false);
}

// 【說明】打開頁面時從這裡開始：確認登入 → 讀資料 → 畫到畫面。
async function load() {
  if (!await readyToLoad()) return;
  try {
    const data = await authJson('api/member/projects');
    // 從我的專案清單，找出網址上的那一個。
    project = data.items.find(item => item.id === projectId);
    if (!project) {
      setStatus('找不到此專案，或你沒有檢視權限。', true);
      return;
    }
    await fetchProjectData();
    renderProjectHeader();
    fillInfoForm();
    // void loadAssets();  // 【停用】素材庫
    // 這幾個不等它們做完，先把主要畫面顯示出來。
    void loadFeedback();
    void loadProgress();
    void loadVersions();
    void loadPlaytestExtras();
    // void loadSourceExtras();  // 【停用】檔案與連結
    // void startTeam();  // 【停用】團隊
    applyReadOnly();
    render();
    // renderDevlogs();  // 【停用】開發日誌
    openRequestedTab();
    $('#workspace-content').hidden = false;
    $('#sample-guide').hidden = new URLSearchParams(location.search).get('guide') !== '1';
    $('#project-nav').hidden = false;
    setStatus('');
  } catch (error) {
    setStatus(`載入工作區失敗：${error.message}`, true);
  }
}

// ── Playtest records (需求 89) and tasks made from their decisions (需求 92) ─────────────────────
// 【說明】試玩紀錄的 API 網址，有 id 就是某一筆。
const playtestPath = (id = '') => `api/projects/${encodeURIComponent(projectId)}/playtests${id ? `/${encodeURIComponent(id)}` : ''}`;
// 【說明】「決定」一行一個，切成陣列。
const decisionLines = item => item.decisions.split('\n').map(line => line.trim()).filter(Boolean);
// 【說明】找出這個決定已經轉成哪個任務。
const taskForDecision = (item, line) => tasks.find(task => task.playtest_id === item.id &&
  (task.playtest_decision ? task.playtest_decision === line : task.title === line.slice(0, 120)));
// 【說明】這個決定轉成任務了嗎？
const madeFrom = (item, line) => Boolean(taskForDecision(item, line));

// let testers = [];  // 【停用】測試者名單
//                // who tested which version (需求 95)
let projectDecks = [];          // this project's decks, for 「使用的牌組」 (需求 89)
// 【說明】把人數、時間、回合等組成一行字。
function playtestFacts(item) {
  const deck = item.deck_id ? projectDecks.find(entry => entry.id === item.deck_id)?.name || '牌組' : '';
  return [item.players ? `${item.players} 人` : '', item.minutes ? `${item.minutes} 分鐘` : '',
    item.rounds ? `${item.rounds} 回合` : '', item.version, deck ? `牌組：${deck}` : '']
    .filter(Boolean).join(' · ');
}

// 【說明】建立小按鈕，data 會變成按鈕上的 data- 屬性。
function smallButton(text, data, className = 'secondary') {
  const button = element('button', className, text);
  button.type = 'button';
  Object.assign(button.dataset, data);
  return button;
}

// 【說明】畫出全部試玩紀錄，每個決定旁邊有「轉成任務」。
function renderPlaytests() {
  const list = $('#playtest-list');
  if (!list) return;
  $('#playtest-count').textContent = String(playtests.length);
  if (!playtests.length) {
    list.replaceChildren();   // the 「＋ 新增試玩紀錄」 button above says enough
    renderToday();
    return;
  }
  list.replaceChildren(...playtests.map(item => {
    const card = element('article', 'playtest-card');
    card.dataset.playtestId = item.id;
    const head = element('div', 'playtest-head');
    const title = element('h3', '', item.played_on);
    const facts = playtestFacts(item);
    if (facts) title.append(element('small', '', facts));
    const actions = element('div', 'playtest-actions');
    actions.append(smallButton('編輯', { editPlaytest: item.id }), smallButton('刪除', { deletePlaytest: item.id }, 'task-delete'));
    head.append(title, actions);
    card.append(head);
    if (item.scores?.length) {
      const scores = element('p', 'playtest-scores');
      scores.append(...item.scores.map(seat => element('span', seat.won ? 'is-winner' : '',
        `${seat.seat} 號${seat.name ? ` ${seat.name}` : ''}${seat.score !== null && seat.score !== undefined ? `：${seat.score}` : ''}${seat.won ? ' ★' : ''}`)));
      card.append(scores);
    }
    // 【停用】測試者
    // const who = (item.tester_ids || []).map(id => testers.find(entry => entry.id === id)?.name).filter(Boolean);
    // if (who.length) card.append(element('p', 'playtest-testers', `測試者：${who.join('、')}`));
    // 【停用結束】測試者
    for (const [label, text] of [['結果', item.result], ['觀察', item.notes]]) {
      if (!text) continue;
      const block = element('div', 'playtest-block');
      block.append(element('h4', '', label), element('p', '', text));
      card.append(block);
    }
    if (item.followups?.length) {
      const block = element('div', 'playtest-block');
      block.append(element('h4', '', '前次修改的驗證結果'));
      for (const followup of item.followups) {
        const task = tasks.find(entry => entry.id === followup.task_id);
        const row = element('div');
        if (task) {
          const link = smallButton(task.title, { reviewTask: task.id }, 'link-button');
          link.dataset.viewOk = '';
          row.append(link);
        } else row.append(element('span', '', '已刪除的任務'));
        row.append(element('strong', '', ` · ${FOLLOWUP_OUTCOMES[followup.outcome]}`));
        if (followup.note) row.append(element('p', '', followup.note));
        if (task?.status === 'done' && ['unchanged', 'worse'].includes(followup.outcome) && latestFollowup(task)?.test.id === item.id) {
          row.append(smallButton('重新開啟任務', { reopenIssue: task.id }));
        }
        block.append(row);
      }
      card.append(block);
    }
    const lines = decisionLines(item);
    if (lines.length) {
      const block = element('div', 'playtest-block playtest-decisions');
      block.append(element('h4', '', '決定'));
      const decisions = element('ul');
      for (const line of lines) {
        const row = element('li');
        row.append(element('span', '', line));
        const linked = taskForDecision(item, line);
        if (linked) {
          const task = smallButton(`查看任務 · ${STATUS_TEXT[linked.status]}`, { reviewTask: linked.id }, 'secondary');
          task.dataset.viewOk = '';
          row.append(task);
        } else row.append(smallButton('轉成任務', { taskFrom: item.id, line }));
        decisions.append(row);
      }
      block.append(decisions);
      if (lines.filter(line => !madeFrom(item, line)).length > 1) {
        block.append(smallButton('全部轉成任務', { allTasksFrom: item.id }, 'primary'));
      }
      card.append(block);
    }
    return card;
  }));
  renderToday();   // 「今天」 counts the decisions still waiting
}

// 需求 94: from the seat scores, how often each seat wins (is going first too strong?), and the average game.
// 【說明】平衡數據：平均時間、各座位的勝率。
function renderBalance() {
  const box = $('#balance-box');
  if (!box) return;
  const scored = playtests.filter(item => item.scores?.some(seat => seat.won));
  const timed = playtests.filter(item => item.minutes);
  const rounds = playtests.filter(item => item.rounds);
  if (!scored.length && !timed.length && !rounds.length) { box.replaceChildren(); return; }
  const seats = new Map();
  scored.forEach(item => item.scores.forEach(seat => {
    const entry = seats.get(seat.seat) || { games: 0, wins: 0 };
    entry.games++; entry.wins += seat.won ? 1 : 0;
    seats.set(seat.seat, entry);
  }));
  const average = (list, field) => (list.reduce((sum, item) => sum + item[field], 0) / list.length).toFixed(0);
  const heading = element('h3', '', '平衡數據');
  const facts = element('p', 'balance-facts', [
    `${playtests.length} 場紀錄`, timed.length ? `平均 ${average(timed, 'minutes')} 分鐘` : '', rounds.length ? `平均 ${average(rounds, 'rounds')} 回合` : ''
  ].filter(Boolean).join(' · '));
  box.replaceChildren(heading, facts);
  if (seats.size) {
    const list = element('ul', 'seat-wins');
    [...seats].sort((a, b) => a[0] - b[0]).forEach(([seat, { games, wins }]) => {
      const row = element('li');
      const bar = element('span', 'share-bar');
      const fill = element('i');
      fill.style.setProperty('--size', `${Math.round(wins / games * 100)}%`);
      bar.append(fill);
      row.append(element('span', '', `${seat} 號位`), bar, element('span', '', `勝 ${wins}／${games} 場（${Math.round(wins / games * 100)}%）`));
      list.append(row);
    });
    const first = seats.get(1);
    const expected = 1 / Math.max(...scored.map(item => item.scores.length));
    box.append(element('h4', '', '各座位勝率'), list);
    if (first && first.games >= 3 && first.wins / first.games > expected * 1.5) {
      box.append(element('p', 'balance-warning', `1 號位（先手）勝率 ${Math.round(first.wins / first.games * 100)}%，明顯高於平均，可能太有利。`));
    }
  }
}

// 【說明】一個座位的成績欄位。
function seatRow(seat = { seat: 1, name: '', score: null, won: false }) {
  const row = element('div', 'seat-row');
  row.innerHTML = `<label>座位<input type="number" min="1" max="20" data-seat value="${seat.seat}"></label><label>玩家<input maxlength="20" data-seat-name></label><label>分數<input type="number" min="-99999" max="99999" data-seat-score></label><label class="check-field"><input type="checkbox" data-seat-won> 勝</label><button type="button" class="icon-button" data-remove-seat aria-label="移除這個座位">×</button>`;
  row.querySelector('[data-seat-name]').value = seat.name || '';
  row.querySelector('[data-seat-score]').value = seat.score ?? '';
  row.querySelector('[data-seat-won]').checked = !!seat.won;
  return row;
}
// 【說明】填入全部座位。
function setSeats(scores) { $('#score-rows').replaceChildren(...scores.map(seatRow)); }
// 【說明】讀出座位成績，完全沒填的不算。
function seatValues() {
  return [...document.querySelectorAll('#score-rows .seat-row')].map(row => ({
    seat: Math.max(1, Math.min(20, Number(row.querySelector('[data-seat]').value) || 1)),
    name: row.querySelector('[data-seat-name]').value.trim(),
    score: row.querySelector('[data-seat-score]').value === '' ? null : Number(row.querySelector('[data-seat-score]').value),
    won: row.querySelector('[data-seat-won]').checked
  })).filter(seat => seat.name || seat.score !== null || seat.won);
}
// 【停用】測試者名單
// function renderTesterChecks(chosen = []) {
//   const box = $('#playtest-testers');
//   if (!testers.length) { box.replaceChildren(element('small', 'form-hint', '先在下方的「測試者名單」加入測試者。')); return; }
//   box.replaceChildren(...testers.map(tester => {
//     const label = element('label', 'check-field');
//     const box_ = element('input');
//     box_.type = 'checkbox';
//     box_.value = tester.id;
//     box_.checked = chosen.includes(tester.id);
//     label.append(box_, document.createTextNode(` ${tester.name}`));
//     return label;
//   }));
// }
// 【停用結束】測試者名單
// 【說明】「使用的牌組」下拉選單。
function renderDeckOptions(value = '') {
  const select = $('#playtest-deck');
  select.replaceChildren(new Option('（沒有指定）', ''), ...projectDecks.map(deck => new Option(deck.name, deck.id)));
  select.value = projectDecks.some(deck => deck.id === value) ? value : '';
}
// 【停用】測試者名單
// function renderTesters() {
//   $('#tester-count').textContent = testers.length ? `${testers.length} 位` : '';
//   $('#tester-list').replaceChildren(...testers.map(tester => {
//     const row = element('li');
//     const text = element('span');
//     text.append(element('strong', '', tester.name));
//     if (tester.note) text.append(element('small', '', tester.note));
//     text.append(element('small', '', tester.sessions?.length
//       ? `測過：${tester.sessions.map(session => `${session.played_on}${session.version ? ` ${session.version}` : ''}`).join('、')}` : '還沒有試玩紀錄'));
//     row.append(text, smallButton('移除', { removeTester: tester.id }, 'link-button danger'));
//     return row;
//   }));
//   if (!$('#playtest-form').dataset.editing) renderTesterChecks([...document.querySelectorAll('#playtest-testers input:checked')].map(box => box.value));
// }
// 【停用結束】測試者名單
// 【說明】讀取這個專案的牌組，給試玩表單使用。
async function loadPlaytestExtras() {
  try {
    // 【停用】測試者名單
    // const [testerList, works] = await Promise.all([authJson(`api/projects/${encodeURIComponent(projectId)}/playtests-testers`), authJson('api/works')]);
    // testers = testerList.items;
    const works = await authJson('api/works');
    projectDecks = works.items.filter(work => work.kind === 'deck' && work.is_owner && work.project_id === projectId);
    renderDeckOptions($('#playtest-deck').value);
    // renderTesters();  // 【停用】測試者名單
    renderPlaytests();
    renderBalance();
  } catch (error) {
    setStatus(`載入測試者或牌組失敗：${error.message}`, true);
  }
}

// 【說明】新的紀錄排前面。
function sortPlaytests() {
  playtests.sort((a, b) => b.played_on.localeCompare(a.played_on) || b.created_at.localeCompare(a.created_at));
}

// 【說明】今天的日期，格式是 2026-12-23。
function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// 【說明】清空試玩表單。
function resetPlaytestForm(open = false) {
  const form = $('#playtest-form');
  form.reset();
  delete form.dataset.editing;
  form.elements.namedItem('played_on').value = today();
  setSeats([]);
  // renderTesterChecks([]);  // 【停用】測試者
  renderDeckOptions('');
  $('#playtest-followups').replaceChildren();
  $('#playtest-submit').textContent = '儲存試玩紀錄';
  $('#playtest-error').hidden = true;
  $('#playtest-new').open = open;
}

// 【說明】把一筆紀錄填回表單，進入編輯。dataset.editing 記住正在編輯哪一筆。
function editPlaytest(id) {
  const item = playtests.find(entry => entry.id === id);
  if (!item) return;
  const form = $('#playtest-form');
  resetPlaytestForm(true);
  form.dataset.editing = id;
  for (const field of ['played_on', 'players', 'minutes', 'rounds', 'version', 'result', 'notes', 'decisions']) {
    form.elements.namedItem(field).value = item[field] ?? '';
  }
  renderDeckOptions(item.deck_id || '');
  setSeats(item.scores || []);
  // renderTesterChecks(item.tester_ids || []);  // 【停用】測試者
  (item.followups || []).forEach(followup => addFollowup(followup));
  $('#playtest-submit').textContent = '更新試玩紀錄';
  $('#playtest-new').scrollIntoView({ block: 'nearest' });
  form.elements.namedItem('played_on').focus();
}

const FOLLOWUP_OUTCOMES = { resolved: '已解決', improved: '有改善', unchanged: '沒有改善', worse: '變得更差' };

// 【說明】加一列「前次修改的驗證結果」。
function addFollowup(followup = {}) {
  const row = element('div', 'followup-row');
  const choices = tasks.filter(task => task.playtest_id && task.status === 'done');
  const missing = followup.task_id && !choices.some(task => task.id === followup.task_id);
  const task = select([['', '選擇要驗證的任務…'], ...choices.map(item => [item.id, item.title]), ...(missing ? [[followup.task_id, tasks.find(item => item.id === followup.task_id)?.title || '已刪除的任務']] : [])], followup.task_id || '', { followupTask: '' });
  task.setAttribute('aria-label', '要驗證的任務');
  task.required = true;
  const outcome = select(Object.entries(FOLLOWUP_OUTCOMES), followup.outcome || 'resolved', { followupOutcome: '' });
  outcome.setAttribute('aria-label', '驗證結果');
  const note = element('textarea');
  note.dataset.followupNote = '';
  note.value = followup.note || '';
  note.maxLength = 2000;
  note.rows = 2;
  note.placeholder = '這次試玩如何確認問題有沒有改善？';
  note.setAttribute('aria-label', '驗證說明');
  const remove = element('button', 'secondary', '移除');
  remove.type = 'button';
  remove.addEventListener('click', () => row.remove());
  row.append(task, outcome, note, remove);
  $('#playtest-followups').append(row);
}

// 【說明】按「新增驗證結果」。
$('#add-followup').addEventListener('click', () => {
  if (!tasks.some(task => task.playtest_id && task.status === 'done')) { showToast('先完成一項由試玩決定建立的任務，再記錄驗證結果。'); return; }
  if ($('#playtest-followups').children.length < 30) addFollowup();
});

// 【說明】試玩的「轉成任務」：用試玩的決定當任務名稱，再交給 saveTask() 送出。
async function taskFromPlaytest(item, line) {
  if (tasks.length >= 100) {
    setStatus('一個專案最多可建立 100 個待辦事項。', true);
    return false;
  }
  await whenIdle();
  const facts = playtestFacts(item);
  return saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
    id: taskId(), title: line.slice(0, 120), stage: workflow.stage, playtest_id: item.id, playtest_decision: line,
    description: `來自 ${item.played_on} 的試玩${facts ? `（${facts}）` : ''}。${item.result ? `\n結果：${item.result}` : ''}`
  }, { quiet: true });
}

// 【說明】打開新增表單時，自動填今天日期和目前版本。
$('#playtest-new').addEventListener('toggle', () => {
  const form = $('#playtest-form');
  if ($('#playtest-new').open && !form.dataset.editing && !form.elements.namedItem('played_on').value) {
    form.elements.namedItem('played_on').value = today();
  }
  // A new record is about the version being made now (the field stays free text).
  if ($('#playtest-new').open && !form.dataset.editing && !form.elements.namedItem('version').value && versions) {
    form.elements.namedItem('version').value = versions.current.name;
  }
});

// 【說明】取消編輯。
$('#playtest-cancel').addEventListener('click', () => resetPlaytestForm(false));

// 【說明】儲存試玩紀錄。新增用 POST，編輯用 PATCH。
$('#playtest-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('#playtest-submit');
  if (submit.disabled) return;
  const value = name => form.elements.namedItem(name).value.trim();
  // 輸入框的值都是文字：空白就送 null，不然用 Number() 轉成數字。
  const number = name => (value(name) === '' ? null : Number(value(name)));
  const body = { played_on: value('played_on'), players: number('players'), minutes: number('minutes'), version: value('version'),
    result: value('result'), notes: value('notes'), decisions: value('decisions'), rounds: number('rounds'),
    deck_id: value('deck_id') || null, scores: seatValues() };
    // 【停用】測試者
    // tester_ids: [...document.querySelectorAll('#playtest-testers input:checked')].map(box => box.value) };
  body.followups = [...document.querySelectorAll('#playtest-followups .followup-row')].map(row => ({
    task_id: row.querySelector('[data-followup-task]').value,
    outcome: row.querySelector('[data-followup-outcome]').value,
    note: row.querySelector('[data-followup-note]').value.trim()
  }));
  const editing = form.dataset.editing;
  submit.disabled = true;
  $('#playtest-error').hidden = true;
  try {
    const saved = editing
      ? await authJson(playtestPath(editing), { method: 'PATCH',
        body: { ...body, updated_at: playtests.find(item => item.id === editing)?.updated_at || '' } })
      : await authJson(playtestPath(), { method: 'POST', body });
    playtests = editing ? playtests.map(item => (item.id === saved.id ? saved : item)) : [saved, ...playtests];
    sortPlaytests();
    resetPlaytestForm(false);
    renderPlaytests();
    renderBalance();
    void loadPlaytestExtras();
    setStatus(editing ? '試玩紀錄已更新。' : '試玩紀錄已儲存。決定可以在下方一鍵轉成任務。');
  } catch (error) {
    const problems = Object.values(error.errors || {});
    $('#playtest-error').textContent = problems.length ? problems.join(' ') : error.message;
    $('#playtest-error').hidden = false;
    if (error.status === 409) {
      playtests = (await authJson(playtestPath())).items;
      renderPlaytests();
    }
  } finally {
    submit.disabled = false;
  }
});

// 【說明】試玩清單上的按鈕：查看任務、重新開啟、編輯、刪除、轉成任務。
$('#playtest-list').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.reviewTask) {
    setTab('kanban');
    focusTask(button.dataset.reviewTask);
  } else if (button.dataset.reopenIssue) {
    const column = boardColumns().find(entry => entry.status === 'todo');
    if (column) {
      await saveTask(taskPath(button.dataset.reopenIssue), 'PATCH', { status: 'todo', column_id: column.id }, { quiet: true });
      renderPlaytests();
    }
  } else if (button.dataset.editPlaytest) {
    editPlaytest(button.dataset.editPlaytest);
  } else if (button.dataset.deletePlaytest) {
    const item = playtests.find(entry => entry.id === button.dataset.deletePlaytest);
    if (!item || !confirm(`刪除 ${item.played_on} 的試玩紀錄？由它建立的任務會留著。`)) return;
    try {
      await authJson(playtestPath(item.id), { method: 'DELETE' });
      playtests = playtests.filter(entry => entry.id !== item.id);
      tasks = tasks.map(task => (task.playtest_id === item.id ? { ...task, playtest_id: null } : task));
      renderTasks();
      setStatus('試玩紀錄已刪除，由它建立的任務還在看板上。');
    } catch (error) {
      setStatus(`刪除試玩紀錄失敗：${error.message}`, true);
    }
  } else if (button.dataset.taskFrom) {
    const item = playtests.find(entry => entry.id === button.dataset.taskFrom);
    button.disabled = true;
    if (item && await taskFromPlaytest(item, button.dataset.line)) {
      setStatus(`已建立任務「${button.dataset.line.slice(0, 120)}」，在看板的「待辦」。`);
    }
    renderPlaytests();
  } else if (button.dataset.allTasksFrom) {
    const item = playtests.find(entry => entry.id === button.dataset.allTasksFrom);
    if (!item) return;
    button.disabled = true;
    let made = 0;
    for (const line of decisionLines(item).filter(text => !madeFrom(item, text))) {
      if (!await taskFromPlaytest(item, line)) break;
      made++;
    }
    renderPlaytests();
    if (made) setStatus(`已從這場試玩建立 ${made} 個任務，在看板的「待辦」。`);
  }
});

// 【說明】新增或移除一個座位。
$('#add-seat').addEventListener('click', () => {
  const next = document.querySelectorAll('#score-rows .seat-row').length + 1;
  if (next > 20) return;
  $('#score-rows').append(seatRow({ seat: next, name: '', score: null, won: false }));
});
// 【說明】移除一個座位。
$('#score-rows').addEventListener('click', event => { event.target.closest('[data-remove-seat]')?.closest('.seat-row').remove(); });
// 【停用】測試者名單、現場模式
// $('#tester-form').addEventListener('submit', async event => {
//   event.preventDefault();
//   const form = event.currentTarget;
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}/playtests-testers`, { method: 'POST',
//       body: { name: form.elements.name.value.trim(), note: form.elements.note.value.trim() } });
//     testers = [...testers, saved].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
//     form.reset();
//     renderTesters();
//   } catch (error) { showToast(`加入測試者失敗：${error.message}`); }
// });
// $('#tester-list').addEventListener('click', async event => {
//   const id = event.target.closest('[data-remove-tester]')?.dataset.removeTester;
//   const tester = testers.find(item => item.id === id);
//   if (!tester || !confirm(`把「${tester.name}」移出名單？試玩紀錄上的名字也會拿掉。`)) return;
//   try {
//     await authJson(`api/projects/${encodeURIComponent(projectId)}/playtests-testers/${encodeURIComponent(id)}`, { method: 'DELETE' });
//     testers = testers.filter(item => item.id !== id);
//     playtests = playtests.map(item => ({ ...item, tester_ids: (item.tester_ids || []).filter(other => other !== id) }));
//     renderTesters();
//     renderPlaytests();
//   } catch (error) { showToast(`移除失敗：${error.message}`); }
// });

// // 需求 93: a clock and a round counter for the table, filled into a new record when the game ends.
// const live = { start: 0, elapsed: 0, timer: 0, round: 1, roundStart: 0 };
// const clock = ms => { const total = Math.floor(ms / 1000); const h = Math.floor(total / 3600); const m = Math.floor(total / 60) % 60; const sec = total % 60;
//   return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`; };
// function liveElapsed() { return live.elapsed + (live.start ? Date.now() - live.start : 0); }
// function drawLive() {
//   $('#live-time').textContent = clock(liveElapsed());
//   $('#live-round').textContent = String(live.round);
//   $('#live-turn-time').textContent = live.roundStart ? `這一回合 ${clock(liveElapsed() - live.roundStart)}` : '';
//   $('#live-start').textContent = live.start ? '暫停' : (live.elapsed ? '繼續' : '開始');
// }
// $('#open-live').addEventListener('click', () => { $('#live-mode').hidden = false; drawLive(); $('#live-start').focus(); });
// $('#live-close').addEventListener('click', () => { $('#live-mode').hidden = true; });
// $('#live-start').addEventListener('click', () => {
//   if (live.start) { live.elapsed += Date.now() - live.start; live.start = 0; clearInterval(live.timer); }
//   else { live.start = Date.now(); live.timer = setInterval(drawLive, 500); }
//   drawLive();
// });
// $('#live-reset').addEventListener('click', () => {
//   if (liveElapsed() > 60000 && !confirm('把時間和回合歸零？')) return;
//   clearInterval(live.timer); Object.assign(live, { start: 0, elapsed: 0, timer: 0, round: 1, roundStart: 0 }); drawLive();
// });
// $('#live-next').addEventListener('click', () => { live.round = Math.min(999, live.round + 1); live.roundStart = liveElapsed(); drawLive(); });
// $('#live-prev').addEventListener('click', () => { live.round = Math.max(1, live.round - 1); drawLive(); });
// $('#live-save').addEventListener('click', () => {
//   resetPlaytestForm(true);
//   const form = $('#playtest-form');
//   form.elements.namedItem('minutes').value = String(Math.max(1, Math.round(liveElapsed() / 60000)));
//   form.elements.namedItem('rounds').value = String(live.round);
//   $('#playtest-new').scrollIntoView({ block: 'nearest' });
//   form.elements.namedItem('players').focus();
// });
// 【停用結束】測試者名單、現場模式

// 【說明】檔案載入後執行：先清空表單，再由 load() 開始讀取整個工作區。
resetPlaytestForm(false);
void load();

// 【停用】開發日誌：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // ── Development log (需求 112) ───────────────────────────────────────────────────────────────
// const devlogPath = (id = '') => `api/projects/${encodeURIComponent(projectId)}/devlogs${id ? `/${encodeURIComponent(id)}` : ''}`;

// function renderDevlogs() {
//   $('#devlog-count').textContent = String(devlogs.length);
//   const list = $('#devlog-list');
//   if (!devlogs.length) {
//     list.replaceChildren(element('p', 'empty-note', '還沒有開發日誌。切換階段或完成一件事時，寫幾句話記下來。'));
//     return;
//   }
//   list.replaceChildren(...devlogs.map(log => {
//     const card = element('article', 'devlog-card');
//     card.dataset.id = log.id;
//     const head = element('header', 'devlog-head');
//     const time = element('time', '', log.created_at.slice(0, 10));
//     time.dateTime = log.created_at;
//     head.append(element('h3', '', log.title), time, element('span', 'task-chip', STAGE_NAMES[log.stage] || log.stage),
//       element('span', log.is_public ? 'task-chip is-public' : 'task-chip', log.is_public ? '公開' : '私人'));
//     card.append(head);
//     if (log.text) {
//       const content = element('div', 'devlog-text');
//       content.append(renderLog(log.text, log.images));
//       card.append(content);
//     }
//     const actions = element('div', 'devlog-actions');
//     actions.append(smallButton('編輯', { editDevlog: log.id }), smallButton(log.is_public ? '改成私人' : '設為公開', { toggleDevlog: log.id }),
//       smallButton('刪除', { deleteDevlog: log.id }));
//     card.append(actions);
//     return card;
//   }));
// }

// function resetDevlogForm() {
//   editingDevlog = null;
//   $('#devlog-form').reset();
//   $('#devlog-submit').textContent = '發佈日誌';
//   $('#devlog-cancel').hidden = true;
//   $('#devlog-error').hidden = true;
//   $('#log-image-picker').replaceChildren();
//   $('#log-preview').hidden = true;
// }

// function previewLog() {
//   const images = assets.filter(file => file.mime.startsWith('image/')).map(file => ({ ...file,
//     url: `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}` }));
//   $('#log-preview').replaceChildren(renderLog($('#devlog-form [name="text"]').value, images));
// }

// function insertLogImage(file) {
//   const area = $('#devlog-form [name="text"]');
//   const token = `\n[[image:${file.id}]]\n`;
//   if (area.value.length - (area.selectionEnd - area.selectionStart) + token.length > area.maxLength) {
//     showToast('日誌已達字數上限，請縮短內容再插入圖片。'); return;
//   }
//   area.setRangeText(token, area.selectionStart, area.selectionEnd, 'end');
//   $('#log-image-picker').replaceChildren();
//   area.focus();
//   previewLog();
// }

// $('#log-preview-toggle').addEventListener('click', () => { previewLog(); $('#log-preview').hidden = !$('#log-preview').hidden; });
// $('#devlog-form [name="text"]').addEventListener('input', () => { if (!$('#log-preview').hidden) previewLog(); });
// $('#log-pick-image').addEventListener('click', async () => {
//   try {
//     const files = await authJson(`api/projects/${encodeURIComponent(projectId)}/files`);
//     const images = files.items.filter(file => file.mime.startsWith('image/'));
//     const picker = $('#log-image-picker');
//     picker.replaceChildren(...images.map(file => {
//       const button = element('button', 'image-pick');
//       button.type = 'button';
//       const image = element('img');
//       image.src = `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`;
//       image.alt = '';
//       button.append(image, element('span', '', `${file.name}${file.is_public ? ' · 展示' : ' · 私人'}`));
//       button.addEventListener('click', () => { if (!assets.some(asset => asset.id === file.id)) assets.push(file); insertLogImage(file); });
//       return button;
//     }));
//     if (!images.length) picker.append(element('p', 'form-hint', '素材庫還沒有圖片，可以直接上傳。'));
//   } catch (error) { showToast(`載入圖片失敗：${error.message}`); }
// });
// $('#log-upload-image').addEventListener('change', async event => {
//   const file = event.target.files[0];
//   event.target.value = '';
//   if (!file) return;
//   if (file.size > MAX_FILE_BYTES) { showToast('圖片最多 5 MB。'); return; }
//   event.target.disabled = true;
//   $('#devlog-submit').disabled = true;
//   try {
//     const image = await uploadOne('', file);
//     if (!image.mime.startsWith('image/')) { showToast('請選擇圖片檔案。'); return; }
//     assets.push(image);
//     insertLogImage(image);
//     renderAssets();
//   } catch (error) { showToast(`上傳失敗：${error.message}`); }
//   finally { event.target.disabled = false; $('#devlog-submit').disabled = false; }
// });

// function startDevlog(title = '') {
//   resetDevlogForm();
//   setTab('devlog');
//   $('#devlog-form [name="title"]').value = title;
//   $('#devlog-form [name="text"]').focus();
// }

// $('#devlog-form').addEventListener('submit', async event => {
//   event.preventDefault();
//   const form = new FormData(event.target);
//   const body = { title: form.get('title').trim(), text: form.get('text').trim(), is_public: form.get('is_public') === 'on' };
//   const error = $('#devlog-error');
//   error.hidden = true;
//   $('#devlog-submit').disabled = true;
//   try {
//     const saved = await authJson(devlogPath(editingDevlog || ''), { method: editingDevlog ? 'PATCH' : 'POST', body });
//     devlogs = [saved, ...devlogs.filter(log => log.id !== saved.id)].sort((a, b) => b.created_at.localeCompare(a.created_at));
//     showToast(editingDevlog ? '開發日誌已更新。' : '開發日誌已發佈。');
//     resetDevlogForm();
//     renderDevlogs();
//   } catch (problem) {
//     error.textContent = `儲存失敗：${problem.message}`;
//     error.hidden = false;
//   } finally {
//     $('#devlog-submit').disabled = false;
//   }
// });

// $('#devlog-cancel').addEventListener('click', resetDevlogForm);

// $('#devlog-list').addEventListener('click', async event => {
//   const button = event.target.closest('button');
//   if (!button) return;
//   const { editDevlog, toggleDevlog, deleteDevlog } = button.dataset;
//   const log = devlogs.find(item => item.id === (editDevlog || toggleDevlog || deleteDevlog));
//   if (!log) return;
//   if (editDevlog) {
//     editingDevlog = log.id;
//     const form = $('#devlog-form');
//     form.title.value = log.title;
//     form.text.value = log.text;
//     form.is_public.checked = log.is_public;
//     $('#devlog-submit').textContent = '儲存修改';
//     $('#devlog-cancel').hidden = false;
//     form.title.focus();
//     return;
//   }
//   button.disabled = true;
//   try {
//     if (toggleDevlog) {
//       const saved = await authJson(devlogPath(log.id), { method: 'PATCH', body: { is_public: !log.is_public } });
//       devlogs = devlogs.map(item => item.id === saved.id ? saved : item);
//     } else if (confirm(`刪除開發日誌「${log.title}」？`)) {
//       await authJson(devlogPath(log.id), { method: 'DELETE' });
//       devlogs = devlogs.filter(item => item.id !== log.id);
//       if (editingDevlog === log.id) resetDevlogForm();
//     }
//     renderDevlogs();
//   } catch (problem) {
//     showToast(`操作失敗：${problem.message}`);
//     button.disabled = false;
//   }
// });
// 【停用結束】開發日誌

// ── Project facts, cover and asset library (需求 12、13、15、97、101) ──────────────────────────────
// 【停用】素材庫
// let assets = [];
// let assetRefs = {};   // file id → where it is used (api …/files/refs)
const FACTS = ['players_min', 'players_max', 'play_minutes', 'platform' /* 【停用】, 'age_min', 'target_date' */];

// 【說明】把專案資料填進表單。
function fillInfoForm() {
  const form = $('#info-form');
  // form.summary.value = project.summary || '';  // 【停用】簡介
  form.tags.value = (project.tags || []).join('、');
  for (const field of FACTS) form[field].value = project[field] ?? '';
  form.players.value = formatPlayers(project.players_min, project.players_max);
}

// 【說明】儲存專案資料（標籤、人數、時長、平台）：PATCH api/projects/編號。
$('#info-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const players = parsePlayers(form.players.value);
  if (!players) {
    $('#info-error').textContent = '人數請填像「1~4」或「4」。';
    $('#info-error').hidden = false;
    return;
  }
  form.players_min.value = players.min;
  form.players_max.value = players.max;
  const body = { // 【停用】簡介 summary: form.summary.value.trim(),
    tags: [...new Set(form.tags.value.split(/[,，、\s]+/).map(tag => tag.trim()).filter(Boolean))] };
  for (const field of FACTS) {
    const value = form[field].value.trim();
    body[field] = value === '' ? (field === 'platform' ? '' : null) : ['platform', 'target_date'].includes(field) ? value : Number(value);
  }
  $('#info-error').hidden = true;
  try {
    const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body });
    Object.assign(project, saved);
    if (workflow) workflow.updated_at = saved.updated_at;
    showToast('專案資料已儲存。');
  } catch (problem) {
    $('#info-error').textContent = `儲存失敗：${problem.message}`;
    $('#info-error').hidden = false;
  }
});

// 【停用】素材庫、封面：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// async function loadAssets() {
//   try {
//     const [files, usage, refs] = await Promise.all([authJson(`api/projects/${encodeURIComponent(projectId)}/files`),
//       authJson(`api/projects/${encodeURIComponent(projectId)}/files/usage`),
//       authJson(`api/projects/${encodeURIComponent(projectId)}/files/refs`).catch(() => ({ items: {} }))]);
//     assets = files.items.filter(file => !file.task_id);
//     assetRefs = refs.items || {};
//     const megabytes = bytes => (bytes / 1024 / 1024).toFixed(1);
//     $('#storage-usage').textContent = ` 已用 ${megabytes(usage.used)} / ${megabytes(usage.limit)} MB（所有專案）；這個專案 ${usage.project_files} / ${usage.project_limit} 個檔案。`;
//     renderAssets();
//   } catch { /* the rest of the workspace still works */ }
// }

// // Where a file is used, in words: 封面、GDD「世界觀與故事」、日誌「…」、畫布「…」、卡牌「…」.
// function assetUses(fileId) {
//   return (assetRefs[fileId] || []).map(ref => ref.kind === 'cover' ? '封面'
//     : ref.kind === 'gdd' ? `GDD「${ref.name || GDD_NAMES[ref.key] || ref.key}」`
//       : `${{ devlog: '日誌', canvas: '畫布', card: '卡牌' }[ref.kind] || ref.kind}「${ref.name}」`);
// }

// function renderAssets() {
//   $('#asset-count').textContent = assets.length ? `${assets.length} 個素材` : '';
//   const list = $('#asset-list');
//   if (!assets.length) {
//     list.replaceChildren(element('p', 'empty-note', '還沒有素材。可以上傳封面、截圖、規則書、音效或字型。'));
//     return;
//   }
//   list.replaceChildren(...assets.map(file => {
//     const row = element('div', 'asset-row');
//     row.dataset.id = file.id;
//     const url = `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`;
//     if (file.mime.startsWith('image/')) {
//       const image = element('img', 'asset-thumb');
//       image.src = url;
//       image.alt = '';
//       image.loading = 'lazy';
//       row.append(image);
//     } else row.append(element('span', 'asset-kind', file.mime.startsWith('audio/') ? '♪' : file.mime.startsWith('font/') ? 'Aa' : 'PDF'));
//     const name = element('a', 'asset-name', file.name);
//     name.href = url;
//     name.target = '_blank';
//     name.rel = 'noopener';
//     const uses = assetUses(file.id);
//     const where = element('small', `asset-uses${uses.length ? '' : ' is-unused'}`, uses.length ? `用在：${uses.join('、')}` : '還沒用在任何地方');
//     const text = element('div', 'asset-text');
//     text.append(name, where);
//     row.append(text);
//     if (file.mime.startsWith('audio/')) {
//       const audio = element('audio');
//       audio.controls = true;
//       audio.preload = 'none';
//       audio.src = url;
//       row.append(audio);
//     }
//     const showable = file.mime.startsWith('image/') || file.mime === 'application/pdf';
//     if (showable) {
//       const label = element('label', 'check-field');
//       const box = element('input');
//       box.type = 'checkbox';
//       box.checked = file.is_public;
//       box.dataset.publicFile = file.id;
//       label.append(box, document.createTextNode(' 展示'));
//       row.append(label);
//     }
//     if (file.mime.startsWith('image/')) {
//       const cover = smallButton(project.cover_file_id === file.id ? '★ 封面' : '設為封面', { coverFile: file.id },
//         project.cover_file_id === file.id ? 'secondary is-cover' : 'secondary');
//       row.append(cover);
//     }
//     row.append(smallButton('刪除', { removeAsset: file.id }));
//     return row;
//   }));
// }

// $('#asset-upload').addEventListener('change', async event => {
//   const files = [...event.target.files];
//   event.target.value = '';
//   for (const file of files) {
//     if (file.size > MAX_FILE_BYTES) { showToast(`「${file.name}」超過 5 MB，沒有上傳。`); continue; }
//     try {
//       assets.push(await uploadOne('', file));
//     } catch (problem) {
//       showToast(`「${file.name}」上傳失敗：${problem.message}`);
//     }
//   }
//   renderAssets();
//   void loadAssets();
// });

// $('#asset-list').addEventListener('change', async event => {
//   const box = event.target.closest('[data-public-file]');
//   if (!box) return;
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(box.dataset.publicFile)}`,
//       { method: 'PATCH', body: { is_public: box.checked } });
//     assets = assets.map(file => file.id === saved.id ? saved : file);
//     showToast(saved.is_public ? '專案公開時，這個素材會出現在展示頁。' : '已從展示頁拿掉。');
//   } catch (problem) {
//     box.checked = !box.checked;
//     showToast(`操作失敗：${problem.message}`);
//   }
// });

// $('#asset-list').addEventListener('click', async event => {
//   const button = event.target.closest('button');
//   if (!button) return;
//   const { coverFile, removeAsset } = button.dataset;
//   try {
//     if (coverFile) {
//       const next = project.cover_file_id === coverFile ? null : coverFile;
//       const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: { cover_file_id: next } });
//       Object.assign(project, saved);
//       for (const id of Object.keys(assetRefs)) assetRefs[id] = assetRefs[id].filter(ref => ref.kind !== 'cover');
//       if (next) assetRefs[next] = [{ kind: 'cover' }, ...(assetRefs[next] || [])];
//       showToast(next ? '已設為封面。' : '已取消封面。');
//     } else if (removeAsset) {
//       const file = assets.find(item => item.id === removeAsset);
//       const uses = assetUses(removeAsset);
//       // A file still in use would leave a broken picture behind: say where before it goes.
//       const question = uses.length
//         ? `「${file.name}」還用在：\n・${uses.join('\n・')}\n\n刪除後這些地方的圖片會消失。確定刪除？`
//         : `刪除素材「${file.name}」？`;
//       if (!file || !confirm(question)) return;
//       await authJson(`api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(removeAsset)}`, { method: 'DELETE' });
//       assets = assets.filter(item => item.id !== removeAsset);
//       if (project.cover_file_id === removeAsset) project.cover_file_id = null;
//       delete assetRefs[removeAsset];
//     }
//     renderAssets();
//   } catch (problem) {
//     showToast(`操作失敗：${problem.message}`);
//   }
// });
// 【停用結束】素材庫、封面

// ── Player feedback (需求 90、91、111) ─────────────────────────────────────────────────────────
let feedback = { ref: '', items: [], summary: {} };
// 【說明】回饋的 API 網址，以及給玩家的回饋表連結。
const feedbackPath = (id = '') => `api/projects/${encodeURIComponent(projectId)}/feedback${id ? `/${encodeURIComponent(id)}` : ''}`;
// 【說明】給玩家的回饋表網址。
const feedbackUrl = ref => new URL(`feedback.html?p=${encodeURIComponent(ref)}`, location.href).href;
// 【停用】回饋的公開狀態
// const FEEDBACK_STATUS = { pending: '待審', approved: '已公開', hidden: '不公開' };

// 【說明】讀取玩家回饋。
async function loadFeedback() {
  try {
    feedback = await authJson(feedbackPath());
    renderFeedback();
  } catch { /* the playtest list still works */ }
}

// What the player wrote. Older answers came in three boxes (喜歡／卡住／想說): they are joined into one text.
// 【說明】把玩家填的幾個欄位接成一段文字。
const feedbackText = item => [item.liked, item.stuck, item.message].filter(Boolean).join('\n');

// 【說明】畫出回饋清單和統計。
function renderFeedback() {
  queueMicrotask(renderToday);   // 「今天」 shows feedback still waiting for review
  const { summary, items } = feedback;
  $('#feedback-link').value = feedbackUrl(feedback.ref);
  // 【停用】改用 Google 表單
  // const formInput = $('#google-form-url');
  // if (document.activeElement !== formInput) formInput.value = feedback.form_url || '';
  // $('#google-form').classList.toggle('is-on', !!feedback.form_url);
  // 【停用結束】改用 Google 表單
  $('#feedback-count').textContent = summary.pending ? `${summary.pending} 則待看` : '';
  // Feedback is anonymous and is only what the player wrote: a count, then each answer.
  const box = $('#feedback-summary');
  if (!items.length) {
    box.replaceChildren();
    $('#feedback-list').replaceChildren();
    return;
  }
  box.replaceChildren(element('p', '', `共 ${summary.count} 則${summary.pending ? `，${summary.pending} 則還沒看過` : ''}。`));
  $('#feedback-list').replaceChildren(...items.map(item => {
    const card = element('article', `feedback-card is-${item.status}`);
    const head = element('header');
    head.append(element('time', '', item.created_at.slice(0, 10)) /* 【停用】, element('span', 'task-chip', FEEDBACK_STATUS[item.status]) */);
    card.append(head, element('p', 'feedback-text', feedbackText(item)));
    const actions = element('div', 'devlog-actions');
    // 【停用】回饋：公開顯示、轉成任務
    // actions.append(smallButton(item.status === 'approved' ? '不公開' : '公開顯示', { feedbackStatus: item.id,
    //   next: item.status === 'approved' ? 'hidden' : 'approved' }));
    // actions.append(smallButton('轉成任務', { feedbackTask: item.id }));
    // 【停用結束】回饋：公開顯示、轉成任務
    actions.append(smallButton('刪除', { feedbackDelete: item.id }));
    card.append(actions);
    return card;
  }));
}

// 【停用】改用 Google 表單
// // 改用 Google 表單: save the form's address (empty goes back to the built-in form).
// $('#google-form').addEventListener('submit', async event => {
//   event.preventDefault();
//   const input = $('#google-form-url');
//   const url = input.value.trim();
//   if (url && !/^https:\/\/(docs\.google\.com\/forms\/|forms\.gle\/)\S+$/.test(url)) {
//     showToast('請貼上 Google 表單的網址（https://docs.google.com/forms/… 或 https://forms.gle/…）。');
//     input.focus();
//     return;
//   }
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}/feedback-form`, { method: 'PUT', body: { url } });
//     feedback.form_url = saved.form_url;
//     renderFeedback();
//     showToast(saved.form_url ? '已改用 Google 表單：回饋連結會打開你的表單。' : '已改回本站的回饋表。');
//   } catch (problem) { showToast(`儲存失敗：${problem.message}`); }
// });
// 【停用結束】改用 Google 表單

// 【說明】複製回饋表連結；瀏覽器不允許時改成選取文字。
$('#copy-feedback-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#feedback-link').value); showToast('回饋表連結已複製。'); }
  catch { $('#feedback-link').select(); }
});

// 【停用】換一個回饋連結
// $('#renew-feedback-link').addEventListener('click', async () => {
//   if (!confirm('換一個連結後，舊的連結就不能再用了。確定要換嗎？')) return;
//   try {
//     const data = await authJson(`api/projects/${encodeURIComponent(projectId)}/feedback-link`, { method: 'POST' });
//     feedback.ref = data.ref;
//     renderFeedback();
//     showToast('已換成新的連結。');
//   } catch (problem) { showToast(`操作失敗：${problem.message}`); }
// });
// 【停用結束】換一個回饋連結

// 【說明】刪除一則回饋。
$('#feedback-list').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { /* 【停用】 feedbackStatus, next, feedbackTask, */ feedbackDelete } = button.dataset;
  button.disabled = true;
  try {
    // 【停用】回饋：公開顯示（恢復時把下面的 if 改回 else if）
    // if (feedbackStatus) {
    //   await authJson(feedbackPath(feedbackStatus), { method: 'PATCH', body: { status: next } });
    // }
    if (feedbackDelete) {
      if (!confirm('刪除這則回饋？')) { button.disabled = false; return; }
      await authJson(feedbackPath(feedbackDelete), { method: 'DELETE' });
    // 【停用】回饋轉成任務
    // } else if (feedbackTask) {
    //   const item = feedback.items.find(entry => entry.id === feedbackTask);
    //   const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
    //     id: taskId(), title: `回饋：${feedbackText(item).replace(/\s+/g, ' ')}`.slice(0, 120), stage: workflow.stage,
    //     description: `來自 ${item.created_at.slice(0, 10)} 的匿名回饋：\n${feedbackText(item)}`.slice(0, 2000)
    //   }, { quiet: true });
    //   if (saved) showToast('已轉成看板任務。');
    // 【停用結束】回饋轉成任務
    }
    await loadFeedback();
  } catch (problem) {
    showToast(`操作失敗：${problem.message}`);
    button.disabled = false;
  }
});

// 【停用】GDD 選取文字轉成任務
// // 需求 43、61: select text in a GDD section (or nothing: its first line) and turn it into a task that points back.
// $('#ideas-form').addEventListener('click', async event => {
//   const button = event.target.closest('[data-gdd-task]');
//   if (!button) return;
//   const area = $(`#ideas-form [name="${CSS.escape(button.dataset.gddTask)}"]`);
//   const picked = area.value.slice(area.selectionStart, area.selectionEnd).trim()
//     || area.value.split('\n').map(line => line.trim()).find(Boolean) || '';
//   if (!picked) { showToast('這一段還是空的。先寫一點，或選取一段文字。'); return; }
//   const saved = await saveTask(`api/projects/${encodeURIComponent(projectId)}/tasks`, 'POST', {
//     id: taskId(), title: picked.replace(/\s+/g, ' ').slice(0, 120), stage: workflow.stage,
//     refs: [{ type: 'gdd', key: button.dataset.gddTask.replace(/^section-/, '') }]
//   }, { quiet: true });
//   if (saved) showToast('已轉成看板任務，任務上可以點回這一段。');
// });
// 【停用結束】GDD 選取文字轉成任務

// GDD editing: marks, preview, order, hide/delete, pictures, own sections, glossary, versions (需求 35–44).
// 【說明】用章節代號找出畫面上的那一章。
const gddSection = key => $(`#gdd-sections .gdd-section[data-key="${CSS.escape(key)}"]`);
// 【說明】GDD 有改變：更新字數，並排自動儲存。
function gddChanged() { refreshGdd(); scheduleAutosave(); }

// 【說明】打字時更新字數。
$('#ideas-form').addEventListener('input', () => refreshGdd());
// 【說明】GDD 的按鈕：預覽、隱藏、刪除章節、名詞表。
$('#ideas-form').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  // 【停用】GDD 章節的草稿／完成（恢復時把下面的 if 改回 } else if）
  // if (data.sectionStatus) {
  //   gddState.status[data.sectionStatus] = gddState.status[data.sectionStatus] === 'done' ? 'draft' : 'done';
  //   const done = gddState.status[data.sectionStatus] === 'done';
  //   button.textContent = done ? '✓ 完成' : '草稿';
  //   button.classList.toggle('is-done', done);
  //   button.setAttribute('aria-pressed', String(done));
  //   gddChanged();
  // 【停用結束】GDD 章節的草稿／完成（恢復時把下面的 if 改回 } else if）
  if (data.sectionPreview) {
    const section = gddSection(data.sectionPreview);
    const area = section.querySelector('textarea'), preview = section.querySelector('.gdd-preview');
    const showing = gddState.preview.has(data.sectionPreview);
    if (showing) gddState.preview.delete(data.sectionPreview); else gddState.preview.add(data.sectionPreview);
    if (!showing) { await ensureCards(); preview.replaceChildren(...renderMarkdown(area.value)); }
    area.hidden = !showing;
    preview.hidden = showing;
    button.textContent = showing ? '預覽' : '編輯';
    if (showing) area.focus();
  // 【停用】GDD 章節順序
  // } else if (data.sectionUp || data.sectionDown) {
  //   const section = gddSection(data.sectionUp || data.sectionDown);
  //   let sibling = data.sectionUp ? section.previousElementSibling : section.nextElementSibling;
  //   while (sibling?.hidden) sibling = data.sectionUp ? sibling.previousElementSibling : sibling.nextElementSibling;
  //   if (!sibling) return;
  //   if (data.sectionUp) sibling.before(section); else sibling.after(section);
  //   button.focus();
  //   gddChanged();
  // 【停用結束】GDD 章節順序
  } else if (data.sectionHide) {
    gddState.hidden.add(data.sectionHide);
    gddChanged();
    showToast('章節已隱藏，內容還在；按上方「顯示隱藏的章」就能拿回來。');
  } else if (data.sectionDelete) {
    const section = gddSection(data.sectionDelete);
    const title = section.querySelector('[data-section-title]').value || '未命名章節';
    if (section.querySelector('textarea').value.trim() && !confirm(`刪除章節「${title}」和它的內容？（之後可以從版本紀錄找回）`)) return;
    section.remove();
    gddChanged();
  // 【停用】GDD 插入圖片
  // } else if (data.sectionImage) {
  //   pickImage(gddSection(data.sectionImage).querySelector('textarea'), button);
  // 【停用結束】GDD 插入圖片
  } else if (data.removeTerm !== undefined) {
    button.closest('.glossary-row').remove();
    gddChanged();
  } else if (data.openCards) {
    setTab('decks');
  } else if (button.id === 'add-term') {
    if ($('#glossary-rows').children.length >= 100) return;
    const row = glossaryRow();
    $('#glossary-rows').append(row);
    row.querySelector('[data-term]').focus();
  }
});

// 【說明】新增一個自己的章節。
function addSection(title) {
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const section = sectionElement(id, title, '', { custom: true });
  $('#gdd-sections').append(section);
  return section;
}

// 【說明】按「新增章節」。
$('#add-section').addEventListener('click', () => {
  if (document.querySelectorAll('.gdd-section[data-custom]').length >= 30) { showToast('最多 30 個自訂章節。'); return; }
  const section = addSection('新章節');
  section.querySelector('[data-section-title]').select();
  gddChanged();
});
// 【停用】規則書章節
// // 需求 41: the sections a rule book needs, ready to fill in (only the missing ones are added).
// $('#add-rulebook').addEventListener('click', () => {
//   const titles = [...document.querySelectorAll('[data-section-title]')].map(input => input.value.trim());
//   const missing = RULEBOOK_SECTIONS.filter(title => !titles.includes(title));
//   missing.forEach(title => addSection(title));
//   gddChanged();
//   showToast(missing.length ? `已加入：${missing.join('、')}。` : '規則書章節都已經在了。');
// });
// 【停用結束】規則書章節
// 【說明】按「顯示隱藏的章」。
$('#gdd-summary').addEventListener('click', event => {
  if (!event.target.closest('[data-show-hidden]')) return;
  gddState.hidden.clear();
  gddChanged();
});

// 【停用】GDD 插入圖片、版本紀錄：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // 需求 37: put one of the project's pictures into a section as Markdown.
// function pickImage(area, anchor) {
//   const pictures = assets.filter(file => file.mime.startsWith('image/'));
//   document.querySelector('.image-picker')?.remove();
//   if (!pictures.length) { showToast('專案還沒有圖片：先到側欄「素材庫」上傳。'); return; }
//   const menu = element('div', 'image-picker');
//   pictures.forEach(file => {
//     const pick = element('button', 'image-pick');
//     pick.type = 'button';
//     const image = element('img');
//     image.src = `api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}`;
//     image.alt = '';
//     pick.append(image, element('span', '', file.name));
//     pick.addEventListener('click', () => {
//       const markdown = `![${file.name.replace(/[[\]]/g, '')}](api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)})`;
//       const at = area.selectionStart ?? area.value.length;
//       area.value = `${area.value.slice(0, at)}${at && !area.value.slice(0, at).endsWith('\n') ? '\n' : ''}${markdown}\n${area.value.slice(at)}`;
//       menu.remove();
//       area.focus();
//       gddChanged();
//     });
//     menu.append(pick);
//   });
//   anchor.after(menu);
// }

// // 需求 39: earlier versions — look, then bring one back (it saves as the newest version).
// let revisionPicked = null;
// $('#open-revisions').addEventListener('click', async () => {
//   revisionPicked = null;
//   $('#revision-preview').hidden = true;
//   $('#restore-revision').hidden = true;
//   $('#revision-list').replaceChildren(element('p', 'form-hint', '正在載入…'));
//   $('#revision-dialog').showModal();
//   try {
//     const { items } = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace/revisions`);
//     $('#revision-list').replaceChildren(...(items.length ? items.map(item => {
//       const button = element('button', 'secondary revision-item', `${item.saved_at.slice(0, 16).replace('T', ' ')} · ${Math.ceil(item.size / 1024)} KB`);
//       button.type = 'button';
//       button.dataset.revision = item.id;
//       return button;
//     }) : [element('p', 'empty-note', '還沒有版本。內容儲存後就會開始保留。')]));
//   } catch (problem) { $('#revision-list').replaceChildren(element('p', 'form-problem', problem.message)); }
// });
// $('#revision-dialog').addEventListener('click', async event => {
//   const button = event.target.closest('button');
//   if (!button) return;
//   if (button.dataset.close) { $('#revision-dialog').close(); return; }
//   if (button.dataset.revision) {
//     revisionPicked = await authJson(`api/projects/${encodeURIComponent(projectId)}/workspace/revisions/${button.dataset.revision}`);
//     const content = normalizeWriting(revisionPicked);
//     const names = new Map([...BUILT_IN_SECTIONS.map(([key, title]) => [key, title]), ...content.sections.map(item => [item.id, item.title])]);
//     const text = [['idea', content.idea], ...GDD_FIELDS.map(field => [field, content.gdd[field]]),
//       ...content.sections.map(item => [item.id, item.text])].filter(([, value]) => value)
//       .map(([key, value]) => `【${names.get(key)}】\n${value}`).join('\n\n');
//     $('#revision-preview').textContent = text || '（這個版本沒有內容）';
//     $('#revision-preview').hidden = false;
//     $('#restore-revision').hidden = false;
//   } else if (button.id === 'restore-revision' && revisionPicked) {
//     const { id: _id, saved_at: _saved, ...writing } = revisionPicked;
//     Object.assign(workspace, writing, { repository_url: workspace.repository_url, branch: workspace.branch });
//     renderIdeas();
//     $('#revision-dialog').close();
//     scheduleAutosave();
//     showToast('已還原這個版本，正在儲存。');
//   }
// });
// 【停用結束】GDD 插入圖片、版本紀錄


// ── 今天 and versions: where the project is, the one next step, what is waiting (version_api.py) ─────────
// The loop of 原型迭代 is 做 → 測 → 改; one turn of it is a version (v0.1, v0.2 …). Which step this version is
// at comes from what already exists: playtests since the version started, decisions not yet turned into
// tasks, and open tasks. Nothing here needs to be switched by hand.
// 【說明】版本的 API 網址。
const versionPath = (part = '') => `api/projects/${encodeURIComponent(projectId)}/versions${part}`;
// 【停用】開發歷程：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// const HISTORY_KIND = { gdd: 'GDD', task: '任務', playtest: '試玩', devlog: '開發日誌', card: '卡牌修改', canvas: '畫布快照', deck: '牌組版本', version: '完成版本' };
// let developmentHistory = [];

// async function loadDevelopmentHistory() {
//   try {
//     developmentHistory = (await authJson(versionPath('/history'))).items;
//     renderDevelopmentHistory();
//   } catch (error) {
//     $('#development-history').replaceChildren(element('li', 'empty-note', `載入歷程失敗：${error.message}`));
//   }
// }

// function renderDevelopmentHistory() {
//   const filter = $('#development-history-filter').value;
//   const items = developmentHistory.filter(item => !filter || item.kind === filter);
//   const list = $('#development-history');
//   list.replaceChildren(...items.map(item => {
//     const row = element('li', 'version-row');
//     const content = element('div');
//     content.append(element('small', '', `${new Date(item.stamp).toLocaleString('zh-TW')} · ${HISTORY_KIND[item.kind]}`), element('p', '', item.title));
//     if (item.detail) content.append(element('p', 'form-hint', item.detail));
//     row.append(content);
//     return row;
//   }));
//   if (!items.length) list.append(element('li', 'empty-note', '沒有符合條件的紀錄。'));
// }

// $('#development-history-filter').addEventListener('change', renderDevelopmentHistory);
// $('#refresh-development-history').addEventListener('click', loadDevelopmentHistory);
// 【停用結束】開發歷程

let versionLoadGeneration = 0;
// 【說明】讀取目前版本和過去的版本，再重畫「版本」和「總覽」。
async function loadVersions() {
  const generation = ++versionLoadGeneration;
  try {
    const result = await authJson(versionPath());
    if (generation !== versionLoadGeneration) return;
    versions = result;
  } catch {
    if (generation !== versionLoadGeneration) return;
    versions = null;   // an older server without versions: 今天 still works, without version numbers
  }
  renderStageNav();
  renderVersions();
  renderToday();
}

// 【說明】下一版的名稱，規則和後端 version_api.py 相同。
function nextVersionName(name, number) {
  const found = /^(v?)(\d+)\.(\d+)$/.exec(name || '');
  return found ? `${found[1]}${found[2]}.${Number(found[3]) + 1}` : `v0.${number}`;
}

// 【說明】以下是總覽用的小工具：這一版才發生的、還沒完成的任務、還沒轉成任務的決定。
const inThisVersion = item => !versions || (item.created_at || '') >= versions.current.started_at;
// 【說明】還沒完成、也沒有封存的任務。
const openTasks = (phase = null) => tasks.filter(task => task.status !== 'done' && !task.archived
  && (!phase || phaseOf(task.stage) === phase));
// 【說明】試玩的決定裡，還沒轉成任務的。
const pendingDecisions = () => playtests.flatMap(item => decisionLines(item)
  .filter(line => !madeFrom(item, line)).map(line => ({ item, line })));
// 【說明】這個任務完成後，最近一次試玩的驗證結果。
function latestFollowup(task) {
  const completedAt = task.last_completed_at || task.created_at;
  return playtests.filter(test => test.created_at >= completedAt)
    .flatMap(test => (test.followups || []).filter(followup => followup.task_id === task.id).map(followup => ({ test, followup })))
    .sort((a, b) => b.test.created_at.localeCompare(a.test.created_at))[0];
}

// 【說明】改完了但還沒試玩驗證的任務，以及驗證後還是沒改善的任務。
const unverifiedTasks = () => tasks.filter(task => task.status === 'done' && task.playtest_id && !latestFollowup(task));
// 【說明】改完後再試玩，結果還是沒改善的任務。
const failedVerification = () => tasks.filter(task => task.status === 'done' && task.playtest_id &&
  ['unchanged', 'worse'].includes(latestFollowup(task)?.followup.outcome));
// 【說明】時間變成「12/23」。
const localDay = iso => { const day = new Date(iso); return `${day.getMonth() + 1}/${day.getDate()}`; };

// 【停用】總覽的「下一步」卡片
// // The sentence, the hint and the buttons of 「今天」: one main step, a few others.
// function nextAction() {
//   const phase = phaseOf(workflow.stage);
//   const video = project.genre === 'video';
//   const name = versions?.current.name || 'v0.1';
//   const next = nextVersionName(name, (versions?.current.number || 1) + 1);
//   const go = (text, action, primary = false) => ({ text, action, primary });
//   if (phase === 'explore') {
//     if (!workspace?.gdd?.premise && !workspace?.idea) {
//       return { step: null, title: '先用一句話寫下這個遊戲', hint: '玩家會做什麼、感受到什麼？一句話就好，之後隨時可以改。',
//         actions: [go('寫一句話概念', 'gdd', true), go('在靈感畫布整理點子', 'canvas')] };
//     }
//     return { step: null, title: `點子有了，開始做第一版${video ? '可以玩的東西' : '原型'}`,
//       hint: video ? '先做出能玩的核心循環，不用好看，能玩就好。' : '列出卡牌和配件，寫一版最短、可以玩完一局的規則，然後印出來或手寫。',
//       actions: [go('開始做原型', 'start-iterate', true), go('繼續寫 GDD', 'gdd'), go('在靈感畫布整理點子', 'canvas')] };
//   }
//   if (phase === 'iterate') {
//     const pending = pendingDecisions();
//     const tested = playtests.filter(inThisVersion).length;
//     const open = openTasks().length;
//     if (pending.length) {
//       return { step: 'test', title: `有 ${pending.length} 個試玩決定還沒變成任務`, hint: '轉成任務後，改的時候才不會漏掉；每個任務都會記得來自哪一場試玩。',
//         actions: [go('去轉成任務', 'playtests', true), go('再記一場試玩', 'playtest-new')] };
//     }
//     if (!tested) {
//       return open
//         ? { step: 'make', title: `把 ${name} 做到可以玩：還有 ${open} 個任務`, hint: '做到能玩完一局就夠了，接著找人試玩。',
//           actions: [go('看待辦任務', 'kanban', true), go('記錄一場試玩', 'playtest-new')] }
//         : versions?.current.ready_at
//           ? { step: 'test', title: `${name} 已確認可以試玩`, hint: '記下試玩時的觀察、問題與決定。',
//             actions: [go('記錄一場試玩', 'playtest-new', true), go('新增任務', 'kanban')] }
//           : { step: 'make', title: `確認 ${name} 的原型是否能玩`, hint: '試著完整走過一次核心玩法，確認規則、配件或操作已準備好。',
//             actions: [go('確認原型已可遊玩', 'ready', true), go('新增任務', 'kanban'), go('查看 GDD', 'gdd')] };
//     }
//     if (open) {
//       return { step: 'change', title: `照試玩結果修改：還有 ${open} 個任務`, hint: `改完就可以完成 ${name}，開始 ${next}。`,
//         actions: [go('看待辦任務', 'kanban', true), go('再記一場試玩', 'playtest-new'), go(`完成 ${name}`, 'finish')] };
//     }
//     if (unverifiedTasks().length) {
//       return { step: 'test', title: `有 ${unverifiedTasks().length} 項試玩修改等著驗證`, hint: '再試玩一次，記下每項修改是否解決原來的問題。',
//         actions: [go('記錄驗證試玩', 'playtest-new', true), go(`完成 ${name}`, 'finish')] };
//     }
//     if (failedVerification().length) {
//       return { step: 'change', title: `有 ${failedVerification().length} 項修改尚未改善遊玩問題`, hint: '在試玩紀錄重新開啟問題任務，再調整設計和驗證。',
//         actions: [go('查看驗證結果', 'playtests', true), go(`完成 ${name}`, 'finish')] };
//     }
//     return { step: 'done', title: `${name} 改完了`, hint: `完成這一版會留下當時的 GDD、卡牌和牌組，然後開始 ${next}。`,
//       actions: [go(`完成 ${name}，開始 ${next}`, 'finish', true), go('再記一場試玩', 'playtest-new'), go(`進入「${phaseLabel('release')}」`, 'release')] };
//   }
//   const released = `已${phaseLabel('release')}`;
//   if (workflow.stage === 'done') {
//     return progress?.retro?.updated_at
//       ? { step: null, title: `${released}！之後的更新也可以一版一版做`, hint: '要再改的時候，回到迭代就會從新的一版開始。',
//         actions: [go('開始做更新', 'start-iterate', true), go('寫開發日誌', 'devlog')] }
//       : { step: null, title: `${released}！寫一次回顧`, hint: '做得好的、要改進的，以及發佈說明；下次做遊戲會用得到。',
//         actions: [go('寫回顧', 'retro', true), go('開始做更新', 'start-iterate')] };
//   }
//   const open = openTasks().length;
//   return open
//     ? { step: null, title: `${phaseLabel('release')}前還有 ${open} 個任務`, hint: video ? '修掉會擋住遊玩的錯誤，準備商店頁和截圖。' : '定稿規則書、完成卡面，準備印刷檔。',
//       actions: [go('看待辦任務', 'kanban', true), go(`標示為${released}`, 'mark-done'), go(`完成 ${name}`, 'finish')] }
//     : { step: null, title: `準備好了就標示為${released}`, hint: '標示之後會提醒你寫回顧，展示頁也會顯示這個專案已完成。',
//       actions: [go(`標示為${released}`, 'mark-done', true), go('寫開發日誌', 'devlog')] };
// }

// const NAVIGATION = new Set(['gdd', 'canvas', 'decks', 'playtests', 'playtest-new', 'kanban', 'retro', 'devlog']);
// 【停用結束】總覽的「下一步」卡片

// 【說明】畫出「總覽」：快到期的任務、等待處理的回饋、這一版的數字。
function renderToday() {
  if (!$('#panel-today') || !workflow || !project) return;
  // 【停用】總覽的「下一步」卡片
  // const phase = phaseOf(workflow.stage);
  // const action = nextAction();
  // $('#today-phase').textContent = phase === 'release' ? STAGE_NAMES[workflow.stage] : phaseLabel(phase);
  // $('#today-version').textContent = versions ? `${versions.current.name} · ${localDay(versions.current.started_at)} 開始` : '';
  // const steps = $('#loop-steps');
  // steps.hidden = phase !== 'iterate';
  // const order = ['make', 'test', 'change'];
  // const at = action.step === 'done' ? 3 : order.indexOf(action.step);
  // steps.querySelectorAll('li').forEach((item, index) => {
  //   item.className = index < at ? 'is-done' : index === at ? 'is-current' : '';
  //   if (index === at) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
  // });
  // $('#today-title').textContent = action.title;
  // $('#today-hint').textContent = action.hint;
  // $('#today-actions').replaceChildren(...action.actions.map(item => {
  //   const button = element('button', item.primary ? 'primary' : 'secondary', item.text);
  //   button.type = 'button';
  //   button.dataset.todayAction = item.action;
  //   if (NAVIGATION.has(item.action)) button.dataset.viewOk = '';   // a viewer may look around, not change anything
  //   return button;
  // }));
  // 【停用結束】總覽的「下一步」卡片
  // Tasks next: late first, then by due date, then what is in progress.
  const open = openTasks().sort((a, b) => (a.due_date || '9999') .localeCompare(b.due_date || '9999')
    || (b.status === 'doing') - (a.status === 'doing'));
  const shown = open.filter(task => task.due_date || task.status === 'doing').slice(0, 6);
  const list = $('#today-tasks');
  list.replaceChildren(...shown.map(task => {
    const row = element('li');
    const link = element('button', 'link-button', task.title);
    link.type = 'button';
    link.dataset.todayTask = task.id;
    link.dataset.viewOk = '';
    row.append(link);
    if (task.due_date) {
      const days = daysUntil(task.due_date);
      row.append(element('small', days < 0 ? 'is-late' : days <= 3 ? 'is-soon' : '', days < 0 ? `逾期 ${-days} 天` : days === 0 ? '今天到期' : `${days} 天後到期`));
    } else row.append(element('small', '', '進行中'));
    return row;
  }));
  if (!shown.length) list.append(element('li', 'empty-note', open.length ? `${open.length} 個任務都還沒排日期。` : '沒有待辦任務。'));
  // Feedback waiting: playtest decisions not yet tasks, and player feedback not yet reviewed.
  const pending = pendingDecisions();
  const waiting = $('#today-feedback');
  waiting.replaceChildren(...pending.slice(0, 5).map(({ item, line }) => {
    const row = element('li');
    row.append(element('span', '', line), element('small', '', `${item.played_on.slice(5).replace('-', '/')} 試玩`));
    const make = element('button', 'secondary', '轉成任務');
    make.type = 'button';
    make.dataset.todayDecision = item.id;
    make.dataset.line = line;
    row.append(make);
    return row;
  }));
  if (pending.length > 5) waiting.append(element('li', 'empty-note', `…還有 ${pending.length - 5} 個`));
  const unread = (feedback.items || []).filter(item => item.status === 'pending').length;
  if (unread) {
    const row = element('li');
    const link = element('button', 'link-button', `${unread} 則玩家回饋等你審核`);
    link.type = 'button';
    link.dataset.todayAction = 'playtests';
    link.dataset.viewOk = '';
    row.append(link);
    waiting.append(row);
  }
  if (!pending.length && !unread) waiting.append(element('li', 'empty-note', '沒有待處理的回饋。'));
  // This version so far.
  const counts = versions?.current.counts;
  const facts = counts
    ? [['完成任務', counts.tasks_done], ['試玩', `${counts.playtests} 場`], ['卡牌修改', `${counts.card_changes} 次`], ['GDD 編輯', `${counts.gdd_edits} 次`]]
    : [['待辦任務', openTasks().length], ['試玩', `${playtests.length} 場`]];
  $('#today-counts').replaceChildren(...facts.flatMap(([label, value]) => [element('dt', '', label), element('dd', '', String(value))]));
  const milestone = progress?.milestones?.find(item => !item.done);
  $('#today-milestone').hidden = !milestone;
  if (milestone) $('#today-milestone').textContent = `◎ ${milestone.name}：${countdown(daysUntil(milestone.due_date))}`;
}

// 【說明】總覽上的按鈕：跳到對應的分頁。
async function todayAction(action) {
  if (action === 'gdd') { setTab('ideas'); $('#ideas-form [name="premise"]')?.focus(); }
  // else if (action === 'canvas') setTab('canvas');  // 【停用】靈感畫布
  else if (action === 'decks') setTab('decks');
  else if (action === 'kanban') { setTab('kanban'); $('#task-title').focus(); }
  else if (action === 'playtests') {
    setTab('playtests');
    const first = pendingDecisions()[0];
    const card = first && document.querySelector(`[data-playtest-id="${CSS.escape(first.item.id)}"]`);
    card?.scrollIntoView({ block: 'center' });
    card?.querySelector('[data-task-from], [data-all-tasks-from]')?.focus();
  } else if (action === 'playtest-new') {
    setTab('playtests');
    $('#playtest-new').open = true;
    $('#playtest-form').elements.namedItem('played_on').focus();
  } // 【停用】回顧 else if (action === 'retro') { setTab('progress'); $('#retro-title').focus(); }
  // 【停用】開發日誌、切換階段、確認可以試玩
  // else if (action === 'devlog') startDevlog(versions ? `${versions.current.name} 進度` : '');
  // else if (action === 'start-iterate') await changeStage('prototype');
  // else if (action === 'release') await changeStage('production');
  // else if (action === 'mark-done') await changeStage('done');
  // else if (action === 'ready') {
  //   if (!versions) await loadVersions();
  //   if (!versions) { showToast('版本資料暫時無法載入，請稍後重試。'); return; }
  //   try {
  //     await authJson(versionPath('/ready'), { method: 'POST', body: { number: versions.current.number } });
  //     await loadVersions();
  //   } catch (error) { showToast(`確認失敗：${error.message}`); }
  // }
  // 【停用結束】開發日誌、切換階段、確認可以試玩
  else if (action === 'finish') openFinish();
  renderToday();
}

// 【說明】總覽上的點擊：關閉導覽、前往分頁、打開任務、把決定轉成任務。
$('#panel-today').addEventListener('click', async event => {
  if (event.target.id === 'close-sample-guide') {
    $('#sample-guide').hidden = true;
    const url = new URL(location.href);
    url.searchParams.delete('guide');
    history.replaceState(null, '', url);
    return;
  }
  const action = event.target.closest('[data-today-action]');
  if (action) { await todayAction(action.dataset.todayAction); return; }
  const task = event.target.closest('[data-today-task]');
  if (task) { setTab('kanban'); focusTask(task.dataset.todayTask); return; }
  const decision = event.target.closest('[data-today-decision]');
  if (decision && !decision.disabled) {
    const item = playtests.find(entry => entry.id === decision.dataset.todayDecision);
    decision.disabled = true;
    if (item && await taskFromPlaytest(item, decision.dataset.line)) {
      showToast('已轉成任務。');
      renderPlaytests();
    }
    renderToday();
  }
});

// 「完成這一版」 asks for a note and the next name, and says what is still open (it stays for the next version).
// 【說明】打開「完成這一版」對話框，列出這一版做了什麼、還有什麼沒完成。
function openFinish() {
  if (!versions) { setStatus('這個伺服器還不支援版本，請先更新伺服器。', true); return; }
  const form = $('#finish-form');
  const { current } = versions;
  $('#finish-title').textContent = `完成 ${current.name}`;
  const c = current.counts;
  const lines = [`從 ${localDay(current.started_at)} 到今天：完成 ${c.tasks_done} 個任務、試玩 ${c.playtests} 場、改了 ${c.card_changes} 次卡牌、編輯 GDD ${c.gdd_edits} 次。`];
  const open = openTasks().length;
  const pending = pendingDecisions().length;
  if (open) lines.push(`還有 ${open} 個任務沒完成，會留在看板上，算進下一版。`);
  if (pending) lines.push(`還有 ${pending} 個試玩決定沒轉成任務。`);
  if (unverifiedTasks().length) lines.push(`還有 ${unverifiedTasks().length} 項試玩修改尚未驗證結果。`);
  if (failedVerification().length) lines.push(`還有 ${failedVerification().length} 項修改經試玩後尚未改善問題。`);
  $('#finish-summary').replaceChildren(...lines.map(line => element('p', '', line)));
  form.reset();
  form.elements.namedItem('next_name').value = nextVersionName(current.name, current.number + 1);
  // 【停用】公開日誌
  // form.elements.namedItem('public').disabled = !project.is_public;
  $('#finish-error').hidden = true;
  $('#finish-dialog').showModal();
  form.elements.namedItem('notes').focus();
}

// 【說明】按「完成 v0.1」：先存好 GDD，再請後端保留這一版的快照。
$('#finish-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('#finish-submit');
  if (submit.disabled) return;
  const value = name => form.elements.namedItem(name);
  const body = { number: versions.current.number, notes: value('notes').value.trim(), next_name: value('next_name').value.trim() || null };
    // 【停用】開發日誌、正式發佈、已知問題
    // devlog: value('devlog').checked, public: value('devlog').checked && value('public').checked,
    // is_release: value('is_release').checked, known_issues: value('known_issues').value.trim() };
  submit.disabled = true;
  try {
    while (workspaceSaving) await new Promise(resolve => setTimeout(resolve, 80));
    await autosave();
    if (workspaceDirty) throw new Error('GDD 有尚未儲存的內容，請先處理儲存問題。');
    const result = await authJson(versionPath('/finish'), { method: 'POST', body });
    versions.items.unshift(result.finished);
    versions.current = result.current;
    $('#finish-dialog').close();
    // 【停用】開發日誌、開發歷程
    // if (result.devlog_id) { devlogs = (await authJson(devlogPath())).items; renderDevlogs(); }
    renderStageNav();
    renderVersions();
    renderToday();
    // if (!$('#panel-progress').hidden) void loadDevelopmentHistory();
    showToast(`已完成 ${result.finished.name}，現在是 ${result.current.name}。`);
  } catch (error) {
    $('#finish-error').textContent = error.status === 409 ? error.message : `沒有完成：${error.message}`;
    $('#finish-error').hidden = false;
    if (error.status === 409) void loadVersions();
  } finally {
    submit.disabled = false;
  }
});

// 【說明】把統計數字組成一行字。
function countsText(c) {
  return c ? `完成 ${c.tasks_done} 個任務 · 試玩 ${c.playtests} 場 · 卡牌修改 ${c.card_changes} 次` : '';
}

// 【說明】畫出目前版本和過去的版本。
function renderVersions() {
  const box = $('#version-current');
  if (!box) return;
  if (!versions) { box.replaceChildren(element('p', 'panel-note', '版本資料載入失敗。')); $('#version-list').replaceChildren(); return; }
  const { current } = versions;
  const finish = element('button', 'primary', `完成 ${current.name}`);
  finish.type = 'button';
  finish.dataset.todayAction = 'finish';
  const text = element('div');
  text.append(element('strong', '', `目前：${current.name}`), element('small', '', `${localDay(current.started_at)} 開始 · ${countsText(current.counts)}`));
  box.replaceChildren(text, finish);
  const list = $('#version-list');
  list.replaceChildren(...versions.items.map(item => {
    const row = element('li', 'version-row');
    const head = element('div');
    head.append(element('strong', '', `${item.name}${item.is_release ? ' · 正式發佈' : ''}`),
      element('small', '', `${localDay(item.started_at)}–${localDay(item.finished_at)} · ${countsText(item.summary.counts)}`));
    if (item.notes) head.append(element('p', '', item.notes));
    const open = element('button', 'secondary', '查看');
    open.type = 'button';
    open.dataset.versionOpen = item.id;
    open.dataset.viewOk = '';
    row.append(head, open);
    return row;
  }));
  if (!versions.items.length) list.append(element('li', 'empty-note', '還沒有完成過版本。做完一輪「做 → 測 → 改」，就按上面的按鈕完成這一版。'));
}

// 【說明】按「完成 v0.x」。
$('#version-current').addEventListener('click', event => {
  if (event.target.closest('[data-today-action="finish"]')) openFinish();
});

// A finished version: what was done, and the GDD, cards and decks as they were.
// 【說明】按「查看」：讀取舊版本的完整內容。
$('#version-list').addEventListener('click', async event => {
  const id = event.target.closest('[data-version-open]')?.dataset.versionOpen;
  if (!id) return;
  try {
    const item = await authJson(versionPath(`/${encodeURIComponent(id)}`));
    showVersion(item);
  } catch (error) {
    showToast(`讀取版本失敗：${error.message}`);
  }
});

// 【說明】建立「標題＋清單」的區塊。
function listBlock(title, items) {
  const block = element('section', 'version-block');
  block.append(element('h3', '', title));
  const list = element('ul');
  list.append(...items.map(text => element('li', '', text)));
  block.append(list);
  return block;
}

// 【說明】比較兩個版本：GDD、卡牌、牌組各自新增、刪除、修改了什麼。
function versionDifferences(before, after) {
  const result = [];
  // 【說明】把值變成可以閱讀的文字。
  const describe = value => {
    if (typeof value === 'string') return value || '（空白）';
    if (value === null || value === undefined) return '（空白）';
    if (Array.isArray(value)) return value.length ? value.map(item => typeof item === 'object' ? Object.values(item).join(' ') : String(item)).join('、') : '（空白）';
    return String(value);
  };
  // 【說明】共用的比較方法：用編號配對，再逐一比較欄位。
  const compare = (title, oldItems, newItems, identity, fields) => {
    const old = new Map(oldItems.map(item => [identity(item), item]));
    const next = new Map(newItems.map(item => [identity(item), item]));
    const lines = [];
    for (const [id, item] of old) {
      if (!next.has(id)) lines.push(`刪除：${item.name}`);
    }
    for (const [id, item] of next) {
      const prior = old.get(id);
      if (!prior) { lines.push(`新增：${item.name}`); continue; }
      const changed = fields.filter(([key]) => key in prior && key in item && JSON.stringify(prior[key]) !== JSON.stringify(item[key]));
      if (changed.length) lines.push(`修改：${item.name}\n${changed.map(([key, label]) => `${label}：${describe(prior[key])} → ${describe(item[key])}`).join('\n')}`);
    }
    if (lines.length) result.push(listBlock(title, lines));
  };
  const sections = snapshot => {
    const gdd = snapshot.gdd || {};
    return [{ id: 'idea', name: '初步想法', text: gdd.idea || '' },
      ...Object.entries(gdd.gdd || {}).map(([id, text]) => ({ id, name: GDD_NAMES[id] || id, text })),
      ...(gdd.sections || []).map(section => ({ id: section.id, name: section.title, text: section.text }))];
  };
  compare('GDD', sections(before), sections(after), item => item.id, [['name', '標題'], ['text', '內容']]);
  compare('卡牌', before.cards || [], after.cards || [], item => item.id, [['name', '名稱'], ['type', '類型'], ['cost', '費用'],
    ['effect', '效果'], ['symbol', '符號'], ['attributes', '屬性'], ['keywords', '關鍵字'], ['relations', '關係'], ['image', '卡圖']]);
  const stableDeckIds = (before.decks || []).every(item => item.id) && (after.decks || []).every(item => item.id);
  compare('牌組', before.decks || [], after.decks || [], item => stableDeckIds ? item.id : item.name, [['name', '名稱'], ['cards', '牌組內容']]);
  return result;
}

// 【說明】「和另一個版本比較」的選單。
function renderVersionComparison(item) {
  const box = $('#version-comparison');
  const others = versions.items.filter(version => version.id !== item.id);
  box.replaceChildren();
  if (!others.length) return;
  const label = element('label', '', '和另一個已完成版本比較');
  const choice = element('select');
  choice.dataset.viewOk = '';
  choice.append(new Option('選擇版本…', ''), ...others.map(version => new Option(version.name, version.id)));
  const output = element('div');
  label.append(choice);
  box.append(label, output);
  choice.addEventListener('change', async () => {
    const id = choice.value;
    output.replaceChildren();
    if (!id) return;
    try {
      const other = await authJson(versionPath(`/${encodeURIComponent(id)}`));
      if (choice.value !== id || !choice.isConnected) return;
      const [before, after] = [other, item].sort((a, b) => a.number - b.number);
      const changes = versionDifferences(before.snapshot || {}, after.snapshot || {});
      output.replaceChildren(element('p', 'form-hint', `${before.name} → ${after.name}`),
        ...(changes.length ? changes : [element('p', '', '可比較的內容沒有差異。')]));
      if ([before, after].some(version => version.snapshot?.cards?.some(card => !('attributes' in card)))) {
        output.append(element('p', 'form-hint', '較舊版本沒有保留所有卡牌欄位，因此部分資料無法比較。'));
      }
    } catch (error) { if (choice.value === id) output.textContent = `比較失敗：${error.message}`; }
  });
}

// 【說明】顯示一個舊版本的完整內容。
function showVersion(item) {
  $('#version-title').textContent = `${item.name}（${localDay(item.started_at)}–${localDay(item.finished_at)}）`;
  const { summary, snapshot } = item;
  const parts = [];
  if (item.notes) parts.push(element('p', 'version-notes', item.notes));
  if (item.is_release) parts.push(element('p', 'form-hint', '正式發佈版本'));
  if (item.known_issues) parts.push(element('h3', '', '已知問題'), element('p', 'version-text', item.known_issues));
  // 【停用】下載版本 JSON
  // const download = element('a', 'button-link', '下載此版本（JSON，含卡圖）');
  // download.href = versionPath(`/${encodeURIComponent(item.id)}/download`);
  // download.download = '';
  // parts.push(download);
  // 【停用結束】下載版本 JSON
  parts.push(element('p', 'form-hint', countsText(summary.counts)));
  if (summary.tasks_done?.length) parts.push(listBlock('完成的任務', summary.tasks_done));
  if (summary.playtests?.length) {
    parts.push(listBlock('試玩', summary.playtests.map(test => [test.played_on, test.players ? `${test.players} 人` : '',
      test.minutes ? `${test.minutes} 分鐘` : '', test.result].filter(Boolean).join(' · '))));
  }
  if (summary.card_changes?.length) {
    parts.push(listBlock('卡牌修改', summary.card_changes.map(change => `${change.card}：${change.changes}${change.reason ? `（${change.reason}）` : ''}`)));
  }
  const gdd = snapshot?.gdd || {};
  const writing = [['idea', gdd.idea], ...GDD_FIELDS.map(field => [field, gdd.gdd?.[field]]),
    ...(gdd.sections || []).map(section => [section.title, section.text])].filter(([, text]) => text);
  if (writing.length) {
    const block = element('section', 'version-block');
    block.append(element('h3', '', '當時的 GDD'));
    for (const [key, text] of writing) {
      block.append(element('h4', '', GDD_NAMES[key] || key), element('p', 'version-text', text));
    }
    parts.push(block);
  }
  for (const deck of snapshot?.decks || []) {
    parts.push(listBlock(`牌組「${deck.name}」（${deck.total} 張）`, deck.cards.map(card => `${card.name} × ${card.quantity}`)));
  }
  if (snapshot?.cards?.length) {
    const block = element('section', 'version-block');
    block.append(element('h3', '', `卡牌（${snapshot.cards.length} 張）`));
    for (const card of snapshot.cards) {
      const row = element('div', 'version-card');
      if (card.image) {
        const image = element('img');
        image.alt = `${card.name}的卡圖`;
        image.loading = 'lazy';
        image.src = versionPath(`/${encodeURIComponent(item.id)}/images/${encodeURIComponent(card.image)}`);
        image.addEventListener('error', () => image.replaceWith(element('small', 'form-hint', '卡圖無法載入')));
        row.append(image);
      }
      row.append(element('strong', '', `${card.name}（${card.type}・費用 ${card.cost}）${card.external ? ' · 引用卡牌' : ''}`), element('p', 'version-text', card.effect || ''));
      if (card.attributes?.length) row.append(element('p', '', card.attributes.map(attr => `${attr.name} ${attr.value}`).join('、')));
      if (card.keywords?.length) row.append(element('p', '', `關鍵字：${card.keywords.join('、')}`));
      for (const rel of card.relations || []) row.append(element('p', '', `${rel.kind === 'combo' ? '組合技' : '互斥'}：${snapshot.cards.find(other => other.id === rel.card_id)?.name || rel.card_id}${rel.note ? `（${rel.note}）` : ''}`));
      block.append(row);
    }
    parts.push(block);
  }
  $('#version-detail').replaceChildren(...parts);
  renderVersionComparison(item);
  $('#version-dialog').showModal();
}

// 【說明】兩個對話框的關閉按鈕。
for (const id of ['finish-dialog', 'version-dialog']) {
  $(`#${id}`).addEventListener('click', event => { if (event.target.closest('[data-close]')) $(`#${id}`).close(); });
}

// ── Progress: milestones, statistics, phase names, retrospective (需求 66–70) ─────────────
// 【說明】進度的 API 網址。
const progressPath = (part = 'progress') => `api/projects/${encodeURIComponent(projectId)}/${part}`;

// 【說明】依照遊戲類型和自訂名稱，更新階段的顯示文字。
function applyStageNames() {
  for (const stage of STAGES) STAGE_NAMES[stage] = stageLabel(stage, project?.genre, progress?.stage_labels);
}

// 【說明】讀取進度（GET progress）。
async function loadProgress() {
  try {
    progress = await authJson(progressPath());
    applyStageNames();
    renderStageNav();
    renderProgress();
    if (project) $('#project-meta').textContent = `${GENRES[project.genre] || project.genre} · ${STAGE_NAMES[project.stage]}`;
  } catch (error) {
    // $('#progress-totals').textContent = `載入進度失敗：${error.message}`;  // 【停用】統計
    console.error('載入進度失敗', error);
  }
}

// 【說明】把天數變成「還有 3 天」。
function countdown(days) {
  if (days === 0) return '就是今天';
  return days > 0 ? `還有 ${days} 天` : `已過 ${-days} 天`;
}

// 【停用】統計圖表
// function barChart(target, rows, { unit = '', horizontal = false } = {}) {
//   const max = Math.max(1, ...rows.map(row => row.value));
//   target.replaceChildren(...rows.map(row => {
//     const item = element('div', 'bar-row');
//     item.title = `${row.label}：${row.value}${unit}`;
//     const bar = element('span', 'bar');
//     bar.style.setProperty('--size', `${Math.round(row.value / max * 100)}%`);
//     item.append(element('span', 'bar-label', row.label), bar, element('span', 'bar-value', `${row.value}${unit}`));
//     return item;
//   }));
//   target.classList.toggle('is-horizontal', horizontal);
// }
// 【停用結束】統計圖表

// 【說明】更新里程碑倒數（其他進度功能已停用）。
function renderProgress() {
  if (!progress) return;
  // 【停用】統計
  // const { stats } = progress;
  // const totals = [
  //   ['任務', stats.totals.tasks], ['已完成', stats.totals.done],
  //   ['完成率', stats.totals.tasks ? `${Math.round(stats.totals.done / stats.totals.tasks * 100)}%` : '—'],
  //   ['逾期', stats.totals.overdue]
  // ];
  // $('#progress-totals').replaceChildren(...totals.map(([label, value]) => {
  //   const tile = element('div', `stat-tile${label === '逾期' && value ? ' is-warning' : ''}`);
  //   tile.append(element('strong', '', String(value)), element('span', '', label));
  //   return tile;
  // }));
  // barChart($('#chart-weeks'), stats.done_per_week.map(item => ({
  //   label: `${Number(item.week.slice(5, 7))}/${Number(item.week.slice(8, 10))}`, value: item.done })), { unit: ' 個' });
  // barChart($('#chart-days'), PHASES.map(phase => ({ label: phaseLabel(phase),
  //   value: STAGES.filter(stage => phaseOf(stage) === phase).reduce((sum, stage) => sum + (stats.stage_days[stage] || 0), 0) })),
  //   { unit: ' 天', horizontal: true });
  // 【停用結束】統計
  // Milestones, nearest first; the next open one also shows in the sidebar.
  progress.milestones.forEach(item => { item.days_left = daysUntil(item.due_date); });
  // 【停用】里程碑清單
  // const list = $('#milestone-list');
  // list.replaceChildren(...progress.milestones.map(item => {
  //   const row = element('li', `milestone${item.done ? ' is-done' : item.days_left < 0 ? ' is-late' : item.days_left <= 7 ? ' is-soon' : ''}`);
  //   const check = element('input');
  //   check.type = 'checkbox';
  //   check.checked = item.done;
  //   check.dataset.milestoneDone = item.id;
  //   check.setAttribute('aria-label', `${item.name} 已達成`);
  //   const text = element('span', 'milestone-text');
  //   text.append(element('strong', '', item.name), element('small', '', `${item.due_date} · ${item.done ? '已達成' : countdown(item.days_left)}`));
  //   const remove = element('button', 'link-button danger', '刪除');
  //   remove.type = 'button';
  //   remove.dataset.milestoneDelete = item.id;
  //   row.append(check, text, remove);
  //   return row;
  // }));
  // if (!progress.milestones.length) list.append(element('li', 'empty-note', '還沒有里程碑。'));
  // 【停用結束】里程碑清單
  const next = progress.milestones.find(item => !item.done);
  const hint = $('#next-milestone');
  hint.hidden = !next;
  if (next) hint.textContent = `◎ ${next.name}：${countdown(next.days_left)}`;
  // 【停用】階段名稱、回顧
  // // The three phase names: this game type's words unless the project chose its own.
  // const defaults = defaultPhaseNames(project?.genre);
  // $('#stage-name-fields').replaceChildren(...PHASES.map(phase => {
  //   const label = element('label', '', `「${defaults[phase]}」改叫`);
  //   const input = element('input');
  //   input.name = phase;
  //   input.maxLength = 16;
  //   input.placeholder = defaults[phase];
  //   input.value = progress.stage_labels?.[PHASE_STAGE[phase]] || '';
  //   label.append(input);
  //   return label;
  // }));
  // const stage = workflow?.stage || project?.stage;
  // const retro = progress.retro;
  // const form = $('#retro-form');
  // for (const name of ['good', 'improve', 'notes']) form.elements[name].value = retro?.[name] || '';
  // $('#retro-saved').textContent = retro?.updated_at ? `上次儲存：${new Date(retro.updated_at).toLocaleString('zh-TW')}` : '';
  // $('#retro-block').classList.toggle('is-highlight', stage === 'done');
  // 【停用結束】階段名稱、回顧
  renderToday();
}

// 【停用】里程碑、階段名稱、回顧：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// async function progressRequest(path, options, done) {
//   try {
//     const result = await authJson(path, options);
//     if (result && result.stats) progress = result;
//     else await loadProgress();
//     applyStageNames();
//     renderStageNav();
//     renderProgress();
//     if (done) showToast(done);
//   } catch (error) {
//     showToast(`儲存失敗：${error.message}`);
//   }
// }

// $('#milestone-form').addEventListener('submit', event => {
//   event.preventDefault();
//   const form = event.currentTarget;
//   const body = { name: form.elements.name.value.trim(), due_date: form.elements.due_date.value };
//   void progressRequest(progressPath('milestones'), { method: 'POST', body }, `已加入里程碑「${body.name}」。`).then(() => form.reset());
// });
// $('#milestone-list').addEventListener('change', event => {
//   const id = event.target.dataset.milestoneDone;
//   if (id) void progressRequest(progressPath(`milestones/${encodeURIComponent(id)}`), { method: 'PATCH', body: { done: event.target.checked } });
// });
// $('#milestone-list').addEventListener('click', event => {
//   const id = event.target.closest('[data-milestone-delete]')?.dataset.milestoneDelete;
//   if (id && confirm('確定刪除這個里程碑？')) void progressRequest(progressPath(`milestones/${encodeURIComponent(id)}`), { method: 'DELETE' }, '已刪除里程碑。');
// });
// // Only names that differ from the game type's own are kept; an empty field goes back to the default.
// $('#stage-names-form').addEventListener('submit', event => {
//   event.preventDefault();
//   const defaults = defaultPhaseNames(project?.genre);
//   const labels = Object.fromEntries(PHASES.map(phase => [PHASE_STAGE[phase], event.currentTarget.elements[phase].value.trim()])
//     .filter(([stage, value]) => value && value !== defaults[phaseOf(stage)]));
//   void progressRequest(progressPath('progress/stage-names'), { method: 'PUT', body: { labels } }, '階段名稱已儲存。').then(() => {
//     renderTasks();
//     renderProjectHeader();
//   });
// });
// $('#retro-form').addEventListener('submit', event => {
//   event.preventDefault();
//   const form = event.currentTarget;
//   const body = { good: form.elements.good.value.trim(), improve: form.elements.improve.value.trim(),
//     notes: form.elements.notes.value.trim(), publish: form.elements.publish.checked };
//   void progressRequest(progressPath('progress/retro'), { method: 'PUT', body },
//     body.publish && body.notes ? '回顧已儲存，發佈說明也發成一篇公開日誌。' : '回顧已儲存。').then(async () => {
//     if (body.publish && body.notes) {
//       form.elements.publish.checked = false;
//       devlogs = (await authJson(devlogPath())).items;
//       renderDevlogs();
//     }
//   });
// });
// 【停用結束】里程碑、階段名稱、回顧


// 【停用】檔案與連結、版本控制：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // ── 「檔案與連結」 (需求 98–100): outside links, card art progress; Git up front only for video games ────────
// let projectLinks = [];
// const LINK_ICONS = { drive: '▲', figma: '◆', notion: 'N', discord: '◎', git: '⌥', itch: '◇', miro: '▦', trello: '▤', link: '↗' };

// function sourceTabForGenre() {
//   const video = project?.genre === 'video';
//   const tab = $('#tab-source');
//   tab.replaceChildren(element('span', '', video ? '⌥' : '🗂'), document.createTextNode(video ? ' 版本控制' : ' 檔案與連結'));
//   tab.firstChild.setAttribute('aria-hidden', 'true');
//   $('#git-box').open = video;
//   $('#git-box').querySelector('summary').textContent = video ? 'Git 版本控制' : '進階：Git 版本控制（需要時再用）';
// }

// function renderLinks() {
//   const list = $('#link-list');
//   list.replaceChildren(...projectLinks.map(link => {
//     const row = element('li');
//     const anchor = element('a', `link-item kind-${link.kind}`);
//     anchor.href = link.url;
//     anchor.target = '_blank';
//     anchor.rel = 'noopener noreferrer';
//     let host = '';
//     try { host = new URL(link.url).hostname.replace(/^www\./, ''); } catch { /* shown without a host */ }
//     anchor.append(element('span', 'link-icon', LINK_ICONS[link.kind] || '↗'), element('strong', '', link.label), element('small', '', host));
//     row.append(anchor, smallButton('移除', { removeLink: link.id }, 'link-button danger'));
//     return row;
//   }));
//   if (!projectLinks.length) list.append(element('li', 'empty-note', '還沒有連結。'));
// }

// async function loadSourceExtras() {
//   sourceTabForGenre();
//   try {
//     const [links, works] = await Promise.all([authJson(`api/projects/${encodeURIComponent(projectId)}/links`), authJson('api/works')]);
//     projectLinks = links.items;
//     renderLinks();
//     const cards = works.items.filter(work => work.kind === 'card' && work.is_owner && work.project_id === projectId);
//     const box = $('#art-box');
//     box.hidden = !cards.length;
//     if (!cards.length) return;
//     const done = cards.filter(card => card.image_url);
//     $('#art-summary').textContent = `${cards.length} 張卡裡，${done.length} 張已經有卡圖，${cards.length - done.length} 張還沒有。`;
//     $('#art-bar').style.width = `${Math.round(done.length / cards.length * 100)}%`;
//     $('#art-missing').replaceChildren(...cards.filter(card => !card.image_url).slice(0, 40).map(card => {
//       const row = element('li');
//       const link = element('a', '', card.name);
//       link.href = `./?embed=1&project=${encodeURIComponent(projectId)}#decks`;
//       link.addEventListener('click', event => { event.preventDefault(); setTab('decks'); });
//       row.append(link);
//       return row;
//     }));
//   } catch (error) {
//     setStatus(`載入連結失敗：${error.message}`, true);
//   }
// }

// $('#link-form').addEventListener('submit', async event => {
//   event.preventDefault();
//   const form = event.currentTarget;
//   try {
//     const saved = await authJson(`api/projects/${encodeURIComponent(projectId)}/links`, { method: 'POST',
//       body: { label: form.elements.label.value.trim(), url: form.elements.url.value.trim() } });
//     projectLinks = [...projectLinks, saved];
//     form.reset();
//     renderLinks();
//   } catch (error) { showToast(`加入連結失敗：${error.message}`); }
// });
// $('#link-list').addEventListener('click', async event => {
//   const id = event.target.closest('[data-remove-link]')?.dataset.removeLink;
//   if (!id) return;
//   try {
//     await authJson(`api/projects/${encodeURIComponent(projectId)}/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
//     projectLinks = projectLinks.filter(link => link.id !== id);
//     renderLinks();
//   } catch (error) { showToast(`移除失敗：${error.message}`); }
// });
// 【停用結束】檔案與連結、版本控制


// 【停用】匯入任務：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// // ── Import tasks (需求 121): Trello JSON, Notion CSV, or any CSV with a title column ──────────────────
// let importRows = [];
// function parseCsvText(text) {
//   const rows = []; let row = []; let cell = ''; let quoted = false;
//   for (let i = 0; i < text.length; i++) {
//     const char = text[i];
//     if (quoted) { if (char === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += char; }
//     else if (char === '"') quoted = true;
//     else if (char === ',') { row.push(cell); cell = ''; }
//     else if (char === '\n' || char === '\r') { if (char === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
//     else cell += char;
//   }
//   if (cell || row.length) { row.push(cell); rows.push(row); }
//   return rows.filter(item => item.some(value => value.trim()));
// }
// const DONE_WORDS = /^(done|complete|completed|完成|已完成|結束)$/i;
// const DOING_WORDS = /^(doing|in progress|進行中|處理中|做中)$/i;
// function statusFrom(text) {
//   const value = String(text || '').trim();
//   return DONE_WORDS.test(value) ? 'done' : DOING_WORDS.test(value) ? 'doing' : 'todo';
// }
// function dateFrom(text) {
//   const value = String(text || '').trim();
//   if (!value) return null;
//   const iso = value.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
//   if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
//   const parsed = new Date(value);
//   return Number.isNaN(parsed.getTime()) ? null : `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
// }
// function tasksFromTrello(board) {
//   const lists = new Map((board.lists || []).map(list => [list.id, list]));
//   const labels = new Map((board.labels || []).map(label => [label.id, label.name || label.color]));
//   return (board.cards || []).filter(card => !card.closed && !lists.get(card.idList)?.closed).map(card => ({
//     title: String(card.name || '').trim().slice(0, 120),
//     status: card.dueComplete ? 'done' : statusFrom(lists.get(card.idList)?.name),
//     due_date: card.due ? dateFrom(card.due) : null,
//     description: String(card.desc || '').slice(0, 2000),
//     labels: (card.idLabels || []).map(id => labels.get(id)).filter(Boolean).map(name => String(name).slice(0, 20)).slice(0, 8)
//   })).filter(task => task.title);
// }
// function tasksFromCsv(text) {
//   const table = parseCsvText(text.replace(/^\ufeff/, ''));
//   if (table.length < 2) return [];
//   const head = table[0].map(cell => cell.trim().toLowerCase());
//   const column = (...names) => head.findIndex(cell => names.includes(cell));
//   const title = column('標題', '名稱', '任務', 'name', 'title', 'task');
//   const status = column('狀態', 'status');
//   const due = column('到期日', '到期', '日期', 'due', 'due date', 'date', 'deadline');
//   const description = column('描述', '說明', '備註', 'description', 'notes');
//   const tags = column('標籤', 'tags', 'labels', 'tag');
//   const at = (row, index) => (index < 0 ? '' : String(row[index] || '').trim());
//   return table.slice(1).map(row => ({
//     title: at(row, title < 0 ? 0 : title).slice(0, 120),
//     status: statusFrom(at(row, status)),
//     due_date: dateFrom(at(row, due)),
//     description: at(row, description).slice(0, 2000),
//     labels: at(row, tags).split(/[,，、;；]/).map(item => item.trim().slice(0, 20)).filter(Boolean).slice(0, 8)
//   })).filter(task => task.title);
// }
// $('#import-tasks').addEventListener('click', () => {
//   importRows = [];
//   $('#import-file').value = '';
//   $('#import-summary').textContent = '';
//   $('#import-preview').replaceChildren();
//   $('#import-confirm').disabled = true;
//   $('#import-dialog').showModal();
// });
// $('#import-file').addEventListener('change', async event => {
//   const file = event.target.files[0];
//   importRows = [];
//   $('#import-confirm').disabled = true;
//   if (!file) return;
//   if (file.size > 5 * 1024 * 1024) { $('#import-summary').textContent = '檔案最多 5 MB。'; return; }
//   const text = await file.text();
//   try {
//     importRows = /\.json$/i.test(file.name) || text.trim().startsWith('{') ? tasksFromTrello(JSON.parse(text)) : tasksFromCsv(text);
//   } catch {
//     $('#import-summary').textContent = '讀不懂這個檔案。請確認是 Trello 的 JSON 或 CSV。';
//     return;
//   }
//   const room = 100 - tasks.length;
//   $('#import-summary').textContent = importRows.length
//     ? `找到 ${importRows.length} 個任務${importRows.length > room ? `；這個專案只能再加 ${room} 個，會匯入前 ${room} 個` : ''}。`
//     : '沒有找到任務。CSV 第一列要有「標題」或「名稱」欄位。';
//   importRows = importRows.slice(0, Math.max(0, room));
//   $('#import-preview').replaceChildren(...importRows.slice(0, 30).map(task => element('li', '',
//     `${task.title}${task.status !== 'todo' ? `（${task.status === 'done' ? '已完成' : '進行中'}）` : ''}${task.due_date ? ` · ${task.due_date}` : ''}`)));
//   $('#import-confirm').disabled = !importRows.length;
// });
// $('#import-confirm').addEventListener('click', async () => {
//   if (!importRows.length || workflowBusy) return;
//   $('#import-confirm').disabled = true;
//   try {
//     const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/tasks/import`, { method: 'POST',
//       body: { tasks: importRows, updated_at: workflow.updated_at } });
//     workflow.updated_at = result.updated_at;
//     tasks.push(...result.tasks);
//     $('#import-dialog').close();
//     renderTasks();
//     showToast(`已匯入 ${result.tasks.length} 個任務。`);
//   } catch (error) {
//     if (error.status === 409 && /最多/.test(error.message)) $('#import-summary').textContent = error.message;
//     else if (error.status === 409) { await recoverWorkflowConflict(); $('#import-summary').textContent = '專案剛被更新，已重新載入，請再按一次匯入。'; }
//     else $('#import-summary').textContent = `匯入失敗：${error.message}`;
//     $('#import-confirm').disabled = false;
//   }
// });
// $('#import-dialog').addEventListener('click', event => {
//   if (event.target.closest('[data-close]')) $('#import-dialog').close();
// });
// 【停用結束】匯入任務


// ── Team (需求 102–107): members, invites, read-only link, activity, presence; read-only for viewers ────────
// 【說明】我在這個專案的角色。
const myRole = () => project?.role || 'owner';
// 【停用】團隊、唯讀分享、在線狀態：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// const ROLE_NAMES = { owner: '擁有者', editor: '可以編輯', viewer: '只能看' };
// const ACTIVITY_WORDS = { created: '建立了任務', status: '移動了任務', updated: '修改了任務', archived: '封存了任務',
//   unarchived: '取消封存任務', deleted: '刪除了任務', comment: '留言在' };
// let teamData = null;

// async function loadTeam() {
//   try {
//     teamData = await authJson(`api/projects/${encodeURIComponent(projectId)}/team`);
//     renderTeam();
//   } catch (error) { $('#team-list').replaceChildren(element('li', 'empty-note', `載入成員失敗：${error.message}`)); }
// }

// function renderTeam() {
//   const owner = teamData.my_role === 'owner';
//   $('#team-list').replaceChildren(...teamData.people.map(person => {
//     const row = element('li');
//     row.append(element('strong', '', `${person.name}${person.me ? '（你）' : ''}`));
//     if (owner && person.role !== 'owner') {
//       const select = element('select');
//       select.dataset.memberRole = person.id;
//       select.setAttribute('aria-label', `${person.name} 的權限`);
//       select.append(new Option('可以編輯', 'editor'), new Option('只能看', 'viewer'));
//       select.value = person.role;
//       row.append(select, smallButton('移除', { removeMember: person.id }, 'link-button danger'));
//     } else row.append(element('span', 'task-chip', ROLE_NAMES[person.role]));
//     return row;
//   }));
//   $('#invite-box').hidden = !owner;
//   $('#share-box').hidden = !owner;
//   $('#leave-project').hidden = owner;
//   if (owner) {
//     const open = teamData.invites || [];
//     $('#invite-count').textContent = open.length ? `有 ${open.length} 個邀請連結還有效。` : '';
//     $('#revoke-invites').hidden = !open.length;
//     const share = teamData.share;
//     $('#share-row').hidden = !share;
//     $('#make-share').textContent = share ? '換一個新連結（舊的會失效）' : '產生唯讀連結';
//     if (share) $('#share-link').value = new URL(`share.html?t=${encodeURIComponent(share.token)}`, location.href).href;
//   }
// }

// async function loadTeamActivity() {
//   try {
//     const { items } = await authJson(`api/projects/${encodeURIComponent(projectId)}/activity`);
//     $('#activity-list').replaceChildren(...items.map(item => {
//       const row = element('li');
//       const when = new Date(item.at);
//       row.append(element('time', '', Number.isNaN(when.getTime()) ? '' : when.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })),
//         element('span', '', `${item.actor || '有人'} ${ACTIVITY_WORDS[item.kind] || '更新了'}「${item.task || '（已刪除的任務）'}」${item.kind === 'comment' ? `：${item.detail}` : item.detail && item.kind === 'status' ? `（${item.detail}）` : ''}`));
//       return row;
//     }));
//     if (!items.length) $('#activity-list').append(element('li', 'empty-note', '還沒有活動。'));
//   } catch (error) { $('#activity-list').replaceChildren(element('li', 'empty-note', `載入失敗：${error.message}`)); }
// }

// $('#make-invite').addEventListener('click', async () => {
//   try {
//     const result = await authJson(`api/projects/${encodeURIComponent(projectId)}/invites`, { method: 'POST', body: { role: $('#invite-role').value } });
//     $('#invite-link').value = new URL(`invite.html?t=${encodeURIComponent(result.token)}`, location.href).href;
//     $('#invite-result').hidden = false;
//     $('#invite-link').select();
//     void loadTeam();
//   } catch (error) { showToast(`產生邀請連結失敗：${error.message}`); }
// });
// $('#copy-invite').addEventListener('click', async () => {
//   try { await navigator.clipboard.writeText($('#invite-link').value); showToast('邀請連結已複製。'); }
//   catch { $('#invite-link').select(); showToast('請按 Ctrl+C 複製。'); }
// });
// $('#revoke-invites').addEventListener('click', async () => {
//   if (!confirm('撤銷所有還沒用的邀請連結？已經加入的隊友不受影響。')) return;
//   await authJson(`api/projects/${encodeURIComponent(projectId)}/invites`, { method: 'DELETE' });
//   $('#invite-result').hidden = true;
//   void loadTeam();
// });
// $('#team-list').addEventListener('change', async event => {
//   const id = event.target.dataset.memberRole;
//   if (!id) return;
//   try {
//     teamData = await authJson(`api/projects/${encodeURIComponent(projectId)}/team/${encodeURIComponent(id)}`, { method: 'PATCH', body: { role: event.target.value } });
//     renderTeam();
//     showToast('權限已更新。');
//   } catch (error) { showToast(`更新失敗：${error.message}`); }
// });
// $('#team-list').addEventListener('click', async event => {
//   const id = event.target.closest('[data-remove-member]')?.dataset.removeMember;
//   if (!id || !confirm('把這位隊友移出專案？')) return;
//   await authJson(`api/projects/${encodeURIComponent(projectId)}/team/${encodeURIComponent(id)}`, { method: 'DELETE' });
//   void loadTeam();
// });
// $('#leave-project').addEventListener('click', async () => {
//   if (!confirm('離開這個專案？之後要再被邀請才能打開。')) return;
//   await authJson(`api/projects/${encodeURIComponent(projectId)}/team/me`, { method: 'DELETE' });
//   location.href = 'studio.html#my-projects';
// });
// $('#make-share').addEventListener('click', async () => {
//   if (teamData?.share && !confirm('換一個新連結？舊連結會立刻失效。')) return;
//   await authJson(`api/projects/${encodeURIComponent(projectId)}/share`, { method: 'POST' });
//   void loadTeam();
// });
// $('#stop-share').addEventListener('click', async () => {
//   if (!confirm('停用唯讀連結？拿到連結的人就看不到了。')) return;
//   await authJson(`api/projects/${encodeURIComponent(projectId)}/share`, { method: 'DELETE' });
//   void loadTeam();
// });
// $('#copy-share-link').addEventListener('click', async () => {
//   try { await navigator.clipboard.writeText($('#share-link').value); showToast('唯讀連結已複製。'); }
//   catch { $('#share-link').select(); showToast('請按 Ctrl+C 複製。'); }
// });

// // 需求 103: say where I am every 30 seconds; show who else is here, and warn when someone is on the same tab.
// let presenceTimer = 0;
// async function beatPresence() {
//   if (document.hidden || !project) return;
//   const panel = document.querySelector('#workspace-nav [aria-selected="true"]')?.dataset.panel || document.querySelector('[role=tab][aria-selected="true"]')?.dataset.panel || '';
//   try {
//     const { others } = await authJson(`api/projects/${encodeURIComponent(projectId)}/presence`, { method: 'POST', body: { panel } });
//     const box = $('#presence');
//     box.hidden = !others.length;
//     if (!others.length) return;
//     const same = others.filter(other => other.panel === panel);
//     box.textContent = `● ${others.map(other => `${other.name}${other.panel_name ? ` 在「${other.panel_name}」` : ''}`).join('、')}`;
//     box.classList.toggle('is-same', same.length > 0);
//     if (same.length) box.textContent += `　⚠ ${same.map(other => other.name).join('、')} 也在這一頁，同時修改時後存的會覆蓋先存的。`;
//   } catch { /* presence is a hint; never block the page */ }
// }
// function startPresence() {
//   clearInterval(presenceTimer);
//   if (!teamData || teamData.people.length < 2) return;   // alone on the project: nothing to show
//   void beatPresence();
//   presenceTimer = setInterval(beatPresence, 30000);
// }
// document.addEventListener('visibilitychange', () => { if (!document.hidden && teamData?.people.length > 1) void beatPresence(); });
// 【停用結束】團隊、唯讀分享、在線狀態

// A viewer can look at everything but change nothing.
// 【說明】只能檢視的隊友：把輸入框和按鈕鎖住。後端也會擋，這裡只是讓畫面一致（團隊功能已停用）。
function applyReadOnly() {
  const viewer = myRole() === 'viewer';
  document.body.classList.toggle('is-viewer', viewer);
  if (myRole() !== 'owner') {
    $('#info-form')?.closest('details')?.setAttribute('hidden', '');   // renaming and publishing stay with the owner
  }
  if (!viewer) return;
  const lock = root => root.querySelectorAll('input, textarea, select, button').forEach(control => {
    if (control.closest('#project-nav, #board-toolbar .board-filters, [data-view-ok], .feedback-link-row, #panel-team, dialog#revision-dialog')) return;
    if (control.matches('[data-board-view], [role=tab], #filter-query, [id^="filter-"], #open-revisions, #print-gdd, #print-rulebook, #export-word')) return;
    control.disabled = true;
  });
  lock($('#main') || document.body);
  new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => { if (node.nodeType === 1) lock(node.parentElement || node); })))
    .observe($('#main') || document.body, { childList: true, subtree: true });
  setStatus('你在這個專案只能檢視：可以看所有內容，但不能修改。');
}

// 【停用】團隊
// async function startTeam() {
//   await loadTeam();
//   void loadTeamActivity();
//   applyReadOnly();
//   startPresence();
// }
// 【停用結束】團隊
