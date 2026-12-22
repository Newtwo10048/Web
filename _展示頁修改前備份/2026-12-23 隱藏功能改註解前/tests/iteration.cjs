// Regression: prototype readiness, playtest-to-task tracking, verification, and historical releases.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-iteration-'));
  const base = 'http://127.0.0.1:17881';
  const server = spawn('python', ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', '17881'], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, PLAYGROUND_DB: path.join(directory, 'test.sqlite3'), PLAYGROUND_ENV_FILE: path.join(directory, 'none.env'),
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PLAYGROUND_PUBLIC_URL: '', PLAYGROUND_COOKIE_PATH: '/',
      PLAYGROUND_COOKIE_SECURE: '1', PLAYGROUND_DEMO_LOGIN: '1' }
  });
  let browser, logs = '';
  server.stderr.on('data', value => logs += value);
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      try { ready = (await fetch(`${base}/api/root`)).ok; } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert(ready, logs);
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/`);
    await page.evaluate(() => localStorage.setItem('playground-sidebar-collapsed', '1'));
    await page.reload();
    await page.locator('#memberNavigation [data-global-destination="canvas"]').waitFor();
    const mobileSidebar = await page.locator('#memberNavigation [data-global-destination="canvas"] .sidebar-item-label')
      .evaluate(label => ({ position: getComputedStyle(label).position, fontSize: getComputedStyle(label).fontSize }));
    assert.notEqual(mobileSidebar.position, 'absolute', 'mobile sidebar keeps labels visible despite a saved desktop collapse preference');
    assert.notEqual(mobileSidebar.fontSize, '0px', 'mobile sidebar does not collapse navigation text');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(() => Math.round(document.querySelector('.sidebar').getBoundingClientRect().width) === 64);
    assert.equal(await page.locator('#memberNavigation [data-global-destination="canvas"] .sidebar-item-label')
      .evaluate(label => getComputedStyle(label).position), 'absolute', 'desktop collapse remains icon-only');
    await page.evaluate(() => localStorage.removeItem('playground-sidebar-collapsed'));
    await page.goto(`${base}/studio.html#auth`);
    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    await page.waitForURL(/#my-projects$/);

    await page.locator('#make-sample').click();
    await page.locator('#sample-guide').waitFor();
    assert.match(await page.locator('#sample-guide').innerText(), /完成一次迭代/);
    await page.locator('#close-sample-guide').click();
    assert.equal(await page.locator('#sample-guide').isHidden(), true);

    const workspaceTabs = ['kanban', 'ideas', 'assets', 'playtests', 'devlog', 'progress', 'team', 'source', 'today'];
    const showTab = async tab => {
      await page.evaluate(tab => { location.hash = tab; }, tab);
      await page.locator(`#panel-${tab}`).waitFor();
    };
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await page.setViewportSize({ width: 2560, height: 1300 });
    for (const tab of workspaceTabs) {
      await showTab(tab);
      assert(await noOverflow(), `wide desktop ${tab} has no horizontal overflow`);
    }
    await showTab('kanban');
    const wide = await page.evaluate(() => ({
      sidebar: document.querySelector('#sidebar').getBoundingClientRect().right,
      board: document.querySelector('#kanban-board').getBoundingClientRect().toJSON(),
      columns: [...document.querySelectorAll('.kanban-column')].map(column => column.getBoundingClientRect().toJSON())
    }));
    assert(wide.board.left - wide.sidebar < 50 && 2560 - wide.board.right < 60, 'the board fills the available width beside the sidebar');
    assert(wide.columns.every(column => column.width > 650 && column.top === wide.columns[0].top), 'all three wide columns share the available width');
    await showTab('ideas');
    assert(await page.locator('#gdd-sections').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length === 2));
    await showTab('playtests');
    assert(await page.locator('#panel-playtests').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length === 2));
    if (process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR) {
      for (const tab of ['kanban', 'ideas', 'playtests', 'progress']) {
        await showTab(tab);
        await page.screenshot({ path: path.join(process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR, `workspace-${tab}-wide.png`) });
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of workspaceTabs) {
      await showTab(tab);
      assert(await noOverflow(), `mobile ${tab} has no horizontal overflow`);
    }
    await showTab('kanban');
    assert(await page.locator('#kanban-board').evaluate(board => getComputedStyle(board).gridTemplateColumns.split(' ').length === 1));
    await page.setViewportSize({ width: 1440, height: 1000 });
    console.log('PASS Wide monitor workspace fills the available width and phone layouts remain single-column without overflow');

    const api = (url, method = 'GET', body) => page.evaluate(async ({ url, method, body }) => {
      const user = await (await fetch('api/auth/me')).json();
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrf_token },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      if (!response.ok) throw Error(JSON.stringify(result));
      return result;
    }, { url, method, body });
    const project = await api('api/projects', 'POST', { name: '迭代測試', genre: 'card', stage: 'prototype' });
    const root = `api/projects/${project.id}`;
    const card = await api('api/works', 'POST', { kind: 'card', project_id: project.id, name: '氧氣', cost: 2 });
    await page.goto(`${base}/project.html?id=${project.id}`);
    await page.locator('#tab-assets').waitFor();
    await page.locator('#tab-assets').click();
    assert.equal(await page.locator('#panel-assets #asset-list').count(), 1);
    assert.equal(await page.locator('#panel-ideas #asset-list').count(), 0);
    await page.locator('#tab-today').click();
    await page.getByRole('button', { name: '確認原型已可遊玩' }).click();
    await page.getByRole('button', { name: '記錄一場試玩', exact: true }).click();
    await page.locator('#playtest-form [name="decisions"]').fill('氧氣費用太高');
    await page.locator('#playtest-submit').click();
    await page.locator('#playtest-list [data-task-from]').click();
    await page.locator('#playtest-list [data-review-task]').click();
    await page.locator('[data-issue-severity]').selectOption('major');
    await page.locator('[data-issue-frequency]').selectOption('often');
    await page.locator('[data-add-card-ref]').selectOption(card.id);
    const saved = page.waitForResponse(response => response.url().includes('/tasks/') && response.request().method() === 'PATCH');
    await page.locator('[data-save-task]').click();
    assert.equal((await saved).status(), 200);
    const tasks = await api(`${root}/tasks`);
    assert.equal(tasks.items[0].refs[0].work_id, card.id);
    assert.equal(tasks.items[0].issue_severity, 'major');
    await api(`api/works/${card.id}`, 'PATCH', { cost: 1, reason: '降低試玩費用' });
    await api(`${root}/tasks/${tasks.items[0].id}`, 'PATCH', { status: 'done', updated_at: tasks.updated_at });
    await page.goto(`${base}/project.html?id=${project.id}`);
    await page.getByRole('button', { name: '記錄驗證試玩' }).click();
    await page.locator('#add-followup').click();
    await page.locator('[data-followup-task]').selectOption(tasks.items[0].id);
    await page.locator('[data-followup-outcome]').selectOption('unchanged');
    await page.locator('[data-followup-note]').fill('仍然太貴');
    await page.locator('#playtest-submit').click();
    await page.getByText('前次修改的驗證結果').waitFor();
    await page.locator('[data-reopen-issue]').click();
    await page.waitForFunction(() => !document.querySelector('[data-reopen-issue]'));
    const reopened = await api(`${root}/tasks`);
    assert.equal(reopened.items[0].status, 'todo');
    await api(`${root}/tasks/${tasks.items[0].id}`, 'PATCH', { status: 'done', updated_at: reopened.updated_at });
    await page.goto(`${base}/project.html?id=${project.id}`);
    await page.getByRole('button', { name: '記錄驗證試玩' }).click();
    await page.locator('#add-followup').click();
    await page.locator('[data-followup-task]').selectOption(tasks.items[0].id);
    await page.locator('[data-followup-outcome]').selectOption('resolved');
    await page.locator('[data-followup-note]').fill('兩位玩家都能使用氧氣');
    await page.locator('#playtest-submit').click();
    await page.getByText('兩位玩家都能使用氧氣').waitFor();
    await page.locator('#tab-progress').click();
    await page.locator('#version-current button').click();
    await page.locator('#finish-form [name="is_release"]').check();
    await page.locator('#finish-form [name="known_issues"]').fill('美術尚未定稿');
    await page.locator('#finish-submit').click();
    await page.locator('#finish-dialog').waitFor({ state: 'hidden' });
    await page.locator('#version-list').getByText('v0.1 · 正式發佈').waitFor();
    await api(`api/works/${card.id}`, 'PATCH', { cost: 3 });
    await api(`${root}/versions/finish`, 'POST', { number: 2 });
    await page.reload();
    await page.locator('#version-list [data-version-open]').first().click();
    await page.locator('#version-comparison select').selectOption({ label: 'v0.1' });
    await page.getByText(/費用：1 → 3/).waitFor();
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('PASS Guide, prototype readiness, task issue fields, card references, follow-up playtest and version comparison');

    await api(`${root}`, 'PATCH', { is_public: true });
    await api(`api/works/${card.id}`, 'PATCH', { is_public: true });
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('.project-card').filter({ hasText: '迭代測試' }).locator('[data-toggle-public]').click();
    await page.locator('#private-works-dialog').waitFor();
    assert.equal(await page.locator('#private-works-list li').innerText(), '卡牌 · 氧氣');
    await page.locator('#private-works-dialog [data-close]').click();
    console.log('PASS Hiding a project identifies the individually public works');

    await page.goto(`${base}/project.html?id=${project.id}#devlog`);
    await page.locator('#devlog-form').waitFor();
    await page.locator('#devlog-form [name="title"]').fill('圖片日誌');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    await page.locator('#log-upload-image').setInputFiles({ name: 'iteration.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.querySelector('#devlog-form [name="text"]').value.includes('[[image:'));
    await page.locator('#log-preview-toggle').click();
    await page.locator('#log-preview img').waitFor();
    await page.locator('#devlog-submit').click();
    await page.locator('#devlog-list .log-image').waitFor();
    await page.locator('#log-pick-image').click();
    await page.locator('#log-image-picker button').first().click();
    assert.match(await page.locator('#devlog-form [name="text"]').inputValue(), /\[\[image:/);
    await page.locator('#devlog-form [name="text"]').fill('');
    console.log('PASS Log image upload, shared asset selection, insertion and preview');

    await page.goto(`${base}/quick.html`);
    await page.locator('#quick-form').waitFor();
    await page.evaluate(() => localStorage.setItem('playground-quick-queue', JSON.stringify([
      { id: 'lost-project-idea', project_id: 'missing-project', text: '必須保留的點子', kind: 'task' }
    ])));
    await page.reload();
    await page.locator('#quick-pending-list textarea').waitFor();
    assert.equal(await page.locator('#quick-pending-list textarea').inputValue(), '必須保留的點子');
    await page.locator('#quick-retry').click();
    await page.locator('#quick-pending-list').getByText(/找不到/).waitFor();
    assert.equal(await page.locator('#quick-pending-list textarea').inputValue(), '必須保留的點子');
    console.log('PASS Failed offline queue synchronization retains the text for recovery');
    assert.equal(errors.length, 0, errors.join('\n'));
  } finally {
    await browser?.close();
    server.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
