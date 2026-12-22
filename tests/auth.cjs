// Verify the app sign-in flow and that removed course pages are no longer exposed.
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
  const server = spawn('python', ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, PLAYGROUND_DB: path.join(directory, 'test.sqlite3'), PLAYGROUND_ENV_FILE: path.join(directory, 'none.env'),
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PLAYGROUND_PUBLIC_URL: '', PLAYGROUND_COOKIE_PATH: '/',
      PLAYGROUND_COOKIE_SECURE: '1', PLAYGROUND_DEMO_LOGIN: '1' }
  });
  let logs = '';
  server.stderr.on('data', data => logs += data);
  let browser;
  const errors = [];
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw Error(logs);
      try {
        ready = (await fetch(`${base}/api/auth/config`)).ok;
        if (ready) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert(ready, `server did not start: ${logs}`);
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(`${base}/studio.html`);
    await page.locator('#login-link').waitFor();
    const sidebarText = await page.locator('#sidebar').innerText();
    assert.doesNotMatch(sidebarText, /課程實作|W08|W09|W10|W11|W12|Cookie 實驗室|登入與 Token/);
    assert.equal(await page.locator('#sidebar [data-view="registration"]').count(), 0);
    assert.equal(await page.locator('#registration-form').evaluate(form => form.closest('#auth-panel') !== null), true);
    assert.equal(await page.locator('#sidebar [data-view="cookies"]').count(), 0);
    assert.equal(await page.locator('#cookie-panel, #token-output').count(), 0);
    assert.equal(await page.locator('#sidebar [data-view="auth"]').count(), 0);
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/token')).status), 404);
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/token', { method: 'POST' })).status), 405);
    assert.equal(await page.evaluate(async () => (await fetch('api/token-lab/profile')).status), 404);
    assert.equal(await page.evaluate(async () => (await fetch('api/cookie-lab/echo')).status), 404);
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/csrf-check', { method: 'POST' })).status), 405);

    await page.locator('#login-link').click();
    await page.locator('#login-form').waitFor();
    assert.equal(await page.locator('#google-login').getAttribute('aria-disabled'), 'true');
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/me')).status), 401);
    // The login page leads with the one real sign-in; the course practice is folded under 「課程練習」.
    assert.equal(await page.locator('#auth-labs').evaluate(details => details.open), false);
    assert.equal(await page.locator('#auth-panel form').evaluateAll(forms => forms.filter(form => form.checkVisibility()).length), 1);
    await page.locator('#auth-labs > summary').click();
    await page.locator('#simulate-login').click();
    assert.match(await page.locator('#simulation-status').innerText(), /模擬登入成功/);
    assert.match(await page.locator('#simulation-token').innerText(), /^demo-token-/);
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/me')).status), 401);
    assert.equal(await page.locator('#login-link').count(), 1);
    await page.locator('#simulate-logout').click();
    assert.equal(await page.locator('#simulation-token-row').isHidden(), true);
    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    await page.waitForURL(/studio\.html#my-projects$/);  // 登入後自動打開工作室
    assert.match(await page.locator('#account-button .account-name').textContent(), /^示範玩家 [0-9A-F]{4}$/);
    assert(!(await page.evaluate(() => document.cookie)).includes('s112321008_playground_session'));
    await page.locator('#member-navigation [data-view="my-projects"]').waitFor();
    assert.doesNotMatch(await page.locator('#my-projects-panel').innerText(), /api\//, 'no API paths in the interface');
    // A demo identity is told before logging out that its data goes too, and can download a copy first.
    await page.locator('#account-button').click();
    assert.match(await page.locator('#account-menu').innerText(), /示範身分：登出後資料會刪除/);
    await page.locator('#logout-button').click();
    await page.locator('#logout-dialog[open]').waitFor();
    assert.match(await page.locator('#logout-title').innerText(), /示範資料會刪除/);
    assert.equal(await page.locator('#confirm-logout').innerText(), '刪除資料並登出');
    const backup = page.waitForEvent('download');
    await page.locator('#logout-download').click();
    const backupFile = JSON.parse(fs.readFileSync(await (await backup).path(), 'utf8'));
    assert.equal(backupFile.format, 'playground-export');
    assert(!JSON.stringify(backupFile).includes('csrf'), 'the backup has no CSRF token');
    await page.locator('#logout-dialog button', { hasText: '取消' }).click();
    assert.equal(await page.evaluate(async () => (await fetch('api/auth/me')).status), 200, 'cancel keeps the session');
    await page.locator('#member-navigation [data-view="account"]').click();
    await page.locator('#account-labs').waitFor();
    assert.equal(await page.locator('#account-labs').evaluate(details => details.open), false);
    await page.locator('#account-labs > summary').click();
    await page.locator('#storage-title').waitFor();
    await page.locator('#nickname').fill('測試暱稱');
    for (const kind of ['local', 'session', 'cookie']) {
      await page.locator(`[data-save="${kind}"]`).click();
      assert.equal(await page.locator(`#${kind}-value`).innerText(), '測試暱稱');
    }
    await page.reload();
    await page.locator('#account-labs > summary').click();
    await page.locator('#storage-title').waitFor();
    for (const kind of ['local', 'session', 'cookie']) {
      assert.equal(await page.locator(`#${kind}-value`).innerText(), '測試暱稱');
    }
    await page.locator('#set-http-cookie').click();
    await page.getByText('API 收到 HttpOnly Cookie。', { exact: true }).waitFor();
    assert(!(await page.evaluate(() => document.cookie)).includes('_profile_cookie_demo'));
    await page.locator('#clear-http-cookie').click();
    await page.getByText('練習 Cookie 已清除。', { exact: true }).waitFor();

    await page.goto(`${base}/studio.html#auth`);
    await page.locator('#auth-labs > summary').click();
    await page.locator('#registration-form button').click();
    assert.equal(await page.locator('#registration-username').getAttribute('aria-invalid'), 'true');
    await page.locator('#registration-username').fill('練習者');
    await page.locator('#registration-email').fill('learner@example.com');
    await page.locator('#registration-password').fill('fake-password-123');
    await page.locator('#registration-form button').click();
    await page.getByText(/驗證成功；此練習不建立帳號/, { exact: false }).waitFor();
    assert.equal(await page.locator('#registration-password').inputValue(), '');

    await page.goto(`${base}/studio.html?login_error=state#auth`);
    await page.locator('#login-message').waitFor();
    assert.match(await page.locator('#login-message').innerText(), /state/);
    assert.equal(new URL(page.url()).search, '');

    // 【停用】手機預覽
    // await page.goto(`${base}/preview.html`);
    // const previewOptions = await page.locator('#preview-page').innerText();
    // assert.doesNotMatch(previewOptions, /W08|W09|W10|Cookie/);
    // assert.match(previewOptions, /展示頁：我的展示頁/);
    // await page.waitForFunction(() => /專案工作區/.test(document.querySelector('#workspace-pages').textContent));
    // 【停用結束】手機預覽

    await page.setViewportSize({ width: 390, height: 844 });
    for (const view of ['overview', 'auth', 'account', 'my-projects']) {
      await page.goto(`${base}/studio.html#${view}`);
      await page.locator(`#${view === 'auth' ? 'auth' : view}-panel`).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll on ${view}`);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
