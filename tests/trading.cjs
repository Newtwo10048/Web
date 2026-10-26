// Run with Playwright installed, or set NODE_PATH to the bundled packages directory.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-trade-'));
  const port = 17878;
  const base = `http://127.0.0.1:${port}`;
  const server = spawn('python', ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true,
    env: { ...process.env, PLAYGROUND_DB: path.join(directory, 'test.sqlite3') }, stdio: 'pipe'
  });
  let logs = '';
  server.stderr.on('data', data => logs += data);
  let browser;
  const passed = [], errors = [];
  const check = name => { passed.push(name); console.log('PASS', name); };
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw Error(logs);
      try { if ((await fetch(`${base}/api/trade/listings`)).ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/trading.html`);
    await page.getByRole('heading', { name: /讓下一張好牌/ }).waitFor({ timeout: 5000 });
    await page.locator('.listing-card').nth(5).waitFor();
    assert.equal(await page.locator('.listing-card').count(), 6);
    await page.locator('#market-search').fill('Lightning');
    assert.equal(await page.locator('.listing-card').count(), 1);
    await page.locator('[data-favorite="demo-1"]').click();
    assert.equal(await page.locator('[data-favorite="demo-1"]').getAttribute('aria-pressed'), 'true');
    await page.reload();
    await page.locator('[data-view="favorites"]').click();
    await page.locator('.listing-card').waitFor();
    assert.equal(await page.locator('.listing-card').count(), 1);
    await page.locator('[data-open="demo-1"]').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#detail-dialog').evaluate(el => el.open), false);
    check('W05: search, favorites persistence, detail Escape');

    await page.locator('[data-view="market"]').click();
    await page.locator('#kind-filter').selectOption('exchange');
    assert.equal(await page.locator('.listing-card').count(), 2);
    await page.locator('[data-open="demo-2"]').click();
    await page.locator('#request-offer').fill('Island × 2');
    await page.locator('#request-message').fill('<img src=x onerror=alert(1)> 保留為文字');
    await page.locator('#request-form button[type=submit]').click();
    await page.locator('#detail-dialog').waitFor({ state: 'hidden' });
    await page.locator('[data-view="requests"]').click();
    await page.locator('[data-cancel]').waitFor();
    assert.match(await page.locator('#request-list').innerText(), /Island × 2/);
    assert.equal(await page.locator('#request-list img').count(), 0);
    await page.reload();
    await page.locator('[data-view="requests"]').click();
    await page.locator('[data-cancel]').click();
    await page.getByText('已取消', { exact: true }).waitFor();
    check('W06: real POST/GET/DELETE, persistence, text-safe rendering');

    const catalog = '**/api.scryfall.com/cards/search?*';
    await page.route(catalog, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      object: 'list', total_cards: 1, has_more: false,
      data: [{ object: 'card', id: 'fixture', name: 'Test Card', type_line: 'Creature', set_name: 'Test Set', scryfall_uri: 'https://scryfall.com/card/test' }]
    }) }));
    await page.locator('[data-view="catalog"]').click();
    await page.locator('#catalog-query').fill('Test Card');
    await page.locator('#catalog-form button').click();
    await page.locator('[data-import]').click();
    assert.equal(await page.locator('#listing-name').inputValue(), 'Test Card');
    await page.locator('#listing-price').fill('99');
    await page.locator('#listing-form button[type=submit]').click();
    await page.locator('#listing-dialog').waitFor({ state: 'hidden' });
    await page.locator('#market-search').fill('Test Card');
    await page.locator('.listing-card').waitFor();
    assert.equal(await page.locator('.listing-card').count(), 1);
    await page.locator('.listing-card [data-open]').click();
    assert(await page.locator('#request-form button[type=submit]').isDisabled());
    await page.keyboard.press('Escape');
    check('External JSON renders; catalog selection publishes through local API; own listing protected');

    await page.locator('[data-publish]').last().click();
    await page.locator('#listing-name').fill('Exchange validation card');
    await page.locator('#listing-price').fill('0');
    await page.locator('#listing-kind').selectOption('exchange');
    await page.locator('#listing-wanted').fill('Island');
    assert(await page.locator('#listing-form').evaluate(form => form.checkValidity()), 'Hidden sale price must not block exchange publication');
    await page.locator('#listing-form button[type=submit]').click();
    await page.locator('#listing-dialog').waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Exchange validation card', exact: true }).waitFor();
    check('Exchange publication ignores invalid inactive sale price');

    let releaseSnapshot, snapshotReady;
    const gate = new Promise(resolve => releaseSnapshot = resolve);
    const captured = new Promise(resolve => snapshotReady = resolve);
    let intercepted = false;
    const staleSnapshot = async route => {
      if (route.request().method() !== 'GET' || intercepted) return route.continue();
      intercepted = true;
      const response = await route.fetch();
      snapshotReady();
      await gate;
      await route.fulfill({ response });
    };
    await page.route('**/api/trade/listings', staleSnapshot);
    await page.locator('#refresh-market').click();
    await captured;
    await page.locator('[data-publish]').last().click();
    await page.locator('#listing-name').fill('Refresh race card');
    await page.locator('#listing-price').fill('17');
    await page.locator('#listing-form button[type=submit]').click();
    await page.locator('#listing-dialog').waitFor({ state: 'hidden' });
    releaseSnapshot();
    await page.getByRole('heading', { name: 'Refresh race card', exact: true }).waitFor();
    await page.unroute('**/api/trade/listings', staleSnapshot);
    check('Publishing during pending GET refreshes a fresh post-publication snapshot');

    for (const [status, body, expected] of [
      [404, '{"object":"error"}', /沒有找到/],
      [429, '{"object":"error"}', /頻繁/],
      [200, 'not-json', /格式/],
      [200, '{"data":[{}]}', /格式/]
    ]) {
      await page.unroute(catalog);
      await page.route(catalog, route => route.fulfill({ status, contentType: 'application/json', body }));
      await page.locator('[data-view="catalog"]').click();
      await page.locator('#catalog-query').fill(`test-${status}-${body.length}`);
      await page.locator('#catalog-form button').click();
      await page.waitForFunction(() => !document.querySelector('#catalog-form button').disabled);
      assert.match(await page.locator('#catalog-status').innerText(), expected);
      assert.equal(await page.locator('.catalog-card').count(), 0);
    }
    await page.unroute(catalog);
    await page.route(catalog, route => route.abort('failed'));
    await page.locator('#catalog-form button').click();
    await page.waitForFunction(() => !document.querySelector('#catalog-form button').disabled);
    assert.match(await page.locator('#catalog-status').innerText(), /網路|CORS/);
    check('External 404, 429, malformed JSON, invalid schema and network failure recover');

    await page.route('**/api/trade/listings', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"測試暫停服務"}' }));
    await page.locator('[data-view="market"]').click();
    await page.locator('#refresh-market').click();
    await page.getByText('測試暫停服務', { exact: false }).waitFor();
    await page.unroute('**/api/trade/listings');
    await page.locator('#refresh-market').click();
    await page.locator('.listing-card').first().waitFor();
    await page.locator('#market-search').fill('');
    await page.locator('#kind-filter').selectOption('all');
    check('Local HTTP failure shown and manual refresh recovers');
    await page.route('**/slow-course-test', async route => {
      await new Promise(resolve => setTimeout(resolve, 200));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }).catch(() => {});
    });
    const timeoutMessage = await page.evaluate(async () => {
      const { fetchJson } = await import('./js/trade-api.js');
      try { await fetchJson('slow-course-test', {}, 30); return 'unexpected success'; }
      catch (error) { return error.message; }
    });
    assert.match(timeoutMessage, /逾時/);
    check('Timeout aborts a slow request with a readable error');
    fs.mkdirSync('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/trading-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#menu-toggle').click();
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');
    await page.locator('.listing-card [data-open]').first().click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.keyboard.press('Escape');
    await page.screenshot({ path: 'test-results/trading-mobile.png', fullPage: true });
    assert.deepEqual(errors, []);
    check('Mobile sidebar, dialog, no page overflow or JavaScript exceptions');
  } finally {
    fs.mkdirSync('test-results', { recursive: true });
    fs.writeFileSync('test-results/trading-report.json', JSON.stringify({ passed, errors }, null, 2));
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
