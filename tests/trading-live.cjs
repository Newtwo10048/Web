// Optional live-network smoke; run a local server first. Not a deterministic test.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let responseInfo;
  page.on('response', response => {
    if (response.url().startsWith('https://api.scryfall.com/cards/search')) {
      responseInfo = { status: response.status(), url: response.url() };
    }
  });
  try {
    await page.goto(new URL('trading.html', process.env.BASE_URL || 'http://127.0.0.1:7777/').href);
    await page.locator('[data-view="catalog"]').click();
    await page.locator('#catalog-query').fill('Lightning Bolt');
    await page.locator('#catalog-form button').click();
    await page.waitForFunction(() => !document.querySelector('#catalog-form button').disabled, { timeout: 20000 });
    const count = await page.locator('.catalog-card').count();
    const message = await page.locator('#catalog-status').innerText();
    assert(count > 0, message);
    assert.equal(responseInfo.status, 200);
    await page.locator('.catalog-card').first().scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll('.catalog-card img')].every(img => img.complete), null, { timeout: 15000 });
    const loadedImages = await page.locator('.catalog-card img').evaluateAll(images => images.filter(img => img.naturalWidth > 0).length);
    fs.mkdirSync('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/trading-live-catalog.png', fullPage: true });
    const record = { timestamp: new Date().toISOString(), ...responseInfo, rendered: count, loadedImages, message };
    fs.writeFileSync('test-results/trading-live.json', JSON.stringify(record, null, 2));
    console.log(JSON.stringify(record));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
