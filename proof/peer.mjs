// Browser peer for the Android call proof: signs in as the callee, answers, records stats.
import puppeteer from 'puppeteer';
import fs from 'fs';

const APP = 'https://dracula-chat.web.app/?demo=1';
const B = { name: 'TesterB', phone: '01000000012', pass: 'test1234' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.env.OUT_DIR || 'proof-out';
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log('[peer]', ...a);

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(400); }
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
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  try {
    const p = await browser.newPage();
    await p.setViewport({ width: 900, height: 700 });
    p.on('pageerror', (e) => log('pageerror', String(e).slice(0, 160)));
    await p.goto(APP, { waitUntil: 'domcontentloaded' });
    await until(() => p.$('#screen-auth.active'), 30000, 'auth');
    await p.evaluate((u) => {
      document.querySelector('#auth-phone').value = u.phone;
      document.querySelector('#auth-pass').value = u.pass;
      document.querySelector('#auth-submit').click();
    }, B);
    await until(() => p.$('#screen-home.active'), 30000, 'home');
    log('callee signed in');

    await until(() => p.evaluate(() => {
      const a = document.querySelector('#incoming-actions');
      return !!(a && !a.hidden);
    }), 180000, 'incoming call');
    out.incomingStatus = await p.evaluate(() => (document.querySelector('#call-status') || {}).textContent);
    log('incoming:', out.incomingStatus);
    await p.screenshot({ path: OUT + '/peer-incoming.png' });
    await p.evaluate(() => document.querySelector('#accept-btn').click());
    log('accepted');

    await sleep(20000);
    out.status = await p.evaluate(() => (document.querySelector('#call-status') || {}).textContent);
    out.stats = await stats(p);
    await p.screenshot({ path: OUT + '/peer-call.png' });
    log('status', out.status, JSON.stringify(out.stats));
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.error = e.message;
    log('ERROR', e.message);
  } finally {
    fs.writeFileSync(OUT + '/peer-stats.json', JSON.stringify(out, null, 2));
    await browser.close();
  }
})();
