const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
 const page=await context.newPage(),errors=[],passed=[];
 page.on('pageerror',e=>errors.push(e.message));
 const check=(name)=>{passed.push(name);console.log('PASS '+name)};
 const persisted=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('playground-v1')));
 const click=s=>page.locator(s).click();
 const close=()=>click('#close-modal');
 try {
 await page.goto(process.env.BASE_URL||'http://127.0.0.1:7777/');
 await page.locator('.canvas-board .node').first().waitFor();assert.equal(await page.locator('#breadcrumb').innerText(),'靈感畫布');
 assert.equal(await page.locator('[data-page="forum"], .post, #sort, [data-canvas="share"]').count(),0);
 assert.doesNotMatch(await page.locator('body').innerText(),/社群|論壇|發表文章|留言/);
 await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'test-results/desktop.png',fullPage:true});check('Initial desktop render opens the canvas with no forum features');
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('playground-v1'))||structuredClone(seed);s.posts=[{id:'old',title:'舊文章'}];localStorage.setItem('playground-v1',JSON.stringify(s));});
 await page.goto((process.env.BASE_URL||'http://127.0.0.1:7777/')+'#forum');await page.reload();await page.locator('.canvas-board .node').first().waitFor();
 assert.equal(await page.locator('#breadcrumb').innerText(),'靈感畫布');assert(!('posts' in await persisted()));assert((await persisted()).boards.length>0);check('Old #forum links and saved posts are cleaned up');
 await click('.nav-item[data-page="decks"]');await click('[data-filter="B"]');assert.equal(await page.locator('.deck-tile').count(),1);
 await page.locator('#search').fill('不存在的測試字串');assert.equal(await page.locator('.card-row').count(),0);await page.locator('#search').fill('');await click('[data-filter="all"]');check('Game and search filters');
 await click('.nav-item[data-page="decks"]');await click('#add-card');await page.locator('#name').fill('測試卡牌');await page.locator('#game').selectOption('A');await page.locator('#cost').fill('5');await click('#card-form .primary');
 await click('#create-button');await page.locator('#name').fill('測試牌組');await click('#deck-form .primary');const row=page.locator('#deck-cards .card-row').filter({hasText:'測試卡牌'});await row.getByRole('button',{name:'增加 測試卡牌',exact:true}).click();await row.getByRole('button',{name:'增加 測試卡牌',exact:true}).click();await row.getByRole('button',{name:'減少 測試卡牌',exact:true}).click();
 let data=await persisted();const card=data.cards.find(c=>c.name==='測試卡牌');assert.equal(data.decks.find(d=>d.name==='測試牌組').cards[card.id],1);assert.equal(await page.locator('#deck-cards').getByText('月光旅人').count(),0);await close();check('Create card and deck, adjust counts, enforce game domain');
 await page.locator('.card-row').filter({hasText:'測試卡牌'}).getByRole('button',{name:'編輯'}).click();await page.locator('#name').fill('已更新測試卡牌');await click('#card-form .primary');await page.locator('.card-row').filter({hasText:'已更新測試卡牌'}).getByRole('button',{name:'編輯'}).click();await click('#delete-card');data=await persisted();assert(!data.cards.some(c=>c.id===card.id));assert(!data.decks.find(d=>d.name==='測試牌組').cards[card.id]);check('Card edit and deletion remove deck references');
 await click('.nav-item[data-page="canvas"]');await click('[data-filter="all"]');await click('#create-button');await page.locator('#name').fill('測試概念圖');await page.locator('#game').selectOption('C');await click('#board-form .primary');await click('[data-canvas="idea"]');await page.locator('.node textarea').fill('核心玩法：探索');await click('[data-canvas="note"]');await page.locator('.node textarea').last().fill('下一步：設計關卡');
 const header=page.locator('.node header').first();await header.scrollIntoViewIfNeeded();const r=await header.boundingBox();await page.mouse.move(r.x+20,r.y+5);await page.mouse.down();await page.mouse.move(r.x+100,r.y+85,{steps:8});await page.mouse.up();data=await persisted();assert.equal(data.boards.find(b=>b.name==='測試概念圖').nodes[0].x,130);
 await click('[data-canvas="link"]');await page.locator('.node header').last().click();assert.equal((await persisted()).boards.find(b=>b.name==='測試概念圖').edges.length,1);check('Canvas nodes, editing, dragging and connections');
 const downloadPromise=page.waitForEvent('download');await click('[data-canvas="export"]');const download=await downloadPromise;await download.saveAs('test-results/canvas.png');assert(fs.statSync('test-results/canvas.png').size>1000);check('PNG download');
 await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'test-results/canvas-editor.png',fullPage:true});await page.reload();await page.getByRole('button',{name:'測試概念圖',exact:true}).waitFor();assert.equal((await persisted()).boards.find(b=>b.name==='測試概念圖').nodes.length,2);check('Canvas persistence after reload');
 await page.setViewportSize({width:390,height:844});await click('[data-filter="all"]');await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await click('.nav-item[data-page="decks"]');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await click('.nav-item[data-page="canvas"]');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));check('Mobile navigation and no page overflow in all sections');
 await page.getByRole('button',{name:'測試概念圖',exact:true}).click();await page.locator('.node header').last().click();await click('[data-canvas="remove"]');data=await persisted();assert.equal(data.boards.find(b=>b.name==='測試概念圖').nodes.length,1);assert.equal(data.boards.find(b=>b.name==='測試概念圖').edges.length,0);check('Delete node removes its connections');
 assert.deepEqual(errors,[]);check('No JavaScript runtime errors');
 } catch(e){await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'test-results/failure.png',fullPage:true});throw e;}
 finally {fs.writeFileSync('test-results/report.json',JSON.stringify({passed,errors},null,2));await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});

