'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => crypto.randomUUID();
try{localStorage.removeItem('playground-v1');}catch{}
const state={cards:[],decks:[],boards:[]};
const PAGES=['canvas','decks'];
const pageFromHash=()=>PAGES.includes(location.hash.slice(1))?location.hash.slice(1):'canvas';
// Works belong to projects (the old games A/B/C are gone): filter is 'all', 'none' (no project) or a project id.
// index.html?project=ID opens one project's works, e.g. from the project workspace's sidebar.
let page='canvas',filter=new URLSearchParams(location.search).get('project')||'all',query='',boardId=null,selected=null,linkFrom=null,remoteSearch=null,searchGeneration=0;
let projects=[];  // the member's own projects (api/member/projects), newest first
let auth={status:'unknown',csrfToken:''},dataLoaded=false,loadError='',canvasTimers=new Map(),canvasSaves=new Map();
let rootCategories=[],rootError='',rootDetailState=null,rootDetailGeneration=0;
// index.html?new=canvas: a visitor pressed 「＋ 新建畫布」, logged in and came back; open that form once.
let pendingCreate=new URLSearchParams(location.search).get('new');
// Canvas geometry. Nodes keep the API's fields (x, y, text, type): their height follows the text, and the
// board grows to hold them (the API takes positions up to 10000), so nothing is cut off or stacked.
const NODE_W=150,NODE_H=105,NODE_GAP=16,BOARD_W=690,BOARD_H=430,BOARD_LIMIT=10000,MAX_NODES=200;
const nodeSizes=new Map();   // node id → {w,h} as drawn on screen
let deletedNodes=[];          // what 「復原」 and Ctrl+Z bring back: {boardId,node,index,edges}
// Signed-in members see their own works; other people's public examples are one switch away.
let showPublicWorks=false,deckDraft=null;  // deckDraft: {deckId,cards} quantities typed but not saved yet
const GENRE_NAMES={card:'卡牌遊戲',board:'桌上遊戲',video:'電子遊戲'};
const STAGE_NAMES={idea:'構想',prototype:'原型',playtest:'試玩測試',production:'製作',done:'完成'};
const CARD_TYPES=['角色','法術','道具','事件','資源','地點'];  // suggestions: any short type can be typed
const ATTRIBUTE_PRESETS=['攻擊','生命','稀有度','陣營','關鍵字'];
const MAX_ATTRIBUTES=12;
let toastTimer;
// toast('已刪除…',{action:()=>…}) adds a 「復原」 button and stays a little longer.
function toast(message,{action=null,label='復原'}={}){
 const box=$('#toast');box.replaceChildren(document.createTextNode(message));
 if(action){const button=document.createElement('button');button.type='button';button.className='toast-action';button.textContent=label;button.onclick=()=>{hideToast();action();};box.append(button);}
 box.classList.toggle('has-action',Boolean(action));box.classList.add('show');
 clearTimeout(toastTimer);toastTimer=setTimeout(hideToast,action?8000:2600);
}
function hideToast(){$('#toast').classList.remove('show','has-action');}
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
 if(!response.ok){const error=new Error(typeof data?.detail==='string'?data.detail:`伺服器回應 HTTP ${response.status}。`);error.status=response.status;throw error;}
 return data;
}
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
  const [data,mine]=await Promise.all([apiJson('api/works'),
   auth.status==='signed-in'?apiJson('api/member/projects').catch(()=>({items:[]})):Promise.resolve({items:[]})]);
  if(!Array.isArray(data?.items))throw new Error('作品資料格式有誤。');
  projects=Array.isArray(mine?.items)?mine.items:[];
  if(filter!=='all'&&filter!=='none'&&!projects.some(project=>project.id===filter)){filter='all';syncAddress();}
  state.boards=data.items.filter(item=>item.kind==='canvas');
  state.cards=data.items.filter(item=>item.kind==='card');
  state.decks=data.items.filter(item=>item.kind==='deck');
  if(!state.boards.some(board=>board.id===boardId))boardId=state.boards[0]?.id||null;
 }catch(error){loadError=error.message;}
 dataLoaded=true;
 render();
 openPendingCreate();
}
function openPendingCreate(){
 if(!pendingCreate)return;
 const kind=pendingCreate;pendingCreate=null;
 history.replaceState(null,'',location.pathname+location.hash);
 if(auth.status!=='signed-in')return;
 if(kind==='decks')deckForm();else if(kind==='canvas')boardForm();
}
function canEdit(work){return auth.status==='signed-in'&&work?.is_owner===true;}
// Visitors may press 「＋ 新建畫布」 too: it goes to the login and comes back here with the form open.
function requireLogin(){
 if(auth.status==='signed-in')return true;
 if(auth.status==='anonymous'){location.assign(`studio.html?next=${encodeURIComponent(`index.html?new=${page}#${page}`)}#auth`);return false;}
 toast(auth.status==='unknown'?'正在確認登入狀態，請稍候再試。':'目前無法確認登入狀態，請重新整理頁面。');return false;
}
async function refreshWorks(){await loadWorks();}
function scheduleCanvasSave(board,delay=350){
 clearTimeout(canvasTimers.get(board.id));
 canvasTimers.set(board.id,setTimeout(async()=>{
  canvasTimers.delete(board.id);
  const previous=canvasSaves.get(board.id)||Promise.resolve();
  const pending=previous.catch(()=>{}).then(async()=>{
   if(board.saveConflict)return;
   const saved=await apiJson(`api/works/${encodeURIComponent(board.id)}/canvas`,{
    method:'PUT',body:{nodes:board.nodes,edges:board.edges,updated_at:board.updated_at}
   });
   // Editor handlers close over node objects; preserve those references after the save.
   board.updated_at=saved.updated_at;
  });
  canvasSaves.set(board.id,pending);
  pending.catch(error=>{
   if(error.status===409)board.saveConflict=true;
   toast(`畫布儲存失敗：${error.message}`);
  });
 },delay));
}
const projectName=id=>projects.find(project=>project.id===id)?.name||'';
const scopeOf=work=>work.project_id||'none';
// Visitors see every public example; members see their own works in the chosen project (and, with the
// switch, other people's public examples too).
function inScope(item){
 if(auth.status!=='signed-in')return true;
 if(!item.is_owner)return showPublicWorks;
 return filter==='all'||scopeOf(item)===filter;
}
function matches(item){
 const words=[item.name,item.type,item.effect,...(item.nodes||[]).map(node=>node.text),...(item.attributes||[]).map(attribute=>`${attribute.name} ${attribute.value}`)];
 return inScope(item)&&(!query||words.filter(Boolean).join(' ').toLowerCase().includes(query));
}
function workTag(work){
 if(!work.is_owner)return '<span class="tag work-tag is-example">公開範例</span>';
 const name=projectName(work.project_id);
 return `<span class="tag work-tag${name?'':' is-loose'}">${name?esc(name):'未分類'}</span>`;
}
function visibility(work){return work.is_owner||auth.status!=='signed-in'?(work.is_public?'公開':'私人'):'別人的公開範例';}
// The chosen project lives in the address (?project=ID), so a reload or a shared link keeps it.
function syncAddress(){
 const url=new URL(location.href);
 if(filter==='all')url.searchParams.delete('project');else url.searchParams.set('project',filter);
 history.replaceState(null,'',url.pathname+url.search+url.hash);
}
function setFilter(next){filter=next;selected=null;linkFrom=null;syncAddress();render();}
// After creating or moving a work, show the project it went to (unless every work is on screen anyway).
function revealScope(work){const scope=scopeOf(work);if(filter!=='all'&&filter!==scope){filter=scope;syncAddress();}}
function defaultProject(){return filter==='none'?'':filter!=='all'?filter:projects[0]?.id||'';}
function projectField(value=defaultProject()){
 const options=projects.map(project=>`<option value="${esc(project.id)}" ${project.id===value?'selected':''}>${esc(project.name)}</option>`).join('');
 return `<label for="project">所屬專案</label><select id="project" name="project_id"><option value="" ${value?'':'selected'}>不屬於任何專案</option>${options}</select>${projects.length?'':'<p class="form-note">還沒有專案？<a href="studio.html#my-projects">到工作室建立</a>後，作品就能放進專案。</p>'}`;
}
function empty(text='還沒有符合條件的內容，試試其他分類或搜尋文字。'){return `<div class="empty">${text}</div>`;}
function openModal(title,html){$('#modal-title').textContent=title;$('#modal-body').innerHTML=html;if(!$('#modal').open)$('#modal').showModal();}
function deckDraftDirty(){const deck=deckDraft&&state.decks.find(item=>item.id===deckDraft.deckId);return Boolean(deck)&&!sameCards(deckDraft.cards,deck.cards);}
function sameCards(a,b){const keys=new Set([...Object.keys(a),...Object.keys(b)]);return [...keys].every(key=>(a[key]||0)===(b[key]||0));}
// Closing the deck editor with typed quantities that are not saved asks first.
function closeModal(force=false){
 if(!force&&deckDraftDirty()&&!confirm('牌組卡牌的數量還沒儲存，確定要關閉嗎？'))return false;
 deckDraft=null;$('#modal').close();return true;
}
function navigate(next){page=PAGES.includes(next)?next:'canvas';location.hash=page;render();}
function renderRootNavigation(){
 const navigation=$('#rootNavigation'),status=$('#rootNavigationStatus');
 // Members get their own projects in the cards above the tools; visitors get the public categories.
 const cards=auth.status==='anonymous'||auth.status==='error'?$('#dashboardCards'):document.createElement('div');
 if(auth.status==='signed-in')renderProjectCards();
 else if(auth.status==='unknown'){$('#dashboardCards').textContent='正在載入…';$('#dashboardCards').setAttribute('aria-busy','true');}
 else{$('#overviewTitle').textContent='公開專案分類';$('#manageProjects').hidden=true;}
 navigation.replaceChildren();cards.replaceChildren();
 if(rootError){
  status.textContent=`分類載入失敗：${rootError}`;
  cards.textContent=`分類載入失敗：${rootError}`;
  cards.setAttribute('aria-busy','false');
  return;
 }
 if(!rootCategories.length){
  status.textContent='正在載入公開分類…';
  cards.textContent='正在載入公開專案分類…';
  cards.setAttribute('aria-busy','true');
  return;
 }
 cards.setAttribute('aria-busy','false');
 status.textContent='選擇分類，檢視公開專案';
 rootCategories.forEach(category=>{
  const navButton=document.createElement('button');
  navButton.type='button';navButton.className='nav-item root-nav-item';
  navButton.dataset.rootCategory=category.cid;
  navButton.setAttribute('aria-pressed',String(rootDetailState?.cid===category.cid));
  const name=document.createElement('span');name.textContent=category.name;
  const count=document.createElement('small');count.textContent=String(category.n);
  navButton.append(name,count);navigation.append(navButton);

  const card=document.createElement('button');
  card.type='button';card.className='dashboard-card';
  card.dataset.rootCategory=category.cid;
  card.setAttribute('aria-pressed',String(rootDetailState?.cid===category.cid));
  const title=document.createElement('strong');title.textContent=category.name;
  const amount=document.createElement('span');amount.textContent=String(category.n);
  card.append(title,amount);cards.append(card);
 });
}
// 我的專案: one card per project with its canvas, card and deck counts; a card picks the project.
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
  counts.textContent=`畫布 ${list.filter(work=>work.kind==='canvas').length} · 卡牌 ${list.filter(work=>work.kind==='card').length} · 牌組 ${list.filter(work=>work.kind==='deck').length}`;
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
function renderScope(){
 const member=auth.status==='signed-in';
 $('#scopeLabel').textContent=!member?'公開範例：登入後就能建立自己的畫布、卡牌和牌組。'
  :filter==='all'?'目前顯示：全部作品':filter==='none'?'目前顯示：未分類的作品':`目前顯示：${projectName(filter)}`;
 const examples=member?[...state.boards,...state.cards,...state.decks].filter(item=>!item.is_owner).length:0;
 $('#publicToggle').hidden=!member;
 $('#show-public').checked=showPublicWorks;
 $('#publicCount').textContent=examples?`（${examples} 件）`:'';
}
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
 const values={genre:{card:'卡牌遊戲',board:'桌上遊戲',video:'電子遊戲'},stage:{idea:'構想',prototype:'原型',playtest:'試玩測試',production:'製作',done:'完成'}};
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
async function loadRootCategory(category){
 const current=++rootDetailGeneration;
 rootDetailState={cid:category.cid,name:category.name,status:'正在載入公開專案…'};
 renderRootNavigation();renderRootDetail();
 try{
  const data=await apiJson(`api/root/co/${encodeURIComponent(category.cid)}`);
  if(current!==rootDetailGeneration)return;
  if(!Array.isArray(data?.items)||data.items.some(item=>!item||typeof item!=='object'||Array.isArray(item))){
   throw new Error('分類資料格式有誤。');
  }
  rootDetailState.items=data.items;
  rootDetailState.status=data.items.length?`${data.items.length} 個公開專案`:'此分類還沒有專案。';
 }catch(error){
  if(current!==rootDetailGeneration)return;
  rootDetailState.status=error.message;
 }
 renderRootNavigation();renderRootDetail();
}
async function loadRootCategories(){
 rootError='';renderRootNavigation();
 try{
  const data=await apiJson('api/root');
  if(!Array.isArray(data?.items)||data.items.some(item=>!item||!Number.isInteger(item.cid)||typeof item.name!=='string'||!Number.isFinite(item.n))){
   throw new Error('公開分類資料格式有誤。');
  }
  rootCategories=data.items;
 }catch(error){rootError=error.message;}
 renderRootNavigation();
}
function render(){
 const info={decks:['卡牌與牌組','YOUR COLLECTION','每一張卡牌，都有無限可能','＋ 新建牌組'],canvas:['靈感畫布','IDEA STUDIO','把遊戲想法，連成一個世界','＋ 新建畫布']}[page];
 $('#breadcrumb').textContent=info[0];$('#section-en').textContent=info[1];$('#section-title').innerHTML=`${info[0]} <span>${info[2]}</span>`;$('#create-button').textContent=info[3];
 document.querySelectorAll('.nav-item').forEach(b=>{b.classList.toggle('active',b.dataset.page===page);b.setAttribute('aria-current',b.dataset.page===page?'page':'false');});
 $('#memberNavigation').hidden=auth.status!=='signed-in';
 renderRootNavigation();renderRootDetail();renderScope();
 if(page==='decks')renderDecks();else renderCanvas();
 renderSearchResults();
}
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
function clearSearch(){query='';$('#search').value='';remoteSearch=null;searchGeneration++;}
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
function privacyField(work){return `<label>公開狀態<select name="is_public"><option value="false" ${work?.is_public?'':'selected'}>私人（只有作者可檢視）</option><option value="true" ${work?.is_public?'selected':''}>公開（所有人可檢視）</option></select></label>`;}
function renderDecks(){
 if(!dataLoaded){$('#content').innerHTML=empty('正在從伺服器載入作品…');return;}
 if(loadError){$('#content').innerHTML=empty(`載入失敗：${esc(loadError)}`);return;}
 const member=auth.status==='signed-in';
 const decks=state.decks.filter(matches),cards=state.cards.filter(matches);
 const where=filter!=='all'&&filter!=='none'?`「${esc(projectName(filter))}」`:'你';
 const attributes=card=>(card.attributes||[]).length?`<p class="card-attrs">${card.attributes.map(item=>`<span class="attr-chip">${esc(item.name)}${item.value?` ${esc(item.value)}`:''}</span>`).join('')}</p>`:'';
 $('#content').innerHTML=`<div class="deck-grid">${decks.map(d=>`<article class="deck-tile"><div class="deck-cover"><span>✧</span><span>♧</span><span>◈</span></div><div class="deck-info">${workTag(d)}<h3>${esc(d.name)}</h3><p>${Object.values(d.cards).reduce((a,b)=>a+b,0)} 張卡牌 · ${Object.keys(d.cards).length} 種搭配 · ${visibility(d)}</p>${canEdit(d)?`<button class="outline" data-deck="${esc(d.id)}">編輯牌組 →</button>`:''}</div></article>`).join('')||empty(member?`${where}還沒有牌組。按「＋ 新建牌組」開始。`:'目前沒有可檢視的牌組。')}</div><div class="subheading"><h3>卡牌收藏 <span class="muted">${cards.length} CARDS</span></h3>${member?'<button class="outline" id="add-card">＋ 新增卡牌</button>':''}</div><div class="card-list">${cards.map(c=>`<div class="card-row"><span class="card-glyph">${esc(c.symbol)}</span><div class="card-main"><strong>${esc(c.name)}</strong><small>${esc(c.type)} · 費用 ${c.cost} · ${visibility(c)}</small>${c.effect?`<p class="card-effect">${esc(c.effect)}</p>`:''}${attributes(c)}</div><div class="row-actions">${workTag(c)}${canEdit(c)?`<button class="outline" data-card="${esc(c.id)}">編輯</button>`:''}</div></div>`).join('')||empty(member?`${where}還沒有卡牌。按「＋ 新增卡牌」開始。`:'目前沒有可檢視的卡牌。')}</div>`;
 $('#add-card')?.addEventListener('click',()=>cardForm());
}
let openDeck=null;  // the deck in the editor, as it was when the editor opened
const findDeck=()=>state.decks.find(deck=>deck.id===openDeck?.id);
const latestDeck=()=>findDeck()||openDeck;
const resetDeckDraft=()=>{deckDraft={deckId:openDeck.id,cards:{...latestDeck().cards}};};
const clampDeckQty=value=>Math.max(0,Math.min(99,Math.trunc(Number(value))||0));
let showOtherCards=false;  // the deck editor's 「也顯示其他專案的卡…」 switch
function deckSummary(){
 if(!deckDraft||!$('#deck-summary'))return;
 const values=Object.values(deckDraft.cards).filter(Boolean),dirty=deckDraftDirty();
 $('#deck-summary').textContent=`共 ${values.reduce((a,b)=>a+b,0)} 張 · ${values.length} 種${dirty?' · 尚未儲存':''}`;
 $('#deck-summary').classList.toggle('is-dirty',dirty);
 $('#deck-save').disabled=!dirty;$('#deck-reset').disabled=!dirty;
}
function setDeckQty(cardId,value){
 const count=clampDeckQty(value);
 if(count)deckDraft.cards[cardId]=count;else delete deckDraft.cards[cardId];
 const input=$(`#deck-cards [data-qty="${CSS.escape(cardId)}"]`);
 if(input&&Number(input.value)!==count)input.value=String(count);
 input?.closest('.card-row')?.classList.toggle('in-deck',count>0);
 deckSummary();
}
function deckCardRow(card){const qty=deckDraft.cards[card.id]||0;return `<div class="card-row${qty?' in-deck':''}"><span class="card-glyph">${esc(card.symbol)}</span><div><strong>${esc(card.name)}</strong><small>${esc(card.type)} · 費用 ${card.cost} · ${canEdit(card)?esc(projectName(card.project_id)||'未分類'):'別人的公開卡'}</small></div><div class="row-actions qty-control"><button type="button" class="icon-button" data-step="${esc(card.id)}" data-delta="-1" aria-label="減少 ${esc(card.name)}">−</button><input class="qty-input" type="number" min="0" max="99" step="1" inputmode="numeric" data-qty="${esc(card.id)}" value="${qty}" aria-label="${esc(card.name)} 的張數"><button type="button" class="icon-button" data-step="${esc(card.id)}" data-delta="1" aria-label="增加 ${esc(card.name)}">＋</button></div></div>`;}
function drawDeckCards(){
 const deck=latestDeck();
 // Your own cards in the deck's project come first (all your cards when the deck has no project);
 // cards of your other projects and other people's public cards wait behind the switch.
 const pool=state.cards.filter(card=>card.is_public||canEdit(card));
 const mine=pool.filter(card=>(canEdit(card)&&(!deck.project_id||card.project_id===deck.project_id))||deckDraft.cards[card.id]||deck.cards[card.id]);
 const others=pool.length-mine.length,shown=showOtherCards?pool:mine;
 $('#deck-public-count').textContent=others?`（${others} 張）`:'';
 $('#deck-show-public').disabled=!others&&!showOtherCards;
 $('#deck-cards').innerHTML=shown.map(deckCardRow).join('')
  ||empty(others?'這個專案還沒有卡牌。先新增卡牌，或勾選上方的選項，使用其他卡牌。':'先新增卡牌，再放進牌組。');
 deckSummary();
}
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
  if(error.status===409){await refreshWorks();toast('牌組剛在其他分頁更新過，已載入最新版本；你輸入的張數還在，請再按一次儲存。');}
  else toast(`牌組卡牌儲存失敗：${error.message}`);
 }finally{if($('#deck-save')){$('#deck-save').textContent='儲存牌組卡牌';deckSummary();}}
}
async function deleteDeck(id){
 if(!confirm('確定刪除這個牌組？'))return;
 try{await apiJson(`api/works/${encodeURIComponent(id)}`,{method:'DELETE'});closeModal(true);await refreshWorks();toast('牌組已刪除。');}catch(error){toast(`刪除失敗：${error.message}`);}
}
// Quantities change on screen only; 「儲存牌組卡牌」 sends them in one request.
function setupDeckCards(d){
 openDeck=d;
 if(deckDraft?.deckId!==d.id)deckDraft={deckId:d.id,cards:{...d.cards}};
 showOtherCards=false;
 drawDeckCards();
 const box=$('#deck-cards');
 $('#deck-show-public').onchange=event=>{showOtherCards=event.target.checked;drawDeckCards();};
 box.onclick=event=>{const button=event.target.closest('[data-step]');if(button)setDeckQty(button.dataset.step,(deckDraft.cards[button.dataset.step]||0)+Number(button.dataset.delta));};
 box.oninput=event=>{const input=event.target.closest('[data-qty]');if(input&&input.value!=='')setDeckQty(input.dataset.qty,input.value);};
 box.addEventListener('change',event=>{const input=event.target.closest('[data-qty]');if(input)setDeckQty(input.dataset.qty,input.value);});
 box.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.matches('[data-qty]')){event.preventDefault();setDeckQty(event.target.dataset.qty,event.target.value);void saveDeckCards();}});
 $('#deck-save').onclick=()=>void saveDeckCards();
 $('#deck-reset').onclick=()=>{resetDeckDraft();drawDeckCards();};
 $('#delete-deck').onclick=()=>void deleteDeck(d.id);
}
function deckForm(id){
 if(!requireLogin())return;
 const d=state.decks.find(deck=>deck.id===id);
 if(id&&!canEdit(d))return toast('只有作品作者可以編輯此牌組。');
 openModal(d?'編輯牌組':'建立你的新牌組',`<form id="deck-form"><label for="name">牌組名稱</label><input id="name" name="name" required maxlength="60" value="${esc(d?.name||'')}">${projectField(d?d.project_id||'':undefined)}${privacyField(d)}<button class="primary">${d?'儲存牌組設定':'建立牌組'}</button></form>${d?`<div class="subheading"><h3>牌組卡牌</h3><button class="danger" id="delete-deck">刪除牌組</button></div><p class="deck-hint">直接輸入張數，或按 − ＋ 調整；改完按一次「儲存牌組卡牌」。</p><label class="public-toggle"><input type="checkbox" id="deck-show-public"> 也顯示其他專案的卡和別人的公開卡<span id="deck-public-count"></span></label><div id="deck-cards"></div><div class="deck-save-bar"><p id="deck-summary" role="status"></p><div class="deck-save-actions"><button type="button" class="outline" id="deck-reset" disabled>還原</button><button type="button" class="primary" id="deck-save" disabled>儲存牌組卡牌</button></div></div>`:''}`);
 $('#deck-form').onsubmit=async e=>{
  e.preventDefault();const values=Object.fromEntries(new FormData(e.target));const body={name:values.name.trim(),project_id:values.project_id||'',is_public:values.is_public==='true'};
  try{
   const saved=d?await apiJson(`api/works/${encodeURIComponent(d.id)}`,{method:'PATCH',body})
    :await apiJson('api/works',{method:'POST',body:{...body,kind:'deck'}});
   revealScope(saved);await refreshWorks();deckForm(saved.id);toast('牌組已儲存。');
  }catch(error){toast(`牌組儲存失敗：${error.message}`);}
 };
 if(d)setupDeckCards(d);
}
// One attribute row: name (攻擊, 稀有度, …) and value (3, 稀有, …).
function attributeRow(item={name:'',value:''}){return `<div class="attr-row"><input name="attr-name" maxlength="20" placeholder="屬性，例如：攻擊" aria-label="屬性名稱" value="${esc(item.name)}"><input name="attr-value" maxlength="40" placeholder="值，例如：3" aria-label="屬性的值" value="${esc(item.value)}"><button type="button" class="icon-button" data-remove-attribute aria-label="移除這個屬性">×</button></div>`;}
function cardForm(id){
 if(!requireLogin())return;
 const card=state.cards.find(item=>item.id===id);
 if(id&&!canEdit(card))return toast('只有作品作者可以編輯此卡牌。');
 openModal(card?'編輯卡牌':'新增卡牌',`<form id="card-form"><label for="name">卡牌名稱</label><input id="name" name="name" required maxlength="60" value="${esc(card?.name||'')}">${projectField(card?card.project_id||'':undefined)}<div class="form-pair"><div><label for="type">卡牌類型</label><input id="type" name="type" list="card-type-list" required maxlength="20" value="${esc(card?.type||'角色')}"><datalist id="card-type-list">${CARD_TYPES.map(type=>`<option value="${type}"></option>`).join('')}</datalist></div><div><label for="cost">使用費用（0–99）</label><input id="cost" name="cost" type="number" min="0" max="99" required value="${card?.cost??1}"></div></div><label for="effect">效果文字</label><textarea id="effect" name="effect" maxlength="500" rows="4" placeholder="例如：所有玩家回復 1 點氧氣。">${esc(card?.effect||'')}</textarea><fieldset class="attr-fieldset"><legend>屬性（選填，最多 ${MAX_ATTRIBUTES} 個）</legend><div id="attr-rows">${(card?.attributes||[]).map(attributeRow).join('')}</div><p class="attr-presets"><span>加入：</span>${ATTRIBUTE_PRESETS.map(name=>`<button type="button" class="chip-button" data-add-attribute="${name}">${name}</button>`).join('')}<button type="button" class="chip-button" data-add-attribute="">＋ 自訂</button></p></fieldset>${privacyField(card)}<div class="form-actions"><button class="primary">儲存卡牌</button>${card?'<button type="button" class="danger" id="delete-card">刪除卡牌</button>':''}</div></form>`);
 $('#card-form').addEventListener('click',event=>{
  const add=event.target.closest('[data-add-attribute]'),remove=event.target.closest('[data-remove-attribute]');
  if(remove){remove.closest('.attr-row').remove();return;}
  if(!add)return;
  if($('#attr-rows').children.length>=MAX_ATTRIBUTES)return toast(`一張卡最多 ${MAX_ATTRIBUTES} 個屬性。`);
  $('#attr-rows').insertAdjacentHTML('beforeend',attributeRow({name:add.dataset.addAttribute,value:''}));
  const row=$('#attr-rows').lastElementChild;row.querySelector(add.dataset.addAttribute?'[name="attr-value"]':'[name="attr-name"]').focus();
 });
 $('#card-form').onsubmit=async event=>{
  event.preventDefault();const data=new FormData(event.currentTarget);
  const attributes=[...document.querySelectorAll('#attr-rows .attr-row')].map(row=>({name:row.querySelector('[name="attr-name"]').value.trim(),value:row.querySelector('[name="attr-value"]').value.trim()})).filter(item=>item.name||item.value);
  if(attributes.some(item=>!item.name))return toast('每個屬性都要有名稱，例如「攻擊」。');
  const body={name:String(data.get('name')).trim(),project_id:String(data.get('project_id')||''),cost:Number(data.get('cost')),card_type:String(data.get('type')).trim(),effect:String(data.get('effect')||'').trim(),attributes,is_public:data.get('is_public')==='true'};
  try{const saved=card?await apiJson(`api/works/${encodeURIComponent(card.id)}`,{method:'PATCH',body}):await apiJson('api/works',{method:'POST',body:{...body,kind:'card'}});closeModal();revealScope(saved);await refreshWorks();toast('卡牌已儲存。');}
  catch(error){toast(`卡牌儲存失敗：${error.message}`);}
 };
 if(card)$('#delete-card').onclick=async()=>{if(!confirm('確定刪除這張卡牌？牌組中的份數也會移除。'))return;try{await apiJson(`api/works/${encodeURIComponent(card.id)}`,{method:'DELETE'});closeModal();await refreshWorks();toast('卡牌已刪除。');}catch(error){toast(`刪除失敗：${error.message}`);}};
}
function currentBoard(){return state.boards.find(b=>b.id===boardId);}
function boardForm(){
 if(!requireLogin())return;
 openModal('開啟一個新想法',`<form id="board-form"><label for="name">畫布名稱</label><input id="name" name="name" required maxlength="60" placeholder="我的遊戲企劃">${projectField()}${privacyField()}<button class="primary">建立畫布</button></form>`);
 $('#board-form').onsubmit=async event=>{
  event.preventDefault();const data=new FormData(event.currentTarget);
  try{const board=await apiJson('api/works',{method:'POST',body:{kind:'canvas',name:String(data.get('name')).trim(),project_id:String(data.get('project_id')||''),is_public:data.get('is_public')==='true'}});closeModal();boardId=board.id;revealScope(board);clearSearch();selected=null;await refreshWorks();}
  catch(error){toast(`畫布建立失敗：${error.message}`);}
 };
}
function renderCanvas(){
 if(!dataLoaded){$('#content').innerHTML=empty('正在從伺服器載入作品…');return;}
 if(loadError){$('#content').innerHTML=empty(`載入失敗：${esc(loadError)}`);return;}
 const boards=state.boards.filter(matches);
 if(!boards.some(board=>board.id===boardId))boardId=boards[0]?.id||null;
 const board=currentBoard();
 if(!board){$('#content').innerHTML=empty(auth.status==='signed-in'?`${filter!=='all'&&filter!=='none'?`「${esc(projectName(filter))}」`:'這裡'}還沒有畫布。按「＋ 新建畫布」開始構思。`:'目前沒有公開畫布。登入後即可建立自己的作品。');return;}
 const editable=canEdit(board);
 $('#content').innerHTML=`<div class="board-tab">${boards.map(item=>`<button data-board="${esc(item.id)}" class="${item.id===boardId?'selected':''}">${esc(item.name)}${item.is_public?' · 公開':' · 私人'}</button>`).join('')}</div>${editable?`<input class="canvas-title" id="board-name" aria-label="畫布名稱" maxlength="60" value="${esc(board.name)}">`:`<h3>${esc(board.name)}</h3>`}<p class="board-meta">${editable?'':workTag(board)} ${board.is_public?'公開作品':'私人作品'}${editable?`<label class="board-project">所屬專案<select id="board-project"><option value="">不屬於任何專案</option>${projects.map(project=>`<option value="${esc(project.id)}" ${project.id===board.project_id?'selected':''}>${esc(project.name)}</option>`).join('')}</select></label>`:''}</p><div class="canvas-toolbar">${editable?`<button data-canvas="idea">＋ 概念節點</button><button data-canvas="note">＋ 便利貼</button><button data-canvas="link">↗ 連線</button><button data-canvas="remove">刪除節點</button><button data-canvas="toggle-visibility">設為${board.is_public?'私人':'公開'}</button><button data-canvas="delete">刪除畫布</button>`:''}<button data-canvas="export">↓ 匯出 PNG</button></div><div class="canvas-viewport"><div class="canvas-board" id="board"><svg aria-hidden="true"></svg></div></div><p class="canvas-help" id="canvas-help">${editable?'拖曳節點頂部可移動位置，文字會自動儲存，節點會跟著文字長高。選取節點後按 Delete 或「刪除節點」即可刪除，刪錯了按「復原」或 Ctrl+Z。連線：先選取起點，按「↗ 連線」，再點選終點。':'公開作品唯讀；登入作者帳號後可編輯。'}</p>`;
 if(editable)$('#board-project').onchange=async event=>{
  try{const saved=await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{project_id:event.target.value}});revealScope(saved);await refreshWorks();toast(saved.project_id?`畫布已放進「${projectName(saved.project_id)}」。`:'畫布已移出專案。');}
  catch(error){toast(`變更專案失敗：${error.message}`);event.target.value=board.project_id||'';}
 };
 if(editable)$('#board-name').onchange=async event=>{
  const name=event.target.value.trim();if(!name){event.target.value=board.name;return;}
  try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{name}});await refreshWorks();}
  catch(error){toast(`畫布名稱儲存失敗：${error.message}`);event.target.value=board.name;}
 };
 drawBoard();
}
// Edges join node centres; a node's size is what the page drew (its height follows the text).
function sizeOf(node){return nodeSizes.get(node.id)||{w:NODE_W,h:NODE_H};}
function centerOf(node){const size=sizeOf(node);return{x:Math.round(node.x+size.w/2),y:Math.round(node.y+size.h/2)};}
const clampPos=(value,size)=>Math.round(Math.max(0,Math.min(BOARD_LIMIT-size,value)));
const nodeKind=node=>node.type==='note'?'便利貼':'概念節點';
const nodeLabel=node=>`${nodeKind(node)}：${node.text}`;
const shortText=text=>{const line=String(text).split('\n').find(item=>item.trim())?.trim()||'空白';return line.length>14?`${line.slice(0,14)}…`:line;};
function drawEdges(){const boardData=currentBoard(),svg=$('#board svg');if(!boardData||!svg)return;svg.innerHTML=boardData.edges.map(([a,z])=>{const n=boardData.nodes.find(node=>node.id===a),m=boardData.nodes.find(node=>node.id===z);if(!n||!m)return '';const p=centerOf(n),q=centerOf(m);return `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke="#b8a4d1" stroke-width="2" stroke-dasharray="5 4"/>`;}).join('');}
// Text never hides inside a small scrolling box: each textarea grows with its text (all reads, then all writes).
function growTexts(areas){areas.forEach(area=>{area.style.height='auto';});const heights=areas.map(area=>area.scrollHeight);areas.forEach((area,index)=>{area.style.height=`${heights[index]}px`;});}
function measureNodes(){document.querySelectorAll('#board .node').forEach(element=>nodeSizes.set(element.dataset.nodeId,{w:element.offsetWidth,h:element.offsetHeight}));}
// The board is at least 690 × 430 and grows to keep every node, plus some room, inside it.
function fitBoard(boardData){
 const board=$('#board');if(!board||!boardData)return;
 let width=BOARD_W,height=BOARD_H;
 boardData.nodes.forEach(node=>{const size=sizeOf(node);width=Math.max(width,node.x+size.w+40);height=Math.max(height,node.y+size.h+40);});
 board.style.width=`${Math.ceil(width)}px`;board.style.height=`${Math.ceil(height)}px`;
}
// A new node goes to the first empty spot in the part of the board on screen, never on top of another node.
function freeSpot(boardData){
 const viewport=$('.canvas-viewport'),board=$('#board');
 const rects=boardData.nodes.map(node=>({x:node.x,y:node.y,...sizeOf(node)}));
 const fits=(x,y)=>rects.every(r=>x+NODE_W+NODE_GAP<=r.x||r.x+r.w+NODE_GAP<=x||y+NODE_H+NODE_GAP<=r.y||r.y+r.h+NODE_GAP<=y);
 const left=Math.round(viewport?.scrollLeft||0),width=viewport?.clientWidth||BOARD_W;
 const top=board?Math.max(0,Math.round((90-board.getBoundingClientRect().top)/12)*12):0;
 const step=NODE_W+NODE_GAP+4,columns=Math.max(1,Math.floor((width-24)/step));
 for(let y=Math.max(24,top);y<=BOARD_LIMIT-NODE_H;y+=12){
  for(let column=0;column<columns;column++){const x=left+24+column*step;if(fits(x,y))return{x,y};}
 }
 return{x:24,y:clampPos(Math.max(24,...rects.map(r=>r.y+r.h+NODE_GAP)),NODE_H)};
}
function drawBoard(){
 const boardData=currentBoard(),board=$('#board');if(!boardData||!board)return;
 board.querySelectorAll('.node').forEach(node=>node.remove());
 const editable=canEdit(boardData),areas=[];
 boardData.nodes.forEach(node=>{
  const element=document.createElement('div');
  element.className=`node ${node.type==='note'?'note':''} ${selected===node.id?'selected':''}`;
  element.dataset.nodeId=node.id;
  element.style.left=node.x+'px';element.style.top=node.y+'px';element.tabIndex=0;element.setAttribute('aria-label',nodeLabel(node));
  element.innerHTML=`<header>⠿ &nbsp; ${node.type==='note'?'NOTE':'CONCEPT'}</header><textarea aria-label="節點內容" maxlength="500" rows="1" ${editable?'':'readonly'}>${esc(node.text)}</textarea>`;
  const text=element.querySelector('textarea');areas.push(text);
  if(editable)text.oninput=event=>{node.text=event.target.value;element.setAttribute('aria-label',nodeLabel(node));const before=sizeOf(node).h;growTexts([text]);nodeSizes.set(node.id,{w:element.offsetWidth,h:element.offsetHeight});if(sizeOf(node).h>before)pushBelow(boardData,node);fitBoard(boardData);drawEdges();scheduleCanvasSave(boardData);};
  // Escape leaves the text and selects the node itself, where Delete and the arrow keys work.
  text.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();element.focus();}});
  element.onpointerdown=event=>{
   if(!editable)return;
   if(linkFrom&&linkFrom!==node.id){if(!boardData.edges.some(edge=>edge.includes(linkFrom)&&edge.includes(node.id)))boardData.edges.push([linkFrom,node.id]);linkFrom=null;scheduleCanvasSave(boardData);drawEdges();$('#canvas-help').textContent='連線已完成。可繼續拖曳或編輯節點。';}
   selected=node.id;board.querySelectorAll('.node').forEach(item=>item.classList.toggle('selected',item===element));
   if(event.target.tagName==='TEXTAREA')return;
   element.focus();event.preventDefault();
   const viewport=$('.canvas-viewport'),x=event.clientX,y=event.clientY,ox=node.x,oy=node.y,startLeft=viewport.scrollLeft,size=sizeOf(node);
   element.setPointerCapture(event.pointerId);
   element.onpointermove=move=>{
    // Near the left or right edge of the frame, the board scrolls along with the node.
    const frame=viewport.getBoundingClientRect();
    if(move.clientX>frame.right-28)viewport.scrollLeft+=14;else if(move.clientX<frame.left+28)viewport.scrollLeft-=14;
    node.x=clampPos(ox+move.clientX-x+viewport.scrollLeft-startLeft,size.w);node.y=clampPos(oy+move.clientY-y,size.h);
    element.style.left=node.x+'px';element.style.top=node.y+'px';fitBoard(boardData);drawEdges();
   };
   element.onpointerup=()=>{element.onpointermove=null;scheduleCanvasSave(boardData,0);};
   element.onpointercancel=()=>{element.onpointermove=null;scheduleCanvasSave(boardData,0);};
  };
  element.onkeydown=event=>{
   if(!editable||event.target.tagName==='TEXTAREA')return;
   if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();removeNode(boardData,node.id,true);return;}
   const moves={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,-10],ArrowDown:[0,10]};if(!moves[event.key])return;
   event.preventDefault();selected=node.id;const size=sizeOf(node);
   node.x=clampPos(node.x+moves[event.key][0],size.w);node.y=clampPos(node.y+moves[event.key][1],size.h);
   element.style.left=node.x+'px';element.style.top=node.y+'px';fitBoard(boardData);drawEdges();scheduleCanvasSave(boardData);
  };
  board.append(element);
 });
 growTexts(areas);measureNodes();fitBoard(boardData);drawEdges();
}
// A node that grows while you type pushes the nodes right below it further down, so it never covers them.
function pushBelow(boardData,source){
 const moved=new Set(),pushers=[source],nodes=[...boardData.nodes].sort((p,q)=>p.y-q.y);
 for(let guard=0;pushers.length&&guard<1000;guard++){
  const a=pushers.shift(),sa=sizeOf(a);
  for(const b of nodes){
   if(b===a||b===source)continue;
   const sb=sizeOf(b);
   if(b.x<a.x+sa.w&&a.x<b.x+sb.w&&b.y>=a.y&&b.y<a.y+sa.h+NODE_GAP){b.y=clampPos(a.y+sa.h+NODE_GAP,sb.h);moved.add(b);pushers.push(b);}
  }
 }
 moved.forEach(node=>{const element=$(`#board [data-node-id="${CSS.escape(node.id)}"]`);if(element)element.style.top=node.y+'px';});
}
// Deleting takes one click; the toast's 「復原」 (or Ctrl+Z) puts the node and its links back.
function removeNode(boardData,nodeId,fromKeyboard=false){
 const index=boardData.nodes.findIndex(node=>node.id===nodeId);if(index<0)return;
 const node=boardData.nodes[index],entry={boardId:boardData.id,node,index,edges:boardData.edges.filter(edge=>edge.includes(nodeId))};
 boardData.nodes.splice(index,1);boardData.edges=boardData.edges.filter(edge=>!edge.includes(nodeId));
 deletedNodes.push(entry);if(deletedNodes.length>30)deletedNodes.shift();
 selected=null;linkFrom=null;drawBoard();scheduleCanvasSave(boardData,0);
 toast(`已刪除${nodeKind(node)}「${shortText(node.text)}」。`,{action:()=>restoreNode(entry)});
 if(fromKeyboard)($('#board .node')||$('[data-canvas="idea"]'))?.focus();
}
function restoreNode(entry){
 const at=deletedNodes.indexOf(entry);if(at<0)return;deletedNodes.splice(at,1);
 const boardData=state.boards.find(board=>board.id===entry.boardId);
 if(!boardData||!canEdit(boardData))return toast('這張畫布已無法編輯，不能復原。');
 if(boardData.nodes.some(node=>node.id===entry.node.id))return;
 if(boardData.nodes.length>=MAX_NODES)return toast(`一張畫布最多 ${MAX_NODES} 個節點，無法復原。`);
 boardData.nodes.splice(Math.min(entry.index,boardData.nodes.length),0,entry.node);
 const ids=new Set(boardData.nodes.map(node=>node.id));
 entry.edges.forEach(([a,z])=>{if(ids.has(a)&&ids.has(z)&&!boardData.edges.some(edge=>edge.includes(a)&&edge.includes(z)))boardData.edges.push([a,z]);});
 scheduleCanvasSave(boardData,0);
 if(page==='canvas'){
  selected=entry.node.id;
  if(boardId!==boardData.id){boardId=boardData.id;renderCanvas();}else drawBoard();
  $(`#board [data-node-id="${CSS.escape(entry.node.id)}"]`)?.focus();
 }
 toast(`已復原${nodeKind(entry.node)}「${shortText(entry.node.text)}」。`);
}
function undoDelete(){const entry=[...deletedNodes].reverse().find(item=>item.boardId===boardId);if(!entry)return false;restoreNode(entry);return true;}
// PNG export: the whole board, every line of text, at up to 2× (smaller for very large boards).
function wrapText(ctx,text,width){const lines=[];String(text).split('\n').forEach(line=>{let row='';for(const char of line){if(row&&ctx.measureText(row+char).width>width){lines.push(row);row='';}row+=char;}lines.push(row);});return lines;}
function boardImage(b){
 const probe=document.createElement('canvas').getContext('2d');probe.font='12px sans-serif';
 const boxes=new Map(b.nodes.map(node=>{const size=sizeOf(node),lines=wrapText(probe,node.text,size.w-24);return [node.id,{w:size.w,h:Math.max(size.h,Math.ceil(52+lines.length*17)),lines}];}));
 let width=BOARD_W,height=BOARD_H;
 b.nodes.forEach(node=>{const box=boxes.get(node.id);width=Math.max(width,node.x+box.w+25);height=Math.max(height,node.y+box.h+25);});
 const scale=Math.min(2,8000/Math.max(width,height+60)),c=document.createElement('canvas');
 c.width=Math.ceil(width*scale);c.height=Math.ceil((height+60)*scale);
 const ctx=c.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle='#faf9fc';ctx.fillRect(0,0,width,height+60);
 ctx.fillStyle='#766482';ctx.font='bold 20px sans-serif';ctx.fillText(b.name,25,35,width-50);ctx.translate(0,60);
 const middle=node=>{const box=boxes.get(node.id);return{x:node.x+box.w/2,y:node.y+box.h/2};};
 ctx.strokeStyle='#b8a4d1';ctx.lineWidth=2;
 b.edges.forEach(([a,z])=>{const n=b.nodes.find(item=>item.id===a),m=b.nodes.find(item=>item.id===z);if(!n||!m)return;const p=middle(n),q=middle(m);ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();});
 b.nodes.forEach(n=>{
  const box=boxes.get(n.id);ctx.fillStyle=n.type==='note'?'#fff1d9':'#ede5f8';ctx.beginPath();ctx.roundRect(n.x,n.y,box.w,box.h,8);ctx.fill();
  ctx.fillStyle='#9a84b0';ctx.font='bold 8px sans-serif';ctx.fillText(n.type==='note'?'NOTE':'CONCEPT',n.x+12,n.y+22);
  ctx.fillStyle='#746080';ctx.font='12px sans-serif';box.lines.forEach((line,index)=>ctx.fillText(line,n.x+12,n.y+46+index*17));
 });
 return c.toDataURL('image/png');
}
async function canvasAction(action){
 const board=currentBoard();if(!board)return;
 if(action!=='export'&&!canEdit(board))return toast('只有作品作者可以修改這張畫布。');
 if(['idea','note'].includes(action)){
  if(board.nodes.length>=MAX_NODES)return toast(`一張畫布最多 ${MAX_NODES} 個節點。`);
  const spot=freeSpot(board);
  const node={id:uid(),text:action==='note'?'寫下待辦事項…':'新的遊戲想法…',x:spot.x,y:spot.y,type:action};
  board.nodes.push(node);selected=node.id;drawBoard();scheduleCanvasSave(board,0);
  // The new node is on screen with its words selected, so typing replaces the placeholder text.
  const element=$(`#board [data-node-id="${CSS.escape(node.id)}"]`);
  element?.scrollIntoView({block:'nearest',inline:'nearest'});
  const text=element?.querySelector('textarea');text?.focus({preventScroll:true});text?.select();
 }else if(action==='link'){
  if(!selected||!board.nodes.some(node=>node.id===selected))return toast('請先點選一個起點節點。');
  linkFrom=selected;$('#canvas-help').textContent='請點選另一個節點，建立連線。';
 }else if(action==='remove'){
  if(!selected||!board.nodes.some(node=>node.id===selected))return toast('請先選取要刪除的節點。');
  removeNode(board,selected);
 }else if(action==='export'){
  const anchor=document.createElement('a');anchor.href=boardImage(board);anchor.download=board.name+'.png';anchor.click();toast('概念圖已匯出為 PNG。');
 }else if(action==='toggle-visibility'){
  try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'PATCH',body:{is_public:!board.is_public}});await refreshWorks();toast(board.is_public?'畫布已設為私人。':'畫布已公開。');}
  catch(error){toast(`變更公開狀態失敗：${error.message}`);}
 }else if(action==='delete'){
  if(!confirm('確定刪除這張畫布與所有節點？'))return;
  try{await apiJson(`api/works/${encodeURIComponent(board.id)}`,{method:'DELETE'});boardId=null;selected=null;linkFrom=null;await refreshWorks();toast('畫布已刪除。');}
  catch(error){toast(`畫布刪除失敗：${error.message}`);}
 }
}
// Delegate dynamic controls so rerendered cards keep working.
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.href){location.href=b.dataset.href;}else if(b.dataset.rootCategory){const category=rootCategories.find(item=>String(item.cid)===b.dataset.rootCategory);if(category)loadRootCategory(category);}else if(b.dataset.page){clearSearch();navigate(b.dataset.page);}else if(b.dataset.projectFilter){setFilter(b.dataset.projectFilter);}else if(b.dataset.deck)deckForm(b.dataset.deck);else if(b.dataset.card)cardForm(b.dataset.card);else if(b.dataset.board){boardId=b.dataset.board;selected=null;linkFrom=null;renderCanvas();}else if(b.dataset.canvas)canvasAction(b.dataset.canvas);});
$('#create-button').onclick=()=>({decks:()=>deckForm(),canvas:boardForm}[page]());
$('#show-public').addEventListener('change',event=>{showPublicWorks=event.target.checked;render();});
$('#close-modal').onclick=()=>closeModal();
// Escape asks too when typed deck quantities are not saved; any close forgets the draft.
$('#modal').addEventListener('cancel',e=>{if(deckDraftDirty()&&!confirm('牌組卡牌的數量還沒儲存，確定要關閉嗎？'))e.preventDefault();});
$('#modal').addEventListener('close',()=>{deckDraft=null;});
$('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeModal();}});
$('#search').oninput=e=>{query=e.target.value.trim().toLowerCase();remoteSearch=null;searchGeneration++;render();};
$('#search').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchData();}});
document.addEventListener('keydown',e=>{
 const typing=['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName);
 if(e.key==='/'&&!typing&&!$('#modal').open){e.preventDefault();$('#search').focus();}
 if(e.key==='Escape')linkFrom=null;
 // Ctrl+Z (⌘Z) brings back the last node deleted on this canvas; inside a text box it stays the text undo.
 if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='z'&&!typing&&page==='canvas'&&!$('#modal').open&&undoDelete())e.preventDefault();
});
window.addEventListener('hashchange',()=>{page=pageFromHash();render();});
page=pageFromHash();render();loadWorks();loadRootCategories();
