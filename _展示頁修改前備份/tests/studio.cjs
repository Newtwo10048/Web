// Design studio (studio.html) in a real browser: old-link redirect, overview, login form validation,
// personal-data practice, design projects (create / edit / delete) and the mobile layout.
// Run with Playwright installed (see README). Starts its own server on port 17878 with a temporary database.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-studio-'));
  const port = 17878;
  const base = `http://127.0.0.1:${port}`;
  // Fixed settings: a personal .env must not change what this test expects.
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
  const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const statusIs = (page, text) => page.waitForFunction(expected => document.querySelector('#overview-status').textContent === expected, text);
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw Error(logs);
      try { if ((await fetch(`${base}/api/root`)).ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    fs.mkdirSync('test-results', { recursive: true });
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(`${base}/trading.html#my-listings`);
    await page.waitForURL(/studio\.html#my-projects$/);
    await page.goto(`${base}/trading.html?login_error=state#auth`);
    await page.waitForURL(/studio\.html#auth$/);
    assert.match(await page.locator('#login-message').innerText(), /state/);
    await page.goto(`${base}/trading.html#market`);
    await page.waitForURL(/studio\.html#overview$/);
    check('Old trading.html links continue to the matching studio view');

    await page.goto(`${base}/studio.html`);
    await page.getByRole('heading', { name: /把遊戲點子/ }).waitFor();
    await page.locator('#overview-table tbody tr').first().waitFor();
    assert.deepEqual(await page.locator('#overview-cards button span').allInnerTexts(), ['全部專案', '卡牌遊戲', '桌上遊戲', '電子遊戲']);
    assert.deepEqual(await page.locator('#overview-cards button strong').allInnerTexts(), ['6', '3', '2', '1']);
    assert.deepEqual(await page.locator('#category-nav button small').allInnerTexts(), ['6', '3', '2', '1']);
    assert.deepEqual(await page.locator('#overview-table th').allInnerTexts(), ['專案名稱', '類型', '進度', '最後更新']);
    assert.equal(await page.locator('#overview-table tbody tr').count(), 6);
    assert.match(await page.locator('#overview-table tbody tr').first().innerText(), /星砂航線\s+卡牌遊戲\s+原型/);
    const categoryResponse = page.waitForResponse(response => response.url().endsWith('/api/root/co/3'));
    await page.locator('#category-nav [data-category="3"]').click();
    await categoryResponse;
    await statusIs(page, '2 個公開專案');
    assert.equal(await page.locator('#overview-detail-title').innerText(), '桌上遊戲');
    assert.equal(await page.locator('#category-nav [data-category="3"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#overview-cards [data-category="2"]').click();
    await statusIs(page, '3 個公開專案');
    assert(await page.locator('#overview-cards [data-category="2"]').evaluate(card => card.classList.contains('is-selected')));
    check('W07: sidebar categories and dashboard cards reuse /api/root; four-column list from /api/root/co/{cid}');

    let releaseCategory, categoryReady;
    const categoryGate = new Promise(resolve => releaseCategory = resolve);
    const categoryCaptured = new Promise(resolve => categoryReady = resolve);
    await page.route('**/api/root/co/2', async route => {
      const response = await route.fetch(); categoryReady(); await categoryGate; await route.fulfill({ response });
    });
    await page.locator('#overview-cards [data-category="2"]').click();
    await categoryCaptured;
    await page.locator('#overview-cards [data-category="3"]').click();
    await statusIs(page, '2 個公開專案');
    const staleDone = page.waitForResponse(response => response.url().endsWith('/api/root/co/2'));
    releaseCategory(); await staleDone;
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#overview-table tbody tr').count(), 2, 'a late response must not replace the newer list');
    await page.unroute('**/api/root/co/2');
    await page.route('**/api/root/co/4', route => route.fulfill({ json: { items: [] } }));
    await page.locator('#overview-cards [data-category="4"]').click();
    await page.getByText('此分類還沒有專案。', { exact: true }).waitFor();
    assert.equal(await page.locator('#overview-table th').count(), 4);
    await page.unroute('**/api/root/co/4');
    await page.route('**/api/root', route => route.fulfill({ status: 503, json: { detail: '統計暫停服務' } }));
    await page.locator('#refresh-overview').click();
    await page.getByText('統計暫停服務', { exact: true }).waitFor();
    await page.unroute('**/api/root');
    await page.locator('#refresh-overview').click();
    await statusIs(page, '1 個公開專案');
    check('W07: stale responses ignored; empty and failed categories recover');

    await page.route('**/slow-course-test', async route => {
      await new Promise(resolve => setTimeout(resolve, 200));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }).catch(() => {});
    });
    const timeoutMessage = await page.evaluate(async () => {
      const { fetchJson } = await import('./js/api.js');
      try { await fetchJson('slow-course-test', {}, 30); return 'unexpected success'; }
      catch (error) { return error.message; }
    });
    assert.match(timeoutMessage, /逾時/);
    check('Timeout aborts a slow request with a readable error');

    await page.locator('#sidebar [data-view="overview"]').hover();
    assert.match(await page.locator('#nav-preview').innerText(), /依類型統計/);
    await page.locator('.sidebar-note [data-create-project]').click();
    await page.waitForURL(/#auth$/);
    await page.getByText('請先登入，才能建立設計專案。', { exact: true }).waitFor();
    assert.equal(await page.locator('#project-dialog').evaluate(dialog => dialog.open), false);
    assert.equal(await page.locator('#hero [data-create-project]').innerText(), '＋ 建立設計專案');
    await page.locator('[data-toggle="privacy-short"]').click();
    assert.equal(await page.locator('[data-toggle="privacy-short"]').getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('#privacy-short').innerText(), /設計專案管理/);
    check('W05: hover preview and toggle panel; creating a project asks for a login first');

    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('#session-box').waitFor();
    await page.locator('#member-navigation [data-view="my-projects"]').waitFor();
    assert.equal(await page.locator('#member-navigation [data-view="my-projects"] small').innerText(), '0');
    await page.locator('#member-navigation [data-view="my-projects"]').click();
    await page.getByText('還沒有專案。', { exact: false }).waitFor();
    let projectPosts = 0, patchBody = null;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/projects')) projectPosts++;
      if (request.method() === 'PATCH') patchBody = request.postDataJSON();
    });
    await page.locator('#my-projects-panel [data-create-project]').click();
    await page.locator('#project-name').fill('   ');
    await page.locator('#project-form button[type=submit]').click();
    assert.match(await page.locator('#project-name-error').innerText(), /必填/);
    assert.equal(await page.locator('#project-name').evaluate(input => input === document.activeElement), true);
    assert.equal(await page.locator('#project-stage-reason').evaluate(input => input.closest('label').hidden), true);
    assert.equal(projectPosts, 0);
    const xss = '<img src=x onerror=alert(1)> 午夜圖鑑';
    await page.locator('#project-name').fill(xss);
    await page.locator('#project-genre').selectOption('board');
    await page.locator('#project-stage').selectOption('prototype');
    await page.locator('#project-summary').fill('第一行\n第二行');
    await page.locator('#project-form button[type=submit]').click();
    await page.locator('#project-dialog').waitFor({ state: 'hidden' });
    await page.locator('.project-card').waitFor();
    assert.equal(projectPosts, 1);
    assert.equal(await page.locator('.project-card h3').innerText(), xss);
    assert.equal(await page.locator('.project-card img').count(), 0);
    assert.match(await page.locator('.project-card .card-tags').innerText(), /桌上遊戲[\s\S]*原型/);
    assert.equal(await page.locator('.project-card .project-summary').innerText(), '第一行\n第二行');
    await page.waitForFunction(() => document.querySelector('#member-navigation [data-view="my-projects"] small')?.textContent === '1');
    await top(page);
    await page.screenshot({ path: 'test-results/studio-projects.png', fullPage: true });
    check('Projects: field errors block the POST; the card renders as text; the member count updates');

    assert.equal(await page.locator('.project-card .project-workspace-link').innerText(), '開啟工作區');
    await page.locator('.project-card .project-workspace-link').click();
    const projectId = new URL(page.url()).searchParams.get('id');
    await page.locator('#workflow-progress li').first().waitFor();
    assert.match(page.url(), /#ideas$/);
    assert.deepEqual(await page.locator('#stage-target option').allInnerTexts(), ['構想', '原型', '試玩測試', '製作', '完成']);
    assert.deepEqual(await page.locator('.workspace-tabs [role=tab]').evaluateAll(tabs =>
      tabs.map(tab => tab.innerText.replace(/\s+/g, ' ').trim())),
    ['✦ 想法與總覽', '▦ 看板 0', '◇ 階段與準則', '⌘ 版本控制']);
    await page.locator('#tab-workflow').click();
    await page.locator('#criterion-text').fill('完成核心玩法測試');
    await page.locator('#add-criterion').click();
    const firstCriterion = page.locator('#criteria-list [data-criterion-text]').nth(0);
    await firstCriterion.fill('');
    await page.locator('#criteria-form button[type=submit]').click();
    await page.getByText('第 1 項準則不可空白。', { exact: true }).waitFor();
    await firstCriterion.fill('完成核心玩法測試');
    await page.locator('#criterion-text').fill('整理規則說明');
    await page.locator('#add-criterion').click();
    await page.locator('#criteria-list [data-criterion-text]').nth(1).fill('完成核心玩法測試');
    await page.locator('#criteria-form button[type=submit]').click();
    await page.getByText('第 2 項準則與前面的項目重複。', { exact: true }).waitFor();
    await page.locator('#criteria-list [data-criterion-text]').nth(1).fill('整理規則說明');
    assert.match(await page.locator('#criteria-save-hint').innerText(), /有變更尚未儲存/);
    const textCriteriaSave = page.waitForResponse(response => response.url().includes('/criteria/')
      && response.request().method() === 'PUT');
    await page.locator('#criteria-form button[type=submit]').click();
    assert.equal((await textCriteriaSave).status(), 200);
    assert.equal(await page.locator('#stage-reason').evaluate(input => input.required), true);
    const firstCriterionSave = page.waitForResponse(response => response.url().includes('/criteria/')
      && response.request().method() === 'PUT');
    await page.locator('#criteria-list input[type=checkbox]').nth(0).check();
    assert.equal((await firstCriterionSave).status(), 200);
    const secondCriterionSave = page.waitForResponse(response => response.url().includes('/criteria/')
      && response.request().method() === 'PUT');
    await page.locator('#criteria-list input[type=checkbox]').nth(1).check();
    assert.equal((await secondCriterionSave).status(), 200);
    assert.equal(await page.locator('#stage-reason').evaluate(input => input.required), false);
    await page.locator('#tab-ideas').click();
    await page.locator('#ideas-form textarea[name=world]').fill('月面城市的世界觀。');
    await page.locator('#ideas-form button[type=submit]').click();
    await page.getByText('變更已儲存。', { exact: true }).waitFor();
    await page.locator('#tab-workflow').click();
    assert.equal(await page.locator('#criteria-list input[type=checkbox]:checked').count(), 2);
    await page.reload();
    await page.locator('#workflow-title').waitFor();
    assert.equal(await page.locator('#tab-workflow').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#criteria-list input[type=checkbox]:checked').count(), 2);
    await page.locator('#criteria-list [data-criterion-text]').nth(1).fill('整理清楚的規則');
    const automaticCriteriaSave = page.waitForResponse(response => response.url().includes('/criteria/')
      && response.request().method() === 'PUT');
    const stageChangeResponse = page.waitForResponse(response => response.url().includes('/stage')
      && response.request().method() === 'PATCH');
    await page.locator('#stage-target').selectOption('production');
    await page.locator('#stage-form button[type=submit]').click();
    assert.equal((await automaticCriteriaSave).status(), 200);
    assert.equal((await stageChangeResponse).status(), 200);
    await page.getByText('專案階段已更新。', { exact: true }).waitFor();
    assert.equal(await page.locator('#current-stage').innerText(), '製作');
    assert.equal(await page.locator('#workflow-progress [aria-current=step] strong').innerText(), '製作');
    await page.locator('#tab-source').click();
    assert.match(await page.locator('#panel-source').innerText(), /大型素材建議使用 Git LFS 管理/);
    await page.locator('#tab-workflow').click();
    await page.locator('#tab-kanban').click();
    assert.match(page.url(), /#kanban$/);
    await page.goBack();
    await page.waitForFunction(() => location.hash === '#workflow');
    assert.equal(await page.locator('#tab-workflow').getAttribute('aria-selected'), 'true');
    await page.locator('#tab-kanban').click();
    await page.reload();
    await page.locator('#task-title').waitFor();
    assert.equal(await page.locator('#tab-kanban').getAttribute('aria-selected'), 'true');
    await page.setViewportSize({ width: 1366, height: 900 });
    const desktopWorkspace = await page.evaluate(() => ({
      mainLeft: document.querySelector('#main').getBoundingClientRect().left,
      tabsBottom: document.querySelector('.workspace-tabs').getBoundingClientRect().bottom
    }));
    assert(desktopWorkspace.mainLeft < 200, `desktop workspace has no sidebar gap: ${desktopWorkspace.mainLeft}px`);
    assert(desktopWorkspace.tabsBottom <= 900, `workspace tabs fit the first desktop viewport: ${desktopWorkspace.tabsBottom}px`);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await noOverflow(page), 'project workspace fits a phone-width viewport');
    const mobileTabsBottom = await page.locator('.workspace-tabs').evaluate(tabs => tabs.getBoundingClientRect().bottom);
    assert(mobileTabsBottom <= 844, `workspace tabs fit the first mobile viewport: ${mobileTabsBottom}px`);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#tab-kanban').click();
    await page.locator('#task-title').fill('整理試玩紀錄');
    await page.locator('#task-due-date').fill('2027-01-15');
    await page.locator('#task-form button[type=submit]').click();
    await page.getByText('整理試玩紀錄', { exact: true }).waitFor();
    assert.match(await page.locator('.task-card').innerText(), /製作 · 到期 2027-01-15/);
    await page.locator('.task-edit summary').click();
    assert.equal(await page.locator('.task-edit summary').innerText(), '編輯任務');
    await page.locator('.task-card [data-task-title]').fill('整理試玩測試紀錄');
    await page.locator('.task-card [data-task-stage]').selectOption('playtest');
    await page.locator('.task-card [data-task-due-date]').fill('2027-01-20');
    await page.locator('.task-card [data-save-task]').click();
    await page.getByText(/試玩測試 · 到期 2027-01-20/).waitFor();
    await page.getByText('整理試玩測試紀錄', { exact: true }).waitFor();
    await page.locator('#task-title').fill('檢查新手引導');
    await page.locator('#task-form button[type=submit]').click();
    await page.getByText('檢查新手引導', { exact: true }).waitFor();
    const otherPage = await context.newPage();
    otherPage.setDefaultTimeout(6000);
    otherPage.on('pageerror', error => errors.push(error.message));
    await otherPage.goto(`${base}/+project.html?id=${encodeURIComponent(projectId)}`);
    await otherPage.locator('#task-title').waitFor();
    assert.equal(await otherPage.locator('#tab-kanban').getAttribute('aria-selected'), 'true');
    await otherPage.getByText('檢查新手引導', { exact: true }).waitFor();
    await page.locator('.task-card').filter({ hasText: '整理試玩測試紀錄' }).locator('[data-move-task]').click();
    await page.locator('.kanban-column[data-status="doing"] .task-card').filter({ hasText: '整理試玩測試紀錄' }).waitFor();
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('.task-edit summary').click();
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('[data-task-title]').fill('追蹤玩家回饋');
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('[data-save-task]').click();
    await otherPage.getByText('資料已在其他分頁更新，已載入最新內容，請再操作一次。', { exact: true }).waitFor();
    await otherPage.locator('.kanban-column[data-status="doing"] .task-card').filter({ hasText: '整理試玩測試紀錄' }).waitFor();
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('.task-edit summary').click();
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('[data-task-title]').fill('追蹤玩家回饋');
    await otherPage.locator('.task-card').filter({ hasText: '檢查新手引導' }).locator('[data-save-task]').click();
    await otherPage.getByText('待辦事項已儲存。', { exact: true }).waitFor();
    await otherPage.locator('.kanban-column[data-status="doing"] .task-card').locator('[data-move-back]').click();
    await otherPage.locator('.kanban-column[data-status="todo"] .task-card').filter({ hasText: '整理試玩測試紀錄' }).waitFor();
    const staleDelete = page.waitForResponse(response => response.url().includes('/api/projects/')
      && response.url().includes('/tasks/') && response.request().method() === 'DELETE');
    await page.locator('.task-card').filter({ hasText: '整理試玩測試紀錄' }).locator('[data-delete-task]').click();
    assert.equal((await staleDelete).status(), 409);
    await page.getByText('資料已在其他分頁更新，已載入最新內容，請再操作一次。', { exact: true }).waitFor();
    await page.locator('.kanban-column[data-status="todo"] .task-card').filter({ hasText: '整理試玩測試紀錄' }).locator('[data-delete-task]').click();
    await page.locator('.task-card').filter({ hasText: '整理試玩測試紀錄' }).waitFor({ state: 'detached' });
    await page.locator('#tab-workflow').click();
    await page.locator('.stage-history summary').click();
    const historyEntry = await page.locator('#stage-history-list li').innerText();
    assert.match(historyEntry, /原型.*製作/, historyEntry);
    await page.locator('#tab-ideas').click();
    await page.locator('#ideas-form textarea[name=world]').fill('主分頁世界觀');
    await page.locator('#ideas-form button[type=submit]').click();
    await page.getByText('變更已儲存。', { exact: true }).waitFor();
    await otherPage.locator('#tab-ideas').click();
    await otherPage.locator('#ideas-form textarea[name=world]').fill('另一分頁尚未儲存的內容');
    await otherPage.locator('#ideas-form button[type=submit]').click();
    await otherPage.getByRole('button', { name: '載入最新版（取代目前輸入）' }).waitFor();
    assert.equal(await otherPage.locator('#ideas-form textarea[name=world]').inputValue(), '另一分頁尚未儲存的內容');
    assert.equal(await otherPage.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }), true);
    await otherPage.getByRole('button', { name: '載入最新版（取代目前輸入）' }).click();
    await otherPage.waitForFunction(() => document.querySelector('#ideas-form textarea[name=world]').value === '主分頁世界觀');
    assert.equal(await otherPage.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }), false);
    await otherPage.close();
    check('Workspace: immediate criteria save, stage progress, conflict recovery, unsaved input, and responsive tabs');
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('.project-card').waitFor();

    await page.locator('.project-card [data-edit-project]').click();
    assert.equal(await page.locator('#project-dialog-title').innerText(), '編輯設計專案');
    assert.equal(await page.locator('#project-stage-reason').evaluate(input => input.closest('label').hidden), false);
    assert.equal(await page.locator('#project-name').inputValue(), xss);
    await page.locator('#project-stage').selectOption('playtest');
    await page.locator('#project-form button[type=submit]').click();
    await page.locator('#project-dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('.project-card .card-tags')?.textContent.includes('試玩測試'));
    assert.equal(patchBody.stage, 'playtest');
    await page.locator('#sidebar [data-view="overview"]').click();
    await page.locator('#overview-cards [data-category="3"]').click();
    await statusIs(page, '3 個公開專案');
    assert.match(await page.locator('#overview-table tbody tr').first().innerText(), /午夜圖鑑\s+桌上遊戲\s+試玩測試/);
    assert(!(await page.locator('#overview-table').innerText()).includes('第一行'), 'the summary stays private');
    check('Projects: editing sends PATCH; the public overview shows the new stage but not the summary');

    await page.locator('#member-navigation [data-view="my-projects"]').click();
    await page.locator('.project-card [data-delete-project]').click();
    await page.locator('#project-delete-dialog').waitFor();
    assert.match(await page.locator('#project-delete-name').innerText(), /午夜圖鑑/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#project-delete-dialog').evaluate(dialog => dialog.open), false);
    assert.equal(await page.locator('.project-card').count(), 1);
    await page.locator('.project-card [data-delete-project]').click();
    await page.locator('#confirm-project-delete').click();
    await page.locator('#project-delete-dialog').waitFor({ state: 'hidden' });
    await page.getByText('還沒有專案。', { exact: false }).waitFor();
    await page.waitForFunction(() => document.querySelector('#member-navigation [data-view="my-projects"] small')?.textContent === '0');
    check('Projects: deleting asks for confirmation (Escape cancels); list and menu count update');

    await page.goto(`${base}/studio.html#auth`);
    let registrationPosts = 0;
    page.on('request', request => { if (request.url().endsWith('/api/forms/registration-check')) registrationPosts++; });
    await page.locator('#registration-form button').click();
    assert.equal(await page.locator('#registration-username').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#registration-username').evaluate(input => input === document.activeElement), true);
    await page.locator('#registration-username').fill('甲');
    await page.locator('#registration-email').fill('not-email');
    await page.locator('#registration-password').fill('short');
    await page.locator('#registration-form button').click();
    assert.match(await page.locator('#registration-username-error').innerText(), /2/);
    assert.match(await page.locator('#registration-email-error').innerText(), /Email/);
    assert.match(await page.locator('#registration-password-error').innerText(), /8/);
    assert.equal(registrationPosts, 0);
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
    check('Login: inline validation blocks invalid POST; safe text output; password cleared and not persisted');

    await page.locator('#sidebar [data-view="overview"]').click();
    await page.locator('#overview-table tbody tr').first().waitFor();
    await top(page);
    await page.screenshot({ path: 'test-results/studio-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();  // start at phone width instead of watching the desktop sidebar slide away
    for (const view of ['overview', 'my-projects', 'auth', 'account']) {
      await page.goto(`${base}/studio.html#${view}`);
      await page.locator(`#${view}-panel`).waitFor();
      assert(await noOverflow(page), `no horizontal scroll on ${view}`);
      assert((await page.locator('.site-header').boundingBox()).height <= 70, 'mobile header stays one row');
    }
    await page.goto(`${base}/studio.html#overview`);
    await page.locator('#overview-table tbody tr').first().waitFor();
    await top(page);
    await page.screenshot({ path: 'test-results/studio-mobile.png', fullPage: true });
    await page.locator('#menu-toggle').click();
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.view), 'overview', 'focus moves into the drawer');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'menu-toggle', 'focus returns to the menu button');
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('#my-projects-panel [data-create-project]').click();
    await page.locator('#project-dialog').waitFor();
    assert(await noOverflow(page));
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    check('Mobile: one-row header, drawer with Escape and focus return, dialog fits, no JavaScript errors');
  } finally {
    fs.mkdirSync('test-results', { recursive: true });
    fs.writeFileSync('test-results/studio-report.json', JSON.stringify({ passed, errors }, null, 2));
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
