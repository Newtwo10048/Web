// Design studio (studio.html) in a real browser: old-link redirect, overview, login form validation,
// personal-data practice, design projects (create / edit / publish / delete), designer showcases,
// the post-login redirect and the mobile layout.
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
    // Personal use: 專案總覽 and 設計者展示頁 are left out of the sidebar (the pages still open by address).
    const globalItems = ['my-projects', 'my-showcase', 'canvas', 'decks', 'account'];
    const globalNavigation = target => target.locator('[data-global-destination]').evaluateAll(items => items.map(item => item.dataset.globalDestination));
    assert.deepEqual(await globalNavigation(page), globalItems, 'the same global destinations are available before login');
    await page.getByRole('heading', { name: '專案總覽', level: 2 }).waitFor();
    assert.equal(await page.locator('#hero, .hero').count(), 0, 'the overview starts with the data, not a banner');
    assert.equal(await page.locator('h1').count(), 1, 'one page heading remains for screen readers');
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

    await page.locator('#sidebar [data-view="my-projects"]').hover();
    assert.match(await page.locator('#nav-preview').innerText(), /設計專案/);
    // The sidebar has no 「建立專案」 card any more; the button sits on 我的專案, which asks a visitor to log in first.
    assert.equal(await page.locator('.sidebar-note').count(), 0);
    await page.evaluate(() => { location.hash = '#my-projects'; });
    await page.locator('#my-projects-panel [data-create-project]').click();
    await page.waitForURL(/#auth$/);
    await page.getByText('請先登入，才能建立設計專案。', { exact: true }).waitFor();
    assert.equal(await page.locator('#project-dialog').evaluate(dialog => dialog.open), false);
    await page.locator('[data-toggle="privacy-short"]').click();
    assert.equal(await page.locator('[data-toggle="privacy-short"]').getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('#privacy-short').innerText(), /設計專案管理/);
    check('W05: hover preview and toggle panel; creating a project asks for a login first');

    await page.locator('#login-email').fill('learner@example.com');
    await page.locator('#login-password').fill('practice-only-123');
    await page.locator('#login-form button[type=submit]').click();
    // 登入後自動打開工作室: the member lands on 我的專案 without another click.
    await page.waitForURL(/studio\.html#my-projects$/);
    await page.evaluate(() => document.documentElement.classList.add('sidebar-collapsed'));
    await page.setViewportSize({ width: 920, height: 900 });
    assert.notEqual(await page.locator('#member-navigation [data-global-destination="my-projects"] .sidebar-item-label')
      .evaluate(label => getComputedStyle(label).position), 'absolute',
    'the studio drawer keeps labels visible below its 960px desktop breakpoint');
    await page.setViewportSize({ width: 1440, height: 1000 });
    assert.equal(await page.locator('#member-navigation [data-global-destination="my-projects"] .sidebar-item-label')
      .evaluate(label => getComputedStyle(label).position), 'absolute',
    'the studio sidebar collapses only at its desktop breakpoint');
    await page.evaluate(() => document.documentElement.classList.remove('sidebar-collapsed'));
    await page.getByText('還沒有專案。', { exact: false }).waitFor();
    await page.locator('#member-navigation [data-view="my-projects"] small').waitFor();
    assert.equal(await page.locator('#member-navigation [data-view="my-projects"] small').innerText(), '0');
    assert.deepEqual(await globalNavigation(page), globalItems, 'login does not change global destinations');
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
    assert.equal(await page.locator('#project-stage-reason').count(), 0, 'stages switch freely: the dialog asks no reason');
    assert.equal(projectPosts, 0);
    const xss = '<img src=x onerror=alert(1)> 午夜圖鑑';
    await page.locator('#project-name').fill(xss);
    await page.locator('#project-genre').selectOption('board');
    await page.locator('#project-stage').selectOption('prototype');
    await page.locator('#project-summary').fill('第一行\n第二行');
    await page.locator('#project-template').uncheck();   // an empty project: no starter tasks from the genre template
    await page.locator('#project-form button[type=submit]').click();
    // A new project opens straight in its workspace, with the name shown as text.
    await page.waitForURL(/project\.html\?id=[^#]+#ideas$/);
    await page.waitForFunction(name => document.querySelector('#workspace-title')?.textContent === name, xss);
    assert.equal(await page.locator('main img').count(), 0);
    assert.equal(projectPosts, 1);
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('.project-card').waitFor();
    assert.equal(await page.locator('.project-card h3').innerText(), xss);
    assert.equal(await page.locator('.project-card img').count(), 0);
    assert.match(await page.locator('.project-card .card-tags').innerText(), /桌上遊戲[\s\S]*原型/);
    assert.equal(await page.locator('.project-card .project-summary').innerText(), '第一行\n第二行');
    await page.waitForFunction(() => document.querySelector('#member-navigation [data-view="my-projects"] small')?.textContent === '1');
    await top(page);
    await page.screenshot({ path: 'test-results/studio-projects.png', fullPage: true });
    check('Projects: field errors block the POST; a new project opens its workspace; the card renders as text');

    assert.equal(await page.locator('.project-card .project-workspace-link').innerText(), '開啟工作區');
    await page.locator('.project-card .project-workspace-link').click();
    const projectId = new URL(page.url()).searchParams.get('id');
    await page.locator('#stage-nav [data-stage]').first().waitFor();
    assert.match(page.url(), /#today$/);   // a project opens on 「今天」: where it is and the next step
    await page.locator('#tab-ideas').click();
    // Left sidebar: the studio-wide links (總功能) first, then this project's phases, 今天, and the 設計／測試／管理 groups.
    assert.deepEqual(await globalNavigation(page), globalItems);
    assert.deepEqual(await page.locator('#sidebar .nav-caption').allInnerTexts(), ['總功能', '這個專案', '設計', '測試', '管理']);
    assert.deepEqual(await page.locator('#project-nav [role=tab]').evaluateAll(tabs =>
      tabs.map(tab => tab.innerText.replace(/\s+/g, ' ').trim())),
    ['◉ 今天', '✦ 想法與 GDD', '▧ 素材庫', '⌘ 靈感畫布', '▱ 卡牌與牌組', '◷ 試玩與回饋 0', '▦ 看板 0', '◔ 版本與進度', '✎ 開發日誌 0', '🔗 唯讀分享', '🗂 檔案與連結']);
    await page.locator('#tab-assets').click();
    assert.equal(await page.locator('#panel-assets #asset-list').count(), 1);
    assert.equal(await page.locator('#panel-ideas #asset-list').count(), 0);
    assert.equal(await page.locator('#panel-assets').isVisible(), true);
    // Each asset says where it is used; deleting one that is still used warns first.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.locator('#asset-upload').setInputFiles({ name: '主視覺.png', mimeType: 'image/png', buffer: png });
    const assetRow = page.locator('#asset-list .asset-row').filter({ hasText: '主視覺' });
    await assetRow.locator('.asset-uses.is-unused').waitFor();
    await assetRow.locator('[data-cover-file]').click();
    await assetRow.locator('.asset-uses:has-text("用在：封面")').waitFor();
    const deleteQuestion = new Promise(resolve => page.once('dialog', async dialog => { resolve(dialog.message()); await dialog.dismiss(); }));
    await assetRow.locator('[data-remove-asset]').click();
    assert.match(await deleteQuestion, /還用在：\n・封面/);
    await assetRow.locator('[data-cover-file]').click();
    await assetRow.locator('.asset-uses.is-unused').waitFor();
    page.once('dialog', dialog => dialog.accept());
    await assetRow.locator('[data-remove-asset]').click();
    await assetRow.waitFor({ state: 'detached' });
    await page.locator('#tab-ideas').click();
    // No banner copy, summary cards, stage log or save-status line in the workspace any more.
    assert.equal(await page.locator('.eyebrow:has-text("PROJECT WORKSPACE"), .panel-intro, .overview-strip, .stage-history, .workspace-back, [data-save-time]').count(), 0);
    const stageButtons = target => target.locator('#stage-nav [data-stage]').evaluateAll(buttons =>
      buttons.map(button => `${button.dataset.stage}:${button.getAttribute('aria-pressed')}`));
    // Three phases (探索 → 原型迭代 → 發佈) instead of five stages; the server keeps its stage keys.
    assert.deepEqual(await page.locator('#stage-nav .phase-name').allInnerTexts(), ['探索', '原型迭代', '發佈']);
    assert.deepEqual(await stageButtons(page), ['idea:false', 'prototype:true', 'production:false']);
    assert(!(await page.locator('body').innerText()).includes('準則'), 'the completion criteria are gone');
    // The GDD saves itself shortly after typing stops: there is no save button.
    assert.equal(await page.locator('#ideas-form button[type=submit]').count(), 0);
    const workspacePut = target => target.waitForResponse(response => response.url().endsWith('/workspace')
      && response.request().method() === 'PUT');
    const ideasSave = workspacePut(page);
    await page.locator('#ideas-form textarea[name=world]').fill('月面城市的世界觀。');
    assert.equal((await ideasSave).status(), 200);
    // One click switches to any stage, forwards or back: no criteria to finish and no reason to give.
    const stageChange = page.waitForResponse(response => response.url().endsWith('/stage')
      && response.request().method() === 'PATCH');
    await page.locator('#stage-nav [data-stage="production"]').click();
    const stageResponse = await stageChange;
    assert.equal(stageResponse.status(), 200);
    assert.deepEqual(Object.keys(stageResponse.request().postDataJSON()).sort(), ['stage', 'updated_at']);
    // The status line about the switch was removed (the stage itself shows it); the reminder opens beside it.
    await page.waitForFunction(() => document.querySelector('#stage-nav [data-stage="production"]')?.getAttribute('aria-pressed') === 'true');
    assert.deepEqual(await stageButtons(page), ['idea:false', 'prototype:false', 'production:true']);
    assert.match(await page.locator('#project-meta').innerText(), /桌上遊戲 · 發佈準備中$/);
    await page.locator('#tab-source').click();
    // A board game's tab is 「檔案與連結」, with Git folded away until it is needed (需求 100).
    assert.match(await page.locator('#tab-source').innerText(), /檔案與連結/);
    await page.locator('#git-box > summary').click();
    assert.match(await page.locator('#panel-source').innerText(), /大型素材建議使用 Git LFS 管理/);
    // A half-typed repository link waits (with a hint) instead of failing; the finished link saves itself.
    let workspacePuts = 0;
    const countPuts = request => { if (request.method() === 'PUT' && request.url().endsWith('/workspace')) workspacePuts++; };
    page.on('request', countPuts);
    await page.locator('#source-form [name=repository_url]').fill('https://github');
    await page.waitForTimeout(1200);  // longer than the autosave delay
    assert.equal(workspacePuts, 0, 'a half-typed link is not sent');
    assert.match(await page.locator('#repository-problem').innerText(), /GitHub、GitLab、Bitbucket/);
    const repositorySave = workspacePut(page);
    await page.locator('#source-form [name=repository_url]').fill('https://github.com/playground/moon-city/');
    assert.equal((await repositorySave).status(), 200);
    await page.locator('#repository-name').filter({ hasText: 'playground/moon-city' }).waitFor();
    assert.equal(workspacePuts, 1);
    assert.equal(await page.locator('#repository-problem').isHidden(), true, 'the problem line goes away once the link is valid');
    page.off('request', countPuts);
    await page.locator('#tab-ideas').click();
    await page.locator('#tab-kanban').click();
    assert.match(page.url(), /#kanban$/);
    await page.goBack();
    await page.waitForFunction(() => location.hash === '#ideas');
    assert.equal(await page.locator('#tab-ideas').getAttribute('aria-selected'), 'true');
    await page.locator('#tab-playtests').click();
    await page.locator('#tab-playtests').focus();
    await page.keyboard.press('ArrowDown');  // the vertical tab lists follow the arrow keys, across the groups
    assert.equal(await page.locator('#tab-kanban').evaluate(tab =>
      tab === document.activeElement && tab.getAttribute('aria-selected') === 'true'), true);
    await page.reload();
    await page.locator('#task-title').waitFor();
    assert.equal(await page.locator('#tab-kanban').getAttribute('aria-selected'), 'true');
    assert.deepEqual(await stageButtons(page), ['idea:false', 'prototype:false', 'production:true']);
    await page.setViewportSize({ width: 1366, height: 900 });
    const desktopWorkspace = await page.evaluate(() => ({
      sidebar: document.querySelector('#sidebar').getBoundingClientRect().toJSON(),
      mainLeft: document.querySelector('#main').getBoundingClientRect().left,
      lastStageBottom: [...document.querySelectorAll('#stage-nav [data-stage]')].at(-1).getBoundingClientRect().bottom,
      menuShown: getComputedStyle(document.querySelector('#menu-toggle')).display !== 'none'
    }));
    assert(desktopWorkspace.sidebar.left === 0 && desktopWorkspace.sidebar.width > 200,
      `the desktop workspace shows the left sidebar: ${JSON.stringify(desktopWorkspace.sidebar)}`);
    assert(desktopWorkspace.mainLeft >= desktopWorkspace.sidebar.right, 'main sits beside the sidebar');
    assert(desktopWorkspace.lastStageBottom <= 900, `all three phases fit the first desktop viewport: ${desktopWorkspace.lastStageBottom}px`);
    assert.equal(desktopWorkspace.menuShown, false);
    await page.screenshot({ path: 'test-results/workspace-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#sidebar').waitFor({ state: 'hidden' });
    assert(await noOverflow(page), 'project workspace fits a phone-width viewport');
    await page.locator('#menu-toggle').click();
    await page.locator('#sidebar').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#tab-kanban').evaluate(tab => tab === document.activeElement), true,
      'the drawer opens on the current section');
    assert(await noOverflow(page), 'the open drawer does not widen the page');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().left === 0);  // slide-in done
    await page.screenshot({ path: 'test-results/workspace-mobile-drawer.png' });
    await page.locator('#tab-ideas').click();
    await page.locator('#sidebar').waitFor({ state: 'hidden' });  // choosing a section closes the drawer
    assert.equal(await page.locator('#tab-ideas').getAttribute('aria-selected'), 'true');
    await page.locator('#menu-toggle').click();
    await page.locator('#sidebar').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#sidebar').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#menu-toggle').evaluate(button => button === document.activeElement), true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#tab-kanban').click();
    await page.locator('#task-title').fill('整理試玩紀錄');
    await page.locator('#task-due-date').fill('2027-01-15');
    await page.locator('#task-form button[type=submit]').click();
    await page.locator('.task-title').getByText('整理試玩紀錄', { exact: true }).waitFor();
    assert.match(await page.locator('.task-card .task-meta-row').innerText(), /發佈[\s\S]*到期 01\/15/);
    await page.locator('.task-edit > summary').click();
    assert.equal(await page.locator('.task-edit > summary').innerText(), '編輯任務');
    await page.locator('.task-card [data-task-title]').fill('整理試玩測試紀錄');
    await page.locator('.task-card [data-task-stage]').selectOption('prototype');
    await page.locator('.task-card [data-task-due-date]').fill('2027-01-20');
    await page.locator('.task-card [data-save-task]').click();
    await page.locator('.task-card .task-meta-row', { hasText: '到期 01/20' }).filter({ hasText: '原型迭代' }).waitFor();
    await page.locator('.task-title').getByText('整理試玩測試紀錄', { exact: true }).waitFor();
    await page.locator('#task-title').fill('檢查新手引導');
    await page.locator('#task-form button[type=submit]').click();
    await page.locator('.task-title').getByText('檢查新手引導', { exact: true }).waitFor();
    const otherPage = await context.newPage();
    otherPage.setDefaultTimeout(6000);
    otherPage.on('pageerror', error => errors.push(error.message));
    await otherPage.goto(`${base}/project.html?id=${encodeURIComponent(projectId)}`);
    await otherPage.locator('#panel-today:not([hidden])').waitFor();   // a project opens on 「今天」
    assert.equal(await otherPage.locator('#tab-today').getAttribute('aria-selected'), 'true');
    await otherPage.locator('#tab-kanban').click();
    await otherPage.locator('#task-title').waitFor();
    await otherPage.locator('.task-title').getByText('檢查新手引導', { exact: true }).waitFor();
    await page.locator('.task-card').filter({ has: page.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).locator('[data-move-column][data-to-column="doing"]').click();
    await page.locator('.kanban-column[data-status="doing"] .task-card').filter({ has: page.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).waitFor();
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('.task-edit > summary').click();
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('[data-task-title]').fill('追蹤玩家回饋');
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('[data-save-task]').click();
    await otherPage.getByText('資料已在其他分頁更新，已載入最新內容，請再操作一次。', { exact: true }).waitFor();
    await otherPage.locator('.kanban-column[data-status="doing"] .task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).waitFor();
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('.task-edit > summary').click();
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('[data-task-title]').fill('追蹤玩家回饋');
    await otherPage.locator('.task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^檢查新手引導$/ }) }).locator('[data-save-task]').click();
    await otherPage.getByText('待辦事項已儲存。', { exact: true }).waitFor();
    await otherPage.locator('.kanban-column[data-status="doing"] .task-card').locator('[data-move-column][data-to-column="todo"]').click();
    await otherPage.locator('.kanban-column[data-status="todo"] .task-card').filter({ has: otherPage.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).waitFor();
    const staleDelete = page.waitForResponse(response => response.url().includes('/api/projects/')
      && response.url().includes('/tasks/') && response.request().method() === 'DELETE');
    await page.locator('.task-card').filter({ has: page.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).locator('[data-delete-task]').click();
    assert.equal((await staleDelete).status(), 409);
    await page.getByText('資料已在其他分頁更新，已載入最新內容，請再操作一次。', { exact: true }).waitFor();
    await page.locator('.kanban-column[data-status="todo"] .task-card').filter({ has: page.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).locator('[data-delete-task]').click();
    await page.locator('.task-card').filter({ has: page.locator('.task-title', { hasText: /^整理試玩測試紀錄$/ }) }).waitFor({ state: 'detached' });
    // A stage switch from a stale tab gets a 409, loads the latest stage and asks to try again.
    const staleStage = otherPage.waitForResponse(response => response.url().endsWith('/stage')
      && response.request().method() === 'PATCH');
    await otherPage.locator('#stage-nav [data-stage="idea"]').click();
    assert.equal((await staleStage).status(), 409);
    await otherPage.getByText('資料已在其他分頁更新，已載入最新內容，請再操作一次。', { exact: true }).waitFor();
    assert.deepEqual(await stageButtons(otherPage), ['idea:false', 'prototype:false', 'production:true']);
    // The stage log is no longer shown, but the server still records it (the showcase timeline uses it).
    const history = await page.evaluate(async id =>
      (await (await fetch(`api/projects/${encodeURIComponent(id)}/workflow`)).json()).history, projectId);
    assert.deepEqual(history.map(entry => `${entry.from_stage}→${entry.to_stage}`), ['prototype→production']);
    await page.locator('#tab-ideas').click();
    const mainSave = workspacePut(page);
    await page.locator('#ideas-form textarea[name=world]').fill('主分頁世界觀');
    assert.equal((await mainSave).status(), 200);
    await otherPage.locator('#tab-ideas').click();
    const staleSave = workspacePut(otherPage);
    await otherPage.locator('#ideas-form textarea[name=world]').fill('另一分頁尚未儲存的內容');
    assert.equal((await staleSave).status(), 409);
    await otherPage.getByRole('button', { name: '載入最新版（取代目前輸入）' }).waitFor();
    assert.match(await otherPage.locator('#workspace-status').innerText(), /自動儲存先暫停/);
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
    // Second round: this time keep the other tab's text over the newer save.
    const mainSecondSave = workspacePut(page);
    await page.locator('#ideas-form textarea[name=world]').fill('主分頁第二版');
    assert.equal((await mainSecondSave).status(), 200);
    await otherPage.locator('#ideas-form textarea[name=world]').fill('保留另一分頁的版本');
    await otherPage.getByRole('button', { name: '保留這裡的內容' }).waitFor();
    const keptSave = otherPage.waitForResponse(response => response.url().endsWith('/workspace')
      && response.request().method() === 'PUT' && response.status() === 200);
    await otherPage.getByRole('button', { name: '保留這裡的內容' }).click();
    await keptSave;
    await page.reload();
    await page.locator('#ideas-form textarea[name=world]').waitFor();
    assert.equal(await page.locator('#ideas-form textarea[name=world]').inputValue(), '保留另一分頁的版本');
    await otherPage.close();
    // After a switch, a reminder lists what the stage usually involves and asks about the tasks still open.
    await page.locator('#tab-kanban').click();
    await page.locator('.task-title').getByText('追蹤玩家回饋', { exact: true }).waitFor();
    await page.locator('#stage-nav [data-stage="prototype"]').click();
    await page.locator('#stage-reminder .reminder-tasks').waitFor();
    assert.match(await page.locator('#stage-reminder').innerText(), /「原型迭代」階段的提醒[\s\S]*「發佈」還有 1 個任務沒完成[\s\S]*追蹤玩家回饋/);
    const carried = page.waitForResponse(response => response.url().includes('/tasks/') && response.request().method() === 'PATCH');
    await page.locator('#stage-reminder [data-reminder="carry"]').click();
    assert.equal((await carried).request().postDataJSON().stage, 'prototype');
    await page.locator('#stage-reminder').getByText('已把 1 個任務帶到「原型迭代」。', { exact: true }).waitFor();
    await page.locator('#stage-nav [data-stage="production"]').click();
    await page.locator('#stage-reminder [data-reminder="keep"]').click();
    await page.locator('#stage-reminder').getByText('好，任務留在「原型迭代」。', { exact: true }).waitFor();
    // 「已發佈」 comes from 今天's button; open tasks are asked about, and 「回到」 goes back.
    await page.locator('#stage-reminder .reminder-close').click();
    await page.locator('#tab-today').click();
    await page.locator('#today-actions [data-today-action="mark-done"]').click();
    await page.locator('#stage-reminder .reminder-tasks').waitFor();
    assert.match(await page.locator('#stage-reminder').innerText(), /「已發佈」階段的提醒[\s\S]*還有 1 個任務沒完成/);
    await page.locator('#stage-reminder [data-reminder="back"]').click();
    await page.waitForFunction(() => document.querySelector('#stage-nav [aria-pressed=true]')?.dataset.stage === 'production');
    assert.equal(await page.locator('#stage-reminder').isHidden(), true, 'going back closes the reminder');
    await page.locator('#tab-kanban').click();
    // Deleting a task can be undone from the message at the bottom.
    await page.locator('.task-card').filter({ has: page.locator('.task-title', { hasText: /^追蹤玩家回饋$/ }) }).locator('[data-delete-task]').click();
    await page.locator('.task-card').filter({ has: page.locator('.task-title', { hasText: /^追蹤玩家回饋$/ }) }).waitFor({ state: 'detached' });
    const restoredTask = page.waitForResponse(response => response.url().endsWith('/tasks') && response.request().method() === 'POST');
    await page.locator('#toast .toast-action').click();
    assert.equal((await restoredTask).status(), 201);
    await page.locator('.task-title').getByText('追蹤玩家回饋', { exact: true }).waitFor();
    check('Workspace: left sidebar, one-click stages, autosave with conflict choices, unsaved input, and the mobile drawer');
    check('Workspace: stage reminders carry, keep or go back; a deleted task comes back with 復原');
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('.project-card').waitFor();

    await page.locator('.project-card [data-edit-project]').click();
    assert.equal(await page.locator('#project-dialog-title').innerText(), '編輯設計專案');
    assert.equal(await page.locator('#project-name').inputValue(), xss);
    await page.locator('#project-stage').selectOption('prototype');
    await page.locator('#project-form button[type=submit]').click();
    await page.locator('#project-dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('.project-card .card-tags')?.textContent.includes('原型迭代'));
    assert.equal(patchBody.stage, 'prototype');
    assert(!('reason' in patchBody), 'a stage change needs no reason');
    assert.equal(patchBody.is_public, false, 'the form sends the visibility it shows');
    await page.goto(`${base}/studio.html#overview`);
    await page.locator('#overview-cards [data-category="3"]').click();
    await statusIs(page, '2 個公開專案');
    assert(!(await page.locator('#overview-table').innerText()).includes('午夜圖鑑'), 'a new project starts private');
    check('Projects: editing sends PATCH; a private project stays off the public overview');

    // One click publishes the project; the owner's showcase shows only public fields, as text.
    await page.locator('#member-navigation [data-view="my-projects"]').click();
    await page.locator('.project-card [data-toggle-public]').click();
    await page.waitForFunction(() => document.querySelector('.project-card .tag.visibility')?.textContent === '公開');
    assert.equal(await page.locator('.project-card [data-toggle-public]').innerText(), '取消公開');
    await page.goto(`${base}/studio.html#overview`);
    await page.locator('#overview-cards [data-category="3"]').click();
    await statusIs(page, '2 個公開專案');  // a demo identity's public project stays unlisted
    await page.locator('#member-navigation [data-view="my-projects"]').click();
    await page.locator('#my-showcase-link').click();
    await page.waitForURL(/showcase\.html\?u=[0-9a-f]{10}$/);
    await page.locator('#panel-overview .showcase-project').first().waitFor();
    const showcaseUrl = page.url();
    assert.deepEqual(await globalNavigation(page), globalItems, 'showcase shares the same global navigation');
    await page.setViewportSize({ width: 2560, height: 1300 });
    const wideShowcase = await page.evaluate(() => ({
      sidebar: document.querySelector('#sidebar').getBoundingClientRect().right,
      main: document.querySelector('#main').getBoundingClientRect().toJSON(),
      profile: document.querySelector('#showcase-profile').getBoundingClientRect().toJSON()
    }));
    assert(wideShowcase.main.left >= wideShowcase.sidebar && wideShowcase.profile.width > 2000, 'showcase uses the full width beside the sidebar');
    assert(await noOverflow(page));
    if (process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR, 'showcase-wide.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const showcaseId = new URL(showcaseUrl).searchParams.get('u');
    assert.equal(await page.locator('#panel-overview .showcase-project h3').first().innerText(), xss);
    assert.equal(await page.locator('main img').count(), 0);
    // Project cards show only what visitors need: no stage track, stage history or 「目前：」 tag.
    assert.equal(await page.locator('#panel-overview .stage-track, #panel-overview .stage-timeline').count(), 0);
    assert.doesNotMatch(await page.locator('#panel-overview .showcase-project').first().innerText(), /目前：/);
    assert.doesNotMatch(await page.locator('#owner-notice').innerText(), /只顯示你設為公開/);
    assert.match(await page.locator('#owner-notice').innerText(), /示範身分/);
    assert(!(await page.locator('main').innerText()).includes('第一行'), 'the summary stays private');
    // The showcase only shows the profile; 自我介紹 and the address are edited in 帳號與隱私.
    assert.equal(await page.locator('#edit-bio, #copy-share, #bio-form, #owner-actions a[href="studio.html#account"]').count(), 0);
    await page.locator('#tab-projects').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#tab-works').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#panel-works').isVisible(), true);
    await page.keyboard.press('Home');
    await top(page);
    await page.screenshot({ path: 'test-results/showcase-desktop.png', fullPage: true });

    // A visitor sees a read-only page; signing in from it comes back to it; demo showcases are not listed.
    const visitor = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const guest = await visitor.newPage();
    guest.setDefaultTimeout(6000);
    guest.on('pageerror', error => errors.push(error.message));
    await guest.goto(showcaseUrl);
    await guest.locator('#panel-overview .showcase-project').first().waitFor();
    assert.equal(await guest.locator('#owner-actions').isHidden(), true);
    assert.equal(await guest.locator('#login-link').getAttribute('href'),
      `studio.html?next=${encodeURIComponent(`showcase.html?u=${showcaseId}`)}#auth`);
    await guest.goto(`${base}/studio.html#designers`);
    await guest.locator('#designer-list .designer-card').first().waitFor();
    assert.deepEqual(await guest.locator('#designer-list h3').allInnerTexts(), ['PLAYGROUND 示範工作室', '夜讀桌遊社', '方塊像素組']);
    await guest.screenshot({ path: 'test-results/designers-desktop.png', fullPage: true });
    if (process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR) {
      await guest.setViewportSize({ width: 2560, height: 1300 });
      await guest.goto(`${base}/showcase.html?u=playground`);
      await guest.locator('#panel-overview .showcase-project').first().waitFor();
      await guest.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await guest.screenshot({ path: path.join(process.env.PLAYGROUND_LAYOUT_SCREENSHOT_DIR, 'showcase-wide.png') });
      await guest.setViewportSize({ width: 1280, height: 900 });
    }
    await guest.goto(showcaseUrl);
    await guest.locator('#login-link').click();
    await guest.waitForURL(/studio\.html\?next=.+#auth$/);
    await guest.locator('#login-email').fill('learner@example.com');
    await guest.locator('#login-password').fill('practice-only-123');
    await guest.locator('#login-form button[type=submit]').click();
    await guest.waitForURL(url => url.pathname.endsWith('/showcase.html') && url.searchParams.get('u') === showcaseId);
    await guest.locator('#panel-overview .showcase-project').first().waitFor();
    assert.equal(await guest.locator('#owner-actions').isHidden(), true, 'another account is still a visitor');
    const verdicts = await guest.evaluate(async () => {
      const { safeNext } = await import('./js/auth.js');
      return ['showcase.html?u=abc', 'project.html?id=1#tasks', '//evil.example/x.html', 'https://evil.example/',
        '/\\evil.example', 'javascript:alert(1)', '../studio.html', 'studio.html\\@evil'].map(safeNext);
    });
    assert.deepEqual(verdicts, ['showcase.html?u=abc', 'project.html?id=1#tasks', '', '', '', '', '', '']);
    await visitor.close();
    const stranger = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const unsafe = await stranger.newPage();
    unsafe.setDefaultTimeout(6000);
    await unsafe.goto(`${base}/studio.html?next=${encodeURIComponent('//evil.example/x.html')}#auth`);
    await unsafe.locator('#login-email').fill('learner@example.com');
    await unsafe.locator('#login-password').fill('practice-only-123');
    await unsafe.locator('#login-form button[type=submit]').click();
    await unsafe.waitForURL(/#my-projects$/);
    assert.equal(new URL(unsafe.url()).origin, new URL(base).origin, 'an unsafe next never leaves the site');
    await stranger.close();
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('.project-card').waitFor();
    check('Showcase: one-click publish, owner page as text, read-only visitors, unlisted demo showcases, safe post-login return');

    await page.locator('#member-navigation [data-view="my-projects"]').click();
    await page.locator('.project-card .more-menu > summary').click();
    await page.locator('.project-card [data-delete-project]').click();
    await page.locator('#project-delete-dialog').waitFor();
    assert.match(await page.locator('#project-delete-name').innerText(), /午夜圖鑑/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#project-delete-dialog').evaluate(dialog => dialog.open), false);
    assert.equal(await page.locator('.project-card').count(), 1);
    await page.locator('.project-card .more-menu').evaluate(menu => { menu.open = true; });
    await page.locator('.project-card [data-delete-project]').click();
    await page.locator('#confirm-project-delete').click();
    await page.locator('#project-delete-dialog').waitFor({ state: 'hidden' });
    await page.getByText('還沒有專案。', { exact: false }).waitFor();
    await page.waitForFunction(() => document.querySelector('#member-navigation [data-view="my-projects"] small')?.textContent === '0');
    check('Projects: deleting asks for confirmation (Escape cancels); list and menu count update');

    await page.goto(`${base}/studio.html#auth`);
    let registrationPosts = 0;
    page.on('request', request => { if (request.url().endsWith('/api/forms/registration-check')) registrationPosts++; });
    await page.locator('#auth-labs > summary').click();  // the course practice is folded under 「課程練習」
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

    await page.goto(`${base}/studio.html#overview`);
    await page.locator('#overview-table tbody tr').first().waitFor();
    await top(page);
    await page.screenshot({ path: 'test-results/studio-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();  // start at phone width instead of watching the desktop sidebar slide away
    for (const view of ['overview', 'designers', 'my-projects', 'auth', 'account']) {
      await page.goto(`${base}/studio.html#${view}`);
      await page.locator(`#${view}-panel`).waitFor();
      assert(await noOverflow(page), `no horizontal scroll on ${view}`);
      assert((await page.locator('.site-header').boundingBox()).height <= 70, 'mobile header stays one row');
    }
    await page.goto(showcaseUrl);
    await page.locator('#showcase-name').waitFor();
    assert(await noOverflow(page), 'no horizontal scroll on the showcase page');
    assert((await page.locator('.site-header').boundingBox()).height <= 70, 'mobile showcase header stays one row');
    await top(page);
    await page.screenshot({ path: 'test-results/showcase-mobile.png', fullPage: true });
    await page.goto(`${base}/studio.html#overview`);
    await page.locator('#overview-table tbody tr').first().waitFor();
    await top(page);
    await page.screenshot({ path: 'test-results/studio-mobile.png', fullPage: true });
    await page.locator('#menu-toggle').click();
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.view), 'my-projects', 'focus moves into the drawer (the overview has no sidebar item)');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'menu-toggle', 'focus returns to the menu button');
    await page.goto(`${base}/studio.html#my-projects`);
    await page.locator('#my-projects-panel [data-create-project]').click();
    await page.locator('#project-dialog').waitFor();
    assert(await noOverflow(page));
    await page.keyboard.press('Escape');
    // Dark mode is set before the first paint (theme-boot.js), so moving between pages never flashes white:
    // even while theme.js is held back, every page already starts dark.
    await page.evaluate(() => localStorage.setItem('playground-theme', 'dark'));
    await page.route('**/js/theme.js', async route => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      await route.continue().catch(() => {});
    });
    for (const target of ['studio.html#overview', 'project.html?id=none', 'showcase.html?u=playground', 'index.html', 'preview.html']) {
      await page.goto('about:blank');  // a fresh document each time (a hash-only change would not reload)
      await page.goto(`${base}/${target}`, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.body !== null);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', `${target} starts dark`);
    }
    await page.unroute('**/js/theme.js');
    await page.goto(`${base}/studio.html#overview`);
    await page.evaluate(() => localStorage.removeItem('playground-theme'));
    assert.deepEqual(errors, []);
    check('Mobile: one-row header, drawer with Escape and focus return, dialog fits, no white flash, no JavaScript errors');

    // 自我介紹 is edited in 帳號與隱私 (個人檔案) and shows on the showcase as plain text.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${base}/studio.html#account`);
    await page.locator('#bio-form #showcase-bio').fill('喜歡<b>合作</b>解謎');
    await page.locator('#bio-form button[type=submit]').click();
    await page.locator('#bio-result:has-text("已儲存")').waitFor();
    await page.goto(`${base}/showcase.html?u=me`);
    await page.waitForFunction(() => document.querySelector('#designer-bio')?.textContent === '喜歡<b>合作</b>解謎');
    assert.equal(await page.locator('#designer-bio b').count(), 0);
    check('Profile: 自我介紹 is edited in 帳號與隱私 and shown on the showcase as text');
  } finally {
    fs.mkdirSync('test-results', { recursive: true });
    fs.writeFileSync('test-results/studio-report.json', JSON.stringify({ passed, errors }, null, 2));
    if (browser) await browser.close();
    server.kill();
    await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
