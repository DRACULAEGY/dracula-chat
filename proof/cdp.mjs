// Minimal CDP driver over the `ws` package (puppeteer's connect hangs against this WebView).
import WebSocket from 'ws';
const cmd = process.argv[2] || 'status';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageWs() {
  const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json());
  const page = (list || []).find((t) => (t.url || '').includes('dracula-chat'));
  if (!page) throw new Error('no app page in /json/list');
  return page.webSocketDebuggerUrl;
}

async function withCdp(fn) {
  const ws = new WebSocket(await pageWs());
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const send = (method, params) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
    setTimeout(() => rej(new Error('cdp timeout ' + method)), 15000);
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('page exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result?.value;
  };
  try { return await fn(ev); } finally { ws.close(); }
}

const A = { phone: process.env.PROOF_PHONE || '01000000011', pass: process.env.PROOF_PASS || 'test1234' };
try {
  if (cmd === 'eval-js') {
    const expr = process.argv[3] || '1';
    const r = await withCdp((ev) => ev(expr));
    console.log('[cdp] eval', JSON.stringify(r));
  } else if (cmd === 'status') {
    const out = await withCdp(async (ev) => ({ url: await ev('location.href'), bridge: await ev('typeof window.NativeLock'), auth: await ev("!!document.querySelector('#screen-auth.active')"), home: await ev("!!document.querySelector('#screen-home.active')") }));
    console.log('[cdp] status', JSON.stringify(out));
  } else if (cmd === 'callui') {
    const r = await withCdp((ev) => ev(`(() => {
      document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
      const c = document.querySelector('#screen-call'); c.classList.add('active');
      const n = document.querySelector('#call-name'); if (n) n.textContent = 'TesterB';
      const st = document.querySelector('#call-status'); if (st) st.textContent = 'مكالمة صوت واردة…';
      const ia = document.querySelector('#incoming-actions'); if (ia) ia.hidden = false;
      const eb = document.querySelector('#end-btn'); if (eb) eb.style.display = 'none';
      const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      const cs = getComputedStyle(document.querySelector('.call'));
      return { iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, vw: (window.visualViewport||{}).width, vh: (window.visualViewport||{}).height,
        screen: box('#screen-call'), stage: box('.call-stage'), name: box('#call-name'), controls: box('.call-controls'), incoming: box('.incoming-actions'),
        flexDir: cs.flexDirection, cssHref: (document.querySelector('link[rel=stylesheet]')||{}).href, sw: !!navigator.serviceWorker.controller };
    })()`));
    console.log('[cdp] callui', JSON.stringify(r));
  } else if (cmd === 'layout') {
    const r = await withCdp((ev) => ev(`(() => {
      const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      return { iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, vv: (window.visualViewport ? [Math.round(visualViewport.width), Math.round(visualViewport.height)] : null),
        screen: box('#screen-call'), stage: box('.call-stage'), name: box('#call-name'), controls: box('.call-controls'), incoming: box('.incoming-actions'), css: getComputedStyle(document.querySelector('.call')||document.body).flexDirection };
    })()`));
    console.log('[cdp] layout', JSON.stringify(r));
  } else if (cmd === 'call-on') {
    console.log('[cdp] call-on ->', await withCdp((ev) => ev('window.NativeLock.setCallActive(true), "ok"')));
  } else if (cmd === 'call-off') {
    console.log('[cdp] call-off ->', await withCdp((ev) => ev('window.NativeLock.setCallActive(false), "ok"')));
  } else if (cmd === 'signin') {
    const res = await withCdp(async (ev) => {
      await ev(`(() => { document.querySelector('#auth-phone').value='${A.phone}'; document.querySelector('#auth-pass').value='${A.pass}'; document.querySelector('#auth-submit').click(); return 'clicked'; })()`);
      for (let i = 0; i < 40; i++) {
        if (await ev("!!document.querySelector('#screen-home.active')")) return 'home';
        await sleep(1000);
      }
      const err = await ev("(document.querySelector('#auth-error')||{}).textContent || ''");
      return 'no home: ' + err;
    });
    console.log('[cdp] signin ->', res);
  }
} catch (e) {
  console.error('[cdp] failed', String(e).slice(0, 300));
  process.exit(1);
}
