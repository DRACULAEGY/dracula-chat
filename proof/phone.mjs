// Drives the app inside the Android emulator's WebView over CDP: sign in, open the chat, place a call.
import puppeteer from 'puppeteer';
import fs from 'fs';

const A = { name: 'TesterA', phone: '01000000011', pass: 'test1234' };
const B_PHONE = '01000000012';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.env.OUT_DIR || 'proof-out';
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log('[phone]', ...a);

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(500); }
  throw new Error('timeout: ' + label);
}

const stats = (page) => page.evaluate(async () => {
  const pc = window.__pc;
  if (!pc) return { error: 'no peer connection' };
  const s = await pc.getStats();
  const inbound = {}, outbound = {}, pair = {};
  s.forEach((r) => {
    if (r.type === 'inbound-rtp') inbound[r.kind || r.mediaType] = { bytes: r.bytesReceived, packets: r.packetsReceived, frames: r.framesDecoded, level: r.audioLevel };
    if (r.type === 'outbound-rtp') outbound[r.kind || r.mediaType] = { bytes: r.bytesSent, packets: r.packetsSent, frames: r.framesEncoded };
    if (r.type === 'candidate-pair' && (r.nominated || r.selected)) { pair.state = r.state; pair.sent = r.bytesSent; pair.received = r.bytesReceived; }
  });
  return { ice: pc.iceConnectionState, conn: pc.connectionState, pair, inbound, outbound };
});

(async () => {
  const out = {};
  try {
    const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: null });
    const pages = await browser.pages();
    const page = pages.find((p) => p.url().includes('dracula-chat')) || pages[0];
    log('attached to', page.url());
    await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true });

    await until(() => page.$('#screen-auth.active'), 60000, 'auth screen');
    await page.evaluate((u) => {
      document.querySelector('#auth-phone').value = u.phone;
      document.querySelector('#auth-pass').value = u.pass;
      document.querySelector('#auth-submit').click();
    }, A);
    await until(() => page.$('#screen-home.active'), 40000, 'home');
    log('caller signed in');

    await page.evaluate(() => document.querySelector('#new-chat-btn').click());
    await until(() => page.$('#new-phone'), 10000, 'new chat modal');
    await page.evaluate((ph) => { document.querySelector('#new-phone').value = ph; }, B_PHONE);
    await page.evaluate(() => document.querySelector('#modal-ok').click());
    await until(() => page.$('#screen-chat.active'), 20000, 'chat open');
    log('chat open');

    await page.evaluate(() => document.querySelector('#audio-call-btn').click());
    log('audio call placed');
    await sleep(15000);
    out.status = await page.evaluate(() => (document.querySelector('#call-status') || {}).textContent);
    out.stats = await stats(page);
    out.screen = await page.evaluate(() => document.querySelector('.screen.active')?.id);
    await page.screenshot({ path: OUT + '/phone-call.png' });
    log('status', out.status, JSON.stringify(out.stats));
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.error = e.message;
    log('ERROR', e.message);
  } finally {
    fs.writeFileSync(OUT + '/phone-stats.json', JSON.stringify(out, null, 2));
  }
})();
