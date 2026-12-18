// Checks the lock/call bridge directly: the native shell must hide the lock when the app reports a call screen.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const v = await fetch('http://127.0.0.1:9222/json/version').then((r) => r.json()).catch(() => null);
  if (!v) { console.error('[bridge] no devtools endpoint on 9222'); process.exit(2); }
  const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json()).catch(() => []);
  const page = (list || []).find((t) => (t.url || '').includes('dracula-chat'));
  if (!page) { console.error('[bridge] no app page'); process.exit(3); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const send = (method, params) => new Promise((res, rej) => {
    const myId = ++id;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === myId) { ws.removeEventListener('message', onMsg); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.value;
  console.log('[bridge] page', page.url, 'NativeLock:', await ev('typeof window.NativeLock'));
  await ev('window.NativeLock.setCallActive(true)');
  await sleep(1200);
  console.log('[bridge] on');
  await sleep(1200);
  await ev('window.NativeLock.setCallActive(false)');
  await sleep(1200);
  console.log('[bridge] off');
  ws.close();
})().catch((e) => { console.error('[bridge] failed', String(e).slice(0, 200)); process.exit(1); });
