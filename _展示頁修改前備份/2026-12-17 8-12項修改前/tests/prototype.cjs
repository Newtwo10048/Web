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
    await page.locator('.canvas-board .node').first().waitFor();
    assert.equal(await page.locator('#breadcrumb').innerText(), '靈感畫布');
    assert.equal(await page.locator('[data-page="forum"], .post, #sort, [data-canvas="share"]').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /社群|論壇|發表文章|留言/);
    await page.screenshot({ path: 'test-results/desktop.png', fullPage: true });
    check('Public design toolbox loads seeded works without removed forum features');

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
    check('A visitor\'s 新建畫布 goes through the shared login and back to the open form');

    const suffix = Date.now();
    const canvasName = `E2E 畫布 ${suffix}`;
    const noteText = `E2E 節點 ${suffix}`;
    await page.locator('#board-form').waitFor();  // already open after the login round trip
    await page.locator('#board-form [name="name"]').fill(canvasName);
    await page.locator('#board-form [name="game"]').selectOption('C');
    await page.locator('#board-form button').click();
    await page.locator('#board-name').waitFor();
    await page.waitForFunction(name => document.querySelector('#board-name')?.value === name, canvasName);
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
    const removed = page.waitForResponse(response => response.url().includes('/canvas') && response.request().method() === 'PUT'
      && !response.request().postDataJSON().nodes.some(node => node.id === removable));
    await page.locator('[data-canvas="remove"]').click();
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
    await page.waitForFunction(name => document.querySelector('#board-name')?.value === name, canvasName);
    const savedAfterReload = await page.evaluate(async ({ name, text }) => {
      const { items } = await fetch('api/works').then(response => response.json());
      const board = items.find(item => item.kind === 'canvas' && item.name === name);
      return board?.nodes.some(node => node.text === text) === true;
    }, { name: canvasName, text: noteText });
    assert(savedAfterReload);
    assert.equal(await page.locator('.node textarea').last().inputValue(), noteText);
    check('A private canvas and node are written through the API and survive reload; nodes find free spots; deletes can be undone');

    await page.locator('#memberNavigation [data-page="decks"]').click();
    const cardName = `E2E 卡牌 ${suffix}`;
    await page.locator('#add-card').click();
    await page.locator('#card-form [name="name"]').fill(cardName);
    await page.locator('#card-form [name="game"]').selectOption('A');
    await page.locator('#card-form [name="cost"]').fill('5');
    await page.locator('#card-form button.primary').click();
    await page.locator('.card-row').filter({ hasText: cardName }).waitFor();

    const deckName = `E2E 牌組 ${suffix}`;
    await page.locator('#create-button').click();
    await page.locator('#deck-form [name="name"]').fill(deckName);
    await page.locator('#deck-form [name="game"]').selectOption('A');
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
    check('Cards and deck composition persist through the API and database; typed quantities are saved in one request');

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
