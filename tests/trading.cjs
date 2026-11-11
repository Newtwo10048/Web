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

    await page.locator('.sidebar-note [data-publish]').click();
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
    await page.locator('.sidebar-note [data-publish]').click();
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
    await page.locator('[data-view="overview"]').click();
    await page.locator('#overview-table tbody tr').first().waitFor();
    assert.equal(await page.locator('#overview-cards button').count(), 3);
    const categoryResponse = page.waitForResponse(response => response.url().endsWith('/api/root/co/3'));
    await page.locator('#category-nav [data-category="3"]').click();
    await categoryResponse;
    await page.waitForFunction(() => document.querySelector('#overview-status').textContent === '3 筆公開刊登');
    assert.equal(await page.locator('#overview-table th').count(), 4);
    assert.equal(await page.locator('#overview-table tbody tr').count(), 3);
    await page.locator('#overview-cards [data-category="2"]').click();
    await page.waitForFunction(() => document.querySelector('#overview-status').textContent === '6 筆公開刊登');
    check('W07: shared summary navigation and cards fetch four-column category data');

    let releaseCategory, categoryReady;
    const categoryGate = new Promise(resolve => releaseCategory = resolve);
    const categoryCaptured = new Promise(resolve => categoryReady = resolve);
    await page.route('**/api/root/co/2', async route => {
      const response = await route.fetch(); categoryReady(); await categoryGate; await route.fulfill({ response });
    });
    await page.locator('#overview-cards [data-category="2"]').click();
    await categoryCaptured;
    await page.locator('#overview-cards [data-category="3"]').click();
    await page.waitForFunction(() => document.querySelector('#overview-status').textContent === '3 筆公開刊登');
    const staleDone = page.waitForResponse(response => response.url().endsWith('/api/root/co/2'));
    releaseCategory(); await staleDone;
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#overview-table tbody tr').count(), 3);
    await page.unroute('**/api/root/co/2');
    await page.route('**/api/root/co/3', route => route.fulfill({ json: { items: [] } }));
    await page.locator('#overview-cards [data-category="3"]').click();
    await page.getByText('此分類尚無刊登。', { exact: true }).waitFor();
    await page.unroute('**/api/root/co/3');
    await page.route('**/api/root', route => route.fulfill({ status: 503, json: { detail: '統計暫停服務' } }));
    await page.locator('#refresh-overview').click();
    await page.getByText('統計暫停服務', { exact: true }).waitFor();
    await page.unroute('**/api/root');
    await page.locator('#refresh-overview').click();
    await page.waitForFunction(() => document.querySelector('#overview-status').textContent === '3 筆公開刊登');
    check('W07: stale responses ignored; empty and failed categories recover');

    await page.locator('[data-view="registration"]').click();
    let registrationPosts = 0;
    page.on('request', request => { if (request.url().endsWith('/api/forms/registration-check')) registrationPosts++; });
    await page.locator('#registration-form button').click();
    assert.equal(await page.locator('#registration-username').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#registration-username').evaluate(el => el === document.activeElement), true);
    await page.locator('#registration-username').fill('甲');
    await page.locator('#registration-email').fill('not-email');
    await page.locator('#registration-password').fill('short');
    await page.locator('#registration-form button').click();
    assert.match(await page.locator('#registration-username-error').innerText(), /2/);
    assert.match(await page.locator('#registration-email-error').innerText(), /Email/);
    assert.match(await page.locator('#registration-password-error').innerText(), /8/);
    assert.equal(registrationPosts, 0);
    const xss = '<img src=x onerror=alert(1)>';
    await page.locator('#registration-username').fill(` ${xss} `);
    await page.locator('#registration-email').fill('learner@example.com');
    await page.locator('#registration-password').fill('fake-password-123');
    await page.locator('#registration-form button').click();
    await page.waitForFunction(() => document.querySelector('#registration-result').textContent.includes('驗證成功'));
    assert.match(await page.locator('#registration-result').innerText(), /<img/);
    assert.equal(await page.locator('#registration-result img').count(), 0);
    assert.equal(await page.locator('#registration-password').inputValue(), '');
    assert.equal(registrationPosts, 1);
    assert(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('fake-password-123'));
    check('W08: inline validation blocks invalid POST; safe text output; password cleared and not persisted');
    await page.locator('.sidebar-note [data-publish]').click();
    await page.locator('#listing-name').fill('   ');
    await page.locator('#listing-price').fill('0');
    await page.locator('#listing-form button[type=submit]').click();
    assert.match(await page.locator('#listing-name-error').innerText(), /必填/);
    assert.match(await page.locator('#listing-price-error').innerText(), /範圍/);
    await page.keyboard.press('Escape');
    check('W08: existing listing form displays field errors');
    await page.locator('[data-view="overview"]').click();
    await page.locator('#overview-table tbody tr').first().waitFor();
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: 'test-results/trading-w07-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: 'test-results/trading-w07-mobile.png', fullPage: true });
    await page.locator('#menu-toggle').click();
    await page.locator('[data-view="registration"]').click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: 'test-results/trading-w08-mobile.png', fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('[data-view="market"]').click();
    fs.mkdirSync('test-results', { recursive: true });
    await page.evaluate(() => scrollTo(0, 0));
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
    await page.evaluate(() => scrollTo(0, 0));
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
