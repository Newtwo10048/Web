const { chromium, devices } = require('playwright');
(async () => {
 const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--window-size=430,960'] });
 const context = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
 const page = await context.newPage();
 await page.goto('http://127.0.0.1:7777/');
 await page.locator('.post').first().waitFor();
 await page.screenshot({ path: 'test-results/mobile-preview.png', fullPage: true });
 console.log(JSON.stringify({title: await page.title(), viewport: page.viewportSize()}));
 browser.on('disconnected', () => process.exit(0));
})().catch(error => { console.error(error); process.exit(1); });
