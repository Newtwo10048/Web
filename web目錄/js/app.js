// 【說明】app.js：卡牌與牌組頁（index.html）。在專案工作區裡，它是用 iframe 嵌進來的。
// 流程：loadWorks() 讀取資料 → 存進 state → render() 畫出來；每次修改後再讀一次、再畫一次。
// 看的順序：apiJson → loadWorks → render → renderDecks → cardForm（卡牌表單）→ saveDeckCards（儲存牌組）。
﻿'use strict';
// $ 是找元素的簡寫。
const $ = s => document.querySelector(s);
// esc：把 < > & 等符號換掉。內容要放進 innerHTML 之前一定要用，否則卡名裡的程式碼會被執行（XSS）。
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// 產生不重複的編號。
const uid = () => crypto.randomUUID();
try{localStorage.removeItem('playground-v1');}catch{}
// 從後端讀來的資料都放在這裡，畫面依照它來畫。
const state={cards:[],decks:[],boards:[]};
const PAGES=[/* 【停用】靈感畫布 'canvas', */'decks'];
// 從網址的 # 決定要顯示哪一頁，現在只剩卡牌與牌組。
const pageFromHash=()=>PAGES.includes(location.hash.slice(1))?location.hash.slice(1):'decks';  // 原本預設是 'canvas'
// Works belong to projects (the old games A/B/C are gone): filter is 'all', 'none' (no project) or a project id.
// index.html?project=ID opens one project's works, e.g. from the project workspace's sidebar.
// 目前的狀態：頁面、專案篩選、搜尋文字等。
let page='decks',filter=new URLSearchParams(location.search).get('project')||'all',query='',boardId=null,selected=null,linkFrom=null,remoteSearch=null,searchGeneration=0;
let projects=[];  // the member's own projects (api/member/projects), newest first
let auth={status:'unknown',csrfToken:''},dataLoaded=false,loadError='',canvasTimers=new Map(),canvasSaves=new Map();
let rootCategories=[],rootError='',rootDetailState=null,rootDetailGeneration=0;
// index.html?new=canvas: a visitor pressed 「＋ 新建畫布」, logged in and came back; open that form once.
let pendingCreate=new URLSearchParams(location.search).get('new');
let pendingCard=new URLSearchParams(location.search).get('card');
// index.html?embed=1&project=ID: the tool runs inside the project workspace (project.html), without the
// toolbox's own header, sidebar and project cards. Signed-in members who open the toolbox by itself go to
// the design studio instead (index.html?view=all keeps the toolbox, e.g. for works outside any project).
// 是不是嵌在專案工作區裡（網址有 embed=1）。
const EMBED=new URLSearchParams(location.search).get('embed')==='1';
const STANDALONE_VIEW=new URLSearchParams(location.search).has('view');
// Canvas geometry. Nodes keep the API's fields (x, y, text, type): their height follows the text, and the
// board grows to hold them (the API takes positions up to 10000), so nothing is cut off or stacked.
const NODE_W=150,NODE_H=105,NODE_GAP=16,BOARD_W=690,BOARD_H=430,BOARD_LIMIT=10000,MAX_NODES=200;
const nodeSizes=new Map();   // node id → {w,h} as drawn on screen
let deletedNodes=[];          // what 「復原」 and Ctrl+Z bring back: {boardId,node,index,edges}
// Signed-in members see their own works; other people's public examples are one switch away.
let showPublicWorks=false,deckDraft=null;  // deckDraft: {deckId,cards} quantities typed but not saved yet
const GENRE_NAMES={card:'卡牌遊戲',board:'桌上遊戲',video:'電子遊戲'};
const STAGE_NAMES={idea:'探索',prototype:'原型迭代',playtest:'原型迭代',production:'發佈準備中',done:'已發佈'};  // same words as js/phases.js
const CARD_TYPES=['角色','法術','道具','事件','資源','地點'];  // suggestions: any short type can be typed
const ATTRIBUTE_PRESETS=['攻擊','生命','稀有度','陣營','關鍵字'];
const MAX_ATTRIBUTES=12;
let toastTimer;
// toast('已刪除…',{action:()=>…}) adds a 「復原」 button and stays a little longer.
// 【說明】下方的短訊息，可以附「復原」按鈕。
function toast(message,{action=null,label='復原'}={}){
 const box=$('#toast');box.replaceChildren(document.createTextNode(message));
 if(action){const button=document.createElement('button');button.type='button';button.className='toast-action';button.textContent=label;button.onclick=()=>{hideToast();action();};box.append(button);}
 box.classList.toggle('has-action',Boolean(action));box.classList.add('show');
 clearTimeout(toastTimer);toastTimer=setTimeout(hideToast,action?8000:2600);
}
// 【說明】收起訊息。
function hideToast(){$('#toast').classList.remove('show','has-action');}
// 【說明】送請求給後端。這個檔案沒有使用 api.js，所以自己寫一份，做的事情一樣。
// 改資料（不是 GET）要先登入，並帶上 X-CSRF-Token。
async function apiJson(path,{method='GET',body}={}){
 const headers={Accept:'application/json'};
 if(body){headers['Content-Type']='application/json';}
 if(method!=='GET'){
  if(auth.status!=='signed-in'||!auth.csrfToken)throw new Error('請先登入，才能儲存或修改作品。');
  headers['X-CSRF-Token']=auth.csrfToken;
 }
 let response;
 try{
  response=await fetch(path,{method,credentials:'same-origin',headers,...(body?{body:JSON.stringify(body)}:{})});
 }catch{throw new Error('網路連線失敗，請檢查連線後再試。');}
 let data;
 try{data=await response.json();}catch{throw new Error('伺服器回傳的資料格式有誤。');}
 // 狀態碼不是 2xx 就丟出錯誤，讓呼叫的地方用 catch 處理。
 if(!response.ok){const error=new Error(typeof data?.detail==='string'?data.detail:`伺服器回應 HTTP ${response.status}。`);error.status=response.status;throw error;}
 return data;
}
// 【說明】確認登入狀態，再讀取全部作品和我的專案，最後畫出來。
async function loadWorks(){
 dataLoaded=false;loadError='';
 try{
  const session=await fetch('api/auth/me',{credentials:'same-origin',headers:{Accept:'application/json'}});
  if(session.ok){
   const user=await session.json();
   auth={status:'signed-in',csrfToken:user.csrf_token||''};
  }else if(session.status===401){
   auth={status:'anonymous',csrfToken:''};
  }else{
   auth={status:'error',csrfToken:''};
  }
  // 兩個請求同時送出，都回來才繼續。
  const [data,mine]=await Promise.all([apiJson('api/works'),
   auth.status==='signed-in'?apiJson('api/member/projects').catch(()=>({items:[]})):Promise.resolve({items:[]})]);
  if(!Array.isArray(data?.items))throw new Error('作品資料格式有誤。');
  projects=Array.isArray(mine?.items)?mine.items:[];
  if(auth.status==='signed-in'&&!EMBED&&!STANDALONE_VIEW&&!pendingCreate&&!new URLSearchParams(location.search).has('project')){location.replace('studio.html#my-projects');return;}
  if(filter!=='all'&&filter!=='none'&&!projects.some(project=>project.id===filter)){filter='all';syncAddress();}
  // 後端一次給全部作品，依 kind 分成三堆。
  state.boards=data.items.filter(item=>item.kind==='canvas');
  state.cards=data.items.filter(item=>item.kind==='card');
  state.decks=data.items.filter(item=>item.kind==='deck');
  if(!state.boards.some(board=>board.id===boardId))boardId=state.boards[0]?.id||null;
 }catch(error){loadError=error.message;}
 dataLoaded=true;
 render();
 openPendingCreate();
 if(pendingCard){
  const card=state.cards.find(item=>item.id===pendingCard&&item.project_id===filter);
  pendingCard=null;
  if(card&&canEdit(card))cardForm(card.id);
  else if(!card)toast('找不到這張卡牌。');
 }
}
// 【說明】網址有 ?new= 時（例如剛登入回來），直接打開建立表單。
function openPendingCreate(){
 if(!pendingCreate)return;
 const kind=pendingCreate;pendingCreate=null;
 history.replaceState(null,'',location.pathname+location.hash);
 if(auth.status!=='signed-in')return;
 if(kind==='decks')deckForm();/* 【停用】靈感畫布 else if(kind==='canvas')boardForm(); */
}
// 【說明】只有自己的作品可以編輯。這裡只決定按鈕要不要顯示，真正的檢查在後端。
function canEdit(work){return auth.status==='signed-in'&&work?.is_owner===true;}
// Visitors may press 「＋ 新建畫布」 too: it goes to the login and comes back here with the form open.
// 【說明】要登入才能做的事先呼叫它；沒登入就前往登入頁。
function requireLogin(){
 if(auth.status==='signed-in')return true;
 if(auth.status==='anonymous'){(EMBED?top:window).location.assign(`studio.html?next=${encodeURIComponent(`index.html?new=${page}#${page}`)}#auth`);return false;}
 toast(auth.status==='unknown'?'正在確認登入狀態，請稍候再試。':'目前無法確認登入狀態，請重新整理頁面。');return false;
}
// 【說明】改完資料後重新讀取。
async function refreshWorks(){await loadWorks();}
// 【停用】靈感畫布：自動儲存
// function scheduleCanvasSave(board,delay=350){
//  clearTimeout(canvasTimers.get(board.id));
//  canvasTimers.set(board.id,setTimeout(async()=>{
//   canvasTimers.delete(board.id);
//   const previous=canvasSaves.get(board.id)||Promise.resolve();
//   const pending=previous.catch(()=>{}).then(async()=>{
//    if(board.saveConflict)return;
//    const saved=await apiJson(`api/works/${encodeURIComponent(board.id)}/canvas`,{
//     method:'PUT',body:{nodes:board.nodes,edges:board.edges,updated_at:board.updated_at}
//    });
//    // Editor handlers close over node objects; preserve those references after the save.
//    board.updated_at=saved.updated_at;
//   });
//   canvasSaves.set(board.id,pending);
//   pending.catch(error=>{
//    if(error.status===409)board.saveConflict=true;
//    toast(`畫布儲存失敗：${error.message}`);
//   });
//  },delay));
// }
// 【停用結束】靈感畫布：自動儲存
// 【說明】用專案編號找名稱。
const projectName=id=>projects.find(project=>project.id===id)?.name||'';
// 【說明】這件作品屬於哪個專案，沒有就是 none。
const scopeOf=work=>work.project_id||'none';
// Visitors see every public example; members see their own works in the chosen project (and, with the
// switch, other people's public examples too).
// 【說明】這件作品在不在目前選的專案裡。
function inScope(item){
 if(auth.status!=='signed-in')return true;
 if(!item.is_owner)return showPublicWorks;
 return filter==='all'||scopeOf(item)===filter;
}
// 【說明】同時符合專案篩選和搜尋文字，才顯示。
function matches(item){
 const words=[item.name,item.type,item.effect,...(item.nodes||[]).map(node=>node.text),...(item.keywords||[]),...(item.attributes||[]).map(attribute=>`${attribute.name} ${attribute.value}`)];
 return inScope(item)&&(!query||words.filter(Boolean).join(' ').toLowerCase().includes(query));
}
// 【說明】作品上的專案名稱標籤。
function workTag(work){
 if(!work.is_owner)return '<span class="tag work-tag is-example">公開範例</span>';
 const name=projectName(work.project_id);
 return `<span class="tag work-tag${name?'':' is-loose'}">${name?esc(name):'未分類'}</span>`;
}
// 【說明】公開或私人的文字。
function visibility(work){return work.is_owner||auth.status!=='signed-in'?(work.is_public?'公開':'私人'):'別人的公開範例';}
// The chosen project lives in the address (?project=ID), so a reload or a shared link keeps it.
// 【說明】把目前選的專案寫進網址，重新整理後還在同一個專案。
function syncAddress(){
 const url=new URL(location.href);
 if(filter==='all')url.searchParams.delete('project');else url.searchParams.set('project',filter);
 history.replaceState(null,'',url.pathname+url.search+url.hash);
}
// 【說明】切換要看的專案。
function setFilter(next){filter=next;selected=null;linkFrom=null;syncAddress();render();}
// After creating or moving a work, show the project it went to (unless every work is on screen anyway).
// 【說明】剛儲存的作品如果不在目前的篩選裡，就切換過去，才看得到它。
function revealScope(work){const scope=scopeOf(work);if(filter!=='all'&&filter!==scope){filter=scope;syncAddress();}}
// 【說明】新增作品時預設放進哪個專案。
function defaultProject(){return filter==='none'?'':filter!=='all'?filter:projects[0]?.id||'';}
// 【說明】表單裡「所屬專案」的下拉選單。
function projectField(value=defaultProject()){
 const options=projects.map(project=>`<option value="${esc(project.id)}" ${project.id===value?'selected':''}>${esc(project.name)}</option>`).join('');
 return `<label for="project">所屬專案</label><select id="project" name="project_id"><option value="" ${value?'':'selected'}>不屬於任何專案</option>${options}</select>${projects.length?'':'<p class="form-note">還沒有專案？<a href="studio.html#my-projects">到工作室建立</a>後，作品就能放進專案。</p>'}`;
}
// 【說明】沒有內容時顯示的文字。
function empty(text='還沒有符合條件的內容，試試其他分類或搜尋文字。'){return `<div class="empty">${text}</div>`;}
// 【說明】打開對話框，html 是裡面的內容。
function openModal(title,html){$('#modal-title').textContent=title;$('#modal-body').innerHTML=html;if(!$('#modal').open)$('#modal').showModal();}
// 【說明】牌組的張數改了但還沒儲存嗎？
function deckDraftDirty(){const deck=deckDraft&&state.decks.find(item=>item.id===deckDraft.deckId);return Boolean(deck)&&!sameCards(deckDraft.cards,deck.cards);}
// 【說明】比較兩份牌組內容是否相同。
function sameCards(a,b){const keys=new Set([...Object.keys(a),...Object.keys(b)]);return [...keys].every(key=>(a[key]||0)===(b[key]||0));}
// Closing the deck editor with typed quantities that are not saved asks first.
// 【說明】關閉對話框；有還沒儲存的張數會先問。
function closeModal(force=false){
 if(!force&&deckDraftDirty()&&!confirm('牌組卡牌的數量還沒儲存，確定要關閉嗎？'))return false;
 deckDraft=null;$('#modal').close();return true;
}
// 【說明】切換頁面。
function navigate(next){page=PAGES.includes(next)?next:'decks';location.hash=page;render();}
// 只有登入者看得到「我的專案」卡片；訪客不顯示公開內容。
// 【說明】上方的專案選擇區，登入才顯示。
function renderRootNavigation(){
 const member=auth.status==='signed-in';
 $('#dashboardCards').closest('.overview-block').hidden=!member;
 if(member)renderProjectCards();
}
// 【停用】公開專案分類（studio.html#overview 仍保留 /api/root）
// function renderRootNavigation(){
//  const navigation=$('#rootNavigation'),status=$('#rootNavigationStatus');
//  // Members get their own projects in the cards above the tools; visitors get the public categories.
//  const cards=auth.status==='anonymous'||auth.status==='error'?$('#dashboardCards'):document.createElement('div');
//  if(auth.status==='signed-in')renderProjectCards();
//  else if(auth.status==='unknown'){$('#dashboardCards').textContent='正在載入…';$('#dashboardCards').setAttribute('aria-busy','true');}
//  else{$('#overviewTitle').textContent='公開專案分類';$('#manageProjects').hidden=true;}
//  navigation.replaceChildren();cards.replaceChildren();
//  if(rootError){
//   status.textContent=`分類載入失敗：${rootError}`;
//   cards.textContent=`分類載入失敗：${rootError}`;
//   cards.setAttribute('aria-busy','false');
//   return;
//  }
//  if(!rootCategories.length){
//   status.textContent='正在載入公開分類…';
//   cards.textContent='正在載入公開專案分類…';
//   cards.setAttribute('aria-busy','true');
//   return;
//  }
//  cards.setAttribute('aria-busy','false');
//  status.textContent='選擇分類，檢視公開專案';
//  rootCategories.forEach(category=>{
//   const navButton=document.createElement('button');
//   navButton.type='button';navButton.className='nav-item root-nav-item';
//   navButton.dataset.rootCategory=category.cid;
//   navButton.setAttribute('aria-pressed',String(rootDetailState?.cid===category.cid));
//   const name=document.createElement('span');name.textContent=category.name;
//   const count=document.createElement('small');count.textContent=String(category.n);
//   navButton.append(name,count);navigation.append(navButton);

//   const card=document.createElement('button');
//   card.type='button';card.className='dashboard-card';
//   card.dataset.rootCategory=category.cid;
//   card.setAttribute('aria-pressed',String(rootDetailState?.cid===category.cid));
//   const title=document.createElement('strong');title.textContent=category.name;
//   const amount=document.createElement('span');amount.textContent=String(category.n);
//   card.append(title,amount);cards.append(card);
//  });
// }
// 我的專案: one card per project with its canvas, card and deck counts; a card picks the project.
// 【說明】畫出每個專案的選擇卡片，並顯示各有幾張卡、幾副牌。
function renderProjectCards(){
 const cards=$('#dashboardCards');
 $('#overviewTitle').textContent='我的專案';$('#manageProjects').hidden=false;
 cards.replaceChildren();cards.setAttribute('aria-busy',String(!dataLoaded));
 if(!dataLoaded){cards.textContent='正在載入你的專案…';return;}
 const mine=[...state.boards,...state.cards,...state.decks].filter(work=>work.is_owner);
 const card=(scope,title,detail)=>{
  const list=mine.filter(work=>scope==='all'||scopeOf(work)===scope);
  const button=document.createElement('button');
  button.type='button';button.className='dashboard-card project-pick';button.dataset.projectFilter=scope;
  button.setAttribute('aria-pressed',String(filter===scope));
  const name=document.createElement('strong');name.textContent=title;
  const meta=document.createElement('small');meta.textContent=detail;
  const counts=document.createElement('span');counts.className='project-counts';
  counts.textContent=`${/* 【停用】靈感畫布 `畫布 ${list.filter(work=>work.kind==='canvas').length} · ` */''}卡牌 ${list.filter(work=>work.kind==='card').length} · 牌組 ${list.filter(work=>work.kind==='deck').length}`;
  button.append(name,meta,counts);
  return button;
 };
 cards.append(card('all','全部作品',`${projects.length} 個專案`),
  ...projects.map(project=>card(project.id,project.name,`${GENRE_NAMES[project.genre]||project.genre} · ${STAGE_NAMES[project.stage]||project.stage}`)));
 if(mine.some(work=>!work.project_id))cards.append(card('none','未分類','不屬於任何專案的作品'));
 if(!projects.length){
  const link=document.createElement('a');link.className='dashboard-card project-new';link.href='studio.html#my-projects';
  link.textContent='＋ 到工作室建立第一個專案';cards.append(link);
 }
}
// 【說明】更新篩選旁邊的文字和開關。
function renderScope(){
 const member=auth.status==='signed-in';
 $('#scopeLabel').textContent='';  // 【停用】公開範例的說明
 const examples=member?[...state.boards,...state.cards,...state.decks].filter(item=>!item.is_owner).length:0;
 $('#publicToggle').hidden=true;
 $('#show-public').checked=showPublicWorks;
 $('#publicCount').textContent=examples?`（${examples} 件）`:'';
}
// 【說明】公開專案分類的表格（分類已停用，通常不會顯示）。
function renderRootDetail(){
 const section=$('#rootDetail');
 section.hidden=!rootDetailState;
 if(!rootDetailState)return;
 $('#rootDetailTitle').textContent=rootDetailState.name;
 $('#rootDetailStatus').textContent=rootDetailState.status;
 const container=$('#rootDetailContent');
 container.replaceChildren();
 if(!rootDetailState.items)return;
 if(!rootDetailState.items.length)return;
 const labels={name:'專案名稱',genre:'類型',stage:'進度',updated_at:'最後更新'};
 const values={genre:{card:'卡牌遊戲',board:'桌上遊戲',video:'電子遊戲'},stage:STAGE_NAMES};
 const columns=Object.keys(rootDetailState.items[0]).slice(0,4);
 const table=document.createElement('table');
 const head=document.createElement('thead'),headerRow=document.createElement('tr');
 columns.forEach(column=>{
  const cell=document.createElement('th');cell.scope='col';cell.textContent=labels[column]||column;headerRow.append(cell);
 });
 head.append(headerRow);table.append(head);
 const body=document.createElement('tbody');
 rootDetailState.items.forEach(item=>{
  const row=document.createElement('tr');
  columns.forEach(column=>{
   const cell=document.createElement('td'),value=item[column];
   cell.textContent=column==='updated_at'&&value?new Date(value).toLocaleString()
    :values[column]?.[value]||String(value??'—');
   row.append(cell);
  });
  body.append(row);
 });
 table.append(body);container.append(table);
}
// 【停用】公開專案分類的載入
// async function loadRootCategory(category){
//  const current=++rootDetailGeneration;
//  rootDetailState={cid:category.cid,name:category.name,status:'正在載入公開專案…'};
//  renderRootNavigation();renderRootDetail();
//  try{
//   const data=await apiJson(`api/root/co/${encodeURIComponent(category.cid)}`);
//   if(current!==rootDetailGeneration)return;
//   if(!Array.isArray(data?.items)||data.items.some(item=>!item||typeof item!=='object'||Array.isArray(item))){
//    throw new Error('分類資料格式有誤。');
//   }
//   rootDetailState.items=data.items;
//   rootDetailState.status=data.items.length?`${data.items.length} 個公開專案`:'此分類還沒有專案。';
//  }catch(error){
//   if(current!==rootDetailGeneration)return;
//   rootDetailState.status=error.message;
//  }
//  renderRootNavigation();renderRootDetail();
// }
// async function loadRootCategories(){
//  rootError='';renderRootNavigation();
//  try{
//   const data=await apiJson('api/root');
//   if(!Array.isArray(data?.items)||data.items.some(item=>!item||!Number.isInteger(item.cid)||typeof item.name!=='string'||!Number.isFinite(item.n))){
//    throw new Error('公開分類資料格式有誤。');
//   }
//   rootCategories=data.items;
//  }catch(error){rootError=error.message;}
//  renderRootNavigation();
// }
// 【說明】重畫整個頁面。資料或篩選改變後都呼叫它。
function render(){
 const info={decks:['卡牌與牌組','＋ 新建牌組'],/* 【停用】 canvas:['靈感畫布','＋ 新建畫布'] */}[page];
 $('#breadcrumb').textContent=info[0];$('#section-title').textContent=info[0];$('#create-button').textContent=info[1];
 document.querySelectorAll('[data-global-destination]').forEach(b=>{b.classList.toggle('active',b.dataset.page===page);b.setAttribute('aria-current',b.dataset.page===page?'page':'false');});
 renderRootNavigation();renderRootDetail();renderScope();
 renderDecks();// 【停用】靈感畫布：原本是 if(page==='decks')renderDecks();else renderCanvas();
 renderSearchResults();
}
// 【說明】按 Enter 搜尋後的結果清單。
function renderSearchResults(){
 if(!remoteSearch)return;
 const section=document.createElement('section');
 section.className='search-results';
 const heading=document.createElement('h3');
 heading.textContent=`作品搜尋：${remoteSearch.query}`;
 const status=document.createElement('p');
 status.setAttribute('role','status');
 status.textContent=remoteSearch.status;
 section.append(heading,status);
 if(remoteSearch.items){
  const list=document.createElement('ul');
  remoteSearch.items.forEach(project=>{
   const item=document.createElement('li');
   const name=document.createElement('strong');
   name.textContent=project.name;
   const detail=document.createElement('span');
   const kinds={canvas:'靈感畫布',card:'卡牌',deck:'牌組'};
   detail.textContent=`${kinds[project.kind]||project.kind} · ${project.is_owner?(projectName(project.project_id)||'未分類'):'公開範例'} · ${project.is_public?'公開':'私人'}`;
   item.append(name,document.createTextNode(' — '),detail);
   list.append(item);
  });
  section.append(list);
 }
 $('#content').append(section);
}
// 【說明】清除搜尋。
function clearSearch(){query='';$('#search').value='';remoteSearch=null;searchGeneration++;}
// 【說明】按 Enter 搜尋：向後端讀取作品，再用文字比對。
async function searchData(){
 const term=$('#search').value.trim().toLocaleLowerCase();
 const current=++searchGeneration;
 if(!term){
  remoteSearch={query:'',status:'請先輸入搜尋關鍵字。'};
  render();
  return;
 }
 remoteSearch={query:term,status:'正在搜尋公開專案…'};
 render();
 try{
  const response=await fetch('api/works',{credentials:'same-origin',headers:{Accept:'application/json'}});
  if(!response.ok)throw new Error(`搜尋失敗（HTTP ${response.status}）。`);
  const data=await response.json();
  if(!Array.isArray(data?.items))throw new Error('搜尋資料格式有誤。');
  // 等待時又搜尋了別的字，舊結果就不用了。
  if(current!==searchGeneration)return;
  const kinds={canvas:'靈感畫布',card:'卡牌',deck:'牌組'};
  const items=data.items.filter(work=>{
   const nodeText=(work.nodes||[]).map(node=>node.text).join(' ');
   return `${work.name||''} ${kinds[work.kind]||work.kind||''} ${work.type||''} ${work.effect||''} ${nodeText}`
    .toLocaleLowerCase().includes(term);
  });
  remoteSearch={query:term,items,status:items.length?`找到 ${items.length} 項可檢視作品。`:'沒有找到符合條件的作品。'};
 }catch(error){
  if(current!==searchGeneration)return;
  const message=error instanceof TypeError?'網路連線失敗，請檢查連線後再試。'
   :error instanceof SyntaxError?'伺服器回傳的 JSON 格式有誤。':error.message;
  remoteSearch={query:term,status:message};
 }
 if(current===searchGeneration)render();
}
// 【說明】公開狀態的選單（已停用）。
function privacyField(work){return `<label>公開狀態<select name="is_public"><option value="false" ${work?.is_public?'':'selected'}>私人（只有作者可檢視）</option><option value="true" ${work?.is_public?'selected':''}>公開（所有人可檢視）</option></select></label>`;}
// 【說明】畫出牌組和卡牌清單。先處理未登入、載入中、載入失敗三種情況。
function renderDecks(){
 $('#create-button').hidden=auth.status==='anonymous';
 if(auth.status==='anonymous'){$('#content').innerHTML=empty('登入後就能建立和查看自己的卡牌與牌組。<br><button type="button" class="primary" id="login-to-start">登入</button>');$('#login-to-start').onclick=()=>requireLogin();return;}
 if(!dataLoaded){$('#content').innerHTML=empty('正在從伺服器載入作品…');return;}
 if(loadError){$('#content').innerHTML=empty(`載入失敗：${esc(loadError)}`);return;}
 const member=auth.status==='signed-in';
 const decks=state.decks.filter(matches),cards=state.cards.filter(matches);
 const where=filter!=='all'&&filter!=='none'?`「${esc(projectName(filter))}」`:'你';
 const attributes=card=>(card.attributes||[]).length?`<p class="card-attrs">${card.attributes.map(item=>`<span class="attr-chip">${esc(item.name)}${item.value?` ${esc(item.value)}`:''}</span>`).join('')}</p>`:'';
 $('#content').innerHTML=`<div class="deck-grid">${decks.map(d=>`<article class="deck-tile"><div class="deck-cover"><span>✧</span><span>♧</span><span>◈</span></div><div class="deck-info">${workTag(d)}<h3>${esc(d.name)}</h3><p>${Object.values(d.cards).reduce((a,b)=>a+b,0)} 張卡牌 · ${Object.keys(d.cards).length} 種搭配 · ${visibility(d)}</p>${canEdit(d)?`<button class="outline" data-deck="${esc(d.id)}">編輯牌組 →</button>`:''}</div></article>`).join('')||empty(member?`${where}還沒有牌組。按「＋ 新建牌組」開始。`:'目前沒有可檢視的牌組。')}</div><div class="subheading"><h3>卡牌收藏 <span class="muted">${cards.length} CARDS</span></h3>${member?'<button class="outline" id="add-card">＋ 新增卡牌</button>':''}</div>${cardToolbar(cards,member)}${cardCollection(sortCards(cards.filter(c=>(!cardTypeFilter||c.type===cardTypeFilter)&&hasCardKeyword(c))),member,where,attributes)}`;
 $('#add-card')?.addEventListener('click',()=>cardForm());
 bindCardCollection();
}
let openDeck=null;  // the deck in the editor, as it was when the editor opened
// 【說明】以下四個是牌組編輯器的小工具：找出打開中的牌組、取得最新內容、把草稿還原、把張數限制在 0 到 99。
const findDeck=()=>state.decks.find(deck=>deck.id===openDeck?.id);
// 【說明】這副牌組的最新內容；重新讀取後找不到，就用打開時的那份。
const latestDeck=()=>findDeck()||openDeck;
// 【說明】草稿還原成已儲存的張數。
const resetDeckDraft=()=>{deckDraft={deckId:openDeck.id,cards:{...latestDeck().cards}};};
// 【說明】把輸入變成 0 到 99 的整數。
const clampDeckQty=value=>Math.max(0,Math.min(99,Math.trunc(Number(value))||0));
const showOtherCards=false;  // 【停用】其他專案的卡：原本是 let，the deck editor's 「也顯示其他專案的卡…」 switch
// 【說明】更新牌組的總張數、是否尚未儲存，以及統計圖。
function deckSummary(){
 if(!deckDraft||!$('#deck-summary'))return;
 const values=Object.values(deckDraft.cards).filter(Boolean),dirty=deckDraftDirty();
 $('#deck-summary').textContent=`共 ${values.reduce((a,b)=>a+b,0)} 張 · ${values.length} 種${dirty?' · 尚未儲存':''}`;
 $('#deck-summary').classList.toggle('is-dirty',dirty);
 $('#deck-save').disabled=!dirty;$('#deck-reset').disabled=!dirty;
 const box=$('#deck-stats-box');if(box){box.innerHTML=deckStatsHtml(deckDraft.cards);bindDeckStats(deckDraft.cards);}
}
// 【說明】改變一張卡的張數。只改前端的草稿，按「儲存」才送到後端。
function setDeckQty(cardId,value){
 const count=clampDeckQty(value);
 if(count)deckDraft.cards[cardId]=count;else delete deckDraft.cards[cardId];
 const input=$(`#deck-cards [data-qty="${CSS.escape(cardId)}"]`);
 if(input&&Number(input.value)!==count)input.value=String(count);
 input?.closest('.card-row')?.classList.toggle('in-deck',count>0);
 deckSummary();
}
// 【說明】牌組編輯器裡的一列卡牌。
function deckCardRow(card){const qty=deckDraft.cards[card.id]||0;return `<div class="card-row${qty?' in-deck':''}"><span class="card-glyph">${esc(card.symbol)}</span><div><strong>${esc(card.name)}</strong><small>${esc(card.type)} · 費用 ${card.cost} · ${canEdit(card)?esc(projectName(card.project_id)||'未分類'):'別人的公開卡'}</small></div><div class="row-actions qty-control"><button type="button" class="icon-button" data-step="${esc(card.id)}" data-delta="-1" aria-label="減少 ${esc(card.name)}">−</button><input class="qty-input" type="number" min="0" max="99" step="1" inputmode="numeric" data-qty="${esc(card.id)}" value="${qty}" aria-label="${esc(card.name)} 的張數"><button type="button" class="icon-button" data-step="${esc(card.id)}" data-delta="1" aria-label="增加 ${esc(card.name)}">＋</button></div></div>`;}
// 【說明】畫出可以放進牌組的卡牌：自己的、同一個專案的。
function drawDeckCards(){
 const deck=latestDeck();
 // Your own cards in the deck's project come first (all your cards when the deck has no project);
 // cards of your other projects and other people's public cards wait behind the switch.
 const pool=state.cards.filter(card=>card.is_public||canEdit(card));
 const mine=pool.filter(card=>(canEdit(card)&&(!deck.project_id||card.project_id===deck.project_id))||deckDraft.cards[card.id]||deck.cards[card.id]);
 const others=pool.length-mine.length,shown=showOtherCards?pool:mine;
 // 【停用】牌組：其他專案的卡
 // $('#deck-public-count').textContent=others?`（${others} 張）`:'';
 // $('#deck-show-public').disabled=!others&&!showOtherCards;
 $('#deck-cards').innerHTML=shown.map(deckCardRow).join('')
  ||empty(others?'這個專案還沒有卡牌，先新增卡牌。':'先新增卡牌，再放進牌組。');
 deckSummary();
}
// 【說明】儲存牌組：把整份清單和版本時間 PUT 到 api/works/編號/deck。
async function saveDeckCards(){
 const deck=findDeck();
 if(!deck||!deckDraftDirty())return;
 const entries=Object.entries(deckDraft.cards).filter(([,quantity])=>quantity>0);
 if(entries.length>100)return toast('一副牌組最多放 100 種卡牌。');
 const button=$('#deck-save');button.disabled=true;button.textContent='儲存中…';
 try{
  await apiJson(`api/works/${encodeURIComponent(deck.id)}/deck`,{method:'PUT',body:{cards:entries.map(([card_id,quantity])=>({card_id,quantity})),updated_at:deck.updated_at}});
  const total=entries.reduce((sum,[,quantity])=>sum+quantity,0);
  deckDraft=null;await refreshWorks();
  if(!$('#modal').open||!$('#deck-cards'))return;
  resetDeckDraft();drawDeckCards();
  toast(`牌組卡牌已儲存：共 ${total} 張。`);
 }catch(error){
  // 409：別的分頁先改過。載入新版本，但保留你剛輸入的張數。
  if(error.status===409){await refreshWorks();toast('牌組剛在其他分頁更新過，已載入最新版本；你輸入的張數還在，請再按一次儲存。');}
  else toast(`牌組卡牌儲存失敗：${error.message}`);
 }finally{if($('#deck-save')){$('#deck-save').textContent='儲存牌組卡牌';deckSummary();}}
}
// 【說明】刪除牌組。
async function deleteDeck(id){
 if(!confirm('確定刪除這個牌組？'))return;
 try{await apiJson(`api/works/${encodeURIComponent(id)}`,{method:'DELETE'});closeModal(true);await refreshWorks();toast('牌組已刪除。');}catch(error){toast(`刪除失敗：${error.message}`);}
}
// Quantities change on screen only; 「儲存牌組卡牌」 sends them in one request.
// 【說明】打開牌組時，裝上 ＋、−、輸入張數、儲存、還原等事件。
function setupDeckCards(d){
 openDeck=d;
 if(deckDraft?.deckId!==d.id)deckDraft={deckId:d.id,cards:{...d.cards}};
 // showOtherCards=false;  // 【停用】牌組：其他專案的卡
 drawDeckCards();
 // 【停用】牌組版本與比較、列印與 CSV
 // void deckVersions(latestDeck(),latestDeck().cards);
 // const deckCards=()=>Object.entries(latestDeck().cards).flatMap(([id,quantity])=>{const card=state.cards.find(item=>item.id===id);return card?Array(quantity).fill(card):[];});
 // $('#deck-print').onclick=()=>printCards(deckCards(),latestDeck().name);
 // $('#deck-csv').onclick=()=>{const deck=latestDeck(),list=Object.keys(deck.cards).map(id=>state.cards.find(card=>card.id===id)).filter(Boolean);download(`${deck.name}.csv`,cardsCsv(list,deck.cards),'text/csv;charset=utf-8');toast('已匯出牌組卡表。');};
 // 【停用結束】牌組版本與比較、列印與 CSV
 const box=$('#deck-cards');
 // 【停用】牌組：其他專案的卡
 // $('#deck-show-public').onchange=event=>{showOtherCards=event.target.checked;drawDeckCards();};
 box.onclick=event=>{const button=event.target.closest('[data-step]');if(button)setDeckQty(button.dataset.step,(deckDraft.cards[button.dataset.step]||0)+Number(button.dataset.delta));};
 box.oninput=event=>{const input=event.target.closest('[data-qty]');if(input&&input.value!=='')setDeckQty(input.dataset.qty,input.value);};
 box.addEventListener('change',event=>{const input=event.target.closest('[data-qty]');if(input)setDeckQty(input.dataset.qty,input.value);});
 box.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.matches('[data-qty]')){event.preventDefault();setDeckQty(event.target.dataset.qty,event.target.value);void saveDeckCards();}});
 $('#deck-save').onclick=()=>void saveDeckCards();
 $('#deck-reset').onclick=()=>{resetDeckDraft();drawDeckCards();};
 $('#delete-deck').onclick=()=>void deleteDeck(d.id);
}
// 【說明】牌組表單。有 id 是編輯，沒有是新增。
function deckForm(id){
 if(!requireLogin())return;
 const d=state.decks.find(deck=>deck.id===id);
 if(id&&!canEdit(d))return toast('只有作品作者可以編輯此牌組。');
 openModal(d?'編輯牌組':'建立你的新牌組',`<form id="deck-form"><label for="name">牌組名稱</label><input id="name" name="name" required maxlength="60" value="${esc(d?.name||'')}">${projectField(d?d.project_id||'':undefined)}${/* 【停用】牌組公開狀態（後端 work_api.py 也要恢復） privacyField(d) */''}<button class="primary">${d?'儲存牌組設定':'建立牌組'}</button></form>${d?`<div class="subheading"><h3>牌組卡牌</h3><button class="danger" id="delete-deck">刪除牌組</button></div>${/* 【停用】說明、其他專案的卡 `<p class="deck-hint">直接輸入張數，或按 − ＋ 調整；改完按一次「儲存牌組卡牌」。</p><label class="public-toggle"><input type="checkbox" id="deck-show-public"> 也顯示其他專案的卡和別人的公開卡<span id="deck-public-count"></span></label>` */''}<div id="deck-cards"></div><div class="deck-save-bar"><p id="deck-summary" role="status"></p><div class="deck-save-actions"><button type="button" class="outline" id="deck-reset" disabled>還原</button><button type="button" class="primary" id="deck-save" disabled>儲存牌組卡牌</button></div></div><details class="deck-section" open><summary>牌組統計</summary><div id="deck-stats-box"></div></details>${/* 【停用】牌組版本、列印、CSV `<details class="deck-section"><summary>版本與比較</summary><div id="deck-versions"></div></details><div class="deck-exports"><button type="button" class="outline" id="deck-print">列印這副牌（print-and-play）</button><button type="button" class="outline" id="deck-csv">卡表 CSV（給 Screentop、Tabletop Simulator 的卡表工具）</button></div>` */''}`:''}`);
 // 送出表單：d 存在就 PATCH 修改，否則 POST 新增。
 $('#deck-form').onsubmit=async e=>{
  e.preventDefault();const values=Object.fromEntries(new FormData(e.target));const body={name:values.name.trim(),project_id:values.project_id||''/* 【停用】牌組公開狀態 ,is_public:values.is_public==='true' */};
  try{
   const saved=d?await apiJson(`api/works/${encodeURIComponent(d.id)}`,{method:'PATCH',body})
    :await apiJson('api/works',{method:'POST',body:{...body,kind:'deck'}});
   revealScope(saved);await refreshWorks();deckForm(saved.id);toast('牌組已儲存。');
  }catch(error){toast(`牌組儲存失敗：${error.message}`);}
 };
 if(d)setupDeckCards(d);
}

// ── Cards: views, table mode, sorting, CSV, batch edits, print-and-play (需求 74–78, 85–88) ──────────
// 卡牌清單的顯示方式、排序、篩選、已勾選的卡。
let cardView='list',cardSort='name',cardTypeFilter='',cardKeyword='',chosenCards=new Set();
try{cardView=localStorage.getItem('playground-card-view')||'list';}catch{}
// 【說明】有卡圖就顯示圖片，沒有就顯示符號。
const cardImage=card=>card.image_url?`<img class="card-art" alt="" src="${esc(card.image_url)}" loading="lazy">`:`<span class="card-art is-empty" aria-hidden="true">${esc(card.symbol)}</span>`;
// 【說明】排序。[...cards] 先複製一份，不會動到原本的順序。
function sortCards(cards){
 const by={name:(a,b)=>a.name.localeCompare(b.name,'zh-Hant'),cost:(a,b)=>a.cost-b.cost||a.name.localeCompare(b.name,'zh-Hant'),type:(a,b)=>a.type.localeCompare(b.type,'zh-Hant')||a.cost-b.cost,'cost-desc':(a,b)=>b.cost-a.cost};
 return [...cards].sort(by[cardSort]||by.name);
}
// 【說明】有沒有符合目前選的關鍵字。
const hasCardKeyword=card=>!cardKeyword||(card.keywords||[]).includes(cardKeyword);
// 【說明】卡牌上方的工具列：檢視方式、排序、篩選、更多動作。
function cardToolbar(cards,member){
 const types=[...new Set(state.cards.filter(matches).map(card=>card.type))].sort();
 const keywords=new Map();cards.forEach(card=>(card.keywords||[]).forEach(word=>keywords.set(word,(keywords.get(word)||0)+1)));
 if(cardKeyword&&!keywords.has(cardKeyword))cardKeyword='';  // 換專案後沒有這個關鍵字就取消
 return `<div class="card-toolbar"><div class="segmented" role="group" aria-label="檢視方式">${[['list','清單'],['table','表格'],['faces','卡面']].map(([value,label])=>`<button type="button" data-card-view="${value}" aria-pressed="${cardView===value}">${label}</button>`).join('')}</div><label>排序<select id="card-sort">${[['name','名稱'],['cost','費用（低→高）'],['cost-desc','費用（高→低）'],['type','類型']].map(([value,label])=>`<option value="${value}" ${cardSort===value?'selected':''}>${label}</option>`).join('')}</select></label><label>類型<select id="card-type-filter"><option value="">全部</option>${types.map(type=>`<option ${type===cardTypeFilter?'selected':''}>${esc(type)}</option>`).join('')}</select></label><details class="card-more"><summary>更多</summary><div>${member?'<button type="button" data-card-tool="import">匯入 CSV</button>':''}<button type="button" data-card-tool="export">匯出 CSV</button><button type="button" data-card-tool="print">列印（print-and-play）</button>${member?'<button type="button" data-card-tool="select-all">全選我的卡</button>':''}</div></details>${chosenCards.size?`<span class="batch-bar">已選 ${chosenCards.size} 張 <button type="button" class="outline" data-card-tool="batch">批次修改</button><button type="button" class="outline" data-card-tool="duplicate">複製</button><button type="button" class="danger" data-card-tool="delete">刪除</button><button type="button" class="link-button" data-card-tool="clear">取消選取</button></span>`:''}</div>${keywords.size?`<p class="keyword-index"><span>關鍵字：</span>${[...keywords].sort((a,b)=>b[1]-a[1]).map(([word,count])=>`<button type="button" class="chip-button" aria-pressed="${word===cardKeyword}" data-keyword="${esc(word)}">${esc(word)} <small>${count}</small></button>`).join('')}</p>`:''}`;
}
// 【說明】依照選的檢視方式，產生表格、卡面或清單的 HTML。
function cardCollection(cards,member,where,attributes){
 if(!cards.length)return `<div class="card-list">${empty(member?`${where}還沒有卡牌。按「＋ 新增卡牌」開始，或從「更多」匯入 CSV。`:'目前沒有可檢視的卡牌。')}</div>`;
 const pick=card=>canEdit(card)?`<input type="checkbox" class="card-pick" data-pick-card="${esc(card.id)}" ${chosenCards.has(card.id)?'checked':''} aria-label="選取 ${esc(card.name)}">`:'';
 const keywordChips=card=>(card.keywords||[]).length?`<p class="card-keywords">${card.keywords.map(word=>`<span class="keyword-chip">${esc(word)}</span>`).join('')}</p>`:'';
 const relationText=card=>(card.relations||[]).map(item=>{const other=state.cards.find(c=>c.id===item.card_id);return other?`<span class="relation-chip ${item.kind}">${item.kind==='combo'?'組合技':'互斥'}：${esc(other.name)}</span>`:'';}).join('');
 if(cardView==='table'){
  const mine=cards.filter(canEdit);
  return `<p class="table-hint">直接修改，離開欄位就會儲存；在最後一列按 Enter 新增下一張。別人的公開卡不會出現在表格裡。</p><div class="card-table-wrap"><table class="card-table"><thead><tr><th>名稱</th><th>類型</th><th>費用</th><th>效果</th><th>關鍵字（用、分隔）</th></tr></thead><tbody>${mine.map(card=>`<tr data-row-card="${esc(card.id)}"><td><input data-field="name" maxlength="60" value="${esc(card.name)}" aria-label="名稱"></td><td><input data-field="card_type" maxlength="20" list="card-type-list" value="${esc(card.type)}" aria-label="類型"></td><td><input data-field="cost" type="number" min="0" max="99" value="${card.cost}" aria-label="費用"></td><td><textarea data-field="effect" maxlength="500" rows="1" aria-label="效果">${esc(card.effect||'')}</textarea></td><td><input data-field="keywords" value="${esc((card.keywords||[]).join('、'))}" aria-label="關鍵字"></td></tr>`).join('')}${member?'<tr class="new-row"><td><input data-new="name" maxlength="60" placeholder="新卡名稱，按 Enter 新增" aria-label="新卡名稱"></td><td><input data-new="card_type" maxlength="20" list="card-type-list" value="角色" aria-label="新卡類型"></td><td><input data-new="cost" type="number" min="0" max="99" value="1" aria-label="新卡費用"></td><td><textarea data-new="effect" maxlength="500" rows="1" aria-label="新卡效果"></textarea></td><td><input data-new="keywords" aria-label="新卡關鍵字"></td></tr>':''}</tbody></table><datalist id="card-type-list">${CARD_TYPES.map(type=>`<option value="${type}"></option>`).join('')}</datalist></div>`;
 }
 if(cardView==='faces')return `<div class="card-faces">${cards.map(card=>`<article class="card-face"><header>${pick(card)}<strong>${esc(card.name)}</strong><span class="face-cost" aria-label="費用 ${card.cost}">${card.cost}</span></header>${cardImage(card)}<p class="face-type">${esc(card.type)}${(card.keywords||[]).length?` · ${esc(card.keywords.join('、'))}`:''}</p><p class="face-effect">${esc(card.effect||'')}</p>${(card.attributes||[]).length?`<footer>${card.attributes.map(item=>`<span>${esc(item.name)} ${esc(item.value)}</span>`).join('')}</footer>`:''}${canEdit(card)?`<button class="outline face-edit" data-card="${esc(card.id)}">編輯</button>`:''}</article>`).join('')}</div>`;
 return `<div class="card-list">${cards.map(c=>`<div class="card-row">${pick(c)}${c.image_url?`<img class="card-thumb" alt="" src="${esc(c.image_url)}" loading="lazy">`:`<span class="card-glyph">${esc(c.symbol)}</span>`}<div class="card-main"><strong>${esc(c.name)}</strong><small>${esc(c.type)} · 費用 ${c.cost} · ${visibility(c)}</small>${c.effect?`<p class="card-effect">${esc(c.effect)}</p>`:''}${attributes(c)}${keywordChips(c)}${relationText(c)?`<p class="card-relations">${relationText(c)}</p>`:''}</div><div class="row-actions">${workTag(c)}${canEdit(c)?`<button class="outline" data-card="${esc(c.id)}">編輯</button>`:''}</div></div>`).join('')}</div>`;
}
// 【說明】把「攻擊、火焰」拆成陣列，去掉重複，最多 10 個。
const splitWords=text=>[...new Set(String(text).split(/[、,，;；\s]+/).map(word=>word.trim().slice(0,20)).filter(Boolean))].slice(0,10);
// 【說明】清單畫好後裝上事件。HTML 重畫後舊的事件會消失，所以每次都要重裝。
function bindCardCollection(){
 $('#card-sort')?.addEventListener('change',event=>{cardSort=event.target.value;render();});
 $('#card-type-filter')?.addEventListener('change',event=>{cardTypeFilter=event.target.value;render();});
 document.querySelectorAll('[data-card-view]').forEach(button=>button.onclick=()=>{cardView=button.dataset.cardView;try{localStorage.setItem('playground-card-view',cardView);}catch{}render();});
 document.querySelectorAll('[data-keyword]').forEach(button=>button.onclick=()=>{cardKeyword=cardKeyword===button.dataset.keyword?'':button.dataset.keyword;render();});  // 再按一次取消篩選
 document.querySelectorAll('[data-pick-card]').forEach(box=>box.onchange=()=>{if(box.checked)chosenCards.add(box.dataset.pickCard);else chosenCards.delete(box.dataset.pickCard);render();});
 document.querySelectorAll('[data-card-tool]').forEach(button=>button.onclick=()=>{button.closest('details')?.removeAttribute('open');cardTool(button.dataset.cardTool);});
 // Table mode: each changed cell is saved when you leave it; Enter on the new row makes the card.
 const table=$('.card-table');if(!table)return;
 // 表格檢視：改完一格離開時，就直接 PATCH 那個欄位。
 table.addEventListener('change',async event=>{
  const cell=event.target.closest('[data-field]');if(!cell)return;
  const id=cell.closest('[data-row-card]').dataset.rowCard,field=cell.dataset.field;
  let value=cell.value.trim();
  if(field==='cost')value=Math.max(0,Math.min(99,Math.trunc(Number(value))||0));
  if(field==='keywords')value=splitWords(value);
  if(field==='name'&&!value){toast('卡牌名稱不能空白。');return render();}
  try{await apiJson(`api/works/${encodeURIComponent(id)}`,{method:'PATCH',body:{[field]:value}});const card=state.cards.find(item=>item.id===id);if(card){if(field==='card_type')card.type=value;else card[field]=value;}cell.classList.add('is-saved');setTimeout(()=>cell.classList.remove('is-saved'),900);}
  catch(error){toast(`儲存失敗：${error.message}`);}
 });
 // 在最後一列按 Enter，就新增一張卡。
 table.addEventListener('keydown',async event=>{
  if(event.key!=='Enter'||event.shiftKey||!event.target.closest('.new-row'))return;
  event.preventDefault();
  const row=event.target.closest('.new-row'),value=name=>row.querySelector(`[data-new="${name}"]`).value.trim();
  if(!value('name'))return toast('先輸入卡牌名稱。');
  try{
   await apiJson('api/works',{method:'POST',body:{kind:'card',name:value('name'),card_type:value('card_type')||'角色',cost:Math.max(0,Math.min(99,Math.trunc(Number(value('cost')))||0)),effect:value('effect'),keywords:splitWords(value('keywords')),project_id:defaultProject()}});
   await refreshWorks();$('.new-row [data-new="name"]')?.focus();
  }catch(error){toast(`新增失敗：${error.message}`);}
 });
 table.querySelectorAll('textarea').forEach(area=>{const grow=()=>{area.style.height='auto';area.style.height=`${area.scrollHeight}px`;};grow();area.addEventListener('input',grow);});
}
// 【說明】內容有逗號、引號或換行時，用引號包起來，才不會被當成下一格。
function csvCell(value){const text=String(value??'');return /[",\n\r]/.test(text)?`"${text.replace(/"/g,'""')}"`:text;}
// 【說明】解析 CSV。一個字一個字讀，因為引號裡面的逗號不算分隔。
function parseCsv(text){
 const rows=[];let row=[],cell='',quoted=false;
 for(let i=0;i<text.length;i++){
  const char=text[i];
  if(quoted){if(char==='"'){if(text[i+1]==='"'){cell+='"';i++;}else quoted=false;}else cell+=char;}
  else if(char==='"')quoted=true;
  else if(char===','){row.push(cell);cell='';}
  else if(char==='\n'||char==='\r'){if(char==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';}
  else cell+=char;
 }
 if(cell||row.length){row.push(cell);rows.push(row);}
 return rows.filter(item=>item.some(value=>value.trim()));
}
const CSV_HEAD=['名稱','類型','費用','效果','關鍵字','屬性'];
// 【說明】用程式產生檔案並下載。
function download(name,text,type){const url=URL.createObjectURL(new Blob([text],{type}));const anchor=document.createElement('a');anchor.href=url;anchor.download=name;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
// 【說明】把卡牌變成 CSV 文字。開頭的 \ufeff 讓 Excel 正確顯示中文。
function cardsCsv(cards,quantities){
 // 每個屬性自己一欄：不同遊戲的參數（售價、分數…）不用改程式。
 const extra=[...new Set(cards.flatMap(card=>(card.attributes||[]).map(item=>item.name)))];
 const head=[...(quantities?['數量']:[]),...CSV_HEAD.filter(name=>name!=='屬性'),...extra];
 const valueOf=(card,name)=>(card.attributes||[]).filter(item=>item.name===name).map(item=>item.value).join('；');
 return '\ufeff'+[head,...cards.map(card=>[...(quantities?[quantities[card.id]||0]:[]),card.name,card.type,card.cost,card.effect||'',(card.keywords||[]).join('、'),...extra.map(name=>valueOf(card,name))])].map(row=>row.map(csvCell).join(',')).join('\r\n');
}
// 需求 87: A4 pages, 3 × 3 cards of 63 × 88 mm with crop marks; a page of backs follows each page of fronts.
// 【說明】開新視窗，每頁排 9 張卡，然後列印。
function printCards(cards,title,{backs=true}={}){
 if(!cards.length)return toast('沒有可以列印的卡牌。');
 const win=open('','_blank');if(!win)return toast('瀏覽器擋住了新視窗，請允許後再試。');
 const face=card=>`<div class="pc"><header><b>${esc(card.name)}</b><i>${card.cost}</i></header>${card.image_url?`<img src="${new URL(card.image_url,location.href)}" alt="">`:`<div class="sym">${esc(card.symbol)}</div>`}<p class="t">${esc(card.type)}${(card.keywords||[]).length?' · '+esc(card.keywords.join('、')):''}</p><p class="e">${esc(card.effect||'')}</p>${(card.attributes||[]).length?`<footer>${card.attributes.map(item=>`${esc(item.name)} ${esc(item.value)}`).join(' · ')}</footer>`:''}</div>`;
 const pages=[];for(let i=0;i<cards.length;i+=9)pages.push(cards.slice(i,i+9));
 const back=`<div class="pc back"><div>${esc(title)}</div></div>`;
 win.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(title)} — 列印卡牌</title><style>@page{size:A4;margin:10mm}body{margin:0;font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#222}.sheet{display:grid;grid-template-columns:repeat(3,63mm);grid-auto-rows:88mm;gap:0;justify-content:center;page-break-after:always;padding-top:4mm}.sheet.backs{direction:rtl}.pc{direction:ltr;position:relative;box-sizing:border-box;border:.2mm dashed #999;padding:3mm;display:flex;flex-direction:column;gap:1.5mm;overflow:hidden;font-size:8pt}.pc::before,.pc::after{content:"";position:absolute;width:3mm;height:3mm;border:solid #000;border-width:0}.pc::before{top:-.1mm;left:-.1mm;border-top-width:.2mm;border-left-width:.2mm}.pc::after{bottom:-.1mm;right:-.1mm;border-bottom-width:.2mm;border-right-width:.2mm}.pc header{display:flex;justify-content:space-between;font-size:10pt}.pc i{font-style:normal;border:.3mm solid #222;border-radius:50%;width:6mm;height:6mm;display:grid;place-items:center}.pc img{width:100%;height:32mm;object-fit:cover}.sym{height:32mm;display:grid;place-items:center;font-size:28pt;background:#f1ecf8}.t{margin:0;color:#555}.e{margin:0;white-space:pre-wrap;flex:1}.pc footer{font-size:7pt;color:#444}.back{background:#4a3d7a;color:#fff;display:grid;place-items:center;font-size:12pt;text-align:center}.note{font:10pt sans-serif;text-align:center;margin:2mm}@media screen{body{background:#eee}.sheet{background:#fff;width:210mm;margin:8mm auto;min-height:277mm}}</style></head><body><p class="note">${esc(title)}：${cards.length} 張。列印時選 A4、實際大小（100%）；背面頁要雙面列印（長邊翻轉）。</p>${pages.map(page=>`<section class="sheet">${page.map(face).join('')}</section>${backs?`<section class="sheet backs">${page.map(()=>back).join('')}</section>`:''}`).join('')}</body></html>`);
 win.document.close();setTimeout(()=>{try{win.focus();win.print();}catch{}},700);
}
// 【說明】「更多」選單的動作：匯出、列印、全選、匯入、批次修改、刪除、複製。
async function cardTool(tool){
 const visible=sortCards(state.cards.filter(matches).filter(c=>(!cardTypeFilter||c.type===cardTypeFilter)&&hasCardKeyword(c)));
 if(tool==='export'){download(`${filter!=='all'&&filter!=='none'?projectName(filter):'卡牌'}.csv`,cardsCsv(visible),'text/csv;charset=utf-8');toast(`已匯出 ${visible.length} 張卡牌。`);}
 else if(tool==='print')printCards(visible,filter!=='all'&&filter!=='none'?projectName(filter):'我的卡牌');
 else if(tool==='select-all'){visible.filter(canEdit).forEach(card=>chosenCards.add(card.id));render();}
 else if(tool==='clear'){chosenCards.clear();render();}
 else if(tool==='import')importCardsForm();
 else if(tool==='batch')batchForm();
 else if(tool==='delete'){
  const ids=[...chosenCards].filter(id=>state.cards.some(card=>card.id===id&&canEdit(card)));
  if(!ids.length)return toast('先勾選要刪除的卡牌。');
  if(!confirm(`確定刪除 ${ids.length} 張卡牌？牌組中的份數也會移除，刪除後無法復原。`))return;
  let done=0;
  try{for(const id of ids){await apiJson(`api/works/${encodeURIComponent(id)}`,{method:'DELETE'});chosenCards.delete(id);done++;}toast(`已刪除 ${done} 張卡牌。`);}
  catch(error){toast(`刪到第 ${done} 張後失敗：${error.message}`);}
  await refreshWorks();
 }
 else if(tool==='duplicate'){
  const cards=state.cards.filter(card=>chosenCards.has(card.id));
  try{for(const card of cards)await apiJson('api/works',{method:'POST',body:{kind:'card',name:`${card.name}（副本）`.slice(0,60),project_id:card.project_id||'',cost:card.cost,card_type:card.type,symbol:card.symbol,effect:card.effect||'',attributes:card.attributes||[],keywords:card.keywords||[],image:card.image||''}});chosenCards.clear();await refreshWorks();toast(`已複製 ${cards.length} 張卡牌。`);}
  catch(error){toast(`複製失敗：${error.message}`);await refreshWorks();}
 }
}
// 【說明】匯入 CSV：先預覽會新增幾張，確認後才送出。
function importCardsForm(){
 if(!requireLogin())return;
 openModal('匯入卡牌（CSV）',`<form id="import-form"><div class="modal-note"><p>建議格式（第一列是欄位名稱，只有「名稱」必填）：</p><p><code>${CSV_HEAD.filter(name=>name!=='屬性').join(',')},攻擊,稀有度</code></p><ul><li>關鍵字用「、」或「|」分隔。</li><li>後面的欄位自由命名，會變成卡牌屬性（最多 12 個，每格 40 字）。</li><li>檔案請存成 CSV UTF-8。匯入一律新增，不會覆蓋舊卡。</li></ul><button type="button" class="outline" id="import-template">下載範本</button></div><label for="import-file">CSV 檔案</label><input id="import-file" type="file" accept=".csv,text/csv"><label for="import-text">或直接貼上</label><textarea id="import-text" rows="6" placeholder="名稱,類型,費用,效果&#10;星火法師,角色,3,對一名對手造成 2 點傷害"></textarea>${projectField()}<p id="import-preview" role="status"></p><button class="primary">匯入</button></form>`);
 $('#import-template').onclick=()=>download('卡牌匯入範本.csv','\ufeff'+[[...CSV_HEAD.filter(name=>name!=='屬性'),'攻擊','稀有度'],['星火法師','角色',3,'對一名對手造成 2 點傷害','法術、火焰',2,'稀有'],['木盾','道具',1,'抵擋一次攻擊','防禦',0,'普通']].map(row=>row.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
 let rows=[];
 const preview=()=>{const text=$('#import-text').value;const table=parseCsv(text.replace(/^\ufeff/,''));if(!table.length){rows=[];$('#import-preview').textContent='';return;}
  const head=table[0].map(cell=>cell.trim()),col=name=>head.indexOf(name);
  if(col('名稱')<0){rows=[];$('#import-preview').textContent='第一列要有「名稱」欄位。';return;}
  const extra=head.filter(name=>name&&![...CSV_HEAD,'數量'].includes(name)),skipped=new Set();
  rows=table.slice(1).filter(row=>(row[col('名稱')]||'').trim()).map(row=>{const get=name=>col(name)<0?'':(row[col(name)]||'').trim();return{name:get('名稱').slice(0,60),card_type:(get('類型')||'角色').slice(0,20),cost:Math.max(0,Math.min(99,Math.trunc(Number(get('費用')))||0)),effect:get('效果').slice(0,500),keywords:splitWords(get('關鍵字').replace(/[|｜]/g,'、')),attributes:[...get('屬性').split(/[；;]/).map(item=>item.trim()).filter(Boolean).map(item=>{const [name,...value]=item.split(/[:：]/);return{name:name.trim().slice(0,20),value:value.join(':').trim().slice(0,40)};}).filter(item=>item.name),...
   extra.map(name=>({name:name.slice(0,20),value:get(name).replace(/\s+/g,' ')})).filter(item=>{if(item.value.length>40||/^[\[{]/.test(item.value)){skipped.add(item.name);return false;}return item.value!=='';})].filter((item,index)=>{if(index>=MAX_ATTRIBUTES)skipped.add(item.name);return index<MAX_ATTRIBUTES;})};});
  $('#import-preview').textContent=rows.length?`會新增 ${rows.length} 張卡牌${rows.length>200?'（一次最多 200 張，只會匯入前 200 張）':''}。${skipped.size?`不會匯入的欄位（太長、程式用資料或超過 12 個屬性）：${[...skipped].join('、')}。`:''}`:'沒有找到卡牌。';};
 $('#import-text').oninput=preview;
 $('#import-file').onchange=async event=>{const file=event.target.files[0];if(!file)return;if(file.size>1024*1024)return toast('CSV 檔案最多 1 MB。');$('#import-text').value=await file.text();preview();};
 $('#import-form').onsubmit=async event=>{
  event.preventDefault();preview();if(!rows.length)return toast('沒有可以匯入的卡牌。');
  try{const result=await apiJson('api/works/cards/import',{method:'POST',body:{project_id:String(new FormData(event.currentTarget).get('project_id')||''),cards:rows.slice(0,200)}});closeModal();await refreshWorks();toast(`已匯入 ${result.items.length} 張卡牌。`);}
  catch(error){toast(`匯入失敗：${error.message}`);}
 };
}
// 【說明】一次修改勾選的卡牌。
function batchForm(){
 const ids=[...chosenCards].filter(id=>state.cards.some(card=>card.id===id&&canEdit(card)));
 if(!ids.length)return toast('先勾選要修改的卡牌。');
 openModal(`批次修改 ${ids.length} 張卡牌`,`<form id="batch-form"><label for="batch-cost">費用增減（例如 1 或 -1）</label><input id="batch-cost" name="cost_delta" type="number" min="-20" max="20" value="0"><label for="batch-type">改成這個類型（留空不改）</label><input id="batch-type" name="card_type" maxlength="20" list="card-type-list"><datalist id="card-type-list">${CARD_TYPES.map(type=>`<option value="${type}"></option>`).join('')}</datalist><label for="batch-keyword">加上關鍵字（留空不加）</label><input id="batch-keyword" name="add_keyword" maxlength="20"><label for="batch-reason">修改原因（會記在每張卡的修改紀錄）</label><input id="batch-reason" name="reason" maxlength="120" placeholder="例如：第 3 輪試玩後整體太弱"><button class="primary">套用到 ${ids.length} 張卡</button></form>`);
 $('#batch-form').onsubmit=async event=>{
  event.preventDefault();const data=Object.fromEntries(new FormData(event.currentTarget));
  const body={ids,cost_delta:Math.trunc(Number(data.cost_delta))||0,reason:data.reason.trim()};
  if(data.card_type.trim())body.card_type=data.card_type.trim();if(data.add_keyword.trim())body.add_keyword=data.add_keyword.trim();
  if(!body.cost_delta&&!body.card_type&&!body.add_keyword)return toast('至少要改一樣東西。');
  try{await apiJson('api/works/cards/batch',{method:'POST',body});closeModal();chosenCards.clear();await refreshWorks();toast(`已修改 ${ids.length} 張卡牌。`);}
  catch(error){toast(`批次修改失敗：${error.message}`);}
 };
}
// 需求 80–82: what a deck is made of, the chance to draw a card, and how two versions differ.
// 【停用】抽牌機率
// function choose(n,k){if(k<0||k>n)return 0;let result=1;for(let i=1;i<=k;i++)result=result*(n-k+i)/i;return result;}
// function chanceAtLeastOne(total,copies,hand){return total<=0||hand<=0?0:1-choose(total-copies,hand)/choose(total,hand);}
// 【停用結束】抽牌機率
// 【說明】牌組統計：費用分布、各類型張數、平均費用。
function deckStatsHtml(cards){
 const entries=Object.entries(cards).map(([id,quantity])=>({card:state.cards.find(card=>card.id===id),quantity})).filter(item=>item.card&&item.quantity>0);
 const total=entries.reduce((sum,item)=>sum+item.quantity,0);
 if(!total)return '<p class="deck-hint">牌組裡還沒有卡。</p>';
 const curve=new Map();entries.forEach(({card,quantity})=>{const key=Math.min(card.cost,7);curve.set(key,(curve.get(key)||0)+quantity);});
 const types=new Map();entries.forEach(({card,quantity})=>types.set(card.type,(types.get(card.type)||0)+quantity));
 const max=Math.max(...curve.values());
 const average=(entries.reduce((sum,{card,quantity})=>sum+card.cost*quantity,0)/total).toFixed(1);
 let limit=0;try{limit=Number(localStorage.getItem(`playground-deck-limit-${deckDraft?.deckId}`))||0;}catch{}
 const exclusive=entries.flatMap(({card})=>(card.relations||[]).filter(item=>item.kind==='exclusive'&&cards[item.card_id]).map(item=>`${card.name} ✕ ${state.cards.find(other=>other.id===item.card_id)?.name||''}`));
 return `<div class="deck-stats"><div><h4>費用曲線 <small>平均 ${average}</small></h4><div class="cost-curve">${[0,1,2,3,4,5,6,7].map(cost=>`<div title="費用 ${cost}${cost===7?'+':''}：${curve.get(cost)||0} 張"><span style="--size:${Math.round((curve.get(cost)||0)/max*100)}%"></span><small>${curve.get(cost)||''}</small><b>${cost}${cost===7?'+':''}</b></div>`).join('')}</div></div><div><h4>類型比例</h4><ul class="type-share">${[...types].sort((a,b)=>b[1]-a[1]).map(([type,count])=>`<li><span>${esc(type)}</span><span class="share-bar"><i style="--size:${Math.round(count/total*100)}%"></i></span><span>${count} 張 · ${Math.round(count/total*100)}%</span></li>`).join('')}</ul></div><div><h4>張數上限</h4><label class="inline-field">上限 <input type="number" id="deck-limit" min="0" max="999" value="${limit||''}" placeholder="例如 40"></label><p class="${limit&&total>limit?'is-over':''}">${limit?(total>limit?`超過上限 ${total-limit} 張`:`還可以放 ${limit-total} 張`):'沒有設定上限'}</p>${exclusive.length?`<p class="is-over">互斥的卡同時在牌組裡：${exclusive.map(esc).join('、')}</p>`:''}</div>${/* 【停用】抽牌機率 `<div class="draw-odds"><h4>抽牌機率</h4><label class="inline-field">起手 <input type="number" id="hand-size" min="1" max="30" value="5"> 張時，抽到</label><select id="odds-card">${entries.map(({card,quantity})=>`<option value="${esc(card.id)}">${esc(card.name)}（${quantity} 張）</option>`).join('')}</select><p id="odds-result" role="status"></p><button type="button" class="outline" id="simulate">模擬抽 100 次起手</button><p id="simulate-result" role="status"></p></div>` */''}</div>`;
}
// 【說明】牌組上限改變時，記住並重算統計。
function bindDeckStats(cards){
 // 【停用】抽牌機率
 // const total=Object.values(cards).reduce((sum,value)=>sum+value,0);
 // const update=()=>{const id=$('#odds-card')?.value,hand=Math.max(1,Math.min(30,Number($('#hand-size')?.value)||5));if(!id)return;const chance=chanceAtLeastOne(total,cards[id]||0,Math.min(hand,total));$('#odds-result').textContent=`至少抽到 1 張的機率：${(chance*100).toFixed(1)}%（共 ${total} 張）`;};
 // $('#odds-card')?.addEventListener('change',update);$('#hand-size')?.addEventListener('input',update);update();
 // 【停用結束】抽牌機率
 $('#deck-limit')?.addEventListener('change',event=>{try{localStorage.setItem(`playground-deck-limit-${deckDraft?.deckId}`,String(Math.max(0,Number(event.target.value)||0)));}catch{}$('#deck-stats-box').innerHTML=deckStatsHtml(cards);bindDeckStats(cards);});
 // 【停用】抽牌機率
 // $('#simulate')?.addEventListener('click',()=>{
 //  const pile=Object.entries(cards).flatMap(([id,quantity])=>Array(quantity).fill(id)),hand=Math.max(1,Math.min(30,Number($('#hand-size').value)||5)),target=$('#odds-card').value;
 //  let hits=0;for(let round=0;round<100;round++){const copy=[...pile];for(let i=copy.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[copy[i],copy[j]]=[copy[j],copy[i]];}if(copy.slice(0,hand).includes(target))hits++;}
 //  $('#simulate-result').textContent=`100 次裡有 ${hits} 次起手抽到。`;
 // });
 // 【停用結束】抽牌機率
}
// 【停用】牌組版本與比較：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// async function deckVersions(deck,cards){
//  const box=$('#deck-versions');if(!box)return;
//  try{
//   const versions=(await apiJson(`api/works/${encodeURIComponent(deck.id)}/versions`)).items;
//   box.innerHTML=`<div class="version-bar"><input id="version-name" maxlength="40" placeholder="版本名稱，例如 v0.2" aria-label="版本名稱"><button type="button" class="outline" id="save-version">把已儲存的牌組存成版本</button></div>${versions.length?`<label>和目前比較<select id="compare-version">${versions.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}（${esc(new Date(item.created_at).toLocaleDateString('zh-TW'))}）</option>`).join('')}</select></label><div id="version-diff"></div>`:'<p class="deck-hint">還沒有存過版本。</p>'}`;
//   const diff=()=>{const version=versions.find(item=>item.id===$('#compare-version')?.value);if(!version)return;const ids=new Set([...Object.keys(version.cards),...Object.keys(cards)]);
//    const rows=[...ids].map(id=>{const before=version.cards[id]?.quantity||0,after=cards[id]||0,name=state.cards.find(card=>card.id===id)?.name||version.cards[id]?.name||'（已刪除的卡）';return{name,before,after};}).filter(row=>row.before!==row.after);
//    $('#version-diff').innerHTML=rows.length?`<ul class="version-diff">${rows.map(row=>`<li class="${row.after>row.before?'is-up':'is-down'}">${esc(row.name)}：${row.before} → ${row.after}</li>`).join('')}</ul>`:'<p class="deck-hint">和這個版本一樣。</p>';};
//   $('#compare-version')?.addEventListener('change',diff);diff();
//   $('#save-version').onclick=async()=>{const name=$('#version-name').value.trim();if(!name)return toast('先輸入版本名稱。');try{await apiJson(`api/works/${encodeURIComponent(deck.id)}/versions`,{method:'POST',body:{name}});toast(`已存成版本「${name}」。`);void deckVersions(deck,cards);}catch(error){toast(`版本儲存失敗：${error.message}`);}};
//  }catch(error){box.textContent=`讀取版本失敗：${error.message}`;}
// }
// 【停用結束】牌組版本與比較
// One attribute row: name (攻擊, 稀有度, …) and value (3, 稀有, …).
// 【說明】屬性欄位的一列。
function attributeRow(item={name:'',value:''}){return `<div class="attr-row"><input name="attr-name" maxlength="20" placeholder="屬性，例如：攻擊" aria-label="屬性名稱" value="${esc(item.name)}"><input name="attr-value" maxlength="40" placeholder="值，例如：3" aria-label="屬性的值" value="${esc(item.value)}"><button type="button" class="icon-button" data-remove-attribute aria-label="移除這個屬性">×</button></div>`;}
// 【說明】卡牌表單。有 id 是編輯，沒有是新增。版面由 card-face.js 的 arrangeCardForm 調整。
function cardForm(id){
 if(!requireLogin())return;
 const card=state.cards.find(item=>item.id===id);
 if(id&&!canEdit(card))return toast('只有作品作者可以編輯此卡牌。');
 openModal(card?'編輯卡牌':'新增卡牌',`<form id="card-form"><label for="name">卡牌名稱</label><input id="name" name="name" required maxlength="60" value="${esc(card?.name||'')}">${projectField(card?card.project_id||'':undefined)}<div class="form-pair"><div><label for="type">卡牌類型</label><input id="type" name="type" list="card-type-list" required maxlength="20" value="${esc(card?.type||'角色')}"><datalist id="card-type-list">${CARD_TYPES.map(type=>`<option value="${type}"></option>`).join('')}</datalist></div><div><label for="cost">使用費用（0–99）</label><input id="cost" name="cost" type="number" min="0" max="99" required value="${card?.cost??1}"></div></div><label for="effect">效果文字</label><textarea id="effect" name="effect" maxlength="500" rows="4" placeholder="例如：所有玩家回復 1 點氧氣。">${esc(card?.effect||'')}</textarea><fieldset class="attr-fieldset"><legend>屬性（選填，最多 ${MAX_ATTRIBUTES} 個）</legend><div id="attr-rows">${(card?.attributes||[]).map(attributeRow).join('')}</div><p class="attr-presets"><span>加入：</span>${ATTRIBUTE_PRESETS.map(name=>`<button type="button" class="chip-button" data-add-attribute="${name}">${name}</button>`).join('')}<button type="button" class="chip-button" data-add-attribute="">＋ 自訂</button></p></fieldset><label for="keywords">關鍵字（用「、」分隔，最多 10 個）</label><input id="keywords" name="keywords" value="${esc((card?.keywords||[]).join('、'))}" placeholder="例如：飛行、夜行"><div class="card-image-field"><span>卡圖</span><div id="card-image-preview">${card?.image_url?`<img alt="" src="${esc(card.image_url)}">`:'<small>還沒有卡圖</small>'}</div>${/* 【停用】素材庫 `<button type="button" class="outline" id="pick-card-image">從專案素材選圖</button>` */''}<button type="button" class="link-button" id="clear-card-image" ${card?.image?'':'hidden'}>拿掉卡圖</button><input type="hidden" name="image" value="${esc(card?.image||'')}"></div>${/* 【停用】卡牌關係 `<fieldset class="attr-fieldset"><legend>和其他卡的關係（組合技、互斥）</legend><div id="relation-rows"></div><button type="button" class="chip-button" id="add-relation">＋ 加一個關係</button></fieldset>` */''}${card?'<label for="reason">修改原因（選填，會記在修改紀錄）</label><input id="reason" name="reason" maxlength="120" placeholder="例如：試玩時太強">':''}${/* 【停用】卡牌公開設定 privacyField(card) */''}<div class="form-actions"><button class="primary">儲存卡牌</button>${card?'':'<button class="outline" data-next>儲存並新增下一張</button>'}${card?'<button type="button" class="danger" id="delete-card">刪除卡牌</button>':''}</div></form>${card?'<details class="card-history"><summary>修改紀錄</summary><div id="card-history">載入中…</div></details>':''}`);
 // 【停用】卡牌關係、從素材庫選圖：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
 // const relationOptions=selectedId=>state.cards.filter(other=>other.id!==card?.id&&canEdit(other)).map(other=>`<option value="${esc(other.id)}" ${other.id===selectedId?'selected':''}>${esc(other.name)}</option>`).join('');
 // function relationRow(item={card_id:'',kind:'combo',note:''}){return `<div class="attr-row relation-row"><select name="rel-kind" aria-label="關係"><option value="combo" ${item.kind==='combo'?'selected':''}>組合技</option><option value="exclusive" ${item.kind==='exclusive'?'selected':''}>互斥</option></select><select name="rel-card" aria-label="另一張卡">${relationOptions(item.card_id)}</select><input name="rel-note" maxlength="60" placeholder="說明（選填）" value="${esc(item.note||'')}" aria-label="說明"><button type="button" class="icon-button" data-remove-attribute aria-label="移除這個關係">×</button></div>`;}
 // $('#relation-rows').innerHTML=(card?.relations||[]).map(relationRow).join('');
 // $('#add-relation').onclick=()=>{if(!relationOptions('')){return toast('先建立其他卡牌，才能設定關係。');}if($('#relation-rows').children.length>=20)return toast('一張卡最多 20 個關係。');$('#relation-rows').insertAdjacentHTML('beforeend',relationRow());};
 // $('#pick-card-image').onclick=async()=>{
 //  const projectId=$('#card-form [name="project_id"]')?.value;
 //  if(!projectId)return toast('先把卡牌放進一個專案，才能從那個專案的素材選圖。');
 //  try{
 //   const files=((await apiJson(`api/projects/${encodeURIComponent(projectId)}/files`)).items||[]).filter(file=>!file.task_id&&String(file.mime).startsWith('image/'));
 //   if(!files.length)return toast('這個專案還沒有圖片。先到專案工作室的「素材庫」上傳。');
 //   const picker=document.createElement('div');picker.className='image-pick';
 //   picker.innerHTML=files.map(file=>`<button type="button" data-pick-image="${esc(file.id)}"><img alt="" src="api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(file.id)}"><span>${esc(file.name)}</span></button>`).join('');
 //   $('#card-image-preview').replaceChildren(picker);
 //   picker.onclick=event=>{const pick=event.target.closest('[data-pick-image]');if(!pick)return;$('#card-form [name="image"]').value=pick.dataset.pickImage;$('#card-image-preview').innerHTML=`<img alt="" src="api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(pick.dataset.pickImage)}">`;$('#clear-card-image').hidden=false;};
 //  }catch(error){toast(`讀取素材失敗：${error.message}`);}
 // };
 // 【停用結束】卡牌關係、從素材庫選圖
 arrangeCardForm({form:$('#card-form'),notify:toast,
  types:[...new Set([...state.cards.filter(item=>canEdit(item)&&item.project_id===$('#card-form [name="project_id"]').value).map(item=>item.type),...CARD_TYPES])].slice(0,10),
  upload:async(projectId,file)=>{const response=await fetch(`api/projects/${encodeURIComponent(projectId)}/files?name=${encodeURIComponent(file.name||'card.jpg')}`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':auth.csrfToken},body:file});const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.detail||result.message||`HTTP ${response.status}`);return result;}});
 // 新增卡牌：帶出同專案其他卡用過的屬性欄位，只要填值；空著的不儲存。
 if(!card){const project=$('#card-form [name="project_id"]');const suggest=()=>{
   const rows=$('#attr-rows');rows.querySelectorAll('.is-suggested').forEach(row=>{if(!row.querySelector('[name="attr-value"]').value.trim())row.remove();});
   const used=new Set([...rows.querySelectorAll('[name="attr-name"]')].map(input=>input.value.trim()));
   const names=project.value?[...new Set(state.cards.filter(item=>canEdit(item)&&item.project_id===project.value).flatMap(item=>(item.attributes||[]).map(attribute=>attribute.name)))].filter(name=>!used.has(name)):[];
   names.slice(0,MAX_ATTRIBUTES-rows.children.length).forEach(name=>{rows.insertAdjacentHTML('beforeend',attributeRow({name,value:''}));rows.lastElementChild.classList.add('is-suggested');});
   if(rows.children.length)$('#card-form .cf-more').open=true;};
  project.addEventListener('change',suggest);suggest();}
 $('#clear-card-image').onclick=()=>{$('#card-form [name="image"]').value='';$('#card-image-preview').innerHTML='<small>還沒有卡圖</small>';$('#clear-card-image').hidden=true;};
 // 編輯時讀取這張卡的修改紀錄。
 if(card)apiJson(`api/works/${encodeURIComponent(card.id)}/history`).then(result=>{const box=$('#card-history');if(!box)return;box.innerHTML=result.items.length?`<ol class="history-list">${result.items.map(item=>`<li><time>${esc(new Date(item.changed_at).toLocaleString('zh-TW'))}</time>${item.reason?`<em>${esc(item.reason)}</em>`:''}<ul>${item.changes.map(change=>`<li>${esc(change.label)}：${esc(change.from||'（空白）')} → ${esc(change.to||'（空白）')}</li>`).join('')}</ul></li>`).join('')}</ol>`:'<p class="deck-hint">還沒有修改過。</p>';}).catch(error=>{const box=$('#card-history');if(box)box.textContent=`讀取失敗：${error.message}`;});
 $('#card-form').addEventListener('click',event=>{
  const add=event.target.closest('[data-add-attribute]'),remove=event.target.closest('[data-remove-attribute]');
  if(remove){remove.closest('.attr-row').remove();return;}
  if(!add)return;
  if($('#attr-rows').children.length>=MAX_ATTRIBUTES)return toast(`一張卡最多 ${MAX_ATTRIBUTES} 個屬性。`);
  $('#attr-rows').insertAdjacentHTML('beforeend',attributeRow({name:add.dataset.addAttribute,value:''}));
  const row=$('#attr-rows').lastElementChild;row.querySelector(add.dataset.addAttribute?'[name="attr-value"]':'[name="attr-name"]').focus();
 });
 // 送出：整理屬性和關鍵字，再 POST 新增或 PATCH 修改，成功後重新讀取。
 $('#card-form').onsubmit=async event=>{
  event.preventDefault();const data=new FormData(event.currentTarget);const addNext=Boolean(event.submitter?.hasAttribute('data-next'));
  const attributes=[...document.querySelectorAll('#attr-rows .attr-row')].map(row=>({name:row.querySelector('[name="attr-name"]').value.trim(),value:row.querySelector('[name="attr-value"]').value.trim(),blank:row.classList.contains('is-suggested')})).filter(item=>item.blank?item.value:item.name||item.value).map(({name,value})=>({name,value}));
  if(attributes.some(item=>!item.name))return toast('每個屬性都要有名稱，例如「攻擊」。');
  // 【停用】卡牌關係
  // const relations=[...document.querySelectorAll('#relation-rows .relation-row')].map(row=>({card_id:row.querySelector('[name="rel-card"]').value,kind:row.querySelector('[name="rel-kind"]').value,note:row.querySelector('[name="rel-note"]').value.trim()})).filter(item=>item.card_id);
  const body={name:String(data.get('name')).trim(),project_id:String(data.get('project_id')||''),cost:Number(data.get('cost')),card_type:String(data.get('type')).trim(),effect:String(data.get('effect')||'').trim(),attributes,keywords:splitWords(data.get('keywords')||''),image:String(data.get('image')||'')/* 【停用】,relations,is_public:data.get('is_public')==='true' */};
  if(card&&String(data.get('reason')||'').trim())body.reason=String(data.get('reason')).trim();
  try{const saved=card?await apiJson(`api/works/${encodeURIComponent(card.id)}`,{method:'PATCH',body}):await apiJson('api/works',{method:'POST',body:{...body,kind:'card'}});closeModal();revealScope(saved);await refreshWorks();toast('卡牌已儲存。');
   if(addNext){cardForm();const project=$('#card-form [name="project_id"]');project.value=body.project_id;project.dispatchEvent(new Event('change'));$('#type').value=body.card_type;$('#type').dispatchEvent(new Event('input'));$('#name').focus();}}
  catch(error){toast(`卡牌儲存失敗：${error.message}`);}
 };
 // 刪除卡牌。
 if(card)$('#delete-card').onclick=async()=>{if(!confirm('確定刪除這張卡牌？牌組中的份數也會移除。'))return;try{await apiJson(`api/works/${encodeURIComponent(card.id)}`,{method:'DELETE'});closeModal();await refreshWorks();toast('卡牌已刪除。');}catch(error){toast(`刪除失敗：${error.message}`);}};
}
// 【停用】靈感畫布（整個編輯器）：恢復時選取這段按 Ctrl+/（後端同名區塊也要恢復）
// function currentBoard(){return state.boards.find(b=>b.id===boardId);}
// // 需求 31: canvases that start with a shape to fill in. Node: [text, x, y, type, category]; edge: [from, to, label].
// const CANVAS_TEMPLATES={
//  blank:{name:'空白畫布',nodes:[],edges:[]},
//  loop:{name:'核心循環',nodes:[['玩家做什麼？（主要動作）',40,60,'idea','mechanic'],['得到什麼？（回饋、獎勵）',300,60,'idea','mechanic'],['變強或變多了什麼？（成長）',300,240,'idea','mechanic'],['為什麼想再玩一輪？',40,240,'idea','question']],edges:[[0,1,'產生'],[1,2,'累積'],[2,3,''],[3,0,'回到']]},
//  characters:{name:'角色關係',nodes:[['主角',260,40,'idea','character'],['夥伴',40,220,'idea','character'],['對手',480,220,'idea','character'],['主角想要什麼？',260,380,'note','question']],edges:[[0,1,'信任'],[2,0,'阻擋'],[0,3,'']]},
//  world:{name:'世界觀',nodes:[['世界的名字與一句話設定',240,30,'idea','world'],['地點',30,210,'idea','world'],['勢力',260,210,'idea','world'],['歷史大事',490,210,'idea','world'],['玩家在這個世界的身分',260,390,'idea','character']],edges:[[0,1,''],[0,2,''],[0,3,''],[2,4,'']]},
//  cards:{name:'卡牌設計',nodes:[['資源（例如：能量、金幣）',40,40,'idea','rule'],['卡牌類型',300,40,'idea','mechanic'],['勝利條件',560,40,'idea','rule'],['一回合的流程',300,230,'idea','rule'],['要試玩驗證的問題',300,410,'note','question']],edges:[[0,1,'支付'],[1,3,''],[3,2,'達成'],[3,4,'']]},
// };
// function boardForm(){
//  if(!requireLogin())return;
//  openModal('開啟一個新想法',`<form id="board-form"><label for="name">畫布名稱</label><input id="name" name="name" required maxlength="60" placeholder="我的遊戲企劃"><label for="board-template">從範本開始</label><select id="board-template" name="template">${Object.entries(CANVAS_TEMPLATES).map(([key,item])=>`<option value="${key}">${item.name}</option>`).join('')}</select>${projectField()}${privacyField()}<button class="primary">建立畫布</button></form>`);
//  $('#board-form').onsubmit=async event=>{
//   event.preventDefault();const data=new FormData(event.currentTarget);
//   try{const board=await apiJson('api/works',{method:'POST',body:{kind:'canvas',name:String(data.get('name')).trim(),project_id:String(data.get('project_id')||''),is_public:data.get('is_public')==='true'}});
//    const template=CANVAS_TEMPLATES[String(data.get('template')||'')];
//    if(template?.nodes.length){const ids=template.nodes.map(()=>uid());await apiJson(`api/works/${encodeURIComponent(board.id)}/canvas`,{method:'PUT',body:{nodes:template.nodes.map((node,index)=>({id:ids[index],text:node[0],x:node[1],y:node[2],type:node[3]||'idea',category:node[4]||''})),edges:template.edges.map(([a,z,label])=>[ids[a],ids[z],label||'']),updated_at:board.updated_at}});}
//    closeModal();boardId=board.id;revealScope(board);clearSearch();selected=null;await refreshWorks();}
//   catch(error){toast(`畫布建立失敗：${error.message}`);}
//  };
// }
// function renderCanvas(){
//  if(!dataLoaded){$('#content').innerHTML=empty('正在從伺服器載入作品…');return;}
//  if(loadError){$('#content').innerHTML=empty(`載入失敗：${esc(loadError)}`);return;}
//  const boards=state.boards.filter(matches);
//  if(!boards.some(board=>board.id===boardId))boardId=boards[0]?.id||null;
//  const board=currentBoard();
//  if(!board){$('#content').innerHTML=empty(auth.status==='signed-in'?`${filter!=='all'&&filter!=='none'?`「${esc(projectName(filter))}」`:'這裡'}還沒有畫布。按「＋ 新建畫布」開始構思。`:'目前沒有公開畫布。登入後即可建立自己的作品。');return;}
//  const editable=canEdit(board);
//  $('#content').innerHTML=`<div class="board-tab">${boards.map(item=>`<button data-board="${esc(item.id)}" class="${item.id===boardId?'selected':''}"${item.id===boardId&&editable?' title="按兩下重新命名"':''}>${esc(item.name)}${item.is_public?' · 公開':' · 私人'}</button>`).join('')}${editable?`<label class="board-project">所屬專案<select id="board-project"><option value="">不屬於任何專案</option>${projects.map(project=>`<option value="${esc(project.id)}" ${project.id===board.project_id?'selected':''}>${esc(project.name)}</option>`).join('')}</select></label>`:''}</div><div class="canvas-toolbar">${editable?`<span class="tool-group" role="group" aria-label="新增"><button data-canvas="idea">＋ 概念節點</button><button data-canvas="note">＋ 便利貼</button><button data-canvas="link" title="也可以從節點右邊的圓點直接拖出連線">↗ 連線</button></span><span class="tool-group" role="group" aria-label="復原與重做"><button data-canvas="undo" class="icon-tool" title="復原（Ctrl+Z）" aria-label="復原">↶</button><button data-canvas="redo" class="icon-tool" title="重做（Ctrl+Y）" aria-label="重做">↷</button></span><details class="canvas-menu canvas-more"><summary aria-label="更多畫布操作">⋯ 更多</summary><div><button data-canvas="rename">重新命名</button><button data-canvas="arrange" title="依連線由左到右排好">自動排列</button><button data-canvas="snapshot">儲存快照</button><button data-canvas="snapshots">快照紀錄</button><button data-canvas="toggle-visibility">設為${board.is_public?'私人':'公開'}</button><button data-canvas="delete" class="danger">刪除畫布</button></div></details>`:''}<span class="canvas-zoom"><button data-canvas="zoom-out" aria-label="縮小">−</button><button data-canvas="zoom-reset" id="zoom-level">${Math.round(zoom*100)}%</button><button data-canvas="zoom-in" aria-label="放大">＋</button><button data-canvas="zoom-fit">適合畫面</button></span><details class="canvas-menu canvas-export"><summary>匯出</summary><div><button data-canvas="export">PNG 圖片</button><button data-canvas="export-svg">SVG 向量圖</button><button data-canvas="print">列印／存成 PDF</button></div></details></div><div class="canvas-frame"><div id="node-bar" class="node-bar" role="toolbar" aria-label="選取項目的操作" hidden></div><div class="canvas-viewport"><div class="canvas-scaler" id="board-scaler"><div class="canvas-board" id="board"><svg aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="arrow-head"/></marker></defs><g id="edge-layer"></g></svg></div></div></div><canvas class="canvas-minimap" id="minimap" width="160" height="110" aria-label="小地圖：點一下跳到那個位置"></canvas></div><details class="board-outline-box"><summary>用文字看這張畫布（鍵盤操作說明）</summary><p class="keyboard-help">Tab 移到節點；方向鍵移動；Enter 編輯文字，Escape 回到節點；L 開始拉線，再 Tab 到另一個節點按 Enter 連起來；Delete 刪除；Ctrl+Z／Ctrl+Y 復原、重做；Ctrl+A 全選。</p><ul id="board-outline"></ul></details><p class="canvas-help" id="canvas-help" role="status">${editable?'雙擊空白處新增節點；Shift＋點選或在空白處 Shift＋拖曳可以多選；拖曳空白處可以移動畫面。':'公開作品唯讀；登入作者帳號後可編輯。'}</p>`;
//  if(editable)$('#board-project').onchange=async event=>{
//   try{const saved=await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{project_id:event.target.value}});revealScope(saved);await refreshWorks();toast(saved.project_id?`畫布已放進「${projectName(saved.project_id)}」。`:'畫布已移出專案。');}
//   catch(error){toast(`變更專案失敗：${error.message}`);event.target.value=board.project_id||'';}
//  };
//  if(editable)$('.board-tab button.selected')?.addEventListener('dblclick',()=>renameBoard(board));
//  bindViewport(board,editable);drawBoard();
// }
// // Empty space on the board: double-click adds a node (需求 22), drag pans, Shift+drag selects a box (需求 30),
// // a click on a line selects it (需求 27). The minimap jumps the view (需求 29); Ctrl+wheel zooms.
// // The name lives in the board's tab only: 「⋯ 更多 → 重新命名」 or a double-click on the tab changes it.
// async function renameBoard(board){
//  const name=prompt('畫布名稱',board.name);if(name===null)return;
//  const trimmed=name.trim().slice(0,60);if(!trimmed||trimmed===board.name)return;
//  try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{name:trimmed}});await refreshWorks();toast('畫布已重新命名。');}
//  catch(error){toast(`畫布名稱儲存失敗：${error.message}`);}
// }
// function bindViewport(board,editable){
//  const viewport=$('.canvas-viewport'),surface=$('#board');if(!viewport||!surface)return;
//  viewport.addEventListener('scroll',()=>drawMinimap(),{passive:true});
//  viewport.addEventListener('wheel',event=>{if(!event.ctrlKey&&!event.metaKey)return;event.preventDefault();const p=boardPoint(event.clientX,event.clientY);const before={x:event.clientX-viewport.getBoundingClientRect().left,y:event.clientY-viewport.getBoundingClientRect().top};setZoom(zoom*(event.deltaY<0?1.1:1/1.1));viewport.scrollLeft=p.x*zoom-before.x;viewport.scrollTop=p.y*zoom-before.y;drawMinimap();},{passive:false});
//  $('#minimap')?.addEventListener('click',event=>{const map=event.currentTarget,scale=Number(map.dataset.scale)||1,rect=map.getBoundingClientRect();viewport.scrollLeft=(event.clientX-rect.left)/scale*zoom-viewport.clientWidth/2;viewport.scrollTop=(event.clientY-rect.top)/scale*zoom-viewport.clientHeight/2;});
//  surface.addEventListener('dblclick',event=>{if(!editable||event.target.closest('.node'))return;const p=boardPoint(event.clientX,event.clientY);addNodeAt(board,event.altKey?'note':'idea',{x:p.x-NODE_W/2,y:p.y-20});});
//  surface.addEventListener('pointerdown',event=>{
//   if(event.button!==0||event.target.closest('.node'))return;
//   const edge=event.target.closest('.edge');
//   if(edge){if(!editable)return;edgeSelected=edge.dataset.edge;selected=null;multi.clear();document.querySelectorAll('#board .node.selected').forEach(item=>item.classList.remove('selected'));drawEdges();renderNodeBar();$('#edge-label')?.focus();return;}
//   if(linkFrom)linkFrom=null;
//   const start=boardPoint(event.clientX,event.clientY),x=event.clientX,y=event.clientY,left=viewport.scrollLeft,top=viewport.scrollTop;
//   if(event.shiftKey&&editable){
//    event.preventDefault();
//    const box=document.createElement('div');box.className='select-box';surface.append(box);
//    const move=e=>{const p=boardPoint(e.clientX,e.clientY),r={x:Math.min(p.x,start.x),y:Math.min(p.y,start.y),w:Math.abs(p.x-start.x),h:Math.abs(p.y-start.y)};Object.assign(box.style,{left:r.x+'px',top:r.y+'px',width:r.w+'px',height:r.h+'px'});box.rect=r;};
//    const up=()=>{removeEventListener('pointermove',move);removeEventListener('pointerup',up);box.remove();const r=box.rect;if(!r)return;
//     board.nodes.forEach(node=>{const size=sizeOf(node);if(node.x<r.x+r.w&&node.x+size.w>r.x&&node.y<r.y+r.h&&node.y+size.h>r.y)multi.add(node.id);});
//     selected=[...multi].at(-1)||null;edgeSelected=null;drawBoard();};
//    addEventListener('pointermove',move);addEventListener('pointerup',up);return;
//   }
//   // A plain drag on empty space moves the view; a plain click clears the selection.
//   if(document.activeElement?.tagName==='TEXTAREA')document.activeElement.blur();
//   event.preventDefault();let panned=false;
//   const move=e=>{if(Math.hypot(e.clientX-x,e.clientY-y)>3){panned=true;surface.classList.add('is-panning');}viewport.scrollLeft=left-(e.clientX-x);viewport.scrollTop=top-(e.clientY-y);};
//   const up=()=>{removeEventListener('pointermove',move);removeEventListener('pointerup',up);surface.classList.remove('is-panning');
//    if(!panned&&(selected||multi.size||edgeSelected)){selected=null;multi.clear();edgeSelected=null;document.querySelectorAll('#board .node.selected').forEach(item=>item.classList.remove('selected'));drawEdges();renderNodeBar();}};
//   addEventListener('pointermove',move);addEventListener('pointerup',up);
//  });
// }
// // Edges join node borders; a node's size is what the page drew (its height follows the text, its width can be set).
// function sizeOf(node){return nodeSizes.get(node.id)||{w:node.w||NODE_W,h:NODE_H};}
// function centerOf(node){const size=sizeOf(node);return{x:Math.round(node.x+size.w/2),y:Math.round(node.y+size.h/2)};}
// const clampPos=(value,size)=>Math.round(Math.max(0,Math.min(BOARD_LIMIT-size,value)));
// const nodeKind=node=>node.type==='note'?'便利貼':'概念節點';
// const nodeLabel=node=>`${nodeKind(node)}：${node.text}`;
// const shortText=text=>{const line=String(text).split('\n').find(item=>item.trim())?.trim()||'空白';return line.length>14?`${line.slice(0,14)}…`:line;};
// // 需求 24: what a node is about, shown by its colour.
// const CATEGORIES={'':'未分類',mechanic:'機制',character:'角色',world:'世界觀',question:'待解決問題',art:'美術',rule:'規則'};
// const edgeKey=edge=>`${edge[0]}>${edge[1]}`;
// let zoom=1,multi=new Set(),undoStack=[],redoStack=[],edgeSelected=null,keyLinkFrom=null;
// const announce=text=>{const box=$('#canvas-help');if(box)box.textContent=text;};
// // 需求 129: what the board shows, as text for screen readers: each node and where its lines go.
// function describeBoard(){
//  const boardData=currentBoard(),list=$('#board-outline');if(!boardData||!list)return;
//  const name=id=>shortText(boardData.nodes.find(node=>node.id===id)?.text||'');
//  list.innerHTML=boardData.nodes.map(node=>{const out=boardData.edges.filter(edge=>edge[0]===node.id);return `<li>${esc(nodeKind(node))}${node.category?`（${esc(CATEGORIES[node.category])}）`:''}：${esc(shortText(node.text))}${out.length?`，連到 ${out.map(edge=>`${esc(name(edge[1]))}${edge[2]?`（${esc(edge[2])}）`:''}`).join('、')}`:''}</li>`;}).join('')||'<li>畫布是空的。</li>';
// }
// // Where a line from the centre of a box towards a point leaves the box.
// function borderPoint(box,toward){
//  const cx=box.x+box.w/2,cy=box.y+box.h/2,dx=toward.x-cx,dy=toward.y-cy;
//  if(!dx&&!dy)return{x:cx,y:cy};
//  const scale=Math.min(dx?Math.abs(box.w/2/dx):Infinity,dy?Math.abs(box.h/2/dy):Infinity);
//  return{x:cx+dx*scale,y:cy+dy*scale};
// }
// const boxOf=node=>({x:node.x,y:node.y,...sizeOf(node)});
// function segmentHits(p,q,box,pad=10){
//  // Sample the straight segment: does it pass through the box (with some room)?
//  for(let t=0.08;t<0.95;t+=0.06){const x=p.x+(q.x-p.x)*t,y=p.y+(q.y-p.y)*t;if(x>box.x-pad&&x<box.x+box.w+pad&&y>box.y-pad&&y<box.y+box.h+pad)return true;}
//  return false;
// }
// // 需求 26、27: arrows from border to border; a line that would cross another node bends around it.
// function edgePath(boardData,edge){
//  const n=boardData.nodes.find(node=>node.id===edge[0]),m=boardData.nodes.find(node=>node.id===edge[1]);if(!n||!m)return null;
//  const a=boxOf(n),b=boxOf(m),p=borderPoint(a,centerOf(m)),q=borderPoint(b,centerOf(n));
//  const others=boardData.nodes.filter(node=>node!==n&&node!==m).map(boxOf);
//  const mx=(p.x+q.x)/2,my=(p.y+q.y)/2,len=Math.hypot(q.x-p.x,q.y-p.y)||1,nx=-(q.y-p.y)/len,ny=(q.x-p.x)/len;
//  let bend=0;
//  if(others.some(box=>segmentHits(p,q,box))){
//   for(const offset of [70,-70,140,-140,220,-220]){
//    const c={x:mx+nx*offset,y:my+ny*offset};
//    if(!others.some(box=>segmentHits(p,c,box,4)||segmentHits(c,q,box,4))){bend=offset;break;}
//   }
//  }
//  const c={x:mx+nx*bend,y:my+ny*bend};
//  const label={x:(p.x+2*c.x+q.x)/4,y:(p.y+2*c.y+q.y)/4};
//  return{d:bend?`M${p.x} ${p.y} Q${2*c.x-mx} ${2*c.y-my} ${q.x} ${q.y}`:`M${p.x} ${p.y} L${q.x} ${q.y}`,label};
// }
// function drawEdges(){
//  const boardData=currentBoard(),layer=$('#edge-layer');if(!boardData||!layer)return;
//  layer.innerHTML=boardData.edges.map(edge=>{
//   const path=edgePath(boardData,edge);if(!path)return '';
//   const key=esc(edgeKey(edge)),label=edge[2]||'',chosen=edgeSelected===edgeKey(edge);
//   return `<g class="edge${chosen?' is-selected':''}" data-edge="${key}"><path class="edge-hit" d="${path.d}"/><path class="edge-line" d="${path.d}" marker-end="url(#arrow)"/>${label?`<text x="${path.label.x}" y="${path.label.y}" text-anchor="middle" dominant-baseline="middle" class="edge-label" paint-order="stroke">${esc(label)}</text>`:''}</g>`;
//  }).join('');
//  drawMinimap();
// }
// // 需求 29: a small map of the whole board; the frame is what the screen shows. Click to jump there.
// function drawMinimap(){
//  const map=$('#minimap'),boardData=currentBoard(),board=$('#board'),viewport=$('.canvas-viewport');if(!map||!boardData||!board)return;
//  const ctx=map.getContext('2d'),width=parseFloat(board.style.width)||BOARD_W,height=parseFloat(board.style.height)||BOARD_H;
//  const scale=Math.min(map.width/width,map.height/height);
//  ctx.clearRect(0,0,map.width,map.height);ctx.fillStyle='rgba(112,87,194,.08)';ctx.fillRect(0,0,width*scale,height*scale);
//  boardData.nodes.forEach(node=>{const size=sizeOf(node);ctx.fillStyle=node.type==='note'?'#e3b260':'#8f78d6';ctx.fillRect(node.x*scale,node.y*scale,Math.max(2,size.w*scale),Math.max(2,size.h*scale));});
//  ctx.strokeStyle='#7057c2';ctx.lineWidth=1.5;
//  ctx.strokeRect(viewport.scrollLeft/zoom*scale,viewport.scrollTop/zoom*scale,viewport.clientWidth/zoom*scale,viewport.clientHeight/zoom*scale);
//  map.dataset.scale=String(scale);
//  placeNodeBar();
// }
// // Text never hides inside a small scrolling box: each textarea grows with its text (all reads, then all writes).
// function growTexts(areas){areas.forEach(area=>{area.style.height='auto';});const heights=areas.map(area=>area.scrollHeight);areas.forEach((area,index)=>{area.style.height=`${heights[index]}px`;});}
// function measureNodes(){document.querySelectorAll('#board .node').forEach(element=>nodeSizes.set(element.dataset.nodeId,{w:element.offsetWidth,h:element.offsetHeight}));}
// // The board fills the frame it sits in and grows to keep every node, plus some room, inside it.
// function fitBoard(boardData){
//  const board=$('#board');if(!board||!boardData)return;
//  const viewport=$('.canvas-viewport');
//  let width=Math.max(BOARD_W,((viewport?.clientWidth||0)-2)/zoom),height=Math.max(BOARD_H,((viewport?.clientHeight||0)-2)/zoom);
//  boardData.nodes.forEach(node=>{const size=sizeOf(node);width=Math.max(width,node.x+size.w+40);height=Math.max(height,node.y+size.h+40);});
//  board.style.width=`${Math.ceil(width)}px`;board.style.height=`${Math.ceil(height)}px`;
//  board.style.transform=zoom===1?'':`scale(${zoom})`;
//  const scaler=$('#board-scaler');if(scaler){scaler.style.width=`${Math.ceil(width*zoom)}px`;scaler.style.height=`${Math.ceil(height*zoom)}px`;}
// }
// // A point on screen, in board coordinates.
// function boardPoint(clientX,clientY){const rect=$('#board').getBoundingClientRect();return{x:(clientX-rect.left)/zoom,y:(clientY-rect.top)/zoom};}
// // A new node goes to the first empty spot in the part of the board on screen, never on top of another node.
// function freeSpot(boardData){
//  const viewport=$('.canvas-viewport'),board=$('#board');
//  const rects=boardData.nodes.map(node=>({x:node.x,y:node.y,...sizeOf(node)}));
//  const fits=(x,y)=>rects.every(r=>x+NODE_W+NODE_GAP<=r.x||r.x+r.w+NODE_GAP<=x||y+NODE_H+NODE_GAP<=r.y||r.y+r.h+NODE_GAP<=y);
//  const left=Math.round((viewport?.scrollLeft||0)/zoom),width=(viewport?.clientWidth||BOARD_W)/zoom;
//  const top=board?Math.max(0,Math.round(((viewport?.scrollTop||0)/zoom)/12)*12):0;
//  const step=NODE_W+NODE_GAP+4,columns=Math.max(1,Math.floor((width-24)/step));
//  for(let y=Math.max(24,top);y<=BOARD_LIMIT-NODE_H;y+=12){
//   for(let column=0;column<columns;column++){const x=left+24+column*step;if(fits(x,y))return{x,y};}
//  }
//  return{x:24,y:clampPos(Math.max(24,...rects.map(r=>r.y+r.h+NODE_GAP)),NODE_H)};
// }
// // 需求 28: undo and redo for everything on the canvas (Ctrl+Z, Ctrl+Y). Call before a change.
// function remember(boardData=currentBoard()){
//  if(!boardData)return;
//  undoStack.push({boardId:boardData.id,nodes:JSON.parse(JSON.stringify(boardData.nodes)),edges:JSON.parse(JSON.stringify(boardData.edges))});
//  if(undoStack.length>100)undoStack.shift();redoStack=[];
// }
// function stepHistory(from,to){
//  const boardData=currentBoard();if(!boardData||!canEdit(boardData))return false;
//  const index=from.map(item=>item.boardId).lastIndexOf(boardData.id);if(index<0)return false;
//  const [entry]=from.splice(index,1);
//  to.push({boardId:boardData.id,nodes:JSON.parse(JSON.stringify(boardData.nodes)),edges:JSON.parse(JSON.stringify(boardData.edges))});
//  boardData.nodes=entry.nodes;boardData.edges=entry.edges;selected=null;multi.clear();edgeSelected=null;
//  drawBoard();scheduleCanvasSave(boardData,0);return true;
// }
// const undo=()=>stepHistory(undoStack,redoStack),redo=()=>stepHistory(redoStack,undoStack);
// function isChosen(node){return selected===node.id||multi.has(node.id);}
// function selectNode(id,{add=false}={}){
//  if(add){if(multi.has(id))multi.delete(id);else{multi.add(id);if(selected&&selected!==id)multi.add(selected);}selected=id;}
//  else{multi.clear();selected=id;}
//  edgeSelected=null;
//  document.querySelectorAll('#board .node').forEach(item=>item.classList.toggle('selected',isChosen({id:item.dataset.nodeId})));
//  drawEdges();renderNodeBar();
// }
// function chosenNodes(boardData){const ids=new Set([...multi,...(selected?[selected]:[])]);return boardData.nodes.filter(node=>ids.has(node.id));}
// function drawBoard(){
//  const boardData=currentBoard(),board=$('#board');if(!boardData||!board)return;
//  board.querySelectorAll('.node').forEach(node=>node.remove());
//  const editable=canEdit(boardData),areas=[];
//  boardData.nodes.forEach(node=>{
//   const element=document.createElement('div');
//   element.className=`node ${node.type==='note'?'note':''} ${node.category?`cat-${node.category}`:''} ${isChosen(node)?'selected':''}`;
//   element.dataset.nodeId=node.id;
//   element.style.left=node.x+'px';element.style.top=node.y+'px';if(node.w)element.style.width=node.w+'px';
//   element.tabIndex=0;element.setAttribute('aria-label',nodeLabel(node));
//   const imageUrl=node.image_url||(node.image&&boardData.project_id?`api/projects/${encodeURIComponent(boardData.project_id)}/files/${encodeURIComponent(node.image)}`:'');
//   const picture=imageUrl?`<img class="node-image" alt="節點圖片" src="${esc(imageUrl)}" draggable="false">`:'';
//   let host='';try{host=node.link?new URL(node.link).hostname:'';}catch{}
//   element.innerHTML=`<header>⠿ &nbsp; ${node.type==='note'?'NOTE':'CONCEPT'}${node.category?` · ${CATEGORIES[node.category]}`:''}</header>${picture}<textarea aria-label="節點內容" maxlength="500" rows="1" ${editable?'':'readonly'}>${esc(node.text)}</textarea>${node.link?`<a class="node-link" href="${esc(node.link)}" target="_blank" rel="noopener noreferrer" draggable="false">↗ ${esc(host)}</a>`:''}${editable?'<span class="node-handle" title="拖到另一個節點，建立連線" aria-hidden="true"></span><span class="node-resize" title="拖拉調整寬度" aria-hidden="true"></span>':''}`;
//   const text=element.querySelector('textarea');areas.push(text);
//   element.querySelector('.node-image')?.addEventListener('load',()=>{measureNodes();fitBoard(boardData);drawEdges();});
//   if(editable){
//    let before=null;
//    text.addEventListener('focus',()=>{before=JSON.stringify(boardData.nodes);});
//    text.addEventListener('change',()=>{if(before&&before!==JSON.stringify(boardData.nodes)){const now=boardData.nodes;boardData.nodes=JSON.parse(before);remember(boardData);boardData.nodes=now;}before=JSON.stringify(boardData.nodes);});
//    text.oninput=event=>{node.text=event.target.value;element.setAttribute('aria-label',nodeLabel(node));const height=sizeOf(node).h;growTexts([text]);nodeSizes.set(node.id,{w:element.offsetWidth,h:element.offsetHeight});if(sizeOf(node).h>height)pushBelow(boardData,node);fitBoard(boardData);drawEdges();scheduleCanvasSave(boardData);};
//   }
//   // Escape leaves the text and selects the node itself, where Delete and the arrow keys work.
//   text.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();element.focus();}});
//   element.onpointerdown=event=>{
//    if(!editable)return;
//    if(event.target.closest('.node-link'))return;
//    if(event.target.classList.contains('node-handle'))return startLinkDrag(event,boardData,node);
//    if(event.target.classList.contains('node-resize'))return startResize(event,boardData,node,element);
//    if(linkFrom&&linkFrom!==node.id){addEdge(boardData,linkFrom,node.id);linkFrom=null;$('#canvas-help').textContent='連線已完成。可繼續拖曳或編輯節點。';}
//    if(event.shiftKey){selectNode(node.id,{add:true});event.preventDefault();return;}
//    if(!isChosen(node)||!multi.size)selectNode(node.id);else{selected=node.id;renderNodeBar();}
//    if(event.target.tagName==='TEXTAREA')return;
//    element.focus({preventScroll:true});event.preventDefault();
//    // Dragging moves the node, or every chosen node together (需求 30).
//    const moving=chosenNodes(boardData),starts=moving.map(item=>({item,x:item.x,y:item.y}));
//    const viewport=$('.canvas-viewport'),x=event.clientX,y=event.clientY,startLeft=viewport.scrollLeft,startTop=viewport.scrollTop;
//    let moved=false;
//    element.setPointerCapture(event.pointerId);
//    element.onpointermove=move=>{
//     // Near the edge of the frame, the board scrolls along with the node.
//     const frame=viewport.getBoundingClientRect();
//     if(move.clientX>frame.right-28)viewport.scrollLeft+=14;else if(move.clientX<frame.left+28)viewport.scrollLeft-=14;
//     if(move.clientY>frame.bottom-28)viewport.scrollTop+=14;else if(move.clientY<frame.top+28)viewport.scrollTop-=14;
//     const dx=(move.clientX-x+viewport.scrollLeft-startLeft)/zoom,dy=(move.clientY-y+viewport.scrollTop-startTop)/zoom;
//     if(!moved&&Math.hypot(dx,dy)>2){moved=true;remember(boardData);}
//     starts.forEach(({item,x:ox,y:oy})=>{const size=sizeOf(item);item.x=clampPos(ox+dx,size.w);item.y=clampPos(oy+dy,size.h);
//      const el=$(`#board [data-node-id="${CSS.escape(item.id)}"]`);if(el){el.style.left=item.x+'px';el.style.top=item.y+'px';}});
//     fitBoard(boardData);drawEdges();
//    };
//    const stop=()=>{element.onpointermove=null;if(moved)scheduleCanvasSave(boardData,0);};
//    element.onpointerup=stop;element.onpointercancel=stop;
//   };
//   element.onkeydown=event=>{
//    if(!editable||event.target.tagName==='TEXTAREA')return;
//    if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();removeChosen(boardData,true);return;}
//    // 需求 129: L starts a line from this node; then Tab to another node and press Enter (Escape cancels).
//    if(event.key.toLowerCase()==='l'&&!event.ctrlKey&&!event.metaKey){event.preventDefault();keyLinkFrom=node.id;announce(`從「${shortText(node.text)}」拉線：用 Tab 移到另一個節點，按 Enter 連起來，按 Escape 取消。`);return;}
//    if(event.key==='Enter'&&keyLinkFrom&&keyLinkFrom!==node.id){event.preventDefault();const from=keyLinkFrom;keyLinkFrom=null;announce(addEdge(boardData,from,node.id)?`已連線到「${shortText(node.text)}」。`:'這兩個節點已經連在一起了。');describeBoard();return;}
//    if(event.key==='Enter'&&!keyLinkFrom){event.preventDefault();element.querySelector('textarea').focus();return;}
//    if(event.key==='Escape'&&keyLinkFrom){keyLinkFrom=null;announce('已取消連線。');return;}
//    const moves={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,-10],ArrowDown:[0,10]};if(!moves[event.key])return;
//    event.preventDefault();remember(boardData);if(!isChosen(node))selectNode(node.id);
//    chosenNodes(boardData).forEach(item=>{const size=sizeOf(item);item.x=clampPos(item.x+moves[event.key][0],size.w);item.y=clampPos(item.y+moves[event.key][1],size.h);
//     const el=$(`#board [data-node-id="${CSS.escape(item.id)}"]`);if(el){el.style.left=item.x+'px';el.style.top=item.y+'px';}});
//    fitBoard(boardData);drawEdges();scheduleCanvasSave(boardData);
//   };
//   board.append(element);
//  });
//  growTexts(areas);measureNodes();fitBoard(boardData);drawEdges();renderNodeBar();describeBoard();
// }
// function addEdge(boardData,from,to,label=''){
//  if(from===to||boardData.edges.some(edge=>(edge[0]===from&&edge[1]===to)||(edge[0]===to&&edge[1]===from)))return false;
//  remember(boardData);boardData.edges.push([from,to,label]);scheduleCanvasSave(boardData,0);drawEdges();return true;
// }
// // 需求 26: drag from the dot on a node's edge to another node.
// function startLinkDrag(event,boardData,node){
//  event.preventDefault();event.stopPropagation();
//  const layer=$('#edge-layer'),start=centerOf(node);
//  const ghost=document.createElementNS('http://www.w3.org/2000/svg','line');ghost.setAttribute('class','edge-ghost');layer.append(ghost);
//  const move=e=>{const p=boardPoint(e.clientX,e.clientY);ghost.setAttribute('x1',start.x);ghost.setAttribute('y1',start.y);ghost.setAttribute('x2',p.x);ghost.setAttribute('y2',p.y);};
//  const up=e=>{
//   removeEventListener('pointermove',move);removeEventListener('pointerup',up);ghost.remove();
//   const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('#board .node');
//   if(target&&target.dataset.nodeId!==node.id){addEdge(boardData,node.id,target.dataset.nodeId);toast('已建立連線。點一下連線可以加文字或刪除。');}
//  };
//  addEventListener('pointermove',move);addEventListener('pointerup',up);
// }
// // 需求 23: drag a node's bottom-right corner to make it wider or narrower.
// function startResize(event,boardData,node,element){
//  event.preventDefault();event.stopPropagation();remember(boardData);
//  const x=event.clientX,width=sizeOf(node).w;
//  const move=e=>{node.w=Math.round(Math.max(120,Math.min(600,width+(e.clientX-x)/zoom)));element.style.width=node.w+'px';growTexts([element.querySelector('textarea')]);nodeSizes.set(node.id,{w:element.offsetWidth,h:element.offsetHeight});fitBoard(boardData);drawEdges();};
//  const up=()=>{removeEventListener('pointermove',move);removeEventListener('pointerup',up);scheduleCanvasSave(boardData,0);};
//  addEventListener('pointermove',move);addEventListener('pointerup',up);
// }
// // What you can do with the chosen node(s) or line. Like Canva, the bar floats just above the selection
// // (below it when there is no room) and follows it while you scroll, zoom or drag; nothing selected, no bar.
// function renderNodeBar(){
//  const bar=$('#node-bar'),boardData=currentBoard();if(!bar||!boardData)return;
//  const editable=canEdit(boardData),chosen=chosenNodes(boardData);
//  if(!editable||(!chosen.length&&!edgeSelected)){bar.hidden=true;bar.innerHTML='';return;}
//  bar.hidden=false;
//  fillNodeBar(bar,boardData,chosen);
//  placeNodeBar();
// }
// function placeNodeBar(){
//  const bar=$('#node-bar'),frame=$('.canvas-frame'),viewport=$('.canvas-viewport');if(!bar||bar.hidden||!frame||!viewport)return;
//  const targets=edgeSelected?[...document.querySelectorAll('#edge-layer .edge.is-selected .edge-line')]:[...document.querySelectorAll('#board .node.selected')];
//  if(!targets.length){bar.style.left='8px';bar.style.top='8px';return;}
//  const box=targets.map(item=>item.getBoundingClientRect()).reduce((a,b)=>({left:Math.min(a.left,b.left),top:Math.min(a.top,b.top),right:Math.max(a.right,b.right),bottom:Math.max(a.bottom,b.bottom)}));
//  const area=frame.getBoundingClientRect(),view=viewport.getBoundingClientRect(),gap=10,width=bar.offsetWidth,height=bar.offsetHeight;
//  const left=Math.max(8,Math.min(area.width-width-8,(box.left+box.right)/2-area.left-width/2));
//  let top=box.top-area.top-height-gap;
//  if(box.top-height-gap<view.top+4)top=box.bottom-area.top+gap;  // no room above: go below
//  top=Math.max(view.top-area.top+4,Math.min(view.bottom-area.top-height-4,top));  // stay on screen
//  bar.style.left=`${Math.round(left)}px`;bar.style.top=`${Math.round(top)}px`;
// }
// function fillNodeBar(bar,boardData,chosen){
//  if(edgeSelected){
//   const edge=boardData.edges.find(item=>edgeKey(item)===edgeSelected);if(!edge){bar.hidden=true;return;}
//   bar.innerHTML=`<span>連線</span><input id="edge-label" maxlength="40" placeholder="文字，例如：需要、導致" value="${esc(edge[2]||'')}" aria-label="連線上的文字"><button data-edge-act="flip">反轉方向</button><button data-edge-act="delete" class="danger">刪除連線</button>`;
//   return;
//  }
//  if(chosen.length>1){
//   bar.innerHTML=`<span>已選 ${chosen.length} 個</span><button data-align="left">靠左對齊</button><button data-align="top">靠上對齊</button><button data-align="row">排成一列</button><button data-align="column">排成一行</button><select id="node-category" aria-label="分類">${Object.entries(CATEGORIES).map(([value,label])=>`<option value="${value}">${value?label:'設定分類…'}</option>`).join('')}</select><button data-node-act="delete" class="danger">刪除</button>`;
//   return;
//  }
//  const node=chosen[0];
//  bar.innerHTML=`<label>分類<select id="node-category">${Object.entries(CATEGORIES).map(([value,label])=>`<option value="${value}" ${node.category===value?'selected':''}>${label}</option>`).join('')}</select></label><button data-node-act="link">${node.link?'改連結':'＋ 連結'}</button>${boardData.project_id?`<button data-node-act="image">${node.image?'換圖片':'＋ 圖片'}</button><label class="photo-button" title="拍照或上傳圖片">📷<span class="visually-hidden">拍照／上傳</span><input type="file" accept="image/*" capture="environment" data-node-photo hidden></label>`:''}<select data-node-link aria-label="連線到另一個節點"><option value="">連線到…</option>${boardData.nodes.filter(other=>other.id!==node.id).map(other=>`<option value="${esc(other.id)}">${esc(shortText(other.text))}</option>`).join('')}</select>${node.image?'<button data-node-act="no-image">拿掉圖片</button>':''}${boardData.project_id?'<button data-node-act="task">轉成任務</button>':''}<button data-node-act="delete" class="danger" title="刪除（Delete）">🗑 刪除</button>`;
// }
// function removeChosen(boardData,fromKeyboard=false){
//  const chosen=chosenNodes(boardData);if(!chosen.length)return;
//  if(chosen.length===1)return removeNode(boardData,chosen[0].id,fromKeyboard);
//  remember(boardData);const ids=new Set(chosen.map(node=>node.id));
//  boardData.nodes=boardData.nodes.filter(node=>!ids.has(node.id));boardData.edges=boardData.edges.filter(edge=>!ids.has(edge[0])&&!ids.has(edge[1]));
//  selected=null;multi.clear();drawBoard();scheduleCanvasSave(boardData,0);toast(`已刪除 ${ids.size} 個節點，按 Ctrl+Z 可以復原。`);
// }
// // A node that grows while you type pushes the nodes right below it further down, so it never covers them.
// function pushBelow(boardData,source){
//  const moved=new Set(),pushers=[source],nodes=[...boardData.nodes].sort((p,q)=>p.y-q.y);
//  for(let guard=0;pushers.length&&guard<1000;guard++){
//   const a=pushers.shift(),sa=sizeOf(a);
//   for(const b of nodes){
//    if(b===a||b===source)continue;
//    const sb=sizeOf(b);
//    if(b.x<a.x+sa.w&&a.x<b.x+sb.w&&b.y>=a.y&&b.y<a.y+sa.h+NODE_GAP){b.y=clampPos(a.y+sa.h+NODE_GAP,sb.h);moved.add(b);pushers.push(b);}
//   }
//  }
//  moved.forEach(node=>{const element=$(`#board [data-node-id="${CSS.escape(node.id)}"]`);if(element)element.style.top=node.y+'px';});
// }
// // Deleting takes one click; the toast's 「復原」 (or Ctrl+Z) puts the node and its links back.
// function removeNode(boardData,nodeId,fromKeyboard=false){
//  const index=boardData.nodes.findIndex(node=>node.id===nodeId);if(index<0)return;
//  remember(boardData);
//  const node=boardData.nodes[index],entry={boardId:boardData.id,node,index,edges:boardData.edges.filter(edge=>edge[0]===nodeId||edge[1]===nodeId)};
//  boardData.nodes.splice(index,1);boardData.edges=boardData.edges.filter(edge=>edge[0]!==nodeId&&edge[1]!==nodeId);
//  deletedNodes.push(entry);if(deletedNodes.length>30)deletedNodes.shift();
//  selected=null;multi.clear();linkFrom=null;drawBoard();scheduleCanvasSave(boardData,0);
//  toast(`已刪除${nodeKind(node)}「${shortText(node.text)}」。`,{action:()=>restoreNode(entry)});
//  if(fromKeyboard)($('#board .node')||$('[data-canvas="idea"]'))?.focus();
// }
// function restoreNode(entry){
//  const at=deletedNodes.indexOf(entry);if(at<0)return;deletedNodes.splice(at,1);
//  const boardData=state.boards.find(board=>board.id===entry.boardId);
//  if(!boardData||!canEdit(boardData))return toast('這張畫布已無法編輯，不能復原。');
//  if(boardData.nodes.some(node=>node.id===entry.node.id))return;
//  if(boardData.nodes.length>=MAX_NODES)return toast(`一張畫布最多 ${MAX_NODES} 個節點，無法復原。`);
//  boardData.nodes.splice(Math.min(entry.index,boardData.nodes.length),0,entry.node);
//  const ids=new Set(boardData.nodes.map(node=>node.id));
//  entry.edges.forEach(edge=>{const [a,z]=edge;if(ids.has(a)&&ids.has(z)&&!boardData.edges.some(item=>item[0]===a&&item[1]===z))boardData.edges.push(edge);});
//  scheduleCanvasSave(boardData,0);
//  if(page==='canvas'){
//   selected=entry.node.id;
//   if(boardId!==boardData.id){boardId=boardData.id;renderCanvas();}else drawBoard();
//   $(`#board [data-node-id="${CSS.escape(entry.node.id)}"]`)?.focus();
//  }
//  toast(`已復原${nodeKind(entry.node)}「${shortText(entry.node.text)}」。`);
// }
// function undoDelete(){const entry=[...deletedNodes].reverse().find(item=>item.boardId===boardId);if(!entry)return false;restoreNode(entry);return true;}
// // PNG export: the whole board, every line of text, at up to 2× (smaller for very large boards).
// function wrapText(ctx,text,width){const lines=[];String(text).split('\n').forEach(line=>{let row='';for(const char of line){if(row&&ctx.measureText(row+char).width>width){lines.push(row);row='';}row+=char;}lines.push(row);});return lines;}
// const CATEGORY_FILL={mechanic:'#e3ecff',character:'#ffe6ef',world:'#e2f5ea',question:'#fff4cf',art:'#f3e6ff',rule:'#e8eef2'};
// function boardImage(b){
//  const probe=document.createElement('canvas').getContext('2d');probe.font='12px sans-serif';
//  const boxes=new Map(b.nodes.map(node=>{const size=sizeOf(node),lines=wrapText(probe,node.text,size.w-24);return [node.id,{w:size.w,h:Math.max(size.h,Math.ceil(52+lines.length*17)),lines}];}));
//  let width=BOARD_W,height=BOARD_H;
//  b.nodes.forEach(node=>{const box=boxes.get(node.id);width=Math.max(width,node.x+box.w+25);height=Math.max(height,node.y+box.h+25);});
//  const scale=Math.min(2,8000/Math.max(width,height+60)),c=document.createElement('canvas');
//  c.width=Math.ceil(width*scale);c.height=Math.ceil((height+60)*scale);
//  const ctx=c.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle='#faf9fc';ctx.fillRect(0,0,width,height+60);
//  ctx.fillStyle='#766482';ctx.font='bold 20px sans-serif';ctx.fillText(b.name,25,35,width-50);ctx.translate(0,60);
//  const middle=node=>{const box=boxes.get(node.id);return{x:node.x+box.w/2,y:node.y+box.h/2};};
//  ctx.strokeStyle='#9d86c4';ctx.lineWidth=2;
//  b.edges.forEach(([a,z,label])=>{const n=b.nodes.find(item=>item.id===a),m=b.nodes.find(item=>item.id===z);if(!n||!m)return;
//   const p=borderPoint({x:n.x,y:n.y,...boxes.get(n.id)},middle(m)),q=borderPoint({x:m.x,y:m.y,...boxes.get(m.id)},middle(n));
//   ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
//   const angle=Math.atan2(q.y-p.y,q.x-p.x);ctx.fillStyle='#9d86c4';ctx.beginPath();ctx.moveTo(q.x,q.y);ctx.lineTo(q.x-10*Math.cos(angle-0.45),q.y-10*Math.sin(angle-0.45));ctx.lineTo(q.x-10*Math.cos(angle+0.45),q.y-10*Math.sin(angle+0.45));ctx.fill();
//   if(label){ctx.font='11px sans-serif';const w=ctx.measureText(label).width+8;ctx.fillStyle='#faf9fc';ctx.fillRect((p.x+q.x)/2-w/2,(p.y+q.y)/2-9,w,18);ctx.fillStyle='#5e4a86';ctx.textAlign='center';ctx.fillText(label,(p.x+q.x)/2,(p.y+q.y)/2+4);ctx.textAlign='start';}
//  });
//  b.nodes.forEach(n=>{
//   const box=boxes.get(n.id);ctx.fillStyle=CATEGORY_FILL[n.category]||(n.type==='note'?'#fff1d9':'#ede5f8');ctx.beginPath();ctx.roundRect(n.x,n.y,box.w,box.h,8);ctx.fill();
//   ctx.fillStyle='#9a84b0';ctx.font='bold 8px sans-serif';ctx.fillText((n.type==='note'?'NOTE':'CONCEPT')+(n.category?` · ${CATEGORIES[n.category]}`:''),n.x+12,n.y+22);
//   ctx.fillStyle='#746080';ctx.font='12px sans-serif';box.lines.forEach((line,index)=>ctx.fillText(line,n.x+12,n.y+46+index*17));
//  });
//  return c.toDataURL('image/png');
// }
// async function canvasAction(action){
//  const board=currentBoard();if(!board)return;
//  if(action!=='export'&&!canEdit(board))return toast('只有作品作者可以修改這張畫布。');
//  if(['idea','note'].includes(action)){
//   if(board.nodes.length>=MAX_NODES)return toast(`一張畫布最多 ${MAX_NODES} 個節點。`);
//   const spot=freeSpot(board);
//   addNodeAt(board,action,spot);
//  }else if(false){
//  }else if(action==='undo'){if(!undo())toast('沒有可以復原的動作。');
//  }else if(action==='redo'){if(!redo())toast('沒有可以重做的動作。');
//  }else if(action.startsWith('zoom-')){
//   const viewport=$('.canvas-viewport'),cx=(viewport.scrollLeft+viewport.clientWidth/2)/zoom,cy=(viewport.scrollTop+viewport.clientHeight/2)/zoom;
//   if(action==='zoom-fit'){const board=currentBoard();let w=BOARD_W,h=BOARD_H;board.nodes.forEach(node=>{const size=sizeOf(node);w=Math.max(w,node.x+size.w+40);h=Math.max(h,node.y+size.h+40);});setZoom(Math.min(1,viewport.clientWidth/w,viewport.clientHeight/h));viewport.scrollTo(0,0);return;}
//   setZoom(action==='zoom-in'?zoom*1.2:action==='zoom-out'?zoom/1.2:1,{x:cx,y:cy});
//  }else if(action==='rename'){await renameBoard(board);
//  }else if(action==='arrange'){autoArrange(board);
//  }else if(action==='snapshot'){
//   const name=prompt('快照名稱（可留空）','');if(name===null)return;
//   try{scheduleCanvasSave(board,0);await new Promise(done=>setTimeout(done,30));await canvasSaves.get(board.id);await apiJson(`api/works/${encodeURIComponent(board.id)}/snapshots`,{method:'POST',body:{name:name.trim()}});toast('已儲存快照。按「快照紀錄」可以回到這個版本。');}
//   catch(error){toast(`快照儲存失敗：${error.message}`);}
//  }else if(action==='snapshots'){openSnapshots(board);
//  }else if(action==='export-svg'){
//   const anchor=document.createElement('a'),url=URL.createObjectURL(new Blob([boardSvg(board)],{type:'image/svg+xml'}));anchor.href=url;anchor.download=board.name+'.svg';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),2000);toast('概念圖已匯出為 SVG。');
//  }else if(action==='print'){
//   const win=open('','_blank');if(!win)return toast('瀏覽器擋住了新視窗，請允許後再試。');
//   win.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(board.name)}</title><style>body{margin:0}img{max-width:100%;display:block}@page{size:landscape;margin:10mm}</style></head><body><img src="${boardImage(board)}" alt="${esc(board.name)}"></body></html>`);
//   win.document.close();win.onload=()=>{win.focus();win.print();};setTimeout(()=>{try{win.print();}catch{}},600);
//  }else if(action==='link'){
//   if(!selected||!board.nodes.some(node=>node.id===selected))return toast('請先點選一個起點節點。');
//   linkFrom=selected;$('#canvas-help').textContent='請點選另一個節點，建立連線。';
//  }else if(action==='remove'){
//   if(!chosenNodes(board).length)return toast('請先選取要刪除的節點。');
//   removeChosen(board);
//  }else if(action==='export'){
//   const anchor=document.createElement('a');anchor.href=boardImage(board);anchor.download=board.name+'.png';anchor.click();toast('概念圖已匯出為 PNG。');
//  }else if(action==='toggle-visibility'){
//   try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{is_public:!board.is_public}});await refreshWorks();toast(board.is_public?'畫布已設為私人。':'畫布已公開。');}
//   catch(error){toast(`變更公開狀態失敗：${error.message}`);}
//  }else if(action==='delete'){
//   if(!confirm('確定刪除這張畫布與所有節點？'))return;
//   try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'DELETE'});boardId=null;selected=null;linkFrom=null;await refreshWorks();toast('畫布已刪除。');}
//   catch(error){toast(`畫布刪除失敗：${error.message}`);}
//  }
// }

// function addNodeAt(board,type,spot){
//  if(board.nodes.length>=MAX_NODES)return toast(`一張畫布最多 ${MAX_NODES} 個節點。`);
//  remember(board);
//  const node={id:uid(),text:type==='note'?'寫下待辦事項…':'新的遊戲想法…',x:clampPos(spot.x,NODE_W),y:clampPos(spot.y,NODE_H),type};
//  board.nodes.push(node);selected=node.id;multi.clear();drawBoard();scheduleCanvasSave(board,0);
//  // The new node is on screen with its words selected, so typing replaces the placeholder text.
//  const element=$(`#board [data-node-id="${CSS.escape(node.id)}"]`);
//  element?.scrollIntoView({block:'nearest',inline:'nearest'});
//  const text=element?.querySelector('textarea');text?.focus({preventScroll:true});text?.select();
// }
// function setZoom(value,keep){
//  const viewport=$('.canvas-viewport');zoom=Math.round(Math.max(0.3,Math.min(2,value))*100)/100;
//  const board=currentBoard();fitBoard(board);
//  if(keep&&viewport){viewport.scrollLeft=keep.x*zoom-viewport.clientWidth/2;viewport.scrollTop=keep.y*zoom-viewport.clientHeight/2;}
//  const label=$('#zoom-level');if(label)label.textContent=`${Math.round(zoom*100)}%`;drawMinimap();
// }
// // 需求 30: lay the nodes out in columns that follow the arrows, left to right.
// function autoArrange(board){
//  if(!board.nodes.length)return;
//  remember(board);
//  const level=new Map(board.nodes.map(node=>[node.id,0]));
//  for(let round=0;round<board.nodes.length;round++){let changed=false;board.edges.forEach(([a,z])=>{if(level.has(a)&&level.has(z)&&level.get(z)<level.get(a)+1&&level.get(a)+1<board.nodes.length){level.set(z,level.get(a)+1);changed=true;}});if(!changed)break;}
//  const columns=new Map();board.nodes.forEach(node=>{const at=level.get(node.id);if(!columns.has(at))columns.set(at,[]);columns.get(at).push(node);});
//  [...columns.keys()].sort((p,q)=>p-q).forEach((at,column)=>{let y=24;columns.get(at).sort((p,q)=>p.y-q.y).forEach(node=>{node.x=24+column*(Math.max(NODE_W,...columns.get(at).map(item=>sizeOf(item).w))+60);node.y=y;y+=sizeOf(node).h+NODE_GAP+8;});});
//  drawBoard();scheduleCanvasSave(board,0);toast('已依連線排好。按 Ctrl+Z 可以回到原來的位置。');
// }
// function alignChosen(board,how){
//  const chosen=chosenNodes(board);if(chosen.length<2)return;remember(board);
//  if(how==='left'){const x=Math.min(...chosen.map(node=>node.x));chosen.forEach(node=>{node.x=x;});}
//  else if(how==='top'){const y=Math.min(...chosen.map(node=>node.y));chosen.forEach(node=>{node.y=y;});}
//  else if(how==='row'){const y=Math.min(...chosen.map(node=>node.y));let x=Math.min(...chosen.map(node=>node.x));chosen.sort((p,q)=>p.x-q.x).forEach(node=>{node.x=x;node.y=y;x+=sizeOf(node).w+NODE_GAP*2;});}
//  else if(how==='column'){const x=Math.min(...chosen.map(node=>node.x));let y=Math.min(...chosen.map(node=>node.y));chosen.sort((p,q)=>p.y-q.y).forEach(node=>{node.x=x;node.y=y;y+=sizeOf(node).h+NODE_GAP;});}
//  drawBoard();scheduleCanvasSave(board,0);
// }
// // 需求 34: vector export with the same look as the board.
// function boardSvg(b){
//  let width=BOARD_W,height=BOARD_H;b.nodes.forEach(node=>{const size=sizeOf(node);width=Math.max(width,node.x+size.w+25);height=Math.max(height,node.y+size.h+25);});
//  const edges=b.edges.map(edge=>{const path=edgePath(b,edge);if(!path)return '';return `<path d="${path.d}" fill="none" stroke="#9d86c4" stroke-width="2" marker-end="url(#a)"/>${edge[2]?`<text x="${path.label.x}" y="${path.label.y}" text-anchor="middle" font-size="11" fill="#5e4a86" stroke="#faf9fc" stroke-width="4" paint-order="stroke">${esc(edge[2])}</text>`:''}`;}).join('');
//  const nodes=b.nodes.map(n=>{const size=sizeOf(n),lines=String(n.text).split('\n');return `<g><rect x="${n.x}" y="${n.y}" width="${size.w}" height="${size.h}" rx="8" fill="${CATEGORY_FILL[n.category]||(n.type==='note'?'#fff1d9':'#ede5f8')}"/><text x="${n.x+12}" y="${n.y+20}" font-size="8" font-weight="bold" fill="#9a84b0">${n.type==='note'?'NOTE':'CONCEPT'}${n.category?` · ${CATEGORIES[n.category]}`:''}</text><text x="${n.x+12}" y="${n.y+40}" font-size="12" fill="#5d4a6b">${lines.map((line,index)=>`<tspan x="${n.x+12}" dy="${index?17:0}">${esc(line)}</tspan>`).join('')}</text></g>`;}).join('');
//  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height+50}" viewBox="0 0 ${width} ${height+50}" font-family="sans-serif"><defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#9d86c4"/></marker></defs><rect width="100%" height="100%" fill="#faf9fc"/><text x="25" y="32" font-size="20" font-weight="bold" fill="#766482">${esc(b.name)}</text><g transform="translate(0 50)">${edges}${nodes}</g></svg>`;
// }
// // 需求 34: snapshots of the canvas, kept on the server (the newest 20).
// async function openSnapshots(board){
//  openModal('畫布快照',`<p class="modal-note">快照是整張畫布在某個時間點的樣子。回到快照會換掉目前的節點與連線（可以按 Ctrl+Z 再換回來）。</p><ul class="snapshot-list" id="snapshot-list"><li>載入中…</li></ul>`);
//  try{
//   const list=await apiJson(`api/works/${encodeURIComponent(board.id)}/snapshots`),items=list.items||list;
//   $('#snapshot-list').innerHTML=items.length?items.map(item=>`<li><span><strong>${esc(item.name||'未命名快照')}</strong><small>${esc(new Date(item.created_at).toLocaleString('zh-TW'))} · ${item.nodes??''} 個節點</small></span><span><button type="button" data-snapshot-restore="${esc(item.id)}">回到這個版本</button><button type="button" class="danger" data-snapshot-delete="${esc(item.id)}">刪除</button></span></li>`).join(''):'<li>還沒有快照。按「儲存快照」把目前的畫布存起來。</li>';
//  }catch(error){$('#snapshot-list').innerHTML=`<li>載入失敗：${esc(error.message)}</li>`;}
// }
// $('#modal').addEventListener('click',async event=>{
//  const restore=event.target.closest('[data-snapshot-restore]'),remove=event.target.closest('[data-snapshot-delete]');
//  const board=currentBoard();if(!board||(!restore&&!remove))return;
//  const base=`api/works/${encodeURIComponent(board.id)}/snapshots/`;
//  try{
//   if(restore){
//    const snap=await apiJson(base+encodeURIComponent(restore.dataset.snapshotRestore));
//    remember(board);board.nodes=snap.nodes;board.edges=(snap.edges||[]).map(edge=>[edge[0],edge[1],edge[2]||'']);
//    selected=null;multi.clear();closeModal();drawBoard();scheduleCanvasSave(board,0);toast('已回到快照的版本。');
//   }else if(confirm('確定刪除這個快照？')){await apiJson(base+encodeURIComponent(remove.dataset.snapshotDelete),{method:'DELETE'});remove.closest('li').remove();}
//  }catch(error){toast(`快照操作失敗：${error.message}`);}
// });
// // The bar above the board.
// document.addEventListener('change',async event=>{
//  const board=currentBoard();if(!board||!canEdit(board))return;
//  if(event.target.id==='node-category'){
//   const value=event.target.value,chosen=chosenNodes(board);if(!chosen.length)return;
//   remember(board);chosen.forEach(node=>{node.category=value;});drawBoard();scheduleCanvasSave(board,0);
//  }
// });
// // 需求 128: a photo from the phone's camera goes into the project's assets and onto the node.
// document.addEventListener('change',async event=>{
//  const board=currentBoard();if(!board||!canEdit(board))return;
//  if(event.target.matches('[data-node-link]')){
//   const node=chosenNodes(board)[0],target=event.target.value;if(!node||!target)return;
//   if(addEdge(board,node.id,target)){toast(`已連到「${shortText(board.nodes.find(item=>item.id===target)?.text||'')}」。`);describeBoard();}
//   else toast('這兩個節點已經連在一起了。');
//   event.target.value='';return;
//  }
//  if(!event.target.matches('[data-node-photo]'))return;
//  const file=event.target.files[0],node=chosenNodes(board)[0];event.target.value='';
//  if(!file||!node||!board.project_id)return;
//  if(file.size>5*1024*1024)return toast('圖片最多 5 MB。');
//  try{
//   toast('正在上傳圖片…');
//   const response=await fetch(`api/projects/${encodeURIComponent(board.project_id)}/files?name=${encodeURIComponent(file.name||'photo.jpg')}`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':auth.csrfToken},body:file});
//   const result=await response.json().catch(()=>({}));
//   if(!response.ok)throw new Error(result.detail||result.message||`HTTP ${response.status}`);
//   remember(board);node.image=result.id;drawBoard();scheduleCanvasSave(board,0);toast('圖片已放進節點，也存進專案素材庫。');
//  }catch(error){toast(`上傳失敗：${error.message}`);}
// });
// document.addEventListener('input',event=>{
//  if(event.target.id!=='edge-label')return;
//  const board=currentBoard(),edge=board?.edges.find(item=>edgeKey(item)===edgeSelected);if(!edge)return;
//  if(event.target.dataset.remembered!=='1'){remember(board);event.target.dataset.remembered='1';}
//  edge[2]=event.target.value.slice(0,40);drawEdges();scheduleCanvasSave(board);
// });
// document.addEventListener('click',async event=>{
//  const button=event.target.closest('[data-node-act],[data-edge-act],[data-align]');if(!button)return;
//  const board=currentBoard();if(!board||!canEdit(board))return;
//  if(button.dataset.align)return alignChosen(board,button.dataset.align);
//  if(button.dataset.edgeAct){
//   const index=board.edges.findIndex(item=>edgeKey(item)===edgeSelected);if(index<0)return;remember(board);
//   if(button.dataset.edgeAct==='delete'){board.edges.splice(index,1);edgeSelected=null;toast('已刪除連線，按 Ctrl+Z 可以復原。');}
//   else{const [a,z,label]=board.edges[index];board.edges[index]=[z,a,label||''];edgeSelected=edgeKey(board.edges[index]);}
//   drawEdges();renderNodeBar();scheduleCanvasSave(board,0);return;
//  }
//  const node=chosenNodes(board)[0],act=button.dataset.nodeAct;
//  if(act==='delete')return removeChosen(board);
//  if(!node)return;
//  if(act==='link'){
//   const value=prompt('連結網址（http 或 https；留空表示拿掉連結）',node.link||'');if(value===null)return;
//   const link=value.trim();if(link&&!/^https?:\/\/\S+$/i.test(link))return toast('連結要以 http:// 或 https:// 開頭。');
//   remember(board);node.link=link;drawBoard();scheduleCanvasSave(board,0);
//  }else if(act==='no-image'){remember(board);node.image='';drawBoard();scheduleCanvasSave(board,0);}
//  else if(act==='image'){
//   try{
//    const files=(await apiJson(`api/projects/${encodeURIComponent(board.project_id)}/files`)).items?.filter(file=>!file.task_id&&String(file.mime).startsWith('image/'))||[];
//    if(!files.length)return toast('這個專案還沒有圖片。先到專案工作室的「素材庫」上傳圖片。');
//    openModal('選一張專案圖片',`<div class="image-pick">${files.map(file=>`<button type="button" data-pick-image="${esc(file.id)}"><img alt="" src="api/projects/${encodeURIComponent(board.project_id)}/files/${encodeURIComponent(file.id)}"><span>${esc(file.name)}</span></button>`).join('')}</div>`);
//    $('#modal').querySelectorAll('[data-pick-image]').forEach(pick=>pick.onclick=()=>{remember(board);node.image=pick.dataset.pickImage;closeModal();drawBoard();scheduleCanvasSave(board,0);});
//   }catch(error){toast(`讀取專案圖片失敗：${error.message}`);}
//  }else if(act==='task'){
//   // 需求 32: a note becomes a task on the project's board, pointing back at this node.
//   try{
//    const flow=await apiJson(`api/projects/${encodeURIComponent(board.project_id)}/workflow`);
//    const title=shortTitle(node.text);
//    await apiJson(`api/projects/${encodeURIComponent(board.project_id)}/tasks`,{method:'POST',body:{id:uid(),title,status:'todo',stage:flow.stage,description:node.text.length>title.length?node.text.slice(0,4000):'',refs:[{type:'node',work_id:board.id,node_id:node.id,text:title}],updated_at:flow.updated_at}});
//    toast(`已在「${projectName(board.project_id)}」的看板新增任務「${title}」。`);
//   }catch(error){toast(`轉成任務失敗：${error.message}`);}
//  }
// });
// const shortTitle=text=>{const line=String(text).split('\n').find(item=>item.trim())?.trim()||'畫布上的想法';return line.slice(0,120);};
// 【停用結束】靈感畫布（整個編輯器）
// Delegate dynamic controls so rerendered cards keep working.
// 【說明】整個頁面的點擊都在這裡處理，看按鈕的 data- 決定動作（事件委派）。
document.addEventListener('click',e=>{document.querySelectorAll('details.canvas-menu[open]').forEach(menu=>{if(!menu.contains(e.target)||e.target.closest('.canvas-menu > div button'))menu.open=false;});const b=e.target.closest('button');if(!b)return;if(b.dataset.href){location.href=b.dataset.href;}else if(b.dataset.rootCategory){const category=rootCategories.find(item=>String(item.cid)===b.dataset.rootCategory);if(category)loadRootCategory(category);}else if(b.dataset.page){clearSearch();navigate(b.dataset.page);}else if(b.dataset.projectFilter){setFilter(b.dataset.projectFilter);}else if(b.dataset.deck)deckForm(b.dataset.deck);else if(b.dataset.card)cardForm(b.dataset.card);/* 【停用】靈感畫布 else if(b.dataset.board){boardId=b.dataset.board;selected=null;linkFrom=null;renderCanvas();}else if(b.dataset.canvas){b.closest('details')?.removeAttribute('open');canvasAction(b.dataset.canvas);} */});
// 【說明】右上角的「新建」按鈕，以及公開範例開關、關閉對話框。
$('#create-button').onclick=()=>({decks:()=>deckForm()/* 【停用】,canvas:boardForm */}[page]());
// 【說明】公開範例的開關（目前隱藏）。
$('#show-public').addEventListener('change',event=>{showPublicWorks=event.target.checked;render();});
$('#close-modal').onclick=()=>closeModal();
// Escape asks too when typed deck quantities are not saved; any close forgets the draft.
// 【說明】對話框：按 Esc 時有未儲存的張數會先問；關閉時丟掉草稿；點外面可以關閉。
$('#modal').addEventListener('cancel',e=>{if(deckDraftDirty()&&!confirm('牌組卡牌的數量還沒儲存，確定要關閉嗎？'))e.preventDefault();});
// 【說明】對話框關閉時丟掉草稿。
$('#modal').addEventListener('close',()=>{deckDraft=null;});
// 【說明】點對話框外面就關閉。
$('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeModal();}});
// 【說明】搜尋框：打字時立刻篩選畫面，按 Enter 才向後端查詢。
$('#search').oninput=e=>{query=e.target.value.trim().toLowerCase();remoteSearch=null;searchGeneration++;render();};
// 【說明】在搜尋框按 Enter，向後端查詢。
$('#search').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchData();}});
// 【說明】快捷鍵：按 / 跳到搜尋框。
document.addEventListener('keydown',e=>{
 const typing=['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName);
 if(e.key==='/'&&!typing&&!$('#modal').open){e.preventDefault();$('#search').focus();}
 if(e.key==='Escape')linkFrom=null;
 // 【停用】靈感畫布的快捷鍵
 // // Ctrl+Z (⌘Z) brings back the last node deleted on this canvas; inside a text box it stays the text undo.
 // if((e.ctrlKey||e.metaKey)&&!e.altKey&&!typing&&page==='canvas'&&!$('#modal').open){
 //  const key=e.key.toLowerCase();
 //  if(key==='z'&&!e.shiftKey){if(undo()||undoDelete())e.preventDefault();}
 //  else if(key==='y'||(key==='z'&&e.shiftKey)){if(redo())e.preventDefault();}
 //  else if(key==='a'&&currentBoard()){e.preventDefault();const board=currentBoard();multi=new Set(board.nodes.map(node=>node.id));selected=board.nodes[0]?.id||null;drawBoard();}
 // }
 // if((e.key==='Delete'||e.key==='Backspace')&&!typing&&page==='canvas'&&edgeSelected&&!$('#modal').open){const board=currentBoard();if(board&&canEdit(board)){e.preventDefault();remember(board);board.edges=board.edges.filter(item=>edgeKey(item)!==edgeSelected);edgeSelected=null;drawEdges();renderNodeBar();scheduleCanvasSave(board,0);}}
 // 【停用結束】靈感畫布的快捷鍵
});
// 【說明】網址的 # 改變時重畫。
window.addEventListener('hashchange',()=>{page=pageFromHash();render();});
// 【說明】頁面打開時從這裡開始：先畫一次「載入中」，再去讀資料。
page=pageFromHash();render();loadWorks();/* 【停用】公開專案分類 loadRootCategories(); */

// 【停用】靈感畫布
// // The canvas fills the screen: refit the board when the window changes size.
// addEventListener('resize',()=>{const board=state.boards.find(item=>item.id===boardId);if(page==='canvas'&&board)fitBoard(board);});
// 【停用結束】靈感畫布
