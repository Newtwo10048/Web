// Verify the signed-in toolkit flow through the browser, API, and SQLite.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-toolbox-'));
  const port = 17880;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn('python', ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, PLAYGROUND_DB: path.join(directory, 'test.sqlite3'), PLAYGROUND_ENV_FILE: path.join(directory, 'none.env'),
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PLAYGROUND_PUBLIC_URL: '', PLAYGROUND_COOKIE_PATH: '/',
      PLAYGROUND_COOKIE_SECURE: '1', PLAYGROUND_DEMO_LOGIN: '1' }
  });
  let logs = '';
  server.stderr.on('data', data => logs += data);
  let browser, page;
  const passed = [], errors = [];
  const check = name => { passed.push(name); console.log('PASS', name); };

  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw Error(logs);
      try {
        ready = (await fetch(`${base}/api/root`)).ok;
        if (ready) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert(ready, `server did not start: ${logs}`);

    fs.mkdirSync('test-results', { recursive: true });
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(`${base}/`);
    // Sidebar labels get the rest of the row: an icon rule must never squeeze them to one character.
    await page.locator('.site-nav .sidebar-item-label').first().waitFor();
    const labelWidths = await page.locator('.site-nav .sidebar-item-label').evaluateAll(labels => labels.map(label => label.scrollWidth - label.clientWidth));
    assert(labelWidths.every(cut => cut <= 1), `sidebar labels are not cut off (${labelWidths})`);
    await page.locator('.canvas-board .node').first().waitFor();
    const globalItems = ['my-projects', 'my-showcase', 'canvas', 'decks', 'account'];
    assert.deepEqual(await page.locator('[data-global-destination]').evaluateAll(items => items.map(item => item.dataset.globalDestination)), globalItems);
    assert.equal(await page.locator('#breadcrumb').innerText(), '靈感畫布');
    assert.equal(await page.locator('[data-page="forum"], .post, #sort, [data-canvas="share"]').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /社群|論壇|發表文章|留言/);
    const sidebarMetrics = await page.evaluate(() => {
      const sidebar = document.querySelector('.sidebar');
      const item = document.querySelector('.site-nav > a');
      return {
        width: sidebar.getBoundingClientRect().width,
        configuredWidth: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')),
        itemHeight: item.getBoundingClientRect().height,
      };
    });
    assert.equal(sidebarMetrics.width, sidebarMetrics.configuredWidth, 'toolbox sidebar follows the shared resizable width');
    assert(sidebarMetrics.itemHeight >= 40 && sidebarMetrics.itemHeight <= 44,
      'toolbox navigation rows stay within the shared compact height');
    await page.screenshot({ path: 'test-results/desktop.png', fullPage: true });
    check('Public design toolbox loads seeded works without removed forum features');
    check('Toolbox sidebar follows the shared width and compact navigation sizing');

    await page.evaluate(() => localStorage.setItem('playground-v1', JSON.stringify({ posts: [{ id: 'old' }] })));
    await page.goto(`${base}/#forum`);
    await page.reload();
    await page.locator('.canvas-board .node').first().waitFor();
    assert.equal(await page.locator('#breadcrumb').innerText(), '靈感畫布');
    assert.equal(await page.evaluate(() => localStorage.getItem('playground-v1')), null);
    check('Old forum links fall back to the canvas and obsolete browser data is cleared');

    // A visitor can start right away: 「＋ 新建畫布」 goes to the login and back to the open form.
    await page.goto(`${base}/#canvas`);
    await page.locator('.canvas-board .node').first().waitFor();
    assert.equal(await page.locator('#create-button').isVisible(), true);
    await page.locator('#create-button').click();
    await page.waitForURL(/studio\.html\?next=index\.html%3Fnew%3Dcanvas%23canvas#auth$/);
    await page.locator('#login-form').waitFor();
    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    await page.waitForURL(/index\.html/);
    await page.locator('#board-form').waitFor();
    await page.waitForFunction(() => location.search === '' && location.hash === '#canvas');
    await page.locator('#account-button').waitFor();
    await page.locator('#memberNavigation [data-page="decks"]').waitFor();
    assert.deepEqual(await page.locator('[data-global-destination]').evaluateAll(items => items.map(item => item.dataset.globalDestination)), globalItems, 'toolbox navigation remains present after login');
    check('A visitor\'s 新建畫布 goes through the shared login and back to the open form');

    const suffix = Date.now();
    const canvasName = `E2E 畫布 ${suffix}`;
    const noteText = `E2E 節點 ${suffix}`;
    // Works belong to the member's projects: a new account has none yet, so the form says where to make one.
    await page.locator('#board-form').waitFor();  // already open after the login round trip
    assert.equal(await page.locator('#board-form [name="project_id"]').inputValue(), '');
    await page.locator('#board-form .form-note a[href="studio.html#my-projects"]').waitFor();
    const projectName = `E2E 專案 ${suffix}`;
    const projectId = await page.evaluate(async name => {
      const { csrfHeaders } = await import('./js/api.js');
      const response = await fetch('api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', ...csrfHeaders() },
        body: JSON.stringify({ name, genre: 'card' }) });
      return (await response.json()).id;
    }, projectName);
    assert(projectId);
    await page.goto(`${base}/?project=${projectId}#canvas`);
    await page.locator('#dashboardCards .project-pick[aria-pressed="true"]').filter({ hasText: projectName }).waitFor();
    // The chosen project card says what is shown; no repeated 「目前顯示」 line, categories or public-example switch.
    assert(await page.locator('#scopeLabel').isHidden());
    assert(await page.locator('#rootNavigation').isHidden());
    assert(await page.locator('#publicToggle').isHidden());
    await page.locator('#create-button').click();
    await page.locator('#board-form').waitFor();
    assert.equal(await page.locator('#board-form [name="project_id"]').inputValue(), projectId, 'new works start in the project being viewed');
    await page.locator('#board-form [name="name"]').fill(canvasName);
    await page.locator('#board-form button').click();
    await page.locator('.board-tab button.selected').filter({ hasText: canvasName }).waitFor();
    assert.equal(await page.locator('#board-name, .canvas-title').count(), 0, 'the name shows once, in its tab');
    const canvasSaveFor = text => response => {
      const request = response.request();
      if (!response.url().includes('/canvas') || request.method() !== 'PUT') return false;
      return response.status() === 200 && request.postDataJSON().nodes.some(node => node.text === text);
    };
    const initialNodeSave = page.waitForResponse(canvasSaveFor('新的遊戲想法…'));
    await page.locator('[data-canvas="idea"]').click();
    await initialNodeSave;
    // New nodes go to empty spots instead of a diagonal pile.
    for (const kind of ['idea', 'note', 'idea']) {
      const saved = page.waitForResponse(response => response.url().includes('/canvas') && response.request().method() === 'PUT');
      await page.locator(`[data-canvas="${kind}"]`).click();
      await saved;
    }
    const nodeBoxes = await page.locator('.canvas-board .node').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    assert.equal(nodeBoxes.length, 4);
    nodeBoxes.forEach((a, index) => nodeBoxes.slice(index + 1).forEach(b => assert(
      a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, 'new nodes do not overlap')));
    // Deleting a node can be undone from the message at the bottom.
    const removable = await page.locator('.canvas-board .node').last().getAttribute('data-node-id');
    await page.locator('.canvas-board .node').last().locator('header').click();
    // Like Canva, the selection bar floats inside the board frame, right above or below the chosen node.
    const barBox = await page.locator('.canvas-frame > #node-bar').boundingBox();
    const chosenBox = await page.locator('.canvas-board .node').last().boundingBox();
    assert(Math.abs(barBox.y - (chosenBox.y + chosenBox.height)) < 24 || Math.abs(barBox.y + barBox.height - chosenBox.y) < 24,
      'the selection bar sits next to the selected node');
    assert(await page.locator('.canvas-toolbar [data-canvas="snapshot"]').isHidden(), 'rarer board actions wait in 「⋯ 更多」');
    const removed = page.waitForResponse(response => response.url().includes('/canvas') && response.request().method() === 'PUT'
      && !response.request().postDataJSON().nodes.some(node => node.id === removable));
    await page.locator('#node-bar [data-node-act="delete"]').click();
    await removed;
    const restoredNode = page.waitForResponse(response => response.url().includes('/canvas') && response.request().method() === 'PUT'
      && response.request().postDataJSON().nodes.some(node => node.id === removable));
    await page.locator('#toast .toast-action').click();
    await restoredNode;
    assert.equal(await page.locator(`.canvas-board .node[data-node-id="${removable}"]`).count(), 1);
    const nodeSave = page.waitForResponse(canvasSaveFor(noteText));
    await page.locator('.node textarea').last().fill(noteText);
    const savedCanvas = await nodeSave;
    assert((await savedCanvas.json()).nodes.some(node => node.text === noteText));
    await page.reload();
    await page.locator('.board-tab button.selected').filter({ hasText: canvasName }).waitFor();
    const savedAfterReload = await page.evaluate(async ({ name, text }) => {
      const { items } = await fetch('api/works').then(response => response.json());
      const board = items.find(item => item.kind === 'canvas' && item.name === name);
      return board?.nodes.some(node => node.text === text) === true;
    }, { name: canvasName, text: noteText });
    assert(savedAfterReload);
    assert.equal(await page.locator('.node textarea').last().inputValue(), noteText);
    assert.equal(await page.locator('#board-project').inputValue(), projectId);
    check('A private canvas in a project and its nodes are written through the API and survive reload; nodes find free spots; deletes can be undone');

    await page.locator('#memberNavigation [data-page="decks"]').click();
    const cardName = `E2E 卡牌 ${suffix}`;
    await page.locator('#add-card').click();
    await page.locator('#card-form [name="name"]').fill(cardName);
    assert.equal(await page.locator('#card-form [name="project_id"]').inputValue(), projectId);
    await page.locator('#card-form [name="type"]').fill('遺物');  // any type, not only the suggested ones
    await page.locator('#card-form [name="cost"]').fill('5');
    await page.locator('#card-form [name="effect"]').fill('抽兩張牌，\n然後棄一張。');
    await page.locator('#card-form .cf-more > summary').click();
    await page.locator('#card-form [data-add-attribute="攻擊"]').click();
    await page.locator('#attr-rows .attr-row').last().locator('[name="attr-value"]').fill('3');
    await page.locator('#card-form [data-add-attribute=""]').click();
    await page.locator('#attr-rows .attr-row').last().locator('[name="attr-name"]').fill('陣營');
    await page.locator('#attr-rows .attr-row').last().locator('[name="attr-value"]').fill('月面');
    await page.locator('#card-form button.primary').click();
    await page.locator('.card-row').filter({ hasText: cardName }).waitFor();
    const savedCard = await page.evaluate(async name => {
      const { items } = await fetch('api/works').then(response => response.json());
      return items.find(item => item.kind === 'card' && item.name === name);
    }, cardName);
    assert.equal(savedCard.project_id, projectId);
    assert.equal(savedCard.type, '遺物');
    assert.equal(savedCard.effect, '抽兩張牌，\n然後棄一張。');
    assert.deepEqual(savedCard.attributes, [{ name: '攻擊', value: '3' }, { name: '陣營', value: '月面' }]);
    const cardText = await page.locator('.card-row').filter({ hasText: cardName }).innerText();
    assert.match(cardText, /遺物/);
    assert.match(cardText, /攻擊\s*3/);

    const deckName = `E2E 牌組 ${suffix}`;
    await page.locator('#create-button').click();
    await page.locator('#deck-form [name="name"]').fill(deckName);
    assert.equal(await page.locator('#deck-form [name="project_id"]').inputValue(), projectId);
    await page.locator('#deck-form button.primary').click();
    await page.locator(`#deck-cards button[aria-label="增加 ${cardName}"]`).waitFor();
    // Own cards first: the public example cards wait behind a switch.
    assert.equal(await page.locator('#deck-cards .card-row').count(), 1);
    await page.locator('#deck-show-public').check();
    assert(await page.locator('#deck-cards .card-row').count() > 1);
    await page.locator('#deck-show-public').uncheck();
    let deckPuts = 0;
    const countDeckPuts = request => { if (request.method() === 'PUT' && request.url().endsWith('/deck')) deckPuts++; };
    page.on('request', countDeckPuts);
    await page.locator(`#deck-cards button[aria-label="增加 ${cardName}"]`).click();
    await page.locator(`#deck-cards [aria-label="${cardName} 的張數"]`).fill('3');
    assert.match(await page.locator('#deck-summary').innerText(), /共 3 張 · 1 種 · 尚未儲存/);
    assert.equal(deckPuts, 0, 'quantities are saved together, not on every click');
    await page.locator('#deck-save').click();
    await page.waitForFunction(async ({ deckName: name, cardName: card }) => {
      const { items } = await fetch('api/works').then(response => response.json());
      const deck = items.find(item => item.kind === 'deck' && item.name === name);
      const savedCard = items.find(item => item.kind === 'card' && item.name === card);
      return Boolean(deck && savedCard && deck.cards[savedCard.id] === 3);
    }, { deckName, cardName });
    assert.equal(deckPuts, 1);
    page.off('request', countDeckPuts);
    await page.waitForFunction(() => !document.querySelector('#deck-summary').textContent.includes('尚未儲存'));
    await page.locator('#close-modal').click();
    await page.locator('.deck-tile').filter({ hasText: deckName }).waitFor();
    assert.match(await page.locator('.deck-tile').filter({ hasText: deckName }).innerText(), /3 張卡牌/);
    // The project card on top counts what is in the project.
    assert.match(await page.locator('#dashboardCards .project-pick').filter({ hasText: projectName }).innerText(), /畫布 1 · 卡牌 1 · 牌組 1/);
    check('Cards (type, effect, attributes) and deck composition persist in the project; typed quantities are saved in one request');

    await page.setViewportSize({ width: 390, height: 844 });
    for (const view of ['canvas', 'decks']) {
      await page.locator(`#memberNavigation [data-page="${view}"]`).click();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll on ${view}`);
    }
    await page.screenshot({ path: 'test-results/mobile.png', fullPage: true });
    assert.deepEqual(errors, []);
    check('Mobile layouts fit and no uncaught JavaScript errors occur');
  } catch (error) {
    if (browser && page) await page.screenshot({ path: 'test-results/failure.png', fullPage: true });
    throw error;
  } finally {
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.mkdirSync('test-results', { recursive: true });
    fs.writeFileSync('test-results/report.json', JSON.stringify({ passed, errors }, null, 2));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
