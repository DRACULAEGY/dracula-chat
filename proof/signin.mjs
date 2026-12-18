// Signs the app inside the emulator's WebView in as the test account, over CDP (debug build only).
import puppeteer from 'puppeteer';
const A = { phone: '01000000011', pass: 'test1234' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const v = await fetch('http://127.0.0.1:9222/json/version').then((r) => r.json()).catch((e) => null);
  if (!v) { console.error('[signin] no devtools endpoint on 9222'); process.exit(2); }
  console.log('[signin] devtools', v.Browser || '');
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: null });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().includes('dracula-chat')) || pages[0];
  console.log('[signin] attached', page.url());
  await page.waitForFunction(() => document.querySelector('#screen-auth.active'), { timeout: 60000 });
  await page.evaluate((u) => {
    document.querySelector('#auth-phone').value = u.phone;
    document.querySelector('#auth-pass').value = u.pass;
    document.querySelector('#auth-submit').click();
  }, A);
  await page.waitForFunction(() => document.querySelector('#screen-home.active'), { timeout: 60000 });
  console.log('[signin] home screen active');
  await browser.disconnect();
})().catch((e) => { console.error('[signin] failed', String(e).slice(0, 300)); process.exit(1); });
