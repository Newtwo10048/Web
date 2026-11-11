// W09 login/token + W10 cookie lab + layout checks in a real browser.
// Run with Playwright installed (see README). Starts its own server on port 17879 with a temporary database.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-auth-'));
  const port = 17879;
  const base = `http://127.0.0.1:${port}`;
  // Fixed settings: a personal .env (e.g. Google credentials) must not change what this test expects.
  const server = spawn('python', ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, PLAYGROUND_DB: path.join(directory, 'test.sqlite3'), PLAYGROUND_ENV_FILE: path.join(directory, 'none.env'),
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '',
      PLAYGROUND_PUBLIC_URL: '', PLAYGROUND_COOKIE_PATH: '/', PLAYGROUND_COOKIE_SECURE: '1', PLAYGROUND_DEMO_LOGIN: '1' }
  });
  let logs = '';
  server.stderr.on('data', data => logs += data);
  let browser;
  const passed = [], errors = [];
  const check = name => { passed.push(name); console.log('PASS', name); };
  const top = page => page.evaluate(() => scrollTo(0, 0));
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw Error(logs);
      try { if ((await fetch(`${base}/api/auth/config`)).ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    fs.mkdirSync('test-results', { recursive: true });
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));

    // W04 layout: full-width header with login on the right, sidebar beside main, footer under both.
    await page.goto(`${base}/trading.html`);
    await page.locator('#login-link').waitFor();
    const box = selector => page.locator(selector).boundingBox();
    const [header, sidebar, main, footer] = await Promise.all(['.site-header', '#sidebar', '#main', '.site-footer'].map(box));
    assert.equal(header.x, 0);
    assert.equal(header.width, 1440);
    assert(sidebar.y >= header.height - 1 && main.x >= sidebar.width - 1);
    await page.locator('.site-footer').scrollIntoViewIfNeeded();
    assert.equal(Math.round((await box('.site-footer')).width), 1440);
    assert.equal(await page.locator('#member-navigation button').count(), 0);
    assert.equal(await page.evaluate(async () => (await fetch('api/member/menu')).status), 401);
    check('W04 layout: header and footer span the page; member area empty and 401 before login');

    await page.locator('#sidebar [data-view="auth"]').click();
    assert.equal(await page.locator('#google-login').getAttribute('aria-disabled'), 'true');
    assert.match(await page.locator('#google-hint').innerText(), /GOOGLE_CLIENT_ID/);
    let loginPosts = 0;
    page.on('request', request => { if (request.url().endsWith('/api/auth/demo-login')) loginPosts++; });
    await page.locator('#login-email').fill('not-an-email');
    await page.locator('#login-password').fill('short');
    await page.locator('#login-form button[type=submit]').click();
    assert.equal(await page.locator('#login-email').getAttribute('aria-invalid'), 'true');
    assert.match(await page.locator('#login-password-error').innerText(), /8/);
    assert.equal(loginPosts, 0);
    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('#session-box').waitFor();
    const name = await page.locator('#session-name').innerText();
    assert.match(name, /^示範玩家 [0-9A-F]{4}$/);
    assert.match(await page.locator('#account-button').innerText(), new RegExp(name));
    assert(!(await page.evaluate(() => document.cookie)).includes('s112321008_playground_session'), 'session cookie must be HttpOnly');
    const cookie = (await context.cookies()).find(item => item.name === 's112321008_playground_session');
    assert(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax' && cookie.path === '/');
    await page.locator('#member-navigation [data-view="my-listings"]').waitFor();
    assert.equal(await page.locator('#member-navigation button').count(), 2);
    assert(!(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).includes('practice-only-123'));
    await top(page);
    await page.screenshot({ path: 'test-results/w09-login.png', fullPage: true });
    check('W09 Task 1/2: login validation, demo login, HttpOnly session cookie, member menu appears');

    await page.locator('#token-issue').click();
    await page.locator('#token-output').waitFor();
    assert.equal(await page.locator('#token-string span').count(), 3);
    const payload = JSON.parse(await page.locator('#token-payload').innerText());
    assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'iss', 'role', 'sub']);
    const expectations = [['valid', '200'], ['admin', '403'], ['tampered', '401'], ['missing', '401']];
    for (const [index, [test, status]] of expectations.entries()) {
      await page.locator(`[data-token-test="${test}"]`).click();
      // One new log entry per request (the token issue itself was entry #1).
      await page.waitForFunction(([expected, count]) => document.querySelectorAll('#token-log li').length === count &&
        document.querySelector('#token-log li .result-status').textContent.startsWith(expected), [status, index + 2]);
    }
    const statuses = await page.locator('#token-log .result-status').allInnerTexts();
    assert.deepEqual(statuses.slice(0, 4).map(text => text.slice(0, 3)), ['401', '401', '403', '200']);
    assert(!(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).includes('eyJ'), 'token stays in memory only');
    await top(page);
    await page.screenshot({ path: 'test-results/w09-token.png', fullPage: true });
    check('W09 JWT lab: 200 with token, 403 for role, 401 when tampered or missing; token not stored');

    await page.locator('.sidebar-note [data-publish]').click();
    await page.locator('#listing-name').fill('Member Card');
    await page.locator('#listing-price').fill('42');
    await page.locator('#listing-form button[type=submit]').click();
    await page.locator('#listing-dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#member-navigation [data-view="my-listings"] small')?.textContent === '1');
    await page.locator('#member-navigation [data-view="my-listings"]').click();
    await page.getByRole('cell', { name: 'Member Card', exact: true }).waitFor();
    await page.locator('#sidebar [data-view="market"]').click();
    await page.locator('#market-search').fill('Member Card');
    assert.match(await page.locator('.listing-card .card-seller').innerText(), /我的示範刊登/);
    await page.locator('#market-search').fill('');
    check('W09 member area: listing published while signed in belongs to the account');

    await page.locator('#account-button').click();
    await page.locator('#account-menu a', { hasText: '個人設定' }).click();
    await page.locator('#account-content').waitFor();
    assert.equal(new URL(page.url()).hash, '#account');
    await page.locator('#profile-display_name').fill('');
    await page.locator('#profile-form button[type=submit]').click();
    assert.equal(await page.locator('#profile-display_name').getAttribute('aria-invalid'), 'true');
    await page.locator('#profile-display_name').fill('卡牌同學 <b>x</b>');
    await page.locator('#profile-form button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#account-button')?.textContent.includes('卡牌同學 <b>x</b>'));
    assert.equal(await page.locator('#account-button b').count(), 0);
    assert.match(await page.locator('#account-data').innerText(), /示範登入不保存/);
    await top(page);
    await page.screenshot({ path: 'test-results/w09-account.png', fullPage: true });
    check('W09 PDPA: settings shows stored data, display name correction updates header as text');

    await page.locator('#sidebar [data-view="cookies"]').click();
    await page.locator('#storage-nickname').fill('卡牌新手');
    for (const kind of ['local', 'session', 'cookie']) await page.locator(`[data-store="${kind}"]`).click();
    assert.deepEqual(await page.locator('#storage-rows .stored-value').allInnerTexts(), ['卡牌新手', '卡牌新手', '卡牌新手']);
    await page.reload();
    await page.locator('#cookie-panel').waitFor();
    assert.equal(await page.locator('#storage-rows .stored-value').count(), 3, 'all three survive a reload in the same tab');
    const second = await context.newPage();
    await second.goto(`${base}/trading.html#cookies`);
    await second.locator('#storage-rows tr').first().waitFor();
    assert.deepEqual(await second.locator('#storage-rows .stored-value').allInnerTexts(), ['卡牌新手', '卡牌新手']);
    assert.equal(await second.locator('#storage-rows tr:nth-child(2) .empty-value').count(), 1, 'sessionStorage is per tab');
    await second.close();
    await page.locator('#storage-echo').click();
    await page.waitForFunction(() => /卡牌新手/.test(document.querySelector('#storage-echo-result').textContent));
    assert.match(await page.locator('#storage-echo-result').innerText(), /s112321008_playground_session/);
    check('W10 Task 1: LocalStorage, SessionStorage and Cookie behave differently across reload and tabs');

    await page.locator('[data-cookie-lab="set"]').click();
    await page.waitForFunction(() => /HttpOnly; Secure; SameSite=Lax/.test(document.querySelector('#set-cookie-output').textContent));
    await page.locator('[data-cookie-lab="read"]').click();
    await page.waitForFunction(() => document.querySelector('#cookie-log li .result-message')?.textContent.includes('HttpOnly'));
    await page.locator('[data-cookie-lab="echo"]').click();
    await page.waitForFunction(() => document.querySelector('#cookie-log li .result-message')?.textContent.includes('仍會送到伺服器'));
    assert(!(await page.evaluate(() => document.cookie)).includes('s112321008_playground_lab'));
    await page.locator('[data-csrf-test="missing"]').click();
    await page.waitForFunction(() => document.querySelector('#csrf-log li .result-status')?.textContent.startsWith('403'));
    await page.locator('[data-csrf-test="valid"]').click();
    await page.waitForFunction(() => document.querySelector('#csrf-log li .result-status')?.textContent.startsWith('200'));
    await page.locator('[data-toggle="devtools-steps"]').click();
    assert.equal(await page.locator('[data-toggle="devtools-steps"]').getAttribute('aria-expanded'), 'true');
    assert(await page.locator('#devtools-steps').isVisible());
    assert.match(await page.locator('#cookie-policy').innerText(), /s112321008_playground_session/);
    await top(page);
    await page.screenshot({ path: 'test-results/w10-cookie-lab.png', fullPage: true });
    check('W10 Task 2/4: Set-Cookie attributes, HttpOnly hidden from JS but sent, CSRF 403 vs 200');

    await page.goto(`${base}/index.html`);
    await page.locator('#account-button').waitFor();
    assert.match(await page.locator('#account-button').innerText(), /卡牌同學/);
    assert.equal(await page.locator('#account-menu a').getAttribute('href'), 'trading.html#account');
    await page.screenshot({ path: 'test-results/layout-index-signed-in.png' });
    check('Session cookie keeps the login across pages (community home shows the account)');

    const token = await page.evaluate(async () => {
      const me = await (await fetch('api/auth/me')).json();
      return (await (await fetch('api/auth/token', { method: 'POST', headers: { 'X-CSRF-Token': me.csrf_token } })).json()).token;
    });
    await page.locator('#account-button').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#account-menu').isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'account-button');
    await page.locator('#account-button').click();
    await page.locator('#logout-button').click();
    await page.locator('#logout-dialog').waitFor();
    await Promise.all([page.waitForEvent('load'), page.locator('#confirm-logout').click()]);
    await page.locator('#login-link').waitFor();
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/me')).status), 401);
    assert(!(await context.cookies()).some(item => item.name === 's112321008_playground_session'));
    const stillValid = await page.evaluate(async value => (await fetch('api/token-lab/profile', { headers: { Authorization: `Bearer ${value}` } })).status, token);
    assert.equal(stillValid, 200, 'a JWT stays valid until exp even after logout');
    check('Logout: confirm dialog, server session deleted, cookie cleared; stateless JWT still valid until exp');

    await page.goto(`${base}/trading.html?login_error=state#auth`);
    await page.locator('#login-message').waitFor();
    assert.match(await page.locator('#login-message').innerText(), /state/);
    assert.equal(new URL(page.url()).search, '');
    await page.goto(`${base}/api/auth/google/login`);
    await page.waitForURL(/trading\.html#auth$/);
    assert.match(await page.locator('#login-message').innerText(), /GOOGLE_CLIENT_ID/);
    check('OAuth redirect results are explained and removed from the address bar');

    await page.setViewportSize({ width: 390, height: 844 });
    for (const view of ['market', 'auth', 'account', 'cookies', 'overview']) {
      await page.goto(`${base}/trading.html#${view}`);
      await page.locator(`#${view === 'market' ? 'market' : view === 'cookies' ? 'cookie' : view}-panel`).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll on ${view}`);
      const headerBox = await page.locator('.site-header').boundingBox();
      assert(headerBox.height <= 70, 'mobile header stays one row');
    }
    await page.locator('#menu-toggle').click();
    assert(await page.locator('#sidebar [data-view="cookies"]').isVisible());
    await page.keyboard.press('Escape');
    await page.goto(`${base}/trading.html#auth`);
    await page.screenshot({ path: 'test-results/w09-mobile.png', fullPage: true });
    await page.goto(`${base}/index.html`);
    await page.locator('.post').first().waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    check('Mobile: one-row header, drawer navigation, no horizontal overflow, no JavaScript errors');
  } finally {
    fs.mkdirSync('test-results', { recursive: true });
    fs.writeFileSync('test-results/w09-w10-report.json', JSON.stringify({ passed, errors }, null, 2));
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
