// Callee side, meant to run on a different network than the caller: signs in as TesterB,
// answers the call, and prints the ICE candidate pair plus RTP counters.
import puppeteer from 'puppeteer';
import fs from 'fs';
const OUT = process.env.OUT_DIR || 'proof-out';
fs.mkdirSync(OUT, { recursive: true });
const B = { phone: '01000000012', pass: 'test1234' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[callee]', ...a);
const until = async (fn, ms, label) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(500); } throw new Error('timeout ' + label); };

const stats = (page) => page.evaluate(async () => {
  const pc = window.__pc;
  if (!pc) return { error: 'no pc' };
  const s = await pc.getStats();
  const byId = {}; s.forEach((r) => { byId[r.id] = r; });
  const out = { ice: pc.iceConnectionState, conn: pc.connectionState, candidates: {}, pair: null, inbound: {}, outbound: {} };
  s.forEach((r) => {
    if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
      const k = (r.type === 'local-candidate' ? 'local:' : 'remote:') + (r.candidateType || '?');
      out.candidates[k] = (out.candidates[k] || 0) + 1;
    }
    if (r.type === 'candidate-pair' && (r.nominated || r.selected)) {
      const l = byId[r.localCandidateId], rm = byId[r.remoteCandidateId];
      out.pair = { state: r.state, nominated: !!r.nominated, selected: !!r.selected, bytesSent: r.bytesSent, bytesReceived: r.bytesReceived,
        local: l ? l.candidateType : null, remote: rm ? rm.candidateType : null, protocol: l ? l.protocol : null };
    }
    if (r.type === 'inbound-rtp') out.inbound[r.kind || r.mediaType] = { bytes: r.bytesReceived, packets: r.packetsReceived, level: r.audioLevel };
    if (r.type === 'outbound-rtp') out.outbound[r.kind || r.mediaType] = { bytes: r.bytesSent, packets: r.packetsSent };
  });
  return out;
});

const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const result = {};
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 400, height: 720 });
  await p.goto(process.env.APP_URL || 'https://dracula-chat.web.app/', { waitUntil: 'domcontentloaded' });
  await until(() => p.$('#screen-auth.active'), 30000, 'auth');
  await p.evaluate((u) => { document.querySelector('#auth-phone').value = u.phone; document.querySelector('#auth-pass').value = u.pass; document.querySelector('#auth-submit').click(); }, B);
  await until(() => p.$('#screen-home.active'), 30000, 'home');
  log('callee signed in and waiting for the ring');
  await until(() => p.evaluate(() => { const a = document.querySelector('#incoming-actions'); return !!(a && !a.hidden); }), 240000, 'incoming');
  log('incoming call visible');
  await p.evaluate(() => document.querySelector('#accept-btn').click());
  try { await until(() => p.evaluate(() => { const s = document.querySelector('#call-status'); return s && /متصلة|00:0/.test(s.textContent); }), 30000, 'answered'); log('media flowing'); }
  catch (e) { log('no media yet, recording what the ICE layer did anyway'); }
  result.atAnswer = await stats(p);
  await sleep(12000);
  result.after12s = await stats(p);
  await p.screenshot({ path: OUT + '/y1-callee-call.png' });
  await sleep(6000);
  result.after18s = await stats(p);
  await p.evaluate(() => { const b = document.querySelector('#end-btn'); if (b) b.click(); }).catch(() => {});
} catch (e) {
  result.error = String(e).slice(0, 300);
} finally {
  console.log(JSON.stringify(result, null, 1));
  fs.writeFileSync(OUT + '/peerstats.json', JSON.stringify(result, null, 1));
  await browser.close();
}
