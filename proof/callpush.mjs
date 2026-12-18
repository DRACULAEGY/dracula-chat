// Rings TesterA (the device) with a real video call from TesterB and keeps it ringing.
import puppeteer from 'puppeteer';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TARGET = process.env.TARGET_UID || 'FPO4SyK31mZpZoy9C1KhIB2poc72';
const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox','--disable-dev-shm-usage','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required'] });
const p = await (await b.createBrowserContext()).newPage();
p.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 150)));
p.on('console', (m) => { const t = m.text(); if (/ring push|push token|__setPushToken/i.test(t)) console.log('CON', t.slice(0, 200)); });
await p.goto('https://dracula-chat.web.app/', { waitUntil: 'networkidle2' });
await p.waitForFunction(() => document.querySelector('#screen-auth.active'), { timeout: 30000 });
await p.evaluate(() => { document.querySelector('#auth-phone').value='01000000012'; document.querySelector('#auth-pass').value='test1234'; document.querySelector('#auth-submit').click(); });
await p.waitForSelector('#chat-list .row', { timeout: 30000 });
await p.evaluate(async (target) => {
  const mod = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js');
  const appMod = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js');
  const authMod = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js');
  const app = appMod.getApps()[0];
  const db = mod.getFirestore(app), auth = authMod.getAuth(app);
  const uid = auth.currentUser.uid;
  const id = [uid, target].sort().join('_');
  await mod.setDoc(mod.doc(db, 'chats', id), { members: [uid, target].sort(), createdAt: Date.now(), lastAt: Date.now(), lastMessage: '' }, { merge: true });
}, TARGET);
await p.reload({ waitUntil: 'networkidle2' });
await p.waitForSelector('#chat-list .row', { timeout: 30000 });
await sleep(4000);
const picked = await p.evaluate(() => {
  const rows = [...document.querySelectorAll('#chat-list .row')];
  console.log('ROWS', JSON.stringify(rows.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 40))));
  const r = rows.find((x) => /TesterA|01000000011/.test(x.textContent)) || rows.find((x) => /ابدأ الكلام/.test(x.textContent));
  if (!r) return { ok: false, texts: rows.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)) };
  r.click();
  return { ok: true };
});
console.log('PICK', JSON.stringify(picked));
if (!picked.ok) { await b.close(); process.exit(1); }
await sleep(3000);
await p.evaluate(() => document.querySelector('#video-call-btn').click());
console.log('ringing TesterA at', new Date().toISOString());
for (let i = 0; i < 14; i++) {
  await sleep(5000);
  const st = await p.evaluate(() => ({ s: document.querySelector('#call-status').textContent, c: window.__pc ? window.__pc.connectionState : 'none' }));
  console.log('t+' + ((i + 1) * 5) + 's', JSON.stringify(st));
  if (st.c === 'connected') { console.log('ANSWERED'); break; }
}
await sleep(3000);
await b.close();
