import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signInWithPopup, GoogleAuthProvider, signInWithCredential, signOut, deleteUser,
  linkWithPopup, reauthenticateWithPopup,
  updateProfile, updatePassword, reauthenticateWithCredential, EmailAuthProvider, linkWithCredential, fetchSignInMethodsForEmail
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, getDocFromServer, getDocsFromServer, setDoc, updateDoc, collection, query, where, onSnapshot,
  addDoc, orderBy, limit, startAfter, endBefore, serverTimestamp, getDocs, deleteDoc, arrayUnion, arrayRemove, increment, FieldPath, deleteField, writeBatch,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import {
  getStorage, ref as storageRef, uploadBytes, getDownloadURL
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';

/* ------------------------------------------------------------------ config */
/* مشروع الإنتاج */
const PROD_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY",
  authDomain: "dracula-chat.firebaseapp.com",
  projectId: "dracula-chat",
  storageBucket: "dracula-chat.firebasestorage.app",
  messagingSenderId: "454402247171",
  appId: "1:454402247171:web:3564cc5405444f56545c36"
};
/* مشروع الفحص (منفصل تمامًا عن مشروع المستخدم): بيتفعّل بـ?proj=qa أو بالدومين qa.
   لحد ما المشروع ده يتعمل، أي تشغيل بيه بيقول بوضوح إنه مش متظبط بدل ما يكتب في الإنتاج. */
const QA_FIREBASE_CONFIG = window.__DC_QA_CONFIG || null;
function pickFirebaseConfig() {
  let qa = false;
  try {
    qa = new URLSearchParams(location.search).get('proj') === 'qa' || /(^|\.)qa\./i.test(location.hostname);
  } catch (e) { qa = false; }
  if (!qa) return { cfg: PROD_FIREBASE_CONFIG, qa: false };
  if (!QA_FIREBASE_CONFIG || !QA_FIREBASE_CONFIG.projectId) {
    return { cfg: PROD_FIREBASE_CONFIG, qa: false, missing: true };
  }
  return { cfg: QA_FIREBASE_CONFIG, qa: true };
}
const __fbPick = pickFirebaseConfig();
const firebaseConfig = __fbPick.cfg;
const IS_QA_PROJECT = __fbPick.qa;
if (__fbPick.missing) {
  setTimeout(() => {
    try { toast('مشروع الفحص (?proj=qa) مش متظبط — شغال على مشروع الإنتاج'); } catch (e) {}
  }, 1200);
}

// keep the last few runtime failures where they can be read back, even on a fresh profile
window.__dchatErrs = [];
function __dchatLog(kind, msg) {
  try {
    window.__dchatErrs.push(kind + ':' + String(msg).slice(0, 200));
    localStorage.setItem('dchatErrs', JSON.stringify(window.__dchatErrs.slice(-10)));
  } catch (e) {}
}
window.addEventListener('error', (e) => __dchatLog('err', (e && e.message) || 'unknown'));
window.addEventListener('unhandledrejection', (e) => __dchatLog('rej', (e && e.reason && (e.reason.code || e.reason.message)) || 'unknown'));
/* ------------------------------------------------------------------ accounts on this device
   Each account gets its own named Firebase app, so its sign-in is stored separately and
   switching accounts never asks for a password again. Switching reloads the page, which is
   the only way to be sure nothing from the previous account stays in memory. */
const ACCOUNTS_KEY = 'dcAccounts';
const ACTIVE_SLOT_KEY = 'dcActiveSlot';
function readAccounts() {
  try {
    const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((a) => a && a.uid && typeof a.slot === 'string') : [];
  } catch (e) { return []; }
}
function writeAccounts(list) {
  try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list)); } catch (e) {}
}
function accountSlotName(uid) { return 'dc' + String(uid).replace(/[^A-Za-z0-9]/g, '').slice(0, 20); }
function slotApp(slot) { return slot ? initializeApp(firebaseConfig, slot) : app; }
const activeSlot = (() => { try { return localStorage.getItem(ACTIVE_SLOT_KEY) || ''; } catch (e) { return ''; } })();
const app = activeSlot ? initializeApp(firebaseConfig, activeSlot) : initializeApp(firebaseConfig);
const auth = getAuth(app);
/* كاش دائم على الجهاز: الفتحة التانية والتنقل بين الشاشات بيتقروا من الديسك بدل السيرفر.
   أي حاجة محتاجة حداثة بتستخدم getDocFromServer زي ما هي. */
/* الكاش الدائم (IndexedDB) اتشال: كسر فحص «المحادثة الجديدة تظهر». بيرجع لما نلاقي طريقة آمنة. */
const db = getFirestore(app);
const storage = getStorage(app);
auth.languageCode = 'ar';


/* ------------------------------------------------------------------ مراقبة الاتصال بالسيرفر */
/* الـlistener بيموت في هدوء لو السيرفر رفض (429/resource-exhausted) والشاشة بتفضل على آخر حالة.
   listen() بتضيف error callback لكل اشتراك، وبانر «مش قادر أوصل للسيرفر» منفصل عن «مفيش نت». */
const serverState = { down: false, lastOkAt: 0, reason: '', lastRetryAt: 0 };
try { window.__dcServer = serverState; } catch (e) {}
function hhmm(ms) {
  try { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); } catch (e) { return ''; }
}
function renderServerBanner() {
  let b = document.getElementById('server-bar');
  const online = (typeof navigator === 'undefined') ? true : navigator.onLine;
  const show = serverState.down && online;
  if (!show) { if (b) b.classList.remove('on'); return; }
  if (!b) {
    b = document.createElement('div');
    b.id = 'server-bar';
    b.className = 'server-bar';
    document.body.appendChild(b);
  }
  const when = serverState.lastOkAt ? ('آخر تحديث ' + hhmm(serverState.lastOkAt)) : 'مفيش تحديث من أول ما فتحت';
  b.replaceChildren();
  const txt = document.createElement('span');
  txt.textContent = 'مش قادر أوصل للسيرفر — ' + when;
  b.appendChild(txt);
  let inCall = false;
  try { inCall = !!(document.getElementById('call-screen') && !document.getElementById('call-screen').hidden); } catch (e) {}
  if (inCall) {
    const c2 = document.createElement('span');
    c2.textContent = ' · المكالمات ممكن ماتوصلش دلوقتي';
    b.appendChild(c2);
  }
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = 'حدّث';
  btn.addEventListener('click', () => { try { retryServerNow(); } catch (e) {} });
  b.appendChild(btn);
  b.classList.add('on');
}
function markServerOk() {
  serverState.lastOkAt = Date.now();
  serverState.fails = 0;
  if (serverState.down) { serverState.down = false; renderServerBanner(); }
}
function markServerDown(err) {
  try {
    const code = String((err && (err.code || err.message)) || '');
    if (chatsOrderedOk && /failed-precondition/i.test(code)) { chatsOrderedOk = false; setTimeout(() => { try { watchChats(); } catch (e) {} }, 400); }
  } catch (e) {}
  const code = (err && (err.code || err.message)) || 'unknown';
  serverState.reason = String(code).slice(0, 120);
  /* غلطة واحدة مابتقلبش الشاشة بانر: مستمع واحد بيرجع permission-denied مايعنيش إن السيرفر واقع.
     البانر بيطلع بعد خطأين ورا بعض، وأي نجاح بيصفّر العدّاد. */
  serverState.fails = (serverState.fails || 0) + 1;
  if (serverState.fails < 2) return;
  if (!serverState.down) { serverState.down = true; }
  renderServerBanner();
}
function listen(ref, a, b) {
  const opts = b ? a : null;
  const next = b || a;
  const wrapped = (snap) => {
    try { if (!(snap && snap.metadata && snap.metadata.fromCache)) markServerOk(); } catch (e) {}
    return next(snap);
  };
  const onErr = (e) => { try { markServerDown(e); } catch (e2) {} };
  return opts ? onSnapshot(ref, opts, wrapped, onErr) : onSnapshot(ref, wrapped, onErr);
}
function retryServerNow() {
  serverState.lastRetryAt = Date.now();
  serverState.down = false;
  renderServerBanner();
  try { if (me && me.uid) { watchChats(); if (storiesLoaded) watchStories(); } } catch (e) {}
  try { if (activeChat && activeChat.id) subscribeMessages(activeChat.id); } catch (e) {}
  try { if (typeof initCalls === 'function') initCalls(); } catch (e) {}
  toast('بنحاول نوصل للسيرفر…');
}
window.addEventListener('online', () => { setTimeout(() => { try { retryServerNow(); } catch (e) {} }, 800); });
/* فحص صحة: قراءة واحدة كل ٥ دقايق وانت في التطبيق. لو فشلت يبقى السيرفر مش رادّ
   حتى لو الـlisteners ساكتة (ده اللي بيخلي الشاشة تبان شغالة وهي ميّتة). */
async function serverHealthCheck() {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (document.visibilityState === 'hidden') return;
    if (!me || !me.uid) return;
    await getDocFromServer(doc(db, 'users', me.uid, 'private', 'health'));
    markServerOk();
  } catch (e) { markServerDown(e); }
}
setTimeout(() => { try { serverHealthCheck(); } catch (e) {} }, 40000);
setInterval(() => { try { serverHealthCheck(); } catch (e) {} }, 300000);
setTimeout(() => { try { renderServerBanner(); } catch (e) {} }, 3000);
/* منبه يومي: فحص كل دقيقة — لو الوقت جه والنهاردة مافيش إشعار، نطلع إشعار محلي */
function checkDailyReminder() {
  try {
    const r = DCget('dcReminder', null);
    if (!r || !r.on || !r.time) return;
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const day = now.toISOString().slice(0, 10);
    if (hhmm < r.time) return;
    if (r.lastFired === day) return;
    DCset('dcReminder', Object.assign({}, r, { lastFired: day }));
    try {
      if (window.Notification && Notification.permission === 'granted') new Notification('دي شات', { body: 'افتكرت تطمن على رسايلك؟' });
      else toast('منبه: افتكرت تطمن على رسايلك؟');
    } catch (e) { try { toast('منبه: افتكرت تطمن على رسايلك؟'); } catch (e2) {} }
  } catch (e) {}
}
/* مناسبات النهاردة: إشعار مرة واحدة في اليوم لكل مناسبة */
function checkEventReminders() {
  try {
    const list = DCget('dcEvents', []) || [];
    const day = new Date().toISOString().slice(0, 10);
    const done = DCget('dcEventsFired', {}) || {};
    const due = list.filter((e) => dcDaysTo(e.d) === 0 && done[String(e.t) + '|' + day] !== true);
    if (!due.length) return 0;
    due.forEach((e) => { done[String(e.t) + '|' + day] = true; });
    DCset('dcEventsFired', done);
    const msg = 'النهاردة: ' + due.map((e) => String(e.t)).join('، ');
    try {
      if (window.Notification && Notification.permission === 'granted') new Notification('دي شات — مناسبة', { body: msg });
      else toast(msg);
    } catch (e) { try { toast(msg); } catch (e2) {} }
    return due.length;
  } catch (e) { return 0; }
}
window.__dcCheckEvents = () => checkEventReminders();
setInterval(() => { try { checkDailyReminder(); } catch (e) {} try { checkEventReminders(); } catch (e) {} }, 60000);
setInterval(() => { try { applyFocusMute(); } catch (e) {} }, 60000);
setTimeout(() => { try { applyFocusMute(); } catch (e) {} }, 9000);
[0, 400, 1500, 4000, 8000].forEach((t) => setTimeout(() => { try { dchatApplyBlur(); dchatApplyFont(); } catch (e) {} try { dchatApplyLandscape(); dchatApplyTablet(); dchatApplyWatch(); } catch (e) {} }, t));
setTimeout(() => { try { checkDailyReminder(); } catch (e) {} try { checkEventReminders(); } catch (e) {} }, 12000);

/* ------------------------------------------------------------------ helpers */
/* عدّاد قراءات تقديري: كل مستند بييجي من السيرفر (مش من الكاش) بيتحسب.
   للعرض في شاشة التشخيص بس — مش بيأثر على أي حاجة. */
const readStats = { docs: 0, sessions: 0, startedAt: Date.now() };
try { readStats.sessions = Number(localStorage.getItem('dchat.sessions') || 0) + 1; localStorage.setItem('dchat.sessions', String(readStats.sessions)); } catch (e) {}
function countReads(n) { try { readStats.docs += Math.max(0, Number(n) || 0); } catch (e) {} }
function readStatsLine() {
  const mins = Math.max(1, Math.round((Date.now() - readStats.startedAt) / 60000));
  return readStats.docs + ' مستند من السيرفر في الجلسة (' + mins + ' دقيقة) · جلسة #' + readStats.sessions;
}
const $ = (s) => document.querySelector(s);
const chatMembers = (peerUid) => (peerUid === me.uid ? [me.uid] : [me.uid, peerUid].sort());
const groupMembers = (ids) => Array.from(new Set([me.uid].concat(ids || []))).sort();
/* The chat document is only bookkeeping: its members, its last line, the unread badge.
   A message that is already written must never be reported as failed because this part broke. */
const touchChat = async (id, peerUid, patch) => {
  try {
    /* عدّاد الشارات: كل رسالة بتتبعت بتمر من هنا (patch.lastMessage) */
    try { if (patch && patch.lastMessage && typeof bumpSentCount === 'function') bumpSentCount(); } catch (e) {}
    // A group has no single peer: the unread badge goes to every member except me, one field each.
    if (!peerUid && activeChat && activeChat.isGroup && activeChat.id === id) {
      const members = activeChat.members || [];
      const upd = { members, lastAt: serverTimestamp(), lastFrom: me.uid };
      const p = Object.assign({}, patch);
      delete p.unread;
      if (p.typing) { Object.keys(p.typing).forEach((k) => { upd['typing.' + k] = p.typing[k]; }); delete p.typing; }
      Object.assign(upd, p);
      members.forEach((u) => { if (u !== me.uid) upd['unread.' + u] = increment(1); });
      await updateDoc(doc(db, 'chats', id), upd);
      return true;
    }
    /* القاعدة بتقارن members بالظبط (والترتيب جزء من المقارنة). إعادة كتابة members في كل رسالة
       كانت بتخلي تحديث صف المحادثة مرفوض لو ترتيب الأعضاء في المستند مختلف — يعني آخر رسالة
       وعدّاد غير المقروء مايوصلوش للقائمة. بنكتب members وقت الإنشاء بس. */
    /* العدّاد بيتكتب بمفتاح منقّط (unread.<uid>) مش كخريطة: كتابة الخريطة كلها كانت
       بتستبدل الحقل، فالزيادة تبدأ من صفر كل مرة والعدّاد يفضل «١» مهما وصلت رسايل. */
    const base = { lastAt: serverTimestamp(), lastFrom: me.uid };
    const rest = Object.assign({}, patch);
    ['unread', 'typing'].forEach((k) => {
      const v = rest[k];
      if (v && typeof v === 'object') {
        Object.keys(v).forEach((uid) => { base[k + '.' + uid] = v[uid]; });
        delete rest[k];
      }
    });
    Object.assign(base, rest);
    try {
      await updateDoc(doc(db, 'chats', id), base);
      return true;
    } catch (e) {
      const code = String((e && e.code) || '');
      if (code.indexOf('not-found') < 0) throw e;
      await setDoc(doc(db, 'chats', id), { members: chatMembers(peerUid), hidden: false, ...base }, { merge: true });
      return true;
    }
  } catch (e) { console.warn('chat meta update failed', String(e)); return false; }
};
// Everything that comes from a contact, a message or a name goes through this before it meets HTML.
const esc = (x) => String(x == null ? '' : x)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩', FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const digits = (p) => String(p || '')
  .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
  .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
  .replace(/\D/g, '');
function normPhone(p) {
  let d = digits(p);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '20' + d.slice(1);
  if (d.length === 10 && d.startsWith('1')) d = '20' + d;
  return d;
}
const phoneEmail = (p) => `p${normPhone(p)}@phone.dracula.chat`;
const prettyPhone = (p) => { const d = normPhone(p); return d.startsWith('20') ? '0' + d.slice(2) : d; };

let toastTimer;
/* The clipboard API is missing on plain HTTP and can be refused inside an Android WebView,
   so every copy goes through here: the modern API first, a hidden textarea as the fallback. */
async function copyText(text) {
  const t = String(text == null ? '' : text);
  if (!t) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(t); return true; }
  } catch (e) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { ta.setSelectionRange(0, ta.value.length); } catch (e) {}
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (e) { return false; }
}
window.__copyText = copyText;

/* Search across every chat: each conversation is asked for its own matches, so this finds
   messages in chats that were never opened on this device. */
async function globalSearch(q) {
  const needle = String(q || '').trim();
  if (needle.length < 2) return [];
  const chats = (allChats || []).filter((c) => chatIsVisible(c) && !childBlocks(c));
  /* التكلفة: كل بحث = استعلام بادئة لكل محادثة (٨ مستندات)، والمسح الأعمق
     (آخر ٣٠ رسالة) بيمشي **بس** للمحادثات اللي مرجعتش نتيجة بادئة.
     مفيش مسح متكرر: النتيجة بتتكاش لـ٩٠ ثانية لنفس الكلمة ونفس المحادثات. */
  const GS_CAP = 40;
  const GS_DEEP = 30;
  const list = chats.slice(0, GS_CAP);
  const sig = needle + '|' + list.map((c) => c.id).join(',');
  const cached = globalSearch._cache && globalSearch._cache[sig];
  if (cached && (Date.now() - cached.at) < 90000) {
    const hit = cached.res.slice();
    const meta = cached.meta || {};
    /* الكاش لازم يرجّع نفس الحقول الإضافية، وإلا سطر الشرح على الشاشة يختفي في البحث المتكرر */
    try {
      hit.scanned = meta.scanned; hit.total = meta.total; hit.deep = meta.deep;
      hit.docsRead = meta.docsRead; hit.cached = true;
    } catch (e) {}
    return hit;
  }
  const out = [];
  const seen = new Set();
  const add = (cid, d) => {
    const m = d.data() || {};
    if (m.deleted) return;
    const key = cid + '/' + d.id;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ chatId: cid, msgId: d.id, text: String(m.text || '').slice(0, 140), ts: m.ts && m.ts.toMillis ? m.ts.toMillis() : 0 });
  };
  const stats = { queries: 0, docs: 0, deep: 0 };
  globalSearch._stats = stats;
  const scanOne = async (c) => {
    const col = collection(db, 'chats', c.id, 'messages');
    let prefixHits = 0;
    try {
      const snap = await getDocs(query(
        col,
        where('text', '>=', needle),
        where('text', '<=', needle + '\uf8ff'),
        orderBy('text'),
        limit(8)
      ));
      stats.queries++; stats.docs += snap.docs.length;
      snap.forEach((d) => { prefixHits++; add(c.id, d); });
    } catch (e) { /* محادثة القواعد مش بتسمح بقراءتها بتتخطى */ }
    /* المسح الأعمق بس لو مفيش نتيجة بادئة في المحادثة دي */
    if (prefixHits) return;
    try {
      const recent = await getDocs(query(col, orderBy('ts', 'desc'), limit(GS_DEEP)));
      stats.queries++; stats.docs += recent.docs.length; stats.deep++;
      recent.forEach((d) => {
        const m = d.data() || {};
        if (!m.deleted && String(m.text || '').indexOf(needle) >= 0) add(c.id, d);
      });
    } catch (e) {}
  };
  for (let i = 0; i < list.length; i += 6) {
    await Promise.all(list.slice(i, i + 6).map(scanOne));
  }
  out.sort((a, b) => b.ts - a.ts);
  const res = out.slice(0, 40);
  try {
    res.scanned = list.length;
    res.total = chats.length;
    res.deep = GS_DEEP;
    res.docsRead = stats.docs;
    globalSearch._cache = globalSearch._cache || {};
    globalSearch._cache[sig] = {
      at: Date.now(),
      res: res.slice().map((x) => x),
      meta: { scanned: res.scanned, total: res.total, deep: res.deep, docsRead: res.docsRead },
    };
    const keys = Object.keys(globalSearch._cache);
    if (keys.length > 12) delete globalSearch._cache[keys[0]];
  } catch (e) {}
  return res;
}
window.__dcGsStats = () => globalSearch._stats || null;

function openGlobalSearch() {
  openModal('بحث شامل',
    '<label class="field"><span>ابحث في كل المحادثات</span><input id="gs-input" type="search" placeholder="كلمة أو جزء منها"></label>' +
    '<div id="gs-results" class="gs-results"><p class="muted small">اكتب حرفين على الأقل.</p></div>',
    'تمام', () => closeModal());
  const input = document.getElementById('gs-input');
  const box = document.getElementById('gs-results');
  if (!input || !box) return;
  let timer = null;
  const labelFor = (cid) => {
    const c = (allChats || []).find((x) => x.id === cid);
    if (!c) return 'محادثة';
    if (c.type === 'group') return c.name || 'جروب';
    const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
    if (solo) return 'رسالة لنفسك';
    const peer = (c.members || []).find((u) => u !== me.uid);
    return (profileCache.get(peer) || {}).name || prettyPhone((profileCache.get(peer) || {}).phone || '') || 'محادثة';
  };
  let _gsReq = 0;
  const run = async () => {
    const my = ++_gsReq;
    const q = input.value.trim();
    if (q.length < 2) { box.innerHTML = '<p class="muted small">اكتب حرفين على الأقل.</p>'; return; }
    box.innerHTML = '<p class="muted small">بيدوّر…</p>';
    const rows = await globalSearch(q);
    if (my !== _gsReq) return;   /* نتيجة قديمة مبتكتبش فوق الجديدة */
    gsRows = rows;
    paintGs();
  };
  let gsRows = [];
  let gsFilter = 'all';
  const matchFilter = (r) => {
    const t = String(r.text || '');
    if (gsFilter === 'links') return /https?:\/\//i.test(t);
    if (gsFilter === 'nums') return /\d{3,}/.test(t);
    if (gsFilter === 'mail') return /[\w.+-]+@[\w-]+\.[\w.]+/.test(t);
    return true;
  };
  const paintGs = () => {
    const rows = gsRows.filter(matchFilter);
    const chips = [['all', 'الكل'], ['links', 'روابط'], ['nums', 'أرقام'], ['mail', 'إيميلات']]
      .map(([k, t]) => '<button type="button" class="gs-chip" data-f="' + k + '" style="border:1px solid ' + (gsFilter === k ? '#37b96b' : '#33507c') + ';background:' + (gsFilter === k ? '#173a28' : 'transparent') + ';color:#e7eef7;border-radius:14px;padding:5px 11px;margin:2px;font-size:12px">' + t + '</button>').join('');
    let head = '<div id="gs-chips" style="margin:6px 0 8px">' + chips + '</div>';
    if (gsRows.total && gsRows.scanned && gsRows.total > gsRows.scanned) {
      head += '<p class="muted small">بحث في ' + gsRows.scanned + ' من ' + gsRows.total + ' محادثة — الباقي محتاج تضيّق البحث.</p>';
    }
    if (gsRows.deep) {
      head += '<p class="muted small">لو الرسالة بتبدأ بالكلمة بتتلاقى في كل تاريخ المحادثة؛ الكلمة اللي في وسط الكلام بتتلاقى في آخر ' + gsRows.deep + ' رسالة من المحادثات اللي مفيهاش تطابق من أول الكلمة.</p>';
    }
    if (!gsRows.length) { box.innerHTML = head + '<p class="muted small">مفيش نتايج.</p>'; wireGs(); return; }
    if (!rows.length) { box.innerHTML = head + '<p class="muted small">مفيش نتايج بالفلتر ده — جرّب «الكل».</p>'; wireGs(); return; }
    box.innerHTML = head;
    rows.forEach((r) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gs-row';
      b.innerHTML = '<b>' + esc(labelFor(r.chatId)) + '</b><span>' + esc(r.text) + '</span>';
      b.addEventListener('click', () => {
        closeModal();
        const c = (allChats || []).find((x) => x.id === r.chatId);
        if (!c) return;
        const peer = (c.members || []).length === 1 ? me.uid : (c.members || []).find((u) => u !== me.uid);
        openChat(c.id, peer, labelFor(r.chatId), c.type === 'group' ? { isGroup: true, members: c.members || [], photo: c.photo || '' } : null);
        setTimeout(() => { try { jumpToMessage(r.msgId, r.chatId); } catch (e) {} }, 1200);
      });
      box.appendChild(b);
    });
    wireGs();
  };
  const wireGs = () => {
    document.querySelectorAll('#gs-chips .gs-chip').forEach((b) => b.addEventListener('click', () => { gsFilter = b.dataset.f; paintGs(); }));
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 700); });
  setTimeout(() => input.focus(), 150);
}
window.__globalSearch = globalSearch;

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
const TOP_LEVEL = ['#screen-home', '#screen-channels', '#screen-contacts', '#screen-settings', '#screen-profile'];
window.__toast = toast;
function show(screen, { keepChat = false } = {}) {
  /* تنبيه المنشن مالوش لازمة يغطي شاشات زي البروفايل والإعدادات */
  try {
    const mb = document.getElementById('mention-bar');
    if (mb && ['#screen-home', '#screen-chat', '#screen-channels', '#screen-contacts'].indexOf(screen) < 0) mb.hidden = true;
    /* جوه المحادثة البانر كان بيغطي هيدر الشات — بينزل تحته */
    if (mb) mb.style.top = (screen === '#screen-chat') ? '64px' : '';
  } catch (e) {}
  /* أي خروج لشاشة رئيسية تانية = قفل المحادثة: إلغاء الاشتراكات ومسح الحالة.
     زمان كان زرار «المحادثات» في الشريط بيسيب الاشتراك شغال والمحادثة «مفتوحة» في الذاكرة. */
  try { if (screen !== '#screen-chat') stopChatVideo(); } catch (e) {}
  try {
    if (!keepChat && screen !== '#screen-chat' && TOP_LEVEL.indexOf(screen) >= 0 && activeChat) {
      if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
      if (peerUnsub) { peerUnsub(); peerUnsub = null; }
      if (typeof chatDocUnsub !== 'undefined' && chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
      clearChatMemory();
      activeChat = null;
      chatMeta = {}; pollSig = '';
    }
  } catch (e) {}
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active', 'back'));
  const target = $(screen);
  if (!target) return;
  // going back to a tab slides down, opening anything slides up
  if (TOP_LEVEL.indexOf(screen) >= 0) target.classList.add('back');
  target.classList.add('active');
  // lets the wide layout keep the conversation list beside an open chat
  document.body.dataset.screen = screen;
}
function fmtTime(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function fmtDay(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  const y = new Date(today.getTime() - 864e5);
  const hijriOn = typeof ux !== 'undefined' && ux.hijri;
  const withHijri = (label) => {
    if (!hijriOn) return label;
    try {
      const h = d.toLocaleDateString('ar-SA-u-ca-islamic-umalqura-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
      return label + ' · ' + h;
    } catch (e) { return label; }
  };
  if (same) return withHijri('النهاردة');
  if (d.toDateString() === y.toDateString()) return withHijri('امبارح');
  const greg = d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' });
  return withHijri(greg);
}
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();

/* ساعات العمل: برّاها بس بيشتغل الرد الآلي — بتتحفظ على الجهاز (إعداد شخصي) */
/* وسوم الرسايل: وسم شخصي على رسالة — على مستند المستخدم (users/{uid}.msgTags.<chatId>.<msgId>) وlocalStorage fallback */
let _dcMsgTagsLocal = null;   /* كاش: بنقرا localStorage مرة واحدة بدل parse لكل رسالة في كل رندر */
let _dcMsgTagParses = 0;      /* عدّاد للقياس: كام مرة عملنا parse فعليًا */
function msgTagsLocal() {
  if (_dcMsgTagsLocal) return _dcMsgTagsLocal;
  _dcMsgTagParses++;
  try { _dcMsgTagsLocal = JSON.parse(localStorage.getItem('dcMsgTags') || '{}') || {}; } catch (e) { _dcMsgTagsLocal = {}; }
  return _dcMsgTagsLocal;
}
try {
  window.__msgTagParses = () => _dcMsgTagParses;
  window.__msgTagResetCache = () => { _dcMsgTagsLocal = null; };
} catch (e) {}
function msgTagGet(cid, mid) {
  if (!cid || !mid) return '';
  const p = (typeof myProfile !== 'undefined' && myProfile && myProfile.msgTags && myProfile.msgTags[cid] && myProfile.msgTags[cid][mid]) || '';
  if (p) return String(p);
  const l = msgTagsLocal();
  return String(((l[cid] || {})[mid]) || '');
}
/* سقف الوسوم: ٢٠٠ لكل مستخدم (بيتقلم الأقدم) عشان مستند المستخدم مايتضخمش */
function msgTagFlat(l) {
  const out = [];
  Object.keys(l || {}).forEach((cid) => Object.keys(l[cid] || {}).forEach((mid) => out.push([cid, mid])));
  return out;
}
function msgTagCap() {
  const v = Number((typeof window !== 'undefined' && window.__dcMsgTagMax) || 200);
  return isFinite(v) && v > 0 ? v : 200;
}
async function msgTagSet(cid, mid, txt) {
  if (!cid || !mid) return;
  const v = String(txt || '').trim().slice(0, 20);
  const dropped = [];
  try {
    const l = msgTagsLocal();
    l[cid] = l[cid] || {};
    if (v) l[cid][mid] = v; else delete l[cid][mid];
    /* تقليم الأقدم لو عدّينا السقف */
    const cap = msgTagCap();
    const flat = msgTagFlat(l);
    if (flat.length > cap) {
      flat.slice(0, flat.length - cap).forEach(([c2, m2]) => { delete l[c2][m2]; dropped.push([c2, m2]); });
    }
    localStorage.setItem('dcMsgTags', JSON.stringify(l));
  } catch (e) {}
  try {
    if (typeof myProfile !== 'undefined' && myProfile) {
      myProfile.msgTags = myProfile.msgTags || {};
      myProfile.msgTags[cid] = myProfile.msgTags[cid] || {};
      if (v) myProfile.msgTags[cid][mid] = v; else delete myProfile.msgTags[cid][mid];
      /* نفس التقليم على نسخة البروفايل عشان الشيب القديم مايفضلش ظاهر */
      try { dropped.forEach(([c3, m3]) => { if (myProfile.msgTags[c3]) delete myProfile.msgTags[c3][m3]; }); } catch (e) {}
    }
  } catch (e) {}
  try {
    if (typeof me !== 'undefined' && me && me.uid) {
      const patch = {};
      patch['msgTags.' + cid + '.' + mid] = v ? v : deleteField();
      dropped.forEach(([c2, m2]) => { patch['msgTags.' + c2 + '.' + m2] = deleteField(); });
      await updateDoc(doc(db, 'users', me.uid), patch);
    }
  } catch (e) { toast('الوسم اتحفظ على الجهاز بس — الحفظ على الحساب ماحصلش'); }
}
function openMsgTag(ref, m) {
  const cid = (typeof activeChat !== 'undefined' && activeChat && activeChat.id) || '';
  const mid = (ref && ref.ref && ref.ref.id) || (ref && ref.id) || '';
  if (!cid || !mid) { toast('مش عارف الرسالة'); return; }
  const cur = msgTagGet(cid, mid);
  openModal('وسم الرسالة',
    '<p class="muted small">الوسم بيظهر على الرسالة عندك إنت بس، وبيتزامن على كل أجهزتك.</p>' +
    '<label class="field"><span>الوسم</span><input id="msg-tag-in" maxlength="20" value="' + esc(cur) + '"></label>',
    'حفظ', async () => {
      const inp = document.getElementById('msg-tag-in');
      await msgTagSet(cid, mid, inp ? inp.value : '');
      closeModal();
      try { rerenderMessages(); } catch (e) {}
      toast(msgTagGet(cid, mid) ? 'اتحط وسم على الرسالة' : 'الوسم اتشال');
    });
}
function workHoursGet() {
  const p = (typeof myProfile !== 'undefined' && myProfile && myProfile.workHours) || null;
  if (p && p.from && p.to) return { from: p.from, to: p.to };
  try {
    const l = JSON.parse(localStorage.getItem('dcWorkHours') || 'null');
    if (l && l.from && l.to) return { from: l.from, to: l.to };
  } catch (e) {}
  return null;
}
async function workHoursSet(from, to) {
  const v = (from && to) ? { from: String(from).trim(), to: String(to).trim() } : null;
  try { if (v) localStorage.setItem('dcWorkHours', JSON.stringify(v)); else localStorage.removeItem('dcWorkHours'); } catch (e) {}
  try { if (typeof myProfile !== 'undefined' && myProfile) myProfile.workHours = v || undefined; } catch (e) {}
  try {
    if (typeof me !== 'undefined' && me && me.uid) await updateDoc(doc(db, 'users', me.uid), { workHours: v ? v : deleteField() });
  } catch (e) { toast('ساعات العمل اتحفظت على الجهاز بس — الحفظ على الحساب ماحصلش'); }
}
function workHoursField() {
  const w = workHoursGet() || {};
  return '<label class="field"><span>ساعات العمل (الرد الآلي بيشتغل برّاها)</span>' +
    '<div style="display:flex;gap:8px">' +
    '<input id="work-from" type="time" value="' + esc(w.from || '') + '">' +
    '<input id="work-to" type="time" value="' + esc(w.to || '') + '">' +
    '</div></label>' +
    '<p class="muted small">سيبتها فاضية = مفيش ساعات عمل، فالرد الآلي بيشتغل في أي وقت.</p>';
}

/* ---------- تجربة الاستخدام: مفاتيح صغيرة بتتخزن على الجهاز ---------- */
const UX_DEFAULT = { bubble: '', focus: false, contrast: false, effects: true, spell: true, keys: true, hijri: false, font: '', senior: false, onehand: false, notyping: false, datasaver: false, nophone: false, resume: false, nolastseen: false, autoload: true, noticks: false, noavatar: false, fs: '', autotheme: false, wide: false, sortOld: false, sortMode: 'new', muteAll: false, reduceMotion: false, nosave: false, dataAlert: 0, franco: false };
let ux = Object.assign({}, UX_DEFAULT, (() => { try { return JSON.parse(localStorage.getItem('dchat.ux') || '{}') || {}; } catch (e) { return {}; } })());
function uxSave() { try { localStorage.setItem('dchat.ux', JSON.stringify(ux)); } catch (e) {} }
const BUBBLE_PRESETS = [
  { n: 'أخضر', c: '#134e3f', fg: '#ffffff' }, { n: 'أخضر فاتح', c: '#dcf5ec', fg: '#0b1f18' },
  { n: 'أزرق', c: '#2b5278', fg: '#ffffff' }, { n: 'بنفسجي', c: '#4b3a72', fg: '#ffffff' },
  { n: 'برتقالي', c: '#7a4a1f', fg: '#ffffff' }, { n: 'رمادي', c: '#2b3440', fg: '#ffffff' },
];
function applyUx() {
  const r = document.documentElement;
  r.classList.toggle('reduce-motion', !!ux.reduceMotion);
  r.classList.toggle('dc-contrast', !!ux.contrast);
  r.classList.toggle('dc-senior', !!ux.senior);
  r.classList.toggle('dc-onehand', !!ux.onehand);
  r.classList.toggle('dc-nophone', !!ux.nophone);
  r.classList.toggle('dc-datasaver', !!ux.datasaver);
  r.classList.toggle('dc-noavatar', !!ux.noavatar);
  r.classList.toggle('dc-nosave', !!ux.nosave);
  try { applyNoSave(!!ux.nosave); } catch (e) {}
  r.classList.toggle('dc-fs-s', ux.fs === 's');
  r.classList.toggle('dc-fs-l', ux.fs === 'l');
  r.classList.toggle('dc-wide', !!ux.wide);
  if (ux.autotheme) { const hh = new Date().getHours(); r.dataset.theme = (hh >= 19 || hh < 6) ? 'dark' : 'light'; }
  try { applyPrivacy(); } catch (e) {}
  if (ux.datasaver) { document.querySelectorAll('#messages img').forEach((i) => { i.loading = 'lazy'; i.decoding = 'async'; }); }
  document.body.classList.toggle('dc-focus', !!ux.focus);
  if (ux.bubble) { r.style.setProperty('--tg-out', ux.bubble); r.style.setProperty('--bubble-out', ux.bubble); }
  else { r.style.removeProperty('--tg-out'); r.style.removeProperty('--bubble-out'); }
  const pre = BUBBLE_PRESETS.find((b) => b.c === ux.bubble);
  if (pre) r.style.setProperty('--out-fg', pre.fg); else r.style.removeProperty('--out-fg');
  /* الخط بيتحكم فيه dchatApplyFont من dcFont — applyUx مايلمسوش */
  const inp = document.getElementById('msg-input');
  if (inp) { inp.spellcheck = !!ux.spell; inp.autocorrect = ux.spell ? 'on' : 'off'; inp.autocapitalize = ux.spell ? 'sentences' : 'none'; }
  const fx = document.getElementById('dc-focus-exit');
  if (fx) fx.hidden = !ux.focus;
}
/* خصوصية العرض: رقم الموبايل بيتشال من صفوف البروفايل والعملاء */
function applyPrivacy() {
  document.querySelectorAll('.prof-row, .acct-row').forEach((row) => {
    const txt = row.textContent || '';
    const hasPhone = /\d{7,}/.test(txt);
    row.classList.toggle('dc-hide-phone', !!ux.nophone && hasPhone);
  });
}
window.__applyPrivacy = applyPrivacy;
document.addEventListener('DOMContentLoaded', () => {
  try {
    const mo = new MutationObserver(() => { try { applyPrivacy(); } catch (e) {} });
    mo.observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
});

/* شريط الشبكة: بيبان لما النت يقطع، وبيختفي لوحده لما يرجع */
function netBanner() {
  let b = document.getElementById('net-bar');
  if (!b) { b = document.createElement('div'); b.id = 'net-bar'; document.body.appendChild(b); }
  b.textContent = 'مفيش نت — بنحاول نرجع لوحدنا';
  b.classList.toggle('on', !navigator.onLine);
  return b;
}
window.addEventListener('offline', () => { try { netBanner(); toast('النِت قطع — هنحاول نرجع لوحدنا'); } catch (e) {} });
window.addEventListener('online', () => { try { netBanner(); toast('رجعت الشبكة'); } catch (e) {} });

/* مؤقت استراحة رقمية */
let breakTimerId = null;
function breakLeft() { try { return Math.max(0, Number(localStorage.getItem('dchat.breakUntil') || 0) - Date.now()); } catch (e) { return 0; } }
function startBreakTimer() {
  clearInterval(breakTimerId);
  breakTimerId = setInterval(() => {
    if (!breakLeft()) {
      clearInterval(breakTimerId); breakTimerId = null;
      try { localStorage.removeItem('dchat.breakUntil'); } catch (e) {}
      toast('وقت الاستراحة — ابعد عن الشاشة شوية');
      try { tgRenderSettings(); } catch (e) {}
    }
  }, 5000);
}
function openBreakTimer() {
  const left = breakLeft();
  openModal('مؤقت استراحة رقمية',
    '<p class="muted small">' + (left ? ('فاضل ' + Math.ceil(left / 60000) + ' دقيقة على الاستراحة.') : 'اختار مدة، والتطبيق هيفكرك تقوم تاخد استراحة.') + '</p>' +
    '<div class="hl-grid" style="grid-template-columns:1fr">' + [5, 10, 20, 30].map((m) => '<button type="button" class="hl-sw" data-bm="' + m + '" style="background:#1b2430;color:#e7eef7">' + m + ' دقيقة</button>').join('') + '</div>',
    'إغلاق', () => closeModal());
  document.querySelectorAll('.hl-sw[data-bm]').forEach((b) => b.addEventListener('click', () => {
    const mins = Number(b.dataset.bm);
    try { localStorage.setItem('dchat.breakUntil', String(Date.now() + mins * 60000)); } catch (e) {}
    closeModal(); startBreakTimer();
    try { tgRenderSettings(); } catch (e) {}
    setTimeout(() => { try { tgRenderSettings(); } catch (e) {} }, 150);
    /* الصف نفسه بيتحدّث فورًا — إعادة رسم الإعدادات مش بتشتغل والتطبيق على شاشة الإعدادات */
    try {
      const rw = [...document.querySelectorAll('#settings-card-ux .set-row')].find((x) => x.innerText.includes('استراحة'));
      const sp = rw && rw.querySelector('.set-txt span');
      if (sp) sp.textContent = 'فاضل ' + mins + ' دقيقة';
    } catch (e) {}
    toast('المؤقت بدأ — ' + mins + ' دقيقة');
  }));
}
try { startBreakTimer(); } catch (e) {}

/* استعادة آخر محادثة عند فتح التطبيق */
let __resumedOnce = false;
let __resumeBusy = false;
let __resumeTries = 0;
async function resumeLastChat() {
  if (__resumedOnce || !ux.resume || __resumeBusy) return;
  let id = null; try { id = localStorage.getItem('dchat.lastChat'); } catch (e) {}
  if (!id) return;
  /* سقف ٣ محاولات: محادثة ممسوحة أو مخفية كانت بتخلّي المؤقت يعيد المحاولة كل ١.٨ ثانية للأبد
     (قراءات على الفاضي). بعد ٣ محاولات بنقفل الموضوع. */
  if (__resumeTries >= 3) { __resumedOnce = true; return; }
  __resumeBusy = true;
  __resumeTries++;
  try {
    const ok = await openChatById(id);
    if (ok) __resumedOnce = true;
  } catch (e) { window.__resumeErr = String((e && e.message) || e); }
  if (__resumeTries >= 3) __resumedOnce = true;
  __resumeBusy = false;
}
window.__dcResumeState = () => { let act = null; try { act = appActive(); } catch (e) {} let last = ''; try { last = localStorage.getItem('dchat.lastChat') || ''; } catch (e) {} return JSON.stringify({ once: __resumedOnce, resume: !!ux.resume, last: last, active: act, tries: __resumeTries, reads: window.__dcOpenByIdReads || 0 }); };
window.__dcResumeNow = () => { try { resumeLastChat(); return true; } catch (e) { return false; } };
setInterval(() => {
  if (!appActive()) return;
  if (__resumedOnce || !ux.resume) return;
  try { if (document.body.dataset.screen === '#screen-home' && document.querySelectorAll('#screen-home .row').length) resumeLastChat(); } catch (e) {}
}, 1800);

/* الأذكار */
const AZKAR = [
  ['سبحان الله وبحمده', 33], ['لا إله إلا الله وحده لا شريك له', 10], ['اللهم صلِّ على محمد', 10],
  ['أستغفر الله العظيم', 100], ['لا حول ولا قوة إلا بالله', 33],
];
function openAzkar() {
  const done = (() => { try { return JSON.parse(localStorage.getItem('dchat.azkar') || '{}'); } catch (e) { return {}; } })();
  const body = '<p class="muted small">دوس على الذكر لما تقوله — العدّاد بيتحفظ عندك.</p>' +
    AZKAR.map((z, i) => '<button type="button" class="btn ghost azkar-row" data-i="' + i + '" style="margin-top:8px;display:flex;justify-content:space-between;width:100%">' +
      '<span>' + esc(z[0]) + '</span><b class="azkar-count">' + (done[i] || 0) + '/' + z[1] + '</b></button>').join('');
  openModal('أذكار وأدعية', body, 'تمام', () => closeModal());
  document.querySelectorAll('.azkar-row').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.i);
    const cur = (() => { try { return JSON.parse(localStorage.getItem('dchat.azkar') || '{}'); } catch (e) { return {}; } })();
    cur[i] = Math.min(AZKAR[i][1], (cur[i] || 0) + 1);
    try { localStorage.setItem('dchat.azkar', JSON.stringify(cur)); } catch (e) {}
    const c = b.querySelector('.azkar-count');
    if (c) c.textContent = cur[i] + '/' + AZKAR[i][1];
    if (cur[i] === AZKAR[i][1]) toast('تمّ الذكر — تقبّل الله');
  }));
}

/* شارات إنجاز */
function sentCount() { try { return Number(localStorage.getItem('dchat.sentCount') || 0); } catch (e) { return 0; } }
function bumpSentCount() { try { localStorage.setItem('dchat.sentCount', String(sentCount() + 1)); } catch (e) {} try { bumpDay(); } catch (e) {} }
function badgeList() {
  const n = sentCount();
  const out = [];
  out.push(n >= 1 ? '🌱 أول خطوة' : '🌱 أول خطوة (مقفولة)');
  if (n >= 25) out.push('💬 25 رسالة');
  if (n >= 100) out.push('🔥 100 رسالة');
  if (n >= 500) out.push('🏆 500 رسالة');
  return out;
}
function openBadges() {
  openModal('شارات الإنجاز', '<p class="muted small">رسايلك المبعوتة: ' + sentCount() + '</p><div class="prof-card">' +
    badgeList().map((b) => '<div class="prof-row"><b>' + esc(b) + '</b><span>شارة</span></div>').join('') + '</div>', 'تمام', () => closeModal());
}

/* نسخ رابط البروفايل */
async function copyProfileLink() {
  const link = 'https://dracula-chat.web.app/share.html?u=' + encodeURIComponent(String(me.uid || '').slice(0, 12));
  let ok = false;
  try { ok = await copyText(link); } catch (e) { ok = false; }
  openModal('رابط بروفايلك',
    '<p class="muted small">' + (ok ? 'اتنسخ — وده الرابط لو حبيت تبعته تاني:' : 'النسخ التلقائي مامشيش على المتصفح ده — انسخ الرابط من هنا:') + '</p>' +
    '<input id="profile-link" readonly value="' + esc(link) + '" style="width:100%;padding:10px;border-radius:10px;background:#111a24;color:#e7eef7;border:1px solid #24313d;direction:ltr">',
    'تمام', () => closeModal());
  const inp = document.getElementById('profile-link');
  if (inp) { try { inp.focus(); inp.select(); } catch (e) {} }
}

/* تحميل تلقائي للصور */
function applyAutoload() {
  document.querySelectorAll('#messages img').forEach((im) => {
    if (!ux.autoload) {
      if (im.src && !im.dataset.src) { im.dataset.src = im.src; im.removeAttribute('src'); im.classList.add('lazy-img'); }
    } else if (im.dataset.src && !im.src) {
      im.src = im.dataset.src; im.classList.remove('lazy-img');
    }
  });
}
window.__applyAutoload = applyAutoload;
try {
  const mo3 = new MutationObserver(() => { if (!ux.autoload) { try { applyAutoload(); } catch (e) {} } });
  mo3.observe(document.body, { childList: true, subtree: true });
} catch (e) {}
document.addEventListener('click', (ev) => {
  const im = ev.target && ev.target.closest ? ev.target.closest('#messages img.lazy-img') : null;
  if (im && im.dataset.src) { im.src = im.dataset.src; im.classList.remove('lazy-img'); }
}, true);

/* تحدي التواصل اليومي */
function dayStats() { try { return JSON.parse(localStorage.getItem('dchat.day') || '{}'); } catch (e) { return {}; } }
function bumpDay() {
  const today = new Date().toDateString();
  const d = dayStats();
  if (d.date !== today) { d.prev = d.date; d.date = today; d.n = 0; }
  d.n = (d.n || 0) + 1;
  try { localStorage.setItem('dchat.day', JSON.stringify(d)); } catch (e) {}
  try { bumpUsageDay(); } catch (e) {}
}
/* إحصائيات استخدام شخصية: عدّاد لكل يوم على الجهاز */
function usageDays() { try { return JSON.parse(localStorage.getItem('dchat.days') || '{}'); } catch (e) { return {}; } }
function bumpUsageDay() {
  const k = new Date().toISOString().slice(0, 10);
  const m = usageDays();
  m[k] = (m[k] || 0) + 1;
  const keys = Object.keys(m).sort();
  if (keys.length > 120) keys.slice(0, keys.length - 120).forEach((x) => delete m[x]);
  try { localStorage.setItem('dchat.days', JSON.stringify(m)); } catch (e) {}
}
function openUsageStats() {
  const m = usageDays();
  const today = new Date().toISOString().slice(0, 10);
  const keys = Object.keys(m).sort().slice(-7);
  const week = keys.reduce((sum, k) => sum + (m[k] || 0), 0);
  const bestKey = Object.keys(m).sort((a, b) => (m[b] || 0) - (m[a] || 0))[0];
  const rows = [
    ['النهاردة', m[today] || 0],
    ['آخر ٧ أيام', week],
    ['إجمالي اللي بعتّه', sentCount()],
    ['أكثر يوم', bestKey ? (bestKey + ' · ' + (m[bestKey] || 0) + ' رسالة') : '—'],
    ['أيام فيها نشاط', Object.keys(m).length],
  ].map(([k, v]) => '<div class="prof-row"><b>' + v + '</b><span>' + k + '</span></div>').join('');
  openModal('إحصائيات استخدامك',
    '<div class="prof-card">' + rows + '</div><p class="muted small">أرقام محفوظة على الجهاز من عدّاد رسايلك — مش بتتبعت لحد.</p>',
    'تمام', async () => closeModal());
}

/* أرشيف الستوري: كل ستوري نشرتها، حتى اللي خلصت مدتها */
async function openStoryArchive() {
  let rows = [];
  try {
    /* الأحدث من السيرفر نفسه. لو الترتيب محتاج index مش موجود، بنرجع للطريقة القديمة بدل ما الأرشيف يقع */
    let snap;
    /* قواعد v7 بترفض أي list مش مقيّد بالجمهور — فالاستعلام لازم array-contains،
       وبعدها نفلتر ستوري بتاعي أنا في العميل. (كان `where('from')` فبقى الأرشيف ميت بعد v7.) */
    try {
      snap = await getDocs(query(collection(db, 'stories'), where('audience', 'array-contains', me.uid), limit(200)));
    } catch (e) {
      snap = await getDocs(query(collection(db, 'stories'), where('audience', 'array-contains', me.uid), limit(60)));
    }
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => s.from === me.uid)
      .sort((a, b) => Number(b.at || 0) - Number(a.at || 0)).slice(0, 80);
  } catch (e) { return toast('مش قادر أجيب الأرشيف'); }
  if (!rows.length) return openModal('أرشيف الستوري', '<p class="muted small">لسه مفيش ستوري نشرتها.</p>', 'تمام', async () => closeModal());
  const now = Date.now();
  const body = rows.map((s) => {
    const d = s.at ? new Date(s.at) : null;
    const when = d ? (d.toLocaleDateString('ar-EG-u-nu-latn') + ' · ' + d.toLocaleTimeString('ar-EG-u-nu-latn').slice(0, 5)) : '—';
    const live = s.expiresAt && s.expiresAt > now;
    const kind = s.kind === 'photo' ? 'صورة' : s.kind === 'video' ? 'فيديو' : 'نص';
    return '<div class="prof-row"><b>' + esc((s.title || s.text || kind).slice(0, 40)) + '</b><span>' + esc(when) + ' · ' + kind + (live ? ' · شغالة' : ' · خلصت') + '</span></div>';
  }).join('');
  openModal('أرشيف الستوري (' + rows.length + ')',
    '<div class="prof-card">' + body + '</div><p class="muted small">ده كل اللي نشرته، بغض النظر عن إنه خلص من ٢٤ ساعة ولا لأ.</p>',
    'تمام', async () => closeModal());
}

/* تنزيل بياناتك: ملف JSON فيه بروفايلك ومحادثاتك والمحفوظات */
function downloadMyData() {
  try {
    const prof = myProfile || {};
    const data = {
      exportedAt: new Date().toISOString(),
      app: 'D CHAT',
      note: 'ده ملخص: بروفايلك وقايمة محادثاتك وأسماء آخر رسالة مقطوعة. مش نسخة من نص الرسايل — لنص محادثة كامل استخدم «تصدير المحادثة» جوه المحادثة.',
      profile: { name: prof.name || '', username: prof.username || '', phone: prof.phone || '', bio: prof.bio || '' },
      chats: (allChats || []).map((c) => ({
        id: c.id, name: c.name || '', type: c.type || 'direct',
        members: (c.members || []).length,
        lastAt: c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0,
        lastMessage: String(c.lastMessage || '').slice(0, 200),
      })),
      savedMessages: ((prof.starred) || []).map((x) => ({ text: String(x.text || '').slice(0, 300), at: x.at || 0 })),
    };
    const txt = JSON.stringify(data, null, 2);
    const blob = new Blob([txt], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dchat-data-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
    toast('اتنزّل ملف بياناتك (' + Math.max(1, Math.round(blob.size / 1024)) + ' كيلوبايت)');
  } catch (e) { toast('التنزيل ماحصلش'); }
}

/* تقرير خصوصية: ملخص كل اختيارات الخصوصية في مكان واحد */
function openPrivacyReport() {
  const p = myProfile || {};
  const blockedN = Object.keys((p && p.blocked) || {}).filter((k) => {
    const v = Number(((p.blocked || {})[k]) || 0);
    return v === 0 || v > Date.now();
  }).length;
  const rows = [
    ['مين يقدر يبعتلك', (p.allowFrom === 'contacts') ? 'جهات الاتصال بس' : 'الكل', p.allowFrom === 'contacts'],
    ['ظهورك في البحث', (p.searchVisibility === 'none') ? 'مخفي' : 'ظاهر', p.searchVisibility === 'none'],
    ['رقم الموبايل', ux.nophone ? 'مخفي' : 'ظاهر', !!ux.nophone],
    ['آخر ظهور', ux.nolastseen ? 'مخفي' : 'ظاهر', !!ux.nolastseen],
    ['مؤشرات الكتابة', ux.notyping ? 'مخفية' : 'ظاهرة', !!ux.notyping],
    ['علامات القراءة', ux.noticks ? 'مخفية' : 'ظاهرة', !!ux.noticks],
    ['الصورة الشخصية', ux.noavatar ? 'مخفية' : 'ظاهرة', !!ux.noavatar],
    ['طمس المعلومات الحساسة', ux.maskSensitive ? 'مفعّل' : 'مقفول', !!ux.maskSensitive],
  ];
  const privateCount = rows.filter((r) => r[2]).length;
  const score = Math.round((privateCount / rows.length) * 100);
  const body = rows.map(([k, v, on]) =>
    '<div class="prof-row"><b>' + esc(v) + (on ? ' 🔒' : '') + '</b><span>' + esc(k) + '</span></div>').join('');
  openModal('تقرير الخصوصية',
    '<div class="prof-card"><div class="prof-row"><b>' + score + '%</b><span>مستوى الخصوصية — ' + privateCount + ' من ' + rows.length + ' اختيار مقفول</span></div>' + body +
    '<div class="prof-row"><b>' + blockedN + '</b><span>حسابات محظورة</span></div></div>' +
    '<p class="muted small">ده ملخص إعداداتك الحالية على الجهاز ده. علامة 🔒 معناها إن الاختيار مقفول لصالحك.</p>',
    'تمام', async () => closeModal());
}

/* قوالب رسائل رسمية */
const FORMAL_TEMPLATES = [
  ['اعتذار عن تأخير', 'أعتذر عن التأخير في الرد، وكنت مشغول بحاجة عاجلة. هرد على كل النقاط دلوقتي.'],
  ['تأكيد موعد', 'أؤكد حضور الموعد المتفق عليه في الوقت المحدد، وشكرًا على التنسيق.'],
  ['طلب مهلة', 'أحتاج مهلة إضافية بسيطة لإنجاز المطلوب بشكل كامل، وهبلغك أول ما يخلص.'],
  ['شكر رسمي', 'شكرًا جزيلًا على وقتك وجهدك، الموضوع اتظبط بمساعدتك.'],
];
function openFormalTemplates() {
  const list = FORMAL_TEMPLATES.map(([name], i) =>
    '<button type="button" class="btn ghost" data-tpl="' + i + '" style="margin-top:8px;display:block;width:100%;text-align:right">' + esc(name) + '</button>').join('');
  openModal('قوالب رسائل رسمية', '<p class="muted small">دوس على القالب يتكتب في شريط الكتابة، وتقدر تعدّله قبل الإرسال.</p>' + list, 'تمام', async () => closeModal());
  setTimeout(() => {
    document.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
      const t = FORMAL_TEMPLATES[Number(b.dataset.tpl)];
      const inp = document.getElementById('msg-input');
      if (inp && t) {
        inp.value = t[1];
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
      }
      closeModal();
      toast('القالب اتكتب — عدّله زي ما تحب');
    }));
  }, 60);
}

/* ردود الرسالة (ثريد مبسط) */
function openThread(ref, m) {
  const id = (ref && ref.ref && ref.ref.id) || (ref && ref.id) || '';
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || [];
  const reps = docs.filter((d) => {
    const x = d.data();
    return x && !x.deleted && x.replyTo && x.replyTo.id === id;
  });
  const head = '<div class="prof-card"><div class="prof-row"><b>' + esc(String(m.text || '').slice(0, 60) || 'رسالة') + '</b><span>الأصل</span></div></div>';
  if (!reps.length) {
    return openModal('ردود الرسالة', head + '<p class="muted small">مفيش ردود على الرسالة دي لحد دلوقتي.</p>', 'تمام', async () => closeModal());
  }
  const list = reps.map((d, i) => {
    const x = d.data();
    return '<button type="button" class="btn ghost" data-rep="' + esc(d.id) + '" style="margin-top:8px;display:block;width:100%;text-align:right">' +
      (i + 1) + '. ' + esc((x.from === me.uid ? 'أنا' : senderName(x.from)) + ': ' + String(x.text || '').slice(0, 70)) + '</button>';
  }).join('');
  openModal('ردود الرسالة (' + reps.length + ')', head + '<p class="muted small">دوس على أي رد يوديك للرسالة.</p>' + list, 'تمام', async () => closeModal());
  setTimeout(() => {
    document.querySelectorAll('[data-rep]').forEach((b) => b.addEventListener('click', () => {
      closeModal();
      jumpToMessage(b.dataset.rep);
    }));
  }, 60);
}

/* مؤشر استهلاك البيانات (تقديري للمحادثة الحالية) */
function openDataUsage() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || [];
  let bytes = 0, files = 0, today = 0;
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  docs.forEach((d) => {
    const x = d.data() || {};
    const f = x.file || null;
    const size = Number((f && f.size) || 0) + (x.audio && x.audio.size ? Number(x.audio.size) : 0);
    if (!size) return;
    bytes += size; files += 1;
    const ms = msgMsOf(x);
    if (ms && ms >= dayStart.getTime()) today += size;
  });
  const rows = [
    [fmtSize(bytes) || '0', 'حجم الوسائط المحمّلة في المحادثة'],
    [fmtSize(today) || '0', 'منها النهاردة'],
    [String(files), 'عدد الملفات/الصور/الصوت'],
  ].map(([k, v]) => '<div class="prof-row"><b>' + k + '</b><span>' + v + '</span></div>').join('');
  openModal('استهلاك البيانات',
    '<div class="prof-card">' + rows + '</div><p class="muted small">تقدير من أحجام الملفات المحمّلة في المحادثة الحالية — مش عدّاد شبكة دقيق.</p>',
    'تمام', async () => closeModal());
}
/* بطاقات تهنئة */
function openCards() {
  const cid = (activeChat && activeChat.id) || (() => { try { return localStorage.getItem('dchat.lastChat'); } catch (e) { return null; } })();
  if (!cid) return toast('افتح محادثة الأول');
  const cards = [['🎉🎊', 'مبروك! أحلى التهاني'], ['🌙✨', 'كل عام وأنت بخير'], ['🎂🎈', 'عيد ميلاد سعيد'], ['🤲', 'تقبّل الله']];
  openModal('بطاقات تهنئة', '<p class="muted small">اختار بطاقة وهتتبعت في المحادثة المفتوحة.</p>' +
    cards.map((c, i) => '<button type="button" class="btn ghost card-pick" data-i="' + i + '" style="margin-top:8px;width:100%">' + c[0] + ' ' + esc(c[1]) + '</button>').join(''), 'إغلاق', () => closeModal());
  document.querySelectorAll('.card-pick').forEach((b) => b.addEventListener('click', async () => {
    const c = cards[Number(b.dataset.i)];
    closeModal();
    try {
      await addDoc(collection(db, 'chats', cid, 'messages'), { from: me.uid, type: 'text', text: c[0] + ' ' + c[1] + ' ' + c[0], ts: serverTimestamp() });
      await touchChat(cid, (activeChat && activeChat.peerUid) || null, { lastMessage: '🎉 بطاقة تهنئة' });
      toast('اتبعتت البطاقة');
    } catch (e) { toast('البطاقة مابعتتش'); }
  }));
}

/* يجيب رسايل محادثة على صفحات (٢٠٠ للصفحة) — بدل limit(2000) مرة واحدة */
async function fetchChatMessages(cid, max) {
  const out = [];
  let cursor = null;
  const cap = max || 5000;
  while (out.length < cap) {
    const parts = [collection(db, 'chats', cid, 'messages'), orderBy('ts', 'asc'), limit(200)];
    if (cursor) parts.push(startAfter(cursor));
    const snap = await getDocs(query(...parts));
    if (!snap.docs.length) break;
    snap.forEach((d) => out.push(d));
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.docs.length < 200) break;
  }
  return out;
}
/* تصدير المحادثة كملف نصي */
async function tgExportChat() {
  const cid = (activeChat && activeChat.id) || (() => { try { return localStorage.getItem('dchat.lastChat'); } catch (e) { return null; } })();
  if (!cid) return toast('افتح محادثة الأول');
  try {
    const snap = await fetchChatMessages(cid, 5000);
    const lines = [];
    snap.forEach((d) => {
      const m = d.data();
      const who = m.from === me.uid ? 'أنا' : 'الطرف التاني';
      const t = m.ts && m.ts.toDate ? m.ts.toDate().toLocaleString('ar-EG-u-nu-latn') : '';
      lines.push('[' + t + '] ' + who + ': ' + (m.text || ('[' + (m.type || 'رسالة') + ']')));
    });
    if (!lines.length) return toast('المحادثة فاضية');
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dchat-' + String(cid).slice(0, 10) + '.txt';
    document.body.appendChild(a); a.click(); a.remove();
    toast('اتصدّرت ' + lines.length + ' رسالة');
  } catch (e) { toast('التصدير ماحصلش'); }
}

/* إحصاءات المحادثة */
async function tgChatStats() {
  const cid = (activeChat && activeChat.id) || (() => { try { return localStorage.getItem('dchat.lastChat'); } catch (e) { return null; } })();
  if (!cid) return toast('افتح محادثة الأول');
  try {
    const snap = await fetchChatMessages(cid, 5000);
    let mine = 0, theirs = 0, media = 0, first = null, last = null;
    snap.forEach((d) => {
      const m = d.data();
      /* سطور النظام (دخول عضو) مش رسالة من حد ولا وسيط */
      if (m.type === 'system') return;
      if (m.from === me.uid) mine++; else theirs++;
      if (m.type && m.type !== 'text') media++;
      const ms = m.ts && m.ts.toMillis ? m.ts.toMillis() : 0;
      if (ms) { if (!first) first = ms; last = ms; }
    });
    const days = first ? Math.max(1, Math.ceil((last - first) / 86400000)) : 0;
    const fmt = (t) => t ? new Date(t).toLocaleDateString('ar-EG-u-nu-latn') : '—';
    openModal('إحصاءات المحادثة',
      '<div class="prof-card">' +
      '<div class="prof-row"><b>' + (mine + theirs) + '</b><span>إجمالي الرسايل</span></div>' +
      '<div class="prof-row"><b>' + mine + '</b><span>منك</span></div>' +
      '<div class="prof-row"><b>' + theirs + '</b><span>من الطرف التاني</span></div>' +
      '<div class="prof-row"><b>' + media + '</b><span>وسائط</span></div>' +
      '<div class="prof-row"><b>' + days + ' يوم</b><span>من ' + fmt(first) + ' لـ ' + fmt(last) + '</span></div>' +
      '<div class="prof-row"><b>' + (days ? ((mine + theirs) / days).toFixed(1) : '0') + '</b><span>رسالة في اليوم (عداد الصداقة)</span></div>' +
      '</div>', 'تمام', () => closeModal());
  } catch (e) { toast('الإحصاء ماحصلش'); }
}

/* أرشفة تلقائية للمحادثات الخاملة */
async function tgAutoArchiveIdle(days) {
  try {
    const cutoff = Date.now() - (days || 30) * 86400000;
    const snap = await getDocs(query(collection(db, 'chats'), where('members', 'array-contains', me.uid), limit(200)));
    let n = 0;
    for (const d of snap.docs) {
      const c = d.data();
      const last = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
      const arch = (c.archived && c.archived[me.uid]) || false;
      if (!arch && last && last < cutoff) {
        await setDoc(doc(db, 'chats', d.id), { archived: { [me.uid]: true }, archivedManual: { [me.uid]: Date.now() } }, { merge: true });
        n++;
      }
    }
    toast(n ? ('اتأرشف ' + n + ' محادثة خاملة') : 'مفيش محادثات خاملة');
    try { renderChats(); } catch (e) {}
  } catch (e) { toast('الأرشفة ماحصلتش'); }
}

/* تصدير الرسائل المحفوظة */
function tgExportStarred() {
  const list = (myProfile && Array.isArray(myProfile.starred)) ? myProfile.starred.filter(Boolean) : [];
  if (!list.length) return toast('مفيش رسايل محفوظة');
  try {
    const txt = list.map((x, i) => (i + 1) + ') ' + String((x && x.text) || '(بدون نص)').slice(0, 300)).join('\n');
    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dchat-starred.txt';
    document.body.appendChild(a); a.click(); a.remove();
    toast('اتصدّرت ' + list.length + ' رسالة محفوظة');
  } catch (e) { toast('التصدير ماحصلش'); }
}

/* دردشة مع نفسي — الصف معطّل لحد ما إنشاء محادثة members=[uid] يتأكد على الحي */
async function tgOpenSelfChat() {
  try {
    const id = [me.uid, me.uid].sort().join('_');
    const ref = doc(db, 'chats', id);
    /* قراءة مستند مش موجود بتترفض من القواعد (resource.data.members) — فبنكتب على طول بـmerge */
    await setDoc(ref, { members: [me.uid], self: true, hidden: false, lastAt: serverTimestamp(), lastMessage: 'دردشة مع نفسي' }, { merge: true });
    await openChat(id);
    toast('دي محادثتك مع نفسك');
  } catch (e) { toast('ماحصلش (' + ((e && (e.code || e.message)) || 'خطأ') + ')'); }
}
window.__tgSelfChat = tgOpenSelfChat;

/* تثبيت محادثة في أعلى القائمة */
function pinnedChats() { try { return JSON.parse(localStorage.getItem('dchat.pinnedChats') || '[]'); } catch (e) { return []; } }
function togglePinChat() {
  const id = (activeChat && activeChat.id) || (() => { try { return localStorage.getItem('dchat.lastChat'); } catch (e) { return null; } })();
  if (!id) return toast('افتح محادثة الأول');
  const list = pinnedChats();
  const has = list.indexOf(id) >= 0;
  const next = has ? list.filter((x) => x !== id) : list.concat([id]);
  try { localStorage.setItem('dchat.pinnedChats', JSON.stringify(next.slice(-50))); } catch (e) {}
  toast(has ? 'اتشالت من المثبتة' : 'اتثبتت في أعلى القائمة');
  try { applyPinnedOrder(); } catch (e) {}
  /* الأيقونة بتترسم وقت بناء الصف، فلازم إعادة رسم عشان تظهر فورًا */
  try { renderChats(); } catch (e) {}
}
/* إدارة تخزين + تقسيم فاتورة */
function storageKB() {
  let n = 0;
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += (k || '').length + (localStorage.getItem(k) || '').length; } } catch (e) {}
  return Math.round((n / 1024) * 10) / 10;
}
function openHiddenManager() {
  const list = hiddenChatList();
  /* القايمة بتخزّن معرّفات، فالعرض كان بيطلع أول ١٠ حروف من المعرّف بدل اسم المحادثة */
  const nameOf = (id) => {
    const c = (allChats || []).find((x) => x && x.id === id);
    if (c) {
      if (c.name || c.title) return c.name || c.title;
      const peer = (c.members || []).find((u) => u !== me.uid);
      const p = peer && (profileCache.get(peer) || null);
      if (p && (p.name || p.phone)) return p.name || prettyPhone(p.phone);
    }
    return 'محادثة';
  };
  const html = list.length
    ? '<div class="pick-list">' + list.map((x, i) => '<div class="pick-item" data-unhide="' + i + '" style="padding:10px 12px">' + esc(nameOf(x)) + ' <b style="font-size:12px;opacity:.75">— دوس لإرجاعها</b></div>').join('') + '</div>'
    : '<div class="muted small" style="padding:10px 2px">مفيش محادثات مخفية</div>';
  openModal('المحادثات المخفية', html, 'تمام', () => {});
  setTimeout(() => {
    document.querySelectorAll('[data-unhide]').forEach((el) => el.addEventListener('click', () => {
      const i = +el.dataset.unhide;
      const l = hiddenChatList().filter((_, j) => j !== i);
      saveHiddenChats(l);
      el.style.opacity = '.4';
      try { renderChats(); } catch (e) {}
      toast('رجعت للقائمة');
    }));
  }, 120);
}
function openStorageManager() {
  openModal('إدارة التخزين', '<div class="muted small" style="padding:6px 2px 10px">المساحة المستخدمة على الجهاز: <b>' + storageKB() + ' كيلوبايت</b><br>مسح الكاش بيمسح البحث المحفوظ والصور المؤقتة، وبيسيب إعداداتك ومحادثاتك زي ما هي.</div>', 'امسح الكاش', () => {
    try {
      /* عكس القاعدة: بنمسح كاش معروف بس (بروفايلات محفوظة وقايمة المخفيين).
         أي مفتاح تاني بيفضل — الملاحظات، دفتر العناوين، القرارات، التذكيرات، وإعدادات وضع الأطفال وكوده. */
      const CACHE_ONLY = ['dcprof:', 'dchat.hiddenCache'];
      const doomed = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && CACHE_ONLY.some((pre) => k === pre || k.indexOf(pre) === 0)) doomed.push(k);
      }
      const before = storageKB();
      doomed.forEach((k) => localStorage.removeItem(k));
      toast('اتمسح ' + Math.max(0, Math.round((before - storageKB()) * 10) / 10) + ' كيلوبايت');
    } catch (e) { toast('مش قادر أمسح الكاش'); }
  });
}
function applyPinnedOrder() {
  const box = document.getElementById('chat-list');
  if (!box) return;
  if (ux.sortMode === 'name') {
    const key = (r) => {
      const t = r.querySelector('.name b, .row-title, .chat-title, .title, strong');
      return ((t ? t.innerText : r.innerText) || '').trim().split('\n')[0];
    };
    const kids = [...box.children].filter((k) => !k.classList.contains('pinned-chat'));
    kids.sort((a, b) => key(a).localeCompare(key(b), 'ar'));
    kids.forEach((k) => box.appendChild(k));
  } else if (ux.sortMode === 'priority') {
    const kids = [...box.children].filter((k) => !k.classList.contains('pinned-chat'));
    const unread = (r) => (r.querySelector('.badge, .hg-badge') || r.classList.contains('marked-unread') ? 1 : 0);
    kids.sort((a, b) => unread(b) - unread(a));
    kids.forEach((k) => box.appendChild(k));
  } else if (ux.sortOld) { const kids = [...box.children]; kids.reverse().forEach((k) => box.appendChild(k)); }
  const pins = pinnedChats();
  if (!pins.length) return;
  const rows = [...box.children];
  rows.forEach((r) => {
    const id = r.dataset.chatId || r.getAttribute('data-chat-id');
    r.classList.toggle('pinned-chat', !!id && pins.indexOf(id) >= 0);
  });
  const on = rows.filter((r) => r.classList.contains('pinned-chat'));
  on.forEach((r) => box.insertBefore(r, box.firstChild));
}

/* ثيمات وأيقونات: نسخة مستقلة بتشتغل من الإعدادات */
function tgOpenSkins() {
  const opts = [['', 'الأخضر (الافتراضي)'], ['telegram', 'أزرق'], ['whatsapp', 'أخضر واتساب'], ['dchat', 'D CHAT']];
  let cur = ''; try { cur = localStorage.getItem('dchat.skin') || ''; } catch (e) {}
  openModal('ثيم الواجهة', '<p class="muted small">الثيم الحالي: ' + esc((opts.find((x) => x[0] === cur) || opts[0])[1]) + '</p>' +
    opts.map((x) => '<button type="button" class="btn ghost tgskin" data-s="' + x[0] + '" style="margin-top:8px;width:100%">' + esc(x[1]) + '</button>').join(''), 'إغلاق', () => closeModal());
  document.querySelectorAll('.tgskin').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.s || '';
    try { if (v) localStorage.setItem('dchat.skin', v); else localStorage.removeItem('dchat.skin'); } catch (e) {}
    try { applySkin(); } catch (e) {}
    if (v) document.documentElement.dataset.skin = v; else { try { delete document.documentElement.dataset.skin; } catch (e) {} }
    closeModal(); toast('الثيم اتغير'); try { tgRenderSettings(); } catch (e) {}
  }));
}
function tgOpenIcons() {
  const opts = [['/icons/favicon-32.png', 'الافتراضية'], ['/icon-192.png', 'مربعة كبيرة'], ['/icons/icon-192.png', 'مصغّرة']];
  openModal('أيقونة التطبيق', '<p class="muted small">بتتغير أيقونة التاب في المتصفح.</p>' +
    opts.map((x) => '<button type="button" class="btn ghost tgicon" data-h="' + x[0] + '" style="margin-top:8px;width:100%">' + esc(x[1]) + '</button>').join(''), 'إغلاق', () => closeModal());
  document.querySelectorAll('.tgicon').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('dchat.icon', b.dataset.h); } catch (e) {}
    document.querySelectorAll('link[rel="icon"]').forEach((l) => { l.href = b.dataset.h; });
    closeModal(); toast('الأيقونة اتغيرت');
  }));
}

/* حجم خط محادثة معيّنة */
function chatFontKey(id) { return 'dchat.cfont.' + id; }
function applyChatFont(id) {
  if (!id) return;
  let v = ''; try { v = localStorage.getItem(chatFontKey(id)) || ''; } catch (e) {}
  const box = document.getElementById('messages');
  if (!box) return;
  box.classList.toggle('cf-s', v === 's');
  box.classList.toggle('cf-l', v === 'l');
}
function cycleChatFont() {
  const id = (activeChat && activeChat.id) || (() => { try { return localStorage.getItem('dchat.lastChat'); } catch (e) { return null; } })();
  if (!id) return toast('افتح محادثة الأول');
  let v = ''; try { v = localStorage.getItem(chatFontKey(id)) || ''; } catch (e) {}
  const next = v === '' ? 's' : (v === 's' ? 'l' : '');
  try { if (next) localStorage.setItem(chatFontKey(id), next); else localStorage.removeItem(chatFontKey(id)); } catch (e) {}
  applyChatFont(id);
  toast('خط المحادثة دي: ' + (next === 's' ? 'صغير' : (next === 'l' ? 'كبير' : 'افتراضي')));
}

/* لا تزعجني: نافذة ساعات بتتخزن على البروفايل والإشعارات بتسكت فيها */
window.__inDnd = () => { try { return inDndWindow(); } catch (e) { return false; } };
function dndLabel() {
  const d = (myProfile && myProfile.dnd) || null;
  if (!d || !d.on) return 'مقفول';
  return 'مفعّل ' + (d.from || '23:00') + ' → ' + (d.to || '07:00') + (inDndWindow() ? ' (ساكت دلوقتي)' : '');
}
function openDnd() {
  const d = (myProfile && myProfile.dnd) || {};
  const from = d.from || '23:00', to = d.to || '07:00';
  openModal('لا تزعجني',
    '<p class="muted small">في الساعات دي التطبيق بيسكت عن الإشعارات، والرسالة بتوصل عادي في المحادثة.</p>' +
    '<label class="field"><span>من</span><input id="dnd-from" type="time" value="' + esc(from) + '"></label>' +
    '<label class="field" style="margin-top:8px"><span>لحد</span><input id="dnd-to" type="time" value="' + esc(to) + '"></label>',
    'فعّل', async () => {
      const f = (document.getElementById('dnd-from') || {}).value || '23:00';
      const t = (document.getElementById('dnd-to') || {}).value || '07:00';
      try {
        /* عدم الإزعاج إعداد خاص: مكانه private/me مش المستند العام */
        await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { dnd: { on: true, from: f, to: t } }, { merge: true });
        myProfile = Object.assign({}, myProfile || {}, { dnd: { on: true, from: f, to: t } });
        myPrivate = Object.assign({}, myPrivate || {}, { dnd: { on: true, from: f, to: t } });
        closeModal(); toast('لا تزعجني اتفعّل'); try { tgRenderSettings(); } catch (e) {}
      } catch (e) { toast('ماحصلش'); }
    });
  const cf = document.getElementById('modal-cancel');
  if (cf) cf.onclick = async () => {
    try {
      await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { dnd: { on: false } }, { merge: true });
      myProfile = Object.assign({}, myProfile || {}, { dnd: { on: false } });
      myPrivate = Object.assign({}, myPrivate || {}, { dnd: { on: false } });
    } catch (e) {}
    closeModal(); try { tgRenderSettings(); } catch (e) {}
  };
}

/* عدّاد كلمات وحروف في الكومبوزر + زر النزول لآخر رسالة */
/* بوابة واحدة للمؤقتات: مش شغالين على شاشة الدخول ولا والتطبيق في الخلفية */
function appActive() {
  try {
    if (document.hidden) return false;
    const sc = document.body && document.body.dataset ? document.body.dataset.screen : '';
    return !!sc && sc !== '#screen-auth' && sc !== '#screen-perms';
  } catch (e) { return false; }
}
/* ارتفاع الكومبوزر مخزّن: مفيش getBoundingClientRect جوه سكرول (كان بيعمل layout كل تمرير) */
window.__composerH = function () {
  try { const c = document.getElementById('composer'); return c ? c.offsetHeight : 70; } catch (e) { return 70; }
};
function ensureComposerExtras() {
  const inp = document.getElementById('msg-input');
  if (inp && !document.getElementById('word-count')) {
    const d = document.createElement('div');
    d.id = 'word-count';
    d.className = 'muted small';
    /* العداد رسالة عائمة فوق الشريط: تظهر لحظة وتروح، ومش بتلمس نص الكتابة */
    d.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:104px;z-index:70;padding:5px 12px;border-radius:12px;' +
      'background:rgba(18,28,44,.95);color:#cfe1ff;font-size:12px;border:1px solid #22304a;display:none;pointer-events:none;' +
      'box-shadow:0 6px 18px rgba(0,0,0,.35);transition:opacity .25s';
    document.body.appendChild(d);
    let _wcTimer = null, _wcHide = null;
    inp.addEventListener('input', () => {
      const t = String(inp.value || '').trim();
      if (!t) { d.style.display = 'none'; d.textContent = ''; return; }
      const words = t.split(/\s+/).filter(Boolean).length;
      d.textContent = words + ' كلمة · ' + t.length + ' حرف';
      /* العداد يقع فوق الكومبوزر مهما كبر، مش فوق نص الكتابة */
      /* ارتفاع الكومبوزر من الـaccessor المخزّن (offsetHeight) — مش getBoundingClientRect مع كل حرف */
      const h = Number(window.__composerH ? window.__composerH() : 0);
      if (h) d.style.bottom = Math.round(h + 12) + 'px';
      d.style.display = 'block';
      d.style.opacity = '1';
      clearTimeout(_wcTimer);
      clearTimeout(_wcHide);
      _wcTimer = setTimeout(() => {
        d.style.opacity = '0';
        _wcHide = setTimeout(() => { d.style.display = 'none'; }, 260);
      }, 1200);
    });
  }
  const box = document.getElementById('messages');
  if (box && !document.getElementById('jump-bottom')) {
    const b = document.createElement('button');
    b.id = 'jump-bottom';
    b.type = 'button';
    b.title = 'آخر الرسايل';
    b.textContent = '↓';
    b.style.cssText = 'position:absolute;left:12px;bottom:86px;width:38px;height:38px;border-radius:50%;border:0;background:var(--tg-accent);color:#04211a;font-size:18px;display:none;z-index:20;box-shadow:0 6px 16px rgba(0,0,0,.35)';
    (document.getElementById('screen-chat') || document.body).appendChild(b);
    b.addEventListener('click', () => { box.scrollTop = box.scrollHeight; b.style.display = 'none'; });
    try {
      const _ci = document.getElementById('msg-input');
      if (_ci) {
        _ci.addEventListener('focus', () => { b.style.display = 'none'; });
        _ci.addEventListener('blur', () => { try { box.dispatchEvent(new Event('scroll')); } catch (e) {} });
      }
    } catch (e) {}
    box.addEventListener('scroll', () => {
      const far = box.scrollHeight - box.scrollTop - box.clientHeight > 260;
      const _inp = document.getElementById('msg-input');
      const typing = (() => {
        try {
          if (!_inp) return false;
          if (document.activeElement === _inp) return true;
          if (String(_inp.value || '').trim()) return true;   /* فيه كتابة؟ السهم مبيظهرش */
          return false;
        } catch (e) { return false; }
      })();
      /* السهم بيقعد فوق الشريط بالظبط — ومش بيظهر وانت بتكتب */
      const _jn = document.getElementById('jump-new');
      if (far && !typing && !(_jn && !_jn.hidden)) {
        b.style.bottom = (window.__composerH ? window.__composerH() : 70) + 10 + 'px';
        b.style.display = 'block';
      } else b.style.display = 'none';
    });
  }
}
/* المؤقت بيسأل الأول: مش شغالين غير واحنا جوه المحادثة */
setInterval(() => {
  try {
    if (document.body.dataset.screen !== '#screen-chat') return;
    ensureComposerExtras();
    /* سهم النزول مش بيقعد فوق الشريط وهو شغال */
    const jb = document.getElementById('jump-bottom');
    const inp2 = document.getElementById('msg-input');
    if (jb && jb.style.display !== 'none' && inp2 && (document.activeElement === inp2 || String(inp2.value || '').trim())) jb.style.display = 'none';
  } catch (e) {}
}, 2500);

/* عدد غير المقروء في عنوان التاب */
function paintTitleUnread(n) {
  try {
    const base = 'D CHAT';
    document.title = n > 0 ? ('(' + n + ') ' + base) : base;
  } catch (e) {}
}

/* عدّاد رسايل النهاردة في الرئيسية */
function paintTodayCount() {
  const home = document.getElementById('screen-home');
  if (!home) return;
  let el = document.getElementById('today-count');
  if (!el) {
    el = document.createElement('div');
    el.id = 'today-count';
    el.className = 'muted small';
    el.style.cssText = 'padding:2px 16px 6px;font-size:11px;opacity:.8';
    const search = home.querySelector('.search, #search-input');
    if (search && search.parentNode) search.parentNode.insertBefore(el, search.nextSibling);
    else home.insertBefore(el, home.firstChild);
  }
  const d = dayStats();
  const n = (d.date === new Date().toDateString() ? (d.n || 0) : 0);
  el.textContent = 'النهاردة: ' + n + ' رسالة منك';
}

/* زر مسح البحث + عدد النتايج */
function paintSearchTools() {
  const inp = document.getElementById('search-input');
  if (!inp || !inp.parentNode) return;
  let x = document.getElementById('search-clear');
  if (!x) {
    x = document.createElement('button');
    x.id = 'search-clear';
    x.type = 'button';
    x.textContent = '✕';
    x.title = 'امسح البحث';
    x.style.cssText = 'position:absolute;inset-inline-end:10px;top:50%;transform:translateY(-50%);width:26px;height:26px;border-radius:50%;border:0;background:#24313d;color:#e7eef7;font-size:12px;display:none;z-index:5';
    const wrap = inp.parentNode;
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
    wrap.appendChild(x);
    x.addEventListener('click', () => {
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      try { localStorage.removeItem('dchat.lastQuery'); } catch (e) {}
      inp.focus();
    });
  }
  x.style.display = (inp.value || '').trim() ? 'block' : 'none';
  let cnt = document.getElementById('search-count');
  if (!cnt) {
    cnt = document.createElement('div');
    cnt.id = 'search-count';
    cnt.className = 'muted small';
    cnt.style.cssText = 'padding:0 16px 4px;font-size:11px;opacity:.8;display:none';
    const anchor = document.getElementById('today-count');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(cnt, anchor.nextSibling);
    else inp.parentNode.appendChild(cnt);
  }
  const q = (inp.value || '').trim();
  if (!q) { cnt.style.display = 'none'; cnt.textContent = ''; return; }
  cnt.style.display = 'block';
  // العدّ يتأخر شوية لحد ما القائمة تترسم مفلترة
  clearTimeout(window.__dchatCntT);
  window.__dchatCntT = setTimeout(() => {
    const n = document.querySelectorAll('#chat-list .row').length;
    cnt.textContent = n ? ('نتايج البحث: ' + n) : 'مفيش نتايج';
  }, 350);
}

/* آخر بحث بيتحفظ ويرجع لوحده */
function rememberSearch() {
  const inp = document.getElementById('search-input');
  if (!inp || inp.dataset.remembered) return;
  inp.dataset.remembered = '1';
  try {
    const q = localStorage.getItem('dchat.lastQuery') || '';
    if (q && !inp.value) { inp.value = q; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  } catch (e) {}
  let _lqT = null;
  inp.addEventListener('input', () => {
    try { paintSearchTools(); } catch (e) {}
    clearTimeout(_lqT);
    _lqT = setTimeout(() => { try { localStorage.setItem('dchat.lastQuery', inp.value || ''); } catch (e) {} }, 350);
  });
}
/* ونفس الحكاية: الشغل ده للشاشة الرئيسية بس، مش شغال على شاشة الدخول ولا في المكالمة */
setInterval(() => {
  try {
    const sc = document.body.dataset.screen;
    if (sc !== '#screen-home' && sc !== '#screen-channels' && sc !== '#screen-contacts' && sc !== '#screen-groups') return;
    paintTodayCount(); rememberSearch(); paintSearchTools();
  } catch (e) {}
}, 3000);

function uxToast(k, on) { toast(on ? (k + ' اتفعّل') : (k + ' اتقفل')); }
function toggleUx(key, label) {
  ux[key] = !ux[key]; uxSave(); applyUx(); uxToast(label || key, ux[key]);
  if (key === 'nolastseen') { try { presenceWrite(true); } catch (e) {} }
}
function setUxBubble(c) {
  ux.bubble = (ux.bubble === c) ? '' : c; uxSave(); applyUx();
  toast(ux.bubble ? 'لون الفقاعة اتغير' : 'رجع اللون الافتراضي');
}
function openBubbleColors() {
  const wrap = '<div class="bub-grid">' + BUBBLE_PRESETS.map((b) =>
    '<button type="button" class="bub-sw" data-c="' + b.c + '" style="background:' + b.c + ';color:' + b.fg + '">' + b.n + '</button>').join('') + '</div>' +
    '<p class="muted small">اللون ده على جهازك بس، ومش بيغيّر شكل الرسايل عند الطرف التاني.</p>';
  openModal('لون فقاعتك', wrap, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.bub-sw').forEach((b) => b.addEventListener('click', () => { setUxBubble(b.dataset.c); }));
}
/* تأثيرات الرسائل: فقاعة بتطلع، وقلوب أو كونفيتي على المناسبات */
const FX_WORDS = [
  { re: /مبروك|ألف مبروك|تهانينا|congrat/i, emo: '🎉' },
  { re: /عيد ميلاد|كل سنة|birthday/i, emo: '🎂' },
  { re: /❤️|❤|حبيبي|بحبك|love you/i, emo: '❤️' },
  { re: /🎉|🥳/, emo: '🎉' },
];
function messageFx(text) {
  if (!ux.effects) return;
  const hit = FX_WORDS.find((f) => f.re.test(String(text || '')));
  if (!hit) return;
  const box = document.getElementById('messages');
  if (!box) return;
  for (let i = 0; i < 12; i++) {
    const s = document.createElement('span');
    s.className = 'dc-fx';
    s.textContent = hit.emo;
    s.style.left = (30 + Math.random() * 40) + '%';
    s.style.animationDelay = (i * 45) + 'ms';
    s.style.fontSize = (16 + Math.random() * 14) + 'px';
    box.appendChild(s);
    setTimeout(() => s.remove(), 1800);
  }
}
window.__messageFx = messageFx;

/* ------------------------------------------------------------------ state */
let me = null;             // firebase user
let myProfile = null;      // users/{uid} — public profile + the private settings merged for the UI
let myPrivate = null;      // users/{uid}/private/me — the owner's own fields (token, settings)
const PRIVATE_KEYS = ['hiddenMsgs', 'pushToken', 'pushTokenAt', 'pushDiag', 'allowFrom', 'searchVisibility', 'readReceipts', 'starred', 'seenStories', 'callLog', 'autoReply', 'allowedUids', 'autoArchive', 'wordFilter', 'invites'];
function splitProfile(data) {
  const pub = {}; const priv = {};
  Object.keys(data || {}).forEach((k) => { (PRIVATE_KEYS.includes(k) ? priv : pub)[k] = data[k]; });
  return { pub, priv };
}
/* «اللي كلّمتهم أنا»: every person I write to goes on my own list, so they can answer me.
   Nobody else can add themselves — only the owner can write this document. */
function rememberContact(uid) {
  if (!uid || uid === me.uid) return;
  try { setDoc(doc(db, 'users', me.uid, 'private', 'me'), { allowedUids: arrayUnion(uid) }, { merge: true }).catch(() => {}); } catch (e) {}
}
/* الحقول الخاصة كانت بتتكتب في المستند العام users/{uid} — أي حد داخل يقدر يقراها.
   دلوقتي مكانها users/{uid}/private/me، والمستند العام بيتنضف منها مرة واحدة. */
async function migratePrivateFields(uid) {
  try {
    const pub = await getDoc(doc(db, 'users', uid));
    if (!pub.exists()) return;
    const d = pub.data() || {};
    const move = {};
    /* invites أرقام ناس مش مستخدمين للتطبيق — مكانها الخاص مش المستند العام */
    ['seenStories', 'starred', 'callLog', 'dnd', 'invites'].forEach((k) => { if (d[k] !== undefined) move[k] = d[k]; });
    if (!Object.keys(move).length) return;
    await setDoc(doc(db, 'users', uid, 'private', 'me'), move, { merge: true });
    const del = {};
    Object.keys(move).forEach((k) => { del[k] = deleteField(); });
    await updateDoc(doc(db, 'users', uid), del);
    Object.assign(myPrivate || (myPrivate = {}), move);
    Object.assign(myProfile || (myProfile = {}), move);
  } catch (e) { console.warn('private migration', String(e)); }
}
async function loadPrivate(uid) {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'me'));
    myPrivate = snap.exists() ? snap.data() : {};
  } catch (e) { myPrivate = {}; }
  myProfile = Object.assign({}, myProfile || {}, myPrivate || {});
  window.__paintOwnProfile?.();
  void migratePrivateFields(uid);
  // the private record arrives after the first render, so apply what it carries now
  hiddenMsgs = new Set((myProfile.hiddenMsgs || []).filter(Boolean));
  try { if (lastMessagesSnap) rerenderMessages(); } catch (e) {}
  return myPrivate;
}
let myProfileUnsub = null;
let chatsUnsub = null;
let chatsLoaded = false;   // has the first conversation snapshot arrived yet?
let activeChat = null;
let chatDocUnsub = null;
let chatMeta = {};            // the chat document: poll votes live here, where the rules already allow members to write
let pollSig = '';
let hlSig = '';
let elSig = '';
let sdSig = '';
const pollLocal = {};          // votes I just made, until the server echoes them back
let lastPeerState = '';
let lastPeerProfile = null;
let peerStateTimer = null;
let peerReads = 0;        // peer's last-read timestamp (ms)
let typingSentAt = 0;
let typingTimer = null;
let replyTo = null;          // {id, text, from, quote}
let chatSearch = '';         // in-chat search text
let chatSearchFrom = 0;      // فلتر تاريخ: من
let chatSearchTo = 0;        // فلتر تاريخ: لـ
let chatSearchPeer = '';     // فلتر متقدم: مرسل (uid) أو 'me'
let chatSearchKind = '';     // فلتر متقدم: نوع img/audio/file/link
let archivedView = false;
let starredIds = new Set();  // message ids this user starred
/* حسابات التجربة (hidden:true) مش بتظهر لأي حد: لا في البحث ولا جهات الاتصال ولا
   قوايم الأعضاء ولا الستوري ولا العدّادات. القايمة بتتملي من أي مستند مستخدم بنقراه. */
const HIDDEN_SEED = ["cHlYYPg9DTSnQkPtzpxKPAmI6RG2", "FqNasYvq7cQFXsGDma23cEvwTzH2", "AYHLR6o3RGbyorPb7U8ksFRb5072", "BIdviGrKVhSXxYV9nq6OgwZypwp2", "DWpB9iGZNsMmEO4px7gotkRmn202", "F3VbdIKnhrVnIxkY6cIarqRMWWC3", "FPO4SyK31mZpZoy9C1KhIB2poc72", "Llsjw3nQjcTFUY61hELdQHkWuNv1", "LvIe7K8YnnXLjUNmnwLh5zqsDou2", "PFQXpGTwCrVxeoMxWokeKyrgvXb2", "QCLwnLC7mBhCvc2dxCj9GCgIw1v1", "S2YWFzhFMJMO2ykgfzivHATQpyd2", "VfpKvM4EDIVqX6JlwLpqoGRU2ql1", "h9oTozFH20dIpJdK1P4DkqpxAlI2", "jDzFswTE03Vz2JVsjv2A3Uqprry2", "lRDCuNYsS4S0XwuV0M9yryxyVJQ2", "zc23HPjeg5gTEiA8DWToV3xpUxH3"];
const HIDDEN_UIDS = new Set(HIDDEN_SEED);
function markHidden(u) {
  try { if (u && u.hidden === true) HIDDEN_UIDS.add(u.uid || u.id || ''); } catch (e) {}
}
function isHiddenUid(uid) { return !!uid && HIDDEN_UIDS.has(uid); }

/* المصدر الوحيد للحقيقة: المحادثة تتشاف ولا لأ (فردية أو جروب) */
/* «مخفي» معناه إن الحساب مش بيتلاقى في البحث وجهات الاتصال بس.
   المحادثة أو القناة أو الجروب بتفضل ظاهرة لكل أعضائها زي أي محادثة عادية. */
function chatIsVisible(c) {
  if (!c) return false;
  if (c.hidden === true) return false;   /* إخفاء المحادثة دي عندي أنا */
  if (childBlocks(c)) return false;      /* وضع الأطفال: الجروبات والقنوات مش بتظهر في أي قايمة ولا بحث */
  return true;
}
async function loadHiddenUids() {
  /* كاش ٢٤ ساعة: قايمة المخفيين مش بتتغير كل شوية، وكانت بتكلف ٣٠٠ قراءة كل فتح */
  try {
    const c = JSON.parse(localStorage.getItem('dchat.hiddenCache') || 'null');
    if (c && c.at && Date.now() - c.at < 10 * 60 * 1000 && Array.isArray(c.uids)) {
      c.uids.forEach((u) => { if (u) HIDDEN_UIDS.add(u); });
      return;
    }
  } catch (e) {}
  const _saveHidden = () => { try { localStorage.setItem('dchat.hiddenCache', JSON.stringify({ at: Date.now(), uids: [...HIDDEN_UIDS] })); } catch (e) {} };
  /* المصدر الأول: مستند واحد فيه كل الحسابات المخفية — قراءة مستند واحد مسموحة دايماً */
  try {
    const cfg = await getDoc(doc(db, 'config', 'hidden'));
    if (cfg.exists()) {
      const arr = (cfg.data() || {}).uids || [];
      arr.forEach((u) => { if (u) HIDDEN_UIDS.add(u); });
    }
  } catch (e) {}
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(300)));
    snap.forEach((d) => { const u = d.data() || {}; if (u.hidden === true) HIDDEN_UIDS.add(d.id); });
    _saveHidden();
    try { renderChats(); } catch (e) {}
  } catch (e) {}
}
window.__loadHiddenUids = loadHiddenUids;
let hiddenMsgs = new Set();  // messages removed for me only
let recorder = null, recChunks = [], recStart = 0, recSpokenMs = 0;
let dataSaver = (() => { try { return localStorage.getItem('dataSaver') === '1'; } catch (e) { return false; } })();     // {id, peerUid, peer}
let messagesUnsub = null;
let peerUnsub = null;
let allChats = [];
const profileCache = new Map();

async function loadProfile(uid) {
  if (profileCache.has(uid)) return profileCache.get(uid);
  try {
    const c = JSON.parse(localStorage.getItem('dcprof:' + uid) || 'null');
    if (c && c.at && Date.now() - c.at < 15 * 60 * 1000 && c.p) { profileCache.set(uid, c.p); return c.p; }
  } catch (e) {}
  const snap = await getDoc(doc(db, 'users', uid));
  /* حساب لسه ملهوش مستند بروفايل = مستخدم عادي مش مخفي. الإخفاء بيجي من علامة صريحة بس */
  if (!snap.exists()) { profileCache.set(uid, { name: 'مستخدم', phone: '' }); return profileCache.get(uid); }
  const p = snap.data();
  if (p && p.hidden === true) HIDDEN_UIDS.add(uid);
  else if (p && p.hidden === false) HIDDEN_UIDS.delete(uid);   /* إلغاء الإخفاء من غير نشر جديد */
  profileCache.set(uid, p);
  /* الكاش على القرص: الاسم والصورة بس — مفيش أرقام موبايل مكتوبة نص صريح */
  try { localStorage.setItem('dcprof:' + uid, JSON.stringify({ at: Date.now(), p: { name: p.name || '', photoURL: p.photoURL || '', hidden: p.hidden === true } })); } catch (e) {}
  return p;
}

/* ------------------------------------------------------------------ auth UI */
let authMode = 'signin';
document.querySelectorAll('.auth-tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.auth-tab').forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    authMode = t.dataset.mode;
    $('#name-field').hidden = authMode !== 'signup';
    $('#auth-submit').textContent = authMode === 'signup' ? 'إنشاء الحساب' : 'دخول';
    $('#auth-pass').autocomplete = authMode === 'signup' ? 'new-password' : 'current-password';
    authError('');
  });
});
function authError(msg) {
  const box = $('#auth-error');
  box.textContent = msg; box.hidden = !msg;
}
const AUTH_ERRORS = {
  'auth/invalid-credential': 'الرقم أو كلمة السر غلط.',
  'auth/wrong-password': 'كلمة السر غلط.',
  'auth/user-not-found': 'مفيش حساب بالرقم ده. اعمل حساب جديد.',
  'auth/email-already-in-use': 'الرقم ده متسجل قبل كده. ادخل بيه.',
  'auth/weak-password': 'كلمة السر لازم ٦ حروف على الأقل.',
  'auth/network-request-failed': 'مفيش نت. جرب تاني.',
  'auth/too-many-requests': 'محاولات كتير. استنى شوية وجرب تاني.',
  'auth/invalid-phone': 'الرقم مش صح.',
  'auth/popup-closed-by-user': 'اتقفلت نافذة جوجل قبل ما تخلص.',
  'auth/credential-already-in-use': 'حساب جوجل ده مربوط بحساب تاني.',
  'auth/provider-already-linked': 'الحساب مربوط بجوجل خلاص.',
};
function authMsg(e) { return AUTH_ERRORS[e?.code] || 'حصلت مشكلة: ' + (e?.code || e?.message || 'غير معروفة'); }

$('#auth-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  authError('');
  const name = $('#auth-name').value.trim();
  const phone = normPhone($('#auth-phone').value);
  const pass = $('#auth-pass').value;
  if (phone.length < 10) return authError('اكتب رقم موبايل صح.');
  if (pass.length < 6) return authError('كلمة السر لازم ٦ حروف على الأقل.');
  if (authMode === 'signup' && name.length < 2) return authError('اكتب اسمك.');
  const btn = $('#auth-submit'); btn.disabled = true;
  try {
    if (authMode === 'signup') {
      const cred = await createUserWithEmailAndPassword(auth, phoneEmail(phone), pass);
      await saveProfile(cred.user.uid, { name, phone, createdAt: serverTimestamp() });
      await reservePhone(phone, cred.user.uid);
    } else {
      const cred = await signInWithEmailAndPassword(auth, phoneEmail(phone), pass);
      /* الرقم اللي دخل بيه المستخدم: لو مستند المستخدم مالوش رقم (حصل لحسابات قديمة)،
         بنكتبه هنا — من غيره الدليل بيتنشر من غير رقم والبحث بالرقم مابيلاقيهوش. */
      try {
        const _us = await getDocFromServer(doc(db, 'users', cred.user.uid));
        if (_us.exists() && !String((_us.data() || {}).phone || '').trim()) {
          await saveProfile(cred.user.uid, { phone });
          try { window.__dcSyncDirectory && window.__dcSyncDirectory(); } catch (e) {}
        }
      } catch (e) { console.warn('phone backfill', e && (e.code || e.message)); }
    }
  } catch (e) {
    authError(authMsg(e));
  } finally { btn.disabled = false; }
});


/* Settings live on the private document. The write always worked; the screen was reading a copy
   that was loaded once at startup and never refreshed, so a saved value came back as the default. */
async function refreshSettingsControls() {
  try {
    const snap = await getDoc(doc(db, 'users', me.uid, 'private', 'me'));
    if (!snap.exists()) return;
    const d = snap.data() || {};
    myPrivate = Object.assign({}, myPrivate || {}, d);
    myProfile = Object.assign({}, myProfile || {}, d);
    if ($('#priv-visibility')) $('#priv-visibility').value = d.searchVisibility || 'none';
    if ($('#priv-allow')) $('#priv-allow').value = d.allowFrom || 'all';
    if (d.wordFilter && typeof d.wordFilter === 'object') {
      wordFilter = { on: !!d.wordFilter.on, mode: d.wordFilter.mode === 'hide' ? 'hide' : 'mask',
                     words: Array.isArray(d.wordFilter.words) ? d.wordFilter.words.slice(0, 200) : [] };
    }
    /* نسخة عامة من سياسة المحادثات: من غيرها الطرف التاني مش عارف يقدر يبعت ولا لأ */
    try { if (((myProfile || {}).msgPolicy || 'all') !== (d.allowFrom || 'all')) setDoc(doc(db, 'users', me.uid), { msgPolicy: d.allowFrom || 'all' }, { merge: true }).catch(() => {}); } catch (e) {}
    if ($('#prof-receipts')) $('#prof-receipts').checked = d.readReceipts !== false;
    try { refreshLockRow(); } catch (e) {}
    if ($('#prof-autoreply')) $('#prof-autoreply').checked = !!(d.autoReply && d.autoReply.on);
    if ($('#auto-archive')) $('#auto-archive').value = String((d.autoArchive && d.autoArchive.days) || 0);
    const up = d.uiPrefs || uiPrefs || {};
    if ($('#ui-skin')) $('#ui-skin').value = up.skin || 'dchat';
    if ($('#ui-theme')) $('#ui-theme').value = up.theme || 'dark';
    if ($('#ui-accent')) $('#ui-accent').value = up.accent || ((up.skin || 'dchat') === 'telegram' ? '#5288c1' : '#12a37d');
    if ($('#ui-fs')) $('#ui-fs').value = String(Number(up.fontSize || 15));
    const _ar = document.getElementById('ui-accent-reset');
    if (_ar && !_ar.__wired) {
      _ar.__wired = true;
      _ar.addEventListener('click', () => { setUiPref('accent', ''); toast('رجع اللون الافتراضي'); });
    }
    ['#ui-skin', '#ui-theme', '#ui-accent', '#ui-fs'].forEach(function (sel) {
      const e = $(sel);
      if (!e || e.__wired) return;
      e.__wired = true;
      e.addEventListener('change', function () {
        if (sel === '#ui-skin') setUiPref('skin', e.value);
        if (sel === '#ui-theme') setUiPref('theme', e.value);
        if (sel === '#ui-accent') setUiPref('accent', e.value);
        if (sel === '#ui-fs') setUiPref('fontSize', Number(e.value));
        toast('الشكل اتحفظ');
      });
    });
  } catch (e) { console.warn('settings read', String(e)); }
}
window.__refreshSettings = refreshSettingsControls;

async function saveProfile(uid, data) {
  const { pub, priv } = splitProfile(data);
  await setDoc(doc(db, 'users', uid), { uid, ...pub }, { merge: true });
  if (Object.keys(priv).length) await setDoc(doc(db, 'users', uid, 'private', 'me'), priv, { merge: true });
}
async function reservePhone(phone, uid) {
  await setDoc(doc(db, 'phones', normPhone(phone)), { uid, at: serverTimestamp() });
}

/* ------------------------------------------------------------------ Google */
$('#google-btn').addEventListener('click', async () => {
  authError('');
  try {
    if (window.NativeBridge && window.NativeBridge.startGoogleSignIn) {
      window.NativeBridge.startGoogleSignIn();
      return;
    }
    if (window.NativeLock || /; wv\)/.test(navigator.userAgent)) {
      // Google refuses OAuth inside an app's webview; say so in one line instead of showing its error page
      toast('الدخول بجوجل شغال من المتصفح. جوّه التطبيق هيشتغل مع التحديث الجاي — ادخل برقمك وكلمة السر دلوقتي.');
      return;
    }
    const provider = new GoogleAuthProvider();
    const res = await signInWithPopup(auth, provider);
    await afterGoogle(res.user);
  } catch (e) { authError(authMsg(e)); }
});

// called from the Android shell with a Google ID token
window.onGoogleIdToken = async (idToken) => {
  try {
    const cred = GoogleAuthProvider.credential(idToken);
    if (auth.currentUser) {
      try {
        await linkWithCredential(auth.currentUser, cred);
        toast('تم ربط حساب جوجل');
        return;
      } catch (e) {
        if (e.code === 'auth/credential-already-in-use' || e.code === 'auth/email-already-in-use') {
          await signInWithCredential(auth, cred);
          await afterGoogle(auth.currentUser);
          return;
        }
        if (e.code !== 'auth/provider-already-linked') throw e;
        return;
      }
    }
    const res = await signInWithCredential(auth, cred);
    await afterGoogle(res.user);
  } catch (e) { authError(authMsg(e)); }
};
window.onGoogleSignInError = (msg) => authError(msg || 'فشل الدخول بجوجل.');

async function afterGoogle(user) {
  const snap = await getDoc(doc(db, 'users', user.uid));
  if (!snap.exists()) {
    const name = user.displayName || 'مستخدم';
    await saveProfile(user.uid, {
      name, phone: '', photoURL: user.photoURL || '', email: user.email || '',
      createdAt: serverTimestamp(),
    });
    if (user.photoURL) await updateProfile(user, { displayName: name });
  }
}

$('#forgot-btn').addEventListener('click', () => {
  authError('');
  openModal('استرجاع كلمة السر', `
    <p class="muted small">مفيش رسايل SMS في D CHAT، فمفيش استرجاع تلقائي لكلمة السر لحساب مسجل برقم.</p>
    <p class="muted small">لو حسابك مربوط بجوجل: ادخل بجوجل وهترجع لنفس حسابك وكل بياناتك زي ما هي.</p>
    <p class="muted small">لو مش مربوط بجوجل: محتاج الدعم يظبطهولك، ومش بنوعد بحاجة التطبيق مش قادر يعملها لوحده.</p>
  `, 'ادخل بجوجل', async () => {
    closeModal();
    $('#google-btn').click();
  });
});

/* A D CHAT session is a browser/app installation, not a Firebase token. */
let deviceSession = null;
let deviceAuthRun = 0;
let deviceForcedSignOut = false;
const deviceDocPrefix = 'session_';
function deviceSessionKey(uid) { return 'dchat.session.v1.' + uid; }
function deviceDisplayName() {
  const ua = navigator.userAgent || '';
  const androidModel = ua.match(/Android [^;)]+;\s*([^;)]+?)\s+Build\//i)?.[1];
  const os = androidModel && androidModel !== 'K' ? androidModel.trim() : /Android/i.test(ua) ? 'Android' : /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Windows/i.test(ua) ? 'Windows' : /Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'جهاز غير معروف';
  const app = window.NativeBridge || window.NativePush ? 'D CHAT' : /Edg\//i.test(ua) ? 'Edge' : /(?:Chrome|CriOS)\//i.test(ua) ? 'Chrome' : /(?:Firefox|FxiOS)\//i.test(ua) ? 'Firefox' : /Safari\//i.test(ua) ? 'Safari' : '';
  return app ? os + ' · ' + app : os;
}
function pauseDeviceSession() {
  const current = deviceSession;
  if (current) { current.unsub?.(); clearInterval(current.heartbeat); }
  deviceSession = null;
}
function deviceSessionIsCurrent(session) { return deviceSession === session && auth.currentUser?.uid === session.uid; }
function waitForDeviceCheck(promise) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(null), 3500); })]).finally(() => clearTimeout(timer));
}
function clearDeviceSessionKey(session) {
  try { if (localStorage.getItem(deviceSessionKey(session.uid)) === session.id) localStorage.removeItem(deviceSessionKey(session.uid)); } catch (e) {}
}
async function leaveRevokedDevice(session) {
  if (!deviceSessionIsCurrent(session) || session.leaving) return;
  session.leaving = true;
  clearInterval(presenceTimer);
  closeModal();
  show('#screen-auth');
  deviceForcedSignOut = true;
  try {
    await signOut(auth);
    clearDeviceSessionKey(session);
    try { sessionStorage.setItem('dchat.device-signed-out', '1'); } catch (e) {}
    /* اتقفل من جهاز تاني: بنشيله من قايمة الحسابات المحفوظة وبنسيب رسالة واضحة
       بدل ما التطبيق يرجع للحساب القديم في صمت */
    try {
      const list = readAccounts();
      const entry = list.find((x) => x.uid === session.uid);
      const note = { phone: (entry && entry.phone) || '', name: (entry && entry.name) || '' };
      writeAccounts(list.filter((x) => x.uid !== session.uid));
      try { localStorage.removeItem('dchat.session.v1.' + session.uid); } catch (e2) {}
      if (entry && localStorage.getItem(ACTIVE_SLOT_KEY) === (entry.slot || '')) localStorage.setItem(ACTIVE_SLOT_KEY, '');
      localStorage.setItem('dchat.revokedNotice', JSON.stringify(note));
    } catch (e3) {}
    location.reload();
  } catch (e) {
    deviceForcedSignOut = false;
    session.leaving = false;
    authError('الجهاز ده اتلغى. وصّل بالإنترنت وافتح التطبيق تاني.');
  }
}
async function recordDeviceActivity(session, check = true) {
  if (!deviceSessionIsCurrent(session) || session.leaving || session.refreshing || document.hidden) return;
  session.refreshing = true;
  try {
    if (check) {
      const snap = await waitForDeviceCheck(getDocFromServer(session.ref).catch(() => null));
      if (!snap || !deviceSessionIsCurrent(session) || session.leaving) return;
      if (snap.exists() && snap.data().revokedAt) { await leaveRevokedDevice(session); return; }
    }
    if (Date.now() - session.lastWrite < 10 * 60000) return;
    session.lastWrite = Date.now();
    await setDoc(session.ref, {kind: 'dchat-session', label: deviceDisplayName(), lastSeen: serverTimestamp()}, {merge: true});
  } catch (e) { session.lastWrite = 0; }
  finally { session.refreshing = false; }
}
/* A fresh browser profile has no local id, and a new one every time would leave a new
   "device" row behind forever. Adopt the newest session with this device's own label instead. */
async function adoptDeviceSessionId(uid, label) {
  try {
    const snaps = await getDocs(query(collection(db, 'users', uid, 'private'), where('kind', '==', 'dchat-session')));
    const same = snaps.docs
      .filter((d) => /^session_[a-f0-9]{32}$/.test(d.id) && !d.data().revokedAt)
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((e) => (e.label || '') === label)
      .sort((a, b) => (b.lastSeen?.toMillis?.() || 0) - (a.lastSeen?.toMillis?.() || 0));
    return same.length ? same[0].id.slice(8) : '';
  } catch (e) { return ''; }
}
async function startDeviceSession(user) {
  const uid = user.uid;
  let id;
  try {
    id = localStorage.getItem(deviceSessionKey(uid)) || '';
    if (!/^[a-f0-9]{32}$/.test(id)) {
      id = await adoptDeviceSessionId(uid, deviceDisplayName()) ||
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(deviceSessionKey(uid), id);
    }
  } catch (e) { return false; }
  const session = {uid, id, ref: doc(db, 'users', uid, 'private', deviceDocPrefix + id), lastWrite: 0};
  deviceSession = session;
  let checked = false;
  const first = new Promise((resolve) => {
    session.unsub = listen(session.ref, {includeMetadataChanges: true}, (snap) => {
      if (!deviceSessionIsCurrent(session) || snap.metadata?.fromCache) return;
      if (snap.exists() && snap.data().revokedAt) { resolve(false); void leaveRevokedDevice(session); return; }
      resolve(true);
      if (!checked) { checked = true; void recordDeviceActivity(session, false); }
    }, () => resolve(null));
  });
  session.heartbeat = setInterval(() => void recordDeviceActivity(session), 15 * 60000);
  const verdict = await waitForDeviceCheck(first);
  if (verdict === false) return true;
  if (verdict !== true) {
    /* fail closed: no answer from the server means no entry. One fresh retry first,
       so a cached or briefly flaky read does not lock a legitimate device out. */
    const retry = await waitForDeviceCheck(getDocFromServer(session.ref)
      .then((snap) => !(snap.exists() && snap.data().revokedAt))
      .catch(() => null));
    if (retry === true) return false;
    try { session.unsub?.(); clearInterval(session.heartbeat); } catch (e) {}
    if (deviceSession === session) deviceSession = null;
    authError('مش قادر أتأكد من صلاحية الجهاز دلوقتي — الدخول اتوقف. جرّب تاني.');
    try { await signOut(auth); } catch (e) {}
    return true;
  }
  return false;
}
async function endCurrentDeviceSession() {
  const session = deviceSession;
  if (!session || !deviceSessionIsCurrent(session)) return signOut(auth);
  session.unsub?.();
  await waitForDeviceCheck(updateDoc(session.ref, {revokedAt: serverTimestamp()}).catch(() => null));
  await signOut(auth);
  clearDeviceSessionKey(session);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && deviceSession) void recordDeviceActivity(deviceSession);
});
window.addEventListener('online', () => { if (deviceSession) void recordDeviceActivity(deviceSession); });

/* ------------------------------------------------------------------ accounts sheet */
function accountsVisible() {
  /* "hidden" means other people cannot find this account, not that it is missing from the
     device it was added on: an account you added here always stays in this list. */
  return readAccounts();
}
/* the account that is open here is the only one that should get notifications on this device */
async function quietCurrentAccountPush() {
  try {
    if (deviceSession && deviceSession.uid === (me && me.uid)) {
      await updateDoc(doc(db, 'users', deviceSession.uid, 'private', deviceSession.id), { token: deleteField(), pushOff: true });
    }
  } catch (e) {}
  try {
    if (me && me.uid) {
      await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { pushToken: '', pushOffAt: Date.now() }, { merge: true });
    }
  } catch (e) {}
}
async function switchAccount(entry) {
  if (!entry) return;
  await quietCurrentAccountPush();
  try { localStorage.setItem(ACTIVE_SLOT_KEY, entry.slot || ''); } catch (e) {}
  location.reload();
}
async function signOutOneAccount(entry) {
  if (!entry) return;
  /* clear this account's push token with its own session, before the session goes away,
     so a removed account stops getting notifications */
  try {
    const otherApp = slotApp(entry.slot);
    const other = getAuth(otherApp);
    /* that instance restores its session asynchronously: wait for it before asking who it is */
    try { if (other.authStateReady) await other.authStateReady(); } catch (e) {}
    if (other.currentUser && other.currentUser.uid === entry.uid) {
      await setDoc(doc(getFirestore(otherApp), 'users', entry.uid, 'private', 'me'), { pushToken: '', pushOffAt: Date.now() }, { merge: true });
    }
  } catch (e) {}
  try { await signOut(getAuth(slotApp(entry.slot))); } catch (e) {}
  writeAccounts(readAccounts().filter((a) => a.uid !== entry.uid));
  try { localStorage.removeItem('dchat.session.v1.' + entry.uid); } catch (e) {}
  const rest = readAccounts();
  if (me && entry.uid === me.uid) {
    try { localStorage.setItem(ACTIVE_SLOT_KEY, rest[0] ? (rest[0].slot || '') : ''); } catch (e) {}
    location.reload();
    return;
  }
  openAccountsSheet();
}
function startAddAccount() {
  openModal('إضافة حساب',
    '<p class="muted small" style="margin-top:0">الحساب التاني بيفضل مفتوح لوحده، وتقدر ترجع له في أي وقت من غير ما تكتب كلمة السر تاني.</p>' +
    '<label class="field"><span>رقم الموبايل</span><input id="acct-phone" inputmode="tel" dir="ltr" placeholder="01xxxxxxxxx"></label>' +
    '<label class="field"><span>كلمة السر</span><input id="acct-pass" type="password" autocomplete="current-password"></label>' +
    '<p id="acct-err" class="muted small" style="color:#fca5a5"></p>',
    'أضف الحساب', async () => {
      const phone = (document.getElementById('acct-phone') || {}).value || '';
      const pass = (document.getElementById('acct-pass') || {}).value || '';
      const err = document.getElementById('acct-err');
      const say = (t) => { if (err) err.textContent = t; };
      if (!normPhone(phone) || String(pass).length < 6) return say('اكتب رقم صحيح وكلمة سر.');
      const slot = 'dc' + Date.now().toString(36);
      let other;
      try {
        other = getAuth(slotApp(slot));
        const cred = await signInWithEmailAndPassword(other, phoneEmail(phone), pass);
        const uid = cred.user.uid;
        const snap = await getDoc(doc(getFirestore(slotApp(slot)), 'users', uid));
        const data = snap.exists() ? snap.data() : {};
        const list = readAccounts().filter((a) => a.uid !== uid);
        list.push({ uid, slot, name: data.name || '', phone: data.phone || normPhone(phone), photoURL: data.photoURL || '', addedAt: Date.now() });
        writeAccounts(list);
        await quietCurrentAccountPush();
        try { localStorage.setItem(ACTIVE_SLOT_KEY, slot); } catch (e) {}
        closeModal();
        toast('الحساب اتضاف');
        setTimeout(() => location.reload(), 350);
      } catch (e) {
        if (other) { try { await signOut(other); } catch (e2) {} }
        say(e && e.code === 'auth/invalid-credential' ? 'الرقم أو كلمة السر مش صح.' : 'ماحصلش — حاول تاني.');
      }
    });
}
function openAccountsSheet() {
  const list = accountsVisible();
  const rows = list.map((a) => {
    const current = !!(me && a.uid === me.uid);
    return '<div class="prof-row acct-row" data-uid="' + esc(a.uid) + '">' +
      '<div class="acct-id"><b>' + esc(a.name || a.phone || 'حساب') + '</b>' +
      '<span class="muted small">' + esc(a.phone ? prettyPhone(a.phone) : '') + '</span></div>' +
      (current ? '<span class="acct-now">الحالي</span>'
               : '<button class="btn ghost small-btn" type="button" data-switch="' + esc(a.uid) + '">تبديل</button>') +
      (current ? '' : '<button class="btn ghost small-btn acct-out" type="button" data-out="' + esc(a.uid) + '">خروج</button>') +
      '</div>';
  }).join('');
  openModal('الحسابات',
    '<p class="muted small" style="margin-top:0">الحسابات المحفوظة على الجهاز ده. التبديل بينهم مش محتاج كلمة سر.</p>' +
    (rows || '<p class="muted small">مفيش حسابات تانية محفوظة.</p>') +
    '<button class="btn ghost" id="acct-add" type="button" style="margin-top:10px">إضافة حساب</button>',
    'تمام', () => closeModal());
  const box = document.getElementById('modal-body');
  if (box) {
    box.querySelectorAll('[data-switch]').forEach((b) => b.addEventListener('click', () => {
      const entry = readAccounts().find((a) => a.uid === b.getAttribute('data-switch'));
      if (entry) switchAccount(entry);
    }));
    box.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', async () => {
      const entry = readAccounts().find((a) => a.uid === b.getAttribute('data-out'));
      if (!entry) return;
      if (!confirm('تسجّل خروج من ' + (entry.name || entry.phone || 'الحساب') + ' على الجهاز ده؟')) return;
      b.disabled = true;
      await signOutOneAccount(entry);
    }));
    const add = document.getElementById('acct-add');
    if (add) add.addEventListener('click', () => startAddAccount());
  }
}
window.__openAccountsSheet = openAccountsSheet;

/* ------------------------------------------------------------------ auth state */
function rememberAccount(user) {
  if (!user || !user.uid) return;
  const slot = app.name && app.name !== '[DEFAULT]' ? app.name : '';
  const list = readAccounts();
  let entry = list.find((a) => a.uid === user.uid);
  if (!entry) {
    entry = { uid: user.uid, slot, name: '', phone: '', photoURL: '', addedAt: Date.now() };
    list.push(entry);
  }
  entry.slot = slot;
  writeAccounts(list);
  try { localStorage.setItem(ACTIVE_SLOT_KEY, slot); } catch (e) {}
}
function refreshAccountEntry() {
  if (!me) return;
  const list = readAccounts();
  const entry = list.find((a) => a.uid === me.uid);
  if (!entry) return;
  const p = myProfile || {};
  entry.name = p.name || entry.name || '';
  entry.phone = p.phone || entry.phone || '';
  entry.photoURL = p.photoURL || entry.photoURL || '';
  entry.hidden = p.hidden === true || isHiddenUid(me.uid);
  writeAccounts(list);
}

function showRevokedNotice() {
  let note = null;
  try { note = JSON.parse(localStorage.getItem('dchat.revokedNotice') || 'null'); } catch (e) { note = null; }
  if (!note) return;
  try { localStorage.removeItem('dchat.revokedNotice'); } catch (e) {}
  const who = note.name || (note.phone ? prettyPhone(note.phone) : 'الحساب ده');
  openModal('الحساب ده متصرف منه',
    '<p class="muted small" style="margin-top:0">' + esc(who) + ' اتسجل خروجه من جهاز تاني، فمش مفتوح على الجهاز ده خلاص. سجّل دخول تاني عشان ترجع له.</p>',
    'تسجيل الدخول', () => {
      closeModal();
      startAddAccount();
      setTimeout(() => { const i = document.getElementById('acct-phone'); if (i && note.phone) i.value = prettyPhone(note.phone); }, 60);
    });
}
onAuthStateChanged(auth, async (user) => {
  const run = ++deviceAuthRun;
  pauseDeviceSession();
  me = null;
  setTimeout(showRevokedNotice, 900);
  if (myProfileUnsub) { myProfileUnsub(); myProfileUnsub = null; }
  if (!user) {
    show('#screen-auth');
    if (chatsUnsub) { chatsUnsub(); chatsUnsub = null; }
    if (storiesUnsub) { storiesUnsub(); storiesUnsub = null; }
    if (incomingUnsub) { incomingUnsub(); incomingUnsub = null; }
    clearInterval(presenceTimer);
    try {
      if (!deviceForcedSignOut && sessionStorage.getItem('dchat.device-signed-out')) {
        sessionStorage.removeItem('dchat.device-signed-out');
        authError('تم تسجيل خروج الجهاز ده من D CHAT من جهاز تاني.');
      }
    } catch (e) {}
    return;
  }
  if (await startDeviceSession(user) || run !== deviceAuthRun || auth.currentUser?.uid !== user.uid) return;
  me = user;
  rememberAccount(user);
  loadPrivate(user.uid);
  try { setPresence(true); } catch (e) {}
  try { startSchedulerTicker(); } catch (e) {}
  try { initVoiceSearch(); } catch (e) {}
  try { if (lockDue()) showLock(); else markActive(); } catch (e) {}
  myProfileUnsub = listen(doc(db, 'users', user.uid), (snap) => {
    const snapData = snap.exists() ? snap.data() : {};
    if (!uiPrefsHydrated) {
      uiPrefsHydrated = true;
      // the account carries the theme: a fresh device must not sit on the default until someone re-picks it
      const remote = snapData.uiPrefs;
      if (remote && typeof remote === 'object' && JSON.stringify(remote) !== JSON.stringify(uiPrefs)) {
        Object.assign(uiPrefs, remote);
        try { localStorage.setItem('uiPrefs', JSON.stringify(uiPrefs)); } catch (e) {}
        applySkin();
        try { refreshSettingsControls(); } catch (e) {}
      }
    }
    myProfile = Object.assign({}, snap.exists() ? snap.data() : {}, myPrivate || {});
    /* ترحيل الدليل: مرة واحدة في الجلسة. الـlistener ده بيشتغل مع كل نبضة presence (كل دقيقة)،
       فنداء المزامنة في كل مرة معناه كتابة/مسح زيادة كل دقيقة لكل مستخدم شغّال. */
    /* سويب الناس القريبين: بنمسح سجل الموقع بس لو صلاحيته خلصت. مش بنقفل الخاصية ومش بنلمس قرار المستخدم. */
    if (!window.__dcNearbySwept) {
      window.__dcNearbySwept = true;
      setTimeout(async () => {
        /* تنضيف سجل الموقع: بنمسحه بس لو صلاحيته خلصت (التطبيق كان مقفول فترة).
           القاعدة بترفض get لسجل منتهي، فبنعتمد على `nearbyUntil` المكتوب على مستند المستخدم نفسه.
           مش بنلمس nearbyOn هنا خالص — الإطفاء قرار المستخدم مش قرار فتح التطبيق.
           ولو مفيش سجل منتهي: مفيش أي قراية أو كتابة زيادة. */
        const until = Number((myProfile && myProfile.nearbyUntil) || 0);
        if (!until || until > Date.now()) return;
        window.__dcSweepLog = ['start:' + (me && me.uid)];
        try { await deleteDoc(doc(db, 'nearby', me.uid)); window.__dcSweepLog.push('del:ok'); } catch (e) { window.__dcSweepLog.push('del:' + ((e && e.code) || 'err')); }
        try { await setDoc(doc(db, 'users', me.uid), { nearbyUntil: deleteField() }, { merge: true }); window.__dcSweepLog.push('until:cleared'); } catch (e) { window.__dcSweepLog.push('until:' + ((e && e.code) || 'err')); }
      }, 4000);
    }
    /* تنضيف الستوري المنتهية: الكولكشن كان بيكبر للأبد بصور base64. بنمسح ستوري بتاعي اللي
       صلاحيتها خلصت — المالك بس يقدر يمسح (قاعدة v6)، فمفيش مسح لستوري حد تاني. */
    if (!window.__dcStorySwept) {
      window.__dcStorySwept = true;
      setTimeout(async () => {
        try {
          /* الاستعلام مقيّد بالجمهور (قواعد v7). بنلف على صفحات لحد ٥ صفحات (٣٠٠ مستند)
             عشان المنتهية اللي برّه أول دفعة تتمسح كمان، مش أول ٦٠ بس. */
          let cursor = null, pages = 0, removed = 0;
          while (pages < 5) {
            const parts = [where('audience', 'array-contains', me.uid)];
            if (cursor) parts.push(startAfter(cursor));
            parts.push(limit(60));
            const snap = await getDocs(query(collection(db, 'stories'), ...parts));
            if (!snap.docs.length) break;
            for (const d of snap.docs) {
              const v = d.data() || {};
              if (v.from === me.uid && v.expiresAt && Number(v.expiresAt) <= Date.now()) {
                try { await deleteDoc(d.ref); removed++; } catch (e) {}
              }
            }
            cursor = snap.docs[snap.docs.length - 1];
            pages++;
            if (snap.docs.length < 60) break;
          }
          if (removed) { try { window.__dcStorySweepLog = removed; } catch (e) {} }
        } catch (e) { console.warn('story sweep failed', (e && (e.code || e.message)) || e); }
      }, 7000);
    }
    /* النبضة لازم تبدأ مع تحميل التطبيق لو الظهور مفعّل — مش لازم المستخدم يفتح الشاشة في نفس الجلسة.
       بنجيب الموقع مرة واحدة (لو الإذن مرفوض بنسيبها للشاشة) وبعدها النبضة بتجدّد كل ١٠ دقايق. */
    if (!window.__dcNearbyBoot) {
      window.__dcNearbyBoot = true;
      setTimeout(async () => {
        try {
          if (!(myProfile && myProfile.nearbyOn)) return;
          if (!nearbyLast) {
            /* مفيش طلب موقع من غير فعل المستخدم: لو الإذن مش ممنوح بالفعل، نسيبها لشاشة «الناس القريبين» */
            let granted = false;
            try {
              if (navigator.permissions && navigator.permissions.query) {
                granted = (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted';
              } else {
                granted = geoGrantedFlag();   /* سفاري: مفيش permissions.query */
              }
            } catch (e) { granted = geoGrantedFlag(); }
            if (granted) {
              const pos = await nearbyGetPos();
              if (pos) nearbyLast = { lat: Math.round(pos.lat * 100) / 100, lon: Math.round(pos.lon * 100) / 100 };
            }
          }
          nearbyHeartbeatStart();
          if (nearbyLast) await nearbyBeatOnce();
        } catch (e) { console.warn('nearby boot beat failed', (e && (e.code || e.message)) || e); }
      }, 5000);
    }
    /* رجوع الملف المؤقت: الوقت محفوظ على الحساب، فأي جهاز بيفتح بعد الانتهاء بيرجّع الاسم الأصلي.
       الفحص بيحصل مع كل تحديث للبروفايل (مش مؤقت مرة واحدة) عشان مايفوتش لو أول لقطة وصلت فاضية. */
    {
      const tp = myProfile && myProfile.tempProfile;
      /* لو المستخدم غيّر اسمه بنفسه خلال المدة: بنلغي الملف المؤقت ونسيب اسمه الجديد — الرجوع مابيمسحش شغله */
      if (tp && tp.name && myProfile && myProfile.name && myProfile.name !== tp.name && window.__dcTempDone !== 'manual:' + tp.until) {
        window.__dcTempDone = 'manual:' + tp.until;
        saveProfile(me.uid, { tempProfile: deleteField() })
          .then(() => { try { localStorage.removeItem('dchat.tempProfile'); } catch (e) {} if (myProfile) delete myProfile.tempProfile; })
          .catch((e) => console.warn('temp profile cancel failed', (e && (e.code || e.message)) || e));
      } else if (tp && tp.until && Number(tp.until) <= Date.now() && window.__dcTempDone !== tp.until) {
        window.__dcTempDone = tp.until;
        saveProfile(me.uid, { name: String(tp.origName || ''), photoURL: String(tp.origPhoto || ''), tempProfile: deleteField() })
          .then(() => {
            try { localStorage.removeItem('dchat.tempProfile'); } catch (e) {}
            if (myProfile) { myProfile.name = String(tp.origName || ''); myProfile.photoURL = String(tp.origPhoto || ''); delete myProfile.tempProfile; }
            try { window.__paintOwnProfile && window.__paintOwnProfile(); } catch (e) {}
          })
          .catch((e) => console.warn('temp profile revert failed', (e && (e.code || e.message)) || e));
      }
    }
    if (!window.__dcDirSyncedOnce) {
      window.__dcDirSyncedOnce = true;
      setTimeout(() => { try { window.__dcSyncDirectory && window.__dcSyncDirectory(); } catch (e) {} }, 2500);
    }
    refreshSettingsControls();
    starredIds = new Set(((myProfile.starred) || []).map((s) => s.id));
    hiddenMsgs = new Set((myProfile.hiddenMsgs || []).filter(Boolean));
    renderMe();
    refreshAccountEntry();
    window.__paintOwnProfile?.();
    renderStories();
    /* أي مشاركة موقع عدّت مدتها بتتمسح عند الفتح، حتى لو التطبيق كان مقفول وقت الانتهاء */
    setTimeout(() => { try { sweepExpiredLiveLoc(); } catch (e) {} }, 1500);
  });
  let permsDone = '1';
  try { permsDone = localStorage.getItem('permsDone') || ''; } catch (e) {}
  if (permsDone === '1') show('#screen-home'); else openPermissionScreen();
  if (window.__fcmToken) window.__setPushToken(window.__fcmToken);
  watchChats();
  /* الستوري زي الأول: بيتحمّل مع الفتح، مش لما المستخدم يدوس */
  loadStories();
  renderStories();
  initCalls();
  try { loadHiddenUids(); } catch (e) {}
  if (permsDone === '1') setTimeout(() => handleAppEntryLink(user.uid), 1200);
});

function renderMe() {
  const img = $('#me-avatar');
  if (myProfile?.photoURL) { img.src = myProfile.photoURL; } else { img.removeAttribute('src'); }
  $('#me-initial').textContent = initial(myProfile?.name);
}

/* ------------------------------------------------------------------ home list */
let chatsPageDoc = null;
let chatsHasMore = false;
let extraChats = [];   /* الصفحات اللي اتجابت بزر «عرض محادثات أقدم» — بتعيش مع أي snapshot جديد */
/* المحادثات بعد الـ150: بنجيب الدفعة اللي بعدها بنفس الاستعلام وبنضيفها بدل ما تختفي */
async function loadMoreChats(opts) {
  if (!chatsPageDoc) return;
  try {
    const snap = await getDocs(chatsOrderedOk
      ? query(collection(db, 'chats'), where('members', 'array-contains', me.uid), where('hidden', '==', false), orderBy('lastAt', 'desc'), startAfter(chatsPageDoc), limit(100))
      : query(collection(db, 'chats'), where('members', 'array-contains', me.uid), startAfter(chatsPageDoc), limit(150)));
    const have = new Set((allChats || []).map((c) => c.id));
    snap.docs.forEach((d) => { if (!have.has(d.id)) extraChats.push({ id: d.id, ...d.data() }); });
    if (snap.docs.length) chatsPageDoc = snap.docs[snap.docs.length - 1];
    chatsHasMore = snap.docs.length >= (chatsOrderedOk ? 100 : 150);
    allChats = (allChats || []).concat(extraChats.filter((c) => !have.has(c.id)));
    try { renderChats(); } catch (e) {}
    if (!(opts && opts.silent)) toast(snap.docs.length ? ('اتضافت ' + snap.docs.length + ' محادثة') : 'مفيش محادثات أقدم');
  } catch (e) { if (!(opts && opts.silent)) toast('مش قادر أجيب الأقدم'); }
}
/* متقفول لحد ما الـcomposite index (members array-contains + lastAt desc) يتعمل من الـConsole.
   لما يتعمل: خليه true — والرجوع التلقائي هيمسك أي مشكلة. */
let chatsOrderedOk = true;   // الـcomposite index (members array-contains + lastAt desc) اتعمل ٢٧ ديسمبر — CICAgOjXh4EK
function watchChats() {
  if (chatsUnsub) chatsUnsub();
  /* الترتيب على السيرفر بيجيب الأحدث فعلاً. لو الـcomposite index مش موجود، فايرستور بيرفض
     وبنرجع تلقائيًا للاستعلام القديم (بدون ترتيب) عشان القايمة ماتفضلش فاضية. */
  /* فلترة المخفي على السيرفر: المحادثات المخفية كانت بتاكل من أول ١٠٠ سطر، فالقايمة تطلع شبه فاضية.
     المستندات كلها بقت فيها hidden (false/true) — والكتابة وقت الإنشاء بتحط false. */
  const q = chatsOrderedOk
    ? query(collection(db, 'chats'), where('members', 'array-contains', me.uid), where('hidden', '==', false), orderBy('lastAt', 'desc'), limit(100))
    : query(collection(db, 'chats'), where('members', 'array-contains', me.uid), limit(150));
  chatsUnsub = listen(q, (snap) => {
    chatsLoaded = true;
    try {
      if (!(snap.metadata && snap.metadata.fromCache)) {
        const fresh = snap.docChanges().filter((c) => c.type === 'added' && !c.doc.metadata.fromCache).length;
        countReads(fresh || snap.size);
      }
    } catch (e) {}
    /* الترقيم ثابت على مستند مستقل: أي snapshot جديد مابيرجّعش المؤشر لورا */
    if (!chatsPageDoc && snap.docs.length) chatsPageDoc = snap.docs[snap.docs.length - 1];
    chatsHasMore = snap.docs.length >= 100 || extraChats.length > 0;
    const firstPage = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const seen = new Set(firstPage.map((c) => c.id));
    /* المحادثات المخفية (وأي محادثة مش ظاهرة) بتاكل من أول ١٠٠ سطر، فالقايمة ممكن تطلع شبه
       فاضية والمستخدم عنده محادثات كتير بعديهم. بنكمّل صفحات تلقائيًا لحد ما يبقى فيه
       محادثات ظاهرة كفاية (بحد أقصى ٣ صفحات، ومرة واحدة لكل جلسة). */
    const __fillChats = async () => {
      if (window.__autoFillChats) return;
      window.__autoFillChats = true;
      for (let i = 0; i < 3; i++) {
        if ((allChats || []).filter((c) => chatIsVisible(c)).length >= 20) break;
        if (!chatsHasMore) break;
        try { await loadMoreChats({ silent: true }); } catch (e) {}
        await new Promise((r) => setTimeout(r, 300));
      }
      try { window.__autoFillDone = (allChats || []).filter((c) => chatIsVisible(c)).length; } catch (e) {}
    };
    setTimeout(() => { try { void __fillChats(); } catch (e) {} }, 1200);
    setTimeout(() => { try { if ((allChats || []).filter((c) => chatIsVisible(c)).length < 20) { window.__autoFillChats = false; void __fillChats(); } } catch (e) {} }, 6000);
    allChats = firstPage.concat((extraChats || []).filter((c) => c && !seen.has(c.id)));
    /* لو قايمة الحسابات المخفية ماقدرتش تتحمّل (القراءة الكاملة ممنوعة)، بنسأل عن
       كل عضو في المحادثات واحد واحد — قراءة مستند مسموحة — وبعدها بنرسم تاني. */
    try {
      const need = new Set();
      (allChats || []).forEach((c) => (c.members || []).forEach((u) => { if (u !== me.uid && !profileCache.has(u)) need.add(u); }));
      const list = Array.from(need).slice(0, 80);
      if (list.length) {
        Promise.all(list.map((u) => loadProfile(u).catch(() => null))).then(() => {
          try { renderChats(); window.__paintChannelsTab?.(); } catch (e) {}
          try { renderStories(); window.__paintOwnProfile?.(); } catch (e) {}
          try { if (window.__paintGroupsBlock) window.__paintGroupsBlock(); } catch (e) {}
        });
      }
    } catch (e) {}
    maybeAutoReply(allChats);
    allChats.sort((a, b) => {
      const pa = (a.pinned || {})[me.uid] ? 1 : 0, pb = (b.pinned || {})[me.uid] ? 1 : 0;
      if (pa !== pb) return pb - pa;
      /* الفردية قبل الجروبات في الصفحة الأولى — الجروبات ليها بلوكها، فمش بتدفن المحادثات الفردية */
      const ga = (a.type === 'group' || (a.members || []).length > 2) ? 1 : 0;
      const gb = (b.type === 'group' || (b.members || []).length > 2) ? 1 : 0;
      if (ga !== gb) return ga - gb;
      return (b.lastAt?.seconds || 0) - (a.lastAt?.seconds || 0);
    });
    renderChats();
    window.__paintChannelsTab?.();
    window.__paintOwnProfile?.();
    try { checkMentions(allChats); } catch (e) {}
  }, (err) => { console.error(err); toast('مش قادر يجيب المحادثات'); });
}

let listFilter = 'all';   /* الكل / فردية / جروبات — بيفلتر المحمّل بس */
function paintListFilter() {
  document.querySelectorAll('#list-filter [data-lf]').forEach((b) => b.classList.toggle('on', b.dataset.lf === listFilter));
}
try {
  document.getElementById('list-filter')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lf]');
    if (!b) return;
    listFilter = b.dataset.lf;
    paintListFilter();
    try { renderChats(); } catch (err) {}
    try { window.__paintGroupsBlock?.(); } catch (err) {}
  });
  paintListFilter();
} catch (e) {}
let chatTagFilter = 'all';
function renderTagChips() {
  const host = $('#tag-chips');
  if (!host) return;
  const opts = [['all', 'الكل'], ['work', 'عمل'], ['personal', 'شخصي']];
  host.innerHTML = '';
  opts.forEach(([k, label]) => {
    const b = el('button', 'tag-chip' + (chatTagFilter === k ? ' on' : ''), label);
    b.type = 'button';
    b.addEventListener('click', () => { chatTagFilter = k; renderTagChips(); renderChats(); });
    host.appendChild(b);
  });
}

let shellUnreadOnly = false;
let shellMediaOnly = false;
let rowStats = { all: 0, unread: 0, media: 0, tags: {} };
function chatHasMedia(c) {
  if (c && c.hasMedia) return true;
  return /^(🎤|📎|📍|🖼|🎥|صورة|فيديو)/.test(String((c && c.lastMessage) || ''));
}

function homeGroups() {
  if (!me || archivedView) return [];
  const queryText = ($('#search-input')?.value || '').trim().toLocaleLowerCase('ar');
  if (listFilter === 'dm') return [];
  return (allChats || []).filter(c => !c.channel && (c.type === 'group' || (c.members || []).length > 2) && !c.archived?.[me.uid] && chatIsVisible(c))
    .filter(c => !queryText || ((c.name || c.title || '') + ' ' + (c.lastMessage || '')).toLocaleLowerCase('ar').includes(queryText));
}
/* إعادة رسم قايمة المحادثات — كانت بتنادى من مكانين ومش معرّفة، فالإخفاء مابيختفيش غير بالريلود */
window.__rerenderChats = () => { try { renderChats(); } catch (e) {} };
async function renderChats() {
  setTimeout(() => { try { applyPinnedOrder(); } catch (e) {} try { paintTodayCount(); } catch (e) {} }, 120);
  const box = $('#chat-list');
  if (!box) return;
  rowStats = { all: 0, unread: 0, media: 0, tags: {} };
  // Build the rows off-screen and swap them in at the end. Clearing first and then awaiting a
  // profile read for every row is what left the list empty for seconds after sign-in.
  const frag = document.createDocumentFragment();
  const filter = ((($('#search-input') || {}).value) || '').trim();
  let shown = 0;
  for (const c of chatOrder()) {
   try {
    const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
    const isGroup = c.type === 'group';
    if (childBlocks(c)) continue;   /* وضع الأطفال: الجروبات والقنوات مش بتظهر */
    const peerUid = isGroup ? null : (solo ? me.uid : (c.members || []).find((u) => u !== me.uid));
    if (!peerUid && !isGroup) continue;
    if (!chatIsVisible(c)) continue;                    /* محادثة/جروب تجربة */
    if (!archivedView && hiddenChatList().indexOf(c.id) >= 0) continue;   /* اتخفت من القايمة */
    const _autoDays = (myProfile && myProfile.autoArchive && Number(myProfile.autoArchive.days)) || 0;
    const _lastMs = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
    const _stale = _autoDays > 0 && _lastMs > 0 && (Date.now() - _lastMs) > _autoDays * 86400000;
    const _unread = (c.unread || {})[me.uid] || 0;
    const _manualAt = Number((c.archivedManual || {})[me.uid] || 0);
    const _inArchive = !!(c.archived || {})[me.uid] || (_stale && _unread === 0 && !(c.pinned || {})[me.uid] && _manualAt <= _lastMs);
    if (_inArchive !== archivedView) continue;
    if (!archivedView && (c.type === 'group' || (c.members || []).length > 2)) continue;   // groups have their own block
    if (typeof rowStats === 'object') {
      rowStats.all += 1;
      let _blkStat = null;
      try { _blkStat = (typeof blockEntry === 'function' && peerUid) ? blockEntry(peerUid) : null; } catch (e) {}
      if (!_blkStat && ((c.unread || {})[me.uid] || 0) > 0) rowStats.unread += 1;
      if (chatHasMedia(c)) rowStats.media += 1;
      const _tg = (c.tag || {})[me.uid] || autoTagFor(c);
      if (_tg) rowStats.tags[_tg] = (rowStats.tags[_tg] || 0) + 1;
    }
    /* الفلتر بيتطبّق بعد حساب rowStats — عشان عدّاد غير المقروء في عنوان التاب يفضل صح على أي فلتر */
    if (listFilter === 'groups') continue;
    if (shellUnreadOnly && !((c.unread || {})[me.uid] || 0)) continue;
    if (shellMediaOnly && !chatHasMedia(c)) continue;
    if (chatTagFilter !== 'all' && (((c.tag || {})[me.uid] || autoTagFor(c)) !== chatTagFilter)) continue;
    const p = isGroup ? { name: c.name || 'جروب', photoURL: c.photo || '' } : await loadProfile(peerUid);
    const _nick = DCget('dcNick:' + c.id, '');
    const label = _nick || (isGroup ? (c.name || 'جروب') : solo ? 'رسالة لنفسك' : (c.title || p.name || prettyPhone(p.phone)));
    if (filter && !label.includes(filter) && !(c.lastMessage || '').includes(filter)) continue;
    shown++;
    const row = el('div', 'row');
    row.dataset.chatId = c.id;
    if (localStorage.getItem('unreadMark:' + c.id)) row.classList.add('marked-unread');
    const pic = el('div', 'pic');
    /* «إخفاء صورة الجهة»: الحرف الأول بدل الصورة، على الجهاز ده بس */
    if (p.photoURL && !DCget('dcNoPic:' + c.id, false)) { const i = el('img'); i.src = p.photoURL; pic.appendChild(i); } else pic.textContent = initial(label);
    const body = el('div', 'body');
    const nameLine = el('div', 'name');
    if (!isGroup && isOnlineNow(p)) {
      const dot = el('span', 'online-dot');
      dot.title = 'متصل';
      nameLine.appendChild(dot);
    }
    nameLine.appendChild(el('b', null, label));
    const _muteUntil = Number((c.mutedUntil || {})[me.uid] || 0);
    if ((c.muted || {})[me.uid] && (!_muteUntil || _muteUntil > Date.now())) nameLine.appendChild(el('span', 'muted-ico', ' 🔇'));
    if ((c.pinned || {})[me.uid] || pinnedChats().indexOf(c.id) >= 0) nameLine.appendChild(el('span', 'muted-ico', ' 📌'));
    try { if (chatIsImportant(c)) { const t2 = el('span', 'imp-tag', 'مهم'); t2.style.cssText = 'background:#7a2a2e;color:#ffd7d9;border-radius:8px;font-size:11px;padding:1px 6px;margin-inline-start:6px'; nameLine.appendChild(t2); } } catch (e) {}
    nameLine.appendChild(el('span', null, c.lastAt ? fmtTime(c.lastAt) : ''));
    const _peer = (c.members || []).length === 2 ? (c.members || []).find((u) => u !== me.uid) : '';
    const _blk = _peer && blockEntry(_peer);
    const unread = _blk ? 0 : ((c.unread || {})[me.uid] || 0);
    if (unread > 0) row.appendChild(el('span', 'badge', unread > 99 ? '99+' : String(unread)));
    body.appendChild(nameLine);
    const lastLine = el('div', 'last');
    // Telegram and WhatsApp both show the ticks of the last message in the preview.
    if (c.lastFrom && c.lastFrom === me.uid && c.lastMessage) {
      const readAt = Number((c.reads || {})[peerUid] || 0);
      const lastMs = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
      const t = el('span', 'tick' + (readAt && lastMs && readAt >= lastMs ? ' read' : ''), readAt && lastMs && readAt >= lastMs ? '✓✓' : '✓');
      t.style.marginInlineEnd = '4px';
      lastLine.appendChild(t);
    }
    lastLine.appendChild(document.createTextNode(c.lastMessage || 'ابدأ الكلام'));
    body.appendChild(lastLine);
    row.appendChild(pic); row.appendChild(body);
    row.addEventListener('click', () => {
      if (row.__swiped) { row.__swiped = false; return; }
      openChat(c.id, peerUid, label, isGroup ? { isGroup: true, members: c.members || [], photo: c.photo || '' } : null);
    });
    attachChatSwipe(row, c);
    frag.appendChild(row);
   } catch (e) {
     // one broken conversation must never blank the whole list
     console.warn('chat row failed', c && c.id, String(e));
   }
  }
  // The skeleton lives inside the list, where the rows will be. It used to sit after a
  // flex-grown list, so on a cold open the rows' area was blank while it loaded.
  const loading = $('#home-loading');
  box.innerHTML = '';
  if (loading && !chatsLoaded) box.appendChild(loading);
  else if (loading) loading.remove();
  box.appendChild(frag);
  /* المحادثات الأقدم من أول 150: زرار ظاهر بدل ما تختفي في السكوت */
  if (chatsHasMore) {
    const more = el('button', 'btn ghost', 'عرض محادثات أقدم');
    more.id = 'load-more-chats';
    more.type = 'button';
    more.style.cssText = 'margin:10px auto;display:block';
    more.addEventListener('click', () => { more.textContent = 'بنجيب…'; more.disabled = true; loadMoreChats(); });
    box.appendChild(more);
  }
  // "no conversations" must never be shown while the list is still loading — that reads as a broken app
  const visibleGroups = homeGroups();
  $('#empty-home').hidden = shown > 0 || visibleGroups.length > 0 || !chatsLoaded;
  window.__paintGroupsBlock?.(visibleGroups);
  // the folder pills are painted from the same pass that built these rows, so their numbers can
  // never disagree with what the list shows
  try { if (window.__paintFolders) window.__paintFolders(); } catch (e) {}
  /* عدّاد العنوان بعد ما اللوب خلص عدّ — قبل كده كان timer ١٢٠ms بيقرا rowStats نصّها فيطلع رقم غلط لحظيًا */
  try { paintTitleUnread(rowStats.unread); } catch (e) {}
}
/* ------------------------------------------------------------------ stories (24h) */
let stories = [];
let storiesUnsub = null;

let storiesLoaded = false;
function loadStories() {
  if (storiesLoaded) return;
  storiesLoaded = true;
  try { watchStories(); } catch (e) {}
}
function watchStories() {
  if (storiesUnsub) storiesUnsub();
  /* الستوري بتتقرا بالجمهور: array-contains على audience. الترتيب في العميل عشان مايحتاجش
     فهرس مركّب (array-contains + orderBy) — الفهرس التلقائي على الحقل كفاية. */
  const q = query(collection(db, 'stories'), where('audience', 'array-contains', me.uid), limit(60));
  storiesUnsub = listen(q, (snap) => {
    try { if (snap.metadata && snap.metadata.fromCache === false) countReads(snap.docChanges().filter((c) => c.type === 'added').length); } catch (e) {}
    const now = Date.now();
    stories = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => !s.expiresAt || s.expiresAt > now)   // anything older than 24h is gone
      .sort((a, b) => (b.at || 0) - (a.at || 0));
    /* الستوري القديمة اللي شفتها مش لازم تفضل شايلة الـbase64 في الذاكرة */
    try {
      const seenSet = seenStoryIds();
      const SIX_H = 6 * 60 * 60 * 1000;
      stories.forEach((s) => { if (s.media && s.at && (now - s.at) > SIX_H && seenSet.has(s.id)) { s.media = ''; s.__stripped = true; } });
    } catch (e) {}
    notifyNewStories();
    renderStories();
  }, () => {});
}

// A story from someone else shows up as a bar at the top, like a mention.
let knownStoryIds = null;
function notifyNewStories() {
  const ids = new Set((stories || []).map((s) => s.id));
  if (!knownStoryIds) { knownStoryIds = ids; return; }   // first snapshot is history, not news
  /* نفس فلتر الشاشة: البار مايفتحش ستوري مستبعدة */
  const fresh = (stories || []).filter((s) => s.from !== me.uid && !knownStoryIds.has(s.id) && dchatStoryVisible(s.from));
  knownStoryIds = ids;
  if (!fresh.length) return;
  const s0 = fresh[0];
  const who = senderName(s0.from) || 'حد';
  let bar = document.getElementById('story-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'story-bar';
    bar.className = 'mention-bar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = '<span class="mb-txt"><b>' + esc(who) + ' نزّل ستوري</b><span>بتختفي بعد ٢٤ ساعة</span></span>' +
    '<button class="mb-btn" type="button">شوف</button><button class="mb-x" type="button" aria-label="إغلاق">✕</button>';
  bar.hidden = false;
  try {
    loadProfile(s0.from).then((p) => {
      const n = (p && (p.name || prettyPhone(p.phone))) || '';
      const b = bar.querySelector('b');
      if (n && b) b.textContent = n + ' نزّل ستوري';
    }).catch(() => {});
  } catch (e) {}
  bar.querySelector('.mb-btn').addEventListener('click', () => {
    bar.hidden = true;
    try { openStoryViewer(storiesOf(s0.from), 0); } catch (e) {}
  });
  bar.querySelector('.mb-x').addEventListener('click', () => { bar.hidden = true; });
  clearTimeout(window.__storyBarT);
  window.__storyBarT = setTimeout(() => { bar.hidden = true; }, 20000);
}

function storiesOf(uid) {
  if (isHiddenUid(uid)) return [];
  return (stories || []).filter((s) => s.from === uid && (!s.expiresAt || s.expiresAt > Date.now()))
    .sort((a, b) => (a.at || 0) - (b.at || 0));
}
/* اللي اتشاف = اللي على الحساب + اللي على الجهاز (المجهول بيسجل على الجهاز بس) */
function seenStoryIds() {
  let local = [];
  try { const v = JSON.parse(localStorage.getItem('seenStoriesLocal') || '[]'); if (Array.isArray(v)) local = v; } catch (e) {}
  const remote = (myProfile && myProfile.seenStories) || [];
  return new Set([...remote, ...local]);
}
function renderStories() {
  const strip = $('#story-strip');
  if (!strip) return;
  strip.innerHTML = '';
  const seen = seenStoryIds();
  // one bubble per author, newest first
  const byAuthor = new Map();
  for (const s of stories) {
    if (s.from === me.uid) continue;
    if (isHiddenUid(s.from)) continue;
    /* «ستوري لأشخاص مختارين»: اللي مش في القايمة مابيشوفهاش */
    if (!dchatStoryVisible(s.from)) continue;
    if (!byAuthor.has(s.from)) byAuthor.set(s.from, []);
    byAuthor.get(s.from).push(s);
  }
  byAuthor.forEach((l) => l.sort((a, b) => (a.at || 0) - (b.at || 0)));
  const mine = stories.filter((s) => s.from === me.uid).sort((a, b) => (a.at || 0) - (b.at || 0));
  if (!storiesLoaded) {
    const load = el('button', 'story-bubble story-add', 'ستوري');
    load.title = 'اعرض الستوري';
    load.addEventListener('click', () => { loadStories(); toast('بنحمّل الستوري…'); });
    strip.appendChild(load);
  }
  const add = el('button', 'story-bubble story-add', '+');
  add.title = 'أضف ستوري';
  add.addEventListener('click', addStory);
  strip.appendChild(add);
  if (mine.length) {
    const m = el('div', 'story-bubble story-mine', 'ستوريك');
    m.addEventListener('click', () => openStoryViewer(mine, 0));
    strip.appendChild(m);
  }
  for (const [uid, list] of byAuthor) {
    const unseen = list.some((s) => !seen.has(s.id));
    const b = el('div', 'story-bubble' + (unseen ? ' unseen' : ''), '');
    loadProfile(uid).then((p) => { b.textContent = (p.name || prettyPhone(p.phone || '')).slice(0, 8); });
    b.addEventListener('click', () => openStoryViewer(list, 0));
    strip.appendChild(b);
  }
  strip.hidden = strip.children.length <= 1 && !mine.length;
}

let storyAnon = false;
try { storyAnon = localStorage.getItem('anonStory') === '1'; } catch (e) {}
let storyPick = null;   // the file chosen in the composer, kept until «انشر»
let storyPreMedia = null;   // media carried in from a message, when the story starts from one
/* الستوري الجاية من رسالة: الميديا دي كتبها اللي بعت الرسالة، فبنقبل بس data:image/ أو data:video/ */
window.__dcAddStory = (p) => addStory(p);
function dcStoryMediaOk(data, kind) {
  const v = String(data || '');
  if (!v) return false;
  return kind === 'video' ? v.indexOf('data:video/') === 0 : v.indexOf('data:image/') === 0;
}
async function addStory(prefill) {
  storyPick = null;
  storyPreMedia = (prefill && prefill.media) ? { data: prefill.media, mime: prefill.mime || 'image/png', kind: prefill.kind || 'photo' } : null;
  if (storyPreMedia && !dcStoryMediaOk(storyPreMedia.data, storyPreMedia.kind)) {
    storyPreMedia = null;
    try { toast('الميديا دي مش صورة أو فيديو صالح — اترفضت'); } catch (e) {}
  }
  openModal('ستوري جديدة', `
    <label class="field"><span>عنوان الستوري</span><input id="story-title" placeholder="عنوان قصير"></label>
    <label class="field"><span>نص تحت العنوان (اختياري)</span><input id="story-text" placeholder="اكتب حاجة"></label>
    <div class="story-pick">
      <button class="btn ghost" id="story-pick-img" type="button">صورة من الجهاز</button>
      <button class="btn ghost" id="story-pick-vid" type="button">فيديو من الجهاز</button>
    </div>
    <div id="story-prev" class="story-prev" hidden></div>
    <input id="story-file" type="file" accept="image/*,video/*" hidden>
  `, 'انشر', async () => {
    const title = ($('#story-title').value || '').trim();
    const text = ($('#story-text').value || '').trim();
    if (!title && !text && !storyPick) return toast('اكتب عنوان أو اختار صورة/فيديو');
    try {
      if (!storyPick && storyPreMedia) {
        if (storyPreMedia.data.length > 200000) return toast('الميديا كبيرة على الستوري — خليها أصغر من ٢٠٠ ألف حرف');
        await postStory({ kind: storyPreMedia.kind, title, text, media: storyPreMedia.data, mime: storyPreMedia.mime });
        closeModal();
        return;
      }
      if (!storyPick) { await postStory({ kind: 'text', title, text }); closeModal(); return; }
      const f = storyPick;
      const isVid = String(f.type || '').startsWith('video');
      let data, mime = f.type || 'application/octet-stream';
      if (!isVid) { const small = await shrinkImage(f); data = small.data; mime = small.mime; }
      else { data = await readAsDataUrl(f); }
      if (data.length > 200000) return toast('الملف كبير على الستوري — خليه أصغر من ٢٠٠ ألف حرف');
      await postStory({ kind: isVid ? 'video' : 'photo', title, text, media: data, name: f.name, mime, size: Number(f.size || 0) });
      closeModal();
    } catch (e) {
      console.error('story', e);
      toast('الستوري مابعتتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
    }
  });
  if (prefill) {
    const ti = document.getElementById('story-title');
    const tx = document.getElementById('story-text');
    if (ti && prefill.title) ti.value = prefill.title;
    if (tx && prefill.text) tx.value = prefill.text;
    if (storyPreMedia) {
      const box = document.getElementById('story-prev');
      if (box) {
        box.hidden = false;
        /* عنصر واحد مبني بـel() و.src — مفيش HTML نصي على قيمة جاية من رسالة */
        box.replaceChildren();
        const media = storyPreMedia.kind === 'video' ? el('video') : el('img');
        media.src = storyPreMedia.data;
        if (storyPreMedia.kind === 'video') { media.controls = true; media.setAttribute('playsinline', ''); }
        else media.alt = '';
        box.appendChild(media);
        box.appendChild(el('p', 'muted small', 'من الرسالة'));
      }
    }
  }
  const pick = (accept) => {
    const inp = $('#story-file');
    inp.accept = accept;
    inp.click();
  };
  $('#story-pick-img').addEventListener('click', () => pick('image/*'));
  $('#story-pick-vid').addEventListener('click', () => pick('video/*'));
  $('#story-file').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    storyPick = f;
    const box = $('#story-prev');
    const url = URL.createObjectURL(f);
    box.hidden = false;
    box.innerHTML = String(f.type || '').startsWith('video')
      ? '<video src="' + url + '" controls playsinline></video><p class="muted small">' + esc(f.name) + '</p>'
      : '<img src="' + url + '" alt=""><p class="muted small">' + esc(f.name) + '</p>';
  });
}

async function postStory(data) {
  const now = Date.now();
  /* audience: مين مسموح له يشوف الستوري — كل اللي بيني وبينهم محادثة + أنا.
     القواعد لسه مش بتستخدمها (بتتنشر لوحدها بعد موافقة)، لكن الحقل بيتكتب من دلوقتي
     عشان الفهرس والقراءة يبقوا جاهزين. */
  const aud = new Set([me.uid]);
  /* كاب واضح: الجمهور من أول ٥٠٠ عضو — قناة بألف عضو كانت بتخلي كل مستند ستوري ~٢٨ كيلو */
  const AUD_CAP = 500;
  outer: for (const c of (allChats || [])) {
    for (const u of (c.members || [])) {
      if (!u) continue;
      aud.add(u);
      if (aud.size >= AUD_CAP) break outer;
    }
  }
  await addDoc(collection(db, 'stories'), {
    from: me.uid, at: now, expiresAt: now + 24 * 60 * 60 * 1000, ...data, audience: Array.from(aud),
  });
  toast('الستوري اتنشرت');
}

let storyTimer = null;
const STORY_MS = 5000;
function closeStoryView() {
  if (storyTimer) { clearTimeout(storyTimer); storyTimer = null; }
  const v = document.getElementById('story-view');
  if (v) { v.hidden = true; v.innerHTML = ''; }
}
function openStoryViewer(list, idx) {
  const s = list[idx];
  if (!s) return;
  if (storyTimer) { clearTimeout(storyTimer); storyTimer = null; }
  let v = document.getElementById('story-view');
  if (!v) { v = document.createElement('div'); v.id = 'story-view'; document.body.appendChild(v); }
  const bars = list.map((_, i) => '<i class="' + (i < idx ? 'done' : i === idx ? 'on' : '') + '"></i>').join('');
  const head = (s.title ? '<div class="sv-title">' + esc(s.title) + '</div>' : '') + (s.text ? '<p class="story-text">' + esc(s.text) + '</p>' : '');
  /* sv-media موجود دايمًا: مسار الـfileId بيدوّر عليه، وكان مش موجود في القالب فالميديا ماكانتش بتظهر */
  let photo;
  if (s.media && s.kind === 'photo') {
    photo = '<div class="sv-body" id="sv-media"><img src="' + esc(s.media) + '" alt="" class="sv-img">' + head + '</div>';
  } else if (s.media && s.kind === 'video') {
    photo = '<div class="sv-body" id="sv-media"><video src="' + esc(s.media) + '" controls playsinline autoplay class="sv-video"></video>' + head + '</div>';
  } else if (s.__stripped) {
    photo = '<div class="sv-body" id="sv-media"><p class="muted small">الصورة كانت محمّلة قبل كده واتشالت من الذاكرة. اقفل الستوري وافتحه تاني عشان تتحمّل من جديد.</p>' + head + '</div>';
  } else if (s.kind === 'photo' && s.drive) {
    photo = '<div class="sv-body" id="sv-media"><p class="muted small">صورة على درايف</p>' + head + '<button class="btn ghost" id="story-open" type="button">افتح الصورة</button></div>';
  } else {
    photo = '<div class="sv-body" id="sv-media">' + head + '</div>';
  }
  v.innerHTML = '<div class="sv-top"><div class="story-prog">' + bars + '</div>' +
    '<button class="sv-x" id="sv-close" type="button" aria-label="إغلاق">✕</button></div>' +
    photo +
    '<div class="sv-foot"><span id="sv-count">' + (idx + 1) + ' من ' + list.length + '</span>' +
    '<button class="sv-anon' + (storyAnon ? ' on' : '') + '" id="sv-anon" type="button">' + (storyAnon ? '👁 بتتصفح مجهول' : '👁 تصفح مجهول') + '</button>' +
    '<span class="muted small">بتختفي بعد ٢٤ ساعة</span>' +
    ((s.from === me.uid) ? '<button class="btn ghost" id="sv-del" type="button">امسح</button>' : '') + '</div>' +
    '<button class="sv-zone left" id="sv-prev" type="button" aria-label="السابق"></button>' +
    '<button class="sv-zone right" id="sv-next" type="button" aria-label="التالي"></button>';
  v.hidden = false;
  const go = (i) => { if (i < 0) return; if (i >= list.length) { closeStoryView(); return; } openStoryViewer(list, i); };
  const gx = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
  gx('sv-close', closeStoryView);
  gx('sv-anon', () => {
    storyAnon = !storyAnon;
    try { localStorage.setItem('anonStory', storyAnon ? '1' : '0'); } catch (e) {}
    const b = document.getElementById('sv-anon');
    if (b) { b.classList.toggle('on', storyAnon); b.textContent = storyAnon ? '👁 بتتصفح مجهول' : '👁 تصفح مجهول'; }
    toast(storyAnon ? 'بتتصفح مجهول — مشاهدتك مش هتتسجل على حسابك' : 'رجعت عادي — المشاهدة بتتسجل على حسابك');
  });
  gx('sv-del', async () => {
    if (!s.id) { toast('مش قادر أمسح الستوري دلوقتي'); return; }
    try {
      await deleteDoc(doc(db, 'stories', s.id));
      toast('الستوري اتمسح');
      closeStoryView();
      try { renderStories(); } catch (e) {}
    } catch (e) { toast('مش قادر أمسح الستوري دلوقتي'); }
  });
  gx('sv-prev', () => go(idx - 1));
  gx('sv-next', () => go(idx + 1));
  storyTimer = setTimeout(() => { const el = document.getElementById('story-view'); if (el && !el.hidden) go(idx + 1); }, STORY_MS);
  if (document.getElementById('story-open')) {
    document.getElementById('story-open').addEventListener('click', async () => {
      try {
        const token = await driveConnect();
        const r = await fetch('https://www.googleapis.com/drive/v3/files/' + s.drive.id + '?alt=media', { headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) { toast('مش قادر أفتح الصورة (' + r.status + ')'); return; }
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
        /* التاب بيفتح بالـblob — نستنى دقيقة قبل ما نفك الرابط عشان الصفحة تلحق تحمّله */
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 60000);
      } catch (e) { toast('مش قادر أفتح الصورة'); }
    });
  }
  // load the picture or the clip that belongs to this story
  if (s.fileId && (s.kind === 'photo' || s.kind === 'video')) {
    getDoc(doc(db, 'fileNotes', s.fileId)).then((snap) => {
      const data = snap.exists() ? String(snap.data().data || '') : '';
      const box = document.getElementById('sv-media');
      if (!box) return;
      box.textContent = '';
      if (!data) { box.appendChild(el('div', 'sv-loading', 'الميديا مش موجودة')); return; }
      if (s.kind === 'video') {
        const v = el('video', 'sv-video');
        v.controls = true; v.playsInline = true; v.autoplay = true;
        v.setAttribute('playsinline', '');
        v.src = data;
        box.appendChild(v);
      } else {
        const img = el('img', 'sv-img');
        img.alt = '';
        img.src = data;
        box.appendChild(img);
      }
      if (s.title) box.appendChild(el('div', 'sv-title', s.title));
      if (s.text) box.appendChild(el('p', 'story-text', s.text));
    }).catch(() => {});
  }
  // mark seen so the ring goes away
  const seen = Array.from(new Set([...seenStoryIds(), s.id])).slice(-200);
  if (storyAnon) {
    // مجهول: المشاهدة بتتسجل على الجهاز بس، مش على الحساب
    try { localStorage.setItem('seenStoriesLocal', JSON.stringify(seen)); } catch (e) {}
  } else {
    setDoc(doc(db, 'users', me.uid, 'private', 'me'), { seenStories: seen }, { merge: true }).catch(() => {});
  }
}

/* ------------------------------------------------------------- contacts (native read) */
let contactsCache = [];

const PHONE_CACHE = new Map();   // number -> uid, or '' when not on D CHAT
// Look numbers up a few at a time and report each one as it lands, so the list can be on
// screen immediately and fill its badges in as the answers arrive.
async function lookupPhones(phones, onResult, retried) {
  const todo = phones.filter((p) => !PHONE_CACHE.has(p));
  if (!todo.length) return;
  const failed = [];
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const ph = todo[i++];
      try {
        const snap = await getDoc(doc(db, 'phones', ph));
        let uid = snap.exists() ? String(snap.data().uid || '') : '';
        if (uid && isHiddenUid(uid)) uid = '';   // حساب تجربة: يبان كأنه مش على التطبيق
        PHONE_CACHE.set(ph, uid);
        if (onResult) { try { onResult(ph, uid); } catch (e) {} }
      } catch (e) { failed.push(ph); }   // a lookup that failed is not the same as "not on D CHAT"
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, todo.length) }, worker));
  if (failed.length) {
    if (!retried) { await new Promise((r) => setTimeout(r, 1500)); return lookupPhones(failed, onResult, true); }
    failed.forEach((ph) => { if (onResult) { try { onResult(ph, ''); } catch (e) {} } });
  }
}

async function renderContacts() {
  const box = $('#contacts-list');
  const state = $('#contacts-state');
  if (!box) return;
  box.innerHTML = '';
  if (!contactsCache.length) {
    state.hidden = false;
    state.innerHTML = '<p>مفيش أرقام في جهات الاتصال، أو الإذن اتقفل.</p><button class="btn primary" id="contacts-retry2" type="button">جرّب تاني</button>';
    const b = $('#contacts-retry2');
    if (b) b.addEventListener('click', showContacts);
    return;
  }
  state.hidden = true;
  const visible = contactsCache.slice(0, 300);
  const phones = [];
  const badges = new Map();
  for (const c of visible) {
    const ph = normPhone(c.phone || '');
    if (ph.length < 10) continue;
    const row = el('div', 'row');
    const pic = el('div', 'pic', initial(c.name || ph));
    const body = el('div', 'body');
    const nameLine = el('div', 'name');
    nameLine.appendChild(el('b', null, c.name || prettyPhone(ph)));
    const known = PHONE_CACHE.get(ph);
    if (known) nameLine.appendChild(el('span', 'on-app', 'على D CHAT'));
    body.appendChild(nameLine);
    body.appendChild(el('div', 'last', prettyPhone(ph)));
    row.appendChild(pic); row.appendChild(body);
    if (ph.length >= 10 && phones.indexOf(ph) === -1) { phones.push(ph); badges.set(ph, nameLine); }
    row.addEventListener('click', async () => {
      const uid = PHONE_CACHE.get(ph) || '';
      if (uid) {
        const pol = await peerPolicy(uid);
        if (pol === 'none') return toast((c.name || prettyPhone(ph)) + ' مش بيستقبل محادثات جديدة');
        const id = [me.uid, uid].sort().join('_');
        rememberContact(ph);
        await setDoc(doc(db, 'chats', id), { members: [me.uid, uid].sort(), hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
        openChat(id, uid, c.name || prettyPhone(ph));
      } else {
        openModal('مش على D CHAT', `<p class="muted small">${esc(String(c.name || ''))} — ${prettyPhone(ph)} مش مسجل في التطبيق. عايز تدعوه؟</p>`, 'ابعت دعوة', async () => {
          closeModal();
          await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { invites: arrayUnion({ phone: ph, name: c.name || '', at: Date.now() }) }, { merge: true });
          toast('اتحفظت في قايمة الدعوات');
        });
      }
    });
    box.appendChild(row);
  }
  lookupPhones(phones, (ph, uid) => {
    const nameLine = badges.get(ph);
    if (!nameLine) return;
    if (uid) { if (!nameLine.querySelector('.on-app')) nameLine.appendChild(el('span', 'on-app', 'على D CHAT')); }
    else { const b = nameLine.querySelector('.on-app'); if (b) b.remove(); }
  });
}

function showContacts() {
  if (window.__shellTab) return window.__shellTab('contacts');
  show('#screen-contacts');
  // the tab renderer owns the list: directory first, then the phone's own address book
  if (typeof window.__tgRenderContacts === 'function') { window.__tgRenderContacts(); return; }
  const state = $('#contacts-state');
  if (state) state.hidden = true;
}

$('#search-input').addEventListener('input', renderChats);

$('#me-btn').addEventListener('click', () => openProfileModal());
$('#contacts-btn').addEventListener('click', showContacts);

$('#new-chat-btn').addEventListener('click', () => {
  openModal('محادثة جديدة', `
    <label class="field"><span>رقم الموبايل</span>
      <input id="new-phone" type="tel" inputmode="tel" placeholder="01xxxxxxxxx"></label>
    <p id="new-phone-err" class="muted small" style="color:#e5484d;margin:6px 0 0" hidden></p>
    <button class="btn ghost" id="self-chat" type="button" style="margin-top:10px">رسالة لنفسك — ملاحظات وروابط</button>
  `, 'ابدأ', async () => {
    /* الحساب المخفي مش بيظهر في البحث ولا جهات الاتصال، لكن اللي عارف الرقم بالظبط
       يقدر يبعتله — الفلترة في البحث بس، مش هنا. */
    const note = (m) => { const e = $('#new-phone-err'); if (e) { e.textContent = m || ''; e.hidden = !m; } return m; };
    note('');
    try {
      const raw = $('#new-phone').value;
      const phone = normPhone(raw);
      if (phone.length < 10) return note('رقم مش صح');
      const snap = await getDoc(doc(db, 'phones', phone));
      if (!snap.exists()) return note('مفيش حد مسجل بالرقم ده');
      const peerUid = snap.data().uid;
      if (peerUid === me.uid) return note('ده رقمك انت');
      const pol = await peerPolicy(peerUid);
      if (pol === 'none') return note('الرقم ده مش بيستقبل محادثات جديدة');
      const chatId = chatMembers(peerUid).join('_');
      await setDoc(doc(db, 'chats', chatId), {
        members: chatMembers(peerUid), hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '',
      }, { merge: true });
      closeModal();
      const p = await loadProfile(peerUid);
      openChat(chatId, peerUid, p.name || prettyPhone(p.phone));
    } catch (e) {
      /* any failure keeps the sheet open and says something a person can read */
      /* كل حساب بيسجل بيعمل مستند رقم، فالرفض معناه إن الرقم مش مسجل
         أو صاحبه قافل البحث عنه */
      const denied = String(e?.code || e?.message || '').indexOf('permission') >= 0;
      note(denied ? 'مفيش حد مسجل بالرقم ده' : 'مش قادر أبدأ المحادثة دلوقتي — حاول تاني');
    }
  });
  const selfBtn = $('#self-chat');
  if (selfBtn) selfBtn.addEventListener('click', async () => {
    closeModal();
    await setDoc(doc(db, 'chats', me.uid), { members: [me.uid], hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
    openChat(me.uid, me.uid, 'رسالة لنفسك');
  });
});

/* ------------------------------------------------------------------ profile */
/* A long address gets break points where a reader expects them: after the @ and after a dot,
   so it wraps cleanly inside its card instead of splitting a word down the middle. */
function breakable(text) {
  return esc(String(text || ''))
    .replace(/@/g, '@&#8203;')
    .replace(/\./g, '.&#8203;');
}

const PROFILE_SECTIONS = {
  account: 'حسابي',
  notifications: 'الإشعارات',
  privacy: 'الخصوصية والأمان',
  chats: 'إعدادات المحادثات',
  appearance: 'المظهر',
};

/* One page per section, opened from its own row in the settings list.
   Every field is read only if it exists, so saving one section can never clear another. */
async function openProfileModal(section) {
  window.__profPeerChat = null;
  const sec = PROFILE_SECTIONS[section] ? section : 'account';
  if (!myProfile || !myProfile.name) {
    try {
      const snap = await getDoc(doc(db, 'users', me.uid));
      if (snap.exists()) myProfile = { ...(myProfile || {}), ...snap.data() };
    } catch (e) { console.warn('profile load failed', String(e)); }
  }
  const p = myProfile || {};
  try { refreshSettingsControls(); } catch (e) {}

  const avatarBlock = `
      <div class="avatar-pick" id="avatar-pick">
        ${p.photoURL ? `<img id="avatar-preview" src="${esc(p.photoURL)}">` : `<div id="avatar-preview" class="pic big">${initial(p.name || p.phone || 'م')}</div>`}
        <button class="btn ghost small-btn" id="pick-photo" type="button">من الملفات</button>
        <button class="btn ghost small-btn" id="pick-camera" type="button">كاميرا</button>
        <input id="photo-input" type="file" accept="image/*" hidden>
        <input id="photo-camera" type="file" accept="image/*" capture="user" hidden>
      </div>`;

  const parts = {
    account: avatarBlock +
      `<label class="field"><span>الاسم</span><input id="prof-name-input" value="${(p.name || '').replace(/"/g, '&quot;')}"></label>
      <label class="field"><span>رقم الموبايل</span><input id="prof-phone" value="${prettyPhone(p.phone || '')}" inputmode="tel"></label>
      <label class="field"><span>اسم المستخدم</span><input id="prof-username" value="${(p.username || '').replace(/"/g, '&quot;')}" placeholder="حروف وأرقام بدون مسافات"></label>
      <label class="field"><span>نبذة</span><input id="prof-bio" maxlength="160" value="${(p.bio || '').replace(/"/g, '&quot;')}" placeholder="سطر عنك يظهر في بطاقتك"></label>
      <div class="prof-card" style="margin-top:12px">
        <div class="prof-row wide"><span>الإيميل</span><b>${breakable(auth.currentUser?.email || '—')}</b></div>
        <div class="prof-row wide"><span>المعرّف</span><b>@${String(me.uid).slice(0, 8).toLowerCase()}</b></div>
      </div>
      <button class="btn ghost" id="signout-btn" type="button" style="margin-top:12px">تسجيل الخروج</button>`,

    notifications: `
      <div class="field" id="push-status">
        <span>الإشعارات</span>
        <p class="muted small" id="push-status-text">بنتأكد…</p>
        <button class="btn" id="push-enable" type="button" hidden>فعّل</button>
      </div>
      <p class="muted small">الإشعارات بتوصلك حتى لو التطبيق مقفول. تقدر تظبط عدم الإزعاج من الإعدادات.</p>`,

    privacy: `
      <label class="field"><span>ظهوري في البحث</span>
        <select id="priv-visibility">
          <option value="all">الكل</option>
          <option value="chats">اللي كلّمتهم أنا</option>
          <option value="none">محدش</option>
        </select></label>
      <label class="field"><span>مين يقدر يبدأ محادثة معايا ويبعتلي</span>
        <select id="priv-allow">
          <option value="all">الكل</option>
          <option value="chats">اللي كلّمتهم أنا</option>
          <option value="none">محدش</option>
        </select></label>
      <label class="toggle-row"><input type="checkbox" id="prof-receipts" ${(p.readReceipts !== false) ? 'checked' : ''}> <span>علامة القراءة (✓✓) — لو قفلتها مش هتبين للطرف التاني</span></label>
      <div class="lock-row">
        <div><b>قفل التطبيق برقم سري</b><div class="muted small" id="lock-state">—</div></div>
        <button class="btn ghost small-btn" id="lock-set" type="button">تحديد</button>
      </div>
      <label class="field"><span>بيقفل التطبيق بكلمة السر بعد</span>
        <select id="lock-delay">
          <option value="0">فورًا — أول ما أخرج</option>
          <option value="60000">دقيقة</option>
          <option value="300000">5 دقايق</option>
          <option value="900000">15 دقيقة</option>
          <option value="1800000">30 دقيقة</option>
          <option value="-1">مبيقفلش لوحده</option>
        </select></label>
      <p class="muted small">«فورًا» يعني أول ما تخرج من التطبيق يطلب منك الرقم السري تاني.</p>`,

    chats: `
      <label class="field"><span>أرشفة تلقائية للمحادثات اللي ساكتة</span>
        <select id="auto-archive">
          <option value="0">مقفولة</option>
          <option value="7">بعد 7 أيام</option>
          <option value="30">بعد 30 يوم</option>
          <option value="90">بعد 3 شهور</option>
        </select></label>
      <p class="muted small">المحادثة اللي مفيش فيها كلام جديد بتتحول للأرشيف لوحدها. أول ما يجيلها رسالة بترجع للقايمة.</p>
      ${workHoursField()}
      <label class="toggle-row"><input type="checkbox" id="prof-autoreply" ${((p.autoReply || {}).on) ? 'checked' : ''}> <span>رد آلي لما أكون مش موجود</span></label>
      <label class="field"><span>نص الرد الآلي</span>
        <input id="prof-autoreply-text" value="${((p.autoReply || {}).text || 'مشغول دلوقتي، هرد عليك أول ما أفضى').replace(/"/g, '&quot;')}">
      </label>
      <p class="muted small">الرد الآلي بيتبعت تلقائيًا من حسابك مرة كل ساعة لكل محادثة، والتطبيق مفتوح بس. مقفول افتراضيًا.</p>
      <label class="toggle-row"><input type="checkbox" id="prof-data-saver" ${dataSaver ? 'checked' : ''}> <span>توفير البيانات — جودة أقل للصور والوسائط</span></label>`,

    appearance: `
      <label class="field"><span>الستايل</span><select id="ui-skin"><option value="dchat">D CHAT — أخضر (افتراضي)</option><option value="telegram">تيليجرام — أزرق</option><option value="whatsapp">واتساب — أخضر</option></select></label>
      <label class="field"><span>الوضع</span><select id="ui-theme"><option value="dark">ليلي</option><option value="light">نهاري</option><option value="amoled">AMOLED — أسود خالص</option><option value="system">زي النظام</option></select></label>
      <label class="field"><span>اللون</span><span class="color-row"><input id="ui-accent" type="color" aria-label="لون التطبيق"><button class="btn ghost small-btn" id="ui-accent-reset" type="button">الافتراضي</button></span></label>
      <label class="field"><span>حجم الخط</span><input id="ui-fs" type="range" min="13" max="20" step="1"></label>`,
  };

  window.__dcProfileSec = sec;
  openModal(PROFILE_SECTIONS[sec], `
    <div class="profile-edit">
      ${parts[sec]}
    </div>
  `, sec === 'account' ? 'حفظ' : 'حفظ', async () => {
    const val = (id) => { const e = document.getElementById(id); return e ? e.value : null; };
    const chk = (id) => { const e = document.getElementById(id); return e ? !!e.checked : null; };
    const patch = {};
    const name = val('prof-name-input');
    if (name !== null) {
      if (name.trim().length < 2) return toast('اكتب اسمك');
      patch.name = name.trim();
    }
    const phone = val('prof-phone');
    if (phone !== null) patch.phone = normPhone(phone);
    const uname = val('prof-username');
    if (uname !== null) {
      const u = uname.trim().replace(/^@/, '');
      if (u && !/^[A-Za-z0-9_.]{3,20}$/.test(u)) return toast('اسم المستخدم: ٣-٢٠ حرف إنجليزي أو رقم أو _');
      patch.username = u;
    }
    const bio = val('prof-bio');
    if (bio !== null) patch.bio = bio.trim().slice(0, 160);
    const vis = val('priv-visibility');
    if (vis !== null) patch.searchVisibility = vis;
    const allow = val('priv-allow');
    if (allow !== null) patch.allowFrom = allow;
    if (allow !== null) { try { await mirrorPolicy(allow); } catch (e) {} }
    const rec = chk('prof-receipts');
    if (rec !== null) patch.readReceipts = rec;
    const arOn = chk('prof-autoreply');
    const arText = val('prof-autoreply-text');
    if (arOn !== null || arText !== null) {
      patch.autoReply = {
        on: arOn !== null ? arOn : !!((p.autoReply || {}).on),
        text: String(arText !== null ? arText : ((p.autoReply || {}).text || '')).trim().slice(0, 300),
      };
    }
    const aa = val('auto-archive');
    if (aa !== null) patch.autoArchive = { days: Number(aa) || 0 };
    const wf = ($('#work-from') || {}).value, wt = ($('#work-to') || {}).value;
    if (wf !== undefined && wt !== undefined) {
      await workHoursSet(String(wf).trim(), String(wt).trim());
    }
    const ds = chk('prof-data-saver');
    if (ds !== null) {
      dataSaver = ds;
      try { localStorage.setItem('dataSaver', ds ? '1' : '0'); } catch (e) {}
      try { tgRenderSettings(); } catch (e) {}
    }
    const lock = val('lock-delay');
    if (lock !== null) {
      patch.lockDelay = Number(lock);
      if (window.NativeLock && window.NativeLock.setLockDelay) {
        try { window.NativeLock.setLockDelay(Number(lock)); } catch (e) {}
      }
    }
    if (!Object.keys(patch).length) { closeModal(); return; }
    try {
      await saveProfile(me.uid, patch);
      myProfile = Object.assign({}, myProfile, patch);
      if (patch.searchVisibility) {
        try { await setDoc(doc(db, 'users', me.uid), { visibility: patch.searchVisibility }, { merge: true }); } catch (e) {}
      }
      /* الاسم والصورة والظهور بس هما اللي في مستند الدليل — غير كده مفيش كتابة */
      if (patch.name !== undefined || patch.phone !== undefined || patch.photoURL !== undefined || patch.searchVisibility !== undefined) {
        /* الدالة معرّفة جوّه بلوك تاني — النداء المباشر كان بيرمي ReferenceError
           والكاتش بيبلعه، فمستند الدليل مكنش بيتكتب أصلًا بعد الحفظ. */
        try { await (window.__dcSyncDirectory ? window.__dcSyncDirectory() : null); } catch (e) {}
      }
      if (patch.phone && String(patch.phone).length >= 10) await reservePhone(patch.phone, me.uid);
      if (patch.name) { try { await updateProfile(auth.currentUser, { displayName: patch.name }); } catch (e) {} }
      renderChats();
      closeModal();
      toast('اتحفظ');
    } catch (e) {
      console.error('settings save', e);
      toast('ماحفظش — حاول تاني (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
    }
  });

  const pickPhoto = document.getElementById('pick-photo');
  const photoInput = document.getElementById('photo-input');
  const pickCamera = document.getElementById('pick-camera');
  const photoCamera = document.getElementById('photo-camera');
  if (pickPhoto && photoInput) pickPhoto.addEventListener('click', () => photoInput.click());
  if (pickCamera && photoCamera) pickCamera.addEventListener('click', () => photoCamera.click());
  const handlePhoto = async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    /* لازم نصفّر الخانة، وإلا اختيار نفس الصورة تاني مش بيعمل change */
    try { ev.target.value = ''; } catch (e) {}
    toast('بيرفع الصورة…');
    try {
      const url = await cropSquareData(f, 256);
      if (url.length > 400000) return toast('الصورة كبيرة، جرب صورة أصغر');
      await saveProfile(me.uid, { photoURL: url });
      const prev = document.getElementById('avatar-preview');
      const img = el('img'); img.id = 'avatar-preview'; img.src = url;
      if (prev) prev.replaceWith(img);
      toast('اتغيرت الصورة');
    } catch (e) { console.error(e); toast('مش قادر يرفع الصورة'); }
  };
  if (photoInput) photoInput.addEventListener('change', handlePhoto);
  if (photoCamera) photoCamera.addEventListener('change', handlePhoto);
  const signoutBtn = document.getElementById('signout-btn');
  if (signoutBtn) signoutBtn.addEventListener('click', async () => { closeModal(); await endCurrentDeviceSession(); });
}

function cropSquareData(file, size) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.7));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
    img.src = url;
  });
}

function cropSquare(file, size) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      c.toBlob((b) => b ? resolve(b) : reject(new Error('blob')), 'image/jpeg', 0.9);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
    img.src = url;
  });
}

/* ------------------------------------------------------------------ modal */
let modalOkHandler = null;
function openModal(title, html, okText, onOk) {
  delete $('#modal').dataset.surface;
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal-ok').textContent = okText || 'تمام';
  $('#modal-ok').disabled = false;
  { const cb = document.getElementById('modal-cancel'); if (cb) cb.textContent = 'إلغاء'; }
  modalOkHandler = onOk;
  $('#modal').hidden = false;
  if (window.__dcProfileSec) { $('#modal').dataset.surface = 'profile-' + window.__dcProfileSec; window.__dcProfileSec = ''; }
  const pst = $('#push-status-text');
  if (pst) {
    const tok = window.__fcmToken || (window.NativePush && window.NativePush.getToken ? window.NativePush.getToken() : '');
    const btn = $('#push-enable');
    if (tok) { pst.textContent = 'شغالة — المكالمات والرسايل بتوصلك حتى لو التطبيق مقفول.'; if (btn) btn.hidden = true; }
    else { pst.textContent = 'مقفولة — مش هتوصلك مكالمات ولا رسايل والتطبيق مقفول.'; if (btn) btn.hidden = false; }
    const tbtn = $('#push-test');
    if (tbtn && !tbtn.__wired) {
      tbtn.__wired = true;
      tbtn.addEventListener('click', async () => {
        toast('بنبعت إشعار تجريبي…');
        await pushTo([me.uid], { kind: 'message', title: 'دي شات', body: 'إشعار تجريبي — لو وصلت يبقى الطريق شغال' });
      });
    }
    if (btn && !btn.__wired) { btn.__wired = true; btn.addEventListener('click', async () => { await window.__setPushToken('', true); toast('جرّبنا تاني'); }); }
  }
  if ($('#priv-visibility')) $('#priv-visibility').value = (myProfile && myProfile.searchVisibility) || 'none';
  if ($('#auto-archive')) $('#auto-archive').value = String(((myProfile && myProfile.autoArchive) || {}).days || 0);
  if ($('#priv-allow')) $('#priv-allow').value = (myProfile && myProfile.allowFrom) || 'all';
  if ($('#lock-delay')) {
    let d = (myProfile && myProfile.lockDelay !== undefined) ? myProfile.lockDelay : null;
    if (d === null && window.NativeLock && window.NativeLock.getLockDelay) {
      try { d = window.NativeLock.getLockDelay(); } catch (e) {}
    }
    if (d !== null && d !== undefined) $('#lock-delay').value = String(d);
  }
}
function closeModal() { $('#modal').hidden = true; delete $('#modal').dataset.surface; modalOkHandler = null; }
$('#modal-cancel').addEventListener('click', closeModal);
$('#modal-ok').addEventListener('click', async () => {
  if (!modalOkHandler) return;
  const handler = modalOkHandler;
  try { await handler(); }
  catch (e) { try { toast('حصل خطأ — جرّب تاني'); } catch (x) {} }
});

/* ------------------------------------------------------------------ chat */
// ---- incremental message rendering -------------------------------------------------
// Rebuilding the whole list on every snapshot killed voice playback and jumped the scroll.
// Now each message is built once, cached by a signature of what it displays, and only the
// ones that actually changed are rebuilt; the rest keep their DOM, and their audio, alive.
const MSG_CACHE_MAX = 600;   // a long chat must not turn into an ever-growing map
const DAY_CACHE_MAX = 80;
let msgCache = new Map();   // id -> { sig, nodes }
let pendingMsgs = [];       // sent but not yet echoed back by Firestore
const dayCache = new Map(); // day label -> divider node

function msgSignature(id, m) {
  return JSON.stringify([
    id, m.type || 'text', m.text || '', m.deleted ? 1 : 0, m.editedAt || 0,
    m.reactions || null, m.secs || 0, m.audioId || '', m.file || null, m.once ? 1 : 0,
    m.ts && m.ts.seconds ? m.ts.seconds : 0, starredIds.has(id) ? 1 : 0,
    /* أصوات الاستفتاء جزء من اللي الرسالة بتعرضه: من غير كده الكاش بيرجّع نفس العناصر
       فالأصوات بتتحفظ ومابتبانش */
    (chatMeta && chatMeta.polls && chatMeta.polls[id]) || null,
    pollLocal[id] || null,
  ]);
}

// Voice, file, location and drive bubbles used to return early, before any of the shared
// wiring — so tapping them did nothing: no delete, no forward, no reply, no ticks.
const senderCache = new Map();
function senderName(uid) {
  if (!uid) return '';
  if (senderCache.has(uid)) return senderCache.get(uid);
  senderCache.set(uid, '');
  loadProfile(uid).then((p) => {
    const n = p.name || prettyPhone(p.phone) || 'عضو';
    senderCache.set(uid, n);
    document.querySelectorAll('.sender[data-uid="' + uid + '"]').forEach((elx) => { elx.textContent = n; });
  }).catch(() => {});
  return 'عضو';
}

function tgHasContent(m) {
  if (m.deleted) return true;
  if (m.text && String(m.text).trim()) return true;
  if (m.url) return true;
  if (m.audio || m.media || m.location) return true;
  if (m.type && ['image','video','audio','file','location','sticker','gif','contact'].indexOf(m.type) >= 0 && m.url) return true;
  if (m.type === 'album' && Array.isArray(m.album) && m.album.length) return true;
  if (m.type === 'sticker' && m.sticker) return true;
  if (m.type === 'outing' && m.outing) return true;
  return false;
}
const fxDone = new Set();
function wireBubble(node, d, m) {
  const mine = m.from === me.uid;
  try {
    const ms = m.ts && m.ts.toMillis ? m.ts.toMillis() : 0;
    if (mine && !m.deleted && ms && Date.now() - ms < 8000 && !fxDone.has(d.id)) {
      fxDone.add(d.id);
      setTimeout(() => { try { messageFx(m.text); } catch (e) {} }, 120);
    }
  } catch (e) {}
  if (activeChat && activeChat.isGroup && !mine) {
    const lbl = el('div', 'sender', senderName(m.from));
    lbl.dataset.uid = m.from || '';
    node.insertBefore(lbl, node.firstChild);
  }
  node.dataset.mid = d.id;
  if (m.alt) { const im = node.querySelector('img'); if (im) im.alt = m.alt; }
  if (!mine && m.from && restrictOn(m.from)) node.classList.add('restricted');
  if (mine && !m.deleted) {
    const tick = el('span', 'tick', '');
    tick.dataset.ts = String(m.ts && m.ts.toMillis ? m.ts.toMillis() : 0);
    node.appendChild(tick);
  }
  const reacts = m.reactions || {};
  const keys = Object.keys(reacts).filter((k) => (reacts[k] || []).length);
  if (keys.length) {
    const row = el('div', 'reactions');
    keys.forEach((k) => row.appendChild(el('span', null, k + ' ' + reacts[k].length)));
    node.appendChild(row);
  }
  if (!m.deleted) {
    /* القائمة بتفتح بالضغط المطوّل (٤٨٠ms) زي أي تطبيق شات — الضغط العادي مابيعملش حاجة */
    let lpTimer = null, lpFired = false, sx = 0, sy = 0;
    const lpCancel = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
    node.addEventListener('pointerdown', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('button, a, video, audio, input, textarea, select')) return;
      sx = ev.clientX; sy = ev.clientY; lpFired = false; lpCancel();
      lpTimer = setTimeout(() => { lpFired = true; lpTimer = null; try { messageActions(d, m); } catch (e) { try { window.__dchatLog('err', 'msgActions: ' + ((e && e.message) || e)); } catch (_) {} } }, 480);
    });
    node.addEventListener('pointermove', (ev) => { if (Math.abs(ev.clientX - sx) > 10 || Math.abs(ev.clientY - sy) > 10) lpCancel(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => node.addEventListener(t, lpCancel));
    node.addEventListener('contextmenu', (ev) => { ev.preventDefault(); try { messageActions(d, m); } catch (e) { try { window.__dchatLog('err', 'msgActions: ' + ((e && e.message) || e)); } catch (_) {} } });
    node.addEventListener('click', (ev) => {
      const sp = ev && ev.target && ev.target.closest ? ev.target.closest('.spoiler') : null;
      if (sp) { ev.stopPropagation(); sp.classList.toggle('on'); return; }
      if (ev && ev.target && ev.target.closest && ev.target.closest('button, a, video, audio, input, textarea, select')) return;
      if (selectMode) return toggleSelected(node, d.id);
      if (lpFired) { lpFired = false; return; }
      /* ضغطة عادية: مفيش قائمة */
    });
  }
  return node;
}
function deletedBubble(m) {
  const b = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them') + ' deleted', 'تم حذف الرسالة');
  b.appendChild(el('span', 't', fmtTime(m.ts)));
  return b;
}

/* ---------- link previews and in-place translation (both opt-in, both cached) ---------- */
const LINK_TTL = 7 * 86400000;

/* Only a real public http(s) address gets fetched: no localhost, no private ranges, no .local. */
function firstUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  if (!m) return '';
  const raw = m[0].replace(/[)\]}.,;:!?]+$/, '');
  try {
    const p = new URL(raw);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
    const h = p.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return '';
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return '';
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return '';
    if (/^[0-9.]+$/.test(h) && h.split('.').some((x) => Number(x) > 255)) return '';
    return p.toString();
  } catch (e) { return ''; }
}
function linkCacheGet(url) {
  try { const o = JSON.parse(localStorage.getItem('lp:' + url) || 'null'); return (o && Date.now() - o.at < LINK_TTL) ? o : null; } catch (e) { return null; }
}
function linkCacheSet(url, o) { try { localStorage.setItem('lp:' + url, JSON.stringify({ title: o.title, desc: o.desc, image: o.image, at: Date.now() })); } catch (e) {} }

/* Four seconds, then give up: the message is already sent, a preview is never worth a hang. */
async function fillLinkCard(card, url) {
  const host0 = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
  const paintMini = () => {
    if (!card) return;
    card.innerHTML = '';
    card.classList.remove('on');
    card.classList.add('mini');
    const row = el('a', 'lc-mini');
    row.href = url; row.target = '_blank'; row.rel = 'noopener';
    const ic = el('span', 'lc-fav');
    const im = document.createElement('img');
    im.alt = ''; im.loading = 'lazy';
    im.src = 'https://www.google.com/s2/favicons?sz=64&domain=' + encodeURIComponent(host0);
    im.onerror = () => { im.remove(); ic.textContent = (host0[0] || '?').toUpperCase(); };
    ic.appendChild(im);
    row.appendChild(ic);
    row.appendChild(el('span', 'lc-host', host0 || url));
    const riskMini = linkWarnOn() ? linkRisk(url) : '';
    if (riskMini) {
      row.appendChild(el('span', 'lc-risk', '⚠️ مشبوه'));
      row.style.borderColor = '#e5484d';
      row.title = riskMini;
      row.addEventListener('click', (ev) => { ev.preventDefault(); warnRiskLink(url, riskMini); });
    }
    row.appendChild(el('span', 'lc-arrow', '›'));
    card.appendChild(row);
  };
  const paint = (o) => {
    if (!card || !o) return;
    card.innerHTML = '';
    card.classList.remove('mini');
    if (o.image) {
      const im = document.createElement('img');
      im.src = o.image; im.alt = ''; im.loading = 'lazy';
      im.onerror = () => im.remove();
      card.appendChild(im);
    }
    const box = el('div', 'lc-txt');
    if (o.title) box.appendChild(el('div', 'lc-title', String(o.title).slice(0, 120)));
    if (o.desc) box.appendChild(el('div', 'lc-desc', String(o.desc).slice(0, 180)));
    try { box.appendChild(el('div', 'lc-host', new URL(url).hostname.replace(/^www\./, ''))); } catch (e) {}
    const riskBig = linkWarnOn() ? linkRisk(url) : '';
    if (riskBig) {
      const tag = el('div', 'lc-risk', '⚠️ رابط مشبوه — ' + riskBig);
      tag.style.color = '#ff8b8f';
      tag.style.fontSize = '12px';
      box.appendChild(tag);
      card.addEventListener('click', (ev) => { ev.preventDefault(); warnRiskLink(url, riskBig); });
    }
    card.appendChild(box);
    card.classList.add('on');
  };
  const hit = linkCacheGet(url);
  if (hit) return paint(hit);
  if (dataSaver) { try { paintMini(); } catch (e) {} return; }   // data saver: compact row only, no network call
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    let r;
    try { r = await fetch('https://api.microlink.io/?url=' + encodeURIComponent(url), { signal: ctl.signal }); }
    finally { clearTimeout(timer); }
    const j = await r.json();
    const d = (j && j.data) || {};
    const img = d.image ? (typeof d.image === 'string' ? d.image : (d.image.url || '')) : '';
    const o = { title: d.title || '', desc: d.description || '', image: img || '' };
    if (o.title || o.desc) { linkCacheSet(url, o); paint(o); }
  } catch (e) { /* no metadata: the card keeps the domain instead of an empty box */ }
  // a compact row first (favicon + domain + arrow); the big card replaces it only with real metadata
  try { paintMini(); } catch (e) {}
}

/* Translation is a button, not an automatic pass: nothing leaves the device until it is pressed,
   and the answer is cached so the same message is never sent twice. */
function trKey(text) {
  const s = String(text || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return 'tr:' + Math.abs(h) + ':' + s.length;
}
function cachedTranslation(text) { try { return localStorage.getItem(trKey(text)) || ''; } catch (e) { return ''; } }
async function translateText(text) {
  const hit = cachedTranslation(text);
  if (hit) return hit;
  const src = String(text).slice(0, 1200);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    /* الأول جوجل (مابيسمحش دايمًا بطلب من المتصفح)، وبعده MyMemory كبديل مجاني */
    try {
      const u = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=' + encodeURIComponent(src);
      const r = await fetch(u, { signal: ctl.signal });
      const j = await r.json();
      const out = (j && j[0] && j[0].map) ? j[0].map((x) => (x && x[0]) || '').join('') : '';
      if (out) { try { localStorage.setItem(trKey(text), out); } catch (e) {} return out; }
    } catch (e) { /* نكمل على البديل */ }
    const pair = /[a-zA-Z]/.test(src) ? 'en|ar' : 'ar|en';
    const u2 = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(src.slice(0, 480)) + '&langpair=' + encodeURIComponent(pair);
    const r2 = await fetch(u2, { signal: ctl.signal });
    const j2 = await r2.json();
    const out2 = (j2 && j2.responseData && j2.responseData.translatedText) || '';
    if (out2) { try { localStorage.setItem(trKey(text), out2); } catch (e) {} }
    return out2;
  } catch (e) { return ''; }
  finally { clearTimeout(timer); }
}
window.__dcTranslate = (t) => translateText(t);
async function translateBubble(bubble, m, btn) {
  btn.disabled = true;
  const was = btn.textContent;
  btn.textContent = '…';
  try {
    const out = await translateText(m.text);
    if (!out) { btn.disabled = false; btn.textContent = was; return toast('الترجمة ماحصلتش'); }
    btn.remove();
    bubble.appendChild(el('div', 'tr-text', out));
  } catch (e) {
    btn.disabled = false; btn.textContent = was;
    toast('الترجمة ماحصلتش');
  }
}

function buildMessageNodes(d, m) {
  const out = [];
    /* إشعار دخول عضو جديد: سطر في نص المحادثة، مش فقاعة */
    if (m.type === 'system' && !m.deleted) {
      const line = el('div', 'sys-line', String(m.text || '').slice(0, 140));
      line.dataset.mid = d.id;
      out.push(line);
      return out;
    }
    if (m.type === 'audio') {
      const bub = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'));
      const au = el('audio');
      au.controls = true; au.src = m.url; au.style.maxWidth = '220px';
      au.setAttribute('aria-label', 'رسالة صوتية' + (m.from === me.uid ? ' بعتها' : ' واردة'));
      bub.appendChild(au);
      bub.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(wireBubble(bub, d, m));
      return out;
    }
    if (m.type === 'location') {
      const lb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      lb.appendChild(el('div', null, '📍 موقعي'));
      const a = el('a', 'loc-link', 'افتح على الخريطة');
      const href = mapsLink(m.lat, m.lon);
      if (!href) {
        a.textContent = 'الموقع مش متاح';
        a.style.opacity = '.6';
      } else {
        a.href = href;
        a.target = '_blank'; a.rel = 'noopener';
        a.setAttribute('dir', 'ltr');
      }
      a.style.cssText = 'display:inline-block;margin-top:6px;color:#0b1220;background:#38bdf8;padding:6px 10px;border-radius:10px;text-decoration:none;font-size:13px';
      lb.appendChild(a);
      lb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(lb, d, m));
      return out;
    }
    if (m.type === 'voice' && (m.audio || m.audioId)) {
      const vb = el('div', 'msg voice-msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      vb.appendChild(voiceBubble(m, d.id));
      vb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(vb, d, m));
      return out;
    }
    if (m.type === 'poll' && m.poll) {
      const pb = el('div', 'msg poll-msg ' + (m.from === me.uid ? 'me' : 'them'));
      const qEl = el('div', 'poll-q', String(m.poll.q || 'استفتاء'));
      qEl.setAttribute('dir', 'auto');
      pb.appendChild(qEl);
      const opts = Array.isArray(m.poll.opts) ? m.poll.opts : [];
      const serverVotes = (chatMeta && chatMeta.polls && chatMeta.polls[d.id]) || {};
      const votesMap = { ...serverVotes, ...(pollLocal[d.id] || {}) };
      const counts = opts.map((_, i) => Object.keys(votesMap).filter((u) => votesMap[u] !== null && votesMap[u] !== undefined && votesMap[u] !== '' && Number(votesMap[u]) === i).length);
      const total = counts.reduce((a, b) => a + b, 0);
      const myVote = votesMap[me.uid] === undefined || votesMap[me.uid] === null ? -1 : Number(votesMap[me.uid]);
      opts.forEach((o, i) => {
        const votes = { length: counts[i] };
        const mine = myVote === i;
        const row = el('button', 'poll-opt' + (mine ? ' mine' : ''));
        row.type = 'button';
        const pct = total ? Math.round((votes.length / total) * 100) : 0;
        /* خيارات الاستفتاء كانت بتتبني بـ innerHTML + esc؛ بتتبني دلوقتي بعناصر ونص خام،
           فمفيش أي احتمال إن نص المستخدم يتحوّل لـ HTML مهما كان اللي مكتوب. */
        const barEl = el('span', 'poll-bar', '');
        barEl.style.width = pct + '%';
        const txtEl = el('span', 'poll-txt', String(o.t || ''));
        txtEl.setAttribute('dir', 'auto');
        const numEl = el('span', 'poll-num', String(votes.length) + ' · ' + pct + '%');
        row.appendChild(barEl); row.appendChild(txtEl); row.appendChild(numEl);
        row.setAttribute('aria-pressed', mine ? 'true' : 'false');
        row.setAttribute('aria-label', 'اختيار: ' + String(o.t || '') + ' — ' + votes.length + ' صوت، ' + pct + '%' + (mine ? ' — اختيارك' : ''));
        row.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          if (!activeChat) return;
          const next = mine ? null : i;
          try {
            pollLocal[d.id] = { ...(pollLocal[d.id] || {}), [me.uid]: next };
            rerenderMessages();
            await setDoc(doc(db, 'chats', activeChat.id), { polls: { [d.id]: { [me.uid]: next } } }, { merge: true });
          } catch (e) { toast('التصويت ماحصلش'); }
        }, true);   // capture: the bubble's own click handler would otherwise open the menu first
        pb.appendChild(row);
      });
      pb.appendChild(el('div', 'poll-total', total ? total + ' صوت' : 'مفيش أصوات لسه — اضغط اختيارك'));
      pb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(pb, d, m));
      return out;
    }
    if (m.type === 'contact' && m.contact) {
      const cb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      const card = el('div', 'contact-card', '');
      card.appendChild(el('div', 'cc-ava', initial(m.contact.name || '؟')));
      const info = el('div', 'cc-info', '');
      info.appendChild(el('b', null, m.contact.name || 'جهة اتصال'));
      if (m.contact.phone) info.appendChild(el('span', 'cc-phone', prettyPhone(m.contact.phone)));
      card.appendChild(info);
      if (m.contact.uid && m.contact.uid !== me.uid) {
        const open = el('button', 'btn ghost cc-open', 'افتح المحادثة');
        open.type = 'button';
        open.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          const id2 = [me.uid, m.contact.uid].sort().join('_');
          await setDoc(doc(db, 'chats', id2), { members: [me.uid, m.contact.uid].sort(), hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
          openChat(id2, m.contact.uid, m.contact.name || '');
        });
        card.appendChild(open);
      }
      cb.appendChild(card);
      cb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(cb, d, m));
      return out;
    }
    if (m.type === 'file' && m.file) {
      const fb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      /* d.id لازم يوصل للفقاعة: من غيره مفتاح «اتفتحت» بيبقى '' لكل الرسايل،
         فأول فتحة بتقفل كل رسايل «تُفتح مرة واحدة» في المحادثة. */
      fb.appendChild(inlineFileBubble(Object.assign({}, m, { id: d.id })));
      const capTxt = (m.text && m.file && m.text !== m.file.name) ? String(m.text) : '';
      if (capTxt) fb.appendChild(el('div', 'file-caption', capTxt));
      fb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(fb, d, m));
      return out;
    }
    if (m.type === 'outing' && m.outing) {
      const ob = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      ob.appendChild(outingBubble({ ...m, id: d.id }));
      ob.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(ob, d, m));
      return out;
    }
    if (m.type === 'sticker' && m.sticker) {
      const sb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them') + ' stk-msg', '');
      sb.appendChild(stickerBubble(m));
      sb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(sb, d, m));
      return out;
    }
    if (m.type === 'album' && Array.isArray(m.album) && m.album.length) {
      const ab = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      ab.appendChild(albumBubble(m));
      ab.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(ab, d, m));
      return out;
    }
    if (m.type === 'drive') {
      const bubble = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      bubble.appendChild(driveBubble(m));
      bubble.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(bubble, d, m));
      return out;
    }
    const mine = m.from === me.uid;
    const bubble = el('div', 'msg ' + (mine ? 'me' : 'them') + (m.deleted ? ' deleted' : ''));
    if (m.replyTo && !m.deleted) {
      const qt = el('div', 'quoted', (m.replyTo.quote ? '«' + m.replyTo.quote + '»' : (m.replyTo.text || '')).slice(0, 90));
      qt.style.cursor = 'pointer';
      qt.addEventListener('click', (ev) => { ev.stopPropagation(); jumpToMessage(m.replyTo.id); });
      bubble.appendChild(qt);
    }
    if (m.forwarded && !m.deleted) {
      /* «محوّلة كتير» لما سلسلة التحويل توصل ٣ — العلامة العادية قبل كده */
      const _fc = Number(m.fwdCount) || 1;
      bubble.appendChild(el('span', 'edited', _fc >= 3 ? '↪︎ محوّلة كتير' : '↪︎ محوّلة'));
    }
    if (m.deleted) bubble.appendChild(document.createTextNode('تم حذف الرسالة'));
    else {
      let _txt = String(m.text || '');
      /* فلتر الكلمات: تغطية الكلمة أو إخفاء الرسالة كلها */
      const _wf = wfHit(_txt);
      if (_wf) {
        if (wordFilter.mode === 'hide') _txt = '🚫 رسالة فيها كلمة ممنوعة عندك';
        else _txt = wfMask(_txt);
      }
      const _long = _txt.length > 400 || _txt.split('\n').length > 8;
      if (_long) {
        const wrap = el('div', 'msg-body msg-txt clamp');
        wrap.setAttribute('dir', 'auto');
        wrap.appendChild(richFragment(_txt, m.mentions));
        bubble.appendChild(wrap);
        const more = el('button', 'more-btn', 'اقرأ المزيد');
        more.type = 'button';
        more.addEventListener('click', (ev) => {
          ev.stopPropagation(); ev.preventDefault();
          const stillClamped = wrap.classList.toggle('clamp');
          more.textContent = stillClamped ? 'اقرأ المزيد' : 'اقرأ أقل';
        });
        bubble.appendChild(more);
      } else {
        /* عربي + إنجليزي في نفس الرسالة: الاتجاه بيتحدد من أول حرف قوي، والمحاذاة بتبدأ من ناحية النص */
        const tw = el('div', 'msg-body msg-txt');
        tw.setAttribute('dir', 'auto');
        tw.appendChild(richFragment(_txt, m.mentions));
        bubble.appendChild(tw);
      }
    }
    if (m.editedAt && !m.deleted) bubble.appendChild(el('span', 'edited', 'معدلة'));
    if (starredIds.has(d.id)) bubble.appendChild(el('span', 'starred', '★'));
    if (!m.deleted && m.text) {
      const url = firstUrl(m.text);
      if (url) {
        const card = el('div', 'link-card');
        bubble.appendChild(card);
        fillLinkCard(card, url);
      }
      const cached = cachedTranslation(m.text);
      if (cached) {
        bubble.appendChild(el('div', 'tr-text', cached));
      } else {
        const tr = el('button', 'tr-btn', 'ترجمة');
        tr.type = 'button';
        tr.addEventListener('click', (ev) => { ev.stopPropagation(); translateBubble(bubble, m, tr); });
        bubble.appendChild(tr);
      }
    }
    bubble.appendChild(el('span', 't', fmtTime(m.ts)));
    out.push(wireBubble(bubble, d, m));
  return out;
}

function reconcileList(box, desired) {
  const cur = Array.prototype.slice.call(box.children);
  cur.forEach((n) => { if (desired.indexOf(n) === -1) n.remove(); });
  desired.forEach((n, i) => {
    if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null);
  });
}

function renderMessageList(snap) {
  const box = $('#messages');
  const nearBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 140;
  const before = box.children.length;
  const desired = [];
  const keep = new Set();
  const peerBlockedNow = (activeChat && activeChat.peerUid && blockEntry(activeChat.peerUid)) ? activeChat.peerUid : '';
  let lastDay = '';
  snap.forEach((d) => {
    const m = d.data();
    if (m.type === 'board') return;   // إعلانات اللوحة مش رسايل في الشات
    if (m.expiresAt && m.expiresAt < Date.now()) return;
    if (hiddenMsgs.has(d.id)) return;   // removed for me only
    if (peerBlockedNow && m.from === peerBlockedNow) return;   // رسايل المحظور مش بتظهر
    if (chatSearch && !m.deleted && !String(m.text || '').toLowerCase().includes(chatSearch)) return;
    if (chatSearchFrom || chatSearchTo) {
      const _ms = msgMsOf(m);
      if (chatSearchFrom && _ms && _ms < chatSearchFrom) return;
      if (chatSearchTo && _ms && _ms > chatSearchTo) return;
    }
    if (chatSearchPeer) {
      const mine = m.from === myUid;
      if (chatSearchPeer === 'me' ? !mine : m.from !== chatSearchPeer) return;
    }
    if (chatSearchKind) {
      const k = chatSearchKind;
      const isImg = !!(m.img || m.image || m.photo || m.mediaType === 'image' || m.type === 'image');
      const isAud = !!(m.audio || m.voice || m.mediaType === 'audio' || m.type === 'voice');
      const isFil = !!(m.file || m.fileName || m.fileUrl || m.type === 'file');
      const isLnk = /https?:\/\//i.test(String(m.text || ''));
      if ((k === 'img' && !isImg) || (k === 'audio' && !isAud) || (k === 'file' && !isFil) || (k === 'link' && !isLnk)) return;
    }
    const day = fmtDay(m.ts);
    if (day && day !== lastDay) {
      let dn = dayCache.get(day);
      if (!dn) { dn = el('div', 'day', day); dayCache.set(day, dn); }
      desired.push(dn); lastDay = day;
    }
    const _hl = ((((chatMeta || {}).highlights || {})[d.id] || {})[me.uid]) || '';
    const sig = msgSignature(d.id, m) + '|hl:' + _hl;
    let entry = msgCache.get(d.id);
    if (!entry || entry.sig !== sig) {
      entry = { sig, nodes: buildMessageNodes(d, m) };
      msgCache.set(d.id, entry);
    }
    if (_hl && entry.nodes && entry.nodes[0] && entry.nodes[0].classList && entry.nodes[0].classList.contains('msg')) {
      entry.nodes[0].style.background = _hl;
      entry.nodes[0].style.color = '#10151c';
    }
    const _tsMs = m.ts && m.ts.toMillis ? m.ts.toMillis() : 0;
    entry.nodes.forEach((n) => { if (n.dataset) n.dataset.ts = String(_tsMs); desired.push(n); });
    try {
      const _cid2 = (activeChat && activeChat.id) || '';
      const _mt2 = _cid2 ? msgTagGet(_cid2, d.id) : '';
      const _host = entry.nodes && entry.nodes[0];
      if (_host && _host.classList && _host.classList.contains('msg')) {
        let chip = _host.querySelector('.mtag');
        if (_mt2) {
          if (!chip) { chip = el('span', 'mtag'); _host.appendChild(chip); }
          if (chip.textContent !== _mt2) chip.textContent = _mt2;
        } else if (chip) chip.remove();
      }
    } catch (e) {}
    keep.add(d.id);
    if (m.from === me.uid && m.text) {
      /* التأكيد الحقيقي = snapshot من السيرفر. الإيكو المحلي (hasPendingWrites) مش تأكيد */
      const _acked = !(d.metadata && d.metadata.hasPendingWrites);
      const i = _acked ? pendingMsgs.findIndex((p) => p && !p.matched && p.text === m.text) : -1;
      if (i >= 0) {
        const done = pendingMsgs[i];
        done.matched = true;
        pendingMsgs.splice(i, 1);
        try { outboxRemove(done.localId); } catch (e) {}
      }
    }
  });
  // what you just sent appears immediately, with a clock, until the server echoes it back
  const _offlineNow = (typeof navigator !== 'undefined' && navigator.onLine === false);
  let _failedNow = 0;
  pendingMsgs.forEach((pm) => {
    if (pm && pm.state === 'failed') _failedNow++;
    desired.push(pendingNode(pm, _offlineNow));
  });
  if (_failedNow >= 2) desired.push(retryAllNode(_failedNow));
  Array.from(msgCache.keys()).forEach((id) => { if (!keep.has(id)) msgCache.delete(id); });
  // سقف صريح: الرسايل القديمة اللي خرجت من الشاشة مالهاش لازمة، والخرايط مالهاش تتضخم
  while (msgCache.size > MSG_CACHE_MAX) { const first = msgCache.keys().next().value; if (first === undefined) break; msgCache.delete(first); }
  if (dayCache.size > DAY_CACHE_MAX) {
    const usedDays = new Set(desired.filter((n) => n && n.classList && n.classList.contains('day')).map((n) => n.textContent));
    Array.from(dayCache.keys()).forEach((k) => { if (!usedDays.has(k) && dayCache.size > DAY_CACHE_MAX) dayCache.delete(k); });
  }
  while (pendingMsgs.length > 40) pendingMsgs.shift();
  /* المعلّقة مابنمسحهاش بالوقت: رسالة لسه في الطابور لازم تفضل ظاهرة. الفاشلة القديمة بس */
  const staleFailed = Date.now() - 10 * 60000;
  for (let i = pendingMsgs.length - 1; i >= 0; i--) {
    const pm2 = pendingMsgs[i];
    if (pm2 && pm2.state === 'failed' && pm2.tsLocal && pm2.tsLocal < staleFailed) pendingMsgs.splice(i, 1);
  }
  if (lastMessagesSnap && lastMessagesSnap.docs && lastMessagesSnap.docs.length >= msgPage) {
    let older = document.getElementById('load-older');
    if (!older) {
      older = el('button', 'btn ghost', 'تحميل الرسايل الأقدم');
      older.id = 'load-older';
      older.type = 'button';
      older.style.margin = '8px auto';
      older.addEventListener('click', () => { older.textContent = 'بنحمّل…'; older.disabled = true; loadOlderMessages(); });
    }
    desired.unshift(older);
  }
  reconcileList(box, desired);
  try { paintUnreadJump(); } catch (e) {}
  /* شريط الحظر بيتحدّث مع كل رسم: البروفايل ممكن يوصل بعد فتح المحادثة */
  try { paintBlockBar(); lockComposerForBlock(); } catch (e) {}
  if (desired.length !== before || nearBottom) box.scrollTop = box.scrollHeight;
  renderTicks();
  markChatRead();
  /* الزرار مابيتشالش مع أول رسم: المحادثة بتفتح على الآخر أصلًا، فلو مسحناه هنا
     كان بيختفي قبل ما حد يشوفه. بيتشال لما المستخدم ينزل لتحت بنفسه. */
  scheduleVanish();
}

function resetMessageCache() { msgCache.clear(); dayCache.clear(); pendingMsgs.length = 0; }
/* أرقام حقيقية من الذاكرة نفسها، عشان أي حد يقدر يتأكد إن السقف شغال */
window.__cacheSizes = () => ({ msg: msgCache.size, day: dayCache.size, pending: pendingMsgs.length, maxMsg: MSG_CACHE_MAX, maxDay: DAY_CACHE_MAX });

/* ---------- multi-select ---------- */
let selectMode = false;
const selectedIds = new Set();
function updateSelectBar() {
  const c = document.getElementById('select-count');
  if (c) c.textContent = selectedIds.size ? String(selectedIds.size) + ' محدد' : 'اختار رسايل';
}
function tgEnterSelect(id) {
  setSelectMode(true);
  if (!id) return;
  const node = document.querySelector('#messages .msg[data-mid="' + String(id).replace(/"/g, '') + '"]');
  if (node) toggleSelected(node, id);
  const bar = document.getElementById('select-bar');
  if (bar) bar.scrollIntoView({ block: 'nearest' });
}
window.tgEnterSelect = tgEnterSelect;
/* تحديد الكل — بيحدد كل الرسايل المحمّلة، وضغطة تانية بتلغي */
(function wireSelectAll() {
  const b = document.getElementById('sel-all');
  if (!b) return;
  b.addEventListener('click', () => {
    const nodes = Array.prototype.slice.call(document.querySelectorAll('#messages .msg[data-mid]'));
    if (!nodes.length) return toast('مفيش رسايل');
    const all = nodes.every((n) => selectedIds.has(n.dataset.mid));
    nodes.forEach((n) => {
      if (all) { selectedIds.delete(n.dataset.mid); n.classList.remove('selected'); }
      else { selectedIds.add(n.dataset.mid); n.classList.add('selected'); }
    });
    updateSelectBar();
    toast(all ? 'اتلغى التحديد' : 'اتحدد ' + selectedIds.size + ' رسالة');
  });
})();

function setSelectMode(on) {
  selectMode = !!on;
  const bar = document.getElementById('select-bar');
  if (bar) bar.hidden = !selectMode;
  if (!selectMode) {
    selectedIds.clear();
    document.querySelectorAll('.msg.selected').forEach((n) => n.classList.remove('selected'));
  }
  updateSelectBar();
}
function toggleSelected(node, id) {
  if (selectedIds.has(id)) { selectedIds.delete(id); node.classList.remove('selected'); }
  else { selectedIds.add(id); node.classList.add('selected'); }
  updateSelectBar();
}
/* Selection order is not reading order: walk the conversation, not the tap sequence. */
function selectedDocs() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || [];
  return docs.filter((d) => selectedIds.has(d.id));
}
function selectedTexts() {
  return selectedDocs().map((d) => String(d.data().text || '').slice(0, 1000)).filter(Boolean);
}
async function forwardTexts(texts, counts) {
  const others = (allChats || []).filter((c) => c.id !== (activeChat && activeChat.id));
  if (!others.length) return toast('مفيش محادثة تانية تحوّل عليها');
  if (!texts.length) return toast('مفيش نص يتحوّل');
  const lines = [];
  for (const c of others.slice(0, 25)) {
    /* القناة اللي عضوها الوحيد أنا مش «رسالة لنفسك» — لازم تتعرض كقناة */
    const solo = !c.channel && (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
    const isGroup = !!(c.type === 'group' || c.channel || (c.members || []).length > 2);
    let label = '';
    /* ممكن يكون فيه أكتر من محادثة «أنا لوحدي» (محادثات تجربة/قديمة) — لازم يتفرّقوا */
    if (solo) label = 'رسالة لنفسك' + (String(c.lastMessage || '').trim() ? (' · ' + String(c.lastMessage).slice(0, 22)) : '');
    else if (isGroup) {
      /* الجروب بيتسمى باسمه هو، مش باسم عضو فيه */
      let nm = String(c.name || c.title || '').trim();
      if (!nm) {
        const names = [];
        for (const u of (c.members || []).slice(0, 3)) {
          const p2 = await loadProfile(u).catch(() => null);
          if (p2 && p2.name) names.push(p2.name);
        }
        nm = names.join('، ') || 'جروب';
      }
      label = (c.channel ? '📢 قناة · ' : '👥 جروب · ') + nm;
    } else {
      const peer = (c.members || []).find((u) => u !== me.uid);
      const pr = peer ? await loadProfile(peer).catch(() => null) : null;
      label = c.title || (pr && pr.name) || prettyPhone(pr && pr.phone);
    }
    lines.push(`<button class="btn ghost fw-item" data-id="${c.id}" type="button" style="margin-top:6px">${esc(label)}</button>`);
  }
  openModal('تحويل إلى', lines.join(''), 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.fw-item').forEach((b) => b.addEventListener('click', async () => {
    const cid = b.dataset.id;
    const target = (allChats || []).find((c) => c.id === cid);
    const solo = target && (target.members || []).length === 1;
    const peer = solo ? me.uid : ((target && target.members) || []).find((u) => u !== me.uid);
    closeModal();
    try {
      /* الرسايل كلها في دفعة واحدة بدل await لكل واحدة */
      const batch = writeBatch(db);
      for (let i = 0; i < texts.length; i++) {
        batch.set(doc(collection(db, 'chats', cid, 'messages')), { from: me.uid, type: 'text', forwarded: true, fwdCount: (Number((counts || [])[i]) || 0) + 1, text: texts[i], ts: serverTimestamp() });
      }
      await batch.commit();
      if (peer) await touchChat(cid, peer, { lastMessage: '↪︎ ' + texts[0].slice(0, 60), unread: { [peer]: increment(1) } });
      toast('اتحوّلت');
      setSelectMode(false);
    } catch (e) { console.error('forward', e); toast('التحويل ماحصلش'); }
  }));
}

// tapping the quoted line jumps to the message it answers
async function jumpToMessage(id, cid) {
  let entry = msgCache.get(id);
  if (!entry || !entry.nodes.length) {
    /* لو جاي من نتيجة بحث في محادثة معيّنة، ما نحمّلش صفحات من محادثة تانية:
       استنى لحد ما المحادثة المطلوبة هي المفتوحة (openChat ممكن يكون لسه بيتحمّل). */
    if (cid) {
      for (let w = 0; w < 24; w++) {
        if (activeChat && activeChat.id === cid) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!activeChat || activeChat.id !== cid) {
        return toast('المحادثة لسه بتفتح — جرّب تدوس على النتيجة تاني');
      }
    }
    /* الرسالة مش في النافذة المحمّلة — نتيجة بحث في رسالة قديمة مثلاً.
       بنحمّل صفحات أقدم (بحد أقصى صفحتين) لحد ما نلاقيها، بدل ما نقول «مش محمّلة» وخلاص. */
    for (let i = 0; i < 2 && activeChat; i++) {
      const before = ((lastMessagesSnap && lastMessagesSnap.docs) || []).length;
      try { await loadOlderMessages(); } catch (e) { break; }
      entry = msgCache.get(id);
      if (entry && entry.nodes.length) break;
      const after = ((lastMessagesSnap && lastMessagesSnap.docs) || []).length;
      if (after <= before) break;   /* مفيش أقدم */
    }
    entry = msgCache.get(id);
  }
  if (!entry || !entry.nodes.length) return toast('الرسالة مش موجودة في المحادثة دي');
  const n = entry.nodes[0];
  n.scrollIntoView({ behavior: 'smooth', block: 'center' });
  n.classList.add('flash');
  setTimeout(() => n.classList.remove('flash'), 1400);
}

// Newest first, and older ones on demand — a long conversation opens at its recent end
// and nothing is unreachable behind a fixed cap.
let msgPage = 40;

/* ===== نغمة لكل محادثة ===== */
const TONE_PRESETS = { a: [660, 880], b: [523, 659, 784], c: [880, 0, 880], d: [392, 523] };
const toneKey = (chatId) => 'dc_tone_' + chatId;
function chatTone(chatId) { try { return localStorage.getItem(toneKey(chatId)) || 'default'; } catch (e) { return 'default'; } }
function setChatTone(chatId, v) { try { localStorage.setItem(toneKey(chatId), v); } catch (e) {} }
function playChatTone(chatId) {
  const v = chatTone(chatId);
  try { window.__toneLog = (window.__toneLog || []).concat([chatId + ':' + v + '@' + Date.now()]); } catch (e) {}
  if (v === 'off') return;
  const notes = TONE_PRESETS[v] || TONE_PRESETS.a;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    let t = ac.currentTime;
    notes.forEach((f) => {
      if (!f) { t += 0.12; return; }
      const o = ac.createOscillator(); const g = ac.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.24);
      t += 0.2;
    });
    setTimeout(() => { try { ac.close(); } catch (e) {} }, 1600);
  } catch (e) {}
}
const TONE_LABELS = { default: 'الافتراضي', a: 'نغمة ١', b: 'نغمة ٢', c: 'نغمة ٣', d: 'نغمة ٤', off: 'صامت' };

let lastSeenMsgId = null;
let olderDocs = [];      /* رسايل أقدم اتحمّلت بصفحات (endBefore) — الأحدث لسه في الـlistener */
let liveDocs = [];       /* آخر لقطة من الـlistener */
function applyMessagesSnap(chatId, snap) {
  // read the hidden list at render time, straight from the private record as well as memory
  const hiddenNow = new Set(Array.from(hiddenMsgs).concat(((myPrivate && myPrivate.hiddenMsgs) || [])));
  liveDocs = snap.docs.slice();
  const docs = olderDocs.concat(snap.docs.slice().reverse()).filter((d) => !hiddenNow.has(d.id));
  const newest = docs[docs.length - 1];
  if (newest) {
    const nm = newest.data();
    if (newest.id !== lastSeenMsgId && nm.from && nm.from !== me.uid && !nm.deleted) playChatTone(chatId);
    lastSeenMsgId = newest.id;
  }
  lastMessagesSnap = { docs, forEach: (fn) => docs.forEach(fn) };
  try { _dcLastDocsCache = null; } catch (e) {}   /* الرسايل اتغيرت → الكاش بايظ */
  /* كاش تاريخ المحادثة بيتصفّر أول ما توصل رسالة جديدة — وإلا التصدير بيفوّت آخر دقيقتين */
  try { const _newest = docs.length ? docs[docs.length - 1].id : ''; if (dcHistCache.newestId !== _newest) { dcHistCache.newestId = _newest; dcHistCache.at = 0; } } catch (e) {}
  /* نسخة مابتتمسحش مع قفل المحادثة: الإعدادات بتقراها بعد ما الشات يتقفل */
  try { window.__dcLastMsgs = docs; } catch (e) {}
  try { renderLocalPins(); } catch (e) {}
  renderMessageList(lastMessagesSnap);
  try { dcApplyLocalAlts(); } catch (e) {}
  /* الصور بتتحقن بعد الرندر، فالوصف البديل كان بيتحسب قبل ما <img> موجود — تمريرة تانية بعده */
  setTimeout(() => { try { dcApplyLocalAlts(); } catch (e) {} }, 400);
  try { dchatApplyFont(); } catch (e) {}
  try { scanSensitiveAsk(chatId); } catch (e) {}
  try { usageScanChat(chatId, docs); } catch (e) {}
}
let serverFilledChat = '';
function subscribeMessages(chatId) {
  if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
  const q = query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'desc'), limit(msgPage));
  olderDocs = [];
  messagesUnsub = listen(q, { includeMetadataChanges: true }, (snap) => {
    try { if (snap.metadata && snap.metadata.fromCache === false) countReads(snap.docChanges().filter((c) => c.type === 'added').length); } catch (e) {}
    /* لو الـlistener جايب من السيرفر خلاص، مفيش داعي لقراءة تانية من السيرفر */
    if (snap && snap.metadata && snap.metadata.fromCache === false) serverFilledChat = chatId;
    applyMessagesSnap(chatId, snap);
  });
  /* أول فتح للمحادثة: الكاش المحلي ممكن يكون ناقص، فبنجيب آخر الرسايل من السيرفر
     مرة واحدة ونرسمها — الشاشة ما تفضلش على «Hi!» قديمة وتحس إن رسايل ضاعت. */
  if (serverFilledChat !== chatId) {
    /* بنستنى لحظة: لو الـlistener جاب من السيرفر في الوقت ده، مفيش داعي لقراءة تانية (٣٠٠ قراءة اتوفرت) */
    setTimeout(() => {
      if (serverFilledChat === chatId) return;
      if (!activeChat || activeChat.id !== chatId) return;
      serverFilledChat = chatId;
      getDocsFromServer(q)
        .then((snap) => { if (activeChat && activeChat.id === chatId) applyMessagesSnap(chatId, snap); })
        .catch(() => {});
    }, 800);
  }
}
async function loadOlderMessages() {
  if (!activeChat) return;
  const cid = activeChat.id;
  const cur = (lastMessagesSnap && lastMessagesSnap.docs) || [];
  const oldest = cur[0];
  /* حالة مقاسة من بره: أي خطوة بنوصلها بتنكتب هنا — عشان «معلّق» تبقى معروفة مش مخمّنة */
  window.__dcLoadOlderState = { at: Date.now(), cid, have: cur.length, step: 'start' };
  const put = (txt, dis) => { const b = document.getElementById('load-older'); if (b) { b.textContent = txt; b.disabled = !!dis; } };
  if (!oldest) { window.__dcLoadOlderState.step = 'no-oldest'; put('تحميل الرسايل الأقدم', false); return; }
  try {
    window.__dcLoadOlderState.step = 'query';
    /* في ترتيب تنازلي، الصفحة الأقدم بتيجي بـstartAfter — endBefore بيرجّع الأحدث (اتأكد بالقياس) */
    const qOld = query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), startAfter(oldest), limit(100));
    const snap = await getDocs(qOld);
    window.__dcLoadOlderState.step = 'got';
    window.__dcLoadOlderState.got = snap.docs.length;
    if (!snap.docs.length) {
      window.__dcLoadOlderState.step = 'done';
      put('دي كل الرسايل', true);
      toast('دي كل الرسايل');
      return;
    }
    const _have = new Set(((lastMessagesSnap && lastMessagesSnap.docs) || []).map((d) => d.id).concat(olderDocs.map((d) => d.id)));
    olderDocs = snap.docs.slice().reverse().filter((d) => !_have.has(d.id)).concat(olderDocs);
    if (activeChat && activeChat.id === cid) applyMessagesSnap(cid, { docs: liveDocs });
    window.__dcLoadOlderState.step = 'rendered';
    window.__dcLoadOlderState.total = ((lastMessagesSnap && lastMessagesSnap.docs) || []).length;
    /* الزرار بيتعاد لحالته بعد كل صفحة ناجحة — قبل كده كان بيفضل «بنحمّل…» مقفول للأبد */
    if (snap.docs.length < 100) put('دي كل الرسايل', true); else put('تحميل الرسايل الأقدم', false);
  } catch (e) {
    window.__dcLoadOlderState.step = 'error';
    window.__dcLoadOlderState.err = String((e && (e.code || e.message)) || e).slice(0, 140);
    put('تحميل الرسايل الأقدم', false);
    toast('مش قادر أجيب الأقدم');
  }
}

/* a message that expires while the chat is open must go by itself, not on the next render */
let vanishTimer = null;
function scheduleVanish() {
  if (vanishTimer) { clearTimeout(vanishTimer); vanishTimer = null; }
  if (!lastMessagesSnap) return;
  const now = Date.now();
  let next = 0;
  lastMessagesSnap.forEach((d) => {
    const m = d.data();
    if (m.expiresAt && m.expiresAt > now && (!next || m.expiresAt < next)) next = m.expiresAt;
  });
  if (!next) return;
  const wait = Math.max(600, Math.min(next - now + 400, 30000));
  vanishTimer = setTimeout(() => rerenderMessages(), wait);
}

/* ------------------------------------------------------------- call tuning + live stats */
// Keep the call inside a data budget the user can live with: audio first, video adapts down.
// Audio ~24 kbit/s of payload, video capped and told to trade resolution for frames rather
// than freeze. These are caps, not fixed rates: WebRTC still backs off on its own.
async function tuneSenders(pc, kind) {
  try {
    for (const sender of pc.getSenders()) {
      const t = sender.track;
      if (!t) continue;
      const p = sender.getParameters();
      p.degradationPreference = t.kind === 'video' ? 'balanced' : 'balanced';
      p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = t.kind === 'audio' ? 24000 : (dataSaver ? 350000 : 700000);
      if (t.kind === 'video') p.encodings[0].scaleResolutionDownBy = dataSaver ? 2 : 1;
      await sender.setParameters(p);
    }
  } catch (e) { console.warn('tune senders', e && e.message); }
}


// Keep the audio buffer short: a big jitter buffer is what turns a 300 ms path into
// choppy, delayed speech. 40 ms of playout delay is the usual sweet spot for voice.
function tuneReceivers(pc) {
  try {
    pc.getReceivers().forEach((r) => {
      if (r.track && r.track.kind === 'audio' && 'playoutDelayHint' in r) r.playoutDelayHint = 0.04;
    });
  } catch (e) { /* optional API */ }
}

let statsTimer = null;
// Publish our own call numbers onto the call document every few seconds, so a call from the
// user's own phone leaves evidence behind even when nobody is watching a console.
/* ---------- مؤشر جودة الشبكة في المكالمة ---------- */
function paintNetQuality(out) {
  let box = document.getElementById('net-quality');
  if (!box) {
    const screen = document.getElementById('screen-call');
    if (!screen) return;
    box = document.createElement('div');
    box.id = 'net-quality';
    box.className = 'net-quality';
    screen.appendChild(box);
  }
  const rtt = (out && out.pair && Number(out.pair.rtt)) || 0;   // seconds
  let recv = 0, lost = 0;
  Object.keys((out && out.in) || {}).forEach((k) => {
    recv += Number(out.in[k].pk || 0);
    lost += Math.max(0, Number(out.in[k].lost || 0));
  });
  const loss = (recv + lost) > 0 ? lost / (recv + lost) : 0;
  let level = 'good';
  if (rtt > 0.35 || loss > 0.08) level = 'bad';
  else if (rtt > 0.15 || loss > 0.03) level = 'fair';
  const label = level === 'good' ? 'الشبكة كويسة' : level === 'fair' ? 'الشبكة متوسطة' : 'الشبكة ضعيفة';
  box.className = 'net-quality ' + level + (box.classList.contains('open') ? ' open' : '');
  box.innerHTML = '<i></i><i></i><i></i><span>' + label + '</span>' +
    '<span class="nq-det">' + Math.round(rtt * 1000) + 'ms · ' + Math.round(loss * 100) + '% فقدان</span>';
  box.title = 'زمن الاستجابة ' + Math.round(rtt * 1000) + 'ms · فقدان ' + Math.round(loss * 100) + '%';
  if (!box.__wired) {
    box.__wired = true;
    box.addEventListener('click', () => box.classList.toggle('open'));
  }
}
window.__paintNetQuality = paintNetQuality;

function startCallStats() {
  stopCallStats();
  statsTimer = setInterval(async () => {
    if (!pc || !call || !call.id) return;
    try {
      const s = await pc.getStats();
      const out = { at: Date.now(), ice: pc.iceConnectionState, conn: pc.connectionState, cand: {}, pair: null, in: {}, out: {}, el: {} };
      const byId = {}; s.forEach((r) => { byId[r.id] = r; });
      const rv = $('#remote-video');
      out.el.remote = { display: getComputedStyle(rv).display, vw: rv.videoWidth, vh: rv.videoHeight };
      const lv = $('#local-video');
      out.el.local = { display: getComputedStyle(lv).display, vw: lv.videoWidth, vh: lv.videoHeight };
      s.forEach((r) => {
        if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
          const k = (r.type === 'local-candidate' ? 'L:' : 'R:') + (r.candidateType || '?') + '@' + (r.address || '');
          out.cand[k] = (out.cand[k] || 0) + 1;
        }
        if (r.type === 'candidate-pair' && (r.nominated || r.selected)) {
          const l = byId[r.localCandidateId], rm = byId[r.remoteCandidateId];
          out.pair = { st: r.state, l: l && l.candidateType, r: rm && rm.candidateType, p: l && l.protocol,
                       rtt: r.currentRoundTripTime, sent: r.bytesSent, recv: r.bytesReceived };
        }
        if (r.type === 'inbound-rtp') {
          const k = r.kind || r.mediaType;
          out.in[k] = { b: r.bytesReceived, pk: r.packetsReceived, lost: r.packetsLost, jit: r.jitter,
                        fd: r.framesDecoded, w: r.frameWidth, h: r.frameHeight, fps: r.framesPerSecond, lvl: r.audioLevel };
        }
        if (r.type === 'outbound-rtp') {
          const k = r.kind || r.mediaType;
          out.out[k] = { b: r.bytesSent, pk: r.packetsSent, fe: r.framesEncoded, w: r.frameWidth, h: r.frameHeight, tb: r.targetBitrate };
        }
      });
      paintNetQuality(out);
      await setDoc(doc(db, 'calls', call.id), { stats: { [me.uid]: out } }, { merge: true });
    } catch (e) { /* never let diagnostics break a call */ }
  }, 4000);
}
function stopCallStats() { if (statsTimer) { clearInterval(statsTimer); statsTimer = null; } }

/* --------------------------------------------------- read receipts, typing, unread */
function receiptsOn() { return (myProfile || {}).readReceipts !== false; }

// Own messages show one tick when sent and two when the peer has read them.
function renderTicks() {
  if (ux.noticks) { document.querySelectorAll('.tick').forEach((t) => { t.textContent = ''; }); return; }
  if (!receiptsOn()) { document.querySelectorAll('.tick').forEach((t) => { t.textContent = ''; }); return; }
  document.querySelectorAll('.tick').forEach((t) => {
    const ts = Number(t.dataset.ts || 0);
    t.textContent = peerReads && ts && peerReads >= ts ? '✓✓' : '✓';
    t.classList.toggle('read', !!(peerReads && ts && peerReads >= ts));
  });
}

// Tell the chat we have read up to now, and clear our unread badge on it.
/* المحادثة «ظاهرة» يعني شاشتها مفتوحة والتطبيق في المقدمة.
   من غير الشرط ده كان أي سنابشوت واصل وهو لسه مشترك بيعلّم الرسالة مقروءة
   والمستخدم واقف في القايمة — فالعدّاد مابيبانش أصلًا. */
function chatVisible() {
  try {
    if (!activeChat || document.hidden) return false;
    const sc = document.getElementById('screen-chat');
    return !!(sc && sc.classList.contains('active'));
  } catch (e) { return false; }
}
async function markChatRead() {
  if (!activeChat) return;
  if (!chatVisible()) return;
  const { id } = activeChat;
  const now = Date.now();
  try { localStorage.setItem('lastRead:' + id, String(now)); } catch (e) {}
  try {
    /* مفتاح منقّط برضه: خريطة جوه setDoc بتمسح علامات القراءة بتاعة الطرف التاني */
    const upd = { ['unread.' + me.uid]: 0 };
    if (receiptsOn()) upd['reads.' + me.uid] = now;
    await updateDoc(doc(db, 'chats', id), upd);
  } catch (e) { /* not fatal */ }
}

// Tap any message: reply, quote, star, react. Your own message can also be edited or deleted for both.
/* هوك قياس: بيفتح شيت الرسالة لنفس الرسالة المحمّلة، عشان الفيكستشر يقدر يقيس من غير ضغطة مطوّلة صناعية */
window.__dcMsgAct = (mid) => {
  try {
    const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
    const d = docs.find((x) => x && x.id === mid);
    if (!d) return 'NOMSG';
    messageActions(d, d.data() || {});
    return 'OK';
  } catch (e) { return String((e && e.message) || e); }
};
function messageActions(ref, m) {
  const mine = m.from === me.uid;
  const q = (s) => esc(s);
  openModal('الرسالة', `
    <p class="muted small" style="margin-top:0">${q((m.text || '').slice(0, 90))}</p>
    <div class="reacting" id="react-row"><button type="button" id="react-more" title="إيموجي تاني">＋</button>
      ${['👍', '❤️', '😂', '😮', '😢'].map((e) => `<button type="button" data-emoji="${e}">${e}</button>`).join('')}
    </div>
    <button class="btn ghost" id="act-reply" type="button">رد على الرسالة</button>
    <button class="btn ghost" id="act-quote" type="button" style="margin-top:8px">اقتباس جزء منها</button>
    <button class="btn ghost" id="act-star" type="button" style="margin-top:8px">${starredIds.has(ref.id) ? 'شيل النجمة' : 'نجمة لحفظها'}</button>
    ${mine ? `<button class="btn ghost" id="act-edit" type="button" style="margin-top:8px">تعديل الرسالة</button>
    <button class="btn ghost" id="act-del" type="button" style="margin-top:8px;color:#fca5a5">حذف عند الطرفين</button>` : ''}
    <button class="btn ghost" id="act-forward" type="button" style="margin-top:8px">تحويل لمحادثة تانية</button>
    <button class="btn ghost" id="act-hide" type="button" style="margin-top:8px">حذف عندي أنا بس</button>
    <button class="btn ghost" id="act-copy" type="button" style="margin-top:8px">نسخ النص</button>
    <button class="btn ghost" id="act-hl" type="button" style="margin-top:8px">تظليل الرسالة بلون</button>
  `, 'تمام', async () => { closeModal(); });


  const hlBtn = document.getElementById('act-hl');
  if (hlBtn) hlBtn.addEventListener('click', () => {
    const colors = [['', 'بدون'], ['#f5d76e', 'أصفر'], ['#7ee081', 'أخضر'], ['#7fb8f5', 'أزرق'], ['#f19bb6', 'وردي']];
    openModal('تظليل الرسالة',
      '<p class="muted small">التظليل بيبان عندك انت بس.</p>' +
      '<div class="hl-grid">' + colors.map((c) => '<button type="button" class="hl-sw" data-c="' + c[0] + '" style="background:' + (c[0] || 'transparent') + '">' + c[1] + '</button>').join('') + '</div>',
      'إغلاق', () => closeModal());
    document.querySelectorAll('.hl-sw').forEach((b) => b.addEventListener('click', async () => {
      const col = b.dataset.c;
      closeModal();
      try {
        if (!activeChat) return;
        await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('highlights', ref.id, me.uid), col);
        toast(col ? 'اتظللت' : 'اتشال التظليل');
      } catch (e) { toast('ماحصلش'); }
    }));
  });

  const reactMore = document.getElementById('react-more');
  if (reactMore) reactMore.addEventListener('click', () => {
    openModal('رد فعل تاني', '<label class="field"><span>اكتب إيموجي</span><input id="react-custom" maxlength="4" placeholder="🙂"></label>', 'حطّه', async () => {
      const v = (document.getElementById('react-custom')?.value || '').trim();
      if (!v) return;
      try {
        const cur = (m.reactions && Array.isArray(m.reactions[v]) && m.reactions[v].indexOf(me.uid) >= 0);
        await updateDoc(ref.ref, new FieldPath('reactions', v), cur ? arrayRemove(me.uid) : arrayUnion(me.uid));
        closeModal();
        toast('اتحط الرد');
      } catch (e) { try { window.__reactErr = (e && (e.code || e.message)) || String(e); } catch (_) {} toast('الرد ماحصلش'); }
    });
  });
  document.querySelectorAll('#react-row button').forEach((b) => {
    b.addEventListener('click', async () => {
      closeModal();
      try {
        const emoji = b.dataset.emoji;
        const mineNow = !!(m.reactions && Array.isArray(m.reactions[emoji]) && m.reactions[emoji].indexOf(me.uid) >= 0);
        // One key only, so two people reacting at the same moment can't wipe each other.
        await updateDoc(ref.ref, new FieldPath('reactions', emoji), mineNow ? arrayRemove(me.uid) : arrayUnion(me.uid));
      } catch (e) { toast('التفاعل ماحصلش'); }
    });
  });
  $('#act-reply').addEventListener('click', () => { closeModal(); setReply({ ...m, id: ref.id }, ''); });
  $('#act-quote').addEventListener('click', () => {
    closeModal();
    openModal('اقتباس جزء من الرسالة', '<label class="field"><span>الجزء اللي عايز تقتبسه</span><input id="quote-text" value="' + q((m.text || '').slice(0, 90)) + '"></label>', 'اقتبس', async () => {
      const v = $('#quote-text').value.trim();
      if (!v) return toast('اكتب الجزء');
      closeModal();
      setReply({ ...m, id: ref.id }, v);
    });
  });
  $('#act-star').addEventListener('click', async () => {
    closeModal();
    const on = !starredIds.has(ref.id);
    try {
      await setDoc(doc(db, 'users', me.uid, 'private', 'me'), {
        starred: on ? arrayUnion({ id: ref.id, chatId: activeChat.id, text: (m.text || '').slice(0, 120), ts: Date.now() })
                    : (((myProfile && myProfile.starred) || []).filter((x) => x && x.id !== ref.id)),
      }, { merge: true });
      if (on) starredIds.add(ref.id); else starredIds.delete(ref.id);
      if (!myProfile) myProfile = {};
      const cur = (myProfile.starred || []).filter((x) => x && x.id !== ref.id);
      myProfile.starred = on ? cur.concat([{ id: ref.id, chatId: activeChat.id, text: (m.text || '').slice(0, 120), ts: Date.now() }]) : cur;
      toast(on ? 'اتحفظت في المحفوظات' : 'اتشالت من المحفوظات');
    } catch (e) { toast('النجمة ماحصلتش'); }
  });
  $('#act-forward').addEventListener('click', async () => {
    closeModal();
    const others = (allChats || []).filter((c) => c.id !== activeChat.id);
    if (!others.length) return toast('مفيش محادثة تانية تحوّل عليها');
    const lines = [];
    for (const c of others.slice(0, 25)) {
      const solo = !c.channel && (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
      const peer = solo ? me.uid : (c.members || []).find((u) => u !== me.uid);
      const pr = peer ? await loadProfile(peer).catch(() => null) : null;
      const label = c.channel ? ('📢 قناة · ' + (c.name || c.title || 'قناة'))
        : solo ? 'رسالة لنفسك' : (c.title || (pr && pr.name) || prettyPhone(pr && pr.phone));
      lines.push(`<button class="btn ghost fw-item" data-id="${c.id}" type="button" style="margin-top:6px">${esc(label)}</button>`);
    }
    openModal('تحويل إلى', lines.join(''), 'تمام', async () => { closeModal(); });
    document.querySelectorAll('.fw-item').forEach((b) => b.addEventListener('click', async () => {
      const cid = b.dataset.id;
      const target = (allChats || []).find((c) => c.id === cid);
      const solo = target && (target.members || []).length === 1;
      const peer = solo ? me.uid : ((target && target.members) || []).find((u) => u !== me.uid);
      closeModal();
      try {
        await addDoc(collection(db, 'chats', cid, 'messages'), {
          from: me.uid, type: 'text', forwarded: true, fwdCount: Number(m.fwdCount || 0) + 1,
          text: String(m.text || '').slice(0, 1000), ts: serverTimestamp(),
        });
        if (peer && peer !== me.uid) await touchChat(cid, peer, { lastMessage: '↪︎ ' + String(m.text || '').slice(0, 60), unread: { [peer]: increment(1) } });
        else if (peer === me.uid) { try { await touchChat(cid, null, { lastMessage: '↪︎ ' + String(m.text || '').slice(0, 60) }); } catch (e3) {} }
        toast('اتحوّلت');
      } catch (e) { console.error('forward', e); toast('التحويل ماحصلش'); }
    }));
  });
  $('#act-hide').addEventListener('click', () => {
    closeModal();
    // the same click is still bubbling, and the document's outside-click closes the modal it opens,
    // so the confirmation is raised on the next tick instead
    setTimeout(() => openModal('إخفاء الرسالة؟',
      '<p class="muted small">هتتشال من عندك انت بس، ومش هتتشال من عند اللي بعتها.</p>' +
      '<p class="muted small">تقدر ترجّعها في أي وقت من الإعدادات ← الرسائل المخفية.</p>',
      'إخفاء', async () => { closeModal(); await hideMessages([ref.id]); }), 60);
  });
  $('#act-copy').addEventListener('click', async () => {
    closeModal();
    if (!m.text) return toast('مفيش نص يتنسخ');
    const ok = await copyText(m.text);
    toast(ok ? 'اتنسخت' : 'مش قادر أنسخ');
  });
  if (mine) {
    $('#act-edit').addEventListener('click', () => {
      closeModal();
      openModal('تعديل الرسالة', '<label class="field"><span>النص</span><input id="edit-text" value="' + q(m.text) + '"></label>', 'حفظ', async () => {
        const v = $('#edit-text').value.trim();
        if (!v) return toast('اكتب حاجة');
        try {
          await updateDoc(ref.ref, { text: v, editedAt: Date.now() });
          if (activeChat && m.text && m.text !== v) {
            try {
              await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('editLog', ref.id),
                arrayUnion({ text: String(m.text || '').slice(0, 200), at: Date.now(), by: me.uid }));
            } catch (e2) {}
          }
          closeModal();
        }
        catch (e) { toast('التعديل ماحصلش: ' + (e && (e.code || e.message))); }
      });
    });
    $('#act-del').addEventListener('click', () => {
      closeModal();
      openModal('حذف الرسالة للطرفين؟',
        '<p class="muted small">الرسالة هتتشال عندك وعند الطرف التاني نهائي، ومش هينفع ترجع.</p>',
        'حذف للطرفين', async () => {
      closeModal();
      try {
        await updateDoc(ref.ref, { deleted: true, text: '', editedAt: Date.now() });
        // The payload goes with the message; otherwise the audio or file sits in the database for good.
        if (m.audioId) await deleteDoc(doc(db, 'voiceNotes', m.audioId)).catch(() => {});
        if (m.file && m.file.fileId) await deleteDoc(doc(db, 'fileNotes', m.file.fileId)).catch(() => {});
        /* الستيكر والألبوم كانوا بيفضلوا متخزنين للأبد بعد حذف الرسالة */
        if (m.sticker && m.sticker.fileId) await deleteDoc(doc(db, 'fileNotes', m.sticker.fileId)).catch(() => {});
        if (m.stickerId) await deleteDoc(doc(db, 'fileNotes', m.stickerId)).catch(() => {});
        if (Array.isArray(m.album)) {
          for (const it of m.album) {
            if (it && it.fileId) await deleteDoc(doc(db, 'fileNotes', it.fileId)).catch(() => {});
          }
        }
        toast('اتحذفت عند الطرفين');
      }
      catch (e) { toast('الحذف ماحصلش: ' + (e && (e.code || e.message))); }
        });
    });
  }
}

function setReply(m, quote) {
  replyTo = { id: m.id, text: (quote || m.text || '').slice(0, 120), from: m.from, quote: quote || '' };
  $('#reply-who').textContent = m.from === me.uid ? 'رد على نفسك' : 'رد على ' + (activeChat?.label || 'الطرف التاني');
  $('#reply-text').textContent = replyTo.text;
  $('#reply-bar').hidden = false;
  $('#msg-input').focus();
}
$('#reply-cancel').addEventListener('click', () => { replyTo = null; $('#reply-bar').hidden = true; });

async function sendTyping() {
  if (!activeChat) return;
  const now = Date.now();
  if (now - typingSentAt < 2500) return;      // one write every couple of seconds is enough
  typingSentAt = now;
  try { await setDoc(doc(db, 'chats', activeChat.id), { typing: { [me.uid]: now } }, { merge: true }); } catch (e) {}
}

const chatUnlocked = new Set();
function chatPin(id) { try { return localStorage.getItem('lock:' + id) || ''; } catch (e) { return ''; } }
/* الرقم السري بيتخزن كـhash، مش نص صريح — قيمة قديمة (4 أرقام) بتتحول أول قراءة */
function pinHash(v) {
  const s = 'dchat-pin:' + String(v == null ? '' : v);
  let h1 = 0x811c9dc5, h2 = 0x1000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = ((h1 ^ c) * 16777619) >>> 0;
    h2 = ((h2 + c * 2654435761) ^ (h2 << 5)) >>> 0;
  }
  return 'h:' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
function pinMatches(stored, typed) {
  if (!stored) return false;
  if (String(stored).startsWith('h:')) return stored === pinHash(typed);
  return stored === String(typed);   // legacy plaintext value, migrated on next save
}
function askChatPin(chatId, title) {
  return new Promise((resolve) => {
    openModal(title || 'المحادثة مقفولة', `
      <label class="field"><span>اكتب الرقم السري</span>
        <input id="chat-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>
      <p class="muted small">الرقم ده على الجهاز ده بس، ومحدش يقدر يفتح المحادثة من غيره.</p>`, 'افتح', async () => {
      const v = ($('#chat-pin') && $('#chat-pin').value || '').trim();
      if (!pinMatches(chatPin(chatId), v)) { toast('الرقم غلط'); return; }
      chatUnlocked.add(chatId);
      closeModal();
      resolve(true);
    });
    const cancel = $('#modal-cancel');
    if (cancel) cancel.addEventListener('click', () => resolve(false), { once: true });
    setTimeout(() => { const i = $('#chat-pin'); if (i) i.focus(); }, 120);
  });
}

function channelSubs(c) {
  const mem = (c && c.members) || [];
  const un = (c && c.unsubscribed) || {};
  return mem.filter((u) => !un[u]).length;
}
function groupIsAdmin(list) {
  return Array.isArray(list) && list.indexOf(me.uid) >= 0;
}
function applyChannelMode() {
  const composer = document.getElementById('composer');
  const mic = document.getElementById('mic-hold-btn');
  if (!composer) return;
  const cc = (allChats || []).find((x) => x.id === (activeChat && activeChat.id)) || {};
  const left = !!(cc.unsubscribed || {})[me.uid];
  /* قناة: صاحبها بس بيكتب. جروب في وضع القراءة فقط: الأدمنز بس بيكتبوا. */
  const grpReadOnly = !!(activeChat && activeChat.isGroup && !activeChat.isChannel
    && activeChat.readOnly && !groupIsAdmin(activeChat.admins));
  const readOnly = !!(activeChat && activeChat.isChannel && ((activeChat.owner && activeChat.owner !== me.uid) || left)) || grpReadOnly;
  composer.classList.toggle('readonly-channel', readOnly);
  /* القناة للقراءة بس: الكومبوزر بيتشال خالص بدل ما يفضل قدام المشترك ويطلع خطأ عند الإرسال */
  composer.hidden = readOnly;
  let roBar = document.getElementById('chan-ro-bar');
  if (!roBar) {
    roBar = document.createElement('div');
    roBar.id = 'chan-ro-bar';
    roBar.className = 'muted small';
    roBar.style.cssText = 'padding:14px 16px;text-align:center';
    if (composer.parentElement) composer.parentElement.insertBefore(roBar, composer.nextSibling);
  }
  roBar.hidden = !readOnly;
  roBar.textContent = readOnly ? (grpReadOnly ? 'المجموعة للقراءة بس — الأدمنز بس بيكتبوا' : 'القناة للقراءة بس — البوستات من صاحبها') : '';
  const input = document.getElementById('msg-input');
  if (input) {
    input.disabled = readOnly;
    input.placeholder = readOnly
      ? (grpReadOnly ? 'المجموعة للقراءة بس — الأدمنز بس بيكتبوا' : 'القناة للقراءة بس — البوستات من صاحبها')
      : 'الرسالة';
  }
  if (mic) mic.hidden = readOnly;
  const send = document.getElementById('send-btn');
  if (send) send.hidden = readOnly;
}

/* حاسبة في شريط الكتابة + تقليل الحركة */
function calcEval(expr) {
  const toks = String(expr).match(/\d+\.?\d*|[+\-*/()]/g);
  if (!toks) return null;
  const prec = { '+': 1, '-': 1, '*': 2, '/': 2 };
  const out = []; const ops = [];
  for (const t of toks) {
    if (/^\d/.test(t)) out.push(parseFloat(t));
    else if (t === '(') ops.push(t);
    else if (t === ')') { while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop()); ops.pop(); }
    else { while (ops.length && prec[ops[ops.length - 1]] >= prec[t]) out.push(ops.pop()); ops.push(t); }
  }
  while (ops.length) out.push(ops.pop());
  const st = [];
  for (const t of out) {
    if (typeof t === 'number') { st.push(t); continue; }
    const b = st.pop(); const a = st.pop();
    if (a === undefined || b === undefined) return null;
    st.push(t === '+' ? a + b : t === '-' ? a - b : t === '*' ? a * b : (b === 0 ? NaN : a / b));
  }
  const r = st.pop();
  return (typeof r === 'number' && isFinite(r)) ? Math.round(r * 10000) / 10000 : null;
}
function paintCalcHint() {
  const inp = document.getElementById('msg-input');
  if (!inp) return;
  let h = document.getElementById('calc-hint');
  const v = (inp.value || '').trim();
  const isExpr = /^[\d\s+\-*/().]+=$/.test(v);
  if (!isExpr) { if (h) h.remove(); return; }
  const r = calcEval(v.slice(0, -1));
  if (r === null) { if (h) h.remove(); return; }
  if (!h) {
    h = document.createElement('div');
    h.id = 'calc-hint';
    h.style.cssText = 'position:absolute;inset-inline-end:16px;bottom:64px;background:#1d2b45;color:#e7eef7;font-size:13px;padding:6px 12px;border-radius:12px;z-index:40;box-shadow:0 6px 18px rgba(0,0,0,.35)';
    const host = document.getElementById('screen-chat') || document.body;
    host.appendChild(h);
  }
  h.textContent = 'الناتج: ' + r;
}
document.addEventListener('input', (e) => { if (e.target && e.target.id === 'msg-input') paintCalcHint(); }, true);

/* ---------- قاموس شخصي ---------- */
function dictWords() {
  try { const v = JSON.parse(localStorage.getItem('dchat.dict') || '[]'); return Array.isArray(v) ? v.filter((w) => typeof w === 'string' && w.trim()) : []; } catch (e) { return []; }
}
function dictSave(list) { try { localStorage.setItem('dchat.dict', JSON.stringify(Array.from(new Set(list.map((w) => String(w).trim()).filter(Boolean))).slice(0, 200))); } catch (e) {} }
function openPersonalDict() {
  const words = dictWords();
  const rows = words.length
    ? words.map((w, i) => '<div class="dict-row" style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.07)"><span>' + esc(w) + '</span><button type="button" class="dict-del" data-i="' + i + '" style="background:none;border:0;color:#e5484d;font-size:13px">حذف</button></div>').join('')
    : '<p class="muted small">مفيش كلمات لسه. الكلمات اللي تضيفها بتظهر كاقتراحات وانت بتكتب.</p>';
  openModal('القاموس الشخصي', '<label class="field"><span>كلمة جديدة</span><input id="dict-new" maxlength="40" placeholder="مثال: اسم، مصطلح، اختصار"></label>' + rows, 'إضافة', async () => {
    const inp = document.getElementById('dict-new');
    const w = (inp && inp.value || '').trim();
    if (!w) { toast('اكتب الكلمة الأول'); return; }
    dictSave(dictWords().concat([w]));
    toast('اتضافت للقاموس: ' + w);
    closeModal();
    openPersonalDict();
  });
  document.querySelectorAll('.dict-del').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.i);
    const list = dictWords(); const gone = list.splice(i, 1)[0] || '';
    dictSave(list); toast('اتشالت: ' + gone); closeModal(); openPersonalDict();
  }));
}
function dictSuggestions(text) {
  const m = String(text).match(/[\u0621-\u064A\w]+$/);
  if (!m || m[0].length < 2) return [];
  const t = m[0].toLowerCase();
  return dictWords().filter((w) => w.toLowerCase().startsWith(t) && w.toLowerCase() !== t).slice(0, 4);
}
function paintDictHint() {
  const inp = document.getElementById('msg-input');
  if (!inp) return;
  let host = document.getElementById('dict-hint');
  const sugg = dictSuggestions(inp.value || '');
  if (!sugg.length) { if (host) host.remove(); return; }
  if (!host) {
    host = document.createElement('div');
    host.id = 'dict-hint';
    host.style.cssText = 'position:absolute;inset-inline-start:12px;bottom:112px;display:flex;gap:6px;flex-wrap:wrap;z-index:41;max-width:calc(100% - 24px)';
    (document.getElementById('screen-chat') || document.body).appendChild(host);
  }
  host.innerHTML = '';
  sugg.forEach((w) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dict-chip';
    b.textContent = w;
    b.style.cssText = 'background:#1d2b45;color:#e7eef7;border:1px solid #33507c;border-radius:14px;padding:5px 11px;font-size:13px';
    b.onclick = () => {
      const cur = inp.value || '';
      const mm = cur.match(/[\u0621-\u064A\w]+$/);
      inp.value = mm ? (cur.slice(0, cur.length - mm[0].length) + w + ' ') : (cur + w + ' ');
      inp.focus();
      try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
      paintDictHint();
    };
    host.appendChild(b);
  });
}
/* ---------- مؤشر وضوح الرسالة ---------- */
function clarityIssue(text) {
  const t = String(text || '').trim();
  if (t.length < 40) return '';
  if (t.length > 600) return 'الرسالة طويلة (' + t.length + ' حرف) — الأفضل تقسّمها';
  if (t.length > 120 && !/[.!؟?،,\n]/.test(t)) return 'مفيش نقط ولا فواصل — صعبة تتقري';
  const lat = t.replace(/[^A-Za-z]/g, '');
  if (lat.length > 20 && (t.match(/[A-Z]/g) || []).length / lat.length > 0.7) return 'حروف كابس كتير — أهدى شوية';
  return '';
}
function paintClarityHint() {
  const inp = document.getElementById('msg-input');
  if (!inp) return;
  let el = document.getElementById('clarity-hint');
  const issue = ux.clarityOff ? '' : clarityIssue(inp.value || '');
  if (!issue) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'clarity-hint';
    el.style.cssText = 'position:absolute;inset-inline-end:16px;bottom:84px;background:#3a2b12;color:#ffd79a;font-size:12px;padding:5px 10px;border-radius:10px;z-index:40';
    (document.getElementById('screen-chat') || document.body).appendChild(el);
  }
  el.textContent = '💡 ' + issue;
}
/* ---------- دفتر العناوين وملصقات العملاء (على الجهاز) ---------- */
function localList(key) { try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function localSaveList(key, list) { try { localStorage.setItem(key, JSON.stringify(list)); } catch (e) {} }
function addrList() { return localList('dchat.addr'); }
function openAddressBook() {
  const render = (q) => {
    const query = String(q || '').trim().toLowerCase();
    const list = addrList().map((a, i) => ({ a, i })).filter(({ a }) => !query || (a.name + ' ' + a.phone + ' ' + (a.label || '')).toLowerCase().indexOf(query) >= 0);
    if (!list.length) return '<p class="muted small" style="margin:8px 0">' + (addrList().length ? 'مفيش نتايج للبحث ده.' : 'مفيش أسماء لسه — ضيف أول اسم من فوق.') + '</p>';
    return list.map(({ a, i }) => '<div class="addr-row" data-i="' + i + '" style="display:flex;gap:10px;align-items:center;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.07)">' +
      '<span style="flex:1 1 auto;min-width:0">' +
        '<b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(a.name) + '</b>' +
        '<span class="muted small" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:ltr;text-align:start">' + esc(a.phone) + (a.label ? ' · ' + esc(a.label) : '') + '</span>' +
      '</span>' +
      '<button type="button" class="addr-chat" data-i="' + i + '" style="flex:0 0 auto;white-space:nowrap;background:none;border:1px solid #33507c;color:#cfe1ff;border-radius:10px;padding:5px 10px;font-size:12px">محادثة</button>' +
      '<button type="button" class="addr-del" data-i="' + i + '" style="flex:0 0 auto;white-space:nowrap;background:none;border:0;color:#e5484d;font-size:12px;padding:5px 4px">حذف</button></div>').join('');
  };
  openModal('دفتر العناوين وملصقات العملاء',
    '<label class="field"><span>الاسم</span><input id="addr-name" maxlength="40" placeholder="اسم الشخص أو العميل"></label>' +
    '<label class="field"><span>الرقم</span><input id="addr-phone" type="tel" inputmode="tel" placeholder="01xxxxxxxxx"></label>' +
    '<label class="field"><span>ملصق (اختياري)</span><input id="addr-label" maxlength="20" placeholder="عميل / مورد / صديق"></label>' +
    '<input id="addr-search" type="search" placeholder="بحث بالاسم أو الرقم أو الملصق" style="margin:10px 0;width:100%;background:#16233a;color:#e7eef7;border:1px solid #33507c;border-radius:10px;padding:9px 12px">' +
    '<div id="addr-rows">' + render('') + '</div>', 'إضافة', async () => {
      const nm = (document.getElementById('addr-name')?.value || '').trim();
      const ph = (document.getElementById('addr-phone')?.value || '').replace(/[^0-9+]/g, '');
      const lb = (document.getElementById('addr-label')?.value || '').trim();
      if (!nm) { toast('اكتب الاسم'); return; }
      if (ph.length < 8) { toast('الرقم مش كامل'); return; }
      const list = addrList();
      if (list.some((a) => a.phone === ph && a.name === nm)) { toast('الاسم ده متسجل بنفس الرقم'); return; }
      list.unshift({ name: nm, phone: ph, label: lb, at: Date.now() });
      localSaveList('dchat.addr', list.slice(0, 300));
      toast('اتضاف: ' + nm);
      closeModal(); openAddressBook();
    });
  const wire = () => {
    document.querySelectorAll('#addr-rows .addr-del').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.i); const list = addrList(); const gone = list.splice(i, 1)[0];
      localSaveList('dchat.addr', list); toast('اتشال: ' + ((gone && gone.name) || '')); closeModal(); openAddressBook();
    }));
    document.querySelectorAll('#addr-rows .addr-chat').forEach((b) => b.addEventListener('click', () => {
      const a = addrList()[Number(b.dataset.i)]; if (!a) return;
      closeModal();
      const nb = document.getElementById('new-chat-btn'); if (nb) nb.click();
      setTimeout(() => { const i2 = document.getElementById('new-phone'); if (i2) { i2.value = a.phone; i2.focus(); } }, 300);
      toast('الرقم اتحط في محادثة جديدة');
    }));
    const sIn = document.getElementById('addr-search');
    if (sIn) sIn.addEventListener('input', () => { const box = document.getElementById('addr-rows'); if (box) { box.innerHTML = render(sIn.value); wire(); } });
  };
  wire();
}
/* ---------- تحديات تواصل صحي ---------- */
function dayLog() { try { const v = JSON.parse(localStorage.getItem('dchat.daylog') || '{}'); return (v && typeof v === 'object') ? v : {}; } catch (e) { return {}; } }
function dayLogSave(o) { try { localStorage.setItem('dchat.daylog', JSON.stringify(o)); } catch (e) {} }
function challengeSnapshot() {
  const log = dayLog();
  const key = new Date().toISOString().slice(0, 10);
  const today = Number(log[key] || 0);
  const goal = Number(localStorage.getItem('dchat.daygoal') || 0) || 40;
  let streak = 0;
  for (let i = 1; i <= 30; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    if (log[d] === undefined) break;
    if (Number(log[d]) <= goal) streak++; else break;
  }
  const days = Object.keys(log).slice(-7).map((d) => Number(log[d]) || 0);
  const avg = days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : 0;
  return { today, goal, streak, avg, days: days.length, under: today <= goal };
}
function openHealthyChallenges() {
  const snap = challengeSnapshot();
  const pct = Math.min(100, Math.round((snap.today / Math.max(1, snap.goal)) * 100));
  openModal('تحديات تواصل صحي', '' +
    '<p class="muted small" style="margin-top:0">الهدف: ' + snap.goal + ' رسالة في اليوم. الأرقام من عدّاد الجهاز، مش من السيرفر.</p>' +
    '<div style="background:#16233a;border-radius:12px;height:14px;overflow:hidden;margin:10px 0"><div style="height:100%;width:' + pct + '%;background:' + (snap.under ? '#37b96b' : '#e5484d') + '"></div></div>' +
    '<p class="muted small">النهاردة: <b>' + snap.today + '</b> رسالة' + (snap.under ? ' — داخل الهدف ✅' : ' — عدّيت الهدف، خد بريك 🌿') + '</p>' +
    '<p class="muted small">أيام متتالية داخل الهدف: <b>' + snap.streak + '</b></p>' +
    '<p class="muted small">متوسط آخر ' + snap.days + ' يوم: <b>' + snap.avg + '</b> رسالة</p>' +
    '<label class="field"><span>هدفك اليومي (رسالة)</span><input id="day-goal" inputmode="numeric" value="' + snap.goal + '"></label>', 'احفظ الهدف', async () => {
      const g = Number((document.getElementById('day-goal')?.value || '').replace(/[^0-9]/g, ''));
      if (!g || g < 5 || g > 500) { toast('الهدف بين ٥ و٥٠٠ رسالة'); return; }
      try { localStorage.setItem('dchat.daygoal', String(g)); } catch (e) {}
      toast('الهدف اليومي: ' + g + ' رسالة'); closeModal(); openHealthyChallenges();
    });
}
/* ---------- دليل مهارات واهتمامات ---------- */
const SKILL_ITEMS = ['برمجة', 'تصميم', 'كتابة', 'ترجمة', 'تسويق', 'مونتاج', 'تصوير', 'طبخ', 'رياضة', 'قراءة', 'لغات', 'محاسبة'];
function skillPicked() { return localList('dchat.skills'); }
function openSkillsGuide() {
  const picked = new Set(skillPicked());
  const chips = SKILL_ITEMS.map((t) => '<button type="button" class="sk-chip' + (picked.has(t) ? ' on' : '') + '" data-t="' + esc(t) + '" style="border:1px solid ' + (picked.has(t) ? '#37b96b' : '#33507c') + ';background:' + (picked.has(t) ? '#173a28' : 'transparent') + ';color:#e7eef7;border-radius:14px;padding:6px 12px;margin:4px;font-size:13px">' + esc(t) + '</button>').join('');
  openModal('دليل مهارات واهتمامات',
    '<p class="muted small" style="margin-top:0">اختار اللي بتعرفه أو بتحبه — بيتحفظ على جهازك، وتقدر تبعته لأي حد في المحادثة.</p>' +
    '<div id="sk-chips">' + chips + '</div>' +
    '<p class="muted small" id="sk-count">مختار: ' + picked.size + '</p>', 'شارك في المحادثة', async () => {
      const list = skillPicked();
      if (!list.length) { toast('اختار حاجة الأول'); return; }
      closeModal();
      const put = () => {
        const inp = document.getElementById('msg-input');
        if (!inp || document.body.dataset.screen !== '#screen-chat') { toast('افتح محادثة الأول'); return false; }
        inp.value = 'مهاراتي واهتماماتي: ' + list.join(' · ');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
        toast('النص اتحط في شريط الكتابة — دوس إرسال');
        return true;
      };
      if (put()) return;
      /* مش في محادثة: نفتح آخر محادثة كانت مفتوحة ونحط النص فيها */
      let last = '';
      try { last = localStorage.getItem('dchat.lastChat') || ''; } catch (e) {}
      if (!last) return;
      try { openChatById(last); } catch (e) { return; }
      setTimeout(() => { put(); }, 1200);
    });
  document.querySelectorAll('#sk-chips .sk-chip').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.t;
    const cur = new Set(skillPicked());
    if (cur.has(t)) cur.delete(t); else cur.add(t);
    localSaveList('dchat.skills', Array.from(cur));
    const on = cur.has(t);
    b.classList.toggle('on', on);
    b.style.border = '1px solid ' + (on ? '#37b96b' : '#33507c');
    b.style.background = on ? '#173a28' : 'transparent';
    const cEl = document.getElementById('sk-count');
    if (cEl) cEl.textContent = 'مختار: ' + cur.size;
  }));
}
/* ---------- تحذير الروابط المشبوهة ---------- */
const RISK_SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'cutt.ly', 'rb.gy', 'shorturl.at', 'tiny.cc', 'bit.do'];
const RISK_TLDS = ['.zip', '.mov', '.top', '.xyz', '.click', '.link', '.work', '.loan', '.country', '.gq', '.tk', '.ml', '.cf', '.ga'];
function linkWarnOn() { return !ux.linkWarnOff; }
function linkRisk(url) {
  try {
    const raw = String(url || '');
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return 'الرابط عنوان IP مش اسم موقع';
    if (host.indexOf('xn--') >= 0) return 'الرابط فيه حروف مش عربية ولا لاتينية (احتمال انتحال اسم موقع)';
    if (RISK_SHORTENERS.indexOf(host.replace(/^www\./, '')) >= 0) return 'رابط مختصر — مش باين يوصل فين';
    if (/^https?:\/\/[^/?#]*@/.test(raw)) return 'الرابط فيه @ قبل اسم الموقع (حيلة تمويه)';
    if (u.username || u.password) return 'الرابط فيه بيانات دخول جوه العنوان';
    if (RISK_TLDS.some((t) => host.endsWith(t))) return 'امتداد الموقع من الامتدادات اللي بتتستخدم في الاحتيال';
    if (host.split('.').length >= 5) return 'الرابط فيه سلسلة نطاقات طويلة (تمويه)';
    return '';
  } catch (e) { return ''; }
}
function warnRiskLink(url, risk) {
  openModal('رابط مشبوه',
    '<p class="muted small" style="margin-top:0">' + esc(risk) + '</p>' +
    '<p class="muted small" style="direction:ltr;text-align:start;word-break:break-all">' + esc(url) + '</p>' +
    '<p class="muted small">متدخلش بياناتك ولا كلمة سر من رابط زي ده.</p>',
    'افتحه على مسؤوليتي', async () => { closeModal(); try { window.open(url, '_blank', 'noopener'); } catch (e) {} });
}
/* ---------- مؤقت اختفاء افتراضي ---------- */
function defVanishSec() { try { return Number(localStorage.getItem('dchat.vanishDefault') || 0) || 0; } catch (e) { return 0; } }
function cycleDefVanish() {
  const cur = defVanishSec();
  const next = cur === 0 ? 3600 : (cur === 3600 ? 86400 : 0);
  try { localStorage.setItem('dchat.vanishDefault', String(next)); } catch (e) {}
  toast(next ? ('الافتراضي: الرسايل تتمسح بعد ' + vanishLabel(next)) : 'مفيش مؤقت افتراضي — الرسايل بتفضل');
}
/* ---------- مركز تعلم مصغر ---------- */
const LEARN_TIPS = [
  { t: 'اقفل التطبيق برقم سري', s: 'الخصوصية والأمان ⇒ قفل التطبيق. الرقم محفوظ على جهازك بس.', go: () => { closeModal(); openProfileModal('privacy'); } },
  { t: 'وفّر الباقة', s: 'توفير الباقة بيقلل جودة الصور ويأجل تحميلها.', go: () => { closeModal(); dataSaver = !dataSaver; try { localStorage.setItem('dataSaver', dataSaver ? '1' : '0'); } catch (e) {} toast(dataSaver ? 'توفير الباقة اتفتح' : 'توفير الباقة اتقفل'); } },
  { t: 'الرسايل المحفوظة', s: 'دوس مطوّل على أي رسالة ⇒ «حفظ في الرسائل المحفوظة».', go: () => { closeModal(); const b = document.getElementById('saved-btn'); if (b) b.click(); } },
  { t: 'تحويل ٣ رسايل مرة واحدة', s: 'مطوّل على رسالة ⇒ «تحديد» ⇒ اختار الباقي ⇒ «تحويل».', go: () => { closeModal(); toast('مطوّل على أي رسالة واختار «تحديد»'); } },
  { t: 'حماية من الروابط المشبوهة', s: 'بنحذّرك قبل فتح رابط مختصر أو فيه تمويه.', go: () => { closeModal(); toggleUx('linkWarnOff', 'تحذير الروابط'); } },
  { t: 'مؤقت اختفاء الرسايل', s: 'تقدر تخلي الرسايل الجديدة تتمسح لوحدها بعد ساعة أو يوم.', go: () => { closeModal(); cycleDefVanish(); } },
];
function openLearnCenter() {
  const rows = LEARN_TIPS.map((t, i) => '<button type="button" class="learn-row" data-i="' + i + '" style="display:block;width:100%;text-align:start;background:#16233a;border:1px solid #22304a;border-radius:12px;padding:10px 12px;margin:6px 0;color:#e7eef7">' +
    '<b style="display:block;font-size:14px">' + esc(t.t) + '</b><span class="muted small">' + esc(t.s) + '</span></button>').join('');
  openModal('مركز تعلم مصغر', '<p class="muted small" style="margin-top:0">٦ حاجات بتفرق في الاستخدام اليومي.</p>' + rows, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.learn-row').forEach((b) => b.addEventListener('click', () => {
    const tip = LEARN_TIPS[Number(b.dataset.i)];
    if (tip && tip.go) { try { tip.go(); } catch (e) {} }
  }));
}
/* ---------- تنبيه المعلومات الحساسة (تصيّد/انتحال) ---------- */
const SENSITIVE_ASK = [
  { re: /(كود|رمز|رقم)\s*(التحقق|التأكيد|السري|المرور)|OTP|one[\s-]?time|verification code/i, why: 'بتطلب كود تحقق' },
  { re: /(كلمة\s*(ال)?(سر|مرور)|password|باسورد)/i, why: 'بتطلب كلمة سر' },
  { re: /(رقم\s*(ال)?(كارت|بطاقة)|CVV|CVC|card number|كود\s*(ال)?كارت)/i, why: 'بتطلب بيانات كارت' },
  { re: /(الرقم\s*(ال)?سري|PIN|pin code)/i, why: 'بتطلب رقم سري' },
  { re: /(حسابك\s*(ه)?يتقفل|سيتم\s*إغلاق|verify your account|ادخل\s*من\s*الرابط)/i, why: 'بتهدد بإغلاق الحساب وتطلب تدخل' },
];
function sensitiveReason(text) {
  const t = String(text || '');
  if (t.length > 400) return '';
  for (const r of SENSITIVE_ASK) if (r.re.test(t)) return r.why;
  return '';
}
function syncUnreadJumpOffset() {
  /* زرار «غير مقروءة ↑» لازم يبقى فوق بانر التحذير مش راكب عليه */
  try {
    const jb = document.getElementById('unread-jump');
    if (!jb) return;
    const warn = document.getElementById('sens-warn');
    if (warn && warn.offsetHeight) jb.style.bottom = (86 + warn.offsetHeight + 8) + 'px';
    else jb.style.bottom = '';
  } catch (e) {}
}
function paintSensitiveWarn(reason) {
  let el2 = document.getElementById('sens-warn');
  if (!reason) { if (el2) el2.remove(); try { syncUnreadJumpOffset(); } catch (e) {} return; }
  if (!el2) {
    el2 = document.createElement('div');
    el2.id = 'sens-warn';
    el2.style.cssText = 'margin:8px 12px;background:#3a1d1f;color:#ffc9cb;border:1px solid #7a2a2e;border-radius:12px;padding:10px 12px;font-size:13px;display:flex;gap:8px;align-items:flex-start';
    const host = document.getElementById('screen-chat') || document.body;
    const comp = document.getElementById('composer');
    if (comp && comp.parentElement) comp.parentElement.insertBefore(el2, comp);
    else host.appendChild(el2);
  }
  el2.innerHTML = '<span style="flex:1 1 auto">⚠️ الرسالة الأخيرة ' + esc(reason) + '. متبعتش أكواد أو كلمات سر أو بيانات كارت لأي حد — حتى لو قال إنه من الدعم.</span>';
  const x = document.createElement('button');
  x.type = 'button'; x.textContent = '×';
  x.style.cssText = 'background:none;border:0;color:#ffc9cb;font-size:18px;line-height:1';
  x.onclick = () => { try { el2.remove(); } catch (e) {} try { syncUnreadJumpOffset(); } catch (e) {} };
  el2.appendChild(x);
  try { syncUnreadJumpOffset(); } catch (e) {}
}
function scanSensitiveAsk(chatId) {
  try {
    if (ux && ux.sensOff) { paintSensitiveWarn(''); return; }
    const docs = (lastMessagesSnap && lastMessagesSnap.docs) || [];
    let found = '';
    for (let i = docs.length - 1; i >= 0 && i >= docs.length - 8; i--) {
      const m = docs[i].data() || {};
      if (m.deleted || !m.from || m.from === me.uid) continue;
      found = sensitiveReason(m.text);
      if (found) break;
    }
    if (document.body.dataset.screen !== '#screen-chat') return;
    paintSensitiveWarn(found);
  } catch (e) {}
}
/* ---------- فعالية بتذكير ---------- */
function openEventReminder() {
  const now = new Date(Date.now() + 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  const local = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes());
  openModal('فعالية بتذكير',
    '<label class="field"><span>اسم الفعالية</span><input id="ev-title" maxlength="80" placeholder="مثال: اجتماع الجروب الأسبوعي"></label>' +
    '<label class="field"><span>الميعاد</span><input id="ev-when" type="datetime-local" value="' + local + '"></label>' +
    '<label class="field"><span>تفاصيل (اختياري)</span><input id="ev-note" maxlength="120" placeholder="المكان أو اللينك"></label>' +
    '<p class="muted small">التذكير بيتحفظ على حسابك، والتطبيق ينبّهك في الميعاد.</p>', 'أضف التذكير', async () => {
      const title = (document.getElementById('ev-title')?.value || '').trim();
      const when = document.getElementById('ev-when')?.value || '';
      const note = (document.getElementById('ev-note')?.value || '').trim();
      if (!title) { toast('اكتب اسم الفعالية'); return; }
      const at = when ? new Date(when).getTime() : 0;
      if (!at || at < Date.now() - 60000) { toast('اختار ميعاد جاي'); return; }
      const list = remindList().slice();
      list.push({ note: title, text: title, label: 'فعالية' + (note ? ' · ' + note : ''), at, kind: 'event' });
      await saveRemind(list);
      try { reminderPermission(); } catch (e) {}
      closeModal();
      toast('اتضافت الفعالية: ' + title);
    });
}
/* ---------- زر ذعر وأزرار طوارئ ---------- */
function panicNow() {
  try { closeSheets(); } catch (e) {}
  try { closeModal(); } catch (e) {}
  try { document.querySelectorAll('#sens-warn').forEach((n) => n.remove()); } catch (e) {}
  try { if (window.__shellTab) window.__shellTab('chats'); else show('#screen-home'); } catch (e) {}
  const locked = !!lockHash();
  if (locked) { try { showLock(); } catch (e) {} }
  toast(locked ? 'زر الذعر: رجعت للرئيسية وقفلت التطبيق' : 'زر الذعر: رجعت للرئيسية — ظبط رقم سري من الخصوصية عشان يتقفل فورًا');
}
function openPanicCenter() {
  const locked = !!lockHash();
  openModal('زر ذعر وأزرار طوارئ',
    '<p class="muted small" style="margin-top:0">لما تحتاج تسيب الموبايل بسرعة: دوسة واحدة تقفل كل حاجة وترجعك للرئيسية.</p>' +
    '<p class="muted small">حالة القفل دلوقتي: <b>' + (locked ? 'مفعّل — هيطلب الرقم السري فورًا' : 'مقفول — مفيش رقم سري متظبط') + '</b></p>' +
    '<button class="btn ghost" id="panic-run" type="button" style="margin-top:8px">جرّب زر الذعر دلوقتي</button>' +
    '<button class="btn ghost" id="panic-setup" type="button" style="margin-top:8px">إعداد القفل بالرقم السري</button>', 'تمام', async () => { closeModal(); });
  const run = document.getElementById('panic-run');
  if (run) run.addEventListener('click', () => { closeModal(); setTimeout(() => { try { panicNow(); } catch (e) {} }, 120); });
  const setup = document.getElementById('panic-setup');
  if (setup) setup.addEventListener('click', () => { closeModal(); openProfileModal('privacy'); });
}
/* ---------- نموذج استدامة شفاف ---------- */
function openSustainability() {
  let kb = 0;
  try { for (const k in localStorage) if (Object.prototype.hasOwnProperty.call(localStorage, k)) kb += (localStorage[k] || '').length; } catch (e) {}
  const chats = (allChats || []).length;
  const facts = [
    ['فلوس', 'التطبيق مجاني ومفيش إعلانات ولا اشتراك.'],
    ['رسايلك', 'بتتخزن في قاعدة بيانات التطبيق (Firestore) على حسابك، وبتتشال لما تمسحها أو تمسح الحساب.'],
    ['على الجهاز', Math.round(kb / 1024) + ' كيلوبايت إعدادات ومكتبة ستيكرات ومسودات — مش نسخة من رسايلك.'],
    ['المحادثات', chats + ' محادثة/جروب على حسابك دلوقتي.'],
    ['توفير الباقة', dataSaver ? 'مفعّل — الصور بجودة أقل وبتحميل متأخر.' : 'مقفول — الصور بجودتها الأصلية.'],
    ['الوسائط', 'الصور والفيديو بتتحفظ مع الرسالة نفسها، عشان تشتغل من غير خدمات خارجية.'],
    ['المكالمات', 'الصوت والفيديو بيمرّوا على خادم الإشارات بس، مش بيتسجلوا.'],
  ];
  openModal('نموذج استدامة شفاف',
    facts.map(([k, v]) => '<div class="prof-row" style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.07)"><b style="flex:0 0 96px">' + esc(k) + '</b><span class="muted small" style="flex:1 1 auto">' + esc(v) + '</span></div>').join(''),
    'تمام', async () => { closeModal(); });
}
/* ---------- تنبيهات ذكية حسب الأهمية ---------- */
const URGENT_RE = /(عاجل|مهم\s*جدًا|مهم\s*جدا|مهم|بسرعة|ضروري|طوارئ|استعجال|ASAP|urgent)/i;
function chatIsImportant(c) {
  if (!c) return false;
  const last = String(c.lastMessage || '');
  const fromPeer = c.lastFrom && c.lastFrom !== me.uid;
  const mentioned = c.mentions && c.mentions[me.uid];
  if (!fromPeer && !mentioned) return false;
  return !!mentioned || URGENT_RE.test(last);
}
function importantChats() { return (allChats || []).filter((c) => chatIsImportant(c) && !(c.archived || {})[me.uid]); }
function openImportantList() {
  const list = importantChats();
  if (!list.length) return openModal('رسايل مهمة', '<p class="muted small">مفيش رسايل متوسمة كده دلوقتي. أي رسالة فيها «مهم/عاجل/بسرعة» أو فيها منشن ليك بتظهر هنا.</p>', 'تمام', closeModal);
  const rows = list.map((c) => '<button type="button" class="btn ghost imp-open" data-id="' + esc(c.id) + '" style="margin-top:6px;text-align:start">' +
    '<b>' + esc(c.type === 'group' ? (c.name || 'جروب') : 'محادثة') + '</b> — ' + esc(String(c.lastMessage || '').slice(0, 60)) + '</button>').join('');
  openModal('رسايل مهمة', '<p class="muted small" style="margin-top:0">' + list.length + ' محادثة فيها رسالة مهمة.</p>' + rows, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.imp-open').forEach((b) => b.addEventListener('click', () => {
    const c = (allChats || []).find((x) => x.id === b.dataset.id);
    closeModal();
    if (!c) return;
    const peer = (c.members || []).length === 1 ? me.uid : (c.members || []).find((u) => u !== me.uid);
    openChat(c.id, peer, c.type === 'group' ? (c.name || 'جروب') : '', c.type === 'group' ? { isGroup: true, members: c.members || [] } : null);
  }));
}
/* ---------- إحصائيات نشاط الجروب ---------- */
function loadedMsgsList() {
  return (((lastMessagesSnap && lastMessagesSnap.docs) || []).map((d) => ({ id: d.id, ...(d.data() || {}) }))).filter((m) => !m.deleted);
}
function openGroupActivity() {
  if (!activeChat) return toast('افتح محادثة أو جروب الأول');
  const msgs = loadedMsgsList();
  if (!msgs.length) return toast('مفيش رسايل محمّلة في المحادثة دي');
  const by = {};
  let media = 0; const hours = new Array(24).fill(0);
  msgs.forEach((m) => {
    const k = m.from || '—';
    by[k] = (by[k] || 0) + 1;
    if (m.type === 'image' || m.type === 'video' || m.type === 'voice' || m.type === 'file' || m.file || m.drive) media++;
    const t = m.ts && m.ts.toMillis ? m.ts.toMillis() : Number(m.ts || 0);
    if (t) hours[new Date(t).getHours()]++;
  });
  const top = Object.keys(by).sort((a, b) => by[b] - by[a]).slice(0, 5);
  const busiest = hours.indexOf(Math.max.apply(null, hours));
  const nameOf = (uid) => (uid === me.uid ? 'أنا' : ((profileCache.get(uid) || {}).name || 'عضو'));
  const rows = top.map((uid) => '<div class="prof-row" style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.07)"><span>' + esc(nameOf(uid)) + '</span><b>' + by[uid] + '</b></div>').join('');
  openModal('إحصاءات نشاط المحادثة',
    '<p class="muted small" style="margin-top:0">من الرسايل المحمّلة في الشاشة (' + msgs.length + ' رسالة) — مش كل تاريخ المحادثة.</p>' +
    '<div class="prof-row" style="display:flex;justify-content:space-between;padding:7px 0"><span>إجمالي الرسايل</span><b>' + msgs.length + '</b></div>' +
    '<div class="prof-row" style="display:flex;justify-content:space-between;padding:7px 0"><span>رسايل فيها وسائط</span><b>' + media + '</b></div>' +
    '<div class="prof-row" style="display:flex;justify-content:space-between;padding:7px 0"><span>أكتر ساعة نشاط</span><b>' + (busiest >= 0 ? (String(busiest).padStart(2, '0') + ':00') : '—') + '</b></div>' +
    '<p class="muted small" style="margin-bottom:4px">أكتر اللي بيكتبوا:</p>' + rows, 'تمام', async () => { closeModal(); });
}
/* ---------- استخراج مهام من المحادثات ---------- */
const TASK_RE = /(لازم|مطلوب|اعمل|متنساش|متنسوش|فكرني|فكّرني|ابعتلي|راجع|جهّز|حضّر|نفّذ|سلّم|deadline|todo|task)/i;
function openTasksFromChat() {
  if (!activeChat) return toast('افتح محادثة الأول');
  const msgs = loadedMsgsList().filter((m) => m.type === 'text' || (!m.type && m.text)).filter((m) => TASK_RE.test(String(m.text || ''))).slice(-15).reverse();
  if (!msgs.length) return openModal('مهام من المحادثة', '<p class="muted small">مفيش رسايل شكلها مهمة في اللي محمّل دلوقتي. (بندوّر على كلمات زي «لازم/ابعتلي/متنساش/راجع».)</p>', 'تمام', closeModal);
  const rows = msgs.map((m) => '<button type="button" class="task-open" data-mid="' + esc(m.id) + '" style="display:block;width:100%;text-align:start;background:#16233a;border:1px solid #22304a;border-radius:12px;padding:9px 11px;margin:6px 0;color:#e7eef7">' +
    '<span class="muted small">' + esc(m.from === me.uid ? 'أنا' : 'الطرف التاني') + '</span><br>' + esc(String(m.text || '').slice(0, 110)) + '</button>').join('');
  openModal('مهام من المحادثة', '<p class="muted small" style="margin-top:0">' + msgs.length + ' رسالة شكلها مهمة — دوس عليها تروح لها.</p>' + rows, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.task-open').forEach((b) => b.addEventListener('click', () => {
    const mid = b.dataset.mid;
    closeModal();
    setTimeout(() => { try { jumpToMessage(mid); } catch (e) {} }, 200);
  }));
}
/* ---------- Q&A وطلب مساعدة ---------- */
const HELP_ITEMS = [
  { q: 'الإشعارات مش بتوصل', a: 'من الإعدادات ⇒ الإشعارات: اتأكد إن إذن المتصفح مفتوح، وإن «كتم كل الإشعارات» مقفول، وإن مفيش نافذة «عدم الإزعاج» شغالة.', go: () => { closeModal(); openProfileModal('notifications'); } },
  { q: 'مش لاقي رسايل قديمة', a: 'لو المحادثة مؤرشفة هتلاقيها في «الأرشيف». ولو الرسالة اتخفت عندك، «الرسائل المخفية» في الإعدادات بترجّعها.', go: () => { closeModal(); const b = document.getElementById('archive-btn'); if (b) b.click(); } },
  { q: 'الصور مش بتحمّل', a: 'غالبًا «توفير الباقة» شغال — الصور بتتحمّل لما تدوس عليها. اقفله من صف «توفير الباقة».', go: () => { closeModal(); dataSaver = false; try { localStorage.setItem('dataSaver', '0'); } catch (e) {} toast('توفير الباقة اتقفل'); } },
  { q: 'المكالمة مش بتوصل', a: 'المكالمات محتاجة إذن الميكروفون/الكاميرا. لو الإذن مرفوض من المتصفح، افتح إعدادات الموقع واسمح، وبعدها جرّب تاني.', go: () => { closeModal(); toast('اسمح بالميكروفون والكاميرا من إعدادات المتصفح'); } },
  { q: 'مش قادر أدخل الحساب', a: 'لو نسيت الرقم السري للتطبيق: شاشة القفل فيها «نسيت الرقم؟» — الخروج والدخول تاني بيفتحه. ولو نسيت كلمة سر الحساب، محتاج مساعدة من الدعم.', go: () => { closeModal(); } },
  { q: 'الرسايل بتتمسح لوحدها', a: 'لو «مؤقت الاختفاء» شغال (افتراضي أو للمحادثة)، الرسايل الجديدة بتختفي بعد المدة. تقدر تقفله من خيارات المحادثة.', go: () => { closeModal(); cycleDefVanish(); } },
];
function openHelpCenter() {
  const rows = HELP_ITEMS.map((h, i) => '<div style="background:#16233a;border:1px solid #22304a;border-radius:12px;padding:10px 12px;margin:6px 0">' +
    '<b style="display:block;font-size:14px">' + esc(h.q) + '</b>' +
    '<span class="muted small" style="display:block;margin:4px 0 8px">' + esc(h.a) + '</span>' +
    '<button type="button" class="help-go" data-i="' + i + '" style="background:none;border:1px solid #33507c;color:#cfe1ff;border-radius:10px;padding:4px 10px;font-size:12px">وريني فين</button></div>').join('');
  openModal('Q&A وطلب مساعدة', '<p class="muted small" style="margin-top:0">أكتر ٦ حاجات بتتسأل — كل واحدة فيها خطوة عملية.</p>' + rows, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.help-go').forEach((b) => b.addEventListener('click', () => {
    const it = HELP_ITEMS[Number(b.dataset.i)];
    if (it && it.go) { try { it.go(); } catch (e) {} }
  }));
}
/* ---------- فولدرات بقواعد ---------- */
function folderRules() { return localList('dchat.folderRules').filter((r) => r && r.q && r.tag); }
function autoTagFor(c) {
  const rules = folderRules();
  if (!rules.length || !c) return '';
  const hay = (String(c.name || '') + ' ' + String(c.lastMessage || '')).toLowerCase();
  for (const r of rules) { if (hay.indexOf(String(r.q).toLowerCase()) >= 0) return String(r.tag); }
  return '';
}
function openFolderRules() {
  const rules = folderRules();
  const rows = rules.length
    ? rules.map((r, i) => '<div style="display:flex;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.07)"><span style="flex:1 1 auto;min-width:0"><b>' + esc(r.tag) + '</b> <span class="muted small">← أي محادثة فيها «' + esc(r.q) + '»</span></span><button type="button" class="fr-del" data-i="' + i + '" style="background:none;border:0;color:#e5484d;font-size:12px">حذف</button></div>').join('')
    : '<p class="muted small">مفيش قواعد لسه. مثال: كلمة «مراجعة» ⇒ فولدر «عمل».</p>';
  openModal('فولدرات بقواعد',
    '<label class="field"><span>لو المحادثة فيها كلمة</span><input id="fr-q" maxlength="30" placeholder="مثال: مراجعة"></label>' +
    '<label class="field"><span>حطها في فولدر</span><input id="fr-tag" maxlength="20" placeholder="مثال: عمل"></label>' +
    '<p class="muted small">القاعدة بتتطبق على اللي ظاهر عندك بس (اسم المحادثة أو آخر رسالة) — مش بتغيّر حاجة على السيرفر.</p>' + rows, 'أضف قاعدة', async () => {
      const q = (document.getElementById('fr-q')?.value || '').trim();
      const tag = (document.getElementById('fr-tag')?.value || '').trim();
      if (!q || !tag) { toast('اكتب الكلمة واسم الفولدر'); return; }
      const list = folderRules().slice();
      if (list.some((r) => r.q === q && r.tag === tag)) { toast('القاعدة دي موجودة'); return; }
      list.push({ q, tag });
      localSaveList('dchat.folderRules', list.slice(0, 30));
      toast('اتضافت قاعدة: «' + q + '» ⇒ ' + tag);
      closeModal(); openFolderRules(); try { renderChats(); } catch (e) {}
    });
  document.querySelectorAll('.fr-del').forEach((b) => b.addEventListener('click', () => {
    const list = folderRules().slice(); const i = Number(b.dataset.i);
    const gone = list.splice(i, 1)[0];
    localSaveList('dchat.folderRules', list);
    toast('اتشالت قاعدة: ' + ((gone && gone.tag) || ''));
    closeModal(); openFolderRules(); try { renderChats(); } catch (e) {}
  }));
}
/* ---------- حماية الشاشة من اللقطات ---------- */
function shieldOn() { return !!(ux && ux.shield); }
function applyShield() {
  let ov = document.getElementById('privacy-shield');
  const want = shieldOn() && document.body.dataset.screen === '#screen-chat';
  if (!want) { if (ov) ov.remove(); return; }
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'privacy-shield';
    ov.style.cssText = 'position:fixed;inset:0;z-index:9998;background:#0b1220;color:#cfe1ff;display:grid;place-items:center;text-align:center;padding:24px;font-size:15px;line-height:1.7';
    ov.textContent = '🛡 الشاشة محمية — ارجع للتطبيق عشان تشوف المحادثة';
    document.body.appendChild(ov);
  }
}
function shieldHide() { const ov = document.getElementById('privacy-shield'); if (ov) ov.remove(); }
window.addEventListener('blur', () => { try { applyShield(); } catch (e) {} });
window.addEventListener('focus', () => { try { shieldHide(); } catch (e) {} });
document.addEventListener('visibilitychange', () => { try { if (document.hidden) applyShield(); else shieldHide(); } catch (e) {} });
/* ---------- قوالب جروبات جاهزة ---------- */
const GROUP_TEMPLATES = [
  { n: 'العيلة', d: 'أخبار البيت والمناسبات', w: 'أهلاً بيكم في جروب العيلة 👋' },
  { n: 'الشغل', d: 'تنسيق المهام اليومية', w: 'الجروب ده لتنسيق الشغل — أي مهمة تتكتب هنا.' },
  { n: 'الأصحاب', d: 'طلعات وتجمعات', w: 'يلا نتفق على الطلعة الجاية 🎉' },
  { n: 'دراسة', d: 'ملخصات ومواعيد', w: 'أي ملخص أو موعد مهم يتحط هنا.' },
  { n: 'مشروع', d: 'متابعة تنفيذ مشروع', w: 'بنبدأ المشروع — أي تحديث اكتبه هنا.' },
];
function openGroupTemplates() {
  const rows = GROUP_TEMPLATES.map((t, i) => '<button type="button" class="gt-use" data-i="' + i + '" style="display:block;width:100%;text-align:start;background:#16233a;border:1px solid #22304a;border-radius:12px;padding:10px 12px;margin:6px 0;color:#e7eef7">' +
    '<b style="display:block;font-size:14px">' + esc(t.n) + '</b><span class="muted small">' + esc(t.d) + '</span></button>').join('');
  openModal('قوالب جروبات جاهزة', '<p class="muted small" style="margin-top:0">اختار قالب — الاسم بيتحط في نافذة «جروب جديد» وتكمّل انت.</p>' + rows, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.gt-use').forEach((b) => b.addEventListener('click', () => {
    const t = GROUP_TEMPLATES[Number(b.dataset.i)];
    closeModal();
    if (!t) return;
    const nb = document.getElementById('new-group-row');
    if (nb) nb.click();
    setTimeout(() => {
      const nm = document.getElementById('group-name');
      if (nm) { nm.value = t.n; nm.focus(); }
      toast('القالب اتطبق — ضيف الأعضاء واضغط «اعمل الجروب»');
    }, 350);
  }));
}
/* ---------- ملف تعريفي مؤقت ---------- */
function tempProfile() { try { const v = JSON.parse(localStorage.getItem('dchat.tempProfile') || 'null'); return v && v.until ? v : null; } catch (e) { return null; } }
async function applyTempProfile() {
  const t = tempProfile();
  if (!t || !me || !me.uid) return;
  if (Date.now() < Number(t.until)) return;
  try {
    await saveProfile(me.uid, { name: t.origName || '', photoURL: t.origPhoto || '' });
    localStorage.removeItem('dchat.tempProfile');
    try { myProfile = Object.assign({}, myProfile || {}, { name: t.origName || '', photoURL: t.origPhoto || '' }); } catch (e) {}
    try { window.__paintOwnProfile && window.__paintOwnProfile(); } catch (e) {}
    toast('الملف المؤقت خلص — رجع اسمك وصورتك الأصليين');
  } catch (e) { console.warn('temp profile revert', String(e)); }
}
function openTempProfile() {
  const cur = tempProfile();
  const left = cur ? Math.max(0, Math.round((Number(cur.until) - Date.now()) / 60000)) : 0;
  openModal('ملف تعريفي مؤقت',
    '<p class="muted small" style="margin-top:0">اسم وصورة مؤقتين لفترة، وبعدها بيرجعوا لوحدهم للأصلي. ' +
    (cur ? ('<b>شغال دلوقتي — فاضل ' + left + ' دقيقة.</b>') : 'مقفول دلوقتي.') + '</p>' +
    '<label class="field"><span>الاسم المؤقت</span><input id="tp-name" maxlength="40" placeholder="اسم مؤقت"></label>' +
    '<label class="field"><span>المدة</span><select id="tp-hours" style="width:100%;box-sizing:border-box;padding:10px;border-radius:12px;background:#0b1220;color:#e6eefc;border:1px solid #22304a">' +
    '<option value="1">ساعة</option><option value="6">٦ ساعات</option><option value="24">يوم</option></select></label>' +
    (cur ? '<button class="btn ghost" id="tp-off" type="button" style="margin-top:8px">رجّع الأصلي دلوقتي</button>' : ''), 'احفظ', async () => {
      const nm = (document.getElementById('tp-name')?.value || '').trim();
      const h = Number(document.getElementById('tp-hours')?.value || 1);
      if (!nm) { toast('اكتب الاسم المؤقت'); return; }
      const orig = { origName: (myProfile && myProfile.name) || '', origPhoto: (myProfile && myProfile.photoURL) || '' };
      const untilMs = Date.now() + h * 3600000;
      try { localStorage.setItem('dchat.tempProfile', JSON.stringify({ until: untilMs, ...orig })); } catch (e) {}
      /* الوقت الأصلي بيتخزن على الحساب نفسه: الرجوع لازم يحصل من أي جهاز، مش من ذاكرة الجهاز اللي فعّله */
      await saveProfile(me.uid, { name: nm, tempProfile: { name: nm, photoURL: orig.origPhoto || '', origName: orig.origName, origPhoto: orig.origPhoto, until: untilMs } });
      try { myProfile = Object.assign({}, myProfile || {}, { name: nm }); } catch (e) {}
      try { window.__paintOwnProfile && window.__paintOwnProfile(); } catch (e) {}
      closeModal();
      toast('الاسم المؤقت شغال لمدة ' + (h === 1 ? 'ساعة' : h + ' ساعة'));
      try { tgRenderSettings(); } catch (e) {}
    });
  const off = document.getElementById('tp-off');
  if (off) off.addEventListener('click', async () => {
    const t = tempProfile();
    if (!t) return;
    try { localStorage.removeItem('dchat.tempProfile'); } catch (e) {}
    await saveProfile(me.uid, { name: t.origName || '', photoURL: t.origPhoto || '' });
    try { myProfile = Object.assign({}, myProfile || {}, { name: t.origName || '', photoURL: t.origPhoto || '' }); } catch (e) {}
    closeModal(); toast('رجعت للأصلي'); try { tgRenderSettings(); } catch (e) {}
  });
}
/* ---------- حزم ستيكرات ---------- */
const STICKER_PACKS = [
  { name: 'مزاج', items: ['😀', '😂', '😍', '😎', '🥳', '😴', '🤔', '😭'] },
  { name: 'شغل', items: ['👍', '👏', '🙏', '💪', '✅', '🔥', '⏰', '📌'] },
  { name: 'مناسبات', items: ['🎉', '🎂', '🌙', '🎈', '💐', '🤝', '☕', '🌟'] },
  { name: 'موسمي', items: ['🌙', '🎄', '🎁', '❄️', '🌸', '☀️', '🕋', '🎆'] },
];
function emojiToPng(emoji) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    ctx.font = '180px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(emoji, 128, 138);
    return c.toDataURL('image/png');
  } catch (e) { return ''; }
}
function openStickerPacks() {
  /* نفس القاعدة: آخر محادثة فتحتها تكفي لعرض الحزم من الإعدادات */
  const _stkCid = (activeChat && activeChat.id) || (function () { try { return localStorage.getItem('dchat.lastChat') || ''; } catch (e) { return ''; } })();
  if (!_stkCid) return toast('افتح محادثة الأول');
  const packs = STICKER_PACKS.map((p, pi) => '<p class="muted small" style="margin:8px 0 2px">' + esc(p.name) + '</p><div style="display:flex;flex-wrap:wrap;gap:6px">' +
    p.items.map((e, i) => '<button type="button" class="stk-pick" data-p="' + pi + '" data-i="' + i + '" style="width:52px;height:52px;font-size:30px;background:#16233a;border:1px solid #22304a;border-radius:12px">' + e + '</button>').join('') + '</div>').join('');
  openModal('حزم ستيكرات', '<p class="muted small" style="margin-top:0">دوس على أي ستيكر يتبعت في المحادثة.</p>' + packs, 'تمام', async () => { closeModal(); });
  document.querySelectorAll('.stk-pick').forEach((b) => b.addEventListener('click', async () => {
    const pack = STICKER_PACKS[Number(b.dataset.p)];
    const emoji = pack && pack.items[Number(b.dataset.i)];
    if (!emoji) return;
    closeModal();
    const data = emojiToPng(emoji);
    if (!data) return toast('مش قادر أجهّز الستيكر');
    try { await sendStickerData(data); } catch (e) { toast('الستيكر مابعتش'); }
  }));
}
/* ---------- وضع طيران للشات ---------- */
function toggleChatAirplane() {
  ux.airplane = !ux.airplane; uxSave(); applyUx();
  if (ux.airplane) toast('وضع الطيران اتفتح — الرسايل هتستنى في الطابور');
  else { toast('وضع الطيران اتقفل'); try { flushOutbox(true); } catch (e) {} }
}
document.addEventListener('input', (e) => {
  if (!e.target || e.target.id !== 'msg-input') return;
  try { paintDictHint(); } catch (err) {}
  try { paintClarityHint(); } catch (err) {}
}, true);

function applyReduceMotion() {
  document.documentElement.classList.toggle('reduce-motion', !!ux.reduceMotion);
}

let openChatGen = 0;
/* ---------- دفعة ٢٧ ديسمبر: ١٢ بند ظاهرين في الإعدادات ---------- */
function DCget(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function DCset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
function unreadTotal() {
  try { return (allChats || []).reduce((a, c) => a + Number(((c.unread || {})[me.uid]) || 0), 0); } catch (e) { return 0; }
}
function smartAlbums() {
  const out = {};
  try {
    ((lastMessagesSnap && lastMessagesSnap.docs) || []).forEach((d) => {
      const m = d.data() || {};
      const isMedia = m.type === 'album' ? true : !!(m.file || m.type === 'file' || m.type === 'image');
      if (!isMedia || !m.ts) return;
      let when = null;
      try { when = m.ts.toDate ? m.ts.toDate() : new Date(Number(m.ts.seconds) * 1000); } catch (e) { return; }
      if (!when || isNaN(when.getTime())) return;
      const k = when.getFullYear() + '-' + String(when.getMonth() + 1).padStart(2, '0');
      out[k] = (out[k] || 0) + 1;
    });
  } catch (e) {}
  return Object.keys(out).sort().reverse().map((k) => ({ key: k, n: out[k] }));
}
/* المحادثات اللي عليها أولوية بتطلع فوق القائمة — نفس ترتيب السيرفر بعد كده */
function chatOrder() {
  try {
    const pr = DCget('dcPriority', []);
    if (!pr.length) return allChats;
    return (allChats || []).slice().sort((a, b) => (pr.indexOf(b.id) >= 0 ? 1 : 0) - (pr.indexOf(a.id) >= 0 ? 1 : 0));
  } catch (e) { return allChats; }
}
function openPersonalDictionary() {
  const words = DCget('dcDict', []);
  openModal('القاموس الشخصي',
    '<p class="muted small">الكلمات دي التطبيق بيعتبرها صحيحة: مش هيصحّحها.</p>' +
    '<label class="field"><span>كلمة جديدة</span><input id="dict-new" type="text" maxlength="30" placeholder="اكتب كلمة"></label>' +
    '<div id="dict-list">' + (words.length ? words.map((w, i) => '<div class="prof-row"><b>' + esc(w) + '</b><button type="button" class="btn ghost" data-dict="' + i + '">امسح</button></div>').join('') : '<p class="muted small" id="dict-empty">مفيش كلمات لسه.</p>') + '</div>',
    'ضيف', () => {
      const el2 = document.getElementById('dict-new');
      const w = String((el2 && el2.value) || '').trim();
      if (!w) { toast('اكتب كلمة'); return; }
      const cur = DCget('dcDict', []);
      if (cur.indexOf(w) < 0) cur.push(w);
      DCset('dcDict', cur.slice(-200));
      openPersonalDictionary();
    });
  document.querySelectorAll('[data-dict]').forEach((b) => b.addEventListener('click', () => {
    const cur = DCget('dcDict', []); cur.splice(Number(b.getAttribute('data-dict')), 1); DCset('dcDict', cur);
    openPersonalDictionary();
  }));
}
/* مؤقت التركيز بيمسك كتم الكل طول ما شغال، وبيرجّعه زي ما كان بعده */
function applyFocusMute() {
  try {
    const t = DCget('dcFocus', null);
    const on = !!(t && t.until && t.until > Date.now());
    if (on && !ux.muteAll) { ux._beforeFocus = false; ux.muteAll = true; uxSave(); applyUx(); }
    else if (!on && ux.muteAll && ux._beforeFocus === false) { ux.muteAll = false; uxSave(); applyUx(); ux._beforeFocus = null; }
  } catch (e) {}
}
function openFocusTimer() {
  const t = DCget('dcFocus', null);
  const left = t && t.until ? Math.max(0, Math.round((t.until - Date.now()) / 60000)) : 0;
  openModal('مؤقت التركيز',
    '<p class="muted small">٢٥ دقيقة تركيز: الإشعارات بتتسكت والتطبيق بيفضل على المحادثة اللي انت فيها.</p>' +
    '<div class="prof-card"><div class="prof-row"><b id="focus-left">' + (left ? (left + ' دقيقة فاضلة') : 'مقفول') + '</b><span>الحالة</span></div></div>',
    left ? 'اقفل المؤقت' : 'ابدأ ٢٥ دقيقة', () => {
      if (left) { DCset('dcFocus', null); applyFocusMute(); toast('اتقفل مؤقت التركيز'); }
      else { DCset('dcFocus', { until: Date.now() + 25 * 60000 }); applyFocusMute(); toast('٢٥ دقيقة تركيز — يلا'); }
      try { tgRenderSettings(); } catch (e) {}
    });
}
function openDayLog() {
  const log = DCget('dcDayLog', {});
  const day = new Date().toISOString().slice(0, 10);
  const t = log[day] || { sent: 0, chats: 0 };
  const days = Object.keys(log).sort().reverse().slice(0, 5);
  openModal('سجل اليوم',
    '<p class="muted small">اللي عملته النهاردة على الجهاز ده.</p>' +
    '<div class="prof-card"><div class="prof-row"><b>' + (t.sent || 0) + '</b><span>رسالة بعتّها النهاردة</span></div>' +
    '<div class="prof-row"><b>' + (t.chats || 0) + '</b><span>محادثة فتحتها النهاردة</span></div>' +
    days.map((d) => '<div class="prof-row"><b>' + ((log[d] || {}).sent || 0) + '</b><span>' + esc(d) + '</span></div>').join('') + '</div>');
}
function openAnonBox() {
  const list = DCget('dcAnon', []);
  openModal('صندوق اقتراحات مجهول',
    '<p class="muted small">مفيش اسم ولا رقم، و<b>مفيش إرسال</b>: الاقتراح بيتحفظ على جهازك انت بس.</p>' +
    '<label class="field"><span>اقتراحك</span><input id="anon-txt" type="text" maxlength="200" placeholder="اكتب اقتراح"></label>' +
    '<p class="muted small" id="anon-count">' + list.length + ' اقتراح محفوظ</p>',
    'ابعت', () => {
      const el2 = document.getElementById('anon-txt');
      const t = String((el2 && el2.value) || '').trim();
      if (!t) { toast('اكتب اقتراح'); return; }
      const cur = DCget('dcAnon', []); cur.push({ t, at: Date.now() }); DCset('dcAnon', cur.slice(-50));
      openAnonBox();
      toast('وصل — من غير اسمك');
    });
}
function openTicketForm() {
  const list = DCget('dcTickets', []);
  openModal('شكاوى واقتراحات',
    '<p class="muted small">كل شكوى بتاخد رقم تذكرة تقدر تتابع بيه.</p>' +
    '<label class="field"><span>الموضوع</span><input id="tkt-txt" type="text" maxlength="200" placeholder="اكتب الشكوى"></label>' +
    '<div class="prof-card" id="tkt-list">' + (list.length ? list.slice(-5).reverse().map((x) => '<div class="prof-row"><b dir="ltr">' + esc(x.id) + '</b><span>' + esc(x.t) + '</span></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش تذاكر لسه</span></div>') + '</div>',
    'ابعت', () => {
      const el2 = document.getElementById('tkt-txt');
      const t = String((el2 && el2.value) || '').trim();
      if (!t) { toast('اكتب الشكوى'); return; }
      const id = 'T-' + Date.now().toString(36).toUpperCase().slice(-6);
      const cur = DCget('dcTickets', []); cur.push({ id, t, at: Date.now() }); DCset('dcTickets', cur.slice(-50));
      /* بتتكتب كمان في حسابك على السيرفر (users/<uid>/private/feedback) — القواعد بتسمح للمالك بس */
      try {
        setDoc(doc(db, 'users', me.uid, 'private', 'feedback'), { tickets: cur.slice(-50), updatedAt: serverTimestamp() }, { merge: true })
          .then(() => toast('اتسجلت — رقم التذكرة ' + id + ' (في حسابك)'))
          .catch(() => toast('اتسجلت على الجهاز — رقم ' + id));
      } catch (e) { toast('اتسجلت على الجهاز — رقم ' + id); }
      openTicketForm();
    });
}
function openContinueNav() {
  const last = DCget('dcLastChat', null);
  if (!last || !last.id) {
    openModal('كمّل من حيث ما وقفت', '<p class="muted small" id="cont-empty">لسه مفتحتش محادثة. أول ما تفتح واحدة هتظهر هنا.</p>');
    return;
  }
  const ch = (allChats || []).find((c) => c.id === last.id);
  const name = (ch && ch.name) || last.name || 'محادثة';
  openModal('كمّل من حيث ما وقفت',
    '<p class="muted small">آخر محادثة فتحتها:</p><div class="prof-card"><div class="prof-row"><b>' + esc(name) + '</b><span>' + esc(last.at ? new Date(last.at).toLocaleString('ar-EG-u-nu-latn') : '') + '</span></div></div>',
    'افتح', () => { closeModal(); try { openChat(last.id, last.peerUid || '', name); } catch (e) { toast('مش قادر أفتحها'); } });
}
function openUnreadDigest() {
  const rows2 = (allChats || []).map((c) => ({ id: c.id, n: Number(((c.unread || {})[me.uid]) || 0), name: c.name || 'محادثة' }))
    .filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 5);
  const total = unreadTotal();
  openModal('تذكير الرسائل غير المقروءة',
    '<div class="prof-card"><div class="prof-row"><b>' + total + '</b><span>رسالة مش مقروءة في كل المحادثات</span></div>' +
    (rows2.length ? rows2.map((r) => '<div class="prof-row"><b>' + r.n + '</b><span>' + esc(r.name) + '</span></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>كله مقروء</span></div>') + '</div>');
}
function openPerChatSettings() {
  /* لو مفيش محادثة مفتوحة بنستخدم أول محادثة في القايمة — الإعداد بيفضل مربوط بيها */
  const target = activeChat || (allChats || [])[0];
  if (!target) { toast('مفيش محادثات لسه'); return; }
  const key = 'dcChatCfg:' + target.id;
  const cfg = DCget(key, { mute: false, accent: '' });
  const save = (patch2) => { const next = Object.assign({}, DCget(key, { mute: false, accent: '' }), patch2); DCset(key, next); toast('اتحفظ للمحادثة دي بس'); };
  openModal('إعدادات المحادثة',
    '<p class="muted small">الإعدادات دي تخص المحادثة دي لوحدها: ' + esc(target.name || 'محادثة') + '</p>' +
    '<label class="toggle-row"><input type="checkbox" id="chat-mute" ' + (cfg.mute ? 'checked' : '') + '> <span>كتم إشعارات المحادثة دي</span></label>' +
    '<label class="field"><span>لون الرسايل (اختياري)</span><input id="chat-accent" type="text" maxlength="7" dir="ltr" placeholder="#5eead4" value="' + esc(cfg.accent || '') + '"></label>',
    'احفظ', () => {
      const m = document.getElementById('chat-mute');
      const a = document.getElementById('chat-accent');
      save({ mute: !!(m && m.checked), accent: String((a && a.value) || '').trim() });
    });
}
async function openSmartAlbums() {
  let al = smartAlbums();
  if (!al.length) {
    /* مفيش رسايل محمّلة (اتفتح من الإعدادات): نجيب رسايل آخر محادثة قبل ما نقول «مفيش» */
    try {
      const _last = DCget('dcLastChat', null);
      const cid = (activeChat && activeChat.id) || (_last && _last.id) || '';
      if (cid) {
        const snap = await getDocs(query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), limit(300)));
        const acc = {};
        snap.forEach((d) => {
          const m = d.data() || {};
          const isMedia = m.type === 'album' ? true : !!(m.file || m.type === 'file' || m.type === 'image');
          if (!isMedia || !m.ts) return;
          let when = null;
          try { when = m.ts.toDate ? m.ts.toDate() : new Date(Number(m.ts.seconds) * 1000); } catch (e) { return; }
          if (!when || isNaN(when.getTime())) return;
          const k = when.getFullYear() + '-' + String(when.getMonth() + 1).padStart(2, '0');
          acc[k] = (acc[k] || 0) + 1;
        });
        al = Object.keys(acc).sort().reverse().map((k) => ({ key: k, n: acc[k] }));
      }
    } catch (e) {}
  }
  openModal('ألبومات ذكية',
    '<p class="muted small">وسائط المحادثة متجمّعة بالشهر لوحدها.</p>' +
    '<div class="prof-card" id="album-list">' + (al.length ? al.map((x) => '<div class="prof-row"><b>' + x.n + ' وسيط</b><span>' + esc(x.key) + '</span></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش وسائط في الرسايل المحمّلة</span></div>') + '</div>');
}
function openSavedList() {
  const ids = Array.from(starredIds || []).slice(-20);
  const saved = ((myProfile && Array.isArray(myProfile.starred)) ? myProfile.starred : []).filter(Boolean);
  const items = ids.map((id) => {
    const sv = saved.find((x) => x && x.id === id) || {};
    const d = ((lastMessagesSnap && lastMessagesSnap.docs) || []).find((x) => x.id === id);
    const m = d ? (d.data() || {}) : {};
    const txt = String(m.text || sv.text || m.type || 'رسالة').slice(0, 40);
    const when = m.ts ? fmtTime(m.ts) : (sv.ts ? new Date(Number(sv.ts)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
    return '<div class="prof-row"><b>' + esc(txt) + '</b><span>' + esc(when) + '</span></div>';
  }).join('');
  openModal('الرسائل المحفوظة',
    '<p class="muted small">' + ids.length + ' رسالة محفوظة بنجمة.</p>' +
    '<div class="prof-card">' + (items || '<div class="prof-row"><b>مفيش</b><span>لسه مفيش رسالة محفوظة</span></div>') + '</div>');
}
function openProfileCard() {
  const p = myProfile || {};
  const phone = p.phone || '';
  openModal('بطاقة تعريفك',
    '<div class="prof-card"><div class="prof-row"><b>' + esc(p.name || 'بدون اسم') + '</b><span>الاسم</span></div>' +
    '<div class="prof-row"><b dir="ltr">' + esc(phone ? prettyPhone(phone) : '—') + '</b><span>الرقم</span></div>' +
    '<div class="prof-row"><b dir="ltr">' + esc(p.username ? '@' + p.username : '—') + '</b><span>اسم المستخدم</span></div></div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button type="button" class="btn" id="card-copy-name">انسخ الاسم</button>' +
    '<button type="button" class="btn" id="card-copy-phone">انسخ الرقم</button>' +
    '<button type="button" class="btn" id="card-share">شارك</button></div>',
    'تمام', () => closeModal());
  const cn = document.getElementById('card-copy-name'); if (cn) cn.onclick = async () => { await copyText(String(p.name || '')); toast('اتنسخ الاسم'); };
  const cp = document.getElementById('card-copy-phone'); if (cp) cp.onclick = async () => { await copyText(String(phone || '')); toast('اتنسخ الرقم'); };
  const sh = document.getElementById('card-share'); if (sh) sh.onclick = () => { try { shareApp(); } catch (e) {} };
}
/* ---------- قفل محادثة بكلمة سر + وسوم الرسايل ---------- */
const unlockedPins = {};
function askPin(chatId, peerUid, label, meta) {
  openModal('المحادثة مقفولة',
    '<p class="muted small">المحادثة دي عليها كلمة سر.</p>' +
    '<label class="field"><span>كلمة السر</span><input id="pin-in" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>',
    'افتح', () => {
      const v = String((document.getElementById('pin-in') || {}).value || '');
      if (pinHash(v) !== DCget('dcPin:' + chatId, '')) { toast('كلمة السر غلط'); return; }
      unlockedPins[chatId] = true;
      closeModal();
      openChat(chatId, peerUid, label, meta);
    });
}
window.__dcAskPinOpen = (id, peer, label) => { try { askPin(id, peer, label, null); return true; } catch (e) { return false; } };

function openWorkHours() {
  const c = workHoursGet() || { from: '09:00', to: '17:00' };
  openModal('رد آلي خارج أوقات العمل',
    '<p class="muted small">جوه الوقت ده التطبيق مايردّش آليًا. برّاه بيرد بالرسالة اللي في «رد آلي».</p>' +
    '<label class="field"><span>من</span><input id="wh-from" type="time" value="' + esc(c.from) + '"></label>' +
    '<label class="field"><span>لحد</span><input id="wh-to" type="time" value="' + esc(c.to) + '"></label>',
    'احفظ', async () => {
      const f = String((document.getElementById('wh-from') || {}).value || '');
      const t = String((document.getElementById('wh-to') || {}).value || '');
      if (!f || !t) { toast('ظبط الوقتين'); return; }
      await workHoursSet(f, t);
      toast('اتحفظت أوقات العمل');
      try { tgRenderSettings(); } catch (e) {}
    });
}
function openChatPin() {
  const target = activeChat || (allChats || [])[0];
  if (!target) { toast('مفيش محادثات لسه'); return; }
  const has = !!DCget('dcPin:' + target.id, '');
  openModal('كلمة مرور للمحادثة',
    '<p class="muted small">' + esc(target.name || 'محادثة') + ' — القفل على الجهاز ده.</p>' +
    '<label class="field"><span>' + (has ? 'كلمة سر جديدة (فاضي = شيل القفل)' : 'كلمة سر (أرقام أو حروف)') + '</span><input id="pin-set" type="password" maxlength="8" autocomplete="off"></label>',
    'احفظ', () => {
      const v = String((document.getElementById('pin-set') || {}).value || '');
      if (!v) { try { localStorage.removeItem('dcPin:' + target.id); } catch (e) {} toast('اتشال القفل'); return; }
      DCset('dcPin:' + target.id, pinHash(v));
      delete unlockedPins[target.id];
      toast('اتقفلت المحادثة');
    });
}
function openMsgTags() {
  const target = activeChat || (allChats || [])[0];
  if (!target) { toast('مفيش محادثات لسه'); return; }
  const key = 'dcTags:' + target.id;
  const tags = DCget(key, {});
  const docs = ((lastMessagesSnap && lastMessagesSnap.docs) || []).slice(-40);
  const last = docs.length ? docs[docs.length - 1] : null;
  /* مفيش رسايل محمّلة؟ الوسم بيتحط على المحادثة نفسها بدل ما الميزة تقف */
  const tagKey = last ? last.id : ('chat:' + target.id);
  const lastText = last ? String((last.data() || {}).text || (last.data() || {}).type || 'رسالة').slice(0, 40) : 'المحادثة كلها';
  const list = Object.keys(tags).map((id) => '<div class="prof-row"><b>' + esc(tags[id]) + '</b><span dir="ltr">' + esc(id.slice(0, 12)) + '</span></div>').join('');
  openModal('وسوم الرسايل',
    '<p class="muted small">وسم بيخليك تلاقي الرسالة بعدين. الوسوم على الجهاز.</p>' +
    '<label class="field"><span>وسم لآخر رسالة: ' + esc(lastText) + '</span><input id="tag-txt" type="text" maxlength="20" placeholder="مثال: مهم"></label>' +
    '<div class="prof-card" id="tag-list">' + (list || '<div class="prof-row"><b>مفيش</b><span>مفيش وسوم لسه</span></div>') + '</div>',
    'وسم', () => {
      const v = String((document.getElementById('tag-txt') || {}).value || '').trim();
      if (!v) { toast('اكتب وسم'); return; }
      const cur = DCget(key, {}); cur[tagKey] = v; DCset(key, cur);
      openMsgTags();
      toast('اتوسمت');
    });
}
/* ---------- دفعة ٤: ١٠ بنود ---------- */
/* ---------- دفعة ٥: ١٠ بنود ---------- */
/* المثبتات المحلية: بتتحفظ على الجهاز (dcPins:<chatId>) وبتتعرض في بار فوق المحادثة.
   التثبيت ده على الجهاز بس — مش مثبت على السيرفر زي pinnedMessage. */
function dcPinText(entry, docs) {
  if (entry && typeof entry === 'object') return String(entry.text || entry.id || 'رسالة');
  const id = String(entry || '');
  const d = (docs || []).find((x) => x.id === id);
  if (d) { const m = d.data() || {}; return String(m.text || m.type || 'رسالة'); }
  return 'رسالة مثبتة';
}
function dcPinsOf(chatId) { return DCget('dcPins:' + (chatId || ''), []) || []; }
function dcPinId(entry) { return (entry && typeof entry === 'object') ? String(entry.id || '') : String(entry || ''); }
function renderLocalPins() {
  const bar = document.getElementById('local-pins-bar');
  const txt = document.getElementById('local-pins-text');
  if (!bar || !txt) return;
  const cid = activeChat && activeChat.id;
  const pins = cid ? dcPinsOf(cid) : [];
  if (!pins.length) { bar.hidden = true; txt.textContent = ''; return; }
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  const first = dcPinText(pins[pins.length - 1], docs);
  txt.textContent = (pins.length > 1 ? ('+' + (pins.length - 1) + ' · ') : '') + first.slice(0, 90);
  bar.hidden = false;
}
window.__dcPinBar = () => {
  const bar = document.getElementById('local-pins-bar');
  const msg = document.getElementById('messages');
  if (!bar || !msg) return null;
  const b = bar.getBoundingClientRect(), m = msg.getBoundingClientRect();
  const t = document.getElementById('local-pins-text');
  return { hidden: !!bar.hidden, text: (t && t.textContent) || '', barBottom: b.bottom, msgTop: m.top, height: b.height, above: (!bar.hidden && b.height > 0 && b.bottom <= m.top + 1) };
};
async function dchatPins() {
  const _lc = DCget('dcLastChat', null);
  const t = activeChat || (_lc && _lc.id ? (allChats || []).find((c) => c.id === _lc.id) : null) || (allChats || [])[0];
  if (!t) { toast('مفيش محادثات'); return; }
  const key = 'dcPins:' + t.id;
  const pins = dcPinsOf(t.id);
  let docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  if (!docs.length) { try { docs = (await dcLastChatDocs()).docs; } catch (e) {} }
  const last = docs.length ? docs[docs.length - 1] : null;
  const list = pins.map((en, i) => {
    const txt = dcPinText(en, docs).slice(0, 40);
    return '<div class="prof-row"><b>' + (i + 1) + '. ' + esc(txt) + '</b><button type="button" class="btn ghost" data-unpin="' + i + '">شيل</button></div>';
  }).join('');
  openModal('تثبيت أكثر من رسالة',
    '<p class="muted small">' + pins.length + ' رسالة مثبتة في المحادثة دي. <b>التثبيت على الجهاز ده</b> — مش مثبت على السيرفر.</p>' +
    '<div class="prof-card">' + (list || '<div class="prof-row"><b>مفيش</b><span>لسه مفيش رسالة مثبتة</span></div>') + '</div>' +
    (last ? '' : '<p class="muted small">افتح المحادثة الأول عشان تثبّت آخر رسالة.</p>'),
    last ? 'ثبّت آخر رسالة' : 'تمام', () => {
      if (!last) { closeModal(); return; }
      const cur = dcPinsOf(t.id);
      if (!cur.some((x) => dcPinId(x) === last.id)) {
        const m = last.data() || {};
        cur.push({ id: last.id, text: String(m.text || m.type || 'رسالة').slice(0, 80) });
      }
      DCset(key, cur.slice(-20));
      renderLocalPins();
      dchatPins();
    });
  document.querySelectorAll('[data-unpin]').forEach((b) => b.addEventListener('click', () => {
    const cur = dcPinsOf(t.id); cur.splice(Number(b.getAttribute('data-unpin')), 1); DCset(key, cur); renderLocalPins(); dchatPins();
  }));
}
window.__dcPinCount = () => { const t = activeChat || (allChats || [])[0]; return t ? DCget('dcPins:' + t.id, []).length : -1; };

/* مفاتيح النسخة الاحتياطية: كل إعدادات dchat.* و dc* (تذكيرات، وسوم، خط، HD، مثبتات…)،
   ومش بناخد المؤقت (tr: / cache: / المسودات) ولا مكتبة الملصقات الكبيرة. */
function dcBackupKeep(k) {
  if (!k) return false;
  if (k.indexOf('tr:') === 0 || k.indexOf('draft:') === 0 || k.indexOf('cache:') === 0) return false;
  if (k.indexOf('stkLib') === 0) return false;
  return k.indexOf('dchat.') === 0 || k.indexOf('dc') === 0 || k === 'dataSaver';
}
function dchatSettingsSnapshot() {
  const data = {};
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (dcBackupKeep(k)) data[k] = localStorage.getItem(k); } } catch (e) {}
  return data;
}
/* بعد أي استيراد: الإعدادات المحمّلة في الذاكرة بتتقري من جديد وتتطبق،
   وإلا الملف بيرجع على الريلود بس. */
function dcApplyRestored() {
  try {
    ux = Object.assign({}, UX_DEFAULT, (() => { try { return JSON.parse(localStorage.getItem('dchat.ux') || '{}') || {}; } catch (e) { return {}; } })());
    applyUx();
  } catch (e) {}
  try { dchatApplyFont(); } catch (e) {}
  try { dchatApplyBlur(); } catch (e) {}
  try { applySkin(); } catch (e) {}
}
function dchatSettingsRestore(json) {
  let data = null;
  try { data = JSON.parse(json); } catch (e) { return -1; }
  /* تحقق الشكل قبل أي كتابة: كائن عادي، مفاتيح إعدادات، قيم نصية، ومفيش قيمة ضخمة */
  if (!data || typeof data !== 'object' || Array.isArray(data)) return -1;
  const keys = Object.keys(data).filter((k) => dcBackupKeep(k) && typeof data[k] === 'string');
  if (!keys.length) return -1;
  if (keys.some((k) => String(data[k]).length > 200000)) return -1;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'dchat.ux' || k.indexOf('dchat.ux.') === 0) {
      try { const v = JSON.parse(data[k]); if (!v || typeof v !== 'object' || Array.isArray(v)) return -1; } catch (e) { return -1; }
    }
  }
  let n = 0;
  keys.forEach((k) => { try { localStorage.setItem(k, data[k]); n++; } catch (e) {} });
  if (n > 0) dcApplyRestored();
  return n;
}
window.__dcBackupKeys = () => Object.keys(dchatSettingsSnapshot());
window.__dcBackupJson = () => JSON.stringify(dchatSettingsSnapshot());
window.__dcBackupRestore = (json) => dchatSettingsRestore(json);
function dchatSettingsExport() {
  const data = dchatSettingsSnapshot();
  const json = JSON.stringify(data, null, 1);
  openModal('نسخ احتياطي للإعدادات',
    '<p class="muted small">' + Object.keys(data).length + ' مفتاح · ' + json.length + ' حرف. بيشمل إعدادات dchat.* و dc* (تذكيرات، وسوم، خط، HD، مثبتات). مش بيشمل المسودات ولا الكاش. بينزل ملف على جهازك.</p>' +
    '<div class="prof-card"><div class="prof-row"><b>' + Object.keys(data).length + '</b><span>مفتاح محفوظ</span></div></div>' +
    '<button class="btn ghost" id="dcbk-import" type="button" style="margin-top:8px">استورد ملف</button>' +
    '<input id="dcbk-file" type="file" accept="application/json,.json" hidden>',
    'نزّل الملف', () => {
      try {
        const blob = new Blob([json], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'dchat-settings-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        toast('اتنزّل الملف');
      } catch (e) { toast('التنزيل مامشيش'); }
    });
  const im = document.getElementById('dcbk-import');
  const fi = document.getElementById('dcbk-file');
  if (im && fi) {
    im.addEventListener('click', () => fi.click());
    fi.addEventListener('change', async () => {
      const f = fi.files && fi.files[0];
      fi.value = '';
      if (!f) return;
      const n = dchatSettingsRestore(await f.text());
      closeModal();
      toast(n > 0 ? ('اترجعت ' + n + ' إعداد') : 'الملف مش صالح');
      try { tgRenderSettings(); } catch (e) {}
    });
  }
}
window.__dcExportSize = () => {
  try { const d = dchatSettingsSnapshot(); return Object.keys(d).reduce((n, k) => n + (d[k] || '').length, 0); } catch (e) { return -1; }
};


/* ---------- دفعة ٦ (أ): ٥ بنود ---------- */
/* رسايل آخر محادثة اتفتحت. لو مفيش محادثة مفتوحة (زي ما بتوصل من الإعدادات) بنجيبها من فايرستور */
let _dcLastDocsCache = null;   /* { cid, at, docs } — كاش دقيقة عشان فتح ٣ شاشات مايبعتش ٣×٣٠٠ قراءة */
let _dcLastDocsFetches = 0;
try { window.__dcLastDocsFetches = () => _dcLastDocsFetches; } catch (e) {}
async function dcLastChatDocs() {
  if (activeChat && lastMessagesSnap && lastMessagesSnap.docs && lastMessagesSnap.docs.length) {
    return { chat: activeChat, docs: lastMessagesSnap.docs };
  }
  const _last = DCget('dcLastChat', null);
  const cid = (activeChat && activeChat.id) || (_last && _last.id) || '';
  if (!cid) return { chat: null, docs: [] };
  const chat = activeChat || (allChats || []).find((c) => c.id === cid) || { id: cid, name: (_last && _last.name) || '' };
  const now = Date.now();
  if (_dcLastDocsCache && _dcLastDocsCache.cid === cid && (now - _dcLastDocsCache.at) < 60000) {
    return { chat, docs: _dcLastDocsCache.docs };
  }
  try {
    _dcLastDocsFetches++;
    const snap = await getDocs(query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), limit(300)));
    _dcLastDocsCache = { cid, at: now, docs: snap.docs };
    return { chat, docs: snap.docs };
  } catch (e) { return { chat, docs: [] }; }
}
/* ---------- تاريخ المحادثة كامل: مسار واحد للبحث والتصدير والتقويم والقفز ---------- */
const dcHistCache = { cid: '', at: 0, max: 0, docs: [] };
async function dcAllMessages(chatId, max = 5000, onPage) {
  const out = [];
  let cursor = null;
  while (out.length < max) {
    const parts = [collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'desc'), limit(500)];
    if (cursor) parts.push(startAfter(cursor));
    const snap = await getDocs(query(...parts));
    if (!snap.docs.length) break;
    snap.docs.forEach((d) => out.push(d));
    cursor = snap.docs[snap.docs.length - 1];
    if (onPage) { try { onPage(out.length); } catch (e) {} }
    if (snap.docs.length < 500) break;
  }
  return out.slice(0, max);
}
async function dcHistory(chatId, opts) {
  const o = opts || {};
  const now = Date.now();
  const want = o.max || 5000;
  /* الكاش بيخدم بس لو اللي فيه يغطّي المطلوب — طلب أكبر من المخزّن لازم يقرا من جديد */
  if (!o.force && dcHistCache.cid === chatId && now - dcHistCache.at < 120000 && dcHistCache.docs.length && dcHistCache.max >= want) return dcHistCache.docs;
  const docs = await dcAllMessages(chatId, want, o.onPage);
  dcHistCache.cid = chatId; dcHistCache.at = Date.now(); dcHistCache.max = want; dcHistCache.docs = docs;
  return docs;
}
window.__dcHistoryCount = () => (dcHistCache.docs || []).length;
window.__dcReadsTotal = () => readStats.docs;
window.__dcHistCacheCid = () => dcHistCache.cid;
function dcDocs() { return (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || []; }
function dcMsgText(d) { const m = (d && d.data) ? d.data() : (d || {}); return String(m.text || ''); }

/* ١) معرض روابط مرئي */
function dcLinkList() {
  const re = /(https?:\/\/[^\s<>"']+)/g;
  const seen = [], out = [];
  dcDocs().forEach((d) => {
    const t = dcMsgText(d);
    const mm = t.match(re) || [];
    mm.forEach((u) => { if (seen.indexOf(u) < 0) { seen.push(u); out.push(u); } });
  });
  return out;
}
window.__dcLinkCount = () => dcLinkList().length;
function dcLinkRow(u) {
  const url = String(u);
  let host = '';
  try { host = new URL(url).host; } catch (e) { host = ''; }
  return '<a class="prof-row dc-link-row" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
    '<b>' + esc(url.slice(0, 46)) + '</b><span>' + esc(host) + '</span></a>';
}
function dchatLinkGallery() {
  const links = dcLinkList();
  openModal('روابط المحادثة',
    '<p class="muted small">' + links.length + ' رابط في الرسايل المحمّلة. دوس على أي رابط يفتح في تاب جديد.</p>' +
    '<div class="prof-card">' + (links.length
      ? links.map(dcLinkRow).join('')
      : '<div class="prof-row"><b>مفيش</b><span>مفيش روابط في الرسايل المحمّلة</span></div>') + '</div>');
}

/* ٢) تحليل جودة النقاش والتوتر — على الجهاز من كلمات الرسايل المحمّلة */
const TONE_NEG = ['مش عايز', 'زعلان', 'سيء', 'وحش', 'كره', 'غاضب', 'تعبان', 'مضايق', 'زفت', 'سخيف', 'بطّل'];
const TONE_POS = ['شكرا', 'تمام', 'حبيبي', 'جميل', 'رائع', 'يسلمو', 'مبسوط', 'حلو', 'برافو', 'كفو'];
function dcToneStats() {
  let pos = 0, neg = 0, n = 0;
  dcDocs().forEach((d) => {
    const t = dcMsgText(d);
    if (!t.trim()) return;
    n++;
    TONE_NEG.forEach((w) => { if (t.indexOf(w) >= 0) neg++; });
    TONE_POS.forEach((w) => { if (t.indexOf(w) >= 0) pos++; });
  });
  const total = pos + neg;
  return { n: n, pos: pos, neg: neg, score: total ? Math.round((pos / total) * 100) : 50, tension: total ? Math.round((neg / total) * 100) : 0 };
}
window.__dcTone = () => dcToneStats();
function dchatTone() {
  const s = dcToneStats();
  openModal('تحليل جودة النقاش والتوتر',
    '<p class="muted small">' + s.n + ' رسالة محلّلة على الجهاز.</p>' +
    '<div class="prof-card"><div class="prof-row"><b>' + s.score + '%</b><span>جودة النقاش</span></div>' +
    '<div class="prof-row"><b>' + s.tension + '%</b><span>نسبة التوتر</span></div>' +
    '<div class="prof-row"><b>' + s.pos + ' / ' + s.neg + '</b><span>إيجابي / سلبي</span></div></div>' +
    '<p class="muted small">التحليل من كلمات الرسايل المحمّلة، مش ذكاء اصطناعي.</p>');
}

/* ٣) محرر ثيمات — على نفس مسار اللون الوحيد (uiPrefs.accent + applySkin) */
window.__dcThemeBrand = () => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
function dchatThemeEditor() {
  const cur = (uiPrefs && uiPrefs.accent) || '#38bdf8';
  openModal('محرر ثيمات',
    '<p class="muted small">لون التطبيق الأساسي. نفس اللون اللي في «المظهر» — مسار واحد، وبيتحفظ على الجهاز وعلى الحساب.</p>' +
    '<label class="field"><span>اللون</span><span class="color-row"><input id="th-brand" type="color" value="' + esc(cur) + '"><button class="btn ghost small-btn" id="th-brand-reset" type="button">الافتراضي</button></span></label>',
    'احفظ', () => {
      const v = String((document.getElementById('th-brand') || {}).value || '');
      if (!setUiPref('accent', v)) { toast('اللون مش صح'); return; }
      closeModal();
      toast('الثيم اتطبق');
    });
  const rs = document.getElementById('th-brand-reset');
  if (rs) rs.addEventListener('click', () => {
    setUiPref('accent', '');
    closeModal();
    toast('رجع اللون الافتراضي');
  });
}

/* ٤) سجل إدارة — بيتكتب من الأفعال الإدارية نفسها */
function dcAdminLogAdd(action) {
  const log = DCget('dcAdminLog', []);
  log.push({ a: String(action || '').slice(0, 60), t: Date.now() });
  DCset('dcAdminLog', log.slice(-50));
}
window.__dcAdminLogAdd = (a) => { dcAdminLogAdd(a); return DCget('dcAdminLog', []).length; };
/* سجل الإدارة المشترك: كل فعل إداري بيتكتب سطر نظام جوه المحادثة نفسها، فالمشرفين والأعضاء
   بيشوفوه على أي جهاز — مش على الجهاز اللي عمله بس (ده كان الحد القديم). */
async function dcAdminEvent(chatId, text) {
  const line = String(text || '').trim().slice(0, 120);
  if (!chatId || !line) return false;
  try { dcAdminLogAdd('إدارة: ' + line); } catch (e) {}
  try {
    await addDoc(collection(db, 'chats', chatId, 'messages'), { from: me.uid, type: 'system', text: line, ts: serverTimestamp() });
    return true;
  } catch (e) { return false; }
}
window.__dcAdminEvent = (cid, t) => dcAdminEvent(cid, t);
async function dcAdminLogView(chatId) {
  let lines = [];
  if (!chatId) return;
  /* السجل بيتقري من المحادثة اللي اتطلب سجلها بالمعرّف — مش من المحادثة المفتوحة.
     القراءة من lastMessagesSnap كانت بتعرض سجل محادثة تانية لو الاتنين مختلفين. */
  try {
    const snap = await getDocs(query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'desc'), limit(300)));
    lines = snap.docs.map((d) => d.data()).filter((v) => v && v.type === 'system' && v.text)
      .map((v) => ({ text: String(v.text).slice(0, 160), ts: (v.ts && v.ts.toMillis) ? v.ts.toMillis() : Number(v.ts) || 0 }));
  } catch (e) {
    openModal('سجل الإدارة', '<p class="muted small">مقدرتش أجيب سجل المحادثة دي. جرّب تاني.</p>', 'تمام', closeModal);
    return;
  }
  const rows = lines.slice(-40).reverse().map((e) => '<div class="prof-row"><b>' + esc(e.text) + '</b><span>' +
    esc(e.ts ? new Date(e.ts).toLocaleString('ar-EG-u-nu-latn') : '') + '</span></div>').join('');
  openModal('سجل الإدارة',
    '<p class="muted small">' + lines.length + ' فعل إداري متسجل في المحادثة دي، وظاهر لكل المشرفين والأعضاء على أي جهاز.</p>' +
    '<div class="prof-card">' + (rows || '<div class="prof-row"><b>مفيش</b><span>لسه مفيش أفعال إدارية في المحادثة دي</span></div>') + '</div>', 'تمام', closeModal);
}
window.__dcAdminLogView = dcAdminLogView;
window.__dcAdminLogCount = () => DCget('dcAdminLog', []).length;
function dcHiddenLog() { return (DCget('dcAdminLog', []) || []).filter((e) => String((e && e.a) || '').indexOf('إخفاء') === 0); }
window.__dcHiddenLogCount = () => dcHiddenLog().length;
function dchatAdminLog() {
  const log = dcHiddenLog();
  openModal('سجل إخفاء المحادثات',
    '<p class="muted small">' + log.length + ' فعل إداري على الجهاز ده.</p>' +
    '<div class="prof-card">' + (log.length
      ? log.slice(-20).reverse().map((e) => '<div class="prof-row"><b>' + esc(e.a) + '</b><span>' + esc(new Date(e.t).toLocaleString('ar-EG-u-nu-latn')) + '</span></div>').join('')
      : '<div class="prof-row"><b>مفيش</b><span>لسه مفيش أفعال إدارية</span></div>') + '</div>');
}

/* ٤أ) كتابة عربية بالفرنكو — تحويل الكلمات الشائعة والأرقام قبل الإرسال */
const DC_FRANCO_WORDS = {
  '7abiby': 'حبيبي', '7abibi': 'حبيبي', 'shokran': 'شكرًا', 'ezayak': 'إزيك', 'ezayek': 'إزيك',
  'kwayes': 'كويس', '3amel': 'عامل', 'eh': 'إيه', 'ana': 'أنا', 'enta': 'إنت', 'ya': 'يا',
  'we': 'و', 'mesh': 'مش', 'keda': 'كده', 'kedah': 'كده', 'bokra': 'بكرة', 'enharda': 'النهاردة',
};
const DC_FRANCO_DIGITS = { '2': 'ء', '3': 'ع', '5': 'خ', '6': 'ط', '7': 'ح', '9': 'ص' };
function dcFrancoWord(w) {
  const k = String(w || '').toLowerCase();
  if (!k) return null;
  if (DC_FRANCO_WORDS[k]) return DC_FRANCO_WORDS[k];
  if (!/[235679]/.test(k)) return null;
  let out = '', hit = false;
  for (const ch of k) { if (DC_FRANCO_DIGITS[ch]) { out += DC_FRANCO_DIGITS[ch]; hit = true; } else out += ch; }
  return hit ? out : null;
}
/* كلمة مؤهلة للتحويل: لاتيني + أرقام فرنكو بس، فيها حرف علة، ومفيهاش أرقام مش فرنكو (2026 / mp4) */
function dcFrancoEligible(core) {
  if (!core || !/^[a-zA-Z0-9]+$/.test(core)) return false;
  if (/[0148]/.test(core)) return false;
  if (!/[aeiou]/i.test(core)) return false;
  return /[235679]/.test(core) || !!DC_FRANCO_WORDS[core.toLowerCase()];
}
window.__dcFrancoEligible = dcFrancoEligible;
function dcFrancoText(t) {
  return String(t || '').split(' ').map((w) => {
    const core = w.replace(/[.,!?؛،]+$/, '');
    const tail = w.slice(core.length);
    const conv = dcFrancoWord(core);
    return (conv || core) + tail;
  }).join(' ');
}
window.__dcFrancoWord = dcFrancoWord;
window.__dcFrancoText = dcFrancoText;
(function wireFranco() {
  const inp = document.getElementById('msg-input');
  if (!inp) return;
  /* بنحوّل بس لما الكلمة تخلص (مسافة)، وبس لو مؤهلة — مش أي رقم في أي كلمة */
  inp.addEventListener('input', () => {
    if (!ux || !ux.franco) return;
    const v = inp.value;
    if (!/\s$/.test(v)) return;
    const m = v.match(/([a-zA-Z0-9]{2,})\s$/);
    if (!m) return;
    const core = m[1];
    if (!dcFrancoEligible(core)) return;
    const conv = dcFrancoWord(core) || core;
    if (conv === core) return;
    const out = v.slice(0, v.length - 1 - core.length) + conv + ' ';
    francoLast = { before: v, after: out };
    inp.value = out;
    try { inp.setSelectionRange(out.length, out.length); } catch (e) {}
  });
  inp.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'z' && francoLast) {
      e.preventDefault();
      inp.value = francoLast.before;
      francoLast = null;
      try { toast('رجع التحويل'); } catch (e2) {}
    }
  });
})();
let francoLast = null;
window.__dcFrancoUndo = () => { try { const i = document.getElementById('msg-input'); if (!francoLast || !i) return false; i.value = francoLast.before; francoLast = null; return true; } catch (e) { return false; } };

/* ٤ح) تصفح بالإيماءات: سحب يمين/شمال جوه المحادثة ينقلك للمحادثة اللي بعدها أو اللي قبلها */
(function wireSwipeNav() {
  /* الإيماءة محصورة على مساحة الرسايل الفاضية — مش على الهيدر ولا الكومبوزر ولا البانلات،
     عشان أي سحب عابر مايودّيش المستخدم لمحادثة تانية ويضيّع مكانه. */
  const el3 = document.getElementById('messages');
  if (!el3) return;
  let sx = 0, sy = 0, t0 = 0, ok = false, fromMsg = false, maxDy = 0;
  el3.addEventListener('touchstart', (ev) => {
    const t = ev.touches && ev.touches[0];
    if (!t) { ok = false; return; }
    const tg = ev.target;
    /* الهيدر والكومبوزر والبانلات بره اللعبة تمامًا — التنقل من جوه الرسايل بس */
    ok = !(tg && tg.closest && tg.closest('.composer, .sheet, .msg-actions, #screen-chat > header, button, input, textarea, video'));
    fromMsg = !!(tg && tg.closest && tg.closest('.msg'));
    sx = t.clientX; sy = t.clientY; t0 = Date.now(); maxDy = 0;
  }, { passive: true });
  el3.addEventListener('touchmove', (ev) => {
    const t = ev.touches && ev.touches[0];
    if (!t || !ok) return;
    const d = Math.abs(t.clientY - sy);
    if (d > maxDy) maxDy = d;
  }, { passive: true });
  el3.addEventListener('touchend', (ev) => {
    if (!ok || !activeChat) return;
    const t = ev.changedTouches && ev.changedTouches[0];
    if (!t) return;
    if (Date.now() - t0 > 700) return;
    const dx = t.clientX - sx, dy = t.clientY - sy;
    /* على الرسالة: أي سحب رأسي (أكتر من ٣٠ بكسل) يلغي التنقل ويسيب سحب «الرد» شغال */
    if (fromMsg && Math.max(maxDy, Math.abs(dy)) > 30) return;
    /* التنقل محتاج حركة أفقية واضحة: ١٢٠ بكسل على الأقل، وضعفين ونص الحركة الرأسية */
    if (Math.abs(dx) < 120 || Math.abs(dx) < 2.5 * Math.abs(dy)) return;
    /* الرد أهم من التنقل: لو نفس اللمسة فتحت شريط الرد، التنقل يلغي نفسه */
    const go = () => {
      try { if (window.__dcReplyAt && Date.now() - window.__dcReplyAt < 250) return; } catch (e) {}
      const list = (allChats || []).filter((c) => c && c.id);
      const i = list.findIndex((c) => c.id === activeChat.id);
      if (i < 0) return;
      const j = dx < 0 ? i + 1 : i - 1;
      const c = list[j];
      if (!c) { toast(dx < 0 ? 'دي آخر محادثة' : 'دي أول محادثة'); return; }
      try { openChatById(c.id); } catch (e) {}
    };
    setTimeout(go, 0);
  }, { passive: true });
})();
window.__dcActive = () => { try { return (activeChat && activeChat.id) || ''; } catch (e) { return ''; } };
window.__dcSwipeOn = (dir, target, dy) => {
  /* سحب بيبدأ من عنصر معيّن (رسالة/هيدر/كومبوزر) — للتأكد من شروط الإيماءة */
  try {
    const box = document.getElementById('messages');
    const tg = target ? document.querySelector(target) : box;
    if (!tg) return 'NOTARGET';
    const y0 = 300, y1 = y0 + Number(dy || 0);
    const mk = (x, y) => new Touch({ identifier: 2, target: tg, clientX: x, clientY: y });
    const a = mk(dir < 0 ? 360 : 40, y0), b = mk(dir < 0 ? 40 : 360, y1);
    tg.dispatchEvent(new TouchEvent('touchstart', { touches: [a], changedTouches: [a], bubbles: true }));
    tg.dispatchEvent(new TouchEvent('touchmove', { touches: [b], changedTouches: [b], bubbles: true }));
    tg.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [b], bubbles: true }));
    return 'OK';
  } catch (e) { return String(e && e.message); }
};
window.__dcSwipe = (dir) => {
  try {
    const el4 = document.getElementById('messages');
    const mk = (x) => new Touch({ identifier: 1, target: el4, clientX: x, clientY: 300 });
    const a = mk(dir < 0 ? 360 : 40), b = mk(dir < 0 ? 40 : 360);
    el4.dispatchEvent(new TouchEvent('touchstart', { touches: [a], changedTouches: [a], bubbles: true }));
    el4.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [b], bubbles: true }));
    return true;
  } catch (e) { return String(e && e.message); }
};

/* ٤ز) قوائم بث — رسالة واحدة لمجموعة محادثات مختارة */
function openBroadcast() {
  const list = (allChats || []).filter((c) => c && c.id).slice(0, 20);
  if (!list.length) { toast('مفيش محادثات'); return; }
  openModal('قوائم بث',
    '<p class="muted small">اختار المحادثات، واكتب رسالة تتبعت لكل واحدة لوحدها.</p>' +
    '<label class="field"><span>الرسالة</span><input id="bc-text" maxlength="200" placeholder="نص الرسالة"></label>' +
    '<div class="pick-list">' + list.map((c) => '<label class="pick-row"><input type="checkbox" value="' + esc(c.id) + '"><span>' + esc(String(c.label || c.name || 'محادثة').slice(0, 30)) + '</span></label>').join('') + '</div>',
    'ابعت', async () => {
      const ids = Array.from(document.querySelectorAll('#modal-body .pick-row input:checked')).map((i) => i.value);
      const txt = String((document.getElementById('bc-text') || {}).value || '').trim();
      if (!ids.length) { toast('اختار محادثة واحدة على الأقل'); return; }
      if (!txt) { toast('اكتب الرسالة'); return; }
      let n = 0, skipped = 0;
      for (const cid of ids) {
        const c = (allChats || []).find((x) => x.id === cid) || {};
        /* نفس شرط قناة إعلان فقط اللي في شريط الكتابة */
        const adm = Array.isArray(c.admins) ? c.admins : [];
        const ownerId = c.createdBy || c.owner || '';
        const canPost = !c.announceOnly || adm.indexOf(me.uid) >= 0 || ownerId === me.uid;
        if (!canPost) { skipped++; continue; }
        try {
          const ref = await addDoc(collection(db, 'chats', cid, 'messages'), { from: me.uid, type: 'text', text: txt, ts: serverTimestamp() });
          const solo = (c.members || []).length === 1;
          const peer = solo ? me.uid : ((c.members || []).find((u) => u !== me.uid) || null);
          try { await touchChat(cid, peer, { lastMessage: txt.slice(0, 60), unread: peer ? { [peer]: increment(1) } : {} }); } catch (e) {}
          try { notifyMessage(cid, ref.id); } catch (e) {}
          n++;
        } catch (e) {}
      }
      closeModal();
      toast('اتبعت لـ' + n + ' محادثة' + (skipped ? (' · اتخطت ' + skipped + ' قناة إعلان فقط') : ''));
    });
}
window.__dcBroadcast = () => openBroadcast();

/* ٤هـ) تذكير المناسبات وأعياد الميلاد — عيد ميلادك من البروفايل + مناسبات محفوظة على الجهاز */
function dcDaysTo(iso) {
  try {
    const p = String(iso || '').split('-');
    if (p.length < 3) return null;
    const now = new Date();
    let d = new Date(now.getFullYear(), Number(p[1]) - 1, Number(p[2]));
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (d < today) d = new Date(now.getFullYear() + 1, Number(p[1]) - 1, Number(p[2]));
    return Math.round((d - today) / 86400000);
  } catch (e) { return null; }
}
window.__dcDaysTo = dcDaysTo;
function openEventsReminders() {
  const bd = (myProfile && myProfile.birthday) || '';
  const bdLeft = bd ? dcDaysTo(bd) : null;
  const list = DCget('dcEvents', []) || [];
  const rows = list.map((e, i) => {
    const left = dcDaysTo(e.d);
    return '<div class="prof-row"><b>' + esc(String(e.t || '').slice(0, 30)) + '</b><span>' +
      (left === null ? esc(String(e.d || '')) : (left === 0 ? 'النهاردة' : ('باقي ' + left + ' يوم'))) +
      '</span><button type="button" class="btn ghost" data-ev-del="' + i + '">شيل</button></div>';
  }).join('');
  openModal('تذكير المناسبات وأعياد الميلاد',
    '<p class="muted small">' + (bd ? ('عيد ميلادك: ' + esc(bd) + ' — ' + (bdLeft === 0 ? 'النهاردة' : ('باقي ' + bdLeft + ' يوم'))) : 'مفيش تاريخ ميلاد محفوظ في البروفايل.') + '</p>' +
    '<label class="field"><span>المناسبة</span><input id="ev-title" maxlength="40" placeholder="مثال: عيد ميلاد ماما"></label>' +
    '<label class="field"><span>التاريخ</span><input id="ev-date" type="date"></label>' +
    '<div class="prof-card">' + (rows || '<div class="prof-row"><b>مفيش</b><span>لسه مفيش مناسبات محفوظة</span></div>') + '</div>',
    'أضف', () => {
      const t = String((document.getElementById('ev-title') || {}).value || '').trim().slice(0, 40);
      const d = String((document.getElementById('ev-date') || {}).value || '');
      if (!t || !d) { toast('اكتب اسم المناسبة والتاريخ'); return; }
      const cur = DCget('dcEvents', []) || [];
      cur.push({ t: t, d: d });
      DCset('dcEvents', cur.slice(-50));
      closeModal();
      setTimeout(() => { try { openEventsReminders(); } catch (e) {} }, 150);
    });
  document.querySelectorAll('[data-ev-del]').forEach((b) => b.addEventListener('click', () => {
    const cur = DCget('dcEvents', []) || [];
    cur.splice(Number(b.getAttribute('data-ev-del')), 1);
    DCset('dcEvents', cur);
    closeModal();
    setTimeout(() => { try { openEventsReminders(); } catch (e) {} }, 150);
  }));
}
window.__dcEvents = () => DCget('dcEvents', []);

/* ٤و) أدوات العمرة — خطوات بترتيبها وعلامة على اللي خلص */
const UMRAH_STEPS = ['الإحرام والتلبية', 'الطواف سبعة أشواط', 'ركعتان خلف المقام', 'السعي بين الصفا والمروة', 'الحلق أو التقصير'];
function openUmrahTools() {
  const done = DCget('dcUmrah', {}) || {};
  openModal('أدوات العمرة',
    '<p class="muted small">خطوات العمرة بالترتيب — علّم على اللي خلصته، بيتحفظ على الجهاز.</p>' +
    '<div class="prof-card">' + UMRAH_STEPS.map((s, i) =>
      '<div class="prof-row"><b>' + (i + 1) + '. ' + esc(s) + '</b><button type="button" class="btn ghost" data-um="' + i + '">' + (done[i] ? '✓ خلصت' : 'علّم') + '</button></div>').join('') + '</div>',
    'تمام', () => closeModal());
  document.querySelectorAll('[data-um]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.getAttribute('data-um'));
    const cur = DCget('dcUmrah', {}) || {};
    cur[i] = !cur[i];
    DCset('dcUmrah', cur);
    b.textContent = cur[i] ? '✓ خلصت' : 'علّم';
  }));
}
window.__dcUmrah = () => DCget('dcUmrah', {});

/* ٤ج) نسخة ساعة ذكية — على شاشة صغيرة جدًا القايمة بتتضغط */
function dchatApplyWatch() {
  const w = Math.min(window.innerWidth, window.innerHeight) <= 340;
  document.body.classList.toggle('dc-watch', w);
}
window.__dcWatch = () => ({ on: document.body.classList.contains('dc-watch'), w: window.innerWidth, h: window.innerHeight });
window.addEventListener('resize', () => { try { dchatApplyWatch(); } catch (e) {} });

/* ٤د) وصف بديل لصورة في المحادثة — بيتكتب على الرسالة نفسها وبيترندر في alt */
/* الوصف البديل بيتحفظ على الجهاز (قواعد الرسايل مابتسمحش بتعديل مستند الرسالة من العميل) */
function dcAltGet(chatId, msgId) { return DCget('dcAlt:' + chatId + ':' + msgId, '') || ''; }
function dcApplyLocalAlts() {
  try {
    const cid = activeChat && activeChat.id;
    if (!cid) return;
    document.querySelectorAll('#messages .msg[data-mid]').forEach((n) => {
      const mid = n.getAttribute('data-mid');
      const a = dcAltGet(cid, mid);
      if (!a) return;
      const im = n.querySelector('img');
      if (im) { im.alt = a; }
      else {
        /* الصورة ممكن تترندر كخلفية مش <img> — بنحط الوصف على العنصر نفسه */
        const box2 = n.querySelector('.photo, .img-wrap, .msg-media, .media, [style*="background-image"]');
        if (box2) { box2.setAttribute('role', 'img'); box2.setAttribute('aria-label', a); }
      }
    });
  } catch (e) {}
}
window.__dcAltGet = (mid) => { try { return dcAltGet(activeChat && activeChat.id, mid); } catch (e) { return ''; } };
function dchatImageAlt() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  let target = null;
  for (let i = docs.length - 1; i >= 0; i--) {
    const m = docs[i].data() || {};
    /* الصور اللي التطبيق بيبعتها بتتخزن type:'file' مع file.mime — لازم تتقري من الشكلين */
    const isPic = !m.deleted && (m.type === 'image' || (m.file && /^image\//i.test(String(m.file.mime || ''))));
    if (isPic) { target = docs[i]; break; }
  }
  if (!target) { toast('مفيش صورة في الرسايل المحمّلة'); return; }
  const cur = (target.data() || {}).alt || '';
  openModal('وصف الصورة',
    '<p class="muted small">الوصف ده بيظهر لقارئ الشاشة ولمن الصورة مش بتفتح عنده. <b>بيتحفظ على الجهاز ده.</b></p>' +
    '<label class="field"><span>الوصف</span><input id="img-alt" maxlength="120" value="' + esc(cur) + '" placeholder="مثال: صورة الشهادة"></label>',
    'احفظ', async () => {
      const v = String((document.getElementById('img-alt') || {}).value || '').trim().slice(0, 120);
      try {
        DCset('dcAlt:' + activeChat.id + ':' + target.id, v);
        dcApplyLocalAlts();
        closeModal();
        toast('الوصف اتحفظ على الجهاز');
      } catch (e) { toast('الوصف ماحفظش'); }
    });
}

/* ٤ب) نسخة تابلت وسطح مكتب — على الشاشات العريضة القايمة والرسايل بتقف عند عرض مقروء */
function dchatApplyTablet() {
  const wide = window.innerWidth >= 900;
  document.body.classList.toggle('dc-tablet', wide);
}
window.__dcTablet = () => ({ on: document.body.classList.contains('dc-tablet'), w: window.innerWidth });
window.addEventListener('resize', () => { try { dchatApplyTablet(); } catch (e) {} });

/* ٥) شاشة أفقية — الرسايل بتتوسّط وتقف عند عرض مقروء */
function dchatApplyLandscape() {
  const land = window.innerWidth > window.innerHeight;
  document.body.classList.toggle('dc-land', land);
  const m = document.getElementById('messages');
  if (m) { m.style.maxWidth = land ? '760px' : ''; m.style.marginLeft = land ? 'auto' : ''; m.style.marginRight = land ? 'auto' : ''; }
}
window.__dcLandscape = () => ({ land: document.body.classList.contains('dc-land'), w: window.innerWidth, h: window.innerHeight, maxW: (function () { const m = document.getElementById('messages'); return m ? (m.style.maxWidth || '') : ''; })() });
window.addEventListener('resize', () => { try { dchatApplyLandscape(); } catch (e) {} });
window.addEventListener('orientationchange', () => { setTimeout(() => { try { dchatApplyLandscape(); } catch (e) {} }, 150); });

function dchatCacheClean() {
  let before = 0;
  try { for (let i = 0; i < localStorage.length; i++) before += (localStorage.getItem(localStorage.key(i)) || '').length; } catch (e) {}
  openModal('تنظيف الكاش',
    '<p class="muted small">بيمسح المؤقت (ترجمات، كاش، مسودات فاضية) — مش الرسايل ولا الإعدادات، ومسودة المحادثة المفتوحة وأي مسودة فيها كلام بتفضل.</p>' +
    '<div class="prof-card"><div class="prof-row"><b>' + Math.round(before / 1024) + ' ك.ب</b><span>حجم البيانات المحلية دلوقتي</span></div></div>',
    'نضّف', () => {
      const removed = window.__dcCacheClean();
      try { if (window.caches && caches.keys) caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {}); } catch (e) {}
      toast('اتمسح ' + removed + ' مفتاح مؤقت');
    });
}
window.__dcCacheClean = () => {
  try {
    let r = 0; const kill = [];
    const openDraft = (activeChat && activeChat.id) ? ('draft:' + activeChat.id) : null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.indexOf('tr:') === 0 || k.indexOf('cache:') === 0) { kill.push(k); continue; }
      if (k.indexOf('draft:') === 0) {
        /* المسودات شغل المستخدم: مسودة المحادثة المفتوحة وأي مسودة فيها كلام بتفضل */
        if (k === openDraft) continue;
        if (String(localStorage.getItem(k) || '').trim()) continue;
        kill.push(k);
      }
    }
    kill.forEach((k) => { localStorage.removeItem(k); r++; });
    return r;
  } catch (e) { return -1; }
};

function dchatDateDiff() {
  openModal('مقارنة تواريخ',
    '<label class="field"><span>من</span><input id="dd-a" type="date"></label>' +
    '<label class="field"><span>إلى</span><input id="dd-b" type="date"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="dd-out">—</b><span>الفرق</span></div></div>',
    'احسب', () => {
      const a = String((document.getElementById('dd-a') || {}).value || '');
      const b = String((document.getElementById('dd-b') || {}).value || '');
      const out = document.getElementById('dd-out');
      if (!a || !b) { if (out) out.textContent = 'اختار تاريخين'; return; }
      const d1 = new Date(a + 'T00:00:00'), d2 = new Date(b + 'T00:00:00');
      const days = Math.round(Math.abs(d2 - d1) / 86400000);
      if (out) out.textContent = days + ' يوم (' + Math.round(days / 7) + ' أسبوع)';
    });
}

function dchatLoan() {
  openModal('حاسبة القسط',
    '<label class="field"><span>المبلغ</span><input id="ln-p" type="number" value="10000"></label>' +
    '<label class="field"><span>الفايدة السنوية %</span><input id="ln-r" type="number" value="12" step="0.1"></label>' +
    '<label class="field"><span>عدد الشهور</span><input id="ln-n" type="number" value="12"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="ln-out">—</b><span>القسط الشهري</span></div></div>',
    'احسب', () => {
      const p2 = Number((document.getElementById('ln-p') || {}).value || 0);
      const r = Number((document.getElementById('ln-r') || {}).value || 0) / 100 / 12;
      const n = Math.max(1, Number((document.getElementById('ln-n') || {}).value || 1));
      const out = document.getElementById('ln-out');
      const m = r > 0 ? (p2 * r) / (1 - Math.pow(1 + r, -n)) : p2 / n;
      if (out) out.textContent = (Math.round(m * 100) / 100) + ' في الشهر';
    });
}

function dchatWishlist() {
  const list = DCget('dcWish', []);
  openModal('قائمة رغبات',
    '<p class="muted small">' + list.length + ' حاجة في القايمة.</p>' +
    '<label class="field"><span>حاجة عايزها</span><input id="wish-txt" type="text" maxlength="60" placeholder="اكتب حاجة"></label>' +
    '<div class="prof-card">' + (list.length ? list.map((x, i) => '<div class="prof-row"><b>' + esc(x) + '</b><button type="button" class="btn ghost" data-wish="' + i + '">شيل</button></div>').join('') : '<div class="prof-row"><b>فاضية</b><span>مفيش حاجة</span></div>') + '</div>',
    'ضيف', () => {
      const v = String((document.getElementById('wish-txt') || {}).value || '').trim();
      if (!v) { toast('اكتب حاجة'); return; }
      const cur = DCget('dcWish', []); cur.push(v); DCset('dcWish', cur.slice(-100)); dchatWishlist();
    });
  document.querySelectorAll('[data-wish]').forEach((b) => b.addEventListener('click', () => {
    const cur = DCget('dcWish', []); cur.splice(Number(b.getAttribute('data-wish')), 1); DCset('dcWish', cur); dchatWishlist();
  }));
}

function dchatHabit() {
  const h = DCget('dcHabit', { name: '', days: [] });
  const today = new Date().toISOString().slice(0, 10);
  const done = (h.days || []).indexOf(today) >= 0;
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    if ((h.days || []).indexOf(d) >= 0) streak++; else break;
  }
  openModal('عدّاد العادات',
    '<label class="field"><span>العادة</span><input id="hb-name" type="text" maxlength="30" value="' + esc(h.name || '') + '" placeholder="مثال: مشي ٢٠ دقيقة"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="hb-streak">' + streak + '</b><span>أيام ورا بعض</span></div>' +
    '<div class="prof-row"><b>' + (h.days || []).length + '</b><span>مرات من الأول</span></div>' +
    '<div class="prof-row"><b>' + (done ? 'خلصت النهاردة' : 'لسه') + '</b><span>النهاردة</span></div></div>',
    done ? 'شيل النهاردة' : 'خلصتها النهاردة', () => {
      const nm = String((document.getElementById('hb-name') || {}).value || '').trim();
      const cur = DCget('dcHabit', { name: '', days: [] });
      cur.name = nm;
      cur.days = cur.days || [];
      const i = cur.days.indexOf(today);
      if (i >= 0) cur.days.splice(i, 1); else cur.days.push(today);
      DCset('dcHabit', cur);
      dchatHabit();
    });
}
window.__dcHabitDays = () => DCget('dcHabit', { days: [] }).days.length;

async function dchatChatSummary() {
  let docs = ((lastMessagesSnap && lastMessagesSnap.docs) || []);
  if (!docs.length) { try { docs = (await dcLastChatDocs()).docs; } catch (e) {} }
  let mine = 0, media = 0; const days = {};
  docs.forEach((d) => {
    const m = d.data() || {};
    if (m.from === me.uid) mine++;
    if (m.file || m.type === 'file' || m.type === 'image') media++;
    try { const dt2 = m.ts && m.ts.toDate ? m.ts.toDate() : null; if (dt2) days[dt2.toISOString().slice(0, 10)] = 1; } catch (e) {}
  });
  openModal('ملخص المحادثة',
    '<div class="prof-card"><div class="prof-row"><b>' + docs.length + '</b><span>رسالة محمّلة</span></div>' +
    '<div class="prof-row"><b>' + mine + '</b><span>منهم منك</span></div>' +
    '<div class="prof-row"><b>' + media + '</b><span>وسائط</span></div>' +
    '<div class="prof-row"><b>' + Object.keys(days).length + '</b><span>أيام فيها كلام</span></div></div>');
}

async function dchatTopWords() {
  let docs = ((lastMessagesSnap && lastMessagesSnap.docs) || []);
  if (!docs.length) { try { docs = (await dcLastChatDocs()).docs; } catch (e) {} }
  const stop = { 'في': 1, 'من': 1, 'على': 1, 'ان': 1, 'أن': 1, 'هو': 1, 'هي': 1, 'انا': 1, 'أنا': 1, 'انت': 1, 'إنت': 1, 'ما': 1, 'لا': 1, 'و': 1 };
  const freq = {};
  docs.forEach((d) => {
    const t = String(((d.data() || {}).text) || '');
    t.split(/\s+/).forEach((w) => {
      const x = w.replace(/[^\u0600-\u06FFA-Za-z0-9]/g, '');
      if (x.length < 3 || stop[x]) return;
      freq[x] = (freq[x] || 0) + 1;
    });
  });
  const top = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 8);
  openModal('عدّاد الكلمات المفتاحية',
    '<p class="muted small">أكتر كلمات بتتكرر في الرسايل المحمّلة.</p>' +
    '<div class="prof-card">' + (top.length ? top.map((w) => '<div class="prof-row"><b>' + freq[w] + '</b><span>' + esc(w) + '</span></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش كلام كفاية</span></div>') + '</div>');
}

async function dchatExportText() {
  let docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  const _cid = (activeChat && activeChat.id) || (DCget('dcLastChat', null) || {}).id || '';
  if (_cid) {
    /* التصدير لازم يطلّع المحادثة كلها مش النافذة المحمّلة */
    try {
      toast('بجيب كل رسايل المحادثة…');
      const all = await dcHistory(_cid, { max: 5000 });
      if (all.length > docs.length) docs = all.slice().reverse();
    } catch (e) {}
  }
  if (!docs.length) { try { docs = (await dcLastChatDocs()).docs; } catch (e) {} }
  if (!docs.length) {
    openModal('تصدير المحادثة نص', '<p class="muted small">مفيش محادثة اتفتحت لسه على الجهاز ده — افتح أي محادثة مرة واحدة والتصدير هيشتغل بعدها.</p>');
    return;
  }
  /* نفس استثناءات العرض بالظبط: رسالة المستخدم شالها «عندي» أو إعلان لوحة أو رسالة اختفت — مش بتطلع في الملف */
  docs = docs.filter((d) => {
    const m = (d && d.data) ? d.data() : null;
    if (!m) return false;
    if (m.type === 'board') return false;
    if (m.expiresAt && m.expiresAt < Date.now()) return false;
    try { if (hiddenMsgs.has(d.id)) return false; } catch (e) {}
    return true;
  });
  const lines = docs.map((d) => {
    const m = d.data() || {};
    let when = '';
    try { when = m.ts && m.ts.toDate ? m.ts.toDate().toLocaleString('ar-EG-u-nu-latn') : ''; } catch (e) {}
    return '[' + when + '] ' + (m.from === me.uid ? 'أنا' : 'الطرف التاني') + ': ' + String(m.text || m.type || '');
  });
  const txt = lines.join('\n');
  const _capped = docs.length >= 5000;
  openModal('تصدير المحادثة نص',
    '<p class="muted small">' + lines.length + ' رسالة · ' + txt.length + ' حرف.</p>' + (_capped ? '<p class="muted small">المحادثة أكبر من ٥٠٠٠ رسالة — الملف فيه آخر ٥٠٠٠.</p>' : ''),
    'نزّل الملف', () => {
      try {
        const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'chat-' + new Date().toISOString().slice(0, 10) + '.txt';
        document.body.appendChild(a); a.click(); a.remove();
        toast('اتنزّل الملف');
      } catch (e) { toast('التنزيل مامشيش'); }
    });
}
window.__dcExportLines = () => ((lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || []).length;

function dchatStoryAudience() {
  const list = DCget('dcStoryAudience', null);
  const people = (allChats || []).slice(0, 12).map((c) => ({ id: (c.members || []).find((u) => u !== me.uid) || c.id, n: c.name || 'محادثة' })).filter((x) => x.id);
  const on = Array.isArray(list) ? list : null;
  openModal('ستوري لأشخاص مختارين',
    '<p class="muted small">' + (on ? ('محدد ' + on.length + ' شخص — بتشوف ستوريهم بس.') : 'مفيش تحديد — بتشوف ستوري الكل.') + ' <b>ده فلتر على الجهاز للي إنت شايفه</b> — مش تحكم في مين يشوف ستوريك.</p>' +
    '<div class="prof-card">' + (people.length ? people.map((x) => '<div class="prof-row"><b>' + esc(x.n) + '</b><button type="button" class="btn ghost" data-aud="' + esc(x.id) + '">' + (on && on.indexOf(x.id) >= 0 ? 'مشمسوح' : 'مضاف') + '</button></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش ناس</span></div>') + '</div>',
    'تمام', () => closeModal());
  document.querySelectorAll('[data-aud]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-aud');
    const cur = Array.isArray(DCget('dcStoryAudience', null)) ? DCget('dcStoryAudience', []) : [];
    const i = cur.indexOf(id);
    if (i >= 0) cur.splice(i, 1); else cur.push(id);
    DCset('dcStoryAudience', cur.length ? cur : null);
    dchatStoryAudience();
  }));
}
/* الستوري بتظهر لو مفيش تحديد، أو اللي شايفها في القايمة */
function dchatStoryVisible(fromUid) {
  const list = DCget('dcStoryAudience', null);
  if (!Array.isArray(list) || !list.length) return true;
  return list.indexOf(fromUid) >= 0;
}
window.__dcStoryVisible = dchatStoryVisible;

function dchatAttendance() {
  const t = activeChat || (allChats || [])[0];
  if (!t) { toast('مفيش محادثات'); return; }
  const key = 'dcAttend:' + t.id;
  const list = DCget(key, []);
  openModal('قائمة حضور اختيارية',
    '<p class="muted small">قايمة حضور للمحادثة دي — ' + list.length + ' اسم.</p>' +
    '<label class="field"><span>اسم</span><input id="att-name" type="text" maxlength="30" placeholder="اكتب اسم"></label>' +
    '<div class="prof-card">' + (list.length ? list.map((n, i) => '<div class="prof-row"><b>' + esc(n) + '</b><button type="button" class="btn ghost" data-att="' + i + '">شيل</button></div>').join('') : '<div class="prof-row"><b>فاضية</b><span>مفيش أسماء</span></div>') + '</div>',
    'ضيف', () => {
      const v = String((document.getElementById('att-name') || {}).value || '').trim();
      if (!v) { toast('اكتب اسم'); return; }
      const cur = DCget(key, []); cur.push(v); DCset(key, cur.slice(-100)); dchatAttendance();
    });
  document.querySelectorAll('[data-att]').forEach((b) => b.addEventListener('click', () => {
    const cur = DCget(key, []); cur.splice(Number(b.getAttribute('data-att')), 1); DCset(key, cur); dchatAttendance();
  }));
}

function dchatBlurBg() {
  const on = !DCget('dcBlurBg', false);
  DCset('dcBlurBg', on);
  dchatApplyBlur();
  toast(on ? 'خلفية مموّهة' : 'الخلفية العادية');
}
/* الخط: بيتطبق على حاوية الرسايل كلها (بما فيها الجديد) وبيتحفظ */
function dchatApplyFont() {
  try {
    const map = { system: '', cairo: '"Segoe UI", Tahoma, sans-serif', serif: 'Amiri, "Times New Roman", serif', mono: '"Courier New", monospace' };
    const f = map[DCget('dcFont', 'system')] || '';
    const box = document.getElementById('messages');
    if (box) box.style.fontFamily = f;
    document.querySelectorAll('#messages .msg-body').forEach((n) => { n.style.fontFamily = f; });
    /* نفس الخط للتطبيق كله — الـCSS بيقرا --dc-font */
    try {
      const root = document.documentElement;
      if (f) root.style.setProperty('--dc-font', f); else root.style.removeProperty('--dc-font');
    } catch (e) {}
  } catch (e) {}
}
function dchatApplyBlur() {
  try {
    const el2 = document.getElementById('messages');
    if (!el2) return;
    el2.style.backdropFilter = DCget('dcBlurBg', false) ? 'blur(6px)' : '';
    el2.style.webkitBackdropFilter = DCget('dcBlurBg', false) ? 'blur(6px)' : '';
  } catch (e) {}
}
window.__dcApplyBlur = dchatApplyBlur;

async function dchatFriendship() {
  /* لو مفيش محادثة مفتوحة: نستخدم آخر محادثة اتفتحت، ولو رسايلها مش محمّلة بنجيبها */
  const _last = DCget('dcLastChat', null);
  const t = activeChat
    || (_last && _last.id ? (allChats || []).find((c) => c.id === _last.id) : null)
    || { id: '', name: (_last && _last.name) || '' };
  let docs = ((lastMessagesSnap && lastMessagesSnap.docs) || []);
  const _cid = (t && t.id) || '';
  if (_cid && !docs.length) {
    try {
      const snap = await getDocs(query(collection(db, 'chats', _cid, 'messages'), orderBy('ts', 'desc'), limit(300)));
      docs = snap.docs;
    } catch (e) { docs = []; }
  }
  let first = 0, media = 0;
  docs.forEach((d) => {
    const m = d.data() || {};
    const at = m.ts && m.ts.seconds ? m.ts.seconds * 1000 : 0;
    if (at && (!first || at < first)) first = at;
    if (m.file || m.type === 'file' || m.type === 'image') media++;
  });
  const days = first ? Math.max(1, Math.round((Date.now() - first) / 86400000)) : 0;
  const _loaded = !!(docs && docs.length);
  openModal('عدّاد صداقة وألبوم ذكريات',
    '<div class="prof-card"><div class="prof-row"><b id="fr-days">' + (_loaded ? (days || '—') : '—') + '</b><span>يوم من أول رسالة</span></div>' +
    '<div class="prof-row"><b id="fr-media">' + (_loaded ? media : '—') + '</b><span>وسيط في ألبوم الذكريات</span></div>' +
    '<div class="prof-row"><b>' + esc((t && (t.name || t.label)) || 'محادثة') + '</b><span>المحادثة</span></div></div>' +
    (_loaded ? '' : '<p class="muted small">افتح المحادثة من القايمة الأول، والعدّاد بيتحسب من رسايلها المحمّلة.</p>'));
}
window.__dcFriendDays = () => {
  try { const d = document.getElementById('fr-days'); return d ? d.textContent : ''; } catch (e) { return ''; }
};


function dchatHdMedia() {
  const on = !DCget('dcHd', false);
  DCset('dcHd', on);
  toast(on ? 'جودة HD مفعّلة' : 'جودة عادية');
}
function dchatImageQuality() { return DCget('dcHd', false) ? 0.92 : 0.7; }
window.__dcImgQuality = dchatImageQuality;

function dchatMentionAll() {
  const t = activeChat;
  if (!t) { toast('افتح محادثة'); return; }
  const members = (t.members || []).filter((u) => u !== me.uid);
  const inp = document.getElementById('msg-input');
  if (!inp) { DCset('dcPendingMention', true); toast('هيتحط أول ما تفتح المحادثة'); return; }
  const names = members.map((u) => '@' + (senderCache.get(u) || String(u || '').slice(0, 6))).join(' ');
  inp.value = (inp.value ? inp.value + ' ' : '') + (names || '@الكل');
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  toast('اتعمل منشن للكل');
}

/* بحث دلالي: كلمة المستخدم بتتوسّع لمرادفاتها قبل البحث، والنتائج بتترتب على قد ما الكلمات اتطابقت */
const SEM_SYN = {
  'فلوس': ['جنيه', 'مبلغ', 'سعر', 'دفع', 'حساب', 'قروش', 'ريال', 'دولار'],
  'سيارة': ['عربية', 'عربيه', 'موتوسيكل', 'تاكسي', 'أوبر'],
  'مشكلة': ['مشكله', 'عطل', 'مش شغال', 'باظ', 'واقف'],
  'موعد': ['ميعاد', 'معاد', 'اجتماع', 'مقابلة', 'بكرة', 'النهاردة'],
  'شغل': ['وظيفة', 'شغلانة', 'شركة', 'مدير', 'مرتب'],
  'سفر': ['طيارة', 'تذكرة', 'فندق', 'مطار', 'رحلة'],
  'صورة': ['صور', 'فوتو', 'كاميرا'],
  'ملف': ['مستند', 'pdf', 'ورقة', 'شيت'],
};
function semExpand(q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = new Set(words);
  words.forEach((w) => { (SEM_SYN[w] || []).forEach((x) => out.add(x)); });
  return Array.from(out);
}
function dchatSmartSearch() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  openModal('بحث دلالي',
    '<p class="muted small" style="margin-top:0">بيدوّر بمرادفات محفوظة، مش بالذكاء الاصطناعي. المرادفات المتاحة: ' + esc(Object.keys(SEM_SYN).join(' · ')) + '</p>' +
    '<label class="field"><span>بتدوّر على إيه؟</span><input id="sem-q" placeholder="فلوس / موعد / سفر"></label>' +
    '<div id="sem-out" class="muted small"></div>',
    'تمام', () => closeModal());
  const run = () => {
    const q = String((document.getElementById('sem-q') || {}).value || '').trim();
    const out = document.getElementById('sem-out');
    if (!out) return;
    if (!q) { out.textContent = ''; return; }
    const terms = semExpand(q);
    const hits = [];
    docs.forEach((d) => {
      const m = (d.data ? d.data() : d) || {};
      const txt = String(m.text || '').toLowerCase();
      if (!txt) return;
      let score = 0;
      /* مطابقة كلمة بكلمة بعد توحيد الشكل: «الجنيه» = «جنيه»، «الدفعة» ≠ «دفع» */
      const norm = (w) => String(w).toLowerCase().replace(/^(وال|بال|كال|فال|لل|ال)/, '');
      const words = txt.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(norm);
      terms.forEach((t) => {
        const tn = norm(t);
        if (!tn) return;
        if (words.indexOf(tn) >= 0) score += (t === q.toLowerCase() ? 3 : 1);
      });
      if (score) hits.push({ score, text: String(m.text || '').slice(0, 90) });
    });
    hits.sort((a, b) => b.score - a.score);
    out.textContent = hits.length
      ? ('لقيت ' + hits.length + ' رسالة:\n' + hits.slice(0, 6).map((h) => '• ' + h.text).join('\n'))
      : 'مفيش رسالة فيها المعنى ده في المحادثة دي.';
  };
  const inp = document.getElementById('sem-q');
  if (inp) { inp.addEventListener('input', run); inp.focus(); }
  window.__dcSemSearch = (q) => { const i = document.getElementById('sem-q'); if (i) { i.value = q; } run(); return String((document.getElementById('sem-out') || {}).textContent || ''); };
}
window.__dcSemSearchOpen = () => dchatSmartSearch();

/* متجر ثيمات محلي: باليتات جاهزة بتتطبق على نفس مسار اللون الوحيد (accent + theme) */
const THEME_STORE = [
  { id: 'sky', name: 'سماوي', accent: '#38bdf8', theme: 'dark' },
  { id: 'grape', name: 'عنبي', accent: '#a78bfa', theme: 'dark' },
  { id: 'mint', name: 'نعناعي', accent: '#34d399', theme: 'dark' },
  { id: 'sun', name: 'شمسي', accent: '#f59e0b', theme: 'light' },
  { id: 'rose', name: 'وردي', accent: '#f472b6', theme: 'dark' },
  { id: 'mono', name: 'رمادي هادي', accent: '#94a3b8', theme: 'amoled' },
];
function openThemeStore() {
  const cur = (uiPrefs && uiPrefs.accent) || '';
  const rows = THEME_STORE.map((t) => '<button type="button" class="btn ghost th-store-row" data-th="' + t.id + '" style="display:flex;align-items:center;gap:10px;width:100%;margin-top:8px">' +
    '<span style="width:18px;height:18px;border-radius:50%;background:' + t.accent + ';display:inline-block"></span>' +
    '<b>' + esc(t.name) + '</b>' + (cur.toLowerCase() === t.accent ? ' <span class="muted small">مختار</span>' : '') + '</button>').join('');
  openModal('متجر الثيمات', '<p class="muted small" style="margin-top:0">باليتات جاهزة — بتتطبق على كل الواجهة وبتفضل معاك.</p>' + rows, 'تمام', () => closeModal());
  document.querySelectorAll('.th-store-row').forEach((b) => b.addEventListener('click', () => {
    const t = THEME_STORE.find((x) => x.id === b.getAttribute('data-th'));
    if (!t) return;
    setUiPref('accent', t.accent);
    setUiPref('theme', t.theme);
    closeModal();
    toast('اتطبق ثيم ' + t.name);
  }));
}
window.__dcThemeStore = openThemeStore;

/* ردود صوتية سريعة: الصوت نفسه في IndexedDB، وlocalStorage للمفاتيح الصغيرة بس.
   السبب: سقف الـlocalStorage ~٥ ميجا، ولو الصوت اتخزن فيه ممكن يقفل الـorigin كله
   وتفشل الكتابات التانية (المسودات، الإعدادات) بصمت. */
const QV_DB = 'dchat-qv', QV_STORE = 'blobs', QV_MAX = 6, QV_MAX_BYTES = 1.5 * 1024 * 1024;
function qvDb() {
  return new Promise((resolve, reject) => {
    try {
      const r = indexedDB.open(QV_DB, 1);
      r.onupgradeneeded = () => { try { r.result.createObjectStore(QV_STORE, { keyPath: 'id' }); } catch (e) {} };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    } catch (e) { reject(e); }
  });
}
async function qvPut(id, blob) {
  const db = await qvDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QV_STORE, 'readwrite');
    tx.objectStore(QV_STORE).put({ id, blob });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}
async function qvGetBlob(id) {
  const db = await qvDb();
  return new Promise((resolve) => {
    const tx = db.transaction(QV_STORE, 'readonly');
    const rq = tx.objectStore(QV_STORE).get(id);
    rq.onsuccess = () => resolve(rq.result ? rq.result.blob : null);
    rq.onerror = () => resolve(null);
  });
}
async function qvDel(id) {
  try {
    const db = await qvDb();
    await new Promise((resolve) => {
      const tx = db.transaction(QV_STORE, 'readwrite');
      tx.objectStore(QV_STORE).delete(id);
      tx.oncomplete = resolve; tx.onerror = resolve;
    });
  } catch (e) {}
}
function qvList() { try { return JSON.parse(localStorage.getItem('dcQuickVoice') || '[]') || []; } catch (e) { return []; } }
function qvSaveMeta(l) { try { localStorage.setItem('dcQuickVoice', JSON.stringify((l || []).slice(-QV_MAX))); } catch (e) {} }
/* السقف: آخر ٦ ردود وبحد أقصى ١.٥ ميجا — الأقدم بيتشال الأول */
async function qvTrim(list) {
  let l = (list || []).slice();
  while (l.length > QV_MAX) { const g = l.shift(); await qvDel(g.id); }
  let total = l.reduce((a, x) => a + (Number(x.size) || 0), 0);
  while (l.length > 1 && total > QV_MAX_BYTES) { const g = l.shift(); total -= Number(g.size) || 0; await qvDel(g.id); }
  return l;
}
let qvRec = null, qvChunks = [], qvT0 = 0, qvPausedMs = 0, qvPauseAt = 0;
async function qvStart() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    qvRec = new MediaRecorder(stream); qvChunks = []; qvT0 = Date.now(); qvPausedMs = 0; qvPauseAt = 0;
    qvRec.ondataavailable = (e) => { if (e.data && e.data.size) qvChunks.push(e.data); };
    qvRec.start();
    return 'OK';
  } catch (e) { return 'ERR:' + ((e && e.name) || e); }
}
function qvStop() {
  return new Promise((resolve) => {
    if (!qvRec) return resolve('NOREC');
    qvRec.onstop = async () => {
      try { qvRec.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      const blob = new Blob(qvChunks, { type: (qvChunks[0] && qvChunks[0].type) || 'audio/webm' });
      qvRec = null;
      const id = 'qv' + Date.now();
      try {
        await qvPut(id, blob);
        const l = qvList();
        const spent = Date.now() - qvT0 - qvPausedMs;
        l.push({ id, secs: Math.max(1, Math.round(spent / 1000)), size: blob.size });
        qvSaveMeta(await qvTrim(l));
        resolve('SAVED:' + qvList().length);
      } catch (e) { resolve('ERR:store'); }
    };
    try { qvRec.stop(); } catch (e) { resolve('ERR'); }
  });
}
function qvPause() {
  try {
    if (!qvRec || qvRec.state !== 'recording') return 'NOTREC';
    qvRec.pause(); qvPauseAt = Date.now();
    return 'PAUSED';
  } catch (e) { return 'ERR'; }
}
function qvResume() {
  try {
    if (!qvRec || qvRec.state !== 'paused') return 'NOTPAUSED';
    qvRec.resume();
    if (qvPauseAt) { qvPausedMs += Date.now() - qvPauseAt; qvPauseAt = 0; }
    return 'RECORDING';
  } catch (e) { return 'ERR'; }
}
async function qvSend(id) {
  try {
    const blob = await qvGetBlob(id);
    if (!blob) return 'NOTFOUND';
    await sendVoice(blob);
    return 'SENT';
  } catch (e) { return 'ERR:' + ((e && e.message) || e); }
}
async function qvDelete(id) {
  await qvDel(id);
  qvSaveMeta(qvList().filter((x) => x.id !== id));
}
/* اقتطاع مقطع صوتي: بيقص أول N ثانية ويحفظ نسخة WAV مكان المقطع */
function qvEncodeWav(buf) {
  const ch = buf.numberOfChannels, len = buf.length, rate = buf.sampleRate;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const wr = (o, str) => { for (let i = 0; i < str.length; i++) data.setUint8(o + i, str.charCodeAt(i)); };
  wr(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); wr(8, 'WAVE'); wr(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * ch * 2, true);
  data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); wr(36, 'data');
  data.setUint32(40, len * ch * 2, true);
  const chans = [];
  for (let c = 0; c < ch; c++) chans.push(buf.getChannelData(c));
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const s2 = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(off, s2 < 0 ? s2 * 0x8000 : s2 * 0x7FFF, true);
      off += 2;
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}
async function qvTrimTo(id, seconds) {
  try {
    const blob = await qvGetBlob(id);
    if (!blob) return 'NOTFOUND';
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ac.decodeAudioData(await blob.arrayBuffer());
    const want = Math.max(0.5, Number(seconds) || 1);
    const frames = Math.min(buf.length, Math.round(want * buf.sampleRate));
    const cut = ac.createBuffer(buf.numberOfChannels, frames, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) cut.copyToChannel(buf.getChannelData(c).slice(0, frames), c);
    const out = qvEncodeWav(cut);
    await qvPut(id, out);
    const l = qvList().map((x) => (x.id === id ? { ...x, secs: Math.max(1, Math.round(frames / buf.sampleRate)), size: out.size } : x));
    qvSaveMeta(l);
    try { ac.close(); } catch (e) {}
    return 'TRIMMED:' + Math.round(frames / buf.sampleRate);
  } catch (e) { return 'ERR:' + ((e && e.message) || e); }
}
window.__dcQvTrim = qvTrimTo;

function openQuickVoice() {
  const list = qvList();
  const rows = list.length
    ? list.map((x) => '<div class="prof-row"><b>' + x.secs + ' ثانية</b><span style="display:flex;gap:6px">' +
        '<button type="button" class="btn ghost qv-send" data-qv="' + esc(x.id) + '">ابعت</button>' +
        '<button type="button" class="btn ghost qv-trim" data-qv="' + esc(x.id) + '">اقتطع لثانية</button>' +
        '<button type="button" class="btn ghost qv-del" data-qv="' + esc(x.id) + '">امسح</button></span></div>').join('')
    : '<p class="muted small">مفيش ردود محفوظة لسه — سجّل واحد.</p>';
  openModal('ردود صوتية سريعة',
    '<p class="muted small" style="margin-top:0">سجّل رد قصير مرة، وبعدها ضغطة واحدة تبعته في أي محادثة مفتوحة.</p>' +
    '<button type="button" class="btn ghost" id="qv-rec">سجّل رد سريع</button>' +
    '<button type="button" class="btn ghost" id="qv-pause" hidden style="margin-top:8px">إيقاف مؤقت</button>' +
    '<div id="qv-state" class="muted small" style="margin-top:8px"></div>' + rows, 'تمام', () => closeModal());
  const st = document.getElementById('qv-state');
  const rec = document.getElementById('qv-rec');
  if (rec) rec.addEventListener('click', async () => {
    if (qvRec) return;
    const r = await qvStart();
    if (st) st.textContent = (r === 'OK') ? 'بيسجّل… دوس تاني لما تخلص' : ('الميكروفون مش متاح (' + r + ')');
    if (r === 'OK') rec.textContent = 'وقّف واحفظ';
    else return;
    const pb = document.getElementById('qv-pause');
    if (pb) {
      pb.hidden = false;
      pb.onclick = () => {
        if (qvRec && qvRec.state === 'recording') {
          qvPause();
          pb.textContent = 'استئناف';
          if (st) st.textContent = 'متوقف مؤقتًا — الوقت ده مش محسوب';
        } else if (qvRec && qvRec.state === 'paused') {
          qvResume();
          pb.textContent = 'إيقاف مؤقت';
          if (st) st.textContent = 'بيسجّل تاني…';
        }
      };
    }
    const stop = async () => {
      const res = await qvStop();
      if (st) st.textContent = (String(res).indexOf('SAVED') === 0) ? 'اتحفظ الرد' : 'التسجيل ماحصلش';
      closeModal(); openQuickVoice();
    };
    rec.onclick = stop;
  });
  document.querySelectorAll('.qv-send').forEach((b) => b.addEventListener('click', async () => {
    const r = await qvSend(b.getAttribute('data-qv'));
    toast(r === 'SENT' ? 'اتبعت' : 'مابعتش');
    if (r === 'SENT') closeModal();
  }));
  document.querySelectorAll('.qv-trim').forEach((b) => b.addEventListener('click', async () => {
    const r = await qvTrimTo(b.getAttribute('data-qv'), 1);
    toast(String(r).indexOf('TRIMMED') === 0 ? 'اتقطع لثانية' : 'الاقتطاع ماحصلش');
    closeModal(); openQuickVoice();
  }));
  document.querySelectorAll('.qv-del').forEach((b) => b.addEventListener('click', async () => {
    await qvDelete(b.getAttribute('data-qv'));
    closeModal(); openQuickVoice();
  }));
}
window.__dcQuickVoice = { open: openQuickVoice, start: qvStart, stop: qvStop, send: qvSend, list: qvList, del: qvDelete, trim: qvTrim, pause: qvPause, resume: qvResume };

/* دليل القنوات: كل القنوات اللي انت مشترك فيها في مكان واحد، مع بحث سريع */
function openChannelsDir() {
  const all = (allChats || []).filter((c) => c && (c.channel || c.type === 'channel'));
  const rows = (q) => {
    const list = all.filter((c) => !q || String(c.name || c.title || '').toLowerCase().indexOf(String(q).toLowerCase()) >= 0);
    if (!list.length) return '<p class="muted small">مفيش قناة بالاسم ده.</p>';
    return list.map((c) => '<button type="button" class="btn ghost ch-dir-row" data-cid="' + esc(c.id) + '" style="display:block;width:100%;text-align:start;margin-top:8px">' +
      '<b>📢 ' + esc(String(c.name || c.title || 'قناة').slice(0, 40)) + '</b>' +
      '<span class="muted small" style="display:block">' + esc(String(c.lastMessage || '').slice(0, 50) || 'من غير رسايل') + '</span></button>').join('');
  };
  openModal('دليل القنوات',
    '<p class="muted small" style="margin-top:0">كل القنوات اللي انت مشترك فيها (' + all.length + ').</p>' +
    '<label class="field"><span>بحث</span><input id="ch-dir-q" placeholder="اسم القناة"></label>' +
    '<div id="ch-dir-list">' + rows('') + '</div>', 'تمام', () => closeModal());
  const paint = (q) => { const box = document.getElementById('ch-dir-list'); if (box) box.innerHTML = rows(q); bind(); };
  const bind = () => {
    document.querySelectorAll('.ch-dir-row').forEach((b) => b.addEventListener('click', () => {
      const cid = b.getAttribute('data-cid');
      closeModal();
      try { openChatById(cid); } catch (e) {}
    }));
  };
  bind();
  const qi = document.getElementById('ch-dir-q');
  if (qi) qi.addEventListener('input', () => paint(qi.value));
  window.__dcChannelsDir = (q) => { paint(q); return String((document.getElementById('ch-dir-list') || {}).textContent || ''); };
}
window.__dcOpenChannelsDir = openChannelsDir;

/* عرض سينمائي: صور المحادثة بملء الشاشة بتكبير بطيء، وبتتنقل لوحدها — ومعاها تعليق صوتي اختياري */
function cinemaImages() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  const out = [];
  docs.forEach((d) => {
    const m = (d.data ? d.data() : d) || {};
    const f = m.file || {};
    const isPic = !m.deleted && (m.type === 'image' || (f.mime && /^image\//i.test(String(f.mime))));
    if (isPic && f.data) out.push({ id: d.id, src: String(f.data), name: String(f.name || 'صورة') });
  });
  return out;
}
let cnRec = null, cnChunks = [];
function openCinema() {
  const pics = cinemaImages();
  if (!pics.length) { toast('مفيش صور في المحادثة دي'); return; }
  let i = 0, timer = null;
  const ov = document.createElement('div');
  ov.id = 'cinema';
  ov.className = 'cinema';
  ov.innerHTML = '<div class="cn-top"><span class="cn-count" dir="ltr"></span><button type="button" class="cn-x" aria-label="إغلاق">✕</button></div>' +
    '<img class="cn-img" alt="عرض سينمائي">' +
    '<div class="cn-bar"><button type="button" class="cn-b" data-a="prev">السابق</button>' +
    '<button type="button" class="cn-b" data-a="comment">علّق صوتيًا</button>' +
    '<button type="button" class="cn-b" data-a="next">التالي</button></div>';
  document.body.appendChild(ov);
  const img = ov.querySelector('.cn-img');
  const cnt = ov.querySelector('.cn-count');
  const show = (k) => {
    i = (k + pics.length) % pics.length;
    img.src = pics[i].src;
    img.classList.remove('cn-zoom');
    void img.offsetWidth;
    img.classList.add('cn-zoom');
    cnt.textContent = (i + 1) + ' / ' + pics.length;
  };
  const auto = () => { clearInterval(timer); timer = setInterval(() => show(i + 1), 4500); };
  const close = () => { clearInterval(timer); ov.remove(); };
  ov.querySelector('.cn-x').addEventListener('click', close);
  ov.addEventListener('click', (ev) => { if (ev.target === ov) close(); });
  ov.querySelectorAll('.cn-b').forEach((b) => b.addEventListener('click', async () => {
    const a = b.getAttribute('data-a');
    if (a === 'next') { show(i + 1); auto(); return; }
    if (a === 'prev') { show(i - 1); auto(); return; }
    if (a === 'comment') {
      /* التعليق بيتبعت في المحادثة نفسها مع الصورة — مش بيتحفظ في الردود السريعة */
      if (cnRec && cnRec.state === 'recording') {
        cnRec.stop();
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        cnChunks = [];
        cnRec = new MediaRecorder(stream);
        cnRec.ondataavailable = (e) => { if (e.data && e.data.size) cnChunks.push(e.data); };
        cnRec.onstop = async () => {
          try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
          await new Promise((r) => setTimeout(r, 200));
          const blob = new Blob(cnChunks, { type: 'audio/webm' });
          cnRec = null;
          b.textContent = 'علّق صوتيًا';
          if (blob.size < 200) return toast('التعليق قصير أوي');
          try { await sendVoice(blob); toast('اتبعت التعليق في المحادثة'); }
          catch (e) { toast('التعليق مابعتش'); }
        };
        cnRec.start(250);
        b.textContent = 'وقّف التعليق';
        toast('بيسجّل… دوس تاني لما تخلص');
      } catch (e) { toast('الميكروفون مش متاح'); }
      return;
    }
  }));
  show(0); auto();
  window.__dcCinema = { count: pics.length, index: () => i, next: () => show(i + 1), close };
}
window.__dcOpenCinema = openCinema;

/* الناس القريبين: اختياري بالكامل — بنسأل الموقع مرة واحدة، بنخزّن إحداثيات خشنة على حسابك،
   وبنعرض بس اللي فعّلوا الاختيار ومسافتهم أقل من ٥ كم. مفيش تتبّع في الخلفية. */
function nearKm(a, b) {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLon = (b.lon - a.lon) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
/* علم محلي: «الموقع اتفعّل على الجهاز ده قبل كده». سفاري ماعندهاش permissions.query
   لـgeolocation، فمن غيره كانت النبضة بتفكر الإذن مش ممنوح ومابتشتغلش خالص. */
function geoGrantedFlag() { try { return localStorage.getItem('dchat.geoGranted') === '1'; } catch (e) { return false; } }
function nearbyGetPos() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        try { localStorage.setItem('dchat.geoGranted', '1'); } catch (e) {}
        resolve({ lat: p.coords.latitude, lon: p.coords.longitude });
      },
      (err) => {
        try { if (err && err.code === 1) localStorage.removeItem('dchat.geoGranted'); } catch (e) {}
        resolve(null);
      }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
  });
}
/* نبضة الظهور: طول ما الخاصية مفعّلة والتطبيق مفتوح، بنجدّد صلاحية السجل كل ١٠ دقايق بالآخر موقع
   معروف — عشان «لحد ما تقفلها» تبقى صح. لو التطبيق اتقفل، السجل بيخلص بعد ٣٠ دقيقة والسويب بيمسحه
   عند الفتح، ومفيش إحداثيات بتقعد على السيرفر. */
/* آخر موقع اتنشر — متغير في الموديول مش على myProfile: الـlistener بيستبدل myProfile مع كل نبضة presence،
   فأي حقل محلي عليه بيضيع. النبضة لازم تعتمد على حاجة مبتتمسحش. */
let nearbyLast = null;
let nearbyUntilLast = 0;
function nearbyBeatOnce(force) {
  return (async () => {
    try {
      if (!(myProfile && myProfile.nearbyOn)) return 'off';
      if (document.visibilityState !== 'visible') return 'hidden';
      const pos = nearbyLast || (myProfile && myProfile.nearby) || null;
      if (!pos) return 'nopos';
      const lat = Math.round(pos.lat * 100) / 100, lon = Math.round(pos.lon * 100) / 100;
      /* المقارنة على متغيرات الموديول مش على myProfile: الـlistener بيستبدل myProfile مع كل
         نبضة presence، فأي حقل محلي عليه بيضيع والقيمة بترجع صفر. */
      const pub = nearbyLast;
      const left = Number(nearbyUntilLast || 0) - Date.now();
      /* مفيش كتابة لو الموقع ماتحركش والصلاحية لسه فيها أكتر من ١٥ دقيقة —
         أقصى فجوة بين كتابتين ٢٠ دقيقة، والصلاحية ٣٠، فالظهور مش بيقع. */
      if (!force && pub && pub.lat === lat && pub.lon === lon && left > 15 * 60 * 1000) return 'skip';
      const until = Date.now() + 30 * 60 * 1000;
      await setDoc(doc(db, 'nearby', me.uid), {
        lat: lat, lon: lon, at: Date.now(), visible: true, expiresAt: new Date(until),
        name: String((myProfile && myProfile.name) || '').slice(0, 40),
      });
      await setDoc(doc(db, 'users', me.uid), { nearbyUntil: until }, { merge: true });
      nearbyLast = { lat: lat, lon: lon };
      nearbyUntilLast = until;
      if (myProfile) { myProfile.nearbyUntil = until; myProfile.nearbyPub = { lat: lat, lon: lon }; }
      return 'written';
    } catch (e) {
      /* غلطة هنا كانت بتتبلع بصمت قبل كده — دلوقتي ليها أثر في الكونسول */
      console.warn('nearby beat failed', (e && (e.code || e.message)) || e);
      return 'err';
    }
  })();
}
/* نبضة الظهور: كل ١٠ دقايق والتطبيق مفتوح بنجدّد صلاحية السجل بالآخر موقع معروف — عشان
   «لحد ما تقفلها» تبقى صح. لو التطبيق اتقفل، السجل بيخلص بعد ٣٠ دقيقة والسويب بيمسحه عند الفتح. */
function nearbyHeartbeatStart() {
  try { clearInterval(window.__dcNearbyBeat); } catch (e) {}
  window.__dcNearbyBeat = setInterval(() => { nearbyBeatOnce(); }, 10 * 60 * 1000);
}
async function openNearby() {
  const on = !!(myProfile && myProfile.nearbyOn);
  openModal('الناس القريبين',
    '<p class="muted small" style="margin-top:0">اختياري. موقعك التقريبي (≈١ كم) بيتحفظ على حسابك، وبيظهر لأي حد مفعّل الخاصية — لحد ما تقفلها. الصلاحية ٣٠ دقيقة وبتتجدد كل ما تفتح الشاشة دي أو كل ١٠ دقايق والتطبيق مفتوح؛ لو التطبيق اتقفل، سجل موقعك بيتمسح بعد ٣٠ دقيقة وبترجع تظهر أول ما تفتح الشاشة. مفيش تتبّع في الخلفية.</p>' +
    '<label class="prof-row" style="cursor:pointer"><b>فعّل ظهوري للقريبين (٥ كم)</b><input id="nb-on" type="checkbox"' + (on ? ' checked' : '') + '></label>' +
    '<div id="nb-out" class="muted small" style="margin-top:8px"></div>',
    'تمام', () => { window.__dcNbAuto = false; closeModal(); });
  const out = document.getElementById('nb-out');
  /* الشاشة دي هي التجديد: لو الخاصية مفعّلة، فتحها بيحدّث الموقع والصلاحية على طول (بدون ما المستخدم يدوس تاني).
     ولو المستخدم قفلها أو دوس «تمام» قبل ما التجديد يخلص، بنلغي التجديد — عشان مفيش كتابة بترجع بعد الإطفاء. */
  window.__dcNbAuto = !!on;
  if (on) setTimeout(() => { if (window.__dcNbAuto) { try { run(true); } catch (e) {} } }, 300);
  const run = async (auto) => {
    /* كل تشغيل بياخد رقم؛ أي تشغيل أقدم بيتلغى عند أول نقطة انتظار بعد كده —
       عشان التجديد التلقائي مايكتبش بعد ما المستخدم قفل الخاصية. */
    const gen = (window.__dcNbGen = (window.__dcNbGen || 0) + 1);
    const stale = () => window.__dcNbGen !== gen;
    if (!auto) window.__dcNbAuto = false;
    const want = !!(document.getElementById('nb-on') || {}).checked;
    if (!want) {
      /* القفل بيمسح سجل الموقع نفسه من مجموعة nearby — مفيش إحداثيات بتفضل */
      try { clearInterval(window.__dcNearbyBeat); } catch (e) {}
      try { await setDoc(doc(db, 'users', me.uid), { nearbyOn: false, nearbyUntil: deleteField() }, { merge: true }); } catch (e) {}
      try { await deleteDoc(doc(db, 'nearby', me.uid)); } catch (e) {}
      nearbyLast = null;
      nearbyUntilLast = 0;
      if (myProfile) { myProfile.nearbyOn = false; myProfile.nearbyUntil = 0; delete myProfile.nearby; }
      if (out) out.textContent = 'مقفول — محدش بيشوفك، وموقعك اتشال من حسابك.';
      return;
    }
    if (out) out.textContent = 'بجيب موقعك…';
    const pos = await nearbyGetPos();
    if (stale()) return;
    if (auto) {
      const box = document.getElementById('nb-on');
      if (!box || !box.checked || !(myProfile && myProfile.nearbyOn) || !window.__dcNbAuto) return;
    }
    if (!pos) { if (out) out.textContent = 'مش قادر أجيب موقعك — اتأكد من إذن الموقع.'; return; }
    /* مجموعة مستقلة `nearby` — مش مستند البروفايل، عشان القواعد تقفلها على نفسها */
    try {
      if (stale()) return;
      const until = Date.now() + 30 * 60 * 1000;
      await setDoc(doc(db, 'nearby', me.uid), {
        lat: Math.round(pos.lat * 100) / 100, lon: Math.round(pos.lon * 100) / 100,
        at: Date.now(), visible: true,
        /* الصلاحية ٣٠ دقيقة — القاعدة بتسمح بالـget بس قبل الوقت ده، والعميل بيجدّدها بالنبضة */
        expiresAt: new Date(until),
        name: String((myProfile && myProfile.name) || '').slice(0, 40),
      });
      /* nearbyUntil على مستند المستخدم = علامة التنضيف: السويب بيمسح السجل بس لو الوقت ده عدّى */
      if (stale()) { try { await deleteDoc(doc(db, 'nearby', me.uid)); } catch (e) {} return; }
      await setDoc(doc(db, 'users', me.uid), { nearbyOn: true, nearbyUntil: until }, { merge: true });
      nearbyLast = { lat: Math.round(pos.lat * 100) / 100, lon: Math.round(pos.lon * 100) / 100 };
      nearbyUntilLast = until;
      if (myProfile) { myProfile.nearbyUntil = until; myProfile.nearby = pos; myProfile.nearbyPub = { lat: Math.round(pos.lat * 100) / 100, lon: Math.round(pos.lon * 100) / 100 }; }
      nearbyHeartbeatStart();
    } catch (e) { if (out) out.textContent = 'مش قادر أسجّل موقعك — القواعد مابتسمحش بالكتابة.'; return; }
    if (myProfile) { myProfile.nearbyOn = true; myProfile.nearby = pos; }
    if (out) out.textContent = 'بدوّر على ناس قريبة…';
    let docs = [];
    try {
      /* القواعد المنشورة: allow list بشرط visible == true — فايرستور بيقيّم قواعد الـlist على مستند
         وهمي، فأي مقارنة بـrequest.time بترجع false. الوقت بيتفلتر تحت في العميل. */
      const snap = await getDocs(query(collection(db, 'nearby'), where('visible', '==', true), limit(50)));
      docs = snap.docs.map((d) => ({ uid: d.id, nearby: d.data() || {} })).filter((u) => u.uid !== me.uid);
    } catch (e) {
      /* لو القواعد رفضت القراءة بنقولها صريح بدل ما ندّعي إن مفيش حد */
      const code = String((e && (e.code || e.message)) || '');
      if (out) out.textContent = /permission|insufficient/i.test(code)
        ? 'قواعد فايرستور مابتسمحش للمتصفح يقرا قايمة المفعّلين — الخاصية محتاجة سطر في القواعد.'
        : 'مش قادر أجيب القايمة دلوقتي.';
      return;
    }
    /* أي إحداثيات أقدم من ٣٠ دقيقة بتتجاهل — محدش يفضل ظاهر بموقع قديم */
    const fresh = docs.filter((u) => {
      const at = Number((u.nearby || {}).at) || 0;
      return at && (Date.now() - at) < 30 * 60 * 1000;
    });
    const near = fresh.map((u) => ({ ...u, km: nearKm(pos, u.nearby) })).filter((u) => u.km <= 5).sort((a, b) => a.km - b.km);
    if (!out) return;
    out.textContent = near.length
      ? ('لقيت ' + near.length + ' قريب:\\n' + near.map((u) => '• ' + ((u.nearby && u.nearby.name) || 'مستخدم') + ' — ' + u.km.toFixed(1) + ' كم').join('\\n'))
      : 'مفيش حد قريب فعّل الظهور دلوقتي.';
  };
  const cb = document.getElementById('nb-on');
  if (cb) cb.addEventListener('change', run);
  if (on) run();
  window.__dcNearbyRun = () => { const c2 = document.getElementById('nb-on'); if (c2) c2.checked = true; return run(); };
}
window.__dcOpenNearby = openNearby;
window.__dcNearbyBeatNow = (force) => nearbyBeatOnce(!!force);

/* ردود ذكية: قوالب جاهزة بتتاقلم مع كلام آخر رسالة — مش ذكاء اصطناعي، والقايمة معلنة في الشاشة */
const SMART_RULES = [
  { k: ['بكرة', 'النهاردة', 'ميعاد', 'موعد', 'اجتماع', 'نتقابل'], r: ['تمام، الميعاد مناسب', 'مش هينفع، نأجّلها؟', 'أنا جاي'] },
  { k: ['فلوس', 'جنيه', 'مبلغ', 'دفع', 'حساب'], r: ['تمام، هحوّل', 'ابعتلي التفاصيل', 'استنى عليّ شوية'] },
  { k: ['مشكلة', 'عطل', 'باظ', 'واقف', 'مش شغال'], r: ['هبص عليها دلوقتي', 'ابعتلي صورة', 'جرّب تقفل وتفتح'] },
  { k: ['شكرا', 'متشكر', 'تسلم'], r: ['العفو', 'تحت أمرك', 'ولا يهمك'] },
  { k: ['مستعجل', 'بسرعة', 'ضروري'], r: ['بشتغل عليها دلوقتي', 'هخلصها في أقرب وقت', 'محتاج وقت أكتر'] },
];
function smartRepliesFor(text) {
  const t = String(text || '');
  for (const rule of SMART_RULES) {
    if (rule.k.some((w) => t.indexOf(w) >= 0)) return rule.r.slice();
  }
  return ['تمام', 'هرد عليك حالًا', 'ابعتلي تفاصيل أكتر'];
}
function openSmartReplies() {
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || window.__dcLastMsgs || [];
  const last = docs.length ? (docs[docs.length - 1].data ? docs[docs.length - 1].data() : {}) : {};
  const incoming = String(last.text || '').slice(0, 80);
  const list = smartRepliesFor(incoming);
  openModal('ردود ذكية',
    '<p class="muted small" style="margin-top:0">قوالب جاهزة على حسب آخر رسالة — مفيش ذكاء اصطناعي. آخر رسالة: «' + esc(incoming || '—') + '»</p>' +
    list.map((r, i) => '<button type="button" class="btn ghost sr-row" data-i="' + i + '" style="display:block;width:100%;text-align:start;margin-top:8px">' + esc(r) + '</button>').join(''),
    'تمام', () => closeModal());
  document.querySelectorAll('.sr-row').forEach((b) => b.addEventListener('click', async () => {
    const txt = list[Number(b.getAttribute('data-i'))];
    closeModal();
    try {
      const inp = document.getElementById('msg-input');
      const had = String((inp && inp.value) || '').trim();
      if (!inp) return toast('مفيش خانة كتابة');
      /* فيه كلام مكتوب؟ مفيش إرسال من غير تأكيد — الرد بيتحط في الخانة بس */
      inp.value = had ? (had + ' ' + txt) : txt;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      try { inp.focus(); } catch (e) {}
      if (had) { toast('الرد اتحط في الخانة — راجعه وابعته بنفسك'); return; }
      const send = document.getElementById('send-btn');
      if (send) send.click();
      toast('اتبعت: ' + txt);
    } catch (e) { toast('مابعتش'); }
  }));
  window.__dcSmartReplies = list.slice();
}
window.__dcOpenSmartReplies = openSmartReplies;

function dchatNickname() {
  const t = activeChat || (allChats || [])[0];
  if (!t) { toast('مفيش محادثات'); return; }
  const key = 'dcNick:' + t.id;
  const cur = DCget(key, '');
  openModal('اسم مستعار لكل جهة',
    '<p class="muted small">اسم بيظهرلك انت بس في القايمة وفي عنوان المحادثة.</p>' +
    '<label class="field"><span>الاسم المستعار</span><input id="nick-in" type="text" maxlength="30" value="' + esc(cur) + '" placeholder="فاضي = الاسم الأصلي"></label>' +
    '<label class="prof-row" style="cursor:pointer"><b>إخفاء صورة الجهة</b><input id="nick-nopic" type="checkbox"' + (DCget('dcNoPic:' + t.id, false) ? ' checked' : '') + '></label>' +
    '<p class="muted small">لما تقفله، القايمة بتعرض الحرف الأول بدل الصورة — على جهازك انت بس.</p>',
    'احفظ', () => {
      const v = String((document.getElementById('nick-in') || {}).value || '').trim();
      if (v) DCset(key, v); else { try { localStorage.removeItem(key); } catch (e) {} }
      const nopic = !!(document.getElementById('nick-nopic') || {}).checked;
      if (nopic) DCset('dcNoPic:' + t.id, true); else { try { localStorage.removeItem('dcNoPic:' + t.id); } catch (e) {} }
      try { renderChats(); } catch (e) {}
      toast(v ? 'اتحفظ الاسم المستعار' : 'اتشال');
    });
}
window.__dcNick = (id) => DCget('dcNick:' + id, '');

function dchatUnitConvert() {
  const conv = (v, f, t2) => {
    const m = { m: 1, km: 1000, cm: 0.01, ft: 0.3048, in: 0.0254 };
    return v * m[f] / m[t2];
  };
  openModal('تحويل وحدات',
    '<label class="field"><span>القيمة</span><input id="u-v" type="number" value="1" step="0.01"></label>' +
    '<label class="field"><span>من</span><input id="u-f" type="text" value="m" maxlength="3" dir="ltr"></label>' +
    '<label class="field"><span>إلى</span><input id="u-t" type="text" value="ft" maxlength="3" dir="ltr"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="u-out">—</b><span>النتيجة</span></div></div>' +
    '<p class="muted small" dir="ltr">m · km · cm · ft · in</p>',
    'حوّل', () => {
      const v = Number((document.getElementById('u-v') || {}).value || 0);
      const f = String((document.getElementById('u-f') || {}).value || 'm');
      const t2 = String((document.getElementById('u-t') || {}).value || 'ft');
      const out = document.getElementById('u-out');
      const r = conv(v, f, t2);
      if (out) out.textContent = isFinite(r) ? (Math.round(r * 1000) / 1000) : 'وحدة مش معروفة';
    });
}

function dchatPercentCalc() {
  openModal('حاسبة النسبة',
    '<label class="field"><span>النسبة %</span><input id="pc-p" type="number" value="15" step="0.1"></label>' +
    '<label class="field"><span>من الرقم</span><input id="pc-v" type="number" value="200" step="0.1"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="pc-out">—</b><span>الناتج</span></div></div>',
    'احسب', () => {
      const p = Number((document.getElementById('pc-p') || {}).value || 0);
      const v = Number((document.getElementById('pc-v') || {}).value || 0);
      const out = document.getElementById('pc-out');
      if (out) out.textContent = String(Math.round((p * v / 100) * 100) / 100);
    });
}

function openArabicFonts() {
  const cur = DCget('dcFont', 'system');
  const opts = [
    ['system', 'خط النظام', 'inherit'],
    ['cairo', 'خط عريض واضح', '"Segoe UI", Tahoma, sans-serif'],
    ['serif', 'خط بمُشرّفات', 'Amiri, "Times New Roman", serif'],
    ['mono', 'خط ثابت العرض', '"Courier New", monospace'],
  ];
  openModal('خطوط عربية وأحجام',
    '<p class="muted small">الخط ده بيتطبق على نص الرسايل في كل المحادثات.</p>' +
    '<div class="prof-card">' + opts.map((o) => '<div class="prof-row"><b style="font-family:' + o[2] + '">' + esc(o[1]) + '</b><button type="button" class="btn ghost" data-font="' + o[0] + '">' + (cur === o[0] ? 'مختار' : 'اختار') + '</button></div>').join('') + '</div>');
  document.querySelectorAll('[data-font]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-font');
    const o = opts.find((x) => x[0] === id);
    DCset('dcFont', id);
    try { dchatApplyFont(); } catch (e) {}
    openArabicFonts();
    toast('اتغير الخط');
  }));
}
function openSelfChat() {
  if (!me || !me.uid) { toast('سجّل الدخول الأول'); return; }
  const id = me.uid;
  openModal('دردشة ذاتية',
    '<p class="muted small">محادثة مع نفسك: ملاحظات وروابط وإشارات مرجعية بتفضل معاك.</p>',
    'افتح', async () => {
      closeModal();
      try {
        await setDoc(doc(db, 'chats', id), { members: [me.uid], hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
        openChat(id, me.uid, 'أنا');
      } catch (e) { toast('مش قادر أفتحها'); }
    });
}
function openSafeDrive() {
  openModal('وضع القيادة الآمنة',
    '<p class="muted small">٣ أزرار كبيرة بس — أقل لمس وأقل تشتيت.</p>' +
    '<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">' +
    '<button type="button" class="btn" id="drive-call" style="padding:18px;font-size:18px">اتصل بآخر محادثة</button>' +
    '<button type="button" class="btn" id="drive-reply" style="padding:18px;font-size:18px">رد سريع: «أنا في الطريق»</button>' +
    '<button type="button" class="btn" id="drive-home" style="padding:18px;font-size:18px">رجوع للرئيسية</button></div>',
    'تمام', () => closeModal());
  const dc2 = document.getElementById('drive-call');
  if (dc2) dc2.onclick = () => {
    const last = DCget('dcLastChat', null);
    if (!last || !last.peerUid) { toast('مفيش محادثة أخيرة'); return; }
    try { startCall('voice', last.peerUid, last.name || ''); } catch (e) { toast('المكالمة مش متاحة دلوقتي'); }
  };
  const dr = document.getElementById('drive-reply');
  if (dr) dr.onclick = async () => {
    const last = DCget('dcLastChat', null);
    if (!last || !last.id) { toast('مفيش محادثة أخيرة'); return; }
    try {
      await setDoc(doc(collection(db, 'chats', last.id, 'messages')), { from: me.uid, text: 'أنا في الطريق', ts: serverTimestamp(), type: 'text' });
      toast('اتبعت الرد');
    } catch (e) { toast('مابعثش'); }
  };
  const dh = document.getElementById('drive-home');
  if (dh) dh.onclick = () => { closeModal(); try { setTab('chats'); } catch (e) {} };
}
function openDailyReminder() {
  const r = DCget('dcReminder', null);
  openModal('منبه يومي',
    '<p class="muted small">وقت بتفتكره كل يوم إنك ترجع تطمن على رسايلك.</p>' +
    '<label class="field"><span>الوقت (٢٤ ساعة)</span><input id="rem-time" type="time" value="' + esc((r && r.time) || '20:00') + '"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="rem-state">' + (r && r.on ? ('مفعّل — ' + esc(r.time)) : 'مقفول') + '</b><span>الحالة</span></div></div>',
    'احفظ', () => {
      const t = document.getElementById('rem-time');
      DCset('dcReminder', { time: String((t && t.value) || '20:00'), on: true, lastFired: '' });
      toast('اتحفظ المنبه');
    });
}
function openQuickTasks() {
  const list = DCget('dcTasks', []);
  openModal('قائمة مهام سريعة',
    '<p class="muted small">مهامك بتتحفظ على الجهاز، ومش بتتبعت لأي حد.</p>' +
    '<label class="field"><span>مهمة جديدة</span><input id="task-new" type="text" maxlength="80" placeholder="اكتب مهمة"></label>' +
    '<div class="prof-card" id="task-list">' + (list.length ? list.map((t, i) => '<div class="prof-row"><b>' + (t.done ? '✓ ' : '') + esc(t.t) + '</b><button type="button" class="btn ghost" data-task="' + i + '">' + (t.done ? 'شيل' : 'خلص') + '</button></div>').join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش مهام لسه</span></div>') + '</div>',
    'ضيف', () => {
      const el2 = document.getElementById('task-new');
      const t = String((el2 && el2.value) || '').trim();
      if (!t) { toast('اكتب مهمة'); return; }
      const cur = DCget('dcTasks', []); cur.push({ t, done: false }); DCset('dcTasks', cur.slice(-50));
      openQuickTasks();
    });
  document.querySelectorAll('[data-task]').forEach((b) => b.addEventListener('click', () => {
    const cur = DCget('dcTasks', []); const i = Number(b.getAttribute('data-task'));
    if (cur[i]) cur[i].done = !cur[i].done; DCset('dcTasks', cur); openQuickTasks();
  }));
}
function openQuickNote() {
  const n = DCget('dcNote', '');
  openModal('ملاحظة سريعة',
    '<p class="muted small">ملاحظة واحدة بتفضل على الجهاز.</p>' +
    '<label class="field"><span>الملاحظة</span><input id="note-txt" type="text" maxlength="300" value="' + esc(n) + '" placeholder="اكتب حاجة"></label>',
    'احفظ', () => {
      const el2 = document.getElementById('note-txt');
      DCset('dcNote', String((el2 && el2.value) || ''));
      toast('اتحفظت الملاحظة');
    });
}
function openAgeCalc() {
  openModal('حاسبة العمر',
    '<p class="muted small">اكتب تاريخ ميلادك ويطلعلك عمرك بالسنين والأيام.</p>' +
    '<label class="field"><span>تاريخ الميلاد</span><input id="age-date" type="date"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="age-out">—</b><span>العمر</span></div></div>',
    'احسب', () => {
      const i = document.getElementById('age-date');
      const v = String((i && i.value) || '');
      const out = document.getElementById('age-out');
      if (!v || !out) { toast('اختار تاريخ'); return; }
      const d = new Date(v + 'T00:00:00');
      if (isNaN(d.getTime())) { toast('تاريخ غير صحيح'); return; }
      const days = Math.floor((Date.now() - d.getTime()) / 86400000);
      if (days < 0) { out.textContent = 'التاريخ في المستقبل'; return; }
      out.textContent = Math.floor(days / 365) + ' سنة و ' + (days % 365) + ' يوم (' + days + ' يوم)';
    });
}
function openBillSplit() {
  openModal('تقسيم الفاتورة',
    '<p class="muted small">اكتب المبلغ وعدد الناس ويطلعلك نصيب كل واحد.</p>' +
    '<label class="field"><span>المبلغ</span><input id="bill-total" type="number" min="0" step="0.01" placeholder="0"></label>' +
    '<label class="field"><span>عدد الناس</span><input id="bill-people" type="number" min="1" step="1" value="2"></label>' +
    '<div class="prof-card"><div class="prof-row"><b id="bill-out">—</b><span>نصيب كل واحد</span></div></div>',
    'احسب', () => {
      const t = Number((document.getElementById('bill-total') || {}).value || 0);
      const n = Math.max(1, Number((document.getElementById('bill-people') || {}).value || 1));
      const out = document.getElementById('bill-out');
      if (!out) return;
      if (!t || t <= 0) { out.textContent = 'اكتب مبلغ'; return; }
      out.textContent = (Math.round((t / n) * 100) / 100) + ' لكل واحد (من ' + t + ' على ' + n + ')';
    });
}
function openStorageState() {
  let bytes = 0; const rows2 = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i); const v = localStorage.getItem(k) || '';
      const n = (k.length + v.length) * 2;
      bytes += n;
      rows2.push({ k, n });
    }
  } catch (e) {}
  rows2.sort((a, b) => b.n - a.n);
  openModal('حالة التخزين',
    '<p class="muted small">' + Math.round(bytes / 1024) + ' كيلو مستخدمة على الجهاز في ' + rows2.length + ' مفتاح.</p>' +
    '<div class="prof-card">' + (rows2.slice(0, 8).map((r) => '<div class="prof-row"><b>' + Math.round(r.n / 1024 * 10) / 10 + ' ك.ب</b><span dir="ltr">' + esc(r.k.slice(0, 28)) + '</span></div>').join('') || '<div class="prof-row"><b>فاضي</b><span>مفيش حاجة محفوظة</span></div>') + '</div>');
}
function openPriorityChats() {
  const pr = DCget('dcPriority', []);
  const list = (allChats || []).slice(0, 20);
  openModal('محادثات الأولوية',
    '<p class="muted small">اللي تعلّمه هنا بيطلع فوق القائمة.</p>' +
    '<div class="prof-card" id="prio-list">' + (list.length ? list.map((c) => {
      const on = pr.indexOf(c.id) >= 0;
      return '<div class="prof-row"><b>' + esc(c.name || 'محادثة') + '</b><button type="button" class="btn ghost" data-prio="' + esc(c.id) + '">' + (on ? '⚡ أولوية' : 'عادي') + '</button></div>';
    }).join('') : '<div class="prof-row"><b>مفيش</b><span>مفيش محادثات</span></div>') + '</div>');
  document.querySelectorAll('[data-prio]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-prio');
    const cur = DCget('dcPriority', []);
    const i = cur.indexOf(id);
    if (i >= 0) cur.splice(i, 1); else cur.push(id);
    DCset('dcPriority', cur);
    openPriorityChats();
    try { renderChats(); } catch (e) {}
  }));
}

async function openChat(chatId, peerUid, label, meta) {
  /* سجل اليوم: عدّاد محادثات مفتوحة */
  try {
    const log = DCget('dcDayLog', {});
    const day = new Date().toISOString().slice(0, 10);
    log[day] = log[day] || { sent: 0, chats: 0 };
    log[day].chats = (log[day].chats || 0) + 1;
    const keys = Object.keys(log).sort().reverse().slice(0, 30);
    const trimmed = {}; keys.forEach((k) => { trimmed[k] = log[k]; });
    DCset('dcDayLog', trimmed);
  } catch (e) {}
  /* وضع الأطفال: حتى لو حد لاقى المحادثة من مكان تاني، مش بتتفتح */
  let _childC = (allChats || []).find((x) => x.id === chatId) || (meta && meta.isGroup ? { type: 'group' } : null);
  if (childState().on && !_childC && chatId) {
    /* فتحة من إشعار أو دعوة قبل تحميل القايمة: بنقرا المحادثة نفسها قبل ما نسمح */
    try { const _cs = await getDoc(doc(db, 'chats', chatId)); if (_cs.exists()) _childC = { id: chatId, ..._cs.data() }; } catch (e) {}
  }
  /* منشن معلّق من الإعدادات: بيتحط أول ما المحادثة تفتح */
  setTimeout(() => {
    try {
      try { dchatApplyFont(); dchatApplyBlur(); } catch (e) {}
      if (!DCget('dcPendingMention', false)) return;
      const t2 = (allChats || []).find((x) => x.id === chatId) || { members: [me.uid] };
      const names = (t2.members || []).filter((u) => u !== me.uid).map((u) => '@' + (senderCache.get(u) || String(u || '').slice(0, 6))).join(' ');
      const inp = document.getElementById('msg-input');
      if (inp) {
        inp.value = (inp.value ? inp.value + ' ' : '') + (names || '@الكل');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        localStorage.removeItem('dcPendingMention');
      }
    } catch (e) {}
  }, 700);
  /* قفل المحادثة بكلمة سر: قبل أي فتح */
  try {
    const _pin = DCget('dcPin:' + chatId, '');
    if (_pin && !unlockedPins[chatId]) { askPin(chatId, peerUid, label, meta); return; }
  } catch (e) {}
  /* «كمّل من حيث ما وقفت» + سجل اليوم: بعد فحص وضع الأطفال، مش قبله */
  try { localStorage.setItem('dcLastChat', JSON.stringify({ id: chatId, peerUid: peerUid || '', name: label || '', at: Date.now() })); } catch (e) {}
  if (childBlocks(_childC)) { try { toast('مقفول في وضع الأطفال'); } catch (e) {} return; }
  try { if (chatId) localStorage.setItem('dchat.lastChat', chatId); } catch (e) {}
  setTimeout(() => { try { applyChatFont(chatId); } catch (e) {} try { applyChatWallpaper(chatId); } catch (e) {} }, 60);
  /* فتح محادثة بسرعة ورا التانية: كل فتحة بتاخد رقم، وأي فتحة قديمة بتسيب الشغل
     بمجرد ما رقمها يبقى قديم — وإلا اشتراكاتها تفضل راكبة والشاشة على محادثة تانية. */
  const gen = ++openChatGen;
  const stale = () => gen !== openChatGen;
  const from = document.body.dataset.screen;
  const returnTab = from === '#screen-channels' ? 'channels' : from === '#screen-groups' ? 'groups' : from === '#screen-contacts' ? 'contacts' : 'chats';
  if (chatPin(chatId) && !chatUnlocked.has(chatId)) {
    const ok = await askChatPin(chatId);
    if (!ok) { if (window.__shellTab) window.__shellTab(returnTab); else show('#screen-home'); return; }
  }
  const isGroup = !!(meta && meta.isGroup);
  activeChat = { id: chatId, peerUid, label, isGroup, returnTab, members: (meta && meta.members) || null,
                 isChannel: !!(meta && meta.channel), owner: (meta && meta.owner) || null,
                 readOnly: false, admins: [] };
  $('#peer-name').textContent = label;
  try { document.querySelectorAll('#audio-call-btn,#video-call-btn').forEach((b) => { b.hidden = !!(meta && meta.channel); }); } catch (e) {}
  /* أول رسالة غير مقروءة بتتحسب من وقت آخر قراءة مسجل في مستند المحادثة —
     عدّاد القايمة بيتصفّر بسرعة، والوقت ده أوضح وأصدق. */
  firstUnreadN = 0; firstUnreadNode = null;
  blockedMe = false;
  if (peerUid && peerUid !== me.uid) {
    try {
      const ps = await getDoc(doc(db, 'users', peerUid));
      const pb = (ps.exists() && ps.data().blocked) || {};
      const v = pb[me.uid];
      if (v) { const until = Number(v) || 0; blockedMe = !(until > 0 && until <= Date.now()); }
    } catch (e) {}
  }
  if (stale()) return;
  peerPolicyState = '';
  if (peerUid && peerUid !== me.uid && !isGroup) {
    const pol = await peerPolicy(peerUid);
    if (stale()) return;
    if (pol === 'none') peerPolicyState = 'none';
  }
  paintBlockBar();
  try {
    const cs = await getDoc(doc(db, 'chats', chatId));
    const cd = cs.exists() ? cs.data() : {};
    /* عميل قديم ممكن يكون عمل المحادثة من غير حقل hidden — والاستعلام المفلتر مايرجّعهاش.
       أول ما حد يفتحها بنكتب الحقل، فترجع تظهر في القايمة. (مابنلمسش hidden لو موجود.) */
    if (cs.exists() && !('hidden' in cd)) { try { await updateDoc(doc(db, 'chats', chatId), { hidden: false }); } catch (e) {} }
    /* وقت آخر قراءة: من المستند لو إيصالات القراءة مفتوحة، وإلا من الجهاز نفسه —
       من غير الرجوع التاني مفيش مرجع خالص والزرار يفضل مخفي. */
    if (isGroup) { activeChat.readOnly = !!cd.readOnly; activeChat.admins = Array.isArray(cd.admins) ? cd.admins : []; }
    let localRead = 0;
    try { localRead = Number(localStorage.getItem('lastRead:' + chatId) || 0) || 0; } catch (e) {}
    firstUnreadAt = Math.max(Number(((cd.reads || {})[me.uid]) || 0), localRead);
    docUnread = Math.max(0, Number(((cd.unread || {})[me.uid]) || 0));
  } catch (e) { firstUnreadAt = 0; }
  paintUnreadJump();
  try {
    const box = $('#messages');
    const t0 = Date.now();
    if (box && !box.dataset.unreadWire) {
      box.dataset.unreadWire = '1';
      box.addEventListener('scroll', () => {
        if (!firstUnreadN || Date.now() - (Number(box.dataset.unreadAt) || 0) < 2500) return;
        if ((box.scrollHeight - box.scrollTop - box.clientHeight) < 60) { firstUnreadN = 0; paintUnreadJump(); }
      });
    }
    if (box) box.dataset.unreadAt = String(Date.now());
  } catch (e) {}
  watchPeerLiveLoc(peerUid);
  $('#peer-avatar').removeAttribute('src');
  $('#peer-state').textContent = isGroup
    ? (activeChat.isChannel ? ('قناة · ' + channelSubs((allChats || []).find((x) => x.id === chatId) || { members: activeChat.members }) + ' مشترك') : (groupMembers(activeChat.members).length + ' أعضاء'))
    : '';
  applyChannelMode();
  const _pav = document.querySelector('.pp-av');
  if (_pav) { _pav.classList.remove('has-story'); _pav.onclick = null; _pav.title = ''; }
  if (isGroup) {
    if (meta && meta.photo) $('#peer-avatar').src = meta.photo;
  } else {
    const _ps = storiesOf(peerUid);
    if (_pav && _ps.length) {
      _pav.classList.add('has-story');
      _pav.title = 'ستوري';
      _pav.onclick = () => openStoryViewer(_ps, 0);
    }
    const p = await loadProfile(peerUid);
    if (stale()) return;
    if (p.photoURL) $('#peer-avatar').src = p.photoURL;
  }
  if (stale()) return;
  applyFocusRead();
  try { applyWallpaper(activeChat ? activeChat.id : ''); } catch (e) {}
  show('#screen-chat');
  $('#messages').innerHTML = '';
  resetMessageCache();
  msgPage = 40;
  // fetch the hidden list fresh for this chat instead of trusting whatever arrived first
  try {
    const pv = await getDoc(doc(db, 'users', me.uid, 'private', 'me'));
    if (pv.exists()) {
      myPrivate = pv.data();
      hiddenMsgs = new Set((myPrivate.hiddenMsgs || []).filter(Boolean));
    }
  } catch (e) { console.warn('private record', String(e)); }
  if (stale()) return;
  if (peerStateTimer) { clearInterval(peerStateTimer); peerStateTimer = null; }
  peerStateTimer = setInterval(() => {
    if (!lastPeerProfile) return;
    const el = document.getElementById('peer-state');
    if (!el || el.textContent === 'بيكتب…') return;
    const hidHere = !!(peerUid && chatPresenceHidden[peerUid]);
    const label = hidHere ? 'آخر ظهور مخفي' : presenceLabel(lastPeerProfile);
    if (el.textContent !== label) el.textContent = label;
    el.classList.toggle('is-online', !hidHere && isOnlineNow(lastPeerProfile));
  }, 15000);
  if (stale()) return;
  if (messagesUnsub) messagesUnsub();
  if (peerUnsub) { peerUnsub(); peerUnsub = null; }
  if (!isGroup && peerUid) peerUnsub = listen(doc(db, 'users', peerUid), (s) => {
    if (!s.exists()) return;
    const d = s.data();
    $('#peer-name').textContent = d.name || label;
    if (d.photoURL) $('#peer-avatar').src = d.photoURL;
    lastPeerProfile = d;
    const hidHere = !!(peerUid && chatPresenceHidden[peerUid]);
    lastPeerState = hidHere ? 'آخر ظهور مخفي' : presenceLabel(d);
    const stEl = $('#peer-state');
    if (stEl) {
      stEl.classList.toggle('is-online', !hidHere && isOnlineNow(d));
      if (stEl.textContent !== 'بيكتب…') stEl.textContent = lastPeerState;
    }
  });
  if (chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
  chatDocUnsub = listen(doc(db, 'chats', chatId), (s) => {
    if (!s.exists()) return;
    const c = s.data() || {};
    chatMeta = c;
    startDeleteSweeper();
    chatPresenceHidden = c.presenceHidden || {};
    if (peerUid && chatPresenceHidden[peerUid]) {
      const st = $('#peer-state');
      if (st && st.textContent !== 'بيكتب…') { st.textContent = 'آخر ظهور مخفي'; st.classList.remove('is-online'); }
      lastPeerState = 'آخر ظهور مخفي';
    }
    // once the server carries the vote I made, the local copy is no longer needed
    Object.keys(pollLocal).forEach((mid) => {
      const srv = (c.polls || {})[mid] || {};
      Object.keys(pollLocal[mid]).forEach((u) => { if (String(srv[u]) === String(pollLocal[mid][u])) delete pollLocal[mid][u]; });
      if (!Object.keys(pollLocal[mid]).length) delete pollLocal[mid];
    });
    const sig = JSON.stringify(c.polls || {});
    if (sig !== pollSig) { pollSig = sig; setTimeout(() => { try { rerenderMessages(); } catch (e) {} }, 0); }
    const ssig = JSON.stringify(c.scheduledDeletes || {});
    if (ssig !== sdSig) { sdSig = ssig; setTimeout(() => { try { rerenderMessages(); } catch (e) {} }, 0); }
    const esig = JSON.stringify(c.editLog || {});
    if (esig !== elSig) { elSig = esig; setTimeout(() => { try { rerenderMessages(); } catch (e) {} }, 0); }
    const hsig = JSON.stringify(c.highlights || {});
    if (hsig !== hlSig) { hlSig = hsig; setTimeout(() => { try { rerenderMessages(); } catch (e) {} }, 0); }
    if (activeChat && activeChat.isGroup && c.members) activeChat.members = c.members;
    if (activeChat && activeChat.isGroup) {
      const wasRO = !!activeChat.readOnly;
      activeChat.readOnly = !!c.readOnly;
      activeChat.admins = Array.isArray(c.admins) ? c.admins : [];
      if (wasRO !== activeChat.readOnly) { try { applyChannelMode(); } catch (e) {} }
    }
    const ty = c.typing || {};
    const t = Object.keys(ty).filter((u) => u !== me.uid).reduce((mx, u) => Math.max(mx, Number(ty[u] || 0)), 0);
    if (Date.now() - t < 5000 && !ux.notyping) {
      $('#peer-state').textContent = 'بيكتب…';
      clearTimeout(window.__typingHide);
      window.__typingHide = setTimeout(() => {
        const st = $('#peer-state');
        if (st.textContent === 'بيكتب…') st.textContent = lastPeerState;
      }, 5200);
    }
    /* الوراثة بعلامة صريحة بس (inherit) — القيمة 0 القديمة معناها «متتمسحش» زي الأول */
    const _vObj = (c.vanish && typeof c.vanish === 'object') ? c.vanish : null;
    const _hasSetting = !!_vObj && (('seconds' in _vObj) || _vObj.inherit === true);
    const _rawV = Number((_vObj && _vObj.seconds) || 0);
    if (!_hasSetting || _vObj.inherit === true) {
      const _dv = defVanishSec();
      vanishSec = _dv || 0;
      if (_dv) { try { toast('مؤقت الاختفاء الافتراضي شغال — الرسايل الجديدة تتمسح بعد ' + vanishLabel(_dv)); } catch (e) {} }
    } else if (_rawV > 0) vanishSec = _rawV;
    else vanishSec = 0;
    peerReads = (activeChat && activeChat.isGroup)
      ? Object.keys(c.reads || {}).filter((u) => u !== me.uid).reduce((mx, u) => Math.max(mx, Number((c.reads || {})[u] || 0)), 0)
      : (c.reads || {})[peerUid] || 0;
    renderTicks();
    /* قناة إعلان فقط: غير المشرفين مش بيكتبوا — الخانة نفسها بتتعطل، من غير أي DOM جديد */
    try {
      const adm = Array.isArray(c.admins) ? c.admins : [];
      const ownerId = c.createdBy || c.owner || '';
      const canPost = !c.announceOnly || adm.indexOf(me.uid) >= 0 || ownerId === me.uid;
      const inp = document.getElementById('msg-input');
      if (inp) {
        inp.disabled = !canPost;
        inp.placeholder = canPost ? 'الرسالة' : 'قناة إعلان فقط — الكتابة للمشرفين';
      }
    } catch (e) {}
    const pin = c.pinnedMessage;
    if (pin && pin.text) {
      $('#pinned-text').textContent = pin.text.slice(0, 120);
      $('#pinned-bar').hidden = false;
    } else { $('#pinned-bar').hidden = true; }
  });
  try { const d = localStorage.getItem('draft:' + chatId); if (d) $('#msg-input').value = d; else $('#msg-input').value = ''; } catch (e) {}
  setTimeout(() => { try { autoGrowComposer(); } catch (e) {} }, 80);
  replyTo = null; $('#reply-bar').hidden = true;
  try {
    const inp0 = document.getElementById('msg-input');
    if (inp0) { inp0.disabled = false; inp0.placeholder = 'الرسالة'; }
  } catch (e) {}
  subscribeMessages(chatId);
  try { renderLocalPins(); } catch (e) {}
  setPresence(true);
}

/* swipe a message to the side to reply to it — the gesture a chat app is expected to have */
let swipeStart = null;
const msgBox = $('#messages');
/* «نط للجديد»: shows up when the conversation is scrolled away from the newest message */
(function jumpToNew() {
  const btn = document.getElementById('jump-new');
  if (!btn || !msgBox) return;
  const atBottom = () => (msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight) < 80;
  const composerEl = document.querySelector('.composer');
  const inputEl = document.getElementById('msg-input');
  const paint = () => {
    const away = !atBottom() && msgBox.scrollHeight > msgBox.clientHeight + 40;
    const typing = !!(inputEl && (document.activeElement === inputEl || (inputEl.value || '').trim()));
    btn.hidden = !away || typing;
    if (!btn.hidden) { const _jb = document.getElementById('jump-bottom'); if (_jb) _jb.style.display = 'none'; }
    if (composerEl) btn.style.bottom = (composerEl.offsetHeight + 14) + 'px';
  };
  msgBox.addEventListener('scroll', paint, { passive: true });
  if (inputEl) {
    ['input', 'focus', 'blur'].forEach((ev) => inputEl.addEventListener(ev, () => setTimeout(paint, 0)));
  }
  btn.addEventListener('click', () => {
    msgBox.scrollTo({ top: msgBox.scrollHeight, behavior: 'smooth' });
    setTimeout(paint, 350);
  });
  setInterval(() => { if (appActive()) paint(); }, 1500);
  window.__paintJump = paint;
})();
if (msgBox) {
  msgBox.addEventListener('touchstart', (ev) => {
    const b = ev.target.closest && ev.target.closest('.msg');
    if (!b || !b.dataset.mid) { swipeStart = null; return; }
    swipeStart = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, node: b, dx: 0 };
  }, { passive: true });
  msgBox.addEventListener('touchmove', (ev) => {
    if (!swipeStart) return;
    const dx = ev.touches[0].clientX - swipeStart.x;
    const dy = ev.touches[0].clientY - swipeStart.y;
    if (Math.abs(dy) > Math.abs(dx)) { swipeStart.node.style.transform = ''; swipeStart = null; return; }
    swipeStart.dx = dx;
    swipeStart.node.style.transform = 'translateX(' + Math.max(-72, Math.min(72, dx)) + 'px)';
  }, { passive: true });
  const endSwipe = () => {
    if (!swipeStart) return;
    const { node, dx } = swipeStart;
    node.style.transform = '';
    swipeStart = null;
    if (Math.abs(dx) < 60) return;
    const id = node.dataset.mid;
    const doc = lastMessagesSnap && lastMessagesSnap.docs ? lastMessagesSnap.docs.find((d) => d.id === id) : null;
    if (!doc) return;
    setReply({ ...doc.data(), id }, '');
    try { window.__dcReplyAt = Date.now(); } catch (e) {}
    toast('بتنزل رد على الرسالة دي');
  };
  msgBox.addEventListener('touchend', endSwipe);
  msgBox.addEventListener('touchcancel', () => { if (swipeStart) { swipeStart.node.style.transform = ''; swipeStart = null; } });
}

if ($('#sel-cancel')) $('#sel-cancel').addEventListener('click', () => setSelectMode(false));
/* Hiding a message is reversible now: it asks first, offers an undo straight away,
   and every hidden message can be brought back from الإعدادات ← الرسائل المخفية. */
async function restoreHiddenMessages(ids) {
  ids.forEach((id) => hiddenMsgs.delete(id));
  try { rerenderMessages(); } catch (e) {}
  try {
    for (const id of ids) await saveProfile(me.uid, { hiddenMsgs: arrayRemove(id) });
    toast('رجعت');
  } catch (e) {
    ids.forEach((id) => hiddenMsgs.add(id));
    try { rerenderMessages(); } catch (e2) {}
    toast('مش قادر أرجّعها دلوقتي');
  }
}

async function hideMessages(ids) {
  if (!ids.length) return;
  ids.forEach((id) => hiddenMsgs.add(id));
  try { rerenderMessages(); } catch (e) {}
  setSelectMode(false);
  try {
    await saveProfile(me.uid, { hiddenMsgs: arrayUnion(...ids) });
    openModal('اتشالت عندك',
      '<p class="muted small">' + (ids.length > 1 ? ids.length + ' رسالة اتشالت' : 'الرسالة اتشالت') + ' من عندك انت بس.</p>' +
      '<p class="muted small">لو ده حصل بالغلط، اضغط «تراجع» وترجع في مكانها.</p>',
      'تراجع', async () => { closeModal(); await restoreHiddenMessages(ids); });
  } catch (e) {
    ids.forEach((id) => hiddenMsgs.delete(id));
    try { rerenderMessages(); } catch (e2) {}
    toast('الحذف ماحصلش');
  }
}

if ($('#sel-hide')) $('#sel-hide').addEventListener('click', () => {
  if (!selectedIds.size) return toast('اختار رسالة الأول');
  const ids = Array.from(selectedIds);
  setTimeout(() => openModal('إخفاء ' + ids.length + ' رسالة؟',
    '<p class="muted small">هتتشال من عندك انت بس، ومش هتتشال من عند اللي بعتها.</p>' +
    '<p class="muted small">تقدر ترجّعها في أي وقت من الإعدادات ← الرسائل المخفية.</p>',
    'إخفاء', async () => { closeModal(); await hideMessages(ids); }), 60);
});
/* Quote several messages at once: they go into the reply in reading order, oldest first. */
if ($('#sel-copy')) $('#sel-copy').addEventListener('click', async () => {
  const docs = selectedDocs();
  if (!docs.length) return toast('اختار رسالة الأول');
  const lines = docs.map((d) => String(d.data().text || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!lines.length) return toast('مفيش نص في اللي اخترته');
  const ok = await copyText(lines.join('\n'));
  toast(ok ? ('اتنسخ ' + lines.length + ' رسالة') : 'النسخ ماحصلش');
});
if ($('#sel-quote')) $('#sel-quote').addEventListener('click', () => {
  const docs = selectedDocs();
  if (!docs.length) return toast('اختار رسالة الأول');
  const lines = docs.map((d) => String(d.data().text || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!lines.length) return toast('مفيش نص في اللي اخترته');
  const joined = lines.map((t, i) => (i + 1) + '. ' + t).join('\n');
  const last = docs[docs.length - 1];
  replyTo = {
    id: last.id,
    text: (lines.length > 1 ? lines.length + ' رسائل: ' : '') + lines[0].slice(0, 80),
    from: last.data().from,
    quote: joined.slice(0, 400),
  };
  const who = document.getElementById('reply-who');
  const txt = document.getElementById('reply-text');
  if (who) who.textContent = lines.length > 1 ? 'رد على ' + lines.length + ' رسائل' : 'رد على الرسالة';
  if (txt) txt.textContent = replyTo.text;
  const bar = document.getElementById('reply-bar');
  if (bar) bar.hidden = false;
  setSelectMode(false);
  const input = document.getElementById('msg-input');
  if (input) input.focus();
});

if ($('#sel-forward')) $('#sel-forward').addEventListener('click', async () => {
  /* ملاحظة: forwardTexts بياخد عدّادات السلسلة عشان «محوّلة كتير» توصل ٣ من التحديد المتعدد كمان */
  /* الأزواج بتتبني من نفس المصدر قبل أي فلترة: الصور والملفات مالهاش نص،
     ولو الفلتر اتطبق على النصوص لوحدها العدّاد بيتزح لرسالة تانية. */
  const pairs = selectedDocs().map((d) => {
    const m = d.data() || {};
    return { t: String(m.text || '').slice(0, 1000), c: Number(m.fwdCount) || 0 };
  }).filter((x) => x.t);
  const texts = pairs.map((x) => x.t);
  const counts = pairs.map((x) => x.c);
  if (!texts.length) return toast('مفيش رسالة نصية في اللي اخترته');
  await forwardTexts(texts, counts);
});

$('#back-btn').addEventListener('click', () => {
  const returnTab = activeChat?.returnTab || 'chats';
  setPresence(false);
  if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
  if (peerUnsub) { peerUnsub(); peerUnsub = null; }
  if (chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
  activeChat = null;
  chatMeta = {}; pollSig = '';
  clearChatMemory();
  if (window.__shellTab) window.__shellTab(returnTab); else show('#screen-home');
});

function autoGrowComposer() {
  const i = document.getElementById('msg-input');
  if (!i) return;
  try {
    i.style.height = 'auto';
    const max = 132;
    i.style.height = Math.min(i.scrollHeight, max) + 'px';
  } catch (e) {}
  try { if (window.__paintJump) window.__paintJump(); } catch (e) {}
}
function paintCharCount() {
  const el2 = document.getElementById('char-count');
  const inp = $('#msg-input');
  if (!el2 || !inp) return;
  const n = (inp.value || '').length;
  el2.hidden = n === 0;
  el2.textContent = n >= 900 ? (n + '/1000') : String(n);
  el2.classList.toggle('warn', n >= 900);
}
$('#msg-input').addEventListener('input', () => {
  try { autoGrowComposer(); } catch (e) {}
  try { paintCharCount(); } catch (e) {}
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingSentAt = 0; }, 3000);
  sendTyping();
  try { watchMentionTyping(); } catch (e) {}
});
$('#msg-input').addEventListener('keydown', (ev) => {
  /* Enter بيبعت، Shift+Enter سطر جديد — والـIME العربي مش بيتأثر */
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !ev.ctrlKey && !ev.metaKey) {
    const _mp = document.getElementById('mention-pop');
    if (!(_mp && !_mp.hidden)) {
      const b = document.getElementById('send-btn');
      if (b && !b.hidden) { ev.preventDefault(); b.click(); return; }
    }
  }
  const pop = document.getElementById('mention-pop');
  if (!pop || pop.hidden) return;
  const rows = [...pop.querySelectorAll('.mention-row')];
  const cur = rows.findIndex((r) => r.classList.contains('on'));
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    const next = ev.key === 'ArrowDown' ? Math.min(cur + 1, rows.length - 1) : Math.max(cur - 1, 0);
    rows.forEach((r, i) => r.classList.toggle('on', i === next));
    return;
  }
  if (ev.key === 'Enter' && cur >= 0) {
    ev.preventDefault();
    rows[cur].click();
    return;
  }
  if (ev.key === 'Escape') hideMentionPop();
});

/* ---------- قفل التطبيق على الويب: رقم سري محفوظ على الجهاز (هاش) ---------- */
const LOCK_KEY = 'appLock:pin';
const LOCK_LAST = 'appLock:last';
async function hashPin(pin) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('dchat:' + String(pin)));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function lockHash() { try { return localStorage.getItem(LOCK_KEY) || ''; } catch (e) { return ''; } }
function lockDelayMs() {
  const v = myProfile && myProfile.lockDelay;
  if (v === -1) return -1;
  return Number(v || 0);
}
function markActive() { try { localStorage.setItem(LOCK_LAST, String(Date.now())); } catch (e) {} }
function lockDue() {
  const h = lockHash();
  if (!h) return false;
  const d = lockDelayMs();
  if (d < 0) return false;
  let last = 0;
  try { last = Number(localStorage.getItem(LOCK_LAST) || '0'); } catch (e) {}
  if (!last) return true;
  return (Date.now() - last) >= d;
}
function showLock() {
  let v = document.getElementById('app-lock');
  if (!v) { v = document.createElement('div'); v.id = 'app-lock'; document.body.appendChild(v); }
  v.innerHTML = '<div class="lock-box">' +
    '<div class="lock-ico">🔒</div>' +
    '<h3>التطبيق مقفول</h3>' +
    '<p class="muted small">اكتب الرقم السري اللي حددته</p>' +
    '<input id="lock-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="••••">' +
    '<p class="lock-err" id="lock-err"></p>' +
    '<button class="btn primary" id="lock-open" type="button">فتح</button>' +
    '<button class="btn ghost small-btn" id="lock-forgot" type="button">نسيت الرقم؟</button>' +
    '</div>';
  v.hidden = false;
  const input = document.getElementById('lock-pin');
  const err = document.getElementById('lock-err');
  const open = async () => {
    const pin = (input.value || '').trim();
    if (!pin) return;
    const h = await hashPin(pin);
    if (h === lockHash()) { v.hidden = true; v.innerHTML = ''; markActive(); }
    else { err.textContent = 'الرقم غلط'; input.value = ''; input.focus(); }
  };
  document.getElementById('lock-open').addEventListener('click', open);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  document.getElementById('lock-forgot').addEventListener('click', async () => {
    const ok = confirm('لو نسيت الرقم، الخروج من الحساب والدخول تاني بيفتح التطبيق، وبعدها تقدر تحدد رقم جديد. نخرج؟');
    if (!ok) return;
    try { localStorage.removeItem(LOCK_KEY); } catch (e) {}
    try { await endCurrentDeviceSession(); } catch (e) {}
    location.reload();
  });
  setTimeout(() => { try { input.focus(); } catch (e) {} }, 150);
}
window.__showLock = showLock;
function setLockPin() {
  openModal('قفل التطبيق برقم سري',
    '<label class="field"><span>الرقم السري (4 لـ8 أرقام)</span><input id="lock-new" type="password" inputmode="numeric" maxlength="8" placeholder="••••"></label>' +
    '<label class="field"><span>كرر الرقم</span><input id="lock-new2" type="password" inputmode="numeric" maxlength="8" placeholder="••••"></label>' +
    '<p class="muted small">الرقم بيتحفظ على الجهاز ده بس، ومحدش يقدر يقراه — ولا إحنا.</p>',
    'حفظ', async () => {
      const a = ((document.getElementById('lock-new') || {}).value || '').trim();
      const b = ((document.getElementById('lock-new2') || {}).value || '').trim();
      if (!/^[0-9]{4,8}$/.test(a)) return toast('الرقم 4 لـ8 أرقام');
      if (a !== b) return toast('الرقمين مش زي بعض');
      try { localStorage.setItem(LOCK_KEY, await hashPin(a)); } catch (e) {}
      markActive();
      closeModal();
      toast('القفل اتفعّل');
      refreshLockRow();
    });
}
function clearLockPin() {
  try { localStorage.removeItem(LOCK_KEY); } catch (e) {}
  toast('القفل اتشال');
  refreshLockRow();
}
function refreshLockRow() {
  const st = document.getElementById('lock-state');
  const btn = document.getElementById('lock-set');
  if (!st || !btn) return;
  if (lockHash()) { st.textContent = 'مفعّل على الجهاز ده'; btn.textContent = 'شيل القفل'; btn.dataset.on = '1'; }
  else { st.textContent = 'مقفول مش مفعّل'; btn.textContent = 'تحديد'; btn.dataset.on = ''; }
}
window.__refreshLockRow = refreshLockRow;
document.addEventListener('click', (ev) => {
  const b = ev.target && ev.target.closest ? ev.target.closest('#lock-set') : null;
  if (!b) return;
  ev.preventDefault();
  if (b.dataset.on === '1') clearLockPin(); else setLockPin();
});

/* ---------- الرسايل المجدولة: بتتخزن في وثيقة المستخدم، والتطبيق بيبعتها لما وقتها يجي ---------- */
function schedList() { return ((myProfile && myProfile.scheduled) || []).filter((x) => x && x.text && x.at); }
async function saveSched(list) {
  await setDoc(doc(db, 'users', me.uid), { scheduled: list }, { merge: true }).catch(() => toast('ماحفظتش'));
}
function openScheduler() {
  if (!activeChat) return;
  const chatId = activeChat.id, label = activeChat.label || '';
  const now = new Date(Date.now() + 5 * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  const local = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes());
  openModal('جدولة رسالة',
    '<p class="muted small">لـ' + esc(label) + '</p>' +
    '<label class="field"><span>النص</span><input id="sched-text" placeholder="اكتب الرسالة" maxlength="900"></label>' +
    '<label class="field"><span>تبعت امتى</span><input id="sched-when" type="datetime-local" value="' + local + '"></label>' +
    '<p class="muted small">التطبيق بيبعت الرسالة وقتها لما يكون مفتوح — مفيش سيرفر مجاني يبعت وهو مقفول.</p>',
    'جدول', async () => {
      const text = ((document.getElementById('sched-text') || {}).value || '').trim();
      const when = ((document.getElementById('sched-when') || {}).value || '');
      if (!text) return toast('اكتب الرسالة');
      const at = new Date(when).getTime();
      if (!at || at < Date.now() + 30000) return toast('اختار وقت بعد دلوقتي بدقيقة على الأقل');
      const list = schedList();
      list.push({ id: 's' + Date.now().toString(36), chatId, label, text, at });
      await saveSched(list);
      closeModal();
      toast('اتجدولت — هتتبعت ' + new Date(at).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    });
}
let schedTimer = null;
function startSchedulerTicker() {
  clearInterval(schedTimer);
  schedTimer = setInterval(async () => {
    if (!me || document.hidden) return;
    const due = schedList().filter((x) => x.at <= Date.now());
    /* REMOVE BEFORE PUBLIC LAUNCH — سجل تشخيص للجدولة، بيسجل آخر ٢٠٠ حدث بس */
    try { const _sl = window.__dcSchedLog = window.__dcSchedLog || []; _sl.push('tick:' + schedList().length + '/' + due.length); if (_sl.length > 200) _sl.shift(); } catch (e) {}
    if (!due.length) return;
    for (const it of due) {
      /* نشيلها من الجدول الأول: لو التطبيق اتقفل في نص الإرسال، التيك اللي بعده مايبعتهاش تاني */
      await saveSched(schedList().filter((x) => !(x.chatId === it.chatId && x.at === it.at && x.text === it.text)));
      try {
        await addDoc(collection(db, 'chats', it.chatId, 'messages'), { from: me.uid, text: it.text, ts: serverTimestamp(), type: 'text', scheduled: true });
        await touchChat(it.chatId, null, { lastMessage: it.text.slice(0, 80), lastAt: serverTimestamp() });
        try { window.__dcSchedLog.push('sent:' + it.chatId); if (window.__dcSchedLog.length > 200) window.__dcSchedLog.shift(); } catch (e5) {}
        toast('اتبعتت الرسالة المجدولة');
      } catch (e) {
        /* الإرسال فشل: رجّعها للجدول بدقيقة كمان بدل ما تضيع */
        try { window.__dcSchedLog.push('send-fail:' + ((e && (e.code || e.message)) || 'err')); if (window.__dcSchedLog.length > 200) window.__dcSchedLog.shift(); } catch (e3) {}
        try { await saveSched(schedList().concat([{ ...it, at: Date.now() + 60000 }])); } catch (e2) { try { window.__dcSchedLog.push('requeue-fail'); if (window.__dcSchedLog.length > 200) window.__dcSchedLog.shift(); } catch (e4) {} }
        toast('الرسالة المجدولة مابعتتش — هتحاول تاني');
      }
    }
  }, 15000);
}
function openScheduledList() {
  const list = schedList().sort((a, b) => a.at - b.at);
  if (!list.length) return openModal('الرسايل المجدولة', '<p class="muted small">مفيش رسايل مجدولة.</p>', 'تمام', closeModal);
  const rows = list.map((x, i) => '<div class="sched-row"><div><b>' + esc(x.text.slice(0, 60)) + '</b><div class="muted small">' +
    esc((x.label || '') + ' · ' + new Date(x.at).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) +
    '</div></div><button class="btn ghost small-btn" data-i="' + i + '" type="button">إلغاء</button></div>').join('');
  openModal('الرسايل المجدولة', rows, 'تمام', () => closeModal());
  document.querySelectorAll('.sched-row button[data-i]').forEach((b) => {
    b.addEventListener('click', async () => {
      const i = Number(b.dataset.i);
      const cur = schedList().sort((a, b2) => a.at - b2.at);
      cur.splice(i, 1);
      await saveSched(cur);
      closeModal();
      toast('اتلغت');
    });
  });
}
window.__openScheduledList = openScheduledList;

/* ---------- تذكير برسالة: بيفضل في وثيقة المستخدم، والتطبيق بينبّهك لما وقتها يجي ---------- */
function remindList() { return ((myProfile && myProfile.reminders) || []).filter((x) => x && x.at); }
async function saveRemind(list) {
  await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { reminders: list }, { merge: true }).catch(() => toast('ماحفظتش'));
  try { myProfile = Object.assign({}, myProfile || {}, { reminders: list }); myPrivate = Object.assign({}, myPrivate || {}, { reminders: list }); } catch (e) {}
}
function reminderPermission() {
  try {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  } catch (e) {}
}
function openReminder(m) {
  if (!activeChat) return;
  const now = new Date(Date.now() + 10 * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  const local = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes());
  const snippet = (m.text || (m.type === 'audio' ? 'رسالة صوتية' : m.type === 'image' ? 'صورة' : 'رسالة')).slice(0, 70);
  openModal('تذكير بالرسالة',
    '<div class="prof-card"><div class="prof-row"><b>' + esc(snippet) + '</b><span>الرسالة</span></div></div>' +
    '<label class="field"><span>فكّرني امتى</span><input id="rem-when" type="datetime-local" value="' + local + '"></label>' +
    '<label class="field"><span>ملاحظة (اختياري)</span><input id="rem-note" placeholder="مثال: رد على السؤال ده" maxlength="120"></label>' +
    '<p class="muted small">التطبيق بينبّهك وقتها لما يكون مفتوح أو في الخلفية — التذكير بيتخزن على حسابك.</p>',
    'ذكّرني', async () => {
      const when = ((document.getElementById('rem-when') || {}).value || '');
      const at = new Date(when).getTime();
      if (!at || at < Date.now() + 30000) return toast('اختار وقت بعد دلوقتي بدقيقة على الأقل');
      const note = ((document.getElementById('rem-note') || {}).value || '').trim();
      const list = remindList();
      list.push({ id: 'r' + Date.now().toString(36), chatId: activeChat.id, label: activeChat.label || '', msgId: m.id || '', text: snippet, note, at });
      await saveRemind(list);
      reminderPermission();
      closeModal();
      toast('تمام — هفكّرك ' + new Date(at).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    });
}
async function openChatById(id) {
  let c = (allChats || []).find((x) => x && x.id === id);
  if (!c) {
    /* القايمة بتحمّل أول ١٠٠ محادثة بس — محادثة قديمة بنقراها بالمعرّف
       بدل ما نرجّع المستخدم للقايمة وهو مستني محادثة موجودة. */
    try {
      try { window.__dcOpenByIdReads = (window.__dcOpenByIdReads || 0) + 1; } catch (e) {}
      const snap = await getDoc(doc(db, 'chats', id));
      if (snap.exists()) {
        const chat = snap.data() || {};
        if (!('hidden' in chat)) { try { await updateDoc(doc(db, 'chats', id), { hidden: false }); } catch (e) {} }
        if (chatIsVisible(chat)) c = Object.assign({ id }, chat);
      }
    } catch (e) {}
  }
  if (!c) { setTab('chats'); return false; }
  const isGroup = c.type === 'group';
  /* المحادثة الذاتية أعضاؤها [أنا] — لازم peerUid يبقى أنا، زي ما الصف في القايمة بيعمل */
  const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
  const peerUid = isGroup ? null : (solo ? me.uid : (c.members || []).find((u) => u !== me.uid));
  await openChat(c.id, peerUid, c.label || c.name || 'المحادثة', isGroup ? { isGroup: true, members: c.members || [], photo: c.photo || '', channel: !!c.channel, owner: c.owner || null } : null);
  return true;
}
function fireReminder(it) {
  const body = (it.note ? it.note + ' — ' : '') + (it.label ? it.label + ': ' : '') + (it.text || '');
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const n = new Notification('تذكير من D CHAT', { body, tag: it.id });
      n.onclick = () => { try { window.focus(); openChatById(it.chatId); } catch (e) {} n.close(); };
    } else { toast('تذكير: ' + body); }
  } catch (e) { toast('تذكير: ' + body); }
  const bar = document.getElementById('rem-banner');
  if (bar) {
    bar.innerHTML = '<b>تذكير</b> <span>' + esc(body) + '</span>';
    bar.hidden = false;
    clearTimeout(window.__remBarT);
    window.__remBarT = setTimeout(() => { bar.hidden = true; }, 12000);
  }
}
let remTimer = null;
function startReminderTicker() {
  clearInterval(remTimer);
  remTimer = setInterval(async () => {
    if (!me) return;
    const due = remindList().filter((x) => x.at <= Date.now());
    if (!due.length) return;
    due.forEach(fireReminder);
    await saveRemind(remindList().filter((x) => x.at > Date.now()));
  }, 15000);
}
function openRemindersList() {
  const list = remindList().sort((a, b) => a.at - b.at);
  if (!list.length) return openModal('التذكيرات', '<p class="muted small">مفيش تذكيرات.</p>', 'تمام', closeModal);
  const rows = list.map((x, i) => '<div class="sched-row"><div><b>' + esc((x.note || x.text || '').slice(0, 60)) + '</b><div class="muted small">' +
    esc((x.label || '') + ' · ' + new Date(x.at).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) +
    '</div></div><button class="btn ghost small-btn" data-i="' + i + '" type="button">إلغاء</button></div>').join('');
  openModal('التذكيرات', rows, 'تمام', () => closeModal());
  document.querySelectorAll('.sched-row button[data-i]').forEach((b) => {
    b.addEventListener('click', async () => {
      const i = Number(b.dataset.i);
      const cur = remindList().sort((a, b2) => a.at - b2.at);
      cur.splice(i, 1);
      await saveRemind(cur);
      closeModal();
      toast('اتلغى');
    });
  });
}
window.__openRemindersList = openRemindersList;

/* ---------- سوايب على المحادثة: يمين = أرشفة، شمال = كتم ---------- */
function attachChatSwipe(row, c) {
  let sx = 0, sy = 0, dx = 0, active = false;
  row.addEventListener('touchstart', (e) => {
    const t = e.touches && e.touches[0]; if (!t) return;
    sx = t.clientX; sy = t.clientY; dx = 0; active = true; row.__swiped = false;
    row.style.transition = 'none';
  }, { passive: true });
  row.addEventListener('touchmove', (e) => {
    if (!active) return;
    const t = e.touches && e.touches[0]; if (!t) return;
    const ddx = t.clientX - sx, ddy = t.clientY - sy;
    if (Math.abs(ddx) < 10 || Math.abs(ddx) <= Math.abs(ddy)) return;
    dx = Math.max(-96, Math.min(96, ddx));
    row.style.transform = 'translateX(' + dx + 'px)';
    row.style.background = dx > 0 ? 'rgba(224,165,0,.18)' : 'rgba(229,72,77,.18)';
  }, { passive: true });
  const finish = async () => {
    if (!active) return;
    active = false;
    row.style.transition = 'transform .16s ease-out';
    row.style.transform = '';
    row.style.background = '';
    if (Math.abs(dx) < 70) { dx = 0; return; }
    row.__swiped = true;
    try {
      if (dx > 0) {
        const on = !((c.archived || {})[me.uid]);
        await setDoc(doc(db, 'chats', c.id), { archived: { [me.uid]: on } }, { merge: true });
        toast(on ? 'اتأرشف' : 'رجعت من الأرشيف');
      } else {
        const on = !((c.muted || {})[me.uid]);
        await setDoc(doc(db, 'chats', c.id), { muted: { [me.uid]: on } }, { merge: true });
        toast(on ? 'اتكتمت' : 'اتفك الكتم');
      }
    } catch (e) { toast('الحركة ماحصلتش'); }
    dx = 0;
    setTimeout(() => { row.__swiped = false; }, 400);
  };
  row.addEventListener('touchend', finish);
  row.addEventListener('touchcancel', finish);
}

/* ---------- تنبيه منشن: بيوصل حتى لو المحادثة مكتومة ---------- */
const mentionSeenLocal = new Map();   // chatId -> آخر منشن اتفتح
function showMentionBar(chat, at) {
  let bar = document.getElementById('mention-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'mention-bar';
    bar.className = 'mention-bar';
    document.body.appendChild(bar);
  }
  const label = chat.name || chat.label || 'محادثة';
  const who = (chat.mentionsBy && chat.mentionsBy[me.uid]) || '';
  bar.innerHTML = '<span class="mb-txt"><b>عمل لك منشن' + (who ? ' — ' + esc(who) : '') + '</b><span>' + esc(label) + '</span></span>' +
    '<button class="mb-btn" type="button">افتح</button><button class="mb-x" type="button" aria-label="إغلاق">✕</button>';
  bar.hidden = false;
  bar.dataset.chat = chat.id;
  bar.querySelector('.mb-btn').addEventListener('click', () => {
    bar.hidden = true;
    mentionSeenLocal.set(chat.id, at);
    setDoc(doc(db, 'chats', chat.id), { mentionsSeen: { [me.uid]: at } }, { merge: true }).catch(() => {});
    try { openChatById(chat.id); } catch (e) {}
  });
  bar.querySelector('.mb-x').addEventListener('click', () => {
    bar.hidden = true; mentionSeenLocal.set(chat.id, at);
    /* الإخفاء يفضل محفوظ: من غير كده التنبيه يرجع تاني بعد أي ريلود */
    setDoc(doc(db, 'chats', chat.id), { mentionsSeen: { [me.uid]: at } }, { merge: true }).catch(() => {});
  });
  clearTimeout(window.__mentionT);
  window.__mentionT = setTimeout(() => { bar.hidden = true; }, 20000);
}
function checkMentions(chats) {
  if (!me) return;
  /* شريط البحث مفتوح: أي بانر فوقه بيغطيه، فالمنشن بيستنى لما البحث يقفل */
  const sbNow = document.getElementById('chat-search-bar');
  if (sbNow && !sbNow.hidden) return;
  (chats || []).forEach((c) => {
    const when = (c.mentions || {})[me.uid];
    if (!when) return;
    const seen = Math.max(Number((c.mentionsSeen || {})[me.uid] || 0), Number(mentionSeenLocal.get(c.id) || 0));
    if (when <= seen) return;
    if (activeChat && activeChat.id === c.id) return;
    const muted = !!((c.muted || {})[me.uid]);
    showMentionBar(c, when);
    if (!muted) return;   // an unmuted chat already gets its normal badge
  });
}
window.__checkMentions = checkMentions;

/* ---------- مشاركة من تطبيقات تانية (share target) ---------- */
function sharePayload() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem('pendingShare') || 'null'); } catch (e) { raw = null; }
  if (!raw) return null;
  if (Date.now() - Number(raw.at || 0) > 30 * 60 * 1000) { try { localStorage.removeItem('pendingShare'); } catch (e) {} return null; }
  const body = [raw.title, raw.text, raw.url].filter(Boolean).join('\n').trim();
  if (!body) { try { localStorage.removeItem('pendingShare'); } catch (e) {} return null; }
  return { body, raw };
}
async function shareTargetPicker() {
  const pay = sharePayload();
  if (!pay || !me) return;
  const chats = (allChats || []).filter((c) => !((c.archived || {})[me.uid]) && !c.isChannel).slice(0, 12);
  /* أسماء حقيقية زي قايمة المحادثات، مش «محادثة» مكررة */
  const labels = [];
  for (const c of chats) {
    const isGroup = !!c.isGroup || ((c.members || []).length > 2);
    let label = c.name || c.title || '';
    if (!label && !isGroup) {
      const peerUid = c.peerUid || (c.members || []).find((u) => u !== me.uid);
      const pr = peerUid ? await loadProfile(peerUid).catch(() => null) : null;
      label = (pr && (pr.name || pr.phone)) || '';
    }
    labels.push(label || (isGroup ? 'جروب' : 'محادثة'));
  }
  const rows = chats.map((c, i) => {
    const label = labels[i];
    return '<button class="btn ghost share-pick" data-i="' + i + '" type="button" style="margin-top:8px">' + esc(label) + '</button>';
  }).join('');
  openModal('ابعت المشاركة لـ',
    '<div class="prof-card" style="margin-bottom:10px"><div class="prof-row wide"><span>المحتوى</span><b style="direction:auto">' +
    esc(pay.body.slice(0, 200)) + '</b></div></div>' +
    (rows || '<p class="muted small">مفيش محادثات لسه.</p>'),
    'إغلاق', () => { try { localStorage.removeItem('pendingShare'); } catch (e) {} closeModal(); });
  setTimeout(() => {
    document.querySelectorAll('.share-pick').forEach((b) => {
      b.addEventListener('click', () => {
        const chat = chats[Number(b.getAttribute('data-i'))];
        closeModal();
        if (!chat) return;
        try { openChatById(chat.id); } catch (e) {}
        setTimeout(() => {
          const inp = document.getElementById('msg-input');
          const send = document.getElementById('send-btn');
          if (!inp || !send) { toast('مقدرتش أفتح المحادثة'); return; }
          inp.value = pay.body;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          send.click();
          try { localStorage.removeItem('pendingShare'); } catch (e) {}
          toast('اتبعتت المشاركة');
        }, 900);
      });
    });
  }, 60);
}
window.__shareTargetPicker = shareTargetPicker;
let shareTargetDone = false;
function maybeShareTarget() {
  if (shareTargetDone || !me) return;
  if (!localStorage.getItem('pendingShare')) return;
  if (!(allChats || []).length) return;
  shareTargetDone = true;
  shareTargetPicker();
}
setInterval(() => { if (appActive()) { try { maybeShareTarget(); } catch (e) {} } }, 2000);
setTimeout(maybeShareTarget, 1500);

/* ---------- الردود السريعة: جُمل جاهزة تتكتب في الشات بضغطة ---------- */
function quickReplies() {
  try { const v = JSON.parse(localStorage.getItem('quickReplies') || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, 20) : []; }
  catch (e) { return []; }
}
function saveQuickReplies(list) {
  const clean = (list || []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20);
  try { localStorage.setItem('quickReplies', JSON.stringify(clean)); } catch (e) {}
  return clean;
}
function openQuickReplies() {
  const list = quickReplies();
  const draft = ((document.getElementById('msg-input') || {}).value || '').trim();
  const rowsHtml = list.length
    ? list.map((t, i) => '<div class="qr-row"><span class="qr-txt">' + esc(t) + '</span>' +
        '<button class="qr-use" type="button" data-i="' + i + '">استخدم</button>' +
        '<button class="qr-del" type="button" data-i="' + i + '" aria-label="امسح">✕</button></div>').join('')
    : '<p class="muted small">مفيش ردود محفوظة لسه. اكتب رد تحت واضغط «أضف».</p>';
  openModal('الردود السريعة',
    '<div class="qr-list">' + rowsHtml + '</div>' +
    '<label class="field"><span>رد جديد</span><input id="qr-new" type="text" maxlength="200" placeholder="مثال: تمام، هرد عليك بعد شوية"></label>' +
    (draft ? '<button class="btn ghost" id="qr-save-draft" type="button" style="margin-top:8px">احفظ المكتوب في الشات كرد سريع</button>' : ''),
    'إضافة', () => {
      const box = document.getElementById('qr-new');
      const t = box ? box.value : '';
      if (!String(t || '').trim()) { toast('اكتب الرد الأول'); return false; }
      add(t);
      return false;
    });
  const cancelBtn = document.getElementById('modal-cancel');
  if (cancelBtn) cancelBtn.textContent = 'إغلاق';
  const add = (text) => {
    const t = String(text || '').trim();
    if (!t) return toast('اكتب الرد الأول');
    saveQuickReplies(quickReplies().concat([t]));
    toast('اتحفظ');
    closeModal();
    setTimeout(openQuickReplies, 60);
  };
  document.querySelectorAll('.qr-use').forEach((b) => b.addEventListener('click', () => {
    const t = quickReplies()[Number(b.dataset.i)] || '';
    closeModal();
    const inp = document.getElementById('msg-input');
    if (inp) { inp.value = t; inp.focus(); inp.dispatchEvent(new Event('input', { bubbles: true })); }
  }));
  document.querySelectorAll('.qr-del').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.i);
    const list2 = quickReplies(); list2.splice(i, 1); saveQuickReplies(list2);
    closeModal(); setTimeout(openQuickReplies, 60);
  }));
  const nb = document.getElementById('qr-new');
  if (nb) nb.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(nb.value); } });
  const sd = document.getElementById('qr-save-draft');
  if (sd) sd.addEventListener('click', () => add(draft));
}
window.__openQuickReplies = openQuickReplies;

/* ---------- إرسال من غير إشعار: علامة على المحادثة، بتخلي الرسالة توصل بدون تنبيه ولا عدّاد ---------- */
function silentSend(chatId) { try { return localStorage.getItem('silent:' + chatId) === '1'; } catch (e) { return false; } }
function setSilentSend(chatId, on) { try { if (on) localStorage.setItem('silent:' + chatId, '1'); else localStorage.removeItem('silent:' + chatId); } catch (e) {} }
window.__silentSend = silentSend;

/* ---------- ملخص المحادثة: بيتحسب من آخر ٣٠٠ رسالة على الجهاز، مفيش خدمة مدفوعة ---------- */
const SUM_STOP = new Set(['في','من','على','عن','أن','ان','انا','أنا','هو','هي','ما','مش','ده','دي','ثم','كل','بس','لو','كان','كانت','عشان','علشان','يعني','كمان','بعد','قبل','ايه','إيه','ليه','فين','ازاي','إزاي','يا','اي','أي','اللي','اللى','علي','عليه','عليها','بيه','بها','له','لها','فيه','فيها','كانو','كانوا','هنا','هناك','كده','برضو','برضه','the','and','for','you','are','with','this','that','have','not','but','was','from','they','will']);
function chatSummaryHtml(stats) {
  const row = (label, val) => '<div class="prof-row"><b>' + esc(String(val)) + '</b><span>' + esc(label) + '</span></div>';
  const list = (arr) => arr.length ? '<div class="prof-card">' + arr.map((x) => '<div class="prof-row"><b>' + esc(x) + '</b></div>').join('') + '</div>' : '<p class="muted small">مفيش</p>';
  return '<div class="prof-card">' +
    row('رسالة في المحادثة', stats.count) +
    row('أول رسالة', stats.from) +
    row('آخر رسالة', stats.to) +
    row('صور/فيديو/صوت/ملفات', stats.media) +
    row('لينك', stats.links.length) +
    row('سؤال', stats.questions) +
    '</div>' +
    '<p class="muted small" style="margin:10px 0 4px">أكتر اللي بيتكلموا</p>' + list(stats.people) +
    '<p class="muted small" style="margin:10px 0 4px">أكتر الكلمات</p>' + list(stats.words) +
    (stats.links.length ? '<p class="muted small" style="margin:10px 0 4px">آخر اللينكات</p>' + list(stats.links.slice(0, 5)) : '') +
    '<p class="muted small" style="margin-top:10px">ملخص محسوب من الرسايل نفسها على الجهاز — مفيش ذكاء اصطناعي مدفوع.</p>';
}
async function openChatSummary() {
  if (!activeChat) return;
  const chatId = activeChat.id;
  toast('بجمع الرسايل…');
  const snap = await getDocs(query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'desc'), limit(300))).catch(() => null);
  if (!snap) return toast('مش قادر أقرا الرسايل');
  const msgs = snap.docs.map((d) => d.data()).filter((m) => m && !m.deleted);
  if (!msgs.length) return openModal('ملخص المحادثة', '<p class="muted small">مفيش رسايل كفاية.</p>', 'تمام', closeModal);
  const per = {}, words = {}, links = [];
  let media = 0, questions = 0, first = 0, last = 0;
  msgs.forEach((m) => {
    const t = (m.ts && m.ts.toMillis) ? m.ts.toMillis() : 0;
    if (t) { if (!first || t < first) first = t; if (!last || t > last) last = t; }
    per[m.from || '?'] = (per[m.from || '?'] || 0) + 1;
    if (m.type === 'image' || m.type === 'video' || m.type === 'audio' || m.type === 'file') media++;
    const txt = String(m.text || '');
    (txt.match(/https?:\/\/[^\s]+/g) || []).forEach((u) => { if (links.indexOf(u) < 0) links.push(u); });
    if (/[?؟]\s*$/.test(txt)) questions++;
    txt.replace(/https?:\/\/[^\s]+/g, ' ').split(/[^\p{L}\p{N}]+/u).forEach((w) => {
      const k = w.toLowerCase();
      if (k.length < 3 || SUM_STOP.has(k) || /^\d+$/.test(k)) return;
      words[k] = (words[k] || 0) + 1;
    });
  });
  await Promise.all(Object.keys(per).slice(0, 12).map((u) => loadProfile(u).then((pp) => { senderCache.set(u, pp.name || prettyPhone(pp.phone) || 'عضو'); }).catch(() => {})));
  const fmt = (t) => t ? new Date(t).toLocaleString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const stats = {
    count: msgs.length,
    from: fmt(first), to: fmt(last),
    media, questions, links,
    people: Object.entries(per).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([u, n]) => senderName(u) + ' — ' + n + ' رسالة'),
    words: Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 8).filter((x) => x[1] > 1).map(([w, n]) => w + ' (' + n + ')')
  };
  openModal('ملخص المحادثة', chatSummaryHtml(stats), 'تمام', () => closeModal());
}
window.__openChatSummary = openChatSummary;

/* ---------- البحث بالصوت: مايك جنب خانة البحث بيحوّل الكلام لنص ---------- */
const MIC_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-4 4.9V19h3v2H8v-2h3v-3.1A5 5 0 0 1 7 11h2a3 3 0 0 0 6 0h2z"/></svg>';
function attachVoiceSearch(inputId) {
  const inp = document.getElementById(inputId);
  if (!inp || document.getElementById('mic-' + inputId)) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'mic-btn' + (/search/i.test(inputId) ? ' mic-inline' : ''); b.id = 'mic-' + inputId;
  b.setAttribute('aria-label', 'بحث بالصوت'); b.title = 'بحث بالصوت'; b.innerHTML = MIC_SVG;
  inp.parentNode.insertBefore(b, inp.nextSibling);
  let rec = null;
  b.addEventListener('click', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return toast('المتصفح ده مش بيدعم البحث بالصوت');
    if (rec) { try { rec.stop(); } catch (e) {} rec = null; b.classList.remove('listening'); return; }
    try {
      rec = new SR();
      rec.lang = 'ar-EG';
      rec.interimResults = true;
      rec.continuous = false;
      b.classList.add('listening');
      rec.onresult = (e) => {
        let txt = '';
        for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
        inp.value = txt.trim();
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      };
      rec.onerror = (e) => {
        b.classList.remove('listening'); rec = null;
        const code = (e && e.error) || '';
        if (code === 'not-allowed' || code === 'service-not-allowed') toast('محتاج تسمح للمايك من إعدادات المتصفح');
        else if (code === 'no-speech') toast('ماسمعتش حاجة — جرّب تاني');
        else toast('البحث بالصوت ماحصلش');
      };
      rec.onend = () => { b.classList.remove('listening'); rec = null; };
      rec.start();
    } catch (e) { b.classList.remove('listening'); rec = null; toast('البحث بالصوت ماحصلش'); }
  });
}
function initVoiceSearch() {
  attachVoiceSearch('search-input');
  attachVoiceSearch('chat-search-input');
  startReminderTicker();
}

/* ---------- @منشنز: اقتراح الأعضاء وتمييز المنشن ---------- */
let mentionPick = new Map();      // name -> uid  (picked in this message)
const mentionNames = {};          // uid -> display name, filled from profiles
function mentionTargets() {
  if (!activeChat) return [];
  const ids = (activeChat.members && activeChat.members.length ? activeChat.members : [])
    .filter((u) => u && u !== me.uid);
  return ids.map((u) => ({ uid: u, name: (mentionNames[u] || '') }));
}
function hideMentionPop() {
  const p = document.getElementById('mention-pop');
  if (p) { p.hidden = true; p.innerHTML = ''; }
}
function renderMentionPop(query) {
  const pop = document.getElementById('mention-pop');
  if (!pop || !activeChat) return;
  const q = String(query || '').toLowerCase();
  const all = mentionTargets();
  const unknown = all.filter((t) => !t.name);
  if (unknown.length) {
    Promise.all(unknown.slice(0, 12).map((t) => loadProfile(t.uid).then((p) => {
      mentionNames[t.uid] = p.name || prettyPhone(p.phone || '') || '';
    }).catch(() => {}))).then(() => {
      const p2 = document.getElementById('mention-pop');
      const i2 = $('#msg-input');
      if (p2 && i2) renderMentionPop((i2.value.slice(i2.value.lastIndexOf('@') + 1) || ''));
    });
  }
  const list = all.filter((t) => t.name).filter((t) => !q || t.name.toLowerCase().indexOf(q) >= 0);
  if (!list.length) { pop.hidden = true; pop.innerHTML = ''; return; }
  pop.innerHTML = '';
  list.slice(0, 8).forEach((t, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mention-row' + (i === 0 ? ' on' : '');
    b.innerHTML = '<b>' + esc(t.name || 'عضو') + '</b><span>@' + esc(t.name || '') + '</span>';
    b.addEventListener('click', () => insertMention(t));
    pop.appendChild(b);
  });
  pop.hidden = false;
  pop.dataset.q = q;
}
function insertMention(t) {
  const input = $('#msg-input');
  const v = input.value;
  const at = v.lastIndexOf('@');
  const before = at >= 0 ? v.slice(0, at) : v;
  const nm = (t.name || 'عضو');
  mentionPick.set(nm, t.uid);
  input.value = before + '@' + nm + ' ';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  hideMentionPop();
  input.focus();
}
function watchMentionTyping() {
  const input = $('#msg-input');
  if (!input) return;
  const v = input.value;
  const at = v.lastIndexOf('@');
  if (at < 0 || v.slice(at).indexOf(' ') > 0 && v.slice(at).length > 1) { hideMentionPop(); return; }
  const query = v.slice(at + 1);
  if (/\s/.test(query)) { hideMentionPop(); return; }
  renderMentionPop(query);
}
function isolateRuns(text) {
  const frag = document.createDocumentFragment();
  const src = String(text || '');
  const re = /(https?:\/\/[^\s]+)|([0-9][0-9\u0660-\u0669.,:\/-]*[0-9]|[0-9])/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) frag.appendChild(document.createTextNode(src.slice(last, m.index)));
    const sp = document.createElement('span');
    sp.className = 'bidi-ltr';
    sp.dir = 'ltr';
    sp.textContent = m[0];
    frag.appendChild(sp);
    last = m.index + m[0].length;
  }
  if (last < src.length) frag.appendChild(document.createTextNode(src.slice(last)));
  return frag;
}
function mentionFragment(text, mentions) {
  const frag = document.createDocumentFragment();
  const list = (mentions || []).filter((m) => m && m.name);
  if (!list.length) { return isolateRuns(text); }
  const marks = list.map((m) => '@' + m.name).sort((a, b) => b.length - a.length);
  let rest = String(text || '');
  while (rest.length) {
    let hit = -1, hitMark = '';
    for (const mk of marks) { const i = rest.indexOf(mk); if (i >= 0 && (hit < 0 || i < hit)) { hit = i; hitMark = mk; } }
    if (hit < 0) { frag.appendChild(isolateRuns(rest)); break; }
    if (hit > 0) frag.appendChild(isolateRuns(rest.slice(0, hit)));
    const sp = document.createElement('span');
    sp.className = 'mention';
    sp.textContent = hitMark;
    frag.appendChild(sp);
    rest = rest.slice(hit + hitMark.length);
  }
  return frag;
}

/* ---------- تنسيق النص: *عريض* _مايل_ ~مشطوب~ `كود` ||مخفي|| ---------- */
const FMT_RULES = [
  { re: /```([\s\S]+?)```/, tag: 'pre' },
  { re: /`([^`\n]+)`/, tag: 'code' },
  { re: /\*\*([^*\n]+)\*\*/, tag: 'b' },
  { re: /__([^_\n]+)__/, tag: 'b' },
  { re: /(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,!?):؛])/, tag: 'b', pre: 1 },
  { re: /(^|[\s(]|[\u0600-\u06FF])_([^_\n]+)_(?=$|[\s.,!?):؛]|[\u0600-\u06FF])/, tag: 'i', pre: 1 },
  { re: /~([^~\n]+)~/, tag: 's' },
  { re: /\|\|([^|\n]+)\|\|/, tag: 'spoiler' },
];
function richFragment(text, mentions) {
  const src = String(text == null ? '' : text);
  if (!/[*_~`|]/.test(src)) return mentionFragment(src, mentions);
  const frag = document.createDocumentFragment();
  const pushText = (s) => { if (s) frag.appendChild(mentionFragment(s, mentions)); };
  let rest = src, guard = 0;
  while (rest && guard++ < 400) {
    let best = null;
    for (const rule of FMT_RULES) {
      const m = rule.re.exec(rest);
      if (!m) continue;
      const start = m.index + (rule.pre ? m[1].length : 0);
      if (!best || start < best.start || (start === best.start && m[0].length > best.m[0].length)) {
        best = { rule, m, start };
      }
    }
    if (!best) { pushText(rest); break; }
    const { rule, m, start } = best;
    const inner = rule.pre ? m[2] : m[1];
    const whole = rule.pre ? m[0].slice(m[1].length) : m[0];
    pushText(rest.slice(0, start));
    const node = document.createElement(rule.tag === 'spoiler' ? 'span' : rule.tag);
    if (rule.tag === 'spoiler') {
      node.className = 'spoiler';
      node.setAttribute('role', 'button');
      node.title = 'اضغط لإظهار النص';
    }
    if (rule.tag === 'pre' || rule.tag === 'code') node.textContent = inner;
    else node.appendChild(richFragment(inner, mentions));
    frag.appendChild(node);
    rest = rest.slice(start + whole.length);
  }
  return frag;
}
window.__richFragment = richFragment;
window.__mentionFragment = mentionFragment;

/* ---------- مشاركة جهة اتصال كبطاقة ---------- */
async function openContactPicker() {
  if (!activeChat) return;
  const seen = new Set();
  const people = [];
  for (const c of (allChats || [])) {
    if (c.type === 'group') continue;
    const peer = (c.members || []).find((u) => u !== me.uid) || (c.members || [])[0];
    if (!peer || seen.has(peer)) continue;
    seen.add(peer);
    let p = null;
    try { p = await loadProfile(peer); } catch (e) {}
    const rawName = String((c.title || (p && p.name) || '') || '').trim();
    const ph = String((p && (p.phone || p.phoneNumber)) || '').trim();
    const name = (rawName && rawName !== 'مستخدم') ? rawName : 'مستخدم';
    people.push({ uid: peer, name, phone: ph, label: ph ? (name + ' · ' + prettyPhone(ph)) : (name + ' · بدون رقم') });
    if (people.length >= 30) break;
  }
  const body = people.length
    ? '<div class="qr-list">' + people.map((pp, i) => '<div class="qr-row"><span class="qr-txt">' + esc(pp.label || pp.name) + '</span><button class="qr-use cp-pick" type="button" data-i="' + i + '">ابعت</button></div>').join('') + '</div>'
    : '<p class="muted small">مفيش ناس في محادثاتك تبعتها لسه.</p>';
  openModal('ابعت جهة اتصال', body, 'إغلاق', () => closeModal());
  document.querySelectorAll('.cp-pick').forEach((b) => b.addEventListener('click', async () => {
    const pp = people[Number(b.dataset.i)];
    closeModal();
    if (!pp) return;
    const { id, peerUid } = activeChat;
    try {
      await addDoc(collection(db, 'chats', id, 'messages'), {
        from: me.uid, type: 'contact', text: pp.name, ts: serverTimestamp(),
        contact: { name: pp.name, phone: pp.phone || '', uid: pp.uid || '' },
      });
      await touchChat(id, peerUid, { lastMessage: '👤 ' + pp.name, unread: { [peerUid]: increment(1) } });
      notifyMessage(id, '');
      toast('اتبعتت');
    } catch (e) { toast('مابعتتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')'); }
  }));
}
window.__openContactPicker = openContactPicker;

/* ---------- خلفية لكل محادثة ---------- */
const WALLS = [
  { k: '', n: 'بدون', css: '' },
  { k: 'night', n: 'ليل', css: 'linear-gradient(160deg,#0d1420,#101a2b 60%,#0b1220)' },
  { k: 'sea', n: 'بحر', css: 'linear-gradient(160deg,#07202b,#0b3446 60%,#06202a)' },
  { k: 'grape', n: 'عنب', css: 'linear-gradient(160deg,#1a1030,#2a1748 60%,#150c26)' },
  { k: 'sand', n: 'رمل', css: 'linear-gradient(160deg,#231a10,#33261a 60%,#1c1409)' },
  { k: 'forest', n: 'غابة', css: 'linear-gradient(160deg,#0c1c14,#123024 60%,#0a1810)' },
  { k: 'vid-aurora', n: 'فيديو · شفق', vid: 'wallpapers/aurora.mp4' },
  { k: 'vid-sea', n: 'فيديو · بحر', vid: 'wallpapers/sea.mp4' },
  { k: 'vid-grape', n: 'فيديو · عنب', vid: 'wallpapers/grape.mp4' },
];
function wallFor(chatId) { try { return localStorage.getItem('wall:' + chatId) || ''; } catch (e) { return ''; } }
function stopChatVideo() {
  const v = document.getElementById('chat-video-bg');
  if (!v) return;
  try { v.pause(); } catch (e) {}
  try { v.removeAttribute('src'); v.load(); } catch (e) {}
  v.remove();
  try { const d = document.getElementById('chat-video-dim'); if (d) d.remove(); } catch (e) {}
}
/* خلفية فيديو: عنصر واحد بس، مكتوم و loop، ورا الرسايل ومابيمسّش أي حاجة تانية.
   بيتوقف ويتشال أول ما تسيب المحادثة — البطارية والبيانات. */
function applyWallpaper(chatId) {
  const box = document.getElementById('messages');
  if (!box) return;
  /* من غير معرّف محادثة مانلمسش حاجة — زمان كان بيوقف فيديو الخلفية كل rerender */
  if (!chatId) return;
  const k = wallFor(chatId);
  const w = WALLS.find((x) => x.k === k);
  box.style.background = w && w.css ? w.css : '';
  if (w && w.vid) { box.style.backgroundColor = 'transparent'; box.style.backgroundImage = 'none'; }
  else { box.style.backgroundColor = ''; box.style.backgroundImage = ''; }
  if (!w || !w.vid) { stopChatVideo(); return; }
  const screen = document.getElementById('screen-chat');
  if (!screen) return;
  if (!document.getElementById('chat-video-dim')) {
    const dim = document.createElement('div');
    dim.id = 'chat-video-dim';
    dim.setAttribute('aria-hidden', 'true');
    screen.insertBefore(dim, screen.firstChild);
  }
  let v = document.getElementById('chat-video-bg');
  if (!v) {
    v = document.createElement('video');
    v.id = 'chat-video-bg';
    v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
    v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
    screen.insertBefore(v, screen.firstChild);
  }
  if (v.getAttribute('src') !== w.vid) {
    v.setAttribute('src', w.vid);
    try { v.load(); } catch (e) {}
  } else if (!v.paused) {
    return;   /* شغال على نفس الفيديو: مانلمسوش */
  }
  const pr = v.play();
  if (pr && pr.catch) pr.catch(() => {});
}
window.__applyWallpaper = applyWallpaper;
function openWallpaperPicker(chatId) {
  const cur = wallFor(chatId);
  openModal('خلفية المحادثة',
    '<p class="muted small">الخلفية بتتغير عندك انت بس، ومحفوظة على الجهاز.</p>' +
    '<div class="wall-grid">' + WALLS.map((w) => '<button type="button" class="wall-swatch' + (w.k === cur ? ' on' : '') + '" data-k="' + w.k + '" style="background:' + (w.css || 'transparent') + '">' + esc(w.n) + '</button>').join('') + '</div>',
    'إغلاق', () => closeModal());
  document.querySelectorAll('.wall-swatch').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('wall:' + chatId, b.dataset.k); } catch (e) {}
    applyWallpaper(chatId);
    closeModal();
    toast('الخلفية اتغيرت');
  }));
}
window.__openWallpaperPicker = openWallpaperPicker;

/* ---------- وضع القراءة المركّز: نص أكبر ومن غير وقت ولا علامات ---------- */
function focusReadOn() { try { return localStorage.getItem('focusRead') === '1'; } catch (e) { return false; } }
function applyFocusRead() {
  const sc = document.getElementById('screen-chat');
  if (sc) sc.classList.toggle('focus-read', focusReadOn());
}
window.__applyFocusRead = applyFocusRead;

/* ---------- التوقيع: سطر بيتضاف تلقائيًا في آخر كل رسالة ---------- */
function signatureText() { try { return String(localStorage.getItem('signature') || '').trim(); } catch (e) { return ''; } }
function openSignature() {
  const cur = signatureText();
  openModal('التوقيع',
    '<p class="muted small">السطر ده بيتضاف في آخر كل رسالة بتكتبها. سيبه فاضي لو مش عايزه.</p>' +
    '<label class="field"><span>التوقيع</span><input id="sig-input" type="text" maxlength="60" value="' + esc(cur) + '" placeholder="مثال: دراكولا"></label>' +
    (cur ? '<button class="btn ghost" id="sig-clear" type="button" style="margin-top:8px">شيل التوقيع</button>' : ''),
    'احفظ', async () => {
      const v = ((document.getElementById('sig-input') || {}).value || '').trim();
      try { localStorage.setItem('signature', v); } catch (e) {}
      closeModal(); toast(v ? 'التوقيع اتحفظ' : 'اتشال');
      try { window.__tgRenderSettings(); } catch (e) {}
    });
  const cb = document.getElementById('sig-clear');
  if (cb) cb.addEventListener('click', () => { try { localStorage.removeItem('signature'); } catch (e) {} closeModal(); toast('اتشال'); try { window.__tgRenderSettings(); } catch (e) {} });
}
window.__openSignature = openSignature;

$('#composer').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const input = $('#msg-input');
  const text = input.value.trim();
  if (!text || !activeChat) return;
  if (ux.airplane) {
    /* وضع الطيران: مفيش إرسال — الرسالة بتتحفظ في الطابور وبتتبعت أول ما الوضع يتقفل */
    outboxAdd({ clientId: (window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('A' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8))), chatId: activeChat.id, peerUid: activeChat.peerUid, text, silent: silentSend(activeChat.id), mentions: [], replyTo: replyTo ? { ...replyTo } : null });
    input.value = '';
    try { autoGrowComposer(); } catch (e) {}
    refreshComposerButtons();
    replyTo = null; const _rb = $('#reply-bar'); if (_rb) _rb.hidden = true;
    try { localStorage.removeItem('draft:' + activeChat.id); } catch (e2) {}
    try { renderOutboxBar(); } catch (e3) {}
    return toast('وضع الطيران شغال — الرسالة استنت في الطابور (' + outboxRead().length + ')');
  }
  input.value = '';
  try { autoGrowComposer(); } catch (e) {}
  refreshComposerButtons();
  const { id, peerUid } = activeChat;
  const _men = [];
  mentionPick.forEach((uid, name) => {
    try {
      const re = new RegExp('@' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s|$|[،.,!؟])');
      if (re.test(text)) _men.push({ uid, name });
    } catch (e) { if (text.indexOf('@' + name) >= 0) _men.push({ uid, name }); }
  });
  const _sig = signatureText();
  const _outText = _sig ? (text + '\n— ' + _sig) : text;
  const payload = { from: me.uid, text: _outText, ts: serverTimestamp(), type: 'text' };
  const _silent = silentSend(id);
  if (_silent) payload.silent = true;
  if (_men.length) payload.mentions = _men;
  hideMentionPop();
  mentionPick.clear();
  if (vanishSec) payload.expiresAt = Date.now() + vanishSec * 1000;
  if (replyTo) payload.replyTo = { id: replyTo.id, text: replyTo.text, quote: replyTo.quote || '', from: replyTo.from };
  rememberContact(peerUid);
  /* الطابور الدايم بيتكتب قبل المحاولة: لو التطبيق اتقفل في النفق، الرسالة لسه محفوظة */
  const _localId = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  /* هوية الرسالة ثابتة من الأول: الإعادة بتكتب على نفس المستند، فمفيش تكرار */
  const msgRef = doc(collection(db, 'chats', id, 'messages'));
  const clientId = msgRef.id;
  const pending = { text: _outText, tsLocal: Date.now(), chatId: id, state: 'sending', localId: _localId, clientId, msgRef, payload };
  pendingMsgs.push(pending);
  const queued = await outboxAddLocked({ localId: _localId, clientId, chatId: id, peerUid, text: _outText, silent: _silent, mentions: _men, replyTo: replyTo ? { ...replyTo } : null, expiresAt: payload.expiresAt || null });
  if (!queued) {
    pending.state = 'failed';
    try { rerenderMessages(); } catch (e) {}
    return toast('الطابور مليان — مش قادر أحفظ الرسالة. جرّب تبعت الرسايل المستنية الأول');
  }
  rerenderMessages();
  /* التأكيد والمهلة بيبدأوا قبل انتظار الكتابة: setDoc ممكن يعلّق من غير ما يرجّع ولا يرمي */
  armMsgAck(id, clientId, pending);
  let sentRef = null;
  try {
    await setDoc(msgRef, payload);
    sentRef = msgRef;
  } catch (e) {
    console.error('message write', e);
    const off = (typeof navigator !== 'undefined' && navigator.onLine === false) || /unavailable|offline|network|failed to get|write-timeout/i.test(String((e && (e.code || e.message)) || ''));
    if (off) {
      /* مش بنضيف تاني: الرسالة اتكتبت في الطابور قبل المحاولة، وهتتشال بس لما التأكيد يوصل */
      replyTo = null; const rb = $('#reply-bar'); if (rb) rb.hidden = true;
      try { localStorage.removeItem('draft:' + id); } catch (e2) {}
      return toast('مفيش نت — الرسالة في الطابور وهتتبعت لوحدها أول ما يرجع');
    }
    /* مش أوفلاين: دي فشلت فعلًا */
    pending.state = 'failed';
    pending.error = String((e && (e.code || e.message)) || 'error').slice(0, 60);
    try { rerenderMessages(); } catch (e3) {}
    input.value = text;
    if (/permission-denied|insufficient/i.test(String((e && e.code) || ''))) {
      /* القواعد رفضت: معناها إن الطرف التاني مستقبل رسايل من اللي كلّمهم بس */
      peerPolicyState = 'chats';
      try { paintBlockBar(); } catch (e3) {}
      return toast('مش قادر تبعت — ' + ((activeChat && activeChat.label) || 'الطرف التاني') + ' بيستقبل رسايل من اللي كلّمهم بس');
    }
    return toast('الرسالة مابعتتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
  replyTo = null; $('#reply-bar').hidden = true;
  if (sentRef && !_silent) notifyMessage(id, sentRef.id);
  if (_men.length && sentRef) {
    const mts = {};
    _men.forEach((m) => { mts[m.uid] = Date.now(); });
    setDoc(doc(db, 'chats', id), { mentions: mts }, { merge: true }).catch(() => {});
    toast('اتعمل منشن لـ ' + _men.map((m) => m.name).join('، '));
  }
  try { localStorage.removeItem('draft:' + id); } catch (e) {}
  if (_silent) {
    await touchChat(id, peerUid, { lastMessage: '🔕 ' + text.slice(0, 78), typing: { [me.uid]: 0 } });
  } else {
    await touchChat(id, peerUid, {
      lastMessage: text.slice(0, 80),
      unread: { [peerUid]: increment(1) },
      typing: { [me.uid]: 0 },
    });
  }
});

/* ---------------- طابور الإرسال أوفلاين ---------------- */
function outboxKey() { return 'outbox:' + ((me && me.uid) || 'anon'); }
function outboxRead() {
  /* الطابور مربوط بالحساب: رسايل حساب A ماينفعش تتبعت من حساب B على نفس الجهاز */
  try { return JSON.parse(localStorage.getItem(outboxKey()) || '[]'); } catch (e) { return []; }
}
function outboxWrite(q) {
  try { localStorage.setItem(outboxKey(), JSON.stringify(q.slice(-50))); } catch (e) {}
  renderOutboxBar();
}
function outboxAdd(item) {
  const q = outboxRead();
  if (q.length >= 50) {
    /* الطابور مليان: مابنرميش رسالة قديمة في السكوت — بنقول للمستخدم */
    try { toast('الطابور مليان — ابعت الرسايل القديمة الأول'); } catch (e) {}
    return false;
  }
  q.push({ ...item, at: Date.now(), fromUid: (me && me.uid) || '' });
  outboxWrite(q);
  return true;
}
/* قفل بين التابات: قراءة-تعديل-كتابة على localStorage من غير قفل بتضيّع رسايل */
async function outboxLocked(fn) {
  try {
    if (navigator.locks && navigator.locks.request) return await navigator.locks.request('dchat-outbox', fn);
  } catch (e) {}
  return fn();
}
async function outboxAddLocked(item) { return outboxLocked(() => outboxAdd(item)); }
async function outboxRemoveLocked(clientId) { return outboxLocked(() => outboxRemove(clientId)); }
function outboxTouch(clientId, patch) {
  return outboxLocked(() => {
    const q = outboxRead();
    const i = q.findIndex((x) => x && x.clientId === clientId);
    if (i >= 0) { q[i] = { ...q[i], ...patch }; outboxWrite(q); }
  });
}
function outboxRemove(localId) {
  if (!localId) return;
  try { outboxWrite(outboxRead().filter((x) => x && x.localId !== localId && x.clientId !== localId)); } catch (e) {}
}
/* إعادة إرسال: نفس المستند بالظبط — مفيش نسخة تانية عند الطرف التاني */
async function retrySend(pm) {
  if (!pm || !pm.msgRef || !pm.payload) return;
  pm.state = 'sending';
  try { rerenderMessages(); } catch (e) {}
  try {
    await setDoc(pm.msgRef, pm.payload);
    armMsgAck(pm.chatId, pm.clientId, pm);
  } catch (e) {
    pm.state = 'failed';
    try { rerenderMessages(); } catch (e2) {}
    toast('مش قادر أبعت — جرّب تاني');
  }
}
/* تأكيد مستقل عن الشاشة: بنسمع مستند الرسالة نفسه. أول snapshot من غير pending = وصلت */
function armMsgAck(chatId, clientId, pm) {
  if (!chatId || !clientId) return;
  let done = false;
  let un = null;
  const finish = (ok) => {
    if (done) return;
    done = true;
    try { if (un) un(); } catch (e) {}
    if (ok) {
      outboxRemoveLocked(clientId);
      if (pm) { pm.state = 'sent'; pm.matched = true; }
      try { const i = pendingMsgs.indexOf(pm); if (pm && i >= 0) pendingMsgs.splice(i, 1); rerenderMessages(); } catch (e) {}
    } else if (pm && pm.state === 'sending') {
      pm.state = 'failed';
      try { rerenderMessages(); } catch (e) {}
    }
  };
  try {
    un = listen(doc(db, 'chats', chatId, 'messages', clientId), { includeMetadataChanges: true }, (snap) => {
      if (snap.exists() && !snap.metadata.hasPendingWrites) finish(true);
    }, () => {});
  } catch (e) {}
  setTimeout(() => finish(false), 20000);
}
/* فقاعة الرسالة غير المؤكدة: بتتبعت / معلقة (أوفلاين) / فشلت — دالة مستقلة عشان تتفحص محليًا */
function pendingNode(pm, offline) {
  const failed = !!(pm && pm.state === 'failed');
  const queued = !failed && !!offline;
  const node = el('div', 'msg me pending' + (failed ? ' failed' : queued ? ' queued' : ''), '');
  node.appendChild(document.createTextNode(pm ? pm.text : ''));
  node.appendChild(el('span', 't', fmtTime(pm && pm.tsLocal)));
  if (failed) {
    const again = el('button', 'retry-btn', 'فشلت — اضغط للإعادة');
    again.type = 'button';
    again.style.cssText = 'border:0;background:transparent;color:#ff9a9a;font-size:11px;padding:2px 0;cursor:pointer;display:block;margin-top:2px';
    again.addEventListener('click', () => { retrySend(pm); });
    node.appendChild(again);
    if (pm && pm.error) {
      const why = el('span', 'fail-why', String(pm.error).slice(0, 60));
      why.style.cssText = 'display:block;color:#ffb4b4;opacity:.8;font-size:10px;margin-top:2px';
      node.appendChild(why);
    }
  } else if (queued) {
    node.appendChild(el('span', 'tick', '⏳'));
    const q = el('span', 'q-note', 'معلقة — هتتبعت لما النت يرجع');
    q.style.cssText = 'display:block;color:#ffd79a;font-size:10px;margin-top:2px';
    node.appendChild(q);
  } else {
    node.appendChild(el('span', 'tick', '🕘'));
  }
  return node;
}
function retryAllNode(count) {
  const all = el('button', 'retry-all', 'إعادة كل اللي فشل (' + count + ')');
  all.type = 'button';
  all.style.cssText = 'margin:8px auto;display:block;background:#3b1d24;color:#ffb4b4;border:0;border-radius:12px;padding:8px 14px;font:inherit';
  all.addEventListener('click', () => {
    pendingMsgs.filter((x) => x && x.state === 'failed').forEach((x) => { try { retrySend(x); } catch (e) {} });
  });
  return all;
}
function renderOutboxBar() {
  const q = outboxRead();
  const offline = (typeof navigator !== 'undefined' && navigator.onLine === false);
  let bar = document.getElementById('outbox-bar');
  if (!q.length && !offline) { if (bar) bar.hidden = true; return; }
  if (!q.length && offline) {
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'outbox-bar';
      bar.className = 'outbox-bar';
      document.body.appendChild(bar);
    }
    bar.innerHTML = '<span>📴 مفيش نت — أي رسالة بتتخزن وبتتبعت لوحدها أول ما النت يرجع</span>';
    bar.hidden = false;
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'outbox-bar';
    bar.className = 'outbox-bar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = '<span>⏳ ' + q.length + ' رسالة مستنية النت — هتتبعت لوحدها</span><button type="button" class="ob-now">جرّب دلوقتي</button>';
  bar.hidden = false;
  const b = bar.querySelector('.ob-now');
  if (b) b.addEventListener('click', () => flushOutbox(true));
}
let outboxBusy = false;
async function flushOutbox(manual) {
  if (outboxBusy) return;
  const q = outboxRead();
  if (!q.length) { renderOutboxBar(); return; }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { if (manual) toast('لسه مفيش نت'); return; }
  outboxBusy = true;
  const left = [];
  for (const it of q) {
    /* الرسالة اللي فات ميعادها مابنبعتهاش متأخرة */
    if (it.expiresAt && it.expiresAt < Date.now()) { continue; }
    /* قبل أي إعادة: لو مستند الرسالة موجود على السيرفر خلاص، يبقى وصلت — نشيلها من الطابور */
    if (it.clientId) {
      /* أوفلاين: مانخمّنش. نسيبها في الطابور زي ما هي */
      if (typeof navigator !== 'undefined' && navigator.onLine === false) { left.push(it); continue; }
      try {
        /* من السيرفر بس: قراءة الكاش بتشوف الكتابات المعلّقة فتشيل رسالة لسه مابعتتش */
        const _ex = await getDocFromServer(doc(db, 'chats', it.chatId, 'messages', it.clientId));
        if (_ex.exists() && _ex.metadata && _ex.metadata.hasPendingWrites === false) {
          await outboxRemoveLocked(it.clientId); continue;
        }
      } catch (e) { left.push(it); continue; }   /* مقدرناش نتأكد → منبعتش تاني دلوقتي */
    }
    /* اللي اتبعت من أقل من دقيقتين ممكن يكون التأكيد هو اللي لسه ماجاش — مش بنكرر */
    if (it.sentAt && Date.now() - it.sentAt < 120000) { left.push(it); continue; }
    try {
      const payload = { from: me.uid, text: it.text, ts: serverTimestamp(), type: 'text' };
      if (it.silent) payload.silent = true;
      if (it.mentions && it.mentions.length) payload.mentions = it.mentions;
      if (it.expiresAt) payload.expiresAt = it.expiresAt;
      if (it.replyTo) payload.replyTo = it.replyTo;
      /* نفس هوية الرسالة: إعادة المحاولة بتكتب على نفس المستند */
      const ref2 = it.clientId ? doc(db, 'chats', it.chatId, 'messages', it.clientId) : doc(collection(db, 'chats', it.chatId, 'messages'));
      await setDoc(ref2, payload);
      if (it.clientId) {
        outboxTouch(it.clientId, { sentAt: Date.now(), tries: 0 });
        /* الفقاعة تتشال بالمعرّف مش بالكائن: الفلش مالوش مرجع للكائن */
        try {
          const k = pendingMsgs.findIndex((x) => x && x.clientId === it.clientId);
          if (k >= 0) { pendingMsgs.splice(k, 1); rerenderMessages(); }
        } catch (e) {}
        armMsgAck(it.chatId, it.clientId, null);
      }
      if (!it.touchDone) {
        if (!it.silent) notifyMessage(it.chatId, ref2.id);
        await touchChat(it.chatId, it.peerUid, it.silent
        ? { lastMessage: '🔕 ' + String(it.text || '').slice(0, 78) }
          : { lastMessage: String(it.text || '').slice(0, 80), unread: { [it.peerUid]: increment(1) } });
        if (it.clientId) outboxTouch(it.clientId, { touchDone: true });
      }
    } catch (e) {
      /* 5) عدّاد محاولات: بعد ٥ محاولات مابنفضلش نعيد كل ١٥ ثانية */
      const tries = Number(it.tries || 0) + 1;
      if (tries >= 5) {
        try { toast('رسالة مش بتتبعت — فيها مشكلة، شوفها في المحادثة'); } catch (e2) {}
        continue;
      }
      left.push({ ...it, tries });
    }
  }
  outboxBusy = false;
  outboxWrite(left);
  if (!left.length) toast('اتبعتت الرسايل المستنية');
}
window.addEventListener('online', () => { renderOutboxBar(); flushOutbox(); });
window.addEventListener('offline', () => renderOutboxBar());
setInterval(() => { if (appActive()) { try { renderOutboxBar(); } catch (e) {} } }, 5000);
setInterval(() => { if (outboxRead().length) flushOutbox(); }, 15000);
setTimeout(() => renderOutboxBar(), 1500);

/* --------------------------------------------------- batch 2: pins, search, mute, archive, stars, voice, drafts */
$('#chat-search-btn').addEventListener('click', () => {
  const bar = $('#chat-search-bar');
  /* تنبيه المنشن كان بيغطي شريط البحث في أعلى الشات — بنخفيه وهو مفتوح */
  if (bar && bar.hidden) { const mb = document.getElementById('mention-bar'); if (mb) mb.hidden = true; }
  bar.hidden = !bar.hidden;
  if (!bar.hidden) $('#chat-search-input').focus(); else { chatSearch = ''; rerenderMessages(); }
});
let searchHits = [];
let searchIx = -1;
function paintSearchCount() {
  const c = document.getElementById('chat-search-count');
  if (!c) return;
  c.textContent = searchHits.length ? (searchIx + 1) + ' من ' + searchHits.length : '0 من 0';
  const prev = document.getElementById('chat-search-prev'), next = document.getElementById('chat-search-next');
  if (prev) prev.disabled = !searchHits.length;
  if (next) next.disabled = !searchHits.length;
}
function collectSearchHits() {
  searchHits = Array.from(document.querySelectorAll('#messages .msg'));
  document.querySelectorAll('#messages .msg.hit-now').forEach((n) => n.classList.remove('hit-now'));
  searchIx = searchHits.length ? 0 : -1;
  if (searchIx >= 0) focusHit(0);
  paintSearchCount();
}
function focusHit(i) {
  if (!searchHits.length) return;
  searchIx = (i + searchHits.length) % searchHits.length;
  document.querySelectorAll('#messages .msg.hit-now').forEach((n) => n.classList.remove('hit-now'));
  const node = searchHits[searchIx];
  if (node) { node.classList.add('hit-now'); node.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  paintSearchCount();
}
let dcSearchTimer = null;
$('#chat-search-input').addEventListener('input', (e) => {
  chatSearch = e.target.value.trim().toLowerCase();
  rerenderMessages();
  if (dcSearchTimer) { clearTimeout(dcSearchTimer); dcSearchTimer = null; }
  if (!chatSearch) { searchHits = []; searchIx = -1; paintSearchCount(); return; }
  collectSearchHits();
  /* البحث في التاريخ بيتشغّل بعد ما الكتابة تهدى ٨٠٠ مللي — مش مع كل حرف */
  if (!searchHits.length) dcSearchTimer = setTimeout(() => { dcSearchTimer = null; void dcSearchWholeChat(chatSearch); }, 800);
});
/* لو الكلمة مش في الرسايل المحمّلة، بندوّر في تاريخ المحادثة كله ونقول للمستخدم إننا عملنا كده */
let dcSearchBusy = '';
async function dcSearchWholeChat(term) {
  const t = String(term || '');
  if (!t || !activeChat || dcSearchBusy === t) return;
  if (searchHits.length) return;
  dcSearchBusy = t;
  const cid = activeChat.id;
  const SEARCH_MAX = 1000;
  const c = document.getElementById('chat-search-count');
  if (c) c.textContent = 'بيدوّر في آخر ' + SEARCH_MAX + ' رسالة…';
  try {
    const all = await dcHistory(cid, { max: SEARCH_MAX });
    if (chatSearch !== t || !activeChat || activeChat.id !== cid) return;
    const capped = all.length >= SEARCH_MAX;
    const hitsAll = all.filter((d) => { const m = d.data() || {}; return !m.deleted && String(m.text || '').toLowerCase().includes(t); });
    const liveIds = new Set(((lastMessagesSnap && lastMessagesSnap.docs) || []).map((d) => d.id));
    const firstHit = hitsAll[0];
    if (firstHit) {
      /* نافذة ٣٠٠ حوالين أول نتيجة بدل ما ندفع كل التاريخ في العرض */
      const idx = all.findIndex((d) => d.id === firstHit.id);
      const win = all.slice(Math.max(0, idx - 120), Math.min(all.length, idx + 180));
      const older = win.filter((d) => !liveIds.has(d.id)).slice().reverse();
      const _seen = new Set(olderDocs.map((d) => d.id));
      const _rest = olderDocs.filter((d) => !_seen.has(d.id));
      /* النافذة حوالين النتيجة متتقصّش أبدًا — الباقي بس اللي بيتحدد بـ٧٠٠ */
      const _keep = Math.max(0, 700 - older.length);
      olderDocs = (_keep ? _rest.slice(-_keep) : []).concat(older)
        .sort((x, y) => msgMsOf(x.data()) - msgMsOf(y.data()));
      applyMessagesSnap(cid, { docs: liveDocs });
    }
    collectSearchHits();
    const c2 = document.getElementById('chat-search-count');
    if (c2) {
      if (searchHits.length) c2.textContent = (searchIx + 1) + ' من ' + searchHits.length + (capped ? ' (آخر ' + SEARCH_MAX + ')' : '');
      else c2.textContent = '0 من 0' + (capped ? ' — دوّرنا في آخر ' + SEARCH_MAX + ' رسالة بس' : ' (كل الرسايل)');
    }
  } catch (e) {
    const c3 = document.getElementById('chat-search-count'); if (c3) c3.textContent = 'مش قادر أدوّر في الأقدم';
  } finally {
    if (dcSearchBusy === t) dcSearchBusy = '';
  }
}
window.__dcSearchWhole = (t) => dcSearchWholeChat(t);
/* فلاتر البحث: مدى تاريخي جوه المحادثة */
function openSearchFilters() {
  const isoOf = (ms) => {
    if (!ms) return '';
    try { return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 10); } catch (e) { return ''; }
  };
  openModal('فلاتر البحث',
    '<label class="field"><span>من تاريخ</span><input id="sf-from" type="date" value="' + isoOf(chatSearchFrom) + '"></label>' +
    '<label class="field"><span>لـ تاريخ</span><input id="sf-to" type="date" value="' + isoOf(chatSearchTo) + '"></label>' +
    '<label class="field"><span>من مين</span><select id="sf-peer">' +
      '<option value="">الكل</option><option value="me">أنا</option><option value="peer">الطرف التاني</option></select></label>' +
    '<label class="field"><span>نوع الرسالة</span><select id="sf-kind">' +
      '<option value="">الكل</option><option value="img">صور</option><option value="audio">صوت</option><option value="file">ملفات</option><option value="link">فيها لينك</option></select></label>' +
    '<p class="muted small">بيشتغل مع كلمة البحث: بيفلتر النتايج في المدى ده. سيب الخانتين فاضيين علشان تشيل الفلتر.</p>',
    'طبّق', async () => {
      const f = (document.getElementById('sf-from') || {}).value || '';
      const t = (document.getElementById('sf-to') || {}).value || '';
      chatSearchFrom = f ? new Date(f + 'T00:00:00').getTime() : 0;
      chatSearchTo = t ? new Date(t + 'T23:59:59').getTime() : 0;
      const _pr = (document.getElementById('sf-peer') || {}).value || '';
      chatSearchPeer = _pr === 'peer' ? String((activeChat && activeChat.peerUid) || '') : _pr;
      chatSearchKind = (document.getElementById('sf-kind') || {}).value || '';
      closeModal();
      rerenderMessages();
      if (chatSearch || chatSearchFrom || chatSearchTo) collectSearchHits(); else { searchHits = []; searchIx = -1; paintSearchCount(); }
      paintSearchFilterState();
      toast(chatSearchFrom || chatSearchTo ? 'الفلتر اتفعّل' : 'الفلتر اتشال');
    });
  setTimeout(() => {
    const b = document.getElementById('sf-clear');
    if (b) b.addEventListener('click', () => {
      chatSearchFrom = 0; chatSearchTo = 0; chatSearchPeer = ''; chatSearchKind = '';
      closeModal(); rerenderMessages(); paintSearchFilterState();
      toast('الفلتر اتشال');
    });
  }, 60);
  const body = document.getElementById('modal-body');
  if (body && !document.getElementById('sf-clear')) {
    const clr = document.createElement('button');
    clr.id = 'sf-clear'; clr.type = 'button'; clr.className = 'btn ghost';
    clr.textContent = 'شيل الفلتر';
    clr.style.marginTop = '8px'; clr.style.width = '100%';
    body.appendChild(clr);
  }
}
function paintSearchFilterState() {
  const b = document.getElementById('chat-search-filter');
  if (!b) return;
  const on = !!(chatSearchFrom || chatSearchTo || chatSearchPeer || chatSearchKind);
  b.classList.toggle('on', on);
  b.textContent = on ? 'فلتر ✓' : 'فلتر';
}
document.addEventListener('click', (ev) => {
  const b = ev.target && ev.target.closest ? ev.target.closest('#chat-search-filter') : null;
  if (!b) return;
  ev.stopPropagation();
  ev.preventDefault();
  openSearchFilters();
}, true);
$('#chat-search-prev').addEventListener('click', () => focusHit(searchIx - 1));
$('#chat-search-next').addEventListener('click', () => focusHit(searchIx + 1));
$('#chat-search-close').addEventListener('click', () => {
  chatSearch = ''; chatSearchFrom = 0; chatSearchTo = 0; chatSearchPeer = ''; chatSearchKind = ''; $('#chat-search-input').value = ''; $('#chat-search-bar').hidden = true;
  try { paintSearchFilterState(); } catch (e) {}
  searchHits = []; searchIx = -1; paintSearchCount(); rerenderMessages();
});

let lastMessagesSnap = null;
/* قفل المحادثة: مفيش رسايل محمّلة تفضل في الذاكرة بعد ما الشات يتقفل —
   المسارين (زرار الرجوع + أي خروج لشاشة تانية) بينادوا الدالة دي. */
function clearChatMemory() {
  lastMessagesSnap = null;
  try { window.__dcLastMsgs = null; } catch (e) {}
  try { renderLocalPins(); } catch (e) {}
}
// Scheduled deletes run on whichever device has the chat open.
let sdTimer = null;
function startDeleteSweeper() {
  if (sdTimer) return;
  sdTimer = setInterval(async () => {
    if (!activeChat) return;
    const map = (chatMeta || {}).scheduledDeletes || {};
    const now = Date.now();
    let _sweepN = 0;
    for (const mid of Object.keys(map)) {
      const v = map[mid];
      if (!v || !v.at || v.at > now) continue;
      try {
        await updateDoc(doc(db, 'chats', activeChat.id, 'messages', mid), { deleted: true, text: '', editedAt: Date.now() });
        await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('scheduledDeletes', mid), null);
        _sweepN += 1;
      } catch (e) {}
    }
    if (_sweepN) toast(_sweepN > 1 ? ('اتحذفت ' + _sweepN + ' رسالة كانت مجدولة') : 'اتحذفت رسالة كانت مجدولة');
  }, 15000);
}

function rerenderMessages() { if (lastMessagesSnap) renderMessageList(lastMessagesSnap); }

/* ---------------- الحظر (نهائي أو لمدة) ----------------
   القيمة في users/{uid}.blocked[other] = 0 (نهائي) أو وقت الانتهاء بالمللي ثانية.
   الحظر بيمنع رسايل الطرف التاني من إنها تظهر وتوقف الإشعارات، والطرف التاني
   مابيقدرش يبعت (بنقرا حالته قبل ما نفتح المحادثة). */
function blockEntry(uid) {
  if (!uid) return 0;
  const b = (myProfile && myProfile.blocked) || {};
  /* الصفر معناه «محظور نهائي»، فمينفعش نستخدم !v — لازم نتأكد إن المفتاح موجود أصلًا */
  if (!Object.prototype.hasOwnProperty.call(b, uid)) return 0;
  const v = b[uid];
  const until = Number(v) || 0;
  if (until > 0 && until <= Date.now()) return 0;   // المدة خلصت
  return until || -1;                                // -1 = نهائي
}
function isBlockedUid(uid) { return !!blockEntry(uid); }
function blockLabel(uid) {
  const e = blockEntry(uid);
  if (!e) return '';
  if (e === -1) return 'محظور';
  const left = Math.max(0, e - Date.now());
  const mins = Math.ceil(left / 60000);
  if (mins < 60) return 'محظور ' + mins + ' دقيقة';
  const hrs = Math.ceil(mins / 60);
  if (hrs < 24) return 'محظور ' + hrs + ' ساعة';
  return 'محظور ' + Math.ceil(hrs / 24) + ' يوم';
}
async function setBlock(uid, ms) {
  if (!uid) return;
  const val = ms ? Date.now() + ms : 0;
  await setDoc(doc(db, 'users', me.uid), { blocked: { [uid]: val } }, { merge: true });
  if (!myProfile) myProfile = {};
  myProfile.blocked = { ...(myProfile.blocked || {}), [uid]: val };
}
async function clearBlock(uid) {
  if (!uid) return;
  /* الحذف بنفس الطريقة اللي مستخدمة في باقي الحقول (deleteField)، ولو فشل
     بنكتب وقت قديم — blockEntry بتعتبر أي وقت عدّى «مش محظور». */
  try {
    await setDoc(doc(db, 'users', me.uid), { blocked: { [uid]: deleteField() } }, { merge: true });
  } catch (e) {
    try { await setDoc(doc(db, 'users', me.uid), { blocked: { [uid]: 1 } }, { merge: true }); } catch (e2) {}
  }
  if (!myProfile) myProfile = {};
  if (myProfile.blocked) { try { delete myProfile.blocked[uid]; } catch (e) {} }
}
let blockedMe = false;   // الطرف التاني حاجبني؟

/* ---------------- مين يقدر يبدأ محادثة معايا ----------------
   الإعداد الأصلي في users/{uid}/private/me.allowFrom، وده المالك بس اللي يقراه،
   فبنحط نسخة عامة على مستند المستخدم: users/{uid}.msgPolicy.
   all = الكل، chats = اللي أنا كلّمتهم أنا، none = محدش.
   المستند العام مقروء لأي مستخدم مسجل، والنسخة دي مجرد سياسة — مش قايمة ناس. */
const POLICY_CACHE = new Map();
let peerPolicyState = '';   // 'none' لما الطرف التاني قافل المحادثات الجديدة
async function peerPolicy(uid) {
  if (!uid || uid === me.uid) return 'all';
  const c = POLICY_CACHE.get(uid);
  if (c && Date.now() - c.at < 300000) return c.v;
  let v = 'all';
  try {
    const s = await getDoc(doc(db, 'users', uid));
    if (s.exists()) v = String(s.data().msgPolicy || 'all');
  } catch (e) {}
  POLICY_CACHE.set(uid, { v, at: Date.now() });
  return v;
}
/* ---------------- فلتر الكلمات ----------------
   القايمة محفوظة عند صاحب الحساب في users/{uid}/private/me.wordFilter،
   وبتتطبق على نص الرسايل وقت العرض: تغطية الكلمة أو إخفاء الرسالة كلها. */
let wordFilter = { on: false, words: [], mode: 'mask' };   // mode: mask | hide
function wfWords() {
  if (!wordFilter || !wordFilter.on) return [];
  return (wordFilter.words || []).map((w) => String(w || '').trim()).filter(Boolean);
}
function wfHit(text) {
  const words = wfWords();
  if (!words.length) return '';
  const low = String(text || '').toLowerCase();
  for (const w of words) { if (low.indexOf(w.toLowerCase()) >= 0) return w; }
  return '';
}
function wfMask(text) {
  let out = String(text || '');
  const words = wfWords();
  for (const w of words) {
    if (!w) continue;
    try {
      const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      out = out.replace(re, '•••');
    } catch (e) {}
  }
  return out;
}
async function saveWordFilter() {
  try { await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { wordFilter }, { merge: true }); } catch (e) {}
}
function openWordFilter() {
  const words = (wordFilter.words || []).join('\n');
  openModal('فلتر الكلمات',
    '<p class="muted small" style="margin-top:0">الكلمات اللي تضيفها هنا مش هتظهرلك في المحادثات — كلمة بكلمة في سطر.</p>' +
    '<label class="toggle-row"><input type="checkbox" id="wf-on" ' + (wordFilter.on ? 'checked' : '') + '> <span>شغّل الفلتر</span></label>' +
    '<label class="field"><span>الكلمات</span><textarea id="wf-words" rows="4" placeholder="كلمة في كل سطر">' + esc(words) + '</textarea></label>' +
    '<label class="field"><span>لما الكلمة تظهر</span><select id="wf-mode">' +
      '<option value="mask"' + (wordFilter.mode !== 'hide' ? ' selected' : '') + '>غطّي الكلمة بس</option>' +
      '<option value="hide"' + (wordFilter.mode === 'hide' ? ' selected' : '') + '>اخفي الرسالة كلها</option>' +
    '</select></label>',
    'احفظ', async () => {
      const on = !!(document.getElementById('wf-on') || {}).checked;
      const raw = String((document.getElementById('wf-words') || {}).value || '');
      const mode = (document.getElementById('wf-mode') || {}).value || 'mask';
      wordFilter = { on, mode, words: raw.split(/\n|,/).map((w) => w.trim()).filter(Boolean).slice(0, 200) };
      await saveWordFilter();
      closeModal();
      toast(on ? ('الفلتر شغال على ' + wordFilter.words.length + ' كلمة') : 'الفلتر مقفول');
      try { resetMessageCache(); rerenderMessages(); } catch (e) {}
    });
}
window.__openWordFilter = openWordFilter;

/* ---------------- رابط دعوة بانتهاء ----------------
   الرابط شكله ?join=<uid>.<code>. الكود محفوظ على مستند صاحبه العام مع وقت انتهاء،
   واللي يفتحه قبل الانتهاء بتتفتح له محادثة مباشرة مع صاحب الرابط.
   من غير أي مجموعة جديدة، فمحتاجش أي صلاحية زيادة على القواعد الحالية. */
function inviteLinkFor(uid, code) {
  return location.origin + '/?join=' + encodeURIComponent(uid) + '.' + encodeURIComponent(code);
}
function newInviteCode() {
  return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}
function openInviteLink() {
  const cur = (myProfile && myProfile.inviteLink) || {};
  const live = cur.code && Number(cur.exp) > Date.now();
  const left = live ? Math.max(1, Math.round((Number(cur.exp) - Date.now()) / 60000)) : 0;
  const link = live ? inviteLinkFor(me.uid, cur.code) : '';
  openModal('رابط دعوة بانتهاء',
    '<p class="muted small" style="margin-top:0">اللي يفتح الرابط قبل ما ينتهي بتتفتح له محادثة معاك. بعد الانتهاء الرابط مايبقاش شغال.</p>' +
    '<label class="field"><span>مدة الرابط</span><select id="inv-dur">' +
      '<option value="60">ساعة</option><option value="1440" selected>يوم</option><option value="10080">أسبوع</option>' +
    '</select></label>' +
    (live ? '<div class="field"><span>الرابط الحالي (فاضل ' + left + ' دقيقة)</span>' +
      '<div class="invite-link" id="inv-link" dir="ltr">' + esc(link) + '</div></div>' : '') +
    '<button class="btn ghost" id="inv-gen" type="button">' + (live ? 'ولّد رابط جديد' : 'ولّد رابط') + '</button>' +
    (live ? '<button class="btn ghost" id="inv-copy" type="button" style="margin-top:8px">انسخ الرابط</button>' +
            '<button class="btn ghost" id="inv-off" type="button" style="margin-top:8px;color:#fca5a5">ألغي الرابط</button>' : ''),
    'تمام', async () => { closeModal(); });
  const gen = document.getElementById('inv-gen');
  if (gen) gen.addEventListener('click', async () => {
    const mins = Number((document.getElementById('inv-dur') || {}).value) || 1440;
    const code = newInviteCode();
    const exp = Date.now() + mins * 60000;
    try {
      await setDoc(doc(db, 'users', me.uid), { inviteLink: { code, exp, at: Date.now() } }, { merge: true });
      if (!myProfile) myProfile = {};
      myProfile.inviteLink = { code, exp, at: Date.now() };
      closeModal();
      setTimeout(openInviteLink, 200);
      toast('الرابط اتولّد');
    } catch (e) { toast('ماحصلش — حاول تاني'); }
  });
  const cp = document.getElementById('inv-copy');
  if (cp) cp.addEventListener('click', async () => {
    const ok = await copyText(link);
    toast(ok ? 'اتنسخ' : 'مش قادر أنسخ');
  });
  const off = document.getElementById('inv-off');
  if (off) off.addEventListener('click', async () => {
    try {
      await setDoc(doc(db, 'users', me.uid), { inviteLink: deleteField() }, { merge: true });
      if (myProfile) delete myProfile.inviteLink;
      closeModal(); toast('الرابط اتلغى');
    } catch (e) { toast('ماحصلش'); }
  });
}
window.__openInviteLink = openInviteLink;

async function handleInviteLink() {
  let raw = '';
  try { raw = new URLSearchParams(location.search).get('join') || ''; } catch (e) {}
  if (!raw || raw.indexOf('.') < 0) return;
  const parts = raw.split('.');
  const uid = parts[0], code = parts.slice(1).join('.');
  try { history.replaceState(null, '', location.pathname); } catch (e) {}
  if (!uid || !code || uid === me.uid) return;
  try {
    const s = await getDoc(doc(db, 'users', uid));
    const inv = (s.exists() && s.data().inviteLink) || null;
    if (!inv || String(inv.code) !== String(code) || !(Number(inv.exp) > Date.now())) {
      return toast('رابط الدعوة انتهى أو مش صح');
    }
    const pol = await peerPolicy(uid);
    if (pol === 'none') return toast('صاحب الرابط مش بيستقبل محادثات جديدة');
    const chatId = [me.uid, uid].sort().join('_');
    await setDoc(doc(db, 'chats', chatId), { members: [me.uid, uid].sort(), hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
    const p = await loadProfile(uid);
    openChat(chatId, uid, p.name || prettyPhone(p.phone));
    toast('اتفتحت المحادثة من رابط الدعوة');
  } catch (e) { console.warn('invite', String(e)); toast('الرابط مش شغال'); }
}
window.__handleInviteLink = handleInviteLink;
function isCommunityManager(c, uid = me?.uid) {
  return !!uid && c?.type === 'group' && (c.members || []).includes(uid) &&
    (c.createdBy === uid || (Array.isArray(c.admins) && c.admins.includes(uid)));
}
function communityInviteUrl(code) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('communityInvite', code);
  return url.href;
}
function communityJoinRef(id, uid) { return doc(db, 'chats', id, 'joinRequests', uid); }
function openCommunityInvites(c) {
  const uid = me?.uid;
  if (!isCommunityManager(c, uid)) return toast('دعوات الانضمام للمشرفين بس');
  const savedRef = doc(db, 'users', uid, 'private', 'communityInvite_' + c.id);
  openModal('رابط دعوة · ' + String(c.name || (c.channel ? 'قناة' : 'جروب')),
    '<p class="muted small">أي حد معاه الرابط يقدر يطلب الانضمام بعد تسجيل الدخول. مش هيشوف المحتوى غير بعد موافقة مشرف.</p>' +
    '<div id="own-invite-current" class="field"></div>' +
    '<label class="field"><span>مدة الرابط</span><select id="own-invite-duration"><option value="1">يوم</option><option value="7">أسبوع</option></select></label>' +
    '<button class="btn ghost" id="own-invite-create" type="button">اعمل رابط</button>' +
    '<button class="btn ghost" id="own-invite-requests" type="button" style="margin-top:8px">طلبات الانضمام</button>', 'تمام', closeModal);
  const host = $('#own-invite-current'), create = $('#own-invite-create');
  const here = () => host.isConnected && !$('#modal').hidden && me?.uid === uid;
  async function render(invite) {
    if (!here()) return;
    host.replaceChildren();
    create.disabled = !!invite;
    if (!invite) return;
    const link = el('div', 'invite-link', communityInviteUrl(invite.code));
    link.dir = 'ltr';
    link.setAttribute('aria-label', 'رابط الدعوة');
    const cp = el('button', 'btn ghost', 'انسخ الرابط'); cp.type = 'button';
    cp.addEventListener('click', async () => {
      if (await copyText(link.textContent)) toast('اتنسخ رابط الدعوة');
      else toast('مش قادر أنسخ — اضغط على الرابط وانسخه بإيدك');
    });
    const stop = el('button', 'btn ghost', 'إلغاء الرابط'); stop.type = 'button';
    stop.addEventListener('click', async () => {
      if (!here() || stop.disabled || !confirm('تلغي الرابط؟ الطلبات المرتبطة بيه مش هينفع تتقبل بعد الإلغاء.')) return;
      stop.disabled = true;
      try {
        await updateDoc(doc(db, 'communityInvites', invite.code), {revoked: true});
        if (here()) { await render(null); toast('الرابط اتلغى'); }
      } catch (e) { stop.disabled = false; if (here()) toast('ماقدرناش نلغي الرابط'); }
    });
    const exp = invite.expiresAt.toDate();
    const expLine = el('span', 'muted small', 'الرابط ينتهي: ');
    const expStamp = el('span', '', exp.toLocaleDateString('ar-EG-u-nu-latn', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
      ' · ' + exp.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }));
    expStamp.dir = 'ltr';
    expLine.append(expStamp);
    host.append(expLine, link, cp, stop);
  }
  create.disabled = true;
  const load = async () => {
    try {
      const saved = await getDocFromServer(savedRef);
      const code = saved.exists() ? saved.data().code : '';
      const snap = /^[a-f0-9]{32}$/.test(code) ? await getDocFromServer(doc(db, 'communityInvites', code)) : null;
      const invite = snap?.exists() ? snap.data() : null;
      await render(invite && !invite.revoked && invite.expiresAt?.toMillis() > Date.now() ? {code, ...invite} : null);
    } catch (e) { if (here()) host.replaceChildren(el('p', 'muted small', 'ماقدرناش نتحقق من الرابط الحالي. اقفل القائمة وحاول تاني.')); }
  };
  void load();
  create.addEventListener('click', async () => {
    if (!here() || create.disabled) return;
    const days = Number($('#own-invite-duration').value) === 7 ? 7 : 1;
    create.disabled = true;
    try {
      const source = await getDocFromServer(doc(db, 'chats', c.id));
      const current = source.exists() ? source.data() : null;
      if (!here()) return;
      if (!isCommunityManager(current, uid)) throw Error('manager');
      const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const date = new Date(Date.now() + days * 86400000);
      const data = {chatId:c.id, name:current.name || '', channel:!!current.channel, createdBy:uid, expiresAt:date, revoked:false};
      const batch = writeBatch(db);
      batch.set(doc(db, 'communityInvites', code), data);
      batch.set(savedRef, {code});
      await batch.commit();
      await render({code, ...data, expiresAt:{toDate:()=>date}});
    } catch (e) { if (here()) { create.disabled = false; toast('ماقدرناش نعمل الرابط. حاول تاني.'); } }
  });
  $('#own-invite-requests').addEventListener('click', () => openCommunityJoinRequests(c));
}
async function openCommunityJoinRequests(c) {
  const uid = me?.uid;
  if (!isCommunityManager(c, uid)) return;
  openModal('طلبات الانضمام', '<div id="own-request-list" aria-live="polite"><p class="muted small">بجيب الطلبات…</p></div>', 'رجوع للرابط', () => openCommunityInvites(c));
  const host = $('#own-request-list');
  const here = () => host.isConnected && !$('#modal').hidden && me?.uid === uid;
  try {
    const entries = await getDocs(query(collection(db, 'chats', c.id, 'joinRequests'), where('status','==','pending'), limit(50)));
    if (!here()) return;
    host.replaceChildren();
    if (!entries.docs.length) host.append(el('p', 'muted small', 'مفيش طلبات انضمام معلقة.'));
    for (const item of entries.docs) {
      const row = el('div','profile-request-row'), title = el('b','','حساب ' + item.id.slice(0, 8));
      loadProfile(item.id).then(p => { title.textContent = p.name || title.textContent; }).catch(() => {});
      row.append(title);
      const actions = el('div','profile-request-actions');
      for (const [decision, buttonLabel] of [['accepted','قبول'],['rejected','رفض']]) {
        const button = el('button','btn ghost small-btn',buttonLabel); button.type = 'button';
        button.addEventListener('click', async () => {
          if (!here() || button.disabled) return;
          if (!confirm(buttonLabel + ' طلب ' + title.textContent + '؟')) return;
          for (const b of actions.children) b.disabled = true;
          try {
            const batch = writeBatch(db);
            if (decision === 'accepted') batch.update(doc(db,'chats',c.id), {members:arrayUnion(item.id)});
            batch.update(communityJoinRef(c.id,item.id), {status:decision, decidedBy:uid, decidedAt:serverTimestamp()});
            await batch.commit();
            if (!here()) return;
            row.remove();
            if (!host.children.length) host.append(el('p','muted small','مفيش طلبات انضمام معلقة.'));
            toast(decision === 'accepted' ? 'اتقبل الطلب والعضو اتضاف' : 'الطلب اترفض');
          } catch (e) {
            if (!here()) return;
            for (const b of actions.children) b.disabled = false;
            toast('القرار ما اتحفظش. ممكن الرابط يكون انتهى أو فيه مشرف سبقك.');
          }
        });
        actions.append(button);
      }
      row.append(actions); host.append(row);
    }
  } catch (e) { if (here()) host.replaceChildren(el('p','muted small','ماقدرناش نجيب الطلبات. اقفل القائمة وحاول تاني.')); }
}
/* فتح محادثة من رابط أو من ضغطة إشعار: /?chat=<id>.
   الإشعار لما مفيش نافذة مفتوحة بيفتح الرابط ده، وقبل v615 كان الرابط بيتجاهَل
   فالمستخدم بيوصل لقايمة المحادثات بدل المحادثة نفسها. */
async function openChatFromLink(cid) {
  if (!cid) return;
  let msgId = '';
  try { msgId = new URLSearchParams(location.search).get('msg') || ''; } catch (e) {}
  const clear = () => {
    try {
      const url = new URL(location.href);
      if (url.searchParams.get('chat') === cid) { url.searchParams.delete('chat'); }
      if (msgId) url.searchParams.delete('msg');
      history.replaceState(null, '', url);
    } catch (e) {}
  };
  /* ٤ ثواني بس استنى القايمة؛ بعدها openChatById بتحمّل المحادثة بالمعرّف لو مش موجودة فيها */
  for (let i = 0; i < 16; i++) {
    if ((allChats || []).some((x) => x && x.id === cid)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  clear();
  let ok = false;
  try { ok = await openChatById(cid); } catch (e) {}
  if (!ok) { toast('المحادثة مش موجودة'); return; }
  /* رابط رسالة: بعد ما المحادثة تفتح بنستنى الرسايل تتحمّل وبعدها بنروح للرسالة.
     (من غير الاستنى ده القفز بيحصل قبل ما الرسالة تكون في الذاكرة فيقول «مش موجودة».) */
  if (msgId) {
    /* نستنى إن الرسايل نفسها اتحمّلت (مش الرسالة المستهدفة — دي ممكن تكون أقدم من النافذة
       وjumpToMessage بيعرف يجيب اللي ناقص). الاستنى على الرسالة نفسها كان بيضيّع ٥ ثواني
       كاملة في رابط رسالة قديمة. */
    for (let i = 0; i < 20; i++) {
      if (lastMessagesSnap && lastMessagesSnap.docs && lastMessagesSnap.docs.length) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    try { await jumpToMessage(msgId, cid); } catch (e) {}
  }
}
function handleAppEntryLink(uid) {
  if (!uid || me?.uid !== uid) return;
  const _chatLink = new URLSearchParams(location.search).get('chat');
  if (_chatLink) void openChatFromLink(_chatLink);
  else if (new URLSearchParams(location.search).has('call')) void handleCallLink();
  else if (new URLSearchParams(location.search).has('communityInvite')) void handleCommunityInvite();
  else { void handleInviteLink(); void handleCommunityLink(); }
}
async function handleCommunityInvite() {
  const url = new URL(location.href), code = url.searchParams.get('communityInvite');
  if (!code) return;
  const uid = me?.uid;
  if (!uid) return;
  const clearLink = () => { if (new URL(location.href).searchParams.get('communityInvite') === code) { url.searchParams.delete('communityInvite'); history.replaceState(null,'',url); } };
  if (!/^[a-f0-9]{32}$/.test(code)) { clearLink(); return toast('رابط الدعوة مش صحيح'); }
  try {
    const snap = await getDocFromServer(doc(db, 'communityInvites', code));
    if (me?.uid !== uid) return;
    const invite = snap.exists() ? snap.data() : null;
    if (!invite || invite.revoked || !(invite.expiresAt?.toMillis() > Date.now())) { clearLink(); return toast('رابط الدعوة مش شغال أو انتهى'); }
    const requestRef = communityJoinRef(invite.chatId, uid);
    const pending = await getDocFromServer(requestRef);
    if (me?.uid !== uid) return;
    const status = pending.exists() ? pending.data().status : '';
    const joined = status === 'accepted' || allChats.some(x => x.id === invite.chatId && x.members?.includes(uid));
    const escaped = esc(invite.name || (invite.channel ? 'قناة' : 'جروب'));
    const message = joined ? 'إنت عضو بالفعل.' : status === 'pending' ? 'طلبك اتبعت ومستني قرار المشرف.' : status === 'rejected' ? 'المشرف رفض طلب الانضمام.' : 'المشرف هيراجع طلبك قبل ما المحتوى يظهر لك.';
    const label = joined ? 'افتح' : status ? 'تمام' : 'اطلب الانضمام';
    openModal('دعوة انضمام', '<p><strong>' + escaped + '</strong></p><p id="join-link-status" class="muted small" aria-live="polite">' + message + '</p>', label, async () => {
      if (me?.uid !== uid) return;
      if (joined) {
        try {
          const chatSnap = await getDocFromServer(doc(db,'chats',invite.chatId));
          if (!chatSnap.exists() || me?.uid !== uid) return;
          const chat = chatSnap.data(); closeModal();
          if (chatIsVisible(chat)) await openChat(invite.chatId,null,chat.name || invite.name,{isGroup:true,members:chat.members,photo:chat.photo || '',channel:!!chat.channel,owner:chat.owner || null});
        } catch (e) { toast('مش قادر أفتح المحادثة'); }
        return;
      }
      if (status) return closeModal();
      const ok = $('#modal-ok'), notice = $('#join-link-status');
      if (ok.disabled) return;
      ok.disabled = true;
      try {
        await setDoc(requestRef, {invite:code,status:'pending',createdAt:serverTimestamp()});
        if (notice.isConnected && me?.uid === uid && !$('#modal').hidden) {
          notice.textContent='طلب الانضمام اتبعت. لو المشرف وافق، المحادثة هتظهر في قايمتك.';
          ok.textContent='تم إرسال الطلب';
        }
      } catch (e) { if (notice.isConnected) { ok.disabled = false; notice.textContent='الطلب ما اتبعتش. اتأكد إن الرابط شغال أو افتحه تاني لو سبق وبعت طلب.'; } }
    });
    clearLink();
  } catch (e) {
    if (e.code === 'permission-denied') { clearLink(); toast('رابط الدعوة مش شغال أو انتهى'); }
    else toast('ماقدرناش نفتح الدعوة. اتصل بالإنترنت وحدّث الصفحة.');
  }
}

function communityLinkFor(id) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('community', id);
  return url.href;
}
async function handleCommunityLink() {
  const url = new URL(location.href), id = url.searchParams.get('community');
  const uid = me?.uid;
  if (!uid || !id || url.searchParams.has('join')) return;
  url.searchParams.delete('community');
  history.replaceState(null, '', url);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return toast('الرابط مش صحيح');
  try {
    const snap = await getDoc(doc(db, 'chats', id));
    const c = snap.exists() ? snap.data() : null;
    if (me?.uid !== uid) return;
    if (!c || c.type !== 'group' || !(c.members || []).includes(uid) || c.unsubscribed?.[uid] || !chatIsVisible(c)) return toast('الرابط للأعضاء الحاليين بس');
    await openChat(id, null, c.name || c.title || (c.channel ? 'قناة' : 'جروب'), {
      isGroup: true, members: c.members, photo: c.photo || c.photoURL || '', channel: !!c.channel, owner: c.owner || null,
    });
  } catch (e) { toast('مش قادر أفتح الرابط. الرابط للأعضاء الحاليين بس'); }
}


async function mirrorPolicy(val) {
  POLICY_CACHE.clear();
  try { await setDoc(doc(db, 'users', me.uid), { msgPolicy: val || 'all' }, { merge: true }); } catch (e) {}
}

/* ---------------- أول رسالة غير مقروءة ----------------
   الشات بيفتح على آخر رسالة؛ الزرار ده بيرجّعك لأول رسالة وصلتك وانت بعيد. */
let firstUnreadN = 0;
let firstUnreadAt = 0;        // آخر وقت قرأته في المحادثة دي (من المستند)
let docUnread = 0;            // عدّاد المحادثة نفسه وقت الفتح
let firstUnreadNode = null;   // أول رسالة من الطرف التاني بعد الوقت ده
function unreadJumpTarget() { return firstUnreadNode; }
function paintBlockBar() {
  let bar = document.getElementById('block-bar');
  if (!bar) {
    bar = el('div', 'block-bar');
    bar.id = 'block-bar';
    const host = document.getElementById('screen-chat');
    if (host) host.appendChild(bar);
  }
  if (!bar) return;
  const peer = activeChat && activeChat.peerUid;
  const mine = peer ? blockEntry(peer) : 0;
  if (mine) {
    bar.hidden = false;
    bar.innerHTML = '';
    bar.appendChild(el('span', null, (activeChat && activeChat.label ? activeChat.label : 'المستخدم') + ' — ' + blockLabel(peer) + '، رسايله مش بتظهرلك'));
    const b = el('button', 'block-btn', 'فك الحظر');
    b.type = 'button';
    b.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      await clearBlock(peer);
      toast('اتفك الحظر');
      paintBlockBar(); lockComposerForBlock();
      try { resetMessageCache(); rerenderMessages(); } catch (e) {}
    });
    bar.appendChild(b);
    return;
  }
  bar.classList.remove('policy');
  if (blockedMe) {
    bar.hidden = false;
    bar.textContent = 'مش قادر تبعت — الطرف التاني حاجبك';
    return;
  }
  if (peerPolicyState === 'none') {
    bar.hidden = false;
    bar.classList.add('policy');
    bar.textContent = ((activeChat && activeChat.label) || 'المستخدم') + ' مش بيستقبل محادثات جديدة';
    return;
  }
  bar.hidden = true;
}
function lockComposerForBlock() {
  const peer = activeChat && activeChat.peerUid;
  const polLock = peerPolicyState === 'none';
  const locked = !!(peer && (blockEntry(peer) || blockedMe || polLock));
  const form = document.getElementById('composer');
  if (form) form.classList.toggle('locked', locked);
  /* مش مقفول بحظر: سيب القرار لقناة/وضع القراءة — الدالة دي كانت بتفتح الكومبوزر
     من تاني بعد ما applyChannelMode تقفله. */
  if (!locked) { try { applyChannelMode(); return; } catch (e) {} }
  const inp = document.getElementById('msg-input');
  if (inp) {
    inp.disabled = locked;
    inp.placeholder = locked ? (polLock ? 'مش متاح — مش بيستقبل محادثات جديدة' : 'مش متاح — المحادثة محظورة') : 'الرسالة';
  }
}
window.__paintBlockBar = paintBlockBar;

function paintUnreadJump() {
  /* العدّ من الـDOM وقت الرسم: مستقل عن ترتيب وصول السنابشوت أو تحديث وقت القراءة */
  try {
    const list = Array.from(document.querySelectorAll('#messages .msg.them')).filter((n) => !n.classList.contains('deleted'));
    const unread = firstUnreadAt ? list.filter((n) => Number(n.dataset.ts || 0) > firstUnreadAt) : [];
    if (unread.length) { firstUnreadN = unread.length; firstUnreadNode = unread[0]; }
    else if (docUnread) {
      /* عدّاد المحادثة أدق لما التوقيتات تكون متقاربة */
      const n = Math.min(docUnread, list.length);
      firstUnreadN = n; firstUnreadNode = list[Math.max(0, list.length - n)] || null;
    } else { firstUnreadN = 0; firstUnreadNode = null; }
  } catch (e) { firstUnreadN = 0; firstUnreadNode = null; }
  let b = document.getElementById('unread-jump');
  if (!b) {
    b = el('button', 'unread-jump', '');
    b.id = 'unread-jump';
    b.type = 'button';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const t = unreadJumpTarget();
      if (!t) { toast('مفيش رسايل غير مقروءة'); return; }
      try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { t.scrollIntoView(); }
      t.classList.add('hit-now');
      setTimeout(() => t.classList.remove('hit-now'), 1600);
      b.hidden = true;
    });
    const host = document.getElementById('screen-chat');
    if (host) host.appendChild(b);
  }
  if (!b) return;
  b.textContent = firstUnreadN ? (firstUnreadN > 99 ? '99+' : String(firstUnreadN)) + ' غير مقروءة ↑' : '';
  b.hidden = !firstUnreadN;
  try { syncUnreadJumpOffset(); } catch (e) {}
}
window.__paintUnreadJump = paintUnreadJump;

$('#unpin-btn').addEventListener('click', async () => {
  if (!activeChat) return;
  await setDoc(doc(db, 'chats', activeChat.id), { pinnedMessage: null }, { merge: true });
  toast('اتشال التثبيت');
});

$('#chat-more-btn').addEventListener('click', async () => {
  if (!activeChat) return;
  const { id } = activeChat;
  const snap = await getDoc(doc(db, 'chats', id));
  const c = snap.exists() ? snap.data() : {};
  const muted = !!(c.muted || {})[me.uid];
  const archived = !!(c.archived || {})[me.uid];
  const pinned = !!(c.pinned || {})[me.uid];
  const channel = !!c.channel;
  const subbed = !((c.unsubscribed || {})[me.uid]);
  const ownerNow = c.owner === me.uid;
  openModal('خيارات المحادثة', `
    <button class="btn ghost" id="opt-pin-msg" type="button">ثبّت آخر رسالة فوق</button>
    <button class="btn ghost" id="opt-mute" type="button" style="margin-top:8px">${muted ? 'شيل الكتم' : 'اكتم المحادثة'}</button>
    <button class="btn ghost" id="opt-hide-pres" type="button" style="margin-top:8px">${((c.presenceHidden || {})[me.uid]) ? 'إظهار آخر ظهوري هنا' : 'إخفاء آخر ظهوري في المحادثة'}</button>
    <button class="btn ghost" id="opt-archive" type="button" style="margin-top:8px">${archived ? 'رجّعها من الأرشيف' : 'أرشفة المحادثة'}</button>
    <button class="btn ghost" id="opt-pin-chat" type="button" style="margin-top:8px">${pinned ? 'شيلها من فوق القايمة' : 'خلّي المحادثة فوق القايمة'}</button>
    <button class="btn ghost" id="opt-vanish" type="button" style="margin-top:8px">رسايل بتتمسح لوحدها: ${(() => { const vo = (c.vanish || {}); const v = Number(vo.seconds || 0); const _noSet = !('seconds' in vo) && vo.inherit !== true; if (_noSet || vo.inherit === true) { const dv2 = defVanishSec(); return dv2 ? ('الافتراضي: ' + vanishLabel(dv2)) : 'متتمسحش'; } if (v > 0) return vanishLabel(v); return 'متتمسحش'; })()}</button>
    <button class="btn ghost" id="opt-stickers" type="button" style="margin-top:8px">حزم ستيكرات</button>
    <button class="btn ghost" id="opt-activity" type="button" style="margin-top:8px">إحصاءات المحادثة</button>
    <button class="btn ghost" id="opt-tasks" type="button" style="margin-top:8px">مهام من المحادثة</button>
    <button class="btn ghost" id="opt-select" type="button" style="margin-top:8px">تحديد رسايل</button>
    <button class="btn ghost" id="opt-sub" type="button" style="margin-top:8px" ${channel && !ownerNow ? '' : 'hidden'}>${subbed ? 'إلغاء الاشتراك' : 'اشترك في القناة'}</button>
    <button class="btn ghost" id="opt-sched" type="button" style="margin-top:8px">جدولة رسالة</button>
    <button class="btn ghost" id="opt-poll" type="button" style="margin-top:8px">استفتاء جديد</button>
    <button class="btn ghost" id="opt-summary" type="button" style="margin-top:8px">ملخص المحادثة</button>
    <button class="btn ghost" id="opt-quick" type="button" style="margin-top:8px">الردود السريعة (${quickReplies().length})</button>
    <button class="btn ghost" id="opt-focus" type="button" style="margin-top:8px">${focusReadOn() ? 'إطفاء وضع القراءة المركّز' : 'وضع القراءة المركّز'}</button>
    <button class="btn ghost" id="opt-wall" type="button" style="margin-top:8px">خلفية المحادثة</button>
    ${(activeChat && activeChat.isGroup && !activeChat.isChannel && groupIsAdmin(activeChat.admins)) ? `<button class="btn ghost" id="opt-readonly" type="button" style="margin-top:8px">${activeChat.readOnly ? 'إلغاء وضع القراءة فقط' : 'وضع القراءة فقط'}</button>` : ''}
    <button class="btn ghost" id="opt-board" type="button" style="margin-top:8px">لوحة الإعلانات</button>
    <button class="btn ghost" id="opt-silent" type="button" style="margin-top:8px">${silentSend(id) ? 'الإرسال العادي (بإشعار)' : 'إرسال من غير إشعار'}</button>
    <button class="btn ghost" id="opt-calllog" type="button" style="margin-top:8px">سجل المكالمات</button>
    <button class="btn ghost" id="opt-chatlock" type="button" style="margin-top:8px">${chatPin(id) ? 'شيل القفل السري' : 'اقفل المحادثة برقم سري'}</button>
    <button class="btn ghost" id="opt-export" type="button" style="margin-top:8px">تصدير المحادثة</button>
    <button class="btn ghost" id="opt-tag" type="button" style="margin-top:8px">التصنيف: ${tagLabel(((c.tag || {})[me.uid]) || '')}</button>
    <button class="btn ghost" id="opt-tone" type="button" style="margin-top:8px">نغمة المحادثة: ${TONE_LABELS[chatTone(id)] || TONE_LABELS.default}</button>
    ${(channel && (c.owner === me.uid || (Array.isArray(c.admins) && c.admins.indexOf(me.uid) >= 0))) ? `<button class="btn ghost" id="opt-announce" type="button" style="margin-top:8px">${c.announceOnly ? 'إلغاء «قناة إعلان فقط»' : 'قناة إعلان فقط (الكتابة للمشرفين)'}</button>` : ''}
    <button class="btn ghost" id="opt-block" type="button" style="margin-top:8px;color:#fca5a5">${(activeChat && blockEntry(activeChat.peerUid)) ? 'فك الحظر' : 'حظر المستخدم'}</button>
  `, 'تمام', async () => { closeModal(); });
  const _annBtn2 = document.getElementById('opt-announce');
  if (_annBtn2) _annBtn2.addEventListener('click', async () => {
    const next = !c.announceOnly;
    try {
      await updateDoc(doc(db, 'chats', id), { announceOnly: next });
      toast(next ? 'القناة بقت إعلان فقط — الكتابة للمشرفين' : 'القناة بقت مفتوحة للكتابة');
      closeModal();
    } catch (e) { toast('التغيير ماحصلش — لصاحب القناة أو المشرفين بس'); }
  });
  $('#opt-pin-msg').addEventListener('click', async () => {
    closeModal();
    const msgs = lastMessagesSnap ? lastMessagesSnap.docs.filter((d) => !d.data().deleted) : [];
    const last = msgs[msgs.length - 1];
    if (!last) return toast('مفيش رسالة تتثبت');
    await setDoc(doc(db, 'chats', id), { pinnedMessage: { id: last.id, text: last.data().text || 'رسالة', by: me.uid } }, { merge: true });
    toast('اتثبتت فوق');
  });
  $('#opt-mute').addEventListener('click', () => {
    closeModal();
    if (muted) {
      setDoc(doc(db, 'chats', id), { muted: { [me.uid]: false }, mutedUntil: { [me.uid]: 0 } }, { merge: true })
        .then(() => { toast('اتفك الكتم'); renderChats(); });
      return;
    }
    setTimeout(() => openModal('اكتم المحادثة',
      '<p class="muted small">اختار المدة. الكتم بيمنع الإشعارات بس — الرسايل بتوصل عادي.</p>' +
      '<button class="btn ghost mute-pick" data-ms="3600000" type="button" style="margin-top:8px">ساعة</button>' +
      '<button class="btn ghost mute-pick" data-ms="28800000" type="button" style="margin-top:8px">٨ ساعات</button>' +
      '<button class="btn ghost mute-pick" data-ms="604800000" type="button" style="margin-top:8px">أسبوع</button>' +
      '<button class="btn ghost mute-pick" data-ms="0" type="button" style="margin-top:8px">لحد ما أفكها</button>',
      'إلغاء', () => closeModal()), 60);
    setTimeout(() => {
      document.querySelectorAll('.mute-pick').forEach((b) => {
        b.addEventListener('click', async () => {
          const ms = Number(b.dataset.ms) || 0;
          closeModal();
          await setDoc(doc(db, 'chats', id), {
            muted: { [me.uid]: true },
            mutedUntil: { [me.uid]: ms ? Date.now() + ms : 0 },
          }, { merge: true });
          toast(ms ? 'اتكتمت لحد ' + new Date(Date.now() + ms).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : 'اتكتمت');
          renderChats();
        });
      });
    }, 120);
  });
  $('#opt-archive').addEventListener('click', async () => {
    closeModal();
    await setDoc(doc(db, 'chats', id), { archived: { [me.uid]: !archived }, archivedManual: { [me.uid]: Date.now() } }, { merge: true });
    toast(archived ? 'رجعت للقائمة' : 'اتأرشفت');
    show('#screen-home');
    renderChats();
  });
  $('#opt-pin-chat').addEventListener('click', async () => {
    closeModal();
    await setDoc(doc(db, 'chats', id), { pinned: { [me.uid]: !pinned } }, { merge: true });
    toast(pinned ? 'شيلنا التثبيت' : 'اتثبتت فوق القائمة');
    renderChats();
  });
  $('#opt-quick').addEventListener('click', () => { closeModal(); openQuickReplies(); });
  $('#opt-wall').addEventListener('click', () => { closeModal(); openWallpaperPicker(id); });
  const orb = document.getElementById('opt-readonly');
  if (orb) orb.addEventListener('click', async () => {
    const next = !(activeChat && activeChat.readOnly);
    closeModal();
    try {
      await updateDoc(doc(db, 'chats', activeChat.id), { readOnly: next });
      if (activeChat) activeChat.readOnly = next;
      applyChannelMode();
      toast(next ? 'المجموعة بقت للقراءة بس — الأدمنز بس يكتبوا' : 'الكتابة رجعت لكل الأعضاء');
    } catch (e) { toast('ماحصلش — حاول تاني'); }
  });
  const ob = document.getElementById('opt-board');
  if (ob) ob.addEventListener('click', () => { closeModal(); openBoard((activeChat && activeChat.id) || id); });
  $('#opt-focus').addEventListener('click', () => {
    closeModal();
    const on = !focusReadOn();
    try { localStorage.setItem('focusRead', on ? '1' : '0'); } catch (e) {}
    applyFocusRead();
    toast(on ? 'وضع القراءة المركّز اتفعّل' : 'اتقفل');
  });
  $('#opt-hide-pres').addEventListener('click', async () => {
    closeModal();
    const now = !((c.presenceHidden || {})[me.uid]);
    await setDoc(doc(db, 'chats', id), { presenceHidden: { [me.uid]: now } }, { merge: true });
    toast(now ? 'آخر ظهورك مخفي في المحادثة دي' : 'آخر ظهورك رجع يبان');
    renderChats();
  });
  $('#opt-vanish').addEventListener('click', async () => {
    closeModal();
    const cur = Number((c.vanish || {}).seconds || 0);   // 0 = مفيش إعداد للمحادثة · -1 = مقفول صراحة
    const dv = defVanishSec();
    /* النافذة بتعرض القيمة الفعلية: الافتراضي لو مفيش إعداد للمحادثة */
    openModal('الرسايل اللي بتتمسح لوحدها', `
      <label class="field"><span>الرسايل الجديدة تتمسح بعد قد إيه؟</span>
        <select id="vanish-sel" style="width:100%;box-sizing:border-box;padding:10px;border-radius:12px;background:#0b1220;color:#e6eefc;border:1px solid #22304a">
          ${dv ? '<option value="def">الافتراضي: ' + vanishLabel(dv) + '</option>' : ''}
          <option value="0">متتمسحش في المحادثة دي</option>
          <option value="60">دقيقة</option>
          <option value="3600">ساعة</option>
          <option value="86400">24 ساعة</option>
        </select></label>
      <p class="muted small">ده بيخص المحادثة دي لوحدها.<br>الرسايل القديمة زي ما هي.${dv ? '<br>الافتراضي على جهازك: ' + vanishLabel(dv) + '.' : ''}</p>`, 'احفظ', async () => {
      const sel = $('#vanish-sel');
      const raw = sel ? String(sel.value) : '0';
      const inherit = raw === 'def';
      const sec = inherit ? 0 : (raw === '0' ? 0 : Number(raw));
      await setDoc(doc(db, 'chats', id), { vanish: { seconds: sec, inherit: inherit } }, { merge: true });
      vanishSec = inherit ? (dv || 0) : (sec > 0 ? sec : 0);
      toast(inherit ? (dv ? ('رجع للافتراضي: ' + vanishLabel(dv)) : 'الرسايل مش هتتمسح')
        : (sec > 0 ? ('الرسايل الجديدة هتتمسح بعد ' + vanishLabel(sec)) : 'الرسايل مش هتتمسح في المحادثة دي'));
    });
    const sel = $('#vanish-sel');
    if (sel) sel.value = ((!(c.vanish && 'seconds' in c.vanish)) || (c.vanish && c.vanish.inherit === true)) ? 'def' : (cur > 0 ? String(cur) : '0');
  });
  const _os = document.getElementById('opt-stickers');
  if (_os) _os.addEventListener('click', () => { closeModal(); setTimeout(() => { try { openStickerPacks(); } catch (e) {} }, 200); });
  const _oa = document.getElementById('opt-activity');
  if (_oa) _oa.addEventListener('click', () => { closeModal(); setTimeout(() => { try { openGroupActivity(); } catch (e) {} }, 200); });
  const _ot = document.getElementById('opt-tasks');
  if (_ot) _ot.addEventListener('click', () => { closeModal(); setTimeout(() => { try { openTasksFromChat(); } catch (e) {} }, 200); });
  $('#opt-tone').addEventListener('click', () => {
    closeModal();
    openModal('نغمة المحادثة', `
      <p class="muted small">اختار نغمة تسمعها لما تيجي رسالة في المحادثة دي. دوس على النغمة تسمعها.</p>
      ${Object.keys(TONE_LABELS).map((k) => `<button class="btn ghost tone-pick" data-t="${k}" type="button" style="margin-top:8px">${TONE_LABELS[k]}${chatTone(id) === k ? ' ✓' : ''}</button>`).join('')}
    `, 'إغلاق', () => closeModal());
    setTimeout(() => {
      document.querySelectorAll('.tone-pick').forEach((b) => {
        b.addEventListener('click', () => {
          const v = b.getAttribute('data-t');
          setChatTone(id, v);
          setDoc(doc(db, 'chats', id), { tones: { [me.uid]: v } }, { merge: true }).catch(() => {});
          playChatTone(id);
          closeModal();
          toast('نغمة المحادثة: ' + TONE_LABELS[v]);
        });
      });
    }, 60);
  });
  $('#opt-tag').addEventListener('click', () => {
    closeModal();
    const cur = ((c.tag || {})[me.uid]) || '';
    openModal('تصنيف المحادثة', `
      <label class="field"><span>تحت أي تاب تظهر؟</span>
        <select id="tag-sel" style="width:100%">
          <option value="">من غير تصنيف</option>
          <option value="work">عمل</option>
          <option value="personal">شخصي</option>
        </select></label>
      <p class="muted small">التصنيف عندك إنت بس، الطرف التاني مش بيشوفه.</p>`, 'احفظ', async () => {
      const v = ($('#tag-sel') && $('#tag-sel').value) || '';
      await setDoc(doc(db, 'chats', id), { tag: { [me.uid]: v } }, { merge: true });
      closeModal();
      toast(v ? 'اتحطت في تاب ' + tagLabel(v) : 'اتشال التصنيف');
      renderChats();
    });
    const sel = $('#tag-sel'); if (sel) sel.value = cur;
  });
  $('#opt-export').addEventListener('click', () => {
    closeModal();
    exportChat();
  });
  $('#opt-chatlock').addEventListener('click', async () => {
    closeModal();
    if (chatPin(id)) {
      try { localStorage.removeItem('lock:' + id); } catch (e) {}
      chatUnlocked.delete(id);
      toast('اتشال القفل');
      return;
    }
    openModal('رقم سري للمحادثة', `
      <label class="field"><span>الرقم السري (4 أرقام)</span>
        <input id="new-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>
      <p class="muted small">هيتطلب الرقم ده كل مرة تفتح المحادثة من الجهاز ده.</p>`, 'احفظ', async () => {
      const v = ($('#new-pin') && $('#new-pin').value || '').trim();
      if (v.length < 4) { toast('4 أرقام على الأقل'); return; }
      try { localStorage.setItem('lock:' + id, pinHash(v)); } catch (e) {}
      chatUnlocked.add(id);
      closeModal();
      toast('اتقفلت — هيتطلب الرقم في المرة الجاية');
    });
  });
  $('#opt-select').addEventListener('click', () => {
    closeModal();
    setSelectMode(true);
  });
  $('#opt-sub').addEventListener('click', async () => {
    closeModal();
    const cc = (allChats || []).find((x) => x.id === id) || {};
    const subbedNow = !((cc.unsubscribed || {})[me.uid]);
    try {
      await setDoc(doc(db, 'chats', id), { unsubscribed: { [me.uid]: subbedNow } }, { merge: true });
      toast(subbedNow ? 'شيلت الاشتراك' : 'اشتركت');
      renderChats();
      window.__paintChannelsTab?.();
      applyChannelMode();
      const ps = document.getElementById('peer-state');
      if (ps && activeChat && activeChat.isChannel) ps.textContent = 'قناة · ' + channelSubs((allChats || []).find((x) => x.id === id) || {}) + ' مشترك';
    } catch (e) { toast('ماحصلش'); }
  });
  $('#opt-summary').addEventListener('click', () => { closeModal(); openChatSummary(); });
  $('#opt-silent').addEventListener('click', () => {
    const on = !silentSend(id);
    setSilentSend(id, on);
    closeModal();
    toast(on ? 'من هنا ورايح الرسايل بتوصل من غير إشعار' : 'رجعت الإشعارات عادي');
  });
  $('#opt-sched').addEventListener('click', () => { closeModal(); openScheduler(); });
  $('#opt-block').addEventListener('click', () => {
    const peer = activeChat && activeChat.peerUid;
    if (!peer) return toast('الحظر للمحادثات الفردية بس');
    closeModal();
    if (blockEntry(peer)) {
      clearBlock(peer).then(() => { toast('اتفك الحظر'); paintBlockBar(); lockComposerForBlock(); try { resetMessageCache(); rerenderMessages(); } catch (e) {} });
      return;
    }
    const opts = [['ساعة', 3600000], ['٨ ساعات', 8 * 3600000], ['يوم', 86400000], ['أسبوع', 7 * 86400000], ['نهائي', 0]];
    openModal('حظر ' + (activeChat.label || 'المستخدم'),
      '<p class="muted small" style="margin-top:0">رسايله مش هتظهرلك ومش هيقدر يبعتلك. تقدر تفك الحظر في أي وقت.</p>' +
      opts.map((o, i) => '<button class="btn ghost" type="button" data-ms="' + o[1] + '" style="margin-top:8px;width:100%">' + o[0] + '</button>').join(''),
      'إلغاء', () => closeModal());
    document.querySelectorAll('#modal-body [data-ms]').forEach((b) => {
      b.addEventListener('click', async () => {
        const ms = Number(b.getAttribute('data-ms'));
        try {
          await setBlock(peer, ms);
          closeModal();
          toast(ms ? ('اتحظر ' + b.textContent) : 'اتحظر نهائي');
          paintBlockBar(); lockComposerForBlock();
          /* الكاش بيرجّع نفس العناصر، فلازم يتفضى عشان رسايل المحظور تختفي فعلًا */
          try { resetMessageCache(); rerenderMessages(); } catch (e) {}
          try { renderChats(); } catch (e) {}
        } catch (e) { toast('الحظر ماحصلش'); }
      });
    });
  });
  $('#opt-poll').addEventListener('click', () => {
    closeModal();
    openModal('استفتاء جديد',
      '<label class="field"><span>السؤال</span><input id="poll-q" type="text" maxlength="140" placeholder="اكتب السؤال"></label>' +
      '<label class="field"><span>اختيار ١</span><input id="poll-o1" type="text" maxlength="80"></label>' +
      '<label class="field"><span>اختيار ٢</span><input id="poll-o2" type="text" maxlength="80"></label>' +
      '<label class="field"><span>اختيار ٣ (اختياري)</span><input id="poll-o3" type="text" maxlength="80"></label>' +
      '<label class="field"><span>اختيار ٤ (اختياري)</span><input id="poll-o4" type="text" maxlength="80"></label>',
      'ابعت الاستفتاء', async () => {
        const q = ((document.getElementById('poll-q') || {}).value || '').trim();
        const opts = ['poll-o1', 'poll-o2', 'poll-o3', 'poll-o4']
          .map((id) => ((document.getElementById(id) || {}).value || '').trim())
          .filter(Boolean)
          .map((t) => ({ t, votes: [] }));
        if (!q) return toast('اكتب السؤال');
        if (opts.length < 2) return toast('محتاج اختيارين على الأقل');
        closeModal();
        try {
          await addDoc(collection(db, 'chats', id, 'messages'), {
            from: me.uid, type: 'poll', text: q, poll: { q, opts }, ts: serverTimestamp(),
          });
          await touchChat(id, activeChat && activeChat.peerUid, { lastMessage: '📊 ' + q.slice(0, 60), unread: (activeChat && activeChat.peerUid) ? { [activeChat.peerUid]: increment(1) } : {} });
          toast('الاستفتاء اتبعت');
        } catch (e) { toast('الاستفتاء مابعتش'); }
      });
  });
  $('#opt-calllog').addEventListener('click', () => {
    closeModal();
    const peer = activeChat ? activeChat.peerUid : null;
    const all = (myProfile && Array.isArray(myProfile.callLog)) ? myProfile.callLog.slice() : [];
    const rows = all.filter((x) => x.peer === peer).sort((a, b) => b.at - a.at).slice(0, 30);
    openModal('سجل المكالمات', rows.length ? rows.map((x) => {
      const d = new Date(x.at);
      const when = d.toLocaleDateString('en-GB') + ' — ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      const kind = x.kind === 'video' ? 'فيديو' : 'صوت';
      const res = x.connected ? ('مكالمة ' + kind + ' · ' + Math.floor(x.dur / 60) + ':' + String(x.dur % 60).padStart(2, '0')) : ('مكالمة ' + kind + ' فايتة');
      return '<div class="saved-row"><span class="muted small">' + when + '</span><span>' + res + '</span></div>';
    }).join('') : '<p class="muted small">مفيش مكالمات مع الشخص ده لسه.</p>', 'تمام', async () => { closeModal(); });
  });
});

if ($('#home-calllog')) $('#home-calllog').addEventListener('click', () => {
  closeSheets();
  const all = (myProfile && Array.isArray(myProfile.callLog)) ? myProfile.callLog.slice() : [];
  const rows = all.filter((x) => x.peer).sort((a, b) => b.at - a.at).slice(0, 40);
  openModal('سجل المكالمات', rows.length ? rows.map((x) => {
    const d = new Date(x.at);
    const when = d.toLocaleDateString('en-GB') + ' — ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const kind = x.kind === 'video' ? 'فيديو' : 'صوت';
    const res = x.connected ? ('مكالمة ' + kind + ' · ' + Math.floor(x.dur / 60) + ':' + String(x.dur % 60).padStart(2, '0')) : ('مكالمة ' + kind + ' فايتة');
    return '<div class="saved-row"><span class="muted small">' + esc(when) + '</span><span>' + esc(res) + '</span></div>';
  }).join('') : '<p class="muted small">مفيش مكالمات لسه.</p>', 'تمام', async () => { closeModal(); });
});

$('#archive-btn').addEventListener('click', () => {
  archivedView = !archivedView;
  toast(archivedView ? 'بتشوف الأرشيف' : 'رجعت للمحادثات');
  renderChats();
});

function openSavedModal() {

  const list = (myProfile && myProfile.starred) || [];
  if (!list.length) {
    openModal('المحفوظات', '<p class="muted small">مفيش رسايل محفوظة لسه — دوس على أي رسالة واختار «نجمة لحفظها».</p>', 'تمام', async () => { closeModal(); });
    return;
  }
  const rowsHtml = (arr) => arr.length
    ? arr.map((s) => `<div class="saved-row"><span>${esc(s.text || '')}</span></div>`).join('')
    : '<p class="muted small">مفيش نتايج للبحث ده.</p>';
  openModal('المحفوظات',
    '<label class="field"><span>دوّر في المحفوظات</span><input id="saved-search" placeholder="كلمة من الرسالة"></label>' +
    '<div id="saved-list">' + rowsHtml(list) + '</div>' +
    '<p class="muted small" id="saved-q" style="display:none"></p>' +
    '<p class="muted small" id="saved-empty" style="display:none">مفيش نتايج للبحث ده.</p>' +
    '<p class="muted small" id="saved-count">' + list.length + ' رسالة محفوظة</p>',
    'تمام', async () => { closeModal(); });
  const inp = document.getElementById('saved-search');
  if (inp) inp.addEventListener('input', () => {
    const q = String(inp.value || '').trim().toLowerCase();
    /* الفلترة بإخفاء الصفوف مش بإعادة بناء القايمة — إعادة البناء كانت بتتجاهل في المودال */
    let shown = 0;
    document.querySelectorAll('#saved-list .saved-row').forEach((r) => {
      const hit = !q || String(r.innerText || '').toLowerCase().indexOf(q) >= 0;
      r.style.display = hit ? '' : 'none';
      if (hit) shown++;
    });
    const cnt = document.getElementById('saved-count');
    if (cnt) cnt.textContent = shown + ' من ' + list.length + ' رسالة';
    const em = document.getElementById('saved-empty');
    if (em) em.style.display = shown ? 'none' : 'block';
    const qEl = document.getElementById('saved-q');
    if (qEl) { qEl.style.display = q ? 'block' : 'none'; qEl.textContent = q ? ('بتدوّر على: ' + q) : ''; }
  });
}
/* الزر الأصلي بيتبدّل بنسخة في الواجهة، فالليسنر المباشر كان بيضيع — التفويض بيغطي النسختين */
document.addEventListener('click', (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest('#saved-btn, #drawer-saved-btn') : null;
  if (!t) return;
  try { openSavedModal(); } catch (e) {}
}, true);

/* share my location as a message */
async function sendLocation(lat, lon) {
  if (!activeChat) return;
  const { id, peerUid } = activeChat;
  const payload = { from: me.uid, type: 'location', lat, lon, ts: serverTimestamp() };
  if (vanishSec) payload.expiresAt = Date.now() + vanishSec * 1000;
  rememberContact(peerUid);
  const locRef = await addDoc(collection(db, 'chats', id, 'messages'), payload);
  await touchChat(id, peerUid, { lastMessage: '📍 موقع', hasMedia: true, unread: { [peerUid]: increment(1) } });
  notifyMessage(id, locRef.id);
  toast('اتبعت الموقع');
}
window.__sendLocation = sendLocation;

$('#loc-btn').addEventListener('click', () => {
  if (!activeChat) return;
  if (!navigator.geolocation) return toast('الجهاز مش بيدعم تحديد الموقع');
  toast('بجيب موقعك…');
  navigator.geolocation.getCurrentPosition(
    (pos) => { sendLocation(pos.coords.latitude, pos.coords.longitude).catch(() => toast('الموقع مابعتش')); },
    () => toast('محتاج إذن الموقع من إعدادات التطبيق'),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

/* voice messages: hold the mic to record, tap again to send */
/* وضع ووكي توكي: اضغط واتكلم، سيب تبعتها — نفس مسار التسجيل والإرسال، من غير خطوة تأكيد */
function walkieMode() { try { return localStorage.getItem('dcWalkie') === '1'; } catch (e) { return false; } }
function toggleWalkie() {
  const on = !walkieMode();
  try { localStorage.setItem('dcWalkie', on ? '1' : '0'); } catch (e) {}
  /* الزر اللي المستخدم شايفه فعلًا في الكومبوزر هو #mic-hold-btn — المؤشر لازم يبان عليه */
  ['mic-btn', 'mic-hold-btn'].forEach((id) => { const b = document.getElementById(id); if (b) b.classList.toggle('walkie', on); });
  toast(on ? 'ووكي توكي شغال — اضغط واتكلم وسيب تبعتها' : 'ووكي توكي اتقفل');
}
window.__dcWalkie = () => walkieMode();
$('#mic-btn').addEventListener('click', async (ev) => {
  if (!activeChat) return;
  /* في وضع ووكي توكي الضغط والسيب هما اللي بيشغّلوا التسجيل — الكليك العادي بيتجاهل */
  const self = ev && ev.currentTarget;
  if (walkieMode() && !(self && self.__dcW)) return;
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = async () => {
      $('#mic-btn').classList.remove('recording');
      stream.getTracks().forEach((t) => t.stop());
      // the final dataavailable lands just after stop; without this wait the blob is empty
      await new Promise((r) => setTimeout(r, 200));
      const blob = new Blob(recChunks, { type: 'audio/webm' });
      console.log('voice blob', blob.size);
      if (blob.size < 200) return toast('التسجيل قصير أوي');
      await sendVoice(blob);
    };
    recStart = Date.now();
    recorder.start(250);
    $('#mic-btn').classList.add('recording');
    toast('بيسجل… دوس تاني علشان تبعتها');
  } catch (e) {
    toast('محتاج إذن المايك');
  }
});
(function wireWalkie() {
  const b = document.getElementById('mic-btn');
  if (!b) return;
  const fire = () => { b.__dcW = true; try { b.click(); } finally { b.__dcW = false; } };
  const start = () => {
    if (!walkieMode() || !activeChat) return;
    if (recorder && recorder.state === 'recording') return;
    fire();
  };
  const stop = () => {
    if (!walkieMode()) return;
    if (recorder && recorder.state === 'recording') fire();
  };
  b.addEventListener('pointerdown', (ev) => { if (!walkieMode()) return; ev.preventDefault(); start(); });
  b.addEventListener('pointerup', (ev) => { if (!walkieMode()) return; ev.preventDefault(); stop(); });
  b.addEventListener('pointercancel', () => stop());
  b.addEventListener('pointerleave', () => stop());
  if (walkieMode()) b.classList.add('walkie');
  const vis = document.getElementById('mic-hold-btn');
  if (vis && walkieMode()) vis.classList.add('walkie');
})();


/* One push per recipient, sent by the sender's own client. The worker verifies the ID token,
   looks the recipient's FCM token up on their private document, and talks to FCM. */
/* One push per message, sent by the sender's own client. The request names no recipient and
   carries no text: the server checks the ID token, reads the message and its chat, and tells
   the other members itself. */
/* «عدم الإزعاج»: a window of the day when nothing buzzes. Messages still arrive; only the push is held. */
window.__dcInDnd = (t) => { try { return !!inDndWindow(t ? new Date(t) : new Date()); } catch (e) { return 'ERR'; } };
function inDndWindow(now) {
  const d = (myProfile && myProfile.dnd) || null;
  if (!d || !d.on || !d.from || !d.to) return false;
  const mins = (t) => { const p = String(t).split(':'); return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0); };
  const cur = (now || new Date());
  const at = cur.getHours() * 60 + cur.getMinutes();
  const a = mins(d.from), b = mins(d.to);
  return a === b ? false : (a < b ? (at >= a && at < b) : (at >= a || at < b));
}

/* نفس قرار الإشعار بالظبط، مكشوف للقياس: بيقول هيتبعت إشعار ولا لأ */
function shouldNotify(chatId) {
  try { if (inDndWindow()) return false; } catch (e) {}
  try { if (ux && ux.muteAll) return false; } catch (e) {}
  try { if (DCget('dcChatCfg:' + chatId, {}).mute === true) return false; } catch (e) {}
  return true;
}
window.__dcShouldNotify = shouldNotify;
window.__dcCheckReminder = () => { try { checkDailyReminder(); return true; } catch (e) { return false; } };

async function notifyMessage(chatId, msgId) {
  try { window.__dcNotifyCount = (window.__dcNotifyCount || 0) + 1; } catch (e) {}
  try {
    const u = auth.currentUser;
    if (!u || !chatId || !msgId) return;
    if (!shouldNotify(chatId)) return;   // كتم المحادثة / كتم الكل / ساعات الهدوء
    const idToken = await u.getIdToken();
    fetch(PUSH_WORKER_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, chatId, msgId }),
    }).catch(() => {});
  } catch (e) { console.warn('push', String(e)); }
}
window.__notifyMessage = notifyMessage;

async function sendVoice(blob) {
  const { id, peerUid } = activeChat;
  try {
    // Voice notes travel inside the message itself: no Drive, no sign-in, nothing to leak.
    // Firestore caps a document at 1 MiB, so a long recording is refused instead of failing late.
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('read-failed'));
      r.readAsDataURL(blob);
    });
    if (dataUrl.length > 1000000) { toast('التسجيل أطول من المسموح (٦ دقايق) — خليه أقصر'); return; }
    const secs = Math.max(1, Math.round(recSpokenMs / 1000));
    rememberContact(peerUid);
    const msgRef = doc(collection(db, 'chats', id, 'messages'));
    const payload = { from: me.uid, type: 'voice', audioId: msgRef.id, secs, text: 'رسالة صوتية', ts: serverTimestamp() };
    if (replyTo) payload.replyTo = { id: replyTo.id, text: replyTo.text, quote: replyTo.quote || '', from: replyTo.from };
    // The audio goes first. A message written without its audio is a text bubble that lies about
    // being a voice note, and messages cannot be deleted — so the payload must exist before the
    // message does. If the message write then fails, the payload is removed again.
    await setDoc(doc(db, 'voiceNotes', msgRef.id), {
      audio: dataUrl, from: me.uid, chatId: id, members: chatMembers(peerUid), ts: serverTimestamp(),
    });
    try {
      await setDoc(msgRef, payload);
    } catch (e) {
      await deleteDoc(doc(db, 'voiceNotes', msgRef.id)).catch(() => {});
      throw e;
    }
    await touchChat(id, peerUid, { lastMessage: '🎤 رسالة صوتية', hasMedia: true, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    replyTo = null; $('#reply-bar').hidden = true;
    toast('اتبعتت');
  } catch (e) {
    console.error('voice send', e);
    toast('الصوت مابعتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

/* drafts: keep what was typed when you leave the chat */
$('#msg-input').addEventListener('input', () => {
  if (!activeChat) return;
  try { localStorage.setItem('draft:' + activeChat.id, $('#msg-input').value); } catch (e) {}
});

/* ------------------------------------------------------------------ media hub */
let mediaItems = [];
let mediaSection = 'video';
let mediaAlbum = '';
let mediaQuery = '';
let favorites = new Set();

function classifyMessage(m) {
  const out = [];
  if (m.type === 'drive' && m.drive) {
    const mime = m.drive.mime || '';
    const kind = mime.startsWith('video') ? 'video' : mime.startsWith('image') ? 'image' : 'file';
    out.push({ key: 'f:' + (m.drive.id || m.ts), kind, name: m.drive.name || m.text || 'ملف', size: m.drive.size, drive: m.drive, at: m.ts, from: m.from });
  }
  const links = String(m.text || '').match(/https?:\/\/[^\s]+/g);
  if (links) links.forEach((u, i) => out.push({ key: 'l:' + (m.ts || '') + ':' + i, kind: 'link', name: u, url: u, at: m.ts, from: m.from }));
  return out;
}

async function loadFavorites() {
  try {
    const snap = await getDoc(doc(db, 'users', me.uid));
    favorites = new Set((snap.data() || {}).favorites || []);
  } catch (e) { favorites = new Set(); }
}

async function toggleFavorite(key) {
  if (favorites.has(key)) favorites.delete(key); else favorites.add(key);
  renderMedia();
  try { await saveProfile(me.uid, { favorites: [...favorites] }); } catch (e) { toast('المفضلة ماتحفظتش'); }
}

let mediaCursor = null;
async function loadMoreMedia() {
  if (!mediaCursor || !activeChat) return;
  const cid = activeChat.id;
  try {
    const snap = await getDocs(query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), endBefore(mediaCursor), limit(200)));
    mediaCursor = snap.docs.length ? snap.docs[snap.docs.length - 1] : null;
    snap.forEach((d) => { mediaItems = mediaItems.concat(classifyMessage(d.data())); });
    if (activeChat && activeChat.id === cid) renderMedia();
  } catch (e) { toast('مش قادر أجيب أكتر'); }
}
function renderMedia() {
  const box = $('#media-list');
  const empty = $('#media-empty');
  if (!box) return;
  box.innerHTML = '';
  const q = mediaQuery.trim().toLowerCase();
  const items0 = mediaItems.filter((it) => it.kind === mediaSection && (!q || String(it.name || '').toLowerCase().includes(q)));
  /* ألبومات ذكية: تقسيم الوسائط حسب الشهر بضغطة واحدة */
  const monthOf = (it) => {
    const ms = it.at && it.at.toMillis ? it.at.toMillis() : (it.at && it.at.seconds ? it.at.seconds * 1000 : (typeof it.at === 'number' ? it.at : 0));
    if (!ms) return 'بدون تاريخ';
    const d = new Date(ms);
    return d.getFullYear() + ' · ' + d.toLocaleString('ar-EG', { month: 'long' });
  };
  const albumCount = {};
  (mediaItems || []).forEach((it) => { const k = monthOf(it); albumCount[k] = (albumCount[k] || 0) + 1; });
  const albums = Object.keys(albumCount);
  if (albums.length) {
    const bar = el('div', 'media-albums');
    bar.style.cssText = 'display:flex;gap:6px;overflow-x:auto;padding:6px 0 8px';
    const mk = (label, key) => {
      const b = el('button', 'album-chip' + (mediaAlbum === key ? ' on' : ''), label);
      b.type = 'button';
      b.style.cssText = 'white-space:nowrap;border:1px solid ' + (mediaAlbum === key ? '#37b96b' : '#33507c') + ';background:' + (mediaAlbum === key ? '#173a28' : 'transparent') + ';color:#e7eef7;border-radius:14px;padding:5px 11px;font-size:12px';
      b.onclick = () => { mediaAlbum = (mediaAlbum === key ? '' : key); try { renderMedia(); } catch (e) {} };
      return b;
    };
    bar.appendChild(mk('كل الشهور', ''));
    albums.forEach((a) => bar.appendChild(mk(a + ' (' + albumCount[a] + ')', a)));
    box.appendChild(bar);
  }
  const items = mediaAlbum ? items0.filter((it) => monthOf(it) === mediaAlbum) : items0;
  empty.hidden = items.length > 0;
  if (mediaCursor) {
    const mb = el('button', 'btn ghost', 'حمّل أكتر');
    mb.type = 'button'; mb.id = 'media-more';
    mb.style.cssText = 'width:100%;margin-top:10px';
    mb.addEventListener('click', () => { mb.disabled = true; mb.textContent = 'بجيب…'; loadMoreMedia(); });
    box.appendChild(mb);
  }
  let _lastMonth = null;
  items.forEach((it) => {
    const _ms = it.at && it.at.toMillis ? it.at.toMillis() : (it.at && it.at.seconds ? it.at.seconds * 1000 : (typeof it.at === 'number' ? it.at : 0));
    const _d = _ms ? new Date(_ms) : null;
    const _lbl = _d && !isNaN(_d) ? (_d.getFullYear() + ' · ' + _d.toLocaleString('ar-EG', { month: 'long' })) : 'بدون تاريخ';
    if (_lbl !== _lastMonth) { _lastMonth = _lbl; box.appendChild(el('div', 'media-month', _lbl)); }
    const row = el('div', 'media-item');
    const thumb = el('div', 'media-thumb');
    thumb.appendChild(el('span', '', it.kind === 'link' ? 'LINK' : fileExt(it.name)));
    row.appendChild(thumb);
    const main = el('div', 'media-main');
    main.appendChild(el('div', 'media-name', it.name || ''));
    const bits = [];
    if (it.size) bits.push(fmtSize(it.size));
    if (it.at) bits.push(fmtTime(it.at));
    if (it.kind === 'link') bits.push('رابط');
    main.appendChild(el('div', 'media-sub', bits.join(' · ')));
    row.appendChild(main);
    const fav = el('button', 'fav-btn' + (favorites.has(it.key) ? ' on' : ''), favorites.has(it.key) ? '★' : '☆');
    fav.type = 'button';
    fav.title = 'ضيف للمفضلة';
    fav.onclick = () => toggleFavorite(it.key);
    row.appendChild(fav);
    row.addEventListener('click', (e) => {
      if (e.target === fav) return;
      if (it.kind === 'link') { window.open(it.url, '_blank', 'noopener'); return; }
      if (it.kind === 'file') driveDownload(it.drive, el('button', 'drive-btn', 'x'));
      else openDriveMedia(it.drive, el('button', 'drive-btn', 'x'));
    });
    box.appendChild(row);
  });
}

async function openMediaHub() {
  if (!activeChat) return;
  show('#screen-media');
  $('#media-peer').textContent = activeChat.label || '';
  $('#media-search').value = '';
  mediaQuery = '';
  mediaItems = [];
  renderMedia();
  await loadFavorites();
  try {
    const q = query(collection(db, 'chats', activeChat.id, 'messages'), orderBy('ts', 'desc'), limit(200));
    const snap = await getDocs(q);
    mediaCursor = snap.docs.length ? snap.docs[snap.docs.length - 1] : null;
    snap.forEach((d) => { mediaItems = mediaItems.concat(classifyMessage(d.data())); });
  } catch (e) { console.error('media hub', e); }
  renderMedia();
}

if ($('#media-btn')) $('#media-btn').addEventListener('click', openMediaHub);
if ($('#media-back')) $('#media-back').addEventListener('click', () => show('#screen-chat'));
if ($('#media-search')) $('#media-search').addEventListener('input', (e) => { mediaQuery = e.target.value; renderMedia(); });
if ($('#media-tabs')) $('#media-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('.media-tab');
  if (!b) return;
  mediaSection = b.dataset.sec;
  document.querySelectorAll('.media-tab').forEach((t) => t.classList.toggle('active', t === b));
  renderMedia();
});

/* ------------------------------------------------------------------ Drive */
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_MAX = 250 * 1024 * 1024;   // Drive handles this; the cap is ours, not Google's
let driveToken = null;
let driveTokenExp = 0;

const GIS_CLIENT_ID = '454402247171-9v8v1ueh6q0jmuefs8g0rom3o6vhl1g0.apps.googleusercontent.com';
let gisClient = null;

// Google Identity Services mints a Drive token for one scope, in a popup that hands the token
// back to this window. It does not depend on Firebase's popup resolver, which fails in some
// browsers (and is blocked outright in app webviews).
function gisDriveToken() {
  return new Promise((resolve, reject) => {
    const g = window.google && window.google.accounts && window.google.accounts.oauth2;
    if (!g) { reject(new Error('gis-not-loaded')); return; }
    if (!gisClient) {
      gisClient = g.initTokenClient({ client_id: GIS_CLIENT_ID, scope: DRIVE_SCOPE, callback: () => {} });
    }
    gisClient.callback = (resp) => {
      if (resp && resp.access_token) resolve(resp.access_token);
      else reject(new Error((resp && (resp.error || resp.error_description)) || 'no-token'));
    };
    gisClient.error_callback = (e) => reject(new Error((e && (e.type || e.message)) || 'gis-error'));
    gisClient.requestAccessToken({ prompt: '' });
  });
}

async function driveConnect() {
  if (driveToken && Date.now() < driveTokenExp) return driveToken;
  const token = await gisDriveToken();
  driveToken = token;
  driveTokenExp = Date.now() + 45 * 60 * 1000;
  return driveToken;
}

async function driveUpload(file, token) {
  const meta = { name: file.name || ('dchat-' + Date.now()), mimeType: file.type || 'application/octet-stream' };
  const boundary = 'dchat' + Math.random().toString(36).slice(2);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${meta.mimeType}\r\n\r\n`, file, `\r\n--${boundary}--`,
  ]);
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,mimeType', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!r.ok) throw new Error('upload-http-' + r.status);
  return r.json();
}

async function driveShare(fileId, email, token) {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'user', role: 'reader', emailAddress: email }),
  });
  return r.ok;
}

async function driveDownload(d, btn) {
  if (!d || !d.id) return;
  const label = btn.textContent;
  try {
    btn.disabled = true;
    btn.textContent = 'بننزّل…';
    const token = await driveConnect();
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(d.id)}?alt=media`, {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!r.ok) throw new Error('download-http-' + r.status);
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = d.name || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    console.error('drive download', e);
    toast('مش قادر تنزّل الملف ده. لو مش بتاعك، اطلب من اللي بعته يشاركه معاك على درايف.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function fmtSize(b) {
  const n = Number(b || 0);
  if (!n) return '';
  if (n < 1024) return n + ' بايت';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' كيلو';
  return (n / (1024 * 1024)).toFixed(1) + ' ميجا';
}

function fileExt(name) {
  const m = String(name || '').match(/\.([a-z0-9]{1,5})$/i);
  return m ? m[1].toUpperCase() : 'FILE';
}

async function openDriveMedia(d, btn) {
  const label = btn.textContent;
  try {
    btn.disabled = true;
    btn.textContent = 'بنفتح…';
    const token = await driveConnect();
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(d.id)}?alt=media`, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('http-' + r.status);
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const isVideo = (d.mime || blob.type || '').startsWith('video');
    openMediaViewer(url, isVideo ? 'video' : 'image', d.name || '');
  } catch (e) {
    console.error('drive media', e);
    toast('مش قادر أفتح الملف ده. لو مش بتاعك، اطلب من اللي بعته يشاركه معاك.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/* files travel inside the message, like voice notes: no Drive, no sign-in, nothing to authorise */
const INLINE_MAX = 700000; // base64 characters, safely under Firestore's 1 MiB document limit
function readAsDataUrl(f) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result || ''));
    r.onerror = () => rej(new Error('read-failed'));
    r.readAsDataURL(f);
  });
}
async function shrinkImage(f) {
  const url = await readAsDataUrl(f);
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('image-failed')); i.src = url; });
  const long = Math.max(img.width, img.height) || 1;
  const scale = Math.min(1, 900 / long);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  /* the file keeps its own format when it can: a PNG stays a PNG instead of being renamed JPEG */
  const source = String(f.type || '').toLowerCase();
  if (source === 'image/png') {
    const png = c.toDataURL('image/png');
    if (png.length <= INLINE_MAX) return { data: png, mime: 'image/png' };
  }
  let q = dchatImageQuality(), out = c.toDataURL('image/jpeg', q);
  while (out.length > INLINE_MAX && q > 0.3) { q -= 0.12; out = c.toDataURL('image/jpeg', q); }
  return { data: out, mime: 'image/jpeg' };
}
/* video speed: the same four rates on every clip, right under the player */
function attachVideoSpeed(v) {
  if (!v || v.dataset.speedWired) return;
  v.dataset.speedWired = '1';
  const row = el('div', 'vspd');
  const rates = [0.5, 1, 1.5, 2];
  let saved = 1;
  try { saved = Number(localStorage.getItem('vspd:last') || '1') || 1; } catch (e) {}
  if (rates.indexOf(saved) < 0) saved = 1;
  try { v.playbackRate = saved; } catch (e) {}
  rates.forEach((r) => {
    const b = el('button', 'vspd-btn' + (r === saved ? ' on' : ''), (r === 1 ? '1×' : r + '×'));
    b.type = 'button';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      v.playbackRate = r;
      try { localStorage.setItem('vspd:last', String(r)); } catch (e) {}
      [...row.children].forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      toast('سرعة الفيديو ' + (r === 1 ? 'عادي' : r + '×'));
    });
    row.appendChild(b);
  });
  // the card is a flex row; put the player and its speed row in their own column so nothing overlaps
  const col = el('div', 'vid-col');
  v.parentNode.insertBefore(col, v);
  col.appendChild(v);
  col.appendChild(row);
  setTimeout(() => { try { row.scrollIntoView({ block: 'center' }); } catch (e) {} }, 80);
}
// A group album: one message, a grid of photos and clips.
function albumBubble(m) {
  const grid = el('div', 'album-grid');
  (m.album || []).slice(0, 9).forEach((it) => {
    const isVid = String(it.mime || '').startsWith('video');
    const tile = el('button', 'album-tile', '');
    tile.type = 'button';
    if (isVid) tile.appendChild(el('span', 'album-play', '▶'));
    tile.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      try {
        const snap = await getDoc(doc(db, 'fileNotes', it.fileId));
        const data = snap.exists() ? String(snap.data().data || '') : '';
        if (!data) return toast('الميديا مش موجودة');
        openMediaViewer(data, isVid ? 'video' : 'image', it.name || (isVid ? 'فيديو' : 'صورة'));
      } catch (e) { toast('مش قادر أفتحها'); }
    });
    grid.appendChild(tile);
    if (!isVid) {
      getDoc(doc(db, 'fileNotes', it.fileId)).then((snap) => {
        const data = snap.exists() ? String(snap.data().data || '') : '';
        if (!data) return;
        const img = el('img', ''); img.src = data; img.alt = it.name || '';
        tile.insertBefore(img, tile.firstChild);
      }).catch(() => {});
    }
  });
  return grid;
}

async function sendAlbum(files) {
  if (!files || !files.length || !activeChat) return;
  const { id, peerUid } = activeChat;
  const list = Array.from(files).slice(0, 6);
  const msgRef = doc(collection(db, 'chats', id, 'messages'));
  const items = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const isImg = String(f.type || '').startsWith('image/');
      let data = '', mime = f.type || 'application/octet-stream';
      if (isImg) { const small = await shrinkImage(f); data = small.data; mime = small.mime; }
      else { data = await readAsDataUrl(f); }
      if (data.length > INLINE_MAX) { toast('«' + f.name + '» كبير على الألبوم — اتخطى'); continue; }
      const fid = msgRef.id + '_' + i;
      await setDoc(doc(db, 'fileNotes', fid), {
        data, name: f.name, mime, size: Number(f.size || 0), from: me.uid, chatId: id, members: chatMembers(peerUid), ts: serverTimestamp(),
      });
      items.push({ fileId: fid, name: f.name, mime, size: Number(f.size || 0) });
    }
    if (!items.length) return toast('مفيش حاجة اتبعتت');
    await setDoc(msgRef, { from: me.uid, type: 'album', text: '', album: items, ts: serverTimestamp() });
    await touchChat(id, peerUid, { lastMessage: '🖼 ألبوم (' + items.length + ')', hasMedia: true, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    toast('الألبوم اتبعت (' + items.length + ')');
  } catch (e) {
    console.error('album', e);
    toast('الألبوم مابعتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

/* ---------------- ستيكر: صورة من الملفات أو الكاميرا، وكتابة عليها ---------------- */
let stkFile = null;
/* ---------------- مشاركة التطبيق مع الناس ---------------- */
async function shareApp() {
  const url = 'https://dracula-chat.web.app';
  const text = 'تعالى نكلم بعض على D CHAT — دردشة ومكالمات صوت وفيديو:\n' + url;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'D CHAT', text: 'تعالى نكلم بعض على D CHAT', url });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;   // قفل شيت المشاركة بنفسه
  }
  const ok = await copyText(text);
  if (ok) { toast('اتنسخ لينك التطبيق — ابعته لأي حد'); return; }
  openModal('شارك التطبيق', '<p class="muted small">انسخ اللينك ده وابعته:</p><div class="prof-row wide"><b dir="ltr">' + url + '</b></div>', 'إغلاق', () => closeModal());
}
window.__shareApp = shareApp;

/* ---------------- شاشة كاملة للصور والفيديو: تنزيل، تدوير، تعديل، سحب بين الصور، زوم ---------------- */
function openMediaViewer(src, kind, name, opts) {
  const gallery = (opts && Array.isArray(opts.list) && opts.list.length) ? opts.list.filter((x) => x && x.src) : null;
  let at = gallery ? Math.max(0, Math.min(gallery.length - 1, Number(opts.index) || 0)) : 0;
  const old = document.getElementById('media-viewer');
  if (old) old.remove();
  const ov = document.createElement('div');
  ov.id = 'media-viewer';
  ov.className = 'mv';
  const isVideoAt = (i) => !!(gallery && gallery[i] && gallery[i].kind === 'video');
  const srcAt = (i) => gallery ? (gallery[i].src || '') : src;
  const nameAt = (i) => gallery ? (gallery[i].name || '') : (name || (kind === 'video' ? 'فيديو' : 'صورة'));
  const videoNow = () => (gallery ? isVideoAt(at) : kind === 'video');
  ov.innerHTML = '<div class="mv-top"><button class="mv-x" type="button" aria-label="إغلاق">✕</button>' +
    '<span class="mv-name"></span><span class="mv-count" dir="ltr"></span></div>' +
    '<div class="mv-body"></div>' +
    '<div class="mv-bar">' +
      '<button class="mv-b" data-a="rot" type="button">تدوير</button>' +
      '<button class="mv-b" data-a="edit" type="button">تعديل</button>' +
      '<button class="mv-b" data-a="flip" type="button">قلب</button>' +
      '<button class="mv-b" data-a="crop" type="button">قص مربّع</button>' +
      '<button class="mv-b" data-a="dl" type="button">تنزيل</button>' +
    '</div>' +
    '<div class="mv-edit" hidden><label>سطوع <input id="mv-bright" type="range" min="50" max="150" value="100"></label>' +
      '<label>تباين <input id="mv-contrast" type="range" min="50" max="150" value="100"></label>' +
      '<button class="mv-b" data-a="save" type="button">احفظ نسخة معدّلة</button></div>';
  document.body.appendChild(ov);
  /* وسائط تُفتح مرة واحدة: مفيش تنزيل ولا تعديل — العرض بس. */
  if (opts && opts.once) { const bar = ov.querySelector('.mv-bar'); if (bar) bar.hidden = true; }
  let angle = 0, zoom = 1, panX = 0, panY = 0, flipX = false, cropSq = false;
  const body = ov.querySelector('.mv-body');
  const nameEl = ov.querySelector('.mv-name');
  const countEl = ov.querySelector('.mv-count');
  const paint = () => {
    const vid = videoNow();
    const cur = body.querySelector('.mv-img,.mv-vid');
    const wanted = vid ? 'mv-vid' : 'mv-img';
    if (!cur || !cur.classList.contains(wanted)) {
      body.replaceChildren();
      const node = document.createElement(vid ? 'video' : 'img');
      node.className = wanted;
      if (vid) { node.controls = true; node.playsInline = true; node.muted = true; }
      else { node.alt = ''; node.draggable = false; }   // native image drag would eat the swipe
      body.appendChild(node);
    }
    const node = body.querySelector('.mv-img,.mv-vid');
    if (node && node.getAttribute('src') !== srcAt(at)) node.setAttribute('src', srcAt(at));
    nameEl.textContent = nameAt(at);
    countEl.textContent = gallery && gallery.length > 1 ? ((at + 1) + ' / ' + gallery.length) : '';
    ov.querySelectorAll('[data-a=rot],[data-a=edit]').forEach((b) => { b.hidden = vid; });
    const editBox = ov.querySelector('.mv-edit');
    if (editBox && vid) editBox.hidden = true;
    applyFilter();
  };
  const applyFilter = () => {
    const img = body.querySelector('.mv-img');
    if (!img) return;
    const b = document.getElementById('mv-bright'), c = document.getElementById('mv-contrast');
    img.style.filter = 'brightness(' + (b ? b.value / 100 : 1) + ') contrast(' + (c ? c.value / 100 : 1) + ')';
    img.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ') rotate(' + angle + 'deg)' + (flipX ? ' scaleX(-1)' : '');
  };
  const go = (delta) => {
    if (!gallery || gallery.length < 2) return;
    const next = at + delta;
    if (next < 0 || next >= gallery.length) { body.style.transform = ''; return; }
    at = next; zoom = 1; panX = 0; panY = 0; angle = 0;
    body.style.transform = 'translateX(' + (delta > 0 ? -24 : 24) + 'px)';
    paint();
    requestAnimationFrame(() => { body.style.transform = ''; });
  };
  paint();
  ov.querySelector('.mv-x').addEventListener('click', () => ov.remove());
  ov.addEventListener('click', (ev) => { if (ev.target === ov) ov.remove(); });
  ov.querySelectorAll('.mv-b').forEach((b) => b.addEventListener('click', async () => {
    const a = b.getAttribute('data-a');
    if (a === 'rot') { angle = (angle + 90) % 360; applyFilter(); return; }
    if (a === 'flip') { flipX = !flipX; applyFilter(); toast(flipX ? 'اتقلبت' : 'رجعت زي ما كانت'); return; }
    if (a === 'crop') { cropSq = !cropSq; try { body.querySelector('.mv-img')?.classList.toggle('mv-sq', cropSq); } catch (e) {} toast(cropSq ? 'قص مربّع' : 'قص اتشال'); return; }
    if (a === 'edit') { const box = ov.querySelector('.mv-edit'); box.hidden = !box.hidden; return; }
    if (a === 'dl') {
      const link = document.createElement('a');
      link.href = srcAt(at); link.download = nameAt(at) || (videoNow() ? 'video.mp4' : 'image.png');
      document.body.appendChild(link); link.click(); link.remove();
      toast('اتنزّل على جهازك');
      return;
    }
    if (a === 'save') {
      const img = body.querySelector('.mv-img');
      if (!img) return;
      const cv = document.createElement('canvas');
      const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      const rot = angle % 180 !== 0;
      const bw = rot ? h : w, bh = rot ? w : h;
      /* القص المربّع: أقصر ضلع هو اللي بيحدد المقاس النهائي */
      cv.width = cropSq ? Math.min(bw, bh) : bw;
      cv.height = cropSq ? Math.min(bw, bh) : bh;
      const ctx = cv.getContext('2d');
      const b2 = document.getElementById('mv-bright'), c2 = document.getElementById('mv-contrast');
      ctx.filter = 'brightness(' + (b2 ? b2.value / 100 : 1) + ') contrast(' + (c2 ? c2.value / 100 : 1) + ')';
      ctx.translate(cv.width / 2, cv.height / 2);
      ctx.rotate(angle * Math.PI / 180);
      if (flipX) ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, -h / 2);
      const out = cv.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = out; link.download = (nameAt(at) || 'image') + '-edited.png';
      document.body.appendChild(link); link.click(); link.remove();
      toast('النسخة المعدّلة اتنزلت');
    }
  }));
  const b1 = document.getElementById('mv-bright'), b2 = document.getElementById('mv-contrast');
  if (b1) b1.addEventListener('input', applyFilter);
  if (b2) b2.addEventListener('input', applyFilter);

  /* سحب بين الصور، سحب لتحت للإغلاق، دبل تاب للزوم، وقرصة بإصبعين */
  let sx = 0, sy = 0, dragging = false, pinchStart = 0, pinchZoom = 1, lastTap = 0, swipeEndAt = 0, lastX = 0, lastY = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  body.addEventListener('touchstart', (ev) => {
    if (ev.touches.length === 2) { pinchStart = dist(ev.touches); pinchZoom = zoom; return; }
    if (ev.touches.length !== 1) return;
    sx = ev.touches[0].clientX; sy = ev.touches[0].clientY;
    lastX = sx; lastY = sy; dragging = true;
  }, { passive: true });
  body.addEventListener('touchmove', (ev) => {
    if (ev.touches.length === 2 && pinchStart) {
      ev.preventDefault();
      zoom = Math.max(1, Math.min(4, pinchZoom * (dist(ev.touches) / pinchStart)));
      applyFilter(); return;
    }
    if (!dragging) return;
    /* zoomed in: the finger moves the picture, not to the next one */
    if (zoom > 1) {
      ev.preventDefault();
      panX += ev.touches[0].clientX - lastX;
      panY += ev.touches[0].clientY - lastY;
      lastX = ev.touches[0].clientX; lastY = ev.touches[0].clientY;
      applyFilter(); return;
    }
    const dx = ev.touches[0].clientX - sx, dy = ev.touches[0].clientY - sy;
    if (Math.abs(dx) > Math.abs(dy)) body.style.transform = 'translateX(' + dx + 'px)';
    else if (dy > 0) body.style.transform = 'translateY(' + dy + 'px)';
  }, { passive: false });
  body.addEventListener('touchend', (ev) => {
    if (pinchStart && ev.touches.length < 2) { pinchStart = 0; return; }
    if (!dragging) return;
    dragging = false;
    const t = ev.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    body.style.transform = '';
    if (Math.abs(dx) > 12 || Math.abs(dy) > 12) swipeEndAt = Date.now();
    if (zoom > 1) return;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { go(dx < 0 ? 1 : -1); return; }
    if (dy > 120) { ov.remove(); return; }
  });
  body.addEventListener('click', (ev) => {
    if (Date.now() - swipeEndAt < 250) return;   // the tap that ended a swipe is not a tap
    if (ev.target.closest('.mv-vid')) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      const img = body.querySelector('.mv-img');
      if (img) {
        const r = body.getBoundingClientRect();
        if (zoom > 1) { zoom = 1; panX = 0; panY = 0; }
        else {
          zoom = 2.5;
          const fx = ((ev.clientX - r.left) / r.width) * 100, fy = ((ev.clientY - r.top) / r.height) * 100;
          img.style.transformOrigin = fx + '% ' + fy + '%';
        }
        applyFilter();
      }
      lastTap = 0; return;
    }
    lastTap = now;
  });
  /* mouse on a computer: drag sideways to change the photo, drag to pan when zoomed */
  body.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
    if (ev.target.closest('.mv-vid')) return;
    sx = ev.clientX; sy = ev.clientY; lastX = sx; lastY = sy; dragging = true;
    try { body.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  body.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse' || !dragging) return;
    if (zoom > 1) {
      panX += ev.clientX - lastX; panY += ev.clientY - lastY;
      lastX = ev.clientX; lastY = ev.clientY;
      applyFilter(); return;
    }
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (Math.abs(dx) > Math.abs(dy)) body.style.transform = 'translateX(' + dx + 'px)';
  });
  body.addEventListener('pointerup', (ev) => {
    if (ev.pointerType !== 'mouse' || !dragging) return;
    dragging = false;
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    body.style.transform = '';
    if (zoom > 1) return;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { swipeEndAt = Date.now(); go(dx < 0 ? 1 : -1); return; }
    if (dy > 120) ov.remove();
  });
  ov.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') ov.remove();
    else if (ev.key === 'ArrowLeft') go(-1);
    else if (ev.key === 'ArrowRight') go(1);
  });
  ov.tabIndex = 0;
  try { ov.focus({ preventScroll: true }); } catch (e) {}
}
window.__openMediaViewer = openMediaViewer;

/* كل صور المحادثة بالترتيب عشان السحب بينها */
function chatGalleryFrom(node) {
  const list = [];
  document.querySelectorAll('#messages img').forEach((img) => {
    if (!img.src) return;
    if (img.classList.contains('stk-img') || img.closest('.contact-card') || img.closest('.cc-ava') || img.closest('.stk-wrap')) return;
    list.push({ src: img.src, name: img.alt || 'صورة', kind: 'image', node: img });
  });
  return list;
}

/* أي صورة أو فيديو في المحادثة بتفتح الشاشة الكاملة */
document.addEventListener('click', (ev) => {
  const vid = ev.target.closest('#messages video');
  if (vid && vid.src) { ev.preventDefault(); openMediaViewer(vid.src, 'video', 'فيديو'); return; }
  const img = ev.target.closest('#messages img');
  if (!img) return;
  if (img.classList.contains('stk-img') || img.closest('.contact-card') || img.closest('.cc-ava')) return;
  if (!img.src) return;
  ev.preventDefault();
  const list = chatGalleryFrom(img);
  const index = Math.max(0, list.findIndex((x) => x.node === img));
  openMediaViewer(img.src, 'image', img.alt || 'صورة', { list, index });
});

/* صورة البروفايل وصورة الجروب/القناة في الهيدر بتفتح الشاشة الكاملة كمان */
document.addEventListener('click', (ev) => {
  const av = ev.target.closest('#prof-av img');
  if (av && av.src && document.body.dataset.screen === '#screen-profile') {
    ev.preventDefault(); openMediaViewer(av.src, 'image', 'صورة البروفايل'); return;
  }
  const head = ev.target.closest('#peer-avatar');
  if (head && head.getAttribute('src') && activeChat && !activeChat.isGroup) {
    ev.preventDefault(); openMediaViewer(head.getAttribute('src'), 'image', 'صورة البروفايل');
  }
});

/* ---------------- مكتبة الاستيكرات المحفوظة (على الجهاز) ---------------- */
const STK_LIB_KEY = 'stkLib';       // المسار الاحتياطي القديم (لو المتصفح رفض IndexedDB)
const STK_LIB_MAX = 600;            // سقف مكتبة الجهاز
const STK_LIB_CHUNK = 60;           // كام استيكر يترسم في المرة
let stkMem = null;                  // النسخة اللي الرسم بيقرا منها فورًا
let stkShown = STK_LIB_CHUNK;
let stkMode = 'db';                 // db أو ls — بيتحدد أول ما المكتبة تتحمّل
let stkDBP = null;
let stkSendHook = null;

function stkLSRead() { try { const v = JSON.parse(localStorage.getItem(STK_LIB_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => x && x.d) : []; } catch (e) { return []; } }
function stkLSSave(list) { try { localStorage.setItem(STK_LIB_KEY, JSON.stringify(list.slice(0, 24))); } catch (e) {} }

/* قاعدة الجهاز: بتشيل مئات الاستيكرات، ومساحة الـlocalStorage (حوالي 5 ميجا) مش سقفها */
function stkOpenDB() {
  if (stkDBP) return stkDBP;
  stkDBP = new Promise((res, rej) => {
    let rq;
    try { rq = indexedDB.open('dchat-media', 1); } catch (e) { return rej(e); }
    rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains('stickers')) db.createObjectStore('stickers', { keyPath: 'id' }); };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error || new Error('idb'));
    rq.onblocked = () => rej(new Error('idb-blocked'));
  });
  stkDBP.catch(() => { stkDBP = null; });
  return stkDBP;
}
function stkDBAll() {
  return stkOpenDB().then((db) => new Promise((res, rej) => {
    const out = [];
    const tx = db.transaction('stickers', 'readonly');
    const rq = tx.objectStore('stickers').openCursor();
    rq.onsuccess = () => { const c = rq.result; if (c) { out.push(c.value); c.continue(); } else res(out); };
    rq.onerror = () => rej(rq.error);
  }));
}
function stkDBPut(rec) {
  return stkOpenDB().then((db) => new Promise((res, rej) => {
    const tx = db.transaction('stickers', 'readwrite');
    tx.objectStore('stickers').put(rec);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  }));
}
function stkDBDel(id) {
  return stkOpenDB().then((db) => new Promise((res, rej) => {
    const tx = db.transaction('stickers', 'readwrite');
    tx.objectStore('stickers').delete(id);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  }));
}

async function stkLibInit() {
  try {
    const list = (await stkDBAll()).sort((a, b) => (b.at || 0) - (a.at || 0));
    if (list.length) { stkMem = list; stkMode = 'db'; }
    else {
      /* مرة واحدة: ننقل مكتبة localStorage القديمة لقاعدة الجهاز */
      const old = stkLSRead().slice(0, STK_LIB_MAX);
      stkMem = old; stkMode = 'db';
      for (const x of old) { try { await stkDBPut(x); } catch (e) { stkMode = 'ls'; break; } }
      if (stkMode === 'ls') stkMem = old;
    }
  } catch (e) {
    stkMem = stkLSRead();          // المتصفح مش مدعوم: نفس السلوك القديم بالظبط
    stkMode = 'ls';
  }
  try { if (document.getElementById('stk-lib-box')) stkLibRepaint(); } catch (e) {}
}

function stkLib() { return stkMem || stkLSRead(); }
function stkLibCap() { return stkMode === 'ls' ? 24 : STK_LIB_MAX; }
function stkLibTrim() {
  const l = stkLib();
  if (l.length <= stkLibCap()) return;
  const drop = l.splice(stkLibCap());
  drop.forEach((x) => { if (stkMode !== 'ls') stkDBDel(x.id).catch(() => {}); });
  if (stkMode === 'ls') stkLSSave(l);
}
function stkLibAdd(data) {
  if (!data) return false;
  if (!stkMem) stkMem = stkLSRead();
  if (stkMem.some((x) => x.d === data)) return false;
  const rec = { id: 's' + Date.now() + Math.random().toString(36).slice(2, 6), d: data, at: Date.now() };
  stkMem.unshift(rec);
  stkLibTrim();
  if (stkMode === 'ls') stkLSSave(stkMem);
  else stkDBPut(rec).catch(() => { stkMode = 'ls'; stkLSSave(stkLib()); });
  return true;
}
function stkLibDel(id) {
  if (!stkMem) stkMem = stkLSRead();
  stkMem = stkMem.filter((x) => x.id !== id);
  if (stkMode === 'ls') stkLSSave(stkMem);
  else stkDBDel(id).catch(() => {});
}
function stkLibGrid() {
  const l = stkLib();
  if (!l.length) return '<p class="muted small" style="margin:6px 0 12px">لسه مفيش استيكرات محفوظة. أي ستيكر تعمله أو تحطه نجمة هيظهر هنا ويفضل بعد الريلواد.</p>';
  const view = l.slice(0, stkShown);
  const head = '<p class="muted small" style="margin:6px 0 8px">' + l.length + ' استيكر محفوظ على جهازك' +
    (stkMode === 'ls' ? ' — مساحة احتياطية، الحد ٢٤' : '') + '</p>';
  const more = l.length > view.length
    ? '<button class="btn ghost" id="stk-more" type="button" style="margin:8px auto">عرض المزيد (' + (l.length - view.length) + ')</button>'
    : '';
  return head + '<div class="stk-lib">' + view.map((x) => '<div class="stk-lib-item"><img src="' + x.d + '" alt="ستيكر" loading="lazy" data-id="' + x.id + '"><button class="stk-lib-del" type="button" data-del="' + x.id + '" aria-label="امسح">✕</button></div>').join('') + '</div>' + more;
}
function stkLibWire(onSend) {
  if (onSend) stkSendHook = onSend;
  const send = stkSendHook;
  document.querySelectorAll('.stk-lib-item img').forEach((img) => {
    img.addEventListener('click', () => { if (send) send(img.getAttribute('src')); });
  });
  document.querySelectorAll('.stk-lib-del').forEach((b) => {
    b.addEventListener('click', (ev) => { ev.stopPropagation(); stkLibDel(b.getAttribute('data-del')); stkLibRepaint(); });
  });
  const more = document.getElementById('stk-more');
  if (more) more.addEventListener('click', () => { stkShown += STK_LIB_CHUNK; stkLibRepaint(); });
}
function stkLibRepaint() {
  const box = document.getElementById('stk-lib-box');
  if (!box) return;
  box.innerHTML = stkLibGrid();
  stkLibWire();
}
window.__stkLib = () => ({ count: stkLib().length, mode: stkMode, cap: stkLibCap(), shown: stkShown });
stkLibInit();

function stickerPicker() {
  stkFile = null;
  stkShown = STK_LIB_CHUNK;
  openModal('الاستيكرات', `
    <p class="muted small" style="margin-top:0">دوس على أي ستيكر محفوظ يتبعت، أو اعمل ستيكر جديد من صورة.</p>
    <div id="stk-lib-box">${stkLibGrid()}</div>
    <div class="story-pick">
      <button class="btn ghost" id="stk-files" type="button">من الملفات</button>
      <button class="btn ghost" id="stk-cam" type="button">الكاميرا</button>
    </div>
    <input id="stk-input" type="file" accept="image/*" hidden>
    <input id="stk-cam-input" type="file" accept="image/*" capture="environment" hidden>
  `, 'إغلاق', () => closeModal());
  stkLibWire((src) => { closeModal(); sendStickerData(src); });
  const files = document.getElementById('stk-files');
  const cam = document.getElementById('stk-cam');
  const inp = document.getElementById('stk-input');
  const cinp = document.getElementById('stk-cam-input');
  if (files) files.addEventListener('click', () => inp.click());
  if (cam) cam.addEventListener('click', () => cinp.click());
  const take = (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    stkFile = f;
    stickerEditor(f);
  };
  if (inp) inp.addEventListener('change', take);
  if (cinp) cinp.addEventListener('change', take);
}

function stickerEditor(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    try { URL.revokeObjectURL(url); } catch (e) {}
    openModal('ستيكر جديد', `
      <canvas id="stk-canvas" width="512" height="512" class="stk-canvas"></canvas>
      <label class="field"><span>اكتب على الصورة</span><input id="stk-text" placeholder="نص على الستيكر"></label>
      <div class="stk-opts">
        <select id="stk-pos"><option value="top">فوق</option><option value="middle" selected>وسط</option><option value="bottom">تحت</option></select>
        <input id="stk-size" type="range" min="22" max="80" value="44" aria-label="حجم الخط">
        <input id="stk-color" type="color" value="#ffffff" aria-label="لون النص">
      </div>
    `, 'ابعت ستيكر', async () => {
      const cv = document.getElementById('stk-canvas');
      if (!cv) return;
      const data = cv.toDataURL('image/png');
      if (data.length > 700000) return toast('الستيكر كبير — جرّب صورة أصغر');
      await sendStickerData(data);
      closeModal();
    });
    const draw = () => {
      const cv = document.getElementById('stk-canvas');
      if (!cv) return;
      const g = cv.getContext('2d');
      g.clearRect(0, 0, 512, 512);
      // the picture fills the square, cropped like a sticker
      const r = Math.max(512 / img.width, 512 / img.height);
      const w = img.width * r, h = img.height * r;
      g.drawImage(img, (512 - w) / 2, (512 - h) / 2, w, h);
      const txt = (document.getElementById('stk-text').value || '').trim();
      if (!txt) return;
      const size = Number(document.getElementById('stk-size').value || 44);
      const pos = document.getElementById('stk-pos').value;
      const col = document.getElementById('stk-color').value || '#ffffff';
      g.font = 'bold ' + size + 'px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const y = pos === 'top' ? 70 : pos === 'bottom' ? 430 : 256;
      const lines = txt.split('\n');
      lines.forEach((ln, i) => {
        const yy = y + (i - (lines.length - 1) / 2) * (size + 6);
        g.lineWidth = Math.max(4, size / 7);
        g.strokeStyle = 'rgba(0,0,0,.75)';
        g.strokeText(ln, 256, yy);
        g.fillStyle = col;
        g.fillText(ln, 256, yy);
      });
    };
    ['stk-text', 'stk-pos', 'stk-size', 'stk-color'].forEach((id) => {
      const elx = document.getElementById(id);
      if (elx) { elx.addEventListener('input', draw); elx.addEventListener('change', draw); }
    });
    draw();
  };
  img.onerror = () => toast('الصورة مش مقروءة');
  img.src = url;
}

async function sendStickerData(data) {
  let target = activeChat;
  if (!target) {
    try {
      const lid = localStorage.getItem('dchat.lastChat') || '';
      const found = (allChats || []).find((c) => c.id === lid);
      if (found) target = { id: found.id, peerUid: (found.members || []).find((u) => u !== me.uid) || null };
      else if (lid) target = { id: lid, peerUid: null };
    } catch (e) {}
  }
  if (!target) { try { toast('افتح محادثة الأول'); } catch (e) {} return; }
  const { id, peerUid } = target;
  const msgRef = doc(collection(db, 'chats', id, 'messages'));
  try {
    await setDoc(doc(db, 'fileNotes', msgRef.id), {
      data, name: 'sticker.png', mime: 'image/png', size: data.length, from: me.uid, chatId: id, members: chatMembers(peerUid), ts: serverTimestamp(),
    });
    await setDoc(msgRef, { from: me.uid, type: 'sticker', text: '', sticker: { fileId: msgRef.id }, ts: serverTimestamp() });
    /* الستيكر اللي بيعمله بيتحفظ على جهازه، فمكتبته تفضل بعد الريلواد */
    stkLibAdd(data);
    await touchChat(id, peerUid, { lastMessage: '🎨 ستيكر', hasMedia: true, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    toast('الستيكر اتبعت');
  } catch (e) {
    toast('الستيكر مابعتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

function stickerBubble(m) {
  const card = el('div', 'stk-wrap');
  const img = el('img', 'stk-img');
  img.alt = 'ستيكر';
  card.appendChild(img);
  const fid = (m.sticker || {}).fileId;
  if (fid) {
    getDoc(doc(db, 'fileNotes', fid)).then((snap) => {
      const data = snap.exists() ? String(snap.data().data || '') : '';
      if (data) img.src = data;
    }).catch(() => {});
  }
  return card;
}

/* ---------------- لوحة الإعلانات والمثبتات ---------------- */
async function openBoard(chatId) {
  /* اللوحة بتتقرا من السيرفر مش من الكاش: getDoc بترجّع نسخة محلية ممكن تكون فاضية */
  let docData = chatMeta || {};
  try {
    const snap = await getDocFromServer(doc(db, 'chats', chatId));
    if (snap.exists()) docData = snap.data() || {};
  } catch (e) {
    try {
      const snap2 = await getDoc(doc(db, 'chats', chatId));
      if (snap2.exists()) docData = snap2.data() || {};
    } catch (e2) {}
  }
  /* الإعلانات بقت رسايل من نوع board: مستند لوحده لكل إعلان. الحقل board على مستند
     المحادثة كان بيتفضّى بشكل متقطع (مش عارفين مين بيمسحه)، والرسالة مالهاش نفس المشكلة. */
  let boardMsgs = [];
  try {
    const bs = await getDocs(query(collection(db, 'chats', chatId, 'messages'), where('type', '==', 'board')));
    bs.forEach((d) => {
      const m = d.data() || {};
      if (m.deleted) return;
      boardMsgs.push({ id: d.id, ref: d.ref, title: m.title || '', text: m.text || '', by: m.from || '', at: (m.ts && m.ts.toMillis ? m.ts.toMillis() : 0) });
    });
  } catch (e) {}
  const items = (docData.board || {});
  const list = Object.keys(items).map((k) => ({ id: k, ...items[k] }))
    .concat(boardMsgs)
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  const pinned = docData.pinnedMessage;
  const rows = list.length
    ? list.map((it) => '<div class="board-item"><div class="board-title">' + esc(it.title || '') + '</div><div class="board-text">' + esc(it.text || '') + '</div><div class="board-meta">' + esc(it.byName || '') + ' · ' + esc(fmtTime(it.at)) + (it.by === me.uid ? ' <button class="board-del" type="button" data-id="' + esc(it.id) + '">حذف</button>' : '') + '</div></div>').join('')
    : '<p class="muted small">مفيش إعلانات لسه.</p>';
  const pinBlock = pinned && pinned.text
    ? '<div class="board-item pinned"><div class="board-title">📌 مثبّت</div><div class="board-text">' + esc(pinned.text) + '</div></div>'
    : '<p class="muted small">مفيش رسالة مثبتة.</p>';
  openModal('لوحة الإعلانات والمثبتات', `
    <label class="field"><span>عنوان الإعلان</span><input id="board-title" placeholder="مثال: ميعاد الخروجة"></label>
    <label class="field"><span>نص الإعلان</span><input id="board-text" placeholder="التفاصيل"></label>
    <div class="board-list">${rows}</div>
    <div class="board-sep">المثبتات</div>
    <div class="board-list">${pinBlock}</div>
  `, 'انشر الإعلان', async () => {
    const t = (document.getElementById('board-title').value || '').trim();
    const x = (document.getElementById('board-text').value || '').trim();
    if (!t && !x) return toast('اكتب عنوان أو نص');
    try {
      const key = 'b' + Date.now();
      await addDoc(collection(db, 'chats', chatId, 'messages'), {
        from: me.uid, type: 'board', title: t, text: x, ts: serverTimestamp(),
        byName: (myProfile && myProfile.name) || '',
      });
      toast('الإعلان اتنشر');
      closeModal();
      setTimeout(() => openBoard(chatId), 300);
    } catch (e) { toast('النشر ماحصلش'); }
  });
  document.querySelectorAll('.board-del').forEach((b) => b.addEventListener('click', async () => {
    try {
      const mid = b.dataset.id;
      const isMsg = boardMsgs.some((x) => x.id === mid);
      if (isMsg) await updateDoc(doc(db, 'chats', chatId, 'messages', mid), { deleted: true, text: '' });
      else await updateDoc(doc(db, 'chats', chatId), new FieldPath('board', mid), null);
      toast('اتحذف');
      closeModal();
      setTimeout(() => openBoard(chatId), 300);
    } catch (e) { toast('الحذف ماحصلش'); }
  }));
}

/* ---------------- اختصارات الكيبورد ---------------- */
document.addEventListener('keydown', (ev) => {
  const typing = (() => {
    const el2 = document.activeElement;
    return el2 && (el2.tagName === 'INPUT' || el2.tagName === 'TEXTAREA' || el2.isContentEditable);
  })();
  const meta = ev.ctrlKey || ev.metaKey;
  // Esc: اقفل أي حاجة مفتوحة
  if (ev.key === 'Escape') {
    let closed = false;
    const modal = document.getElementById('modal');
    if (modal && !modal.hidden) { closeModal(); closed = true; }
    const sheet = document.getElementById('attach-sheet');
    if (sheet && !sheet.hidden) { closeSheets(); closed = true; }
    const sv = document.getElementById('story-view');
    if (sv && !sv.hidden) { closeStoryView(); closed = true; }
    if (closed) { ev.preventDefault(); return; }
  }
  // Ctrl/Cmd+K: البحث
  if (meta && (ev.key === 'k' || ev.key === 'K')) {
    let si = document.getElementById('chat-search-input');
    if (activeChat) {
      const bar = document.getElementById('chat-search-bar');
      if (bar && bar.hidden) { const btn = document.getElementById('chat-search-btn'); if (btn) btn.click(); }
      si = document.getElementById('chat-search-input');
    }
    si = si || document.getElementById('search-input');
    if (si) {
      si.focus();
      if (si.select) si.select();
      si.classList.add('kb-focus');
      setTimeout(() => si.classList.remove('kb-focus'), 1600);
      ev.preventDefault();
      toast('اكتب للبحث');
    }
    return;
  }
  // Ctrl/Cmd+Enter: ابعت
  if (meta && ev.key === 'Enter') {
    const b = document.getElementById('send-btn');
    if (b && !b.hidden) { b.click(); ev.preventDefault(); }
    return;
  }
  // Alt+↑ / Alt+↓: تنقّل بين المحادثات
  if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !typing) {
    const list = (allChats || []).filter((c) => !c.archived);
    if (!list.length) return;
    const cur = activeChat ? list.findIndex((c) => c.id === activeChat.id) : -1;
    const next = ev.key === 'ArrowDown'
      ? Math.min(list.length - 1, cur + 1)
      : Math.max(0, cur <= 0 ? 0 : cur - 1);
    const c = list[next];
    if (c) {
      ev.preventDefault();
      try { openChatById(c.id); toast('فتحت: ' + (c.name || c.label || 'محادثة')); } catch (e) {}
    }
  }
});

/* ---------------- مشاركة الموقع المباشرة ---------------- */
let liveLocTimer = null;
let liveLocPeerUnsub = null;
async function startLiveLocation(minutes) {
  if (!activeChat) return;
  const { id } = activeChat;
  const push = async (pos) => {
    const rec = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: Math.round(pos.coords.accuracy || 0),
                  at: Date.now(), until: Date.now() + minutes * 60000, chatId: id, name: (myProfile && myProfile.name) || '' };
    await setDoc(doc(db, 'users', me.uid), { liveLoc: rec }, { merge: true });
    /* لازم نسجّل آخر تحديث عندنا كمان، وإلا الشريط يفضل يقول «قبل 0 ثانية» للأبد */
    if (myProfile) myProfile.liveLoc = rec;
  };
  if (!navigator.geolocation) return toast('الجهاز مش بيدعم تحديد الموقع');
  toast('بنحدد موقعك…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      await push(pos);
      toast('بتشارك موقعك مباشر لمدة ' + minutes + ' دقيقة');
      renderLiveLocBar();
      if (liveLocTimer) clearInterval(liveLocTimer);
      liveLocTimer = setInterval(() => {
        navigator.geolocation.getCurrentPosition(async (p2) => {
          try { await push(p2); renderLiveLocBar(); } catch (e) {}
        }, () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
      }, 20000);
      if (liveLocStopTimer) clearTimeout(liveLocStopTimer);
      liveLocStopTimer = setTimeout(stopLiveLocation, minutes * 60000);
    } catch (e) { toast('مش قادر أشارك الموقع'); }
  }, () => { toast('محتاج إذن الموقع — افتحه من إعدادات المتصفح'); }, { enableHighAccuracy: true, timeout: 15000 });
}

let liveLocStopTimer = null;
async function stopLiveLocation() {
  if (liveLocTimer) { clearInterval(liveLocTimer); liveLocTimer = null; }
  if (liveLocStopTimer) { clearTimeout(liveLocStopTimer); liveLocStopTimer = null; }
  /* الإيقاف بيمسح الإحداثيات من الوثيقة. زمان كان بيحطها صفر ويسيب lat/lon،
     فأي حد يقدر يقرا الوثيقة كان لسه شايف آخر موقع. */
  try { await setDoc(doc(db, 'users', me.uid), { liveLoc: deleteField() }, { merge: true }); } catch (e) {}
  if (myProfile) { try { delete myProfile.liveLoc; } catch (e) {} }
  renderLiveLocBar();
  toast('وقفت مشاركة الموقع');
}
/* أي مشاركة عدّت مدتها بتتمسح أول ما التطبيق يفتح — التايمر مابيشتغلش والتطبيق مقفول */
async function sweepExpiredLiveLoc() {
  if (!me) return;
  const snap = await getDoc(doc(db, 'users', me.uid)).catch(() => null);
  const ll = snap && snap.exists() ? (snap.data().liveLoc || null) : null;
  if (!ll) return;
  if (!ll.until || Number(ll.until) <= Date.now()) {
    try { await setDoc(doc(db, 'users', me.uid), { liveLoc: deleteField() }, { merge: true }); } catch (e) {}
    if (myProfile) { try { delete myProfile.liveLoc; } catch (e) {} }
    renderLiveLocBar();
  }
}
window.__sweepExpiredLiveLoc = sweepExpiredLiveLoc;
/* هوكات الاختبار محصورة: مابتعملش حاجة غير لو ?qa=1 أو localStorage.dcQA=1 */
function dcQaOn() {
  try { return new URLSearchParams(location.search).has('qa') || localStorage.getItem('dcQA') === '1'; } catch (e) { return false; }
}
window.__dcLiveLocState = () => (dcQaOn() ? ((typeof myProfile !== 'undefined' && myProfile && myProfile.liveLoc) || null) : 'QA_ONLY');
/* اختبار انتهاء المدة: بيكتب سجل منتهي على الوثيقة (زي ما ١٥ دقيقة عدّوا) — التطبيق لازم يمسحه لوحده */
window.__dcExpireLiveLoc = async () => {
  if (!dcQaOn()) return 'QA_ONLY';
  try {
    const cur = (myProfile && myProfile.liveLoc) || {};
    await setDoc(doc(db, 'users', me.uid), { liveLoc: Object.assign({}, cur, { until: Date.now() - 1000 }) }, { merge: true });
    return true;
  } catch (e) { return false; }
};

/* الإحداثيات جاية من الشبكة، مش من عندنا: لازم تتأكد إنها أرقام في المدى الصح
   وتترمّز قبل ما تدخل لينك، وإلا أي نص غريب يتحوّل لباراميتر في اللينك. */
function safeLatLon(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  return { lat: la, lon: lo };
}
function mapsLink(lat, lon) {
  const p = safeLatLon(lat, lon);
  if (!p) return '';
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.lat.toFixed(6) + ',' + p.lon.toFixed(6));
}
function liveLocLink(lat, lon) { return mapsLink(lat, lon); }
window.__mapsLink = mapsLink; window.__safeLatLon = safeLatLon;

function renderLiveLocBar() {
  let bar = document.getElementById('liveloc-bar');
  const chat = activeChat || {};
  const mine = (myProfile && myProfile.liveLoc) || null;
  const peerLive = (window.__peerLiveLoc && window.__peerLiveLoc.chatId === chat.id) ? window.__peerLiveLoc : null;
  const now = Date.now();
  const mineOn = mine && mine.until > now && mine.chatId === chat.id;
  const peerOn = peerLive && peerLive.until > now;
  if (!mineOn && !peerOn) { if (bar) bar.hidden = true; return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'liveloc-bar';
    bar.className = 'liveloc-bar';
    document.body.appendChild(bar);
  }
  const data = mineOn ? mine : peerLive;
  const ago = Math.max(0, Math.round((now - (data.at || now)) / 1000));
  /* متأخر أكتر من دقيقة أو التطبيق في الخلفية = مفيش تحديث فعلي، فمابنسميهوش «مباشر» */
  const stale = ago > 60;
  const background = !!document.hidden;
  const base = mineOn ? 'موقعك' : ((peerLive.name || 'الطرف التاني') + ' موقعه');
  const who = (stale || background) ? ('آخر موقع معروف — ' + base) : (mineOn ? 'انت بتشارك موقعك مباشر' : ((peerLive.name || 'الطرف التاني') + ' بيشارك موقعه مباشر'));
  const agoTxt = ago < 60 ? ('آخر تحديث قبل ' + ago + ' ثانية') : ('آخر تحديث قبل ' + Math.round(ago / 60) + ' دقيقة');
  const _minsLeft = Math.max(0, Math.ceil(((data.until || now) - now) / 60000));
  bar.innerHTML = '<span>📍 ' + esc(who) + (background ? ' · التطبيق في الخلفية' : '') + ' · ' + agoTxt +
    ' · ' + (mineOn ? 'بيظهر للمحادثة دي' : 'بيظهر في المحادثة دي') + ' · ' + _minsLeft + ' دقيقة فاضلة</span>' +
    '<button class="ll-open" type="button">افتح الخريطة</button>' +
    (mineOn ? '<button class="ll-stop" type="button">إيقاف</button>' : '');
  bar.hidden = false;
  const o = bar.querySelector('.ll-open');
  if (o) o.addEventListener('click', () => window.open(liveLocLink(data.lat, data.lon), '_blank'));
  const st = bar.querySelector('.ll-stop');
  if (st) st.addEventListener('click', () => stopLiveLocation());
}

/* الشريط بيتحدث كل ٥ ثواني عشان «آخر تحديث قبل N» يتحسب صح ويتحول لـ«آخر موقع معروف» */
setInterval(() => {
  if (!appActive()) return;
  try { if (document.getElementById('liveloc-bar')) renderLiveLocBar(); } catch (e) {}
}, 5000);

function watchPeerLiveLoc(uid) {
  if (liveLocPeerUnsub) { liveLocPeerUnsub(); liveLocPeerUnsub = null; }
  if (!uid) return;
  liveLocPeerUnsub = listen(doc(db, 'users', uid), (s) => {
    const d = s.exists() ? (s.data().liveLoc || null) : null;
    window.__peerLiveLoc = d;
    renderLiveLocBar();
  }, () => {});
}

/* ---------------- منظم الخروجات: خروجة كرسالة، والرد عليها بـ«جاي / مش جاي» ---------------- */
async function storyFromMessage(m) {
  const text = String(m.text || '').trim();
  let media = '', mime = '', kind = 'text';
  try {
    const fid = m.type === 'sticker' ? ((m.sticker || {}).fileId)
      : m.type === 'album' ? (((m.album || [])[0] || {}).fileId)
        : (m.file || {}).fileId;
    if (fid) {
      const snap = await getDoc(doc(db, 'fileNotes', fid));
      if (snap.exists()) {
        media = String(snap.data().data || '');
        mime = String(snap.data().mime || '');
        kind = mime.indexOf('video') === 0 ? 'video' : 'photo';
      }
    }
  } catch (e) {}
  addStory({ title: text.slice(0, 40), text: text.length > 40 ? text : '', media, mime, kind });
}

function outingComposer() {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  openModal('منظم خروجات', `
    <label class="field"><span>اسم الخروجة</span><input id="out-title" placeholder="مثال: عشاء الجمعة"></label>
    <label class="field"><span>التاريخ</span><input id="out-date" type="date" value="${iso(today)}"></label>
    <label class="field"><span>الوقت</span><input id="out-time" type="time" value="20:00"></label>
    <label class="field"><span>المكان</span><input id="out-place" placeholder="اسم المكان أو اللينك"></label>
    <label class="field"><span>ملاحظات</span><input id="out-notes" placeholder="أي تفاصيل"></label>
  `, 'ابعت الخروجة', async () => {
    const title = (document.getElementById('out-title').value || '').trim();
    if (!title) return toast('اكتب اسم الخروجة');
    const date = document.getElementById('out-date').value || '';
    const time = document.getElementById('out-time').value || '';
    const place = (document.getElementById('out-place').value || '').trim();
    const notes = (document.getElementById('out-notes').value || '').trim();
    closeModal();
    await sendOuting({ title, date, time, place, notes });
  });
}

async function sendOuting(o) {
  if (!activeChat) return;
  const { id, peerUid } = activeChat;
  const msgRef = doc(collection(db, 'chats', id, 'messages'));
  try {
    await setDoc(msgRef, { from: me.uid, type: 'outing', text: '', outing: o, ts: serverTimestamp() });
    await touchChat(id, peerUid, { lastMessage: '📅 خروجة: ' + o.title, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    toast('الخروجة اتبعتت');
  } catch (e) {
    toast('الخروجة مابعتتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

function outingBubble(m) {
  const o = m.outing || {};
  const card = el('div', 'outing-card');
  card.appendChild(el('div', 'outing-title', '📅 ' + (o.title || 'خروجة')));
  const when = [o.date, o.time].filter(Boolean).join(' — ');
  if (when) card.appendChild(el('div', 'outing-when', when));
  if (o.place) card.appendChild(el('div', 'outing-place', '📍 ' + o.place));
  if (o.notes) card.appendChild(el('div', 'outing-notes', o.notes));
  const yes = ((m.reactions || {})['👍'] || []).length;
  const no = ((m.reactions || {})['👎'] || []).length;
  const row = el('div', 'outing-row');
  const by = el('button', 'outing-btn', 'أنا جاي' + (yes ? ' (' + yes + ')' : ''));
  by.type = 'button';
  const bn = el('button', 'outing-btn', 'مش جاي' + (no ? ' (' + no + ')' : ''));
  bn.type = 'button';
  const msgRef = doc(db, 'chats', activeChat.id, 'messages', m.id);
  by.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const mine = ((m.reactions || {})['👍'] || []).indexOf(me.uid) >= 0;
    try { await updateDoc(msgRef, new FieldPath('reactions', '👍'), mine ? arrayRemove(me.uid) : arrayUnion(me.uid)); toast(mine ? 'اتشال' : 'اتسجل إنك جاي'); }
    catch (e) { toast('ماحصلش'); }
  });
  bn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const mine = ((m.reactions || {})['👎'] || []).indexOf(me.uid) >= 0;
    try { await updateDoc(msgRef, new FieldPath('reactions', '👎'), mine ? arrayRemove(me.uid) : arrayUnion(me.uid)); toast(mine ? 'اتشال' : 'اتسجل إنك مش جاي'); }
    catch (e) { toast('ماحصلش'); }
  });
  row.appendChild(by); row.appendChild(bn);
  card.appendChild(row);
  return card;
}

/* وسائط تُفتح مرة واحدة: البايتات في مستند لوحدها، والفقاعة مقفولة قبل الفتح وبعدها.
   القفل على مستوى الجهاز (localStorage) لأن قواعد الرسايل بتسمح للمستلم يكتب «تفاعل» بس،
   مش علامة فتح — يعني المنع الحقيقي على السيرفر محتاج سطر في القواعد. */
const ONCE_KEY = 'dc_once_opened';
function onceOpenedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(ONCE_KEY) || '[]')); } catch (e) { return new Set(); }
}
function onceMarkOpened(id) {
  try { const s = onceOpenedSet(); s.add(String(id)); localStorage.setItem(ONCE_KEY, JSON.stringify(Array.from(s).slice(-400))); } catch (e) {}
}
function onceBubble(m) {
  const f = m.file || {};
  const name = f.name || 'وسائط';
  const mime = f.mime || '';
  const isVid = mime.indexOf('video') === 0;
  const mine = m.from === me.uid;
  const opened = onceOpenedSet().has(String(m.id || ''));
  const card = el('div', 'drive-card');
  const thumb = el('div', 'file-thumb');
  thumb.appendChild(el('span', 'file-ext', opened ? 'فتحت' : 'مرة'));
  card.appendChild(thumb);
  const col = el('div', 'drive-col');
  col.appendChild(el('div', 'drive-name', '🔒 ' + (isVid ? 'فيديو' : 'صورة') + ' تُفتح مرة واحدة'));
  col.appendChild(el('div', 'drive-meta', opened ? 'اتفتحت — مش هتتفتح تاني' : ((fmtSize(f.size) ? fmtSize(f.size) + ' · ' : '') + 'القفل على الجهاز')));
  const btn = el('button', 'drive-btn', opened ? 'اتفتحت' : (mine ? 'بعتها تُفتح مرة واحدة' : 'افتح مرة واحدة'));
  btn.type = 'button';
  if (opened) { btn.disabled = true; btn.style.opacity = '.55'; }
  btn.onclick = async () => {
    if (opened) { toast('اتفتحت مرة واحدة — مش هتتفتح تاني'); return; }
    if (mine) { toast('انت بعتّها تُفتح مرة واحدة عند الطرف التاني'); return; }
    if (!f.fileId) { toast('الوسائط مش متاحة'); return; }
    btn.disabled = true; btn.textContent = 'بنفتح…';
    try {
      const snap = await getDoc(doc(db, 'fileNotes', f.fileId));
      const data = snap.exists() ? String(snap.data().data || '') : '';
      if (!data) throw new Error('empty');
      onceMarkOpened(m.id);
      openMediaViewer(data, isVid ? 'video' : 'image', name, { once: true });
      btn.textContent = 'اتفتحت'; btn.style.opacity = '.55';
      const meta = col.querySelector('.drive-meta'); if (meta) meta.textContent = 'اتفتحت — مش هتتفتح تاني';
      toast('مرة واحدة — مش هتتفتح تاني');
    } catch (e) {
      btn.disabled = false; btn.textContent = 'افتح مرة واحدة';
      toast('الوسائط مش متاحة');
    }
  };
  col.appendChild(btn);
  card.appendChild(col);
  return card;
}
function inlineFileBubble(m) {
  if (m.once) return onceBubble(m);
  const f = m.file || {};
  const name = f.name || m.text || 'ملف';
  const mime = f.mime || '';
  const card = el('div', 'drive-card');
  if (!f.data && f.fileId) {
    // the bytes live in their own document; fetch them when someone asks for the file
    const col = el('div', 'drive-col');
    const thumb = el('div', 'file-thumb');
    thumb.appendChild(el('span', 'file-ext', fileExt(name)));
    card.appendChild(thumb);
    col.appendChild(el('div', 'drive-name', name));
    col.appendChild(el('div', 'drive-meta', (fmtSize(f.size) ? fmtSize(f.size) + ' · ' : '') + (mime || 'ملف')));
    const btn = el('button', 'drive-btn', mime.startsWith('image') ? 'اعرض الصورة' : mime.startsWith('video') ? 'شغّل الفيديو' : 'افتح الملف');
    btn.type = 'button';
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = 'بنحمّل…';
      try {
        const snap = await getDoc(doc(db, 'fileNotes', f.fileId));
        const d = snap.exists() ? String(snap.data().data || '') : '';
        if (!d) throw new Error('empty');
        if (mime.startsWith('image')) {
          const img = el('img', 'inline-img'); img.src = d; img.alt = name;
          card.replaceChild(img, thumb);
          col.remove();   // the button lives inside col, so it goes with it
        } else if (mime.startsWith('video')) {
          // a clip recorded in the app plays here, not in another tab
          const v = el('video', 'inline-video');
          v.controls = true; v.playsInline = true; v.preload = dataSaver ? 'none' : 'metadata'; v.src = d;
          v.style.maxWidth = '100%'; v.style.borderRadius = '12px';
          /* فلتر الفيديو جاي من مستند الرسالة (أي طرف) — بيتطبق بس لو من الليستة المعروفة وبأرقام */
          const _svf = (() => {
            const raw = String(m.vf || '');
            if (!raw || !/^[a-z]+\([0-9.]+\)( [a-z]+\([0-9.]+\))*$/i.test(raw)) return '';
            const ok = ['grayscale', 'sepia', 'saturate', 'brightness', 'contrast'];
            return raw.split(' ').every((q) => ok.indexOf(String(q.split('(')[0]).toLowerCase()) >= 0) ? raw : '';
          })();
          if (_svf) { try { v.style.filter = _svf; } catch (e) {} }
          card.replaceChild(v, thumb);
          col.remove();
          attachVideoSpeed(v);
        } else {
          const a = el('a', 'drive-btn', 'افتح الملف');
          a.href = d; a.download = name; a.target = '_blank'; a.rel = 'noopener';
          btn.replaceWith(a); a.click();
        }
      } catch (e) {
        console.warn('file payload', String(e));
        btn.textContent = 'الملف مش متاح';
      }
    };
    col.appendChild(btn);
    card.appendChild(col);
    return card;
  }
  if (mime.startsWith('image') && f.data) {
    const img = el('img', 'inline-img');
    img.src = f.data; img.alt = name; img.loading = 'lazy';
    card.appendChild(img);
    card.appendChild(el('div', 'drive-meta', fmtSize(f.size) || ''));
    return card;
  }
  const thumb = el('div', 'file-thumb');
  thumb.appendChild(el('span', 'file-ext', fileExt(name)));
  card.appendChild(thumb);
  const col = el('div', 'drive-col');
  col.appendChild(el('div', 'drive-name', name));
  col.appendChild(el('div', 'drive-meta', (fmtSize(f.size) ? fmtSize(f.size) + ' · ' : '') + (mime || 'ملف')));
  if (mime.startsWith('video') && f.data) {
    const v = el('video', 'inline-video');
    v.controls = true; v.playsInline = true; v.preload = dataSaver ? 'none' : 'metadata'; v.src = f.data;
    v.style.maxWidth = '100%'; v.style.borderRadius = '12px';
    card.replaceChild(v, thumb);
    attachVideoSpeed(v);
    card.appendChild(col);
    return card;
  }
  const a = el('a', 'drive-btn', 'افتح الملف');
  a.href = f.data; a.download = name; a.target = '_blank'; a.rel = 'noopener';
  col.appendChild(a);
  card.appendChild(col);
  return card;
}
function driveBubble(m) {
  const name = (m.drive && m.drive.name) || m.text || 'ملف';
  const card = el('div', 'drive-card');
  const thumb = el('div', 'file-thumb');
  thumb.appendChild(el('span', 'file-ext', fileExt(name)));
  card.appendChild(thumb);
  const col = el('div', 'drive-col');
  col.appendChild(el('div', 'drive-name', name));
  const size = fmtSize(m.drive && m.drive.size);
  col.appendChild(el('div', 'drive-meta', size ? size + ' · درايف' : 'درايف'));
  const mime = (m.drive && m.drive.mime) || '';
  const kind = mime.startsWith('video') ? 'video' : mime.startsWith('image') ? 'image' : 'file';
  const btn = el('button', 'drive-btn', kind === 'video' ? 'شغّل الفيديو' : kind === 'image' ? 'اعرض الصورة' : 'تنزيل من درايف');
  btn.type = 'button';
  btn.onclick = () => (kind === 'file' ? driveDownload(m.drive, btn) : openDriveMedia(m.drive, btn));
  col.appendChild(btn);
  card.appendChild(col);
  return card;
}

$('#attach-btn').addEventListener('click', () => $('#file-input').click());
if (document.getElementById('send-contact-row')) document.getElementById('send-contact-row').addEventListener('click', () => { closeSheets(); openContactPicker(); });
const albumInput = document.getElementById('album-input');
if (albumInput) albumInput.addEventListener('change', (ev) => {
  const fs = Array.from(ev.target.files || []);
  ev.target.value = '';
  closeSheets();
  sendAlbum(fs);
});
$('#file-input').addEventListener('change', (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  previewThenSend(f);
});

/* the name follows the bytes: a PNG stays .png, a re-encoded photo becomes .jpg */
function imageName(name, mime) {
  const base = String(name || 'صورة').replace(/\.[A-Za-z0-9]+$/, '');
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  return base + ext;
}

async function sendFileBlob(f, caption, once) {
  if (!f || !activeChat) return;
  const { id, peerUid } = activeChat;
  const isImg = String(f.type || '').startsWith('image/');
  /* «تُفتح مرة واحدة»: الصورة/الفيديو مابيتحطوش جوه الرسالة، البايتات بتروح مستند لوحدها
     علشان الفقاعة تقفل قبل الفتح ومتبانش صورة جاهزة في الشات. */
  const onceMedia = !!once && (isImg || String(f.type || '').startsWith('video/'));
  try {
    let data, mime = f.type || 'application/octet-stream';
    if (isImg) { const small = await shrinkImage(f); data = small.data; mime = small.mime; }
    else { data = await readAsDataUrl(f); }
    if (data.length > INLINE_MAX) {
      return toast('الملف ده كبير على الإرسال جوه الشات' + (fmtSize(f.size) ? ' (' + fmtSize(f.size) + ')' : '') + ' — الحد حوالي ٥٠٠ كيلو');
    }
    rememberContact(peerUid);
    const msgRef = doc(collection(db, 'chats', id, 'messages'));
    /* an image keeps its bytes in the message itself, so the other side sees a picture straight away
       instead of a file card it has to open. Everything else still gets its own payload document. */
    const name = isImg ? imageName(f.name, mime) : f.name;
    if (!isImg || onceMedia) {
      // payload first, for the same reason as a voice note
      await setDoc(doc(db, 'fileNotes', msgRef.id), {
        data, name, mime, size: Number(f.size || 0), from: me.uid, chatId: id, members: chatMembers(peerUid), ts: serverTimestamp(),
      });
    }
    try {
      await setDoc(msgRef, {
        from: me.uid, type: 'file', text: (caption && String(caption).trim()) || (isImg && !onceMedia ? '' : name),
        file: (isImg && !onceMedia)
          ? { name, mime, size: Number(f.size || 0), data }
          : { name, mime, size: Number(f.size || 0), fileId: msgRef.id },
        ...(onceMedia ? { once: true } : {}),
        ...(camFilter ? { vf: camFilter } : {}),
        ts: serverTimestamp(),
      });
    } catch (e) {
      if (!isImg || onceMedia) await deleteDoc(doc(db, 'fileNotes', msgRef.id)).catch(() => {});
      throw e;
    }
    await touchChat(id, peerUid, { lastMessage: onceMedia ? '🔒 وسائط تُفتح مرة واحدة' : (isImg ? '🖼 ' : '📎 ') + ((caption && String(caption).trim()) || name), hasMedia: true, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    toast('اتبعت');
  } catch (e) {
    console.error('inline file', e);
    toast('الملف مابعتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

/* Nothing leaves the device until the user has seen it: a preview with a caption, then send. */
function previewThenSend(f) {
  if (!f) return;
  const url = URL.createObjectURL(f);
  const isImg = String(f.type || '').startsWith('image/');
  const isVid = String(f.type || '').startsWith('video/');
  const media = isImg
    ? '<img src="' + url + '" alt="" style="max-width:100%;max-height:42vh;border-radius:12px;display:block;margin:0 auto 10px">'
    : isVid
      ? '<video src="' + url + '" controls playsinline style="max-width:100%;max-height:42vh;border-radius:12px;display:block;margin:0 auto 10px"></video>'
      : '<p class="muted small">' + esc(f.name) + ' — ' + esc(fmtSize(f.size) || '') + '</p>';
  /* الصورة بتتصغّر قبل الإرسال، فحجمها الأصلي مش سبب يمنعها: الحد ده للملفات اللي بتتبعت بايتاتها زي ما هي.
     كل صورة موبايل عادية أكبر من ٥٠٠ كيلو، وكانت بتتقفل هنا رغم إن السطر فوقها بيقول إنها هتتصغّر. */
  const tooBig = !isImg && Number(f.size || 0) > 500000;
  const sizeLine = '<p class="muted small file-size-line">الحجم: ' + esc(fmtSize(f.size) || '؟') +
    (isImg ? ' — هيتصغّر تلقائيًا قبل الإرسال' : '') +
    (tooBig ? ' — أكبر من حد الشات (٥٠٠ كيلو) فمش هينفع يتبعت' : '') + '</p>';
  openModal('ابعت الملف؟',
    media + sizeLine +
    '<label class="field"><span>كابشن (اختياري)</span><input id="preview-caption" type="text" maxlength="300" placeholder="اكتب حاجة مع الملف"></label>' +
    ((isImg || isVid) ? '<label class="toggle-row"><input type="checkbox" id="preview-once"> <span>تُفتح مرة واحدة — الطرف التاني يفتحها مرة واحدة وبعدها تتقفل</span></label>' : ''),
    'إرسال', async () => {
      const cap = (document.getElementById('preview-caption') || {}).value || '';
      const onceEl = document.getElementById('preview-once');
      const once = !!(onceEl && onceEl.checked);
      closeModal();
      URL.revokeObjectURL(url);
      await sendFileBlob(f, cap, once);
    });
  if (tooBig) {
    const ok = document.getElementById('modal-ok');
    if (ok) {
      ok.disabled = true;
      ok.setAttribute('aria-disabled', 'true');
      ok.textContent = 'الملف كبير';
      ok.style.opacity = '.5';
      ok.style.pointerEvents = 'none';
    }
    const hint = document.querySelector('.file-size-line');
    if (hint) hint.innerHTML += '<br><b>لازم تصغّر الملف أو تختار ملف تاني قبل الإرسال.</b>';
  }
}

/* ---------------- camera capture: a photo, or a short clip, taken inside the app ---------------- */
const CAM_VIDEO_MAX_BYTES = 525000;   // the base64 of this still fits one Firestore document
const CAM_VIDEO_MAX_MS = 10000;

if ($('#cam-photo-row')) $('#cam-photo-row').addEventListener('click', () => { closeSheets(); openInAppCamera('photo'); });
if ($('#cam-photo')) $('#cam-photo').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (f) previewThenSend(f);
});

async function recordCameraVideo() {
  closeSheets();
  if (!activeChat) return;
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: true });
  } catch (e) {
    const explained = mediaTrouble(e, 'video');
    if (!explained) toast('محتاج إذن الكاميرا والمايك — من إعدادات التطبيق');
    return;
  }
  const chunks = [];
  let rec = null;
  try { rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 350000, audioBitsPerSecond: 24000 }); }
  catch (e) { try { rec = new MediaRecorder(stream, { videoBitsPerSecond: 350000 }); } catch (e2) { toast('التسجيل مش متاح على الجهاز ده'); stream.getTracks().forEach((t) => t.stop()); return; } }
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const started = Date.now();
  let stopTimer = null;

  const bar = recBar();
  bar.hidden = false;
  bar.classList.add('video-rec');
  bar.innerHTML = '<span class="rec-time" id="rec-time">0:00 / 0:10</span>' +
    '<button type="button" class="rec-btn danger" id="rec-cancel" aria-label="إلغاء">✕</button>' +
    '<button type="button" class="rec-btn go" id="rec-send" aria-label="إرسال">إرسال</button>';
  bar.querySelector('#rec-cancel').addEventListener('click', (ev) => { ev.preventDefault(); cancel(); });
  bar.querySelector('#rec-send').addEventListener('click', (ev) => { ev.preventDefault(); finish(); });
  const tick = setInterval(() => {
    const secs = Math.min(CAM_VIDEO_MAX_MS / 1000, (Date.now() - started) / 1000);
    const t = bar.querySelector('#rec-time');
    if (t) t.textContent = fmtSecs(Math.floor(secs)) + ' / 0:10';
    if (Date.now() - started >= CAM_VIDEO_MAX_MS) finish();
  }, 250);

  let done = false;
  const teardown = () => { clearInterval(tick); clearTimeout(stopTimer); try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {} bar.hidden = true; bar.innerHTML = ''; bar.classList.remove('video-rec'); };
  const cancel = () => { if (done) return; done = true; try { rec.stop(); } catch (e) {} teardown(); toast('اتلغى التسجيل'); };
  function finish() {
    if (done) return;
    done = true;
    rec.addEventListener('stop', async () => {
      teardown();
      const blob = new Blob(chunks, { type: 'video/webm' });
      if (blob.size < 2000) return toast('الفيديو قصير أوي');
      if (blob.size > CAM_VIDEO_MAX_BYTES) return toast('الفيديو طويل — خليه أقصر من ١٠ ثواني');
      const file = new File([blob], 'فيديو-' + Date.now() + '.webm', { type: 'video/webm' });
      previewThenSend(file);
    }, { once: true });
    try { rec.stop(); } catch (e) { teardown(); }
  }
  rec.start(250);
  toast('بنسجل فيديو — ١٠ ثواني كحد أقصى');
}
if ($('#cam-video-row')) $('#cam-video-row').addEventListener('click', () => { closeSheets(); openInAppCamera('video'); });

/* Presence is a heartbeat, not a flag: the app says it is here every 20 seconds while it is
   visible, and anything older than 70 seconds counts as offline. A crashed tab, a lost network or
   a locked screen therefore goes offline by itself instead of staying «متصل» forever. */
const PRESENCE_BEAT_MS = 60000;
const PRESENCE_FRESH_MS = 130000;
let presenceTimer = null;
let chatPresenceHidden = {};   // مين خبّى آخر ظهوره في المحادثة الحالية

function lastSeenMs(p) {
  const v = p && p.lastSeen;
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (v.toMillis) return v.toMillis();
  if (v.seconds) return v.seconds * 1000;
  return 0;
}
function isOnlineNow(p) {
  if (!p || !p.online) return false;
  const at = lastSeenMs(p);
  return !!at && (Date.now() - at) < PRESENCE_FRESH_MS;
}
function fmtLastSeen(p) {
  const at = lastSeenMs(p);
  if (!at) return 'آخر ظهور غير معروف';
  const d = new Date(at);
  const now = new Date();
  const time = d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay) return 'آخر ظهور الساعة ' + time;
  if (d.toDateString() === y.toDateString()) return 'آخر ظهور أمس ' + time;
  return 'آخر ظهور ' + d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' }) + ' ' + time;
}
function presenceLabel(p) {
  if (p && p.hideLastSeen) return 'مخفي';
  return isOnlineNow(p) ? 'متصل دلوقتي' : fmtLastSeen(p);
}
window.__presenceLabel = presenceLabel;

/* «إخفاء آخر ظهور» = خصوصية حقيقية: لما الإعداد مفعّل مبنكتبش lastSeen على السيرفر خالص
   (null)، وبنعلّم hideLastSeen عشان الناس تشوف «مخفي». الإعداد مبقاش بيخفي عن المستخدم
   آخر ظهور الناس — ده كان مقلوب. */
function presenceWrite(v) {
  const hide = !!(ux && ux.nolastseen);
  const payload = { online: v, hideLastSeen: hide, lastSeen: hide ? null : serverTimestamp() };
  return saveProfile(me.uid, payload).catch(() => {});
}
function setPresence(on) {
  clearInterval(presenceTimer);
  const write = (v) => presenceWrite(v);
  if (on) { write(true); presenceTimer = setInterval(() => write(true), PRESENCE_BEAT_MS); }
  else { write(false); }
}
document.addEventListener('visibilitychange', () => {
  if (!me) return;
  if (!document.hidden) { try { if (lockDue()) showLock(); } catch (e) {} }
  if (document.hidden) { clearInterval(presenceTimer); saveProfile(me.uid, { online: false, lastSeen: serverTimestamp() }).catch(() => {}); }
  else { setPresence(true); }
});
window.addEventListener('pagehide', () => {
  if (!me) return;
  clearInterval(presenceTimer);
  saveProfile(me.uid, { online: false, lastSeen: serverTimestamp() }).catch(() => {});
});
window.addEventListener('beforeunload', () => {
  if (!me) return;
  saveProfile(me.uid, { online: false, lastSeen: serverTimestamp() }).catch(() => {});
});

/* ------------------------------------------------------------------ calls */
// ?relay=1 adds a public test TURN relay and forces every candidate through it, so a call can be
// proven over a relay (and diagnosed) without touching the production config.
const RELAY_TEST = new URLSearchParams(location.search).get('relay') === '1';
const TURN_TEST_SERVERS = [{
  urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'],
  username: 'openrelayproject',
  credential: 'openrelayproject',
}];
// Cloudflare Worker that vends short-lived TURN credentials (see cloudflare/turn-worker.js).
// Empty until the Worker is deployed; with it empty calls stay STUN-only, as before.
const TURN_WORKER_URL = 'https://dchat-turn.drakwlaalhakmalazm.workers.dev/';
const PUSH_WORKER_URL = 'https://script.google.com/macros/s/AKfycbykSKaRwGpYgDUqmJHikznDbV0RefLJoH6T_uQi4UoAM7b6jzLJPAvcpi-GXnzAfwOZ/exec';

// A call on Egyptian mobile data sits behind carrier-grade NAT, where one relay is a coin
// flip. These public relays are free, take no account, and are always in the list.
const PUBLIC_TURN_SERVERS = [
  {
    urls: [
      'turn:openrelay.metered.ca:3478?transport=udp',
      'turn:openrelay.metered.ca:3478?transport=tcp',
      'turn:openrelay.metered.ca:443?transport=tcp',
      'turn:openrelay.metered.ca:80?transport=tcp',
      'turns:openrelay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
];

const RTC_CONFIG = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:global.stun.twilio.com:3478' },
    ...PUBLIC_TURN_SERVERS,
    ...(RELAY_TEST ? TURN_TEST_SERVERS : []),
  ],
  iceCandidatePoolSize: 4,
  ...(RELAY_TEST ? { iceTransportPolicy: 'relay' } : {}),
};

// Ask the Worker for fresh relay credentials. Failure is not fatal: the call
// falls back to STUN-only, which works whenever both sides are not behind
// symmetric NAT.
async function loadIceServers() {
  if (!TURN_WORKER_URL) return false;
  try {
    const r = await fetch(TURN_WORKER_URL, { method: 'POST', cache: 'no-store' });
    if (!r.ok) { console.warn('turn worker', r.status); return false; }
    const d = await r.json();
    if (Array.isArray(d.iceServers) && d.iceServers.length) {
      RTC_CONFIG.iceServers = d.iceServers.concat(PUBLIC_TURN_SERVERS);
      window.__iceSource = 'worker';
      return true;
    }
  } catch (e) { console.warn('turn worker failed', e && e.message); }
  window.__iceSource = 'stun-only';
  return false;
}

window.__dcLoadIce = () => loadIceServers();
window.__dcIce = () => {
  try {
    const turn = (RTC_CONFIG.iceServers || []).filter((x) => String(x.urls || '').indexOf('turn') === 0).length;
    return JSON.stringify({ src: window.__iceSource || 'none', turn: turn, total: (RTC_CONFIG.iceServers || []).length });
  } catch (e) { return 'ERR'; }
};

let pc = null;
let localStream = null;
let remoteStream = null;
let call = null;           // { id, role:'caller'|'callee', peerUid, kind, peerName, peerPhoto }
let callDocUnsub = null;
let iceUnsub = null;
let pendingIce = [];
let incomingUnsub = null;
let ringTimer = null;
let giveUpTimer = null;
const CALL_GIVE_UP_MS = 10 * 60 * 1000;   // ten minutes of ringing is long enough
function startGiveUpTimer() {
  clearTimeout(giveUpTimer);
  giveUpTimer = setTimeout(() => {
    if (callStartTs) return;                 // media arrived: it connected, nothing to give up on
    setCallStatus('محدش رد دلوقتي، جرّب تاني بعدين');
    toast('محدش رد دلوقتي، جرّب تاني بعدين');
    if (call) { try { updateDoc(doc(db, 'calls', call.id), { status: 'missed' }).catch(() => {}); } catch (e) {} }
    setTimeout(() => endCall(), 2500);
  }, CALL_GIVE_UP_MS);
}
let callTimer = null;
let callStartTs = 0;
let muted = false;
let camOff = false;
let facing = 'user';

function initCalls() {
  sweepStaleCalls();
  if (incomingUnsub) incomingUnsub();
  const q = query(collection(db, 'calls'), where('members', 'array-contains', me.uid));
  incomingUnsub = listen(q, (snap) => {
    snap.docChanges().forEach(async (ch) => {
      if (ch.type !== 'added' && ch.type !== 'modified') return;
      const d = ch.doc.data();
      if (d.to !== me.uid) return;
      if (d.status !== 'ringing') return;
      if (!d.offer) return;
      const created = d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : 0;
      if (created && Date.now() - created > 60000) {        // ring left behind by a dead caller
        updateDoc(doc(db, 'calls', ch.doc.id), { status: 'missed' }).catch(() => {});
        return;
      }
      if (call && call.id === ch.doc.id) return;
      if (call) return; // busy
      const p = await loadProfile(d.from);
      showIncoming({ id: ch.doc.id, from: d.from, kind: d.kind || 'audio', offer: d.offer, peer: p });
    });
  }, (e) => {
    console.error('incoming', e); toast('الإشعارات مش شغالة: ' + e.code);
    setTimeout(() => { try { initCalls(); } catch (_) {} }, 4000);   // reconnect instead of going quiet
  });
}

function demoStream(kind) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480;
  const ctx = c.getContext('2d');
  let f = 0;
  setInterval(() => {
    f++;
    ctx.fillStyle = '#0b1220'; ctx.fillRect(0, 0, 640, 480);
    ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 90px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(String(f % 100), 320, 250);
    ctx.font = '28px sans-serif'; ctx.fillStyle = '#8fa2c4';
    ctx.fillText('DEMO MEDIA', 320, 320);
  }, 100);
  const stream = c.captureStream(15);
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const osc = ac.createOscillator(); const dst = ac.createMediaStreamDestination();
  osc.frequency.value = 440; osc.connect(dst); osc.start();
  dst.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  if (kind !== 'video') stream.getVideoTracks().forEach((t) => stream.removeTrack(t));
  return stream;
}

// A camera that Android has already refused will never prompt again from the page: only the
// app's own settings page can undo it, and only the native side can open that. Say so, once,
// with a button — instead of repeating a message that leads nowhere.
function mediaTrouble(err, kind) {
  const name = (err && (err.name || err.code)) || 'unknown';
  try {
    const u = auth.currentUser;
    if (u) setDoc(doc(db, 'users', u.uid, 'private', 'me'),
      { mediaDiag: { kind, name: String(name), msg: String((err && err.message) || '').slice(0, 200), at: Date.now() } }, { merge: true }).catch(() => {});
  } catch (e) {}
  const np = window.NativePerms;
  const blocked = String(name).indexOf('NotAllowed') >= 0 || String(name) === 'PermissionDeniedError';
  const denied = blocked && np && np.state ? np.state(kind === 'video' ? 'camera' : 'mic') !== 'granted' : blocked;
  if (denied && np && np.openSettings) {
    openModal(kind === 'video' ? 'الكاميرا مقفولة' : 'المايك مقفول', `
      <p class="muted small" style="line-height:1.6;margin:0">
        ${kind === 'video' ? 'الكاميرا' : 'المايك'} مقفول من إعدادات الموبايل، ومش هيسألك تاني لوحده.<br>
        افتح إعدادات التطبيق وفعّل الإذن، وبعدين جرّب تاني.
      </p>`, 'افتح الإعدادات', async () => {
      closeModal();
      try { np.openSettings(); } catch (e) {}
    });
    return true;
  }
  return false;
}

async function getMedia(kind) {
  if (new URLSearchParams(location.search).get('demo') === '1') return demoStream(kind);
  const constraints = kind === 'video'
    ? { audio: { ...micProc() }, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } }
    : { audio: { ...micProc() }, video: false };
  return navigator.mediaDevices.getUserMedia(constraints);
}

function newPeerConnection(peerUid) {
  const conn = new RTCPeerConnection(RTC_CONFIG);
  remoteStream = new MediaStream();
  $('#remote-video').srcObject = remoteStream;
  conn.ontrack = (ev) => {
    ev.streams[0].getTracks().forEach((t) => remoteStream.addTrack(t));
    const rv = $('#remote-video');
    rv.muted = false;
    rv.classList.add('on');
    $('#call-avatar-wrap').style.display = 'none';
    rv.play().catch(() => {});
    ev.track.onunmute = () => rv.play().catch(() => {});
  };
  conn.onicecandidate = (ev) => {
    if (!ev.candidate || !call) return;
    addDoc(collection(db, 'calls', call.id, 'ice'), {
      from: me.uid, candidate: ev.candidate.toJSON(), at: serverTimestamp()
    }).catch(() => {});
  };
  window.__pc = conn;
  conn.oniceconnectionstatechange = () => {
    if (!pc || !call) return;
    const st = conn.iceConnectionState;
    if (st === 'checking' && !callStartTs) setCallStatus('بيحاول يتصل…');
    else if (st === 'failed') callFailed();
  };
  conn.onconnectionstatechange = () => {
    if (!pc || !call) return;
    const st = pc.connectionState;
    const ice = conn.iceConnectionState;
    if (st === 'connected' || ice === 'connected' || ice === 'completed') {
      callFailedShown = false;
      setCallStatus('متصلة', true);
      if (!callStartTs) { callStartTs = Date.now(); startCallTimer(); }
      return;
    }
    if (st === 'disconnected' || ice === 'disconnected') { setCallStatus('الاتصال اتقطع، بنحاول تاني…'); return; }
    if (st === 'failed' || ice === 'failed') callFailed();
  };
  return conn;
}

function watchIce() {
  if (iceUnsub) iceUnsub();
  iceUnsub = listen(collection(db, 'calls', call.id, 'ice'), (snap) => {
    snap.docChanges().forEach(async (ch) => {
      if (ch.type !== 'added') return;
      const d = ch.doc.data();
      if (d.from === me.uid) return;
      if (!pc) return;
      if (!pc.remoteDescription) { pendingIce.push(d.candidate); return; }
      try { await pc.addIceCandidate(d.candidate); } catch (e) { /* ignore */ }
    });
  });
}
async function flushIce() {
  if (!pc) return;
  for (const c of pendingIce) { try { await pc.addIceCandidate(c); } catch (e) {} }
  pendingIce = [];
}

// tells the Android shell when a call screen is up, so the app lock never blocks it
function nativeCall(v) { try { window.NativeLock && window.NativeLock.setCallActive(!!v); } catch (e) {} }

function blurKeyboard() {
  try {
    const a = document.activeElement;
    if (a && a.blur) a.blur();
  } catch (e) {}
}

function setCallAvatar(peer) {
  const box = $('#call-avatar');
  box.textContent = '';
  const url = peer?.photoURL;
  if (url) {
    const im = document.createElement('img');
    im.src = url; im.alt = '';
    box.appendChild(im);
  } else {
    const n = String(peer?.name || 'م').trim();
    box.textContent = n.charAt(0);
  }
}


// The Android shell hands us the FCM token; store it on the user's profile so the
// push Worker can find it. Re-sent on every launch, so a rotated token replaces the old one.
window.__pushDiag = async (note) => {
  const u = auth.currentUser;
  if (!u || me?.uid !== u.uid || deviceSession?.leaving) return;
  const bridge = !!(window.NativeBridge || window.NativePush);
  let got = '';
  try { got = window.NativePush && window.NativePush.getToken ? (window.NativePush.getToken() || '') : ''; } catch (e) { got = 'ERR ' + e; }
  try {
    await setDoc(doc(db, 'users', u.uid, 'private', 'me'), {
      pushDiag: {
        at: Date.now(), note: String(note || '').slice(0, 120),
        hasBridge: bridge, hasPushBridge: !!window.NativePush,
        tokenLen: (got || '').length, tokenHead: (got || '').slice(0, 8),
        pageToken: (window.__fcmToken || '').slice(0, 8),
        saved: (window.__pushTokenSaved || '').slice(0, 8),
        ua: navigator.userAgent.slice(0, 160),
        ver: (window.NativePush && window.NativePush.getVersion ? window.NativePush.getVersion() : ''),
      },
    }, { merge: true });
  } catch (e) { console.warn('diag failed', String(e)); }
};
window.__setPushToken = async (tok, force) => {
  if (tok) window.__fcmToken = tok;
  const u = auth.currentUser;
  const t = tok || window.__fcmToken || (window.NativePush && window.NativePush.getToken ? window.NativePush.getToken() : '');
  if (!u || !t || me?.uid !== u.uid || deviceSession?.leaving) return;
  if (!force && window.__pushTokenSaved === t) return;
  try {
    await setDoc(doc(db, 'users', u.uid, 'private', 'me'), { pushToken: t, pushTokenAt: Date.now() }, { merge: true });
    window.__pushTokenSaved = t;
    window.__pushDiag('saved');
  } catch (e) { console.warn('push token save failed', e && e.message); }
};
// The shell may have the token before this script runs, so ask it a few times.
setTimeout(() => window.__pushDiag('boot'), 900);
setTimeout(() => window.__setPushToken(), 1500);
setTimeout(() => window.__setPushToken(), 6000);
// Keep asking the shell for the token until the profile has it; cheap and idempotent.
const pushPoll = setInterval(() => {
  if (window.__pushTokenSaved) { clearInterval(pushPoll); return; }
  window.__setPushToken();
}, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) window.__setPushToken(); });
// If the shell handed a token before sign-in finished, save it once the user is known.

function showCallUI() {
  nativeCall(true);
  startCallStats();
  blurKeyboard();   // a soft keyboard shrinks the viewport and squeezes the call screen
  show('#screen-call');
  $('#call-name').textContent = call.peer?.name || call.label || 'مستخدم';
  setCallAvatar(call.peer);
  $('#call-avatar-wrap').style.display = 'flex';
  $('#remote-video').classList.remove('on');
  $('#incoming-actions').hidden = true;
  $('#end-btn').style.display = '';
  $('#mute-btn').classList.remove('off');
  $('#cam-btn').classList.toggle('off', call.kind !== 'video');
  $('#flip-btn').style.display = call.kind === 'video' ? '' : 'none';
  $('#local-video').classList.toggle('on', call.kind === 'video');
}

// A dead call used to keep the word «متصلة» on screen. Say what actually happened.
let callFailedShown = false;
function callFailed() {
  if (callFailedShown) return;
  callFailedShown = true;
  setCallStatus('المكالمة مش راضية تتوصل — جرّب على واي فاي أو تاني');
  setTimeout(() => { if (call) endCall(true); }, 2500);
}

function setCallStatus(txt, connected) {
  $('#call-status').textContent = txt;
  if (connected && call?.kind === 'video' && remoteStream && remoteStream.getVideoTracks().length) {
    $('#call-avatar-wrap').style.display = 'none';
    $('#remote-video').classList.add('on');
  }
}
let mediaWatch = null;
const MEDIA_TIMEOUT_MS = 20000;

function mediaFailed() {
  clearInterval(mediaWatch);
  mediaWatch = null;
  if (!call || callStartTs) return;
  setCallStatus('المكالمة مش راضية تتوصل — جرّب على واي فاي أو تاني');
  setTimeout(() => { if (call && !callStartTs) endCall(true); }, 5000);
}

function startMediaWatch(conn) {
  clearInterval(mediaWatch);
  const started = Date.now();
  try {
    conn.addEventListener('iceconnectionstatechange', () => {
      if (conn.iceConnectionState === 'failed') mediaFailed();
    });
  } catch (e) {}
  mediaWatch = setInterval(async () => {
    try {
      const st = await conn.getStats();
      let bytes = 0;
      st.forEach((r) => { if (r.type === 'inbound-rtp') bytes += r.bytesReceived || 0; });
      if (bytes > 0) {
        if (!callStartTs) {
          callStartTs = Date.now();
          setCallStatus('متصلة', true);   // media is flowing: now it is true
          startCallTimer();
        }
        return;
      }
      if (!callStartTs) {
        setCallStatus('بيحاول يتصل…');
        if (Date.now() - started > MEDIA_TIMEOUT_MS) mediaFailed();
      }
    } catch (e) {}
  }, 1000);
}

function startCallTimer() {
  clearInterval(callTimer);
  callTimer = setInterval(() => {
    const s = Math.floor((Date.now() - callStartTs) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('#call-status').textContent = mm + ':' + ss;
  }, 1000);
}

// Wake the other phone: a call only rings when their app is open, so the caller asks the
// push Worker to raise an incoming-call notification on a closed app too.
async function ringPeer(peerUid, kind, name, callId) {
  try {
    const u = auth.currentUser;
    if (!u) return;
    const idToken = await u.getIdToken();
    const res = await fetch(PUSH_WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, callId }),
    });
    console.log('ring push', res.status, await res.text().catch(() => ''));
  } catch (e) { console.warn('ring push failed', e && e.message); }
}

// Tapping an incoming-call notification opens the app straight into the call screen.
window.__openCall = async (callId) => {
  try {
    const snap = await getDoc(doc(db, 'calls', callId));
    if (!snap.exists()) return;
    const d = snap.data();
    if (d.status !== 'ringing') return;
    if (call) return;
    await showIncoming({ id: callId, ...d });
  } catch (e) { console.warn('openCall failed', e && e.message); }
};

async function startCall(kind, peerArg, labelArg) {
  /* الباراميتر بيفوز على المحادثة المفتوحة — «اتصل بآخر محادثة» بيعتمد عليه */
  const peerUid = peerArg || (activeChat && activeChat.peerUid) || '';
  if (!peerUid) { toast('مفيش حد أتصل بيه'); return; }
  if (call) return toast('فيه مكالمة شغالة');
  const peer = await loadProfile(peerUid);
  const callId = doc(collection(db, 'calls')).id;
  call = { id: callId, role: 'caller', peerUid, kind, peer, label: labelArg || (activeChat && activeChat.label) || '' };
  showCallUI();
  startGiveUpTimer();
  setCallStatus('بيرن…');
  const myGen = ++callGen;
  try {
    localStream = await getMedia(kind);
  } catch (e) {
    const explained = mediaTrouble(e, kind);
    setCallStatus(call.kind === 'video' ? 'الكاميرا مقفولة' : 'المايك مقفول');
    if (!explained) toast('من غير إذن الكاميرا والمايك مفيش مكالمة — الإذن من إعدادات التطبيق');
    setTimeout(() => endCall(true), 2500);
    return;
  }
  if (myGen !== callGen || !call) {
    /* المكالمة اتقفلت وانت لسه بتجهز: سيب الميديا تتقفل وامشي */
    try { localStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    localStream = null;
    return;
  }
  await loadIceServers();
  pc = newPeerConnection(peerUid);
  startMediaWatch(pc);
  tuneReceivers(pc);
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  tuneSenders(pc, kind);
  $('#local-video').srcObject = localStream;
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await setDoc(doc(db, 'calls', callId), {
    from: me.uid, to: peerUid, kind, status: 'ringing',
    offer: { type: offer.type, sdp: offer.sdp },
    members: [me.uid, peerUid], createdAt: serverTimestamp(), callerName: myProfile?.name || '',
  });
  ringPeer(peerUid, kind, myProfile?.name || '', callId);
  watchIce();
  callDocUnsub = listen(doc(db, 'calls', callId), async (snap) => {
    const d = snap.data();
    if (!d) return;
    if (d.status === 'accepted' || d.answer) { clearTimeout(ringTimer); }
    if (d.answer && pc && !pc.currentRemoteDescription) {
      await pc.setRemoteDescription(new RTCSessionDescription(d.answer));
      await flushIce();
      setCallStatus('بيحاول يتصل…');   // becomes متصلة only when media bytes arrive
    }
    if (d.status === 'declined') { setCallStatus('مرفوضة'); setTimeout(endCall, 900); }
    if (d.status === 'ended') { setCallStatus('انتهت'); setTimeout(endCall, 400); }
    if (d.status === 'missed') { setCallStatus('مفيش رد'); setTimeout(endCall, 900); }
  });
  ringTimer = setTimeout(async () => {
    if (!callStartTs) { try { await updateDoc(doc(db, 'calls', callId), { status: 'missed' }); } catch (e) {} }
  }, 45000);
}

let incomingCall = null;
async function showIncoming(d) {
  nativeCall(true);
  startCallStats();
  blurKeyboard();
  incomingCall = d;
  call = { id: d.id, role: 'callee', peerUid: d.from, kind: d.kind, peer: d.peer };
  show('#screen-call');
  $('#call-name').textContent = d.peer?.name || 'مستخدم';
  setCallAvatar(d.peer);
  $('#call-avatar-wrap').style.display = 'flex';
  $('#remote-video').classList.remove('on');
  $('#call-status').textContent = d.kind === 'video' ? 'مكالمة فيديو واردة…' : 'مكالمة صوت واردة…';
  $('#end-btn').style.display = 'none';
  $('#incoming-actions').hidden = false;
  callDocUnsub = listen(doc(db, 'calls', d.id), (snap) => {
    const v = snap.data();
    if (!v) return;
    if (v.status === 'ended' || v.status === 'missed' || v.status === 'declined') {
      if (call && call.id === d.id) { cleanupCall(); show('#screen-home'); }   // also when the call had connected
    }
  });
}

$('#accept-btn').addEventListener('click', async () => {
  if (!incomingCall) return;
  const d = incomingCall;
  $('#incoming-actions').hidden = true;
  $('#end-btn').style.display = '';
  $('#local-video').classList.toggle('on', call.kind === 'video');
  setCallStatus('بيفتح…');
  try {
    localStream = await getMedia(call.kind);
  } catch (e) {
    const explained = mediaTrouble(e, call.kind);
    setCallStatus(call.kind === 'video' ? 'الكاميرا مقفولة' : 'المايك مقفول');
    if (!explained) toast('من غير إذن الكاميرا والمايك مفيش مكالمة — الإذن من إعدادات التطبيق');
    setTimeout(() => declineCall(), 2500);
    return;
  }
  await loadIceServers();
  pc = newPeerConnection(d.from);
  startMediaWatch(pc);
  tuneReceivers(pc);
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  tuneSenders(pc, d.kind);
  $('#local-video').srcObject = localStream;
  await pc.setRemoteDescription(new RTCSessionDescription(d.offer));
  await flushIce();
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  clearTimeout(ringTimer);
  await updateDoc(doc(db, 'calls', d.id), { status: 'accepted', answer: { type: answer.type, sdp: answer.sdp } });
  watchIce();
  setCallStatus('بيحاول يتصل…');
});

$('#decline-btn').addEventListener('click', () => declineCall());
async function declineCall() {
  if (!call) return;
  try { await updateDoc(doc(db, 'calls', call.id), { status: 'declined' }); } catch (e) {}
  cleanupCall(); show('#screen-home');
}

$('#end-btn').addEventListener('click', async () => {
  if (call) { try { await updateDoc(doc(db, 'calls', call.id), { status: 'ended', endedAt: serverTimestamp() }); } catch (e) {} }
  cleanupCall(); show(activeChat ? '#screen-chat' : '#screen-home');
});

// Every call leaves a document behind, and an unanswered one stays «ringing» for ever.
// Close it, then drop it and its candidate subcollection.
function purgeCallDoc(id) {
  if (!id) return;
  try {
    getDocs(collection(db, 'calls', id, 'ice')).then((snap) => Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {}))))
      .then(() => deleteDoc(doc(db, 'calls', id)).catch(() => {}))
      .catch(() => {});
  } catch (e) {}
}

// Called once after sign-in: nothing that was left ringing an hour ago should still be ringing.
async function sweepStaleCalls() {
  if (!me) return;
  try {
    const snap = await getDocs(query(collection(db, 'calls'), where('members', 'array-contains', me.uid)));
    const now = Date.now();
    snap.docs.forEach((d) => {
      const v = d.data();
      const created = v.createdAt && v.createdAt.toMillis ? v.createdAt.toMillis() : 0;
      const ended = v.endedAt && v.endedAt.toMillis ? v.endedAt.toMillis() : 0;
      const stale = !created || now - created > 3 * 60 * 1000;
      if (v.status === 'ended' || (v.status === 'ringing' && stale) || (ended && now - ended > 60000)) {
        if (v.status === 'ringing') updateDoc(doc(db, 'calls', d.id), { status: 'ended', endedAt: serverTimestamp() }).catch(() => {});
        purgeCallDoc(d.id);
      }
    });
  } catch (e) { console.warn('sweep calls', e && e.code); }
}

function endCall(mark) {
  clearTimeout(giveUpTimer); giveUpTimer = null;
  const endingId = call ? call.id : null;
  if (mark && call) { try { updateDoc(doc(db, 'calls', call.id), { status: 'ended', endedAt: serverTimestamp() }).catch(() => {}); } catch (e) {} }
  if (endingId) setTimeout(() => purgeCallDoc(endingId), 800);
  callFailedShown = false;
  cleanupCall();
  show(activeChat ? '#screen-chat' : '#screen-home');
}

function logCall() {
  if (!call || !me) return;
  const peer = call.peerUid || call.from || call.peer?.uid;
  if (!peer) return;
  const dur = callStartTs ? Math.max(1, Math.round((Date.now() - callStartTs) / 1000)) : 0;
  const entry = {
    peer, name: call.peer?.name || call.label || '', kind: call.kind || 'audio',
    at: Date.now(), dur, connected: !!callStartTs, role: call.role || 'caller',
  };
  try {
    updateDoc(doc(db, 'users', me.uid, 'private', 'me'), { callLog: arrayUnion(entry) }).catch(() => {});
  } catch (e) {}
  myProfile = myProfile || {};
  const list = Array.isArray(myProfile.callLog) ? myProfile.callLog.slice() : [];
  list.push(entry);
  myProfile.callLog = list.slice(-200);
}

let callGen = 0;
function cleanupCall() {
  callGen++;
  /* مشاركة الشاشة كانت بتفضل شغالة بعد قفل المكالمة، والكاميرا كمان */
  try { if (screenTrack) { screenTrack.stop(); screenTrack = null; } } catch (e) {}
  try { if (camTrackBeforeShare) { camTrackBeforeShare.stop(); camTrackBeforeShare = null; } } catch (e) {}
  logCall();
  stopCallStats();
  nativeCall(false);
  clearInterval(mediaWatch); mediaWatch = null;
  clearTimeout(ringTimer); clearInterval(callTimer);
  callStartTs = 0;
  if (callDocUnsub) { callDocUnsub(); callDocUnsub = null; }
  if (iceUnsub) { iceUnsub(); iceUnsub = null; }
  if (pc) { try { pc.close(); } catch (e) {} pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  remoteStream = null;
  pendingIce = [];
  incomingCall = null;
  call = null;
  muted = false; camOff = false;
  $('#remote-video').classList.remove('on');
  $('#remote-video').srcObject = null;
  $('#local-video').srcObject = null;
  $('#local-video').classList.remove('on');
  $('#mute-btn').classList.remove('off');
  $('#cam-btn').classList.remove('off');
}

$('#audio-call-btn').addEventListener('click', () => startCall('audio'));
$('#video-call-btn').addEventListener('click', () => startCall('video'));

$('#mute-btn').addEventListener('click', () => {
  if (!localStream) return;
  muted = !muted;
  localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  $('#mute-btn').classList.toggle('off', muted);
});
$('#cam-btn').addEventListener('click', () => {
  if (!localStream) return;
  const vids = localStream.getVideoTracks();
  if (!vids.length) return toast('مكالمة صوت مفيش كاميرا');
  camOff = !camOff;
  vids.forEach((t) => { t.enabled = !camOff; });
  $('#cam-btn').classList.toggle('off', camOff);
});

/* flip between the front and back camera without dropping the call */
$('#flip-btn').addEventListener('click', async () => {
  if (!pc || !localStream) return;
  const old = localStream.getVideoTracks()[0];
  if (!old) return toast('مكالمة صوت مفيش كاميرا');
  facing = facing === 'user' ? 'environment' : 'user';
  try {
    const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing } }, audio: false });
    const track = fresh.getVideoTracks()[0];
    if (!track) return;
    const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (sender) await sender.replaceTrack(track); else pc.addTrack(track, localStream);
    old.stop();
    localStream.removeTrack(old);
    localStream.addTrack(track);
    track.enabled = !camOff;
    $('#local-video').srcObject = localStream;
    toast(facing === 'user' ? 'الكاميرا الأمامية' : 'الكاميرا الخلفية');
  } catch (e) {
    facing = facing === 'user' ? 'environment' : 'user';
    toast('مش قادر يبدّل الكاميرا');
  }
});

/* ---------- مشاركة الشاشة: بتبدّل مسار الفيديو بنفس الاتصال، من غير ما المكالمة تقع ---------- */
let screenTrack = null, camTrackBeforeShare = null;
async function startScreenShare() {
  if (!pc) return toast('مفيش مكالمة شغالة');
  if (screenTrack) return stopScreenShare();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    return toast('المتصفح ده مابيدعمش مشاركة الشاشة');
  }
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const t = s.getVideoTracks()[0];
    if (!t) return;
    screenTrack = t;
    const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
      || (pc.getSenders().find((x) => x.track && x.track.kind === 'audio') ? null : null);
    const camNow = localStream ? localStream.getVideoTracks()[0] : null;
    camTrackBeforeShare = camNow || null;
    if (sender) await sender.replaceTrack(t);
    else if (pc) pc.addTrack(t, s);
    if (localStream && camNow) { camNow.enabled = false; }
    const lv = $('#local-video');
    if (lv) lv.srcObject = s;
    $('#share-screen-btn').classList.add('off');
    toast('بتشارك شاشتك — دوس تاني عشان توقف');
    t.addEventListener('ended', () => { stopScreenShare(); });
  } catch (e) {
    toast('مشاركة الشاشة اتلغت');
  }
}
async function stopScreenShare() {
  if (!screenTrack) return;
  try { screenTrack.stop(); } catch (e) {}
  screenTrack = null;
  try {
    const sender = pc ? pc.getSenders().find((x) => x.track && x.track.kind === 'video') : null;
    if (sender && camTrackBeforeShare) await sender.replaceTrack(camTrackBeforeShare);
    if (camTrackBeforeShare) camTrackBeforeShare.enabled = !camOff;
  } catch (e) {}
  const lv = $('#local-video');
  if (lv && localStream) lv.srcObject = localStream;
  const b = $('#share-screen-btn');
  if (b) b.classList.remove('off');
  toast('مشاركة الشاشة وقفت');
}
if ($('#share-screen-btn')) $('#share-screen-btn').addEventListener('click', () => { startScreenShare(); });

/* Android shell hooks */
window.dchatOnResume = () => { if (me) saveProfile(me.uid, { online: true, lastSeen: serverTimestamp() }).catch(() => {}); };
window.dchatOnPause = () => { if (me) saveProfile(me.uid, { online: false, lastSeen: serverTimestamp() }).catch(() => {}); };
window.dchatHasActiveCall = () => !!call;

/* ---------- install the app (PWA install, or the APK on Android) ---------- */
const APK_URL = 'https://github.com/DRACULAEGY/dracula-chat/releases/latest/download/dracula-chat.apk';
let installEvent = null;
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isAndroid = () => /android/i.test(navigator.userAgent);
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

function refreshInstallButton() {
  const btn = $('#install-btn');
  if (btn) btn.hidden = isStandalone();
}

function showInstallHelp() {
  const body = $('#install-help-body');
  if (!body) return;
  if (isIOS()) {
    body.innerHTML = '<ol><li>افتح الموقع في سفاري</li><li>اضغط زر المشاركة (المربع اللي فوقه سهم)</li><li>اختار «إضافة إلى الشاشة الرئيسية»</li></ol>';
  } else if (isAndroid()) {
    body.innerHTML = '<p>لو زر التثبيت مش ظاهر: افتح قائمة كروم (٣ نقط) واختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</p><p>أو نزّل ملف الأبكيه وثبته عادي.</p>';
  } else {
    body.innerHTML = '<p>من قائمة المتصفح اختار «تثبيت D CHAT» أو «تثبيت التطبيق».</p><p>على أندرويد تقدر كمان تنزّل الأبكيه مباشرة.</p>';
  }
  $('#install-help').hidden = false;
}

async function doInstall() {
  if (installEvent) {
    const ev = installEvent;
    installEvent = null;
    ev.prompt();
    try { await ev.userChoice; } catch (e) {}
    refreshInstallButton();
    return;
  }
  if (isAndroid()) { window.location.href = APK_URL; return; }
  showInstallHelp();
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; refreshInstallButton(); });
window.addEventListener('appinstalled', () => { installEvent = null; refreshInstallButton(); toast('اتثبتت على الشاشة الرئيسية'); });
if ($('#install-btn')) $('#install-btn').addEventListener('click', doInstall);
if ($('#install-help-close')) $('#install-help-close').addEventListener('click', () => { $('#install-help').hidden = true; });
refreshInstallButton();

/* ---------- تحديث التطبيق: بانر «في نسخة جديدة» بدل ما المستخدم يفضل على نسخة قديمة ---------- */
function showUpdateBanner(remoteV) {
  let bar = document.getElementById('update-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'update-bar';
    bar.className = 'update-bar';
    bar.innerHTML = '<span class="ub-txt">في نسخة جديدة من التطبيق</span>' +
      '<button id="update-now" class="ub-btn" type="button">تحديث</button>' +
      '<button id="update-later" class="ub-x" type="button" aria-label="بعدين">✕</button>';
    document.body.appendChild(bar);
    const go = document.getElementById('update-now');
    if (go) go.addEventListener('click', async () => {
      go.textContent = 'بنحدّث…';
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
      } catch (e) {}
      location.reload();
    });
    const later = document.getElementById('update-later');
    if (later) later.addEventListener('click', () => { bar.hidden = true; });
  }
  bar.hidden = false;
  window.__updateReady = remoteV || true;
}
window.__showUpdateBanner = showUpdateBanner;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  try {
    const _hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (_hadController) showUpdateBanner('sw'); });
  } catch (e) {}
  const myV = (() => {
    const sc = [...document.querySelectorAll('script[src*="app.js"]')].pop();
    const m = sc && sc.src.match(/app\.js\?v=(\d+)/);
    return m ? Number(m[1]) : 0;
  })();
  const checkUpdate = async () => {
    try {
      const r = await fetch('/index.html?ts=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      const html = await r.text();
      const m = html.match(/app\.js\?v=(\d+)/);
      if (!m) return;
      const live = Number(m[1]);
      if (myV && live > myV) showUpdateBanner(live);
    } catch (e) {}
  };
  window.__checkUpdate = checkUpdate;
  setTimeout(checkUpdate, 12000);
  setInterval(checkUpdate, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
}


/* --------------------------------------------------- batch 3: quick replies + vanishing messages */
let vanishSec = 0;
function vanishLabel(sec) {
  const n = Number(sec || 0);
  if (!n) return 'متتمسحش';
  if (n < 120) return 'دقيقة';
  if (n < 7200) return 'ساعة';
  return '24 ساعة';
}

(function quickReplies() {
  const KEY = 'quickReplies';
  const defaults = ['تمام، هرد عليك بعد شوية', 'مشغول دلوقتي، هرجعلك', 'أيوه موافق', 'لأ مش هينفع', 'هبعتلك التفاصيل حالًا'];
  function list() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return Array.isArray(v) && v.length ? v : defaults.slice(); } catch (e) { return defaults.slice(); }
  }
  function save(arr) { try { localStorage.setItem(KEY, JSON.stringify(arr)); } catch (e) {} }
  const composer = $('#composer');
  if (!composer || $('#quick-btn')) return;
  const btn = el('button', 'attach-btn', '⚡');
  btn.type = 'button';
  btn.id = 'quick-btn';
  btn.setAttribute('aria-label', 'ردود سريعة');
  composer.insertBefore(btn, $('#msg-input'));
  btn.addEventListener('click', () => {
    const items = list();
    openModal('ردود سريعة', `
      <div id="qr-list">${items.map((t, i) => `<button class="btn ghost qr-item" data-i="${i}" type="button" style="margin-top:6px;text-align:right">${String(t).replace(/</g, '&lt;')}</button>`).join('')}</div>
      <label class="field" style="margin-top:10px"><span>رد جديد</span><input id="qr-new" placeholder="اكتب رد جاهز"></label>`, 'أضف', async () => {
      const v = ($('#qr-new') && $('#qr-new').value || '').trim();
      if (v) { const a = list(); a.push(v); save(a); toast('اتضاف'); }
      closeModal();
    });
    document.querySelectorAll('.qr-item').forEach((b) => b.addEventListener('click', () => {
      const t = list()[Number(b.dataset.i)] || '';
      const inp = $('#msg-input');
      if (inp) { inp.value = t; inp.focus(); }
      closeModal();
    }));
  });
})();


/* --------------------------------------------------- تصدير المحادثة */
function exportChat() {
  if (!activeChat || !lastMessagesSnap) return toast('افتح المحادثة الأول');
  const peer = activeChat.label || 'محادثة';
  const rows = [];
  lastMessagesSnap.forEach((d) => {
    const m = d.data();
    const when = m.ts && m.ts.toDate ? m.ts.toDate() : null;
    const stamp = when ? when.toLocaleDateString('en-GB') + ' ' + when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
    const who = m.from === me.uid ? 'أنا' : peer;
    let body = '';
    if (m.deleted) body = '— رسالة محذوفة —';
    else if (m.type === 'location') body = '📍 موقع: ' + (mapsLink(m.lat, m.lon) || 'الموقع مش متاح');
    else if (m.type === 'audio') body = '🎤 رسالة صوتية';
    else if (m.type === 'drive') body = '📎 ' + (m.fileName || 'ملف');
    else body = String(m.text || '');
    rows.push({ stamp, who, body, mine: m.from === me.uid });
  });
  const html = '<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>محادثة ' + peer.replace(/</g, '') + '</title>' +
    '<style>body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#fff;color:#111;margin:0;padding:18px}' +
    'h1{font-size:18px;margin:0 0 4px}.sub{color:#666;font-size:12px;margin-bottom:14px}' +
    '.m{margin:0 0 10px;padding:8px 10px;border-radius:10px;max-width:78%;font-size:14px;line-height:1.5;white-space:pre-wrap;word-wrap:break-word}' +
    '.me{background:#dcf3ff;margin-inline-start:auto}.them{background:#f1f3f6}' +
    '.t{display:block;font-size:11px;color:#667;margin-top:4px}' +
    '@media print{@page{margin:14mm}body{padding:0}}' +
    '</style></head><body>' +
    '<h1>محادثة ' + peer.replace(/</g, '') + '</h1>' +
    '<div class="sub">' + rows.length + ' رسالة — اتصدّرت في ' + new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '</div>' +
    '<button onclick="window.print()" style="margin-bottom:14px;padding:10px 16px;border:0;border-radius:10px;background:#0ea5e9;color:#fff;font-size:14px">احفظ PDF</button>' +
    rows.map((r) => '<div class="m ' + (r.mine ? 'me' : 'them') + '">' + r.body.replace(/</g, '&lt;') + '<span class="t">' + r.who + ' — ' + r.stamp + '</span></div>').join('') +
    '</body></html>';
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); toast('افتح «احفظ PDF» من الصفحة'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = 'chat-' + peer.replace(/[^\w\u0600-\u06FF-]/g, '') + '.html';
  a.click();
  toast('اتنزّل ملف المحادثة');
}


/* --------------------------------------------------- الرد الآلي
   Works while the app is open: a message that arrives in a chat you are not reading
   gets one canned reply, once per chat per hour, and never answers another auto reply. */
let autoMeta = null;
const autoLast = {};
/* خارج أوقات العمل: لو الساعة جوه الشغل، مفيش رد آلي — برّه الشغل بس بيرد */
function inWorkHours(cfg) {
  try {
    const c = cfg || workHoursGet();
    if (!c || !c.from || !c.to) return false;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const a = Number(String(c.from).split(':')[0]) * 60 + Number(String(c.from).split(':')[1] || 0);
    const b = Number(String(c.to).split(':')[0]) * 60 + Number(String(c.to).split(':')[1] || 0);
    if (!isFinite(a) || !isFinite(b)) return false;
    return a <= b ? (cur >= a && cur < b) : (cur >= a || cur < b);
  } catch (e) { return false; }
}
window.__dcInWorkHours = inWorkHours;

async function maybeAutoReply(chats) {
  const cfg = (myProfile && myProfile.autoReply) || null;
  if (!cfg || !cfg.on || !String(cfg.text || '').trim()) { autoMeta = {}; return; }
  if (inWorkHours(null)) { autoMeta = {}; return; }   // جوه ساعات الشغل: مفيش رد آلي
  const prev = autoMeta || {};
  const now = Date.now();
  for (const c of chats) {
    const at = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
    const from = c.lastFrom || '';
    const before = prev[c.id] || {};
    /* «رسالة جديدة» = وقت آخر رسالة اتغير، مش «المرسل اتغير»: لو نفس الطرف بعت تاني
       (الحالة العادية لما محدش بيرد) المقارنة بالمرسل كانت بتخلي الرد الآلي مايشتغلش خالص. */
    const isNew = from && from !== me.uid && at && at !== before.at && (now - at) < 120000;
    /* `lastAuto` كان قفل دايم: بيتكتب مرة ومايتشالش أبدًا، فالرد الآلي بيشتغل مرة واحدة في عمر المحادثة.
       الشرط الوحيد اللي بيمنع التكرار هو `autoLast` (مرة كل ساعة) + إن الرسالة جديدة (آخر دقيقتين). */
    const skip = !isNew || (activeChat && activeChat.id === c.id) || (autoLast[c.id] && now - autoLast[c.id] < 3600000);
    if (skip) continue;
    const peerUid = from;
    if (!peerUid || peerUid === me.uid) continue;
    autoLast[c.id] = now;
    try {
      rememberContact(peerUid);
      await addDoc(collection(db, 'chats', c.id, 'messages'), { from: me.uid, text: String(cfg.text).slice(0, 500), ts: serverTimestamp(), type: 'text', auto: true });
      /* ممنوع نكتب members هنا: في الجروبات كانت بتحط عضوين مكان كل الأعضاء */
      await setDoc(doc(db, 'chats', c.id), {
        lastMessage: String(cfg.text).slice(0, 80),
        lastAt: serverTimestamp(), lastFrom: me.uid, lastAuto: true,
        unread: { [peerUid]: increment(1) },
      }, { merge: true });
    } catch (e) { console.warn('auto reply failed', e && e.message); }
  }
  autoMeta = {};
  chats.forEach((c) => { autoMeta[c.id] = { from: c.lastFrom || '', at: c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0 }; });
}


/* --------------------------------------------------- تصنيف المحادثات: عمل / شخصي */
function tagLabel(v) { return v === 'work' ? 'عمل' : v === 'personal' ? 'شخصي' : 'من غير تصنيف'; }
(function initTagChips() {
  // The chips live behind the home overflow now: the list gets the screen.
  const slot = document.getElementById('tag-chips-slot');
  const bar = document.querySelector('.searchbar');
  if (!slot && !bar) return;
  if (document.getElementById('tag-chips')) return;
  const host = document.createElement('div');
  host.id = 'tag-chips';
  host.className = 'tag-chips';
  if (slot) slot.appendChild(host); else bar.insertAdjacentElement('afterend', host);
  renderTagChips();
})();

/* --------------------------------------------------- 0.3.5: collapsed header + attachments behind the pin */
const IN_APP_WEBVIEW = /; wv\)/.test(navigator.userAgent) || !!window.NativeLock || !!window.NativeBridge;

function closeSheets() {
  ['chat-menu', 'attach-menu', 'home-more'].forEach((id) => { const el = document.getElementById(id); if (el) el.hidden = true; });
}
function toggleSheet(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const willOpen = el.hidden;
  closeSheets();
  el.hidden = !willOpen;
  /* لو أي قايمة عليها display:none مكتوب في التاج، شيله وقت الفتح وإلا مش هتظهر */
  try { el.style.display = willOpen ? '' : 'none'; } catch (e) {}
}
document.addEventListener('click', (ev) => {
  const t = ev.target;
  if (!t.closest || (!t.closest('.sheet') && !t.closest('#chat-menu-btn') && !t.closest('#pin-btn') && !t.closest('#home-more-btn'))) closeSheets();
});
if ($('#home-more-btn')) $('#home-more-btn').addEventListener('click', (ev) => {
  ev.stopPropagation();
  const rows = [];
  const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ctx-row'; b.innerHTML = '<span>' + label + '</span>'; b.onclick = () => { tgClosePanels(); fn(); }; return b; };
  rows.push(mk('محادثة جديدة', () => { const b = document.getElementById('new-chat-btn'); if (b) b.click(); }));
  rows.push(mk('جروب جديد', () => { const b = document.getElementById('new-group-row'); if (b) b.click(); }));
  rows.push(mk('قناة جديدة', () => { closeSheets(); openNewChannel(); }));
  rows.push(mk('الرسائل المحفوظة', () => { const b = document.getElementById('saved-btn'); if (b) b.click(); }));
  rows.push(mk('الأرشيف', () => { const b = document.getElementById('archive-btn'); if (b) b.click(); }));
  rows.push(mk('سجل المكالمات', () => { const b = document.getElementById('home-calllog'); if (b) b.click(); }));
  tgDropdown(rows, ev.currentTarget);
});
if ($('#chat-menu-btn')) $('#chat-menu-btn').addEventListener('click', (ev) => { ev.stopPropagation(); toggleSheet('chat-menu'); });
/* ---------- أدوات المحادثة: تقسيم الفاتورة، الرسايل المثبتة، غير مقروء، إخفاء ---------- */
/* ---------- تقويم المحادثة: شهر بالرسايل والفعاليات، ومنه تروح لليوم ---------- */
function dcDayKey(d) { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
async function openChatCalendar() {
  if (!activeChat) return toast('افتح محادثة الأول');
  const chatId = activeChat.id;
  let docs = [];
  /* التقويم بيعدّ المحادثة كلها — مش نافذة الرسايل المحمّلة */
  let dcCalCapped = false;
  try { docs = await dcHistory(chatId, { max: 5000 }); dcCalCapped = docs.length >= 5000; } catch (e) {}
  if (!docs.length) { try { const r = await dcLastChatDocs(); docs = (r && r.docs) || []; } catch (e) {} }
  /* كل رسالة بتتجمّع على يومها: العدد + أول رسالة في اليوم عشان الزرار يوديك عليها */
  const days = {};
  docs.forEach((d) => {
    const v = d.data(); if (!v) return;
    /* نفس استثناءات القايمة: إعلان اللوحة · رسالة اختفت · رسالة اتشالت عندي —
       من غير كده التقويم بيعدّ رسايل المستخدم مش شايفها في الشات. */
    if (v.type === 'board') return;
    if (v.expiresAt && v.expiresAt < Date.now()) return;
    try { if (hiddenMsgs.has(d.id)) return; } catch (e) {}
    const t = (v.ts && v.ts.toMillis) ? v.ts.toMillis() : (Number(v.ts) || 0);
    if (!t) return;
    const k = dcDayKey(t);
    if (!days[k]) days[k] = { n: 0, firstId: d.id, firstText: String(v.text || (v.type === 'system' ? v.text : '') || '') };
    days[k].n += 1;
  });
  const evs = {};
  try { remindList().filter((x) => x && x.kind === 'event' && x.at).forEach((x) => { const k = dcDayKey(x.at); (evs[k] = evs[k] || []).push(String(x.text || x.note || 'فعالية')); }); } catch (e) {}
  let cur = new Date(); cur.setDate(1);
  const pad = (n) => String(n).padStart(2, '0');
  const draw = () => {
    const y = cur.getFullYear(), m = cur.getMonth();
    const first = new Date(y, m, 1).getDay();            /* ٠ = الأحد */
    const len = new Date(y, m + 1, 0).getDate();
    const today = dcDayKey(Date.now());
    let cells = '';
    for (let i = 0; i < first; i++) cells += '<span></span>';
    for (let d = 1; d <= len; d++) {
      const k = y + '-' + pad(m + 1) + '-' + pad(d);
      const info = days[k], ev = evs[k];
      const badge = info ? '<span style="display:block;font-size:10px;opacity:.85">' + info.n + '</span>' : (ev ? '<span style="display:block;font-size:10px;opacity:.85">•</span>' : '');
      cells += '<button type="button" class="cal-day" data-day="' + k + '" style="min-height:38px;border:0;border-radius:8px;cursor:pointer;background:' +
        (k === today ? 'rgba(79,142,247,.35)' : (info ? 'rgba(255,255,255,.08)' : 'transparent')) + ';color:inherit;font:inherit">' + d + badge + '</button>';
    }
    const head = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">' +
      '<button type="button" class="btn ghost" id="cal-prev" aria-label="الشهر اللي فات">‹</button>' +
      '<b>' + cur.toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' }) + '</b>' +
      '<button type="button" class="btn ghost" id="cal-next" aria-label="الشهر اللي جاي">›</button></div>';
    const grid = '<div id="cal-grid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center">' +
      ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'].map((d) => '<span class="muted small">' + d + '</span>').join('') + cells + '</div>';
    const body = document.getElementById('modal-body');
    if (!body) return;
    body.innerHTML = head + grid + (dcCalCapped ? '<p class="muted small" style="margin:6px 0 0">الأرقام دي على آخر ٥٠٠٠ رسالة في المحادثة.</p>' : '') + '<div id="cal-day-info" class="muted small" style="margin-top:10px">دوس على يوم تشوف رسايله وفعالياته.</div>';
    const prev = document.getElementById('cal-prev'), next = document.getElementById('cal-next');
    if (prev) prev.addEventListener('click', () => { cur = new Date(y, m - 1, 1); draw(); });
    if (next) next.addEventListener('click', () => { cur = new Date(y, m + 1, 1); draw(); });
    body.querySelectorAll('.cal-day').forEach((b) => b.addEventListener('click', () => {
      const k = b.getAttribute('data-day');
      const info = days[k], ev = evs[k];
      const host = document.getElementById('cal-day-info');
      if (!host) return;
      let html = '<b>' + k + '</b><br>';
      html += info ? (info.n + ' رسالة في المحادثة دي') : 'مفيش رسايل محمّلة في اليوم ده';
      if (ev && ev.length) html += '<br>فعاليات: ' + esc(ev.join(' · '));
      if (info && info.firstText) html += '<br><span style="opacity:.8">أول رسالة: ' + esc(info.firstText.slice(0, 60)) + '</span>';
      host.innerHTML = html;
      if (info && info.firstId) {
        const go = document.createElement('button');
        go.type = 'button'; go.className = 'btn ghost'; go.textContent = 'روح لأول رسالة في اليوم ده';
        go.style.marginTop = '8px';
        go.addEventListener('click', () => {
          closeModal();
          const node = document.querySelector('#messages [data-mid="' + info.firstId + '"]');
          if (node) { node.scrollIntoView({ block: 'center' }); node.classList.add('selected'); setTimeout(() => node.classList.remove('selected'), 1500); }
          else toast('اليوم ده مش محمّل في الشات — اسحب لفوق شوية');
        });
        host.appendChild(go);
      }
    }));
  };
  openModal('تقويم المحادثة', '<div class="muted small">بجيب الأيام…</div>', 'تمام', closeModal);
  draw();
}
window.__dcChatCalendar = openChatCalendar;

function chatMenuAct(act) {
  if (!activeChat) return;
  const cid = activeChat.id;
  if (act === 'calendar') { void openChatCalendar(); return; }
  if (act === 'local-pins') { dchatPins(); return; }
  if (act === 'link-gallery') { dchatLinkGallery(); return; }
  if (act === 'tone') { dchatTone(); return; }
  if (act === 'img-alt') { dchatImageAlt(); return; }
  if (act === 'mention-all') {
    const mem = (activeChat.members || []).filter((u) => u && u !== me.uid);
    if (!mem.length) { toast('مفيش أعضاء تانيين في المحادثة'); return; }
    const mts = {};
    mem.forEach((u) => { mts[u] = Date.now(); });
    setDoc(doc(db, 'chats', cid), { mentions: mts }, { merge: true })
      .then(() => toast('اتعمل منشن لـ ' + mem.length + ' عضو — هيشوفوه لما يفتحوا التطبيق'))
      .catch(() => toast('المنشن ماحصلش'));
    return;
  }
  if (act === 'smart-search') { dchatSmartSearch(); return; }
  if (act === 'walkie') { toggleWalkie(); return; }
  if (act === 'cinema') { openCinema(); return; }
  if (act === 'smart-reply') { openSmartReplies(); return; }
  if (act === 'export-txt') { dchatExportText(); return; }
  if (act === 'bill-split') {
    openModal('تقسيم الفاتورة', `
      <label class="field"><span>المبلغ</span><input id="bill-amount" inputmode="decimal" placeholder="0"></label>
      <label class="field"><span>عدد الأفراد</span><input id="bill-people" inputmode="numeric" value="2"></label>
      <p class="muted small" id="bill-out">النصيب: —</p>`, 'ابعت التقسيم', async () => {
      const amt = Number((document.getElementById('bill-amount')?.value || '').replace(/[^0-9.]/g, ''));
      const n = Math.max(1, Number(document.getElementById('bill-people')?.value || 1));
      if (!amt) return toast('اكتب المبلغ');
      const share = (amt / n).toFixed(2);
      closeModal();
      try {
        await addDoc(collection(db, 'chats', cid, 'messages'), {
          from: me.uid, type: 'text', ts: serverTimestamp(),
          text: 'تقسيم الفاتورة: ' + amt + ' على ' + n + ' = ' + share + ' للفرد',
        });
        await touchChat(cid, activeChat.peerUid || null, { lastMessage: 'تقسيم فاتورة' });
        toast('اتبعت التقسيم');
      } catch (e) { toast('التقسيم مابعتش'); }
    });
    const upd = () => {
      const amt = Number((document.getElementById('bill-amount')?.value || '').replace(/[^0-9.]/g, ''));
      const n = Math.max(1, Number(document.getElementById('bill-people')?.value || 1));
      const out = document.getElementById('bill-out');
      if (out) out.textContent = amt ? ('النصيب: ' + (amt / n).toFixed(2) + ' للفرد') : 'النصيب: —';
    };
    setTimeout(() => { ['bill-amount', 'bill-people'].forEach((i) => document.getElementById(i)?.addEventListener('input', upd)); }, 60);
    return;
  }
  if (act === 'pins') {
    const pins = (myPrivate && myPrivate.pins && myPrivate.pins[cid]) || [];
    const body = pins.length
      ? pins.map((p, i) => '<p class="muted small">' + (i + 1) + '. ' + esc((p.text || '').slice(0, 80)) + '</p>').join('')
      : '<p class="muted small">مفيش رسايل مثبتة في المحادثة دي. من ضغطة طويلة على أي رسالة اختار «تثبيت».</p>';
    openModal('الرسايل المثبتة', body, pins.length ? 'شيل الكل' : 'تمام', async () => {
      closeModal();
      if (!pins.length) return;
      try {
        await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { pins: { [cid]: [] } }, { merge: true });
        myPrivate.pins = Object.assign({}, myPrivate.pins, { [cid]: [] });
        toast('اتشالت');
      } catch (e) { toast('مش قادر أشيلها'); }
    });
    return;
  }
  if (act === 'mark-unread') {
    try { localStorage.setItem('unreadMark:' + cid, '1'); } catch (e) {}
    toast('اتعلمت كغير مقروءة');
    if (window.__shellTab) window.__shellTab(activeChat.returnTab || 'chats'); else show('#screen-home');
    setTimeout(() => { try { paintUnreadMarks(); } catch (e) {} }, 500);
    return;
  }
  if (act === 'hide-chat') {
    const list = hiddenChatList();
    if (list.indexOf(cid) < 0) list.push(cid);
    saveHiddenChats(list);
    try { dcAdminLogAdd('إخفاء محادثة: ' + (activeChat.label || activeChat.name || cid).toString().slice(0, 24)); } catch (e) {}
    toast('المحادثة اتخفت — ترجّعها من الإعدادات');
    if (window.__shellTab) window.__shellTab(activeChat.returnTab || 'chats'); else show('#screen-home');
    setTimeout(() => { try { window.__rerenderChats?.(); } catch (e) {} }, 400);
    return;
  }
}
function openHiddenChats() {
  const list = hiddenChatList();
  if (!list.length) return modal('المحادثات المخفية', '<p class="muted small">مفيش محادثات مخفية.</p>');
  const body = list.map((id, i) => {
    const c = (allChats || []).find((x) => x.id === id) || {};
    const peer = (c.members || []).find((u) => u !== me.uid);
    const nm = c.name || (peer && (peerNameCache[peer] || '')) || ('محادثة ' + (i + 1));
    return '<button type="button" class="btn ghost" data-restore="' + esc(id) + '" style="margin-top:8px">' + esc(nm) + '</button>';
  }).join('');
  modal('المحادثات المخفية', '<p class="muted small">دوس على أي محادثة ترجّعها للقايمة.</p>' + body);
  document.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.restore;
    saveHiddenChats(hiddenChatList().filter((x) => x !== id));
    closeModal();
    toast('رجعت للقايمة');
    try { window.__rerenderChats?.(); } catch (e) {}
    setTimeout(() => { try { renderChats(); } catch (e) {} }, 200);
  }));
}
function hiddenChatList() { try { return JSON.parse(localStorage.getItem('hiddenChats') || '[]'); } catch (e) { return []; } }
function saveHiddenChats(l) { try { localStorage.setItem('hiddenChats', JSON.stringify(l.slice(-200))); } catch (e) {} }
function paintUnreadMarks() {
  document.querySelectorAll('#screen-home .row').forEach((r) => {
    const id = r.dataset.chatId || r.getAttribute('data-id');
    if (!id) return;
    const on = !!localStorage.getItem('unreadMark:' + id);
    r.classList.toggle('marked-unread', on);
  });
}
window.__paintUnreadMarks = paintUnreadMarks;
document.querySelectorAll('.sheet-row[data-act]').forEach((row) => {
  row.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const menu = document.getElementById('chat-menu');
    if (menu) menu.hidden = true;
    try { chatMenuAct(row.dataset.act); } catch (e) { toast('مش شغال دلوقتي'); }
  });
});
document.querySelectorAll('.sheet-row[data-for]').forEach((row) => {
  row.addEventListener('click', () => {
    const target = document.getElementById(row.dataset.for);
    closeSheets();
    if (target) target.click();
  });
});
// Voice notes and files no longer touch Drive, so the old reason for hiding them inside the app
// is gone. The mic works there; the file picker still needs the app shell to hand over the chosen
// file, which lands with the next app build — so say that in one line instead of failing silently.
if (IN_APP_WEBVIEW) {
  // The app shell hands the chosen file back now (0.3.8), so files and voice both work in the app.
  const note = $('#attach-note');
  if (note) note.hidden = true;
}

/* --------------------------------------------------- 0.3.5: voice notes as a real bubble, no native controls */
const voicePeaks = new Map();
let liveVoice = null;   // { audio, btn, bars, dur, msg }

async function peaksFor(src) {
  if (voicePeaks.has(src)) return voicePeaks.get(src);
  const N = 30;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const buf = await (await fetch(src)).arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf);
    const ch = decoded.getChannelData(0);
    const step = Math.max(1, Math.floor(ch.length / N));
    const raw = [];
    for (let i = 0; i < N; i++) {
      let peak = 0;
      for (let j = 0; j < step; j += 4) { const v = Math.abs(ch[i * step + j] || 0); if (v > peak) peak = v; }
      raw.push(peak);
    }
    const max = Math.max.apply(null, raw.concat([0.01]));
    const norm = raw.map((p) => Math.max(0.14, p / max));
    if (ctx.close) ctx.close();
    voicePeaks.set(src, norm);
    return norm;
  } catch (e) {
    const flat = new Array(N).fill(0.32);
    voicePeaks.set(src, flat);
    return flat;
  }
}

/* ---------- مين سمع الفويس: بيتسجل على وثيقة المحادثة لأن الرسالة نفسها للساند بس ---------- */
const voiceHeardDone = new Set();
async function markVoiceHeard(m, midIn) {
  if (!activeChat || !m) return;
  const mid = String(midIn || m.id || '');
  if (!mid) return;
  if (m.from === me.uid) return;
  const key = mid + ':' + me.uid;
  if (voiceHeardDone.has(key)) return;
  const already = chatMeta && chatMeta.voiceHeard && chatMeta.voiceHeard[mid] && chatMeta.voiceHeard[mid][me.uid];
  if (already) { voiceHeardDone.add(key); return; }
  voiceHeardDone.add(key);
  const ref = doc(db, 'chats', activeChat.id);
  try { await updateDoc(ref, new FieldPath('voiceHeard', mid, me.uid), Date.now()); }
  catch (e) {
    // the field may not exist yet — create the map, then the leaf
    try { await setDoc(ref, { voiceHeard: { [mid]: { [me.uid]: Date.now() } } }, { merge: true }); }
    catch (e2) { voiceHeardDone.delete(key); }
  }
}
window.__markVoiceHeard = markVoiceHeard;

function voiceHeardLine(m, midIn) {
  if (!m || m.from !== me.uid) return null;
  const meta = chatMeta || {};
  const _mid = String(midIn || m.id || '');
  if (!_mid) return null;
  const heardMap = (meta.voiceHeard && meta.voiceHeard[_mid]) || {};
  const others = (meta.members || []).filter((u) => u && u !== me.uid);
  if (!others.length) return null;
  const n = others.filter((u) => heardMap[u]).length;
  const d = el('div', 'vn-heard', n ? ('سمعها ' + n + ' من ' + others.length) : 'لسه محدش سمعها');
  return d;
}

function voiceBubble(m, midIn) {
  const wrap = el('div', 'voice-note');
  const btn = el('button', 'vn-play', '');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'تشغيل');
  btn.textContent = '▶';
  const mid = el('div', 'vn-mid');
  const wave = el('div', 'vn-wave');
  const dur = el('span', 'vn-dur', fmtSecs(Number(m.secs) || 0));
  const speed = el('button', 'vn-speed', '1×');
  speed.type = 'button';
  speed.setAttribute('aria-label', 'سرعة التشغيل');
  mid.appendChild(wave);
  wrap.appendChild(btn); wrap.appendChild(mid); wrap.appendChild(dur); wrap.appendChild(speed);
  const _heard = voiceHeardLine(m, midIn);
  if (_heard) wrap.appendChild(_heard);
  let rate = 1;
  speed.addEventListener('click', (ev) => {
    ev.stopPropagation();
    rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    speed.textContent = (rate === 1 ? '1' : String(rate)) + '×';
    if (audio) audio.playbackRate = rate;
  });

  const bars = [];
  for (let i = 0; i < 30; i++) { const b = el('i'); wave.appendChild(b); bars.push(b); }
  const paint = (ratio) => {
    const upto = Math.round(ratio * bars.length);
    bars.forEach((b, i) => b.classList.toggle('on', i < upto));
  };
  let audio = null;
  let wired = false;
  const fail = () => { wrap.classList.add('failed'); btn.textContent = '!'; dur.textContent = 'الصوت مش متاح'; btn.disabled = true; };

  const wire = () => {
    if (wired) return;
    wired = true;
    audio.addEventListener('timeupdate', () => {
      const d = audio.duration || Number(m.secs) || 1;
      paint(Math.min(1, audio.currentTime / d));
      dur.textContent = fmtSecs(Math.round(audio.currentTime)) + ' / ' + fmtSecs(Math.round(d));
    });
    audio.addEventListener('playing', () => { try { markVoiceHeard(m, midIn); } catch (e) {} });
    audio.addEventListener('timeupdate', () => { if (audio.currentTime > 0) { try { markVoiceHeard(m, midIn); } catch (e) {} } });
    audio.addEventListener('ended', () => { btn.textContent = '▶'; btn.classList.remove('playing'); paint(1); dur.textContent = fmtSecs(Number(m.secs) || 0); });
    audio.addEventListener('pause', () => { btn.textContent = '▶'; btn.classList.remove('playing'); });
  };

  // The audio lives in its own document now, so a chat only downloads text.
  // It is fetched the moment someone presses play, and the bubble says so if it cannot be loaded.
  const ensureAudio = async () => {
    if (audio) return audio;
    let src = m.audio || '';
    if (!src && m.audioId) {
      btn.classList.add('loading');
      try {
        const snap = await getDoc(doc(db, 'voiceNotes', m.audioId));
        src = snap.exists() ? String(snap.data().audio || '') : '';
      } catch (e) { console.warn('voice payload', String(e)); src = ''; }
      btn.classList.remove('loading');
    }
    if (!src) { fail(); return null; }
    audio = new Audio(src);
    audio.preload = 'metadata';
    audio.playbackRate = rate;
    wire();
    peaksFor(src).then((peaks) => { peaks.forEach((p, i) => { if (bars[i]) bars[i].style.height = Math.round(p * 100) + '%'; }); }).catch(() => {});
    return audio;
  };

  if (m.audio) {
    audio = new Audio(m.audio);
    audio.preload = 'metadata';
    audio.playbackRate = rate;
    wire();
    peaksFor(m.audio).then((peaks) => { peaks.forEach((p, i) => { if (bars[i]) bars[i].style.height = Math.round(p * 100) + '%'; }); }).catch(() => {});
  } else if (!m.audioId) { fail(); }

  const stopMine = () => { if (audio) audio.pause(); btn.textContent = '▶'; btn.classList.remove('playing'); };
  btn.addEventListener('click', async () => {
    const a = await ensureAudio();
    if (!a) return;
    if (liveVoice && liveVoice.audio !== a) { liveVoice.audio.pause(); liveVoice.btn.textContent = '▶'; liveVoice.btn.classList.remove('playing'); }
    if (a.paused) {
      if (a.ended || a.currentTime >= (a.duration || 0) - 0.05) a.currentTime = 0;
      a.play().catch(() => toast('مش قادر يشغل الصوت'));
      btn.textContent = '❚❚'; btn.classList.add('playing');
      liveVoice = { audio: a, btn, bars, dur, msg: m };
    } else { stopMine(); }
  });
  wave.addEventListener('click', async (ev) => {
    const a = await ensureAudio();
    if (!a) return;
    const r = wave.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    const d = a.duration || Number(m.secs) || 0;
    if (d) { a.currentTime = ratio * d; paint(ratio); }
  });
  return wrap;
}

/* --------------------------------------------------- 0.3.5: WhatsApp-style hold-to-record mic */
let holdRec = null;          // { recorder, stream, chunks, start, cancel, timer }
const MIC_ARM_MS = 180;      // a quick tap is a hint, not a recording
const MIC_CANCEL_PX = 70;    // slide this far toward the start edge to cancel
// 16 kbps Opus is still clear speech, and it buys the longest note that fits in one Firestore
// document (1 MiB): about six minutes fifteen seconds. Six minutes is the stop, said plainly.
const MIC_MAX_SECS = 360;
const MIC_BITRATE = 16000;
const MIC_MIN_MS = 1000;     // anything shorter is a mistake, not a message

function micButton() { return $('#mic-hold-btn'); }
function refreshComposerButtons() {
  const mic = micButton(), send = $('#send-btn'), input = $('#msg-input');
  if (!mic || !send || !input) return;
  const hasText = !!input.value.trim();
  mic.hidden = hasText;
  send.hidden = !hasText;
}
// Long-press starts it, letting go keeps it recording, and the bar above the composer carries
// the three controls: pause, cancel, send. A finger does not have to stay on the button.
function recElapsed() {
  if (!holdRec) return 0;
  const paused = holdRec.pausedMs + (holdRec.pausedAt ? Date.now() - holdRec.pausedAt : 0);
  return Math.floor((Date.now() - holdRec.start - paused) / 1000);
}
async function beginHoldRecording() {
  if (holdRec) return;
  if (!activeChat) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const chunks = [];
    let recorder;
    try { recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: MIC_BITRATE }); }
    catch (e) { recorder = new MediaRecorder(stream, { audioBitsPerSecond: MIC_BITRATE }); }
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    holdRec = { recorder, stream, chunks, start: Date.now(), pausedMs: 0, pausedAt: 0, cancel: false, timer: null };
    recorder.start(250);
    micButton().classList.add('recording');
    showRecTimer();
    holdRec.timer = setInterval(() => {
      if (!holdRec) return;
      const secs = recElapsed();
      setRecTimer(secs);
      if (secs >= MIC_MAX_SECS) { toast('الحد ٦ دقايق — بنبعتها'); finishHoldRecording(); }
    }, 250);
    toast('بيسجل… سيب صوابعك، واقفل من الشريط');
  } catch (e) {
    toast('محتاج إذن المايك من إعدادات التطبيق');
    holdRec = null;
  }
}

function toggleRecPause() {
  if (!holdRec) return;
  if (holdRec.pausedAt) {
    holdRec.pausedMs += Date.now() - holdRec.pausedAt;
    holdRec.pausedAt = 0;
    try { holdRec.recorder.resume(); } catch (e) {}
    toast('كمّل تسجيل');
  } else {
    holdRec.pausedAt = Date.now();
    try { holdRec.recorder.pause(); } catch (e) {}
    toast('اتوقف مؤقتًا — اضغط تاني علشان تكمل');
  }
  updateRecBar();
}
function finishHoldRecording() {
  if (!holdRec) return;
  const rec = holdRec; holdRec = null;
  const btn = micButton();
  if (btn) { btn.classList.remove('recording', 'cancel'); }
  if (rec.timer) clearInterval(rec.timer);
  hideRecTimer();
  // MediaRecorder hands over its last chunk in a dataavailable event that lands AFTER stop().
  // Building the blob right after stop() is what made every recording look empty.
  const settle = () => new Promise((res) => {
    let done = false;
    const fin = () => { if (!done) { done = true; setTimeout(res, 150); } };
    rec.recorder.addEventListener('stop', fin, { once: true });
    try { rec.recorder.stop(); } catch (e) { fin(); }
    setTimeout(fin, 1200); // never hang on a recorder that never fires stop
  });
  settle().then(() => {
    rec.stream.getTracks().forEach((t) => t.stop());
    if (rec.cancel) { toast('اتلغى التسجيل'); return; }
    const spoken = Date.now() - rec.start - (rec.pausedMs || 0) - (rec.pausedAt ? Date.now() - rec.pausedAt : 0);
    if (spoken < MIC_MIN_MS) { toast('التسجيل أقصر من ثانية — مابعتش'); return; }
    const blob = new Blob(rec.chunks, { type: 'audio/webm' });
    if (blob.size < 200) { toast('التسجيل قصير أوي'); return; }
    recStart = rec.start;
    recSpokenMs = spoken;
    sendVoice(blob).catch(() => toast('الصوت مابعتش'));
  });
}
if (micButton()) {
  const btn = micButton();
  btn.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    if (holdRec) { finishHoldRecording(); return; }   // already recording: a tap sends it
    btn.__arm = setTimeout(() => { btn.__arm = null; beginHoldRecording(); }, MIC_ARM_MS);
  });
  btn.addEventListener('pointerup', () => {
    // Letting go after the press has started recording does nothing: it keeps recording hands-free.
    if (btn.__arm) { clearTimeout(btn.__arm); btn.__arm = null; toast('اضغط مطوّل شوية علشان تسجل'); }
  });
  btn.addEventListener('pointercancel', () => { if (btn.__arm) { clearTimeout(btn.__arm); btn.__arm = null; } });
}
if ($('#msg-input')) $('#msg-input').addEventListener('input', refreshComposerButtons);
refreshComposerButtons();

function fmtSecs(sec) {
  const m = Math.floor(sec / 60), r = sec % 60;
  return m + ':' + String(r).padStart(2, '0');
}
// The recording bar: the time, then the three things he asked for — pause, cancel, send.
function recBar() {
  let bar = document.getElementById('rec-timer');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'rec-timer';
    bar.className = 'rec-timer';
    bar.innerHTML = '<span class="rec-time" id="rec-time">0:00</span>' +
      '<button type="button" class="rec-btn" id="rec-pause" aria-label="إيقاف مؤقت">⏸</button>' +
      '<button type="button" class="rec-btn danger" id="rec-cancel" aria-label="إلغاء التسجيل">✕</button>' +
      '<button type="button" class="rec-btn go" id="rec-send" aria-label="إرسال التسجيل">إرسال</button>';
    const c = document.getElementById('composer');
    if (c && c.parentElement) c.parentElement.insertBefore(bar, c);
    bar.querySelector('#rec-pause').addEventListener('click', (e) => { e.preventDefault(); toggleRecPause(); });
    bar.querySelector('#rec-cancel').addEventListener('click', (e) => {
      e.preventDefault();
      if (holdRec) holdRec.cancel = true;
      finishHoldRecording();
    });
    bar.querySelector('#rec-send').addEventListener('click', (e) => { e.preventDefault(); finishHoldRecording(); });
  }
  return bar;
}
function updateRecBar() {
  const bar = recBar();
  const t = bar.querySelector('#rec-time');
  if (t) t.textContent = fmtSecs(recElapsed()) + ' / ٦:٠٠';
  const p = bar.querySelector('#rec-pause');
  if (p) {
    const paused = !!(holdRec && holdRec.pausedAt);
    p.textContent = paused ? '▶' : '⏸';
    p.setAttribute('aria-label', paused ? 'كمّل التسجيل' : 'إيقاف مؤقت');
  }
  bar.classList.toggle('paused', !!(holdRec && holdRec.pausedAt));
}
function showRecTimer() { const bar = recBar(); bar.hidden = false; updateRecBar(); }
function setRecTimer() { updateRecBar(); }
function hideRecTimer() { const bar = document.getElementById('rec-timer'); if (bar) bar.hidden = true; }

/* --------------------------------------------------- 0.3.5: first-run permissions in one pass */
const PERM_LABELS = { granted: 'مسموح', denied: 'مرفوض', unknown: 'لسه' };
function setPermState(name, state) {
  const chip = document.getElementById('perm-state-' + name);
  if (!chip) return;
  chip.textContent = PERM_LABELS[state] || state;
  chip.classList.toggle('ok', state === 'granted');
  chip.classList.toggle('no', state === 'denied');
}
async function askMicCamera() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    s.getTracks().forEach((t) => t.stop());
    setPermState('mic', 'granted'); setPermState('camera', 'granted');
    return true;
  } catch (e) {
    setPermState('mic', 'denied'); setPermState('camera', 'denied');
    mediaTrouble(e, 'video');
    return false;
  }
}
// Inside the APK the page cannot raise these two prompts at all: Android only shows them from the
// native side. Ask the bridge when it exists, and take the answer it sends back.
function nativePerms() { return window.NativePerms || null; }
async function askLocation() {
  const np = nativePerms();
  if (np && np.request) {
    try {
      const st = np.state ? np.state('location') : 'unknown';
      if (st === 'granted') return setPermState('location', 'granted');
      np.request('location');
      return;   // window.__onPerm reports the result
    } catch (e) {}
  }
  if (!navigator.geolocation) return setPermState('location', 'denied');
  navigator.geolocation.getCurrentPosition(
    () => setPermState('location', 'granted'),
    () => setPermState('location', 'denied'),
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
  );
}
async function askNotifications() {
  const np = nativePerms();
  if (np && np.request) {
    try {
      const st = np.state ? np.state('notifications') : 'unknown';
      if (st === 'granted') return setPermState('notifications', 'granted');
      np.request('notifications');
      return;   // window.__onPerm reports the result
    } catch (e) {}
  }
  try {
    if (!('Notification' in window)) return setPermState('notifications', 'denied');
    const r = await Notification.requestPermission();
    setPermState('notifications', r === 'granted' ? 'granted' : 'denied');
  } catch (e) { setPermState('notifications', 'denied'); }
}
// the native side answers here
window.__onPerm = function (kind, granted) {
  if (kind === 'location' || kind === 'notifications') setPermState(kind, granted ? 'granted' : 'denied');
  // a notification permission that has just been granted is the moment the token becomes useful
  if (granted && kind === 'notifications') { try { window.__setPushToken(null, true); } catch (e) {} }
};
async function askFiles() {
  // No runtime permission is needed for the picker; say so honestly instead of pretending.
  setPermState('files', 'granted');
}
async function runPermissionPass() {
  // Only what the app needs to be usable: mic and camera, and Android shows those two together
  // for a single getUserMedia call. Location and notifications are asked for at the moment he
  // taps the control that needs them (the location pill, the notifications toggle) — a prompt
  // that appears while he is doing something else is the defect we just fixed.
  await askMicCamera();
  askFiles();
}
function openPermissionScreen() {
  show('#screen-perms');
  // what Android already granted, before asking for anything
  const np = nativePerms();
  if (np && np.state) {
    try {
      const l = np.state('location'); if (l === 'granted') setPermState('location', 'granted');
      const n = np.state('notifications'); if (n === 'granted') setPermState('notifications', 'granted');
    } catch (e) {}
  }
  const note = $('#perms-note');
  if (note) note.textContent = 'اللي ترفضه مش هيقفل التطبيق — بس الميزة اللي محتاجاه هتقولك إنها مقفولة، وتقدر تسمح بيها من إعدادات الموبايل.';
  runPermissionPass();
}
if ($('#perms-done')) {
  $('#perms-done').addEventListener('click', () => {
    try { localStorage.setItem('permsDone', '1'); } catch (e) {}
    show(me ? '#screen-home' : '#screen-auth');
    if (me) handleAppEntryLink(me.uid);
  });
}
document.querySelectorAll('.perm-retry').forEach((b) => {
  b.addEventListener('click', async () => {
    const p = b.dataset.perm;
    if (p === 'mic' || p === 'camera') return askMicCamera();
    if (p === 'location') return askLocation();
    if (p === 'notifications') return askNotifications();
    if (p === 'files') return askFiles();
  });
});

/* --------------------------------------------------- D AI: the assistant (endpoint set when the web app is deployed) */
const ASSISTANT_URL = '';   // filled with the Apps Script /exec URL once it passes the two tests
const AI_GREETING = 'أنا D AI، مساعد ذكاء اصطناعي جوه التطبيق. اسألني أي حاجة.';

function aiEntryVisible() { return !!ASSISTANT_URL; }

function openAI() {
  show('#screen-ai');
  const box = $('#ai-messages');
  if (box && !box.childElementCount) {
    box.appendChild(el('div', 'ai-note', AI_GREETING));
    try { localStorage.setItem('aiGreeted', '1'); } catch (e) {}
  }
  setTimeout(() => { const i = $('#ai-input'); if (i) i.focus(); }, 120);
}
if ($('#ai-back')) $('#ai-back').addEventListener('click', () => show('#screen-home'));

function aiBubble(text, mine) {
  const b = el('div', 'msg ' + (mine ? 'me' : 'them'), text);
  $('#ai-messages').appendChild(b);
  $('#ai-messages').scrollTop = $('#ai-messages').scrollHeight;
  return b;
}

if ($('#ai-composer')) {
  $('#ai-composer').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const input = $('#ai-input');
    const text = (input.value || '').trim();
    if (!text || !me) return;
    if (!ASSISTANT_URL) { toast('D AI لسه مش متاح'); return; }
    input.value = '';
    aiBubble(text, true);
    const thinking = aiBubble('…', false);
    try {
      const idToken = await me.getIdToken();
      const res = await fetch(ASSISTANT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, token: idToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (data && data.reply) { thinking.textContent = data.reply; }
      else if (data && data.error === 'cap') { thinking.textContent = 'خلصت حصتك النهاردة (' + data.limit + ' رسالة). نرجع بكره.'; }
      else { thinking.textContent = 'مش قادر أرد دلوقتي، جرّب تاني.'; }
    } catch (e) {
      thinking.textContent = 'النت قطع، جرّب تاني.';
    }
  });
}

// The entry point sits above the chat list, only once the assistant has an endpoint.
function renderAIEntry() {
  const host = $('#chat-list');
  if (!host || !aiEntryVisible()) return;
  if (document.getElementById('ai-row')) return;
  const row = el('div', 'ai-row');
  row.id = 'ai-row';
  const av = el('div', 'ai-avatar', 'D');
  const body = el('div', 'body');
  body.appendChild(el('b', null, 'D AI'));
  body.appendChild(el('div', 'muted small', 'مساعد ذكاء اصطناعي — اسأل أي حاجة'));
  row.appendChild(av); row.appendChild(body);
  row.addEventListener('click', openAI);
  host.insertBefore(row, host.firstChild);
}
const _renderChats = renderChats;
renderChats = async function () { await _renderChats.apply(this, arguments); renderAIEntry(); };

/* ---------------- groups: create, info, rename ---------------- */
function groupCandidates() {
  const seen = new Set();
  const out = [];
  (allChats || []).forEach((c) => {
    if (c.type === 'group') return;
    const m = c.members || [];
    if (m.length === 1) return;
    const peer = m.find((u) => u !== me.uid);
    if (!peer || seen.has(peer)) return;
    seen.add(peer);
    out.push(peer);
  });
  return out;
}

function openNewGroup() {
  const people = groupCandidates();
  const rows = people.length
    ? people.map((u) => '<label class="pick-row"><input type="checkbox" value="' + esc(u) + '"><span data-uid="' + esc(u) + '">عضو</span></label>').join('')
    : '<p class="muted small">تقدر تعمل القناة لوحدك دلوقتي، وتضيف مشتركين بعدين من المحادثات.</p>';
  openModal('جروب جديد', '<label class="field"><span>اسم الجروب</span><input id="group-name" placeholder="اسم الجروب" maxlength="60"></label><div class="pick-list">' + rows + '</div>', 'اعمل الجروب', async () => {
    const name = (($('#group-name') || {}).value || '').trim();
    const ids = Array.from(document.querySelectorAll('.pick-row input:checked')).map((i) => i.value);
    if (!name) return toast('اكتب اسم للجروب');
    if (!ids.length) return toast('اختار حد على الأقل');
    closeModal();
    await createGroup(name, ids);
  });
  people.forEach((u) => loadProfile(u).then((pr) => {
    const n = document.querySelector('.pick-row span[data-uid="' + u + '"]');
    if (n) n.textContent = pr.name || prettyPhone(pr.phone) || 'عضو';
  }).catch(() => {}));
}

function openNewChannel() {
  const people = groupCandidates();
  const rows = people.length
    ? people.map((u) => '<label class="pick-row"><input type="checkbox" value="' + esc(u) + '"><span data-uid="' + esc(u) + '">عضو</span></label>').join('')
    : '<p class="muted small">تقدر تعمل القناة لوحدك دلوقتي، وتضيف مشتركين بعدين من المحادثات.</p>';
  openModal('قناة جديدة',
    '<label class="field"><span>اسم القناة</span><input id="channel-name" placeholder="اسم القناة" maxlength="60"></label>' +
    '<p class="muted small">في القناة انت اللي بتنشر بس، والباقي بيقرا. تقدر تضيف مشتركين من اللي كلمتهم.</p>' +
    '<div class="pick-list">' + rows + '</div>',
    'اعمل القناة', async () => {
      const name = ((document.getElementById('channel-name') || {}).value || '').trim();
      const ids = Array.from(document.querySelectorAll('.pick-row input:checked')).map((i) => i.value);
      if (!name) return toast('اكتب اسم للقناة');
      closeModal();
      await createChannel(name, ids);
    });
  people.forEach((u) => loadProfile(u).then((pr) => {
    const n = document.querySelector('.pick-row span[data-uid="' + u + '"]');
    if (n) n.textContent = pr.name || prettyPhone(pr.phone) || 'عضو';
  }).catch(() => {}));
}

async function createChannel(name, ids) {
  try {
    const ref = doc(collection(db, 'chats'));
    const members = groupMembers(ids);
    await setDoc(ref, {
      type: 'group', channel: true, owner: me.uid, name, members, admins: [me.uid], hidden: false,
      createdBy: me.uid, createdAt: serverTimestamp(), lastAt: serverTimestamp(),
      lastMessage: 'قناة جديدة', photo: '',
    });
    toast('القناة اتعملت');
    openChat(ref.id, null, name, { isGroup: true, members, channel: true, owner: me.uid });
  } catch (e) {
    console.error('create channel', e);
    toast('القناة ماعملتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

async function createGroup(name, ids) {
  try {
    const ref = doc(collection(db, 'chats'));
    const members = groupMembers(ids);
    await setDoc(ref, {
      type: 'group', name, members, admins: [me.uid], hidden: false, createdBy: me.uid,
      createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: 'جروب جديد', photo: '',
    });
    toast('الجروب اتعمل');
    openChat(ref.id, null, name, { isGroup: true, members });
  } catch (e) {
    console.error('create group', e);
    toast('الجروب ماعملش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

/* صلاحيات المشرفين: ٤ مفاتيح على مستند المحادثة — مين يضيف، مين يشيل، مين يغيّر البيانات، مين يعمل دعوة. */
const DC_PERM_KEYS = [
  ['add', 'إضافة أعضاء'],
  ['remove', 'إزالة أعضاء'],
  ['info', 'تغيير الاسم والبيانات'],
  ['invites', 'روابط الدعوة'],
];
function openChatPerms(c, chatId) {
  const ownerUid = c.createdBy || c.owner || '';
  if (!me || ownerUid !== me.uid) return toast('الصلاحيات للمالك بس');
  const cur = (c.perms && typeof c.perms === 'object') ? c.perms : {};
  const rows = DC_PERM_KEYS.map(([k, label]) =>
    '<label class="field"><span>' + esc(label) + '</span><select id="perm-' + k + '">' +
    '<option value="admins"' + (cur[k] !== 'owner' ? ' selected' : '') + '>المشرفين</option>' +
    '<option value="owner"' + (cur[k] === 'owner' ? ' selected' : '') + '>المالك بس</option>' +
    '</select></label>').join('');
  openModal('صلاحيات المشرفين',
    '<p class="muted small">بتتحفظ على الجروب نفسه، فبتشتغل عند كل المشرفين على أي جهاز. الحفظ للمالك بس.</p>' + rows,
    'احفظ', async () => {
      const next = {};
      DC_PERM_KEYS.forEach(([k]) => { const el2 = document.getElementById('perm-' + k); next[k] = el2 && el2.value === 'owner' ? 'owner' : 'admins'; });
      try {
        await updateDoc(doc(db, 'chats', chatId), { perms: next });
        const changed = DC_PERM_KEYS.filter(([k]) => (cur[k] || 'admins') !== next[k])
          .map(([k, label]) => label + ': ' + (next[k] === 'owner' ? 'المالك بس' : 'المشرفين'));
        if (changed.length) void dcAdminEvent(chatId, 'تغيير الصلاحيات — ' + changed.join(' · '));
        toast('الصلاحيات اتحفظت');
      } catch (e) { toast('الصلاحيات ماحفظتش — للمالك بس'); }
      closeModal();
    });
}
window.__dcChatPerms = openChatPerms;

async function openChatInfo() {
  if (!activeChat || !activeChat.isGroup) return;
  const chatId = activeChat.id;
  let c = { id: chatId, name: activeChat.label || '', members: activeChat.members || [], channel: !!activeChat.isChannel, owner: activeChat.owner || null };
  try {
    const snap = await getDoc(doc(db, 'chats', chatId));
    if (snap.exists()) c = Object.assign(c, snap.data());
  } catch (e) {}
  const isChannel = !!c.channel;
  const manager = isCommunityManager(c);
  /* صلاحيات تفصيلية: بتتخزن على مستند المحادثة نفسه (مفيش مجموعة جديدة).
     كل مفتاح إما «admins» (المشرفين) أو «owner» (المالك بس). الافتراضي للمشرفين. */
  const ownerUid = c.createdBy || c.owner || '';
  const isOwner = !!me.uid && ownerUid === me.uid;
  const perms = (c.perms && typeof c.perms === 'object') ? c.perms : {};
  const may = (k) => manager && (perms[k] !== 'owner' || isOwner);
  const admins = Array.isArray(c.admins) ? c.admins.filter(Boolean) : (c.owner ? [c.owner] : []);
  const members = groupMembers(c.members || []);
  const kind = isChannel ? 'القناة' : 'الجروب';
  openModal(isChannel ? 'بيانات القناة' : 'بيانات الجروب',
    (may('info') ? '<label class="field"><span>اسم ' + kind + '</span><input id="chat-info-name" value="' + esc(c.name || '') + '" maxlength="60"></label>' : '') +
    '<div class="group-pill">' + members.length + (isChannel ? ' مشترك' : ' عضو') + '</div>' +
    '<div id="chat-info-list" class="pick-list"><p class="muted small">بجيب الأعضاء…</p></div>' +
    (may('info') && isChannel ? '<button class="btn ghost" id="chat-announce-toggle" type="button" style="margin-top:8px">' + (c.announceOnly ? 'قناة إعلان فقط: مفعّل — دوس للإلغاء' : 'قناة إعلان فقط: مقفول — دوس للتفعيل') + '</button>' : '') +
    (manager ? '<button class="btn ghost" id="chat-info-log" type="button" style="margin-top:10px">سجل الإدارة</button>' : '') +
    (isOwner ? '<button class="btn ghost" id="chat-info-perms" type="button" style="margin-top:8px">صلاحيات المشرفين</button>' : '') +
    (may('add') ? '<button class="btn ghost" id="chat-info-add" type="button" style="margin-top:8px">إضافة عضو</button>' : '') +
    (may('invites') ? '<button class="btn ghost" id="chat-info-invite" type="button" style="margin-top:8px">دعوة انضمام</button>' : '') +
    (c.owner !== me.uid ? '<button class="btn ghost" id="chat-info-leave" type="button" style="margin-top:8px">خروج من ' + kind + '</button>' : ''),
    'تمام', async () => {
      if (!manager) return closeModal();
      if (!may('info')) { closeModal(); return toast('تغيير بيانات ' + kind + ' للمالك بس'); }
      const nm = (($('#chat-info-name') || {}).value || '').trim();
      if (!nm || nm === (c.name || '')) return closeModal();
      try {
        await updateDoc(doc(db, 'chats', chatId), { name: nm });
        void dcAdminEvent(chatId, 'تغيير الاسم إلى «' + nm + '»');
        if (activeChat && activeChat.id === chatId) { activeChat.label = nm; $('#peer-name').textContent = nm; }
        toast('الاسم اتغير');
      } catch (e) { toast('الاسم ماغيرش — تغيير الاسم للمشرفين بس'); }
      closeModal();
    });
  $('#modal').dataset.surface = 'chat-info';
  const _annBtn = document.getElementById('chat-announce-toggle');
  if (_annBtn) _annBtn.addEventListener('click', async () => {
    const next = !c.announceOnly;
    try {
      await updateDoc(doc(db, 'chats', chatId), { announceOnly: next });
      void dcAdminEvent(chatId, next ? 'القناة بقت إعلان فقط' : 'القناة بقت مفتوحة للكتابة');
      toast(next ? 'القناة بقت إعلان فقط — الكتابة للمشرفين' : 'القناة بقت مفتوحة للكتابة');
      closeModal();
      setTimeout(() => { try { openChatInfo(); } catch (e) {} }, 250);
    } catch (e) { toast('التغيير ماحصلش — لصاحب القناة أو المشرفين بس'); }
  });
  const host = $('#chat-info-list');
  if (!host) return;
  host.replaceChildren();
  for (const uid of members) {
    const row = el('div', 'pick-row');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:nowrap';
    const nameSpan = el('span', '', uid === me.uid ? 'أنا' : 'عضو');
    nameSpan.style.cssText = 'flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    loadProfile(uid).then((pr) => { nameSpan.textContent = (pr && (pr.name || prettyPhone(pr.phone))) || (uid === me.uid ? 'أنا' : 'عضو'); }).catch(() => {});
    row.append(nameSpan);
    if (admins.indexOf(uid) >= 0) { const tag = el('span', 'ch-tag', 'مشرف'); tag.style.cssText = 'flex:0 0 auto'; row.append(tag); }
    if (manager && uid !== me.uid) {
      const isAdmin = admins.indexOf(uid) >= 0;
      const owner = (c.createdBy || c.owner || '') === me.uid;   /* الترقية والتنزيل للصاحب بس */
      const promote = el('button', 'btn ghost small-btn', isAdmin ? 'تنزيل' : 'ترقية');
      promote.type = 'button';
      promote.addEventListener('click', async () => {
        if (promote.disabled) return;
        promote.disabled = true;
        try {
          await updateDoc(doc(db, 'chats', chatId), { admins: isAdmin ? arrayRemove(uid) : arrayUnion(uid) });
          void dcAdminEvent(chatId, (isAdmin ? 'تنزيل ' : 'ترقية ') + nameSpan.textContent + (isAdmin ? ' من المشرفين' : ' لمشرف'));
          toast(isAdmin ? 'اتنزل من المشرفين' : 'بقى مشرف');
          void openChatInfo();
        } catch (e) { promote.disabled = false; toast('التغيير ماحصلش — المشرفين بس'); }
      });
      const remove = el('button', 'btn ghost small-btn', 'إزالة');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (remove.disabled) return;
        /* المالك مش بيتشال من الأعضاء ولا من المشرفين — وإلا الجروب يفضل من غير صاحب */
        if ((c.createdBy || c.owner || '') === uid) { return toast('مش ممكن تشيل المالك — لازم يسلّم الملكية الأول'); }
        if (!confirm('تشيل ' + nameSpan.textContent + ' من ' + kind + '؟')) return;
        remove.disabled = true;
        try {
          await updateDoc(doc(db, 'chats', chatId), { members: arrayRemove(uid), admins: arrayRemove(uid) });
          void dcAdminEvent(chatId, 'إزالة ' + nameSpan.textContent + ' من ' + kind);
          toast('العضو اتشال');
          void openChatInfo();
        } catch (e) { remove.disabled = false; toast('الإزالة ماحصلتش — المشرفين بس'); }
      });
      const acts = el('div');
      acts.style.cssText = 'display:flex;gap:6px;flex:0 0 auto';
      promote.style.whiteSpace = 'nowrap';
      remove.style.whiteSpace = 'nowrap';
      if (owner) acts.append(promote);
      if (may('remove')) acts.append(remove);
      row.append(acts);
    }
    host.append(row);
  }
  $('#chat-info-add')?.addEventListener('click', () => {
    const people = groupCandidates().filter((u) => members.indexOf(u) < 0);
    if (!people.length) return toast('مفيش ناس تانية من محادثاتك تضيفها');
    openModal('إضافة عضو',
      '<div class="pick-list">' + people.map((u) => '<label class="pick-row"><input type="checkbox" value="' + esc(u) + '"><span data-add="' + esc(u) + '">عضو</span></label>').join('') + '</div>',
      'إضافة', async () => {
        const ids = Array.from(document.querySelectorAll('#modal-body .pick-row input:checked')).map((i) => i.value);
        if (!ids.length) return toast('اختار حد');
        try {
          await updateDoc(doc(db, 'chats', chatId), { members: arrayUnion(...ids) });
          /* إشعار دخول أعضاء جدد: سطر لكل عضو جديد جوه المحادثة نفسها */
          for (const uid of ids) {
            let nm = '';
            try { const pr = await loadProfile(uid); nm = (pr && (pr.name || prettyPhone(pr.phone))) || ''; } catch (e) {}
            try {
              await addDoc(collection(db, 'chats', chatId, 'messages'), {
                from: me.uid, type: 'system', text: 'انضم ' + (nm || 'عضو جديد') + ' للجروب', ts: serverTimestamp(),
              });
            } catch (e) {}
            try { dcAdminLogAdd('إدارة: إضافة ' + (nm || 'عضو') + ' للجروب'); } catch (e) {}
          }
          try { await touchChat(chatId, null, { lastMessage: 'انضم عضو جديد للجروب' }); } catch (e) {}
          toast('اتضافوا');
          void openChatInfo();
        } catch (e) { toast('الإضافة ماحصلتش — الإضافة للمشرفين بس'); }
      });
    $('#modal').dataset.surface = 'chat-info';
    people.forEach((u) => loadProfile(u).then((pr) => {
      const n = document.querySelector('#modal-body span[data-add="' + u + '"]');
      if (n) n.textContent = (pr && (pr.name || prettyPhone(pr.phone))) || 'عضو';
    }).catch(() => {}));
  });
  $('#chat-info-log')?.addEventListener('click', () => { void dcAdminLogView(chatId); });
  $('#chat-info-perms')?.addEventListener('click', () => openChatPerms(c, chatId));
  $('#chat-info-invite')?.addEventListener('click', () => openCommunityInvites(c));
  $('#chat-info-leave')?.addEventListener('click', async () => {
    if (!confirm('تخرج من ' + kind + '؟')) return;
    try {
      await updateDoc(doc(db, 'chats', chatId), { members: arrayRemove(me.uid), admins: arrayRemove(me.uid) });
      closeModal();
      if (window.__shellTab) window.__shellTab(isChannel ? 'channels' : 'groups'); else show('#screen-home');
      toast('خرجت من ' + kind);
    } catch (e) { toast('الخروج ماحصلش — حاول تاني'); }
  });
}

if ($('#new-group-row')) $('#new-group-row').addEventListener('click', () => { closeSheets(); openNewGroup(); });
if ($('#peer-name')) $('#peer-name').addEventListener('click', () => { if (activeChat && activeChat.isGroup) openChatInfo(); });
if ($('#peer-avatar')) $('#peer-avatar').addEventListener('click', () => { if (activeChat && activeChat.isGroup) openChatInfo(); });

/* ---------------- skins: Telegram is the default look, WhatsApp is the second ----------------
   The choice lives in localStorage now and is written to the account with the theme screen.
   Everything reads tokens (see the SKINS block in style.css), so a new accent is a value, not a rewrite. */
const uiPrefs = (() => { try { return JSON.parse(localStorage.getItem('uiPrefs') || '{}') || {}; } catch (e) { return {}; } })();
function applySkin() {
  const root = document.documentElement;
  const skin = uiPrefs.skin || 'dchat';
  let theme = uiPrefs.theme || 'dark';
  if (theme === 'system') theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
  root.dataset.skin = skin;
  root.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : theme === 'amoled' ? '#000000' : (skin === 'whatsapp' ? '#0b141a' : '#0e1621'));
  /* لو اللون المخصص اتشال، المتغيّر لازم يتشال معاه وإلا يفضل مسيطر لحد reload */
  if (uiPrefs.accent) root.style.setProperty('--brand', uiPrefs.accent);
  else root.style.removeProperty('--brand');
  if (uiPrefs.fontSize) root.style.fontSize = uiPrefs.fontSize + 'px';
  else root.style.removeProperty('font-size');
}
let uiPrefsHydrated = false;
/* المفاتيح المسموحة وقيمة كل واحد: أي مفتاح أو قيمة بره القايمة دي بيترفض
   (كان بيحفظ أي حاجة، حتى من ملف نسخة احتياطية مستورد) */
const UI_PREF_RULES = {
  skin: (v) => (v === 'dchat' || v === 'telegram' || v === 'whatsapp' ? v : null),
  theme: (v) => (['dark', 'light', 'amoled', 'system'].indexOf(v) >= 0 ? v : null),
  /* '' معناها «شيل اللون المخصص» — من غير كده مفيش طريقة ترجّع الافتراضي */
  accent: (v) => { const s2 = String(v == null ? '' : v); if (s2 === '' || s2 === 'default') return ''; return (/^#[0-9a-fA-F]{3,8}$/.test(s2) ? s2 : null); },
  fontSize: (v) => { const n = Number(v); return (Number.isFinite(n) && n >= 12 && n <= 26) ? Math.round(n) : null; },
};
function setUiPref(key, value) {
  const rule = UI_PREF_RULES[key];
  if (!rule) { try { console.warn('uiPref rejected (key)', key); } catch (e) {} return false; }
  const clean = rule(value);
  if (clean === null) { try { console.warn('uiPref rejected (value)', key, value); } catch (e) {} return false; }
  uiPrefs[key] = clean;
  try { localStorage.setItem('uiPrefs', JSON.stringify(uiPrefs)); } catch (e) {}
  applySkin();
  try {
    setDoc(doc(db, 'users', me.uid), { uiPrefs }, { merge: true })
      .catch((e) => toast('الشكل اتحفظ على الجهاز بس — مش قادر أوصله للحساب'));
  } catch (e) { toast('الشكل اتحفظ على الجهاز بس — مش قادر أوصله للحساب'); }
  return true;
}
window.__setUiPref = setUiPref;
applySkin();
/* «مظهر النظام» لازم يتبع تغيّر مظهر الجهاز وهو شغال، مش يتقرا مرة واحدة عند الفتح */
try {
  const _mq = window.matchMedia('(prefers-color-scheme: light)');
  const _onScheme = () => { if ((uiPrefs.theme || 'dark') === 'system') applySkin(); };
  if (_mq.addEventListener) _mq.addEventListener('change', _onScheme);
  else if (_mq.addListener) _mq.addListener(_onScheme);
} catch (e) {}

/* ---------------- the real camera: a live preview, a shutter, a flip ----------------
   The file input stays as a last resort only: on Android a capture input goes through the
   app's file chooser, which opened the file picker instead of the camera. */
let camState = null, camFilter = '';
function camOverlay() {
  let ov = $('#cam-overlay');
  if (ov) return ov;
  ov = el('div', 'cam-overlay');
  ov.id = 'cam-overlay';
  ov.innerHTML = '<video id="cam-preview" autoplay playsinline muted></video>' +
    '<div class="cam-top"><button type="button" id="cam-close" class="cam-btn" aria-label="إغلاق الكاميرا">✕</button><span id="cam-timer" aria-live="polite"></span><button type="button" id="cam-flip" class="cam-btn" aria-label="تبديل الكاميرا">⟲</button></div>' +
    '<div class="cam-bottom"><div id="cam-filters" class="cam-filters" hidden>' +
      [['', 'بدون'], ['grayscale(1)', 'أبيض وأسود'], ['sepia(1)', 'سيبيا'], ['saturate(1.6) contrast(1.1)', 'حيوي'], ['brightness(1.15) contrast(1.05)', 'ساطع']]
        .map((f) => '<button type="button" class="cam-f" data-f="' + esc(f[0]) + '">' + esc(f[1]) + '</button>').join('') +
      '</div>' +
      '<button type="button" id="cam-shutter" class="cam-shutter" aria-label="التقاط صورة"></button></div>';
  document.body.appendChild(ov);
  $('#cam-close').addEventListener('click', () => closeInAppCamera());
  $('#cam-flip').addEventListener('click', () => { if (camState) { camState.facing = camState.facing === 'user' ? 'environment' : 'user'; openInAppCamera(camState.kind, true); } });
  $('#cam-shutter').addEventListener('click', () => { if (camState) takeShot(); });
  /* فلاتر الفيديو: بتتطبق على المعاينة، وبتتحفظ مع الرسالة عشان تفضل عند الطرفين */
  const fbox = document.getElementById('cam-filters');
  if (fbox) {
    const pv = document.getElementById('cam-preview');
    /* كل فتحة كاميرا بتبدأ من غير فلتر — الكلاس والستايل بيتصفّروا مع بعض */
    if (pv) pv.style.filter = '';
    fbox.querySelectorAll('.cam-f').forEach((x) => x.classList.toggle('on', (x.getAttribute('data-f') || '') === camFilter));
    fbox.querySelectorAll('.cam-f').forEach((b) => b.addEventListener('click', () => {
      camFilter = b.getAttribute('data-f') || '';
      if (pv) pv.style.filter = camFilter;
      fbox.querySelectorAll('.cam-f').forEach((x) => x.classList.toggle('on', x === b));
    }));
  }
  return ov;
}
function closeInAppCamera() {
  const ov = $('#cam-overlay');
  if (camState) {
    try { camState.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    if (camState.rec && camState.rec.state === 'recording') { try { camState.rec.stop(); } catch (e) {} }
    clearInterval(camState.timer);
    camState = null;
  }
  if (ov) { ov.remove(); }
}
async function openInAppCamera(kind, keepFacing) {
  /* كل فتحة كاميرا بتبدأ من غير فلتر — التصفير هنا مش عند القفل، لأن القفل بيحصل قبل إرسال الفيديو */
  if (!keepFacing) camFilter = '';
  const facing = keepFacing && camState ? camState.facing : 'user';
  closeInAppCamera();
  const ov = camOverlay();
  ov.hidden = false;
  const video = $('#cam-preview');
  const want = { video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: kind === 'video' };
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia(want);
  } catch (e) {
    const explained = mediaTrouble(e, kind === 'video' ? 'video' : 'video');
    if (!explained) toast('الكاميرا مش راضية تفتح — جرّب من إعدادات التطبيق');
    // last resort: the system camera through a capture input, never the plain file picker
    closeInAppCamera();
    const inp = kind === 'video' ? $('#cam-video-input') : $('#cam-photo');
    if (inp) { inp.value = ''; inp.click(); }
    return;
  }
  camState = { kind, stream, facing, rec: null, chunks: [], timer: null, startedAt: 0 };
  video.srcObject = stream;
  video.play().catch(() => {});
  if (kind === 'video') {
    const fbox2 = document.getElementById('cam-filters');
    if (fbox2) { fbox2.hidden = false; const pv2 = document.getElementById('cam-preview'); if (pv2 && camFilter) pv2.style.filter = camFilter; }
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const st = camState;                    // the overlay clears camState while the recorder is still flushing
    camState.rec = rec;
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) st.chunks.push(ev.data); };
    rec.onstop = async () => {
      const blob = new Blob(st.chunks, { type: 'video/webm' });
      clearInterval(st.timer);
      closeInAppCamera();
      if (!blob.size || blob.size < 2000) return toast('الفيديو قصير أوي');
      if (blob.size > CAM_VIDEO_MAX_BYTES) return toast('الفيديو طويل — خليه أقصر من ١٠ ثواني');
      previewThenSend(new File([blob], 'فيديو-' + Date.now() + '.webm', { type: 'video/webm' }));
    };
    rec.start(250);
    camState.startedAt = Date.now();
    camState.timer = setInterval(() => {
      if (!camState) return;
      const s = Math.floor((Date.now() - camState.startedAt) / 1000);
      $('#cam-timer').textContent = '0:' + String(s).padStart(2, '0') + ' / 0:10';
      if (s >= CAM_VIDEO_MAX_MS / 1000 && camState.rec && camState.rec.state === 'recording') camState.rec.stop();
    }, 250);
    $('#cam-shutter').classList.add('recording');
  }
}
async function takeShot() {
  if (!camState) return;
  if (camState.kind === 'video') {
    if (camState.rec && camState.rec.state === 'recording') camState.rec.stop();
    return;
  }
  const video = $('#cam-preview');
  const c = document.createElement('canvas');
  const w = video.videoWidth || 720, h = video.videoHeight || 1280;
  c.width = w; c.height = h;
  const ctx2 = c.getContext('2d');
  if (!ctx2) { closeInAppCamera(); return toast('مش قادر أجهّز الصورة — جرّب تاني'); }
  ctx2.drawImage(video, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const facing = camState.facing;
  closeInAppCamera();
  if (!blob) return toast('الصورة ماطلعتش');
  previewThenSend(new File([blob], 'صورة-' + Date.now() + '.jpg', { type: 'image/jpeg' }));
}
window.__openCamera = openInAppCamera;

/* composer: emoji and camera, in Telegram's order */
if ($('#emoji-btn')) $('#emoji-btn').addEventListener('click', () => {
  const inp = $('#msg-input');
  if (!inp) return;
  inp.value = inp.value + '😊';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.focus();
});
if ($('#cam-btn-composer')) $('#cam-btn-composer').addEventListener('click', () => { if (activeChat) openInAppCamera('photo'); });

/* the drawer shows who he is, the way Telegram does */
function paintDrawer() {
  if (!$('#drawer-name')) return;
  const p = myProfile || {};
  $('#drawer-name').textContent = p.name || 'حسابي';
  $('#drawer-phone').textContent = p.phone ? prettyPhone(p.phone) : '';
  const av = $('#drawer-avatar');
  if (av && p.photoURL) av.src = p.photoURL;
}
if ($('#home-more-btn')) $('#home-more-btn').addEventListener('click', () => setTimeout(paintDrawer, 30));
setTimeout(paintDrawer, 3000);


/* ==================== TELEGRAM REWORK — wiring (skin pass 3) ====================
   Presentation only: every action here calls a function the app already had. */

const TG = { panel: null, sheet: null, emoji: null };

function tgClone(id) {                      // drop the old listeners, keep the id
  const n = document.getElementById(id);
  if (!n) return null;
  const c = n.cloneNode(true);
  n.replaceWith(c);
  return c;
}

/* ---------- peer avatar initial ---------- */
function tgPaintPeerAvatar() {
  const av = document.querySelector('.peer-pill .pp-av');
  const ini = document.getElementById('peer-initial');
  if (!av || !ini) return;
  const name = (document.getElementById('peer-name') || {}).textContent || '?';
  ini.textContent = (name.trim()[0] || '?').toUpperCase();
  av.classList.toggle('has-img', !!document.getElementById('peer-avatar').getAttribute('src'));
}
new MutationObserver(tgPaintPeerAvatar).observe(document.getElementById('peer-avatar'), { attributes: true, attributeFilter: ['src'] });
setInterval(() => { if (appActive() && document.body.dataset.screen === '#screen-chat') tgPaintPeerAvatar(); }, 1200);

/* ---------- empty state ---------- */
function tgSyncEmpty() {
  const box = document.getElementById('chat-empty');
  const list = document.getElementById('messages');
  if (!box || !list) return;
  const real = Array.from(list.children).some((n) => !n.classList.contains('day') && !n.hidden);
  /* الفلتر شغال والنتايج صفر: رسالة مخصوصة + زر يشيل الفلتر. الحالة العامة زي ما هي. */
  const filtered = !!(chatSearchFrom || chatSearchTo);
  const b = box.querySelector('b');
  const sp = box.querySelector('span');
  if (b) b.textContent = filtered ? 'مفيش نتايج في المدى ده' : 'ما من رسائل هنا بعد…';
  if (sp) sp.textContent = filtered ? 'جرّب توسّع المدى أو اشيل الفلتر.' : 'يمكنك كتابة رسالة أو الضغط على المرفق لإرساله.';
  let btn = document.getElementById('ce-clear-filter');
  if (filtered && !btn) {
    btn = document.createElement('button');
    btn.id = 'ce-clear-filter';
    btn.type = 'button';
    btn.className = 'btn ghost';
    btn.textContent = 'شيل الفلتر';
    btn.style.marginTop = '10px';
    btn.addEventListener('click', () => {
      chatSearchFrom = 0; chatSearchTo = 0;
      try { rerenderMessages(); } catch (e) {}
      try { paintSearchFilterState(); } catch (e) {}
      try { tgSyncEmpty(); } catch (e) {}
      toast('الفلتر اتشال');
    });
    box.appendChild(btn);
  } else if (!filtered && btn) {
    btn.remove();
  }
  box.hidden = real;
}
new MutationObserver(tgSyncEmpty).observe(document.getElementById('messages'), { childList: true, subtree: false });
setInterval(() => { if (appActive() && document.body.dataset.screen === '#screen-chat') tgSyncEmpty(); }, 900);

/* ---------- context panel ---------- */
const TG_ICON = {
  reply: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 7 4 12l5 5M4 12h9a6 6 0 0 1 6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="2"/>',
  select: '<rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12l3 3 5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  forward: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14 6l6 6-6 6M20 12H9a5 5 0 0 0-5 5"/>',
  pin: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 3l2 5 5 2-3 3 1 5-5-3-5 3 1-5-3-3 5-2z"/>',
  trash: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>',
  save: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 4h12v16l-6-4-6 4z"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6M12 7.6v.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  react: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="15" cy="10" r="1.2" fill="currentColor"/><path d="M8 14c1.2 1.8 2.6 2.6 4 2.6s2.8-.8 4-2.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  phone: '<path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .8-.2 1l-2.3 2.2z"/>',
  video: '<path fill="currentColor" d="M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z"/>',
  bell: '<path fill="currentColor" d="M12 3a5 5 0 0 0-5 5v4L5 16h14l-2-4V8a5 5 0 0 0-5-5zm0 18a2.5 2.5 0 0 0 2.4-2H9.6A2.5 2.5 0 0 0 12 21z"/>',
  archive: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M3 6h18v4H3zM5 10v10h14V10M9 14h6"/>',
  top: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 14l6-6 6 6"/>',
  eye: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
  brush: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 20l4-1 10-10-3-3L5 16z"/>'
};
/* اسم دلع لكل محادثة */
function chatNicknames() { try { const v = JSON.parse(localStorage.getItem('dchat.nicknames') || '{}'); return (v && typeof v === 'object') ? v : {}; } catch (e) { return {}; } }
function saveChatNicknames(o) { try { localStorage.setItem('dchat.nicknames', JSON.stringify(o || {})); } catch (e) {} }
function currentChatKey() { try { return localStorage.getItem('dchat.lastChat') || ''; } catch (e) { return ''; } }
function applyChatNickname() {
  const n = document.getElementById('peer-name');
  if (!n) return;
  const nn = chatNicknames()[currentChatKey()];
  if (nn && n.textContent !== nn) n.textContent = nn;
}
function openNickname() {
  const key = currentChatKey();
  const cur = chatNicknames()[key] || '';
  const html = '<label class="field"><span>اسم الدلع في المحادثة دي</span><input id="nick-input" maxlength="40" value="' + cur.replace(/"/g, '&quot;') + '" placeholder="سيبها فاضية عشان ترجع للاسم الأصلي"></label>';
  openModal('اسم دلع', html, 'احفظ', () => {
    const v = ((document.getElementById('nick-input') || {}).value || '').trim();
    const o = chatNicknames();
    if (v) o[key] = v; else delete o[key];
    saveChatNicknames(o);
    applyChatNickname();
    toast(v ? 'الاسم اتغيّر لـ' + v : 'رجع الاسم الأصلي');
  });
}
(function watchPeerName() {
  const n = document.getElementById('peer-name');
  if (!n) return;
  new MutationObserver(() => { try { applyChatNickname(); } catch (e) {} }).observe(n, { childList: true, characterData: true, subtree: true });
})();

/* وصلت بالسلامة */
function sendQuickText(text) {
  const i = document.getElementById('msg-input');
  const f = document.getElementById('composer');
  if (!i || !f) { toast('افتح محادثة الأول'); return; }
  i.value = text;
  i.dispatchEvent(new Event('input', { bubbles: true }));
  if (typeof f.requestSubmit === 'function') f.requestSubmit(); else f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/* أوامر سلاش */
const SLASH_CMDS = [
  { k: 'سلام', t: 'السلام عليكم 👋' },
  { k: 'شكرا', t: 'شكرًا ليك 🙏' },
  { k: 'وصلت', t: 'وصلت بالسلامة ✅' },
  { k: 'معلش', t: 'معلش، مشغول شوية وهرد عليك' },
  { k: 'تمام', t: 'تمام، هرد عليك حالًا' },
];
function paintSlash() {
  const inp = document.getElementById('msg-input');
  if (!inp) return;
  let box = document.getElementById('slash-box');
  const v = (inp.value || '');
  const m = /^\/(\S*)$/.exec(v.trim());
  if (!m) { if (box) box.remove(); return; }
  const q = m[1];
  const hits = SLASH_CMDS.filter((c) => !q || c.k.indexOf(q) >= 0);
  if (!hits.length) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.id = 'slash-box';
    box.style.cssText = 'position:absolute;inset-inline:12px;bottom:64px;background:#16202b;border:1px solid #24313d;border-radius:12px;overflow:hidden;z-index:45;box-shadow:0 8px 22px rgba(0,0,0,.4)';
    (document.getElementById('screen-chat') || document.body).appendChild(box);
  }
  box.innerHTML = hits.map((c) => '<div data-cmd="' + c.k + '" style="padding:10px 12px;display:flex;justify-content:space-between;gap:8px;cursor:pointer"><b style="font-size:13px">/' + c.k + '</b><span class="muted small" style="font-size:12px;opacity:.8">' + c.t + '</span></div>').join('');
  box.querySelectorAll('[data-cmd]').forEach((el) => el.addEventListener('click', () => {
    const c = SLASH_CMDS.find((x) => x.k === el.dataset.cmd);
    if (!c) return;
    inp.value = c.t;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.focus();
    box.remove();
  }));
}
document.addEventListener('input', (e) => { if (e.target && e.target.id === 'msg-input') { try { paintSlash(); } catch (err) {} } }, true);

/* كشف الرسائل المكررة + الوضع البطيء — مستمع واحد، واللي يتمنع ما بيسجّلش وقت ولا نص */
(function sendGuards() {
  const f = document.getElementById('composer');
  if (!f) return;
  let lastText = '';
  let lastAt = 0;
  let passNext = false;
  f.addEventListener('submit', (ev) => {
    try {
      const i = document.getElementById('msg-input');
      const v = ((i && i.value) || '').trim();
      if (!v || !activeChat) return;
      const cid = activeChat.id;
      const now = Date.now();
      if (!passNext && v === lastText && now - lastAt < 120000) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        passNext = true;
        toast('الرسالة دي زي اللي قبلها — دوس إرسال تاني لو مصمم');
        return;
      }
      const slow = slowSecs(cid);
      if (slow) {
        const wait = slow * 1000 - (now - slowLast(cid));
        if (wait > 0) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          toast('الوضع البطيء: استنى ' + Math.ceil(wait / 1000) + ' ثانية');
          return;
        }
      }
      passNext = false; lastText = v; lastAt = now;
      if (slow) slowTouch(cid);
      try { hapticTap(); } catch (e) {}
    } catch (e) {}
  }, true);
})();

/* تقييد شخص بدون حظر — رسايله بتتبلور وبتتكشف بضغطة */
function restrictOn(uid) { try { return localStorage.getItem('restrict:' + uid) === '1'; } catch (e) { return false; } }
function restrictSet(uid, on) { try { if (on) localStorage.setItem('restrict:' + uid, '1'); else localStorage.removeItem('restrict:' + uid); } catch (e) {} }
function applyRestrict() {
  const box = document.getElementById('messages');
  if (!box) return;
  const uid = activeChat && activeChat.peerUid;
  const on = !!(uid && restrictOn(uid));
  box.querySelectorAll('.msg[data-mid]').forEach((n) => {
    if (!on) { n.classList.remove('restricted', 'reveal'); return; }
    const mine = !!n.querySelector('.tick');
    if (mine) n.classList.remove('restricted', 'reveal');
    else n.classList.add('restricted');
  });
}
(function watchRestrict() {
  const box = document.getElementById('messages');
  if (!box) return;
  let t = null;
  new MutationObserver(() => {
    clearTimeout(t);
    t = setTimeout(() => { try { applyRestrict(); } catch (e) {} try { applyMaskAll(); } catch (e) {} try { applyChatTheme(); } catch (e) {} }, 120);
  }).observe(box, { childList: true });
})();
/* طمس المعلومات الحساسة — أرقام وإيميلات بتتبلور لحد ما تدوس عليها */
const MASK_RE = /(\+?\d[\d\s\-]{7,}\d)|([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})/g;
function maskSensitiveIn(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const jobs = [];
  let n;
  while ((n = walker.nextNode())) {
    const pe = n.parentElement;
    if (!pe || pe.closest('.masked,button,a,code,pre,.mention,.spoiler,.tick')) continue;
    const t = n.nodeValue || '';
    if (t.length < 9) continue;
    MASK_RE.lastIndex = 0;
    if (!MASK_RE.test(t)) continue;
    jobs.push(n);
  }
  jobs.forEach((tn) => {
    const t = tn.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    MASK_RE.lastIndex = 0;
    while ((m = MASK_RE.exec(t))) {
      if (m.index > last) frag.appendChild(document.createTextNode(t.slice(last, m.index)));
      const sp = document.createElement('span');
      sp.className = 'masked';
      sp.textContent = m[0];
      frag.appendChild(sp);
      last = m.index + m[0].length;
    }
    if (last < t.length) frag.appendChild(document.createTextNode(t.slice(last)));
    if (tn.parentNode) tn.parentNode.replaceChild(frag, tn);
  });
}
function applyMaskAll() {
  if (!ux.maskSensitive) return;
  document.querySelectorAll('#messages .msg[data-mid]:not([data-masked])').forEach((n) => {
    n.dataset.masked = '1';
    try { maskSensitiveIn(n); } catch (e) {}
  });
}
document.addEventListener('click', (ev) => {
  const m = ev.target && ev.target.closest ? ev.target.closest('.masked') : null;
  if (!m) return;
  ev.stopPropagation();
  ev.preventDefault();
  m.classList.toggle('on');
  toast(m.classList.contains('on') ? 'اتكشفت' : 'اتبلورت تاني');
}, true);
document.addEventListener('click', (ev) => {
  const n = ev.target && ev.target.closest ? ev.target.closest('#messages .msg.restricted') : null;
  if (!n) return;
  ev.stopPropagation();
  ev.preventDefault();
  n.classList.add('reveal');
  toast('دي رسالة من شخص مقيّد — اتكشفت');
}, true);

/* وصف بديل للصور (Alt) */
function openImageAlt(ref, m) {
  openModal('وصف الصورة',
    '<label class="field"><span>وصف بديل للصورة</span><input id="img-alt" maxlength="120" placeholder="مثال: صورة للساحل وقت الغروب" value="' + esc(m.alt || '') + '"></label>' +
    '<p class="muted small">الوصف بيظهر للقارئ الشاشي وفي عارض الصور — سيب الخانة فاضية لو عايز تشيله.</p>',
    'حفظ', async () => {
      const el = document.getElementById('img-alt');
      const v = ((el && el.value) || '').trim().slice(0, 120);
      closeModal();
      try {
        await updateDoc((ref && ref.ref) || ref, { alt: v });
        toast(v ? 'الوصف اتحفظ' : 'الوصف اتشال');
      } catch (e) { toast('الوصف ماحفظش: ' + ((e && (e.code || e.message)) || 'خطأ')); }
    });
}

/* ثيم لكل محادثة — لون الفقاعات بتاعتي في المحادثة دي بس */
const CHAT_THEMES = [null, '#134e3f', '#2b5278', '#4b3f72', '#5c2b3a'];
const CHAT_THEME_NAMES = ['افتراضي', 'أخضر', 'أزرق', 'بنفسجي', 'عنابي'];
function chatThemeGet(cid) { try { return Number(localStorage.getItem('chatTheme:' + cid) || 0) || 0; } catch (e) { return 0; } }
function applyChatTheme() {
  const box = document.getElementById('messages');
  if (!box) return;
  const cid = activeChat && activeChat.id;
  const ix = cid ? chatThemeGet(cid) : 0;
  const col = CHAT_THEMES[ix];
  if (col) box.style.setProperty('--tg-out', col); else box.style.removeProperty('--tg-out');
}
function cycleChatTheme() {
  if (!activeChat) return;
  const cid = activeChat.id;
  const ix = (chatThemeGet(cid) + 1) % CHAT_THEMES.length;
  try { localStorage.setItem('chatTheme:' + cid, String(ix)); } catch (e) {}
  applyChatTheme();
  toast('ثيم المحادثة: ' + CHAT_THEME_NAMES[ix]);
}

/* إرسال نص الشات كملف */
async function sendComposerAsFile() {
  if (!activeChat) return;
  const inp = document.getElementById('msg-input');
  const txt = ((inp && inp.value) || '').trim();
  openModal('إرسال كملف نصي',
    '<label class="field"><span>النص اللي هيتبعت كملف</span><textarea id="asfile-text" rows="4" style="width:100%">' + esc(txt) + '</textarea></label>' +
    '<p class="muted small">هيوصل كملف .txt بدل رسالة عادية — مفيد للأكواد واللستات الطويلة.</p>',
    'ابعت', async () => {
      const el = document.getElementById('asfile-text');
      const v = el ? el.value : '';
      if (!v.trim()) return toast('اكتب حاجة الأول');
      closeModal();
      try {
        const f = new File([v], 'رسالة.txt', { type: 'text/plain' });
        await sendFileBlob(f, 'ملف نصي');
        if (inp) { inp.value = ''; refreshComposerButtons(); }
      } catch (e) { toast('الملف مابعتش'); }
    });
}

/* نبضات لمسية عند الإرسال */
const HAPTIC_MS = [0, 10, 25, 45];
const HAPTIC_NAMES = ['مقفولة', 'خفيفة', 'متوسطة', 'قوية'];
function hapticTap() {
  const lvl = Number(ux.haptic || 0) || 0;
  if (!lvl) return;
  try { if (navigator.vibrate) navigator.vibrate(HAPTIC_MS[lvl] || 15); } catch (e) {}
}
function cycleHaptic() {
  const lvl = (Number(ux.haptic || 0) + 1) % HAPTIC_MS.length;
  ux.haptic = lvl;
  uxSave();
  toast('النبضات: ' + HAPTIC_NAMES[lvl]);
  hapticTap();
}

/* الوضع البطيء — رسالة واحدة كل مدة، لكل محادثة */
function slowSecs(cid) { try { return Number(localStorage.getItem('slowMode:' + cid) || 0) || 0; } catch (e) { return 0; } }
function slowSet(cid, secs) { try { localStorage.setItem('slowMode:' + cid, String(secs || 0)); } catch (e) {} }
function slowLast(cid) { try { return Number(localStorage.getItem('slowLast:' + cid) || 0) || 0; } catch (e) { return 0; } }
function slowTouch(cid) { try { localStorage.setItem('slowLast:' + cid, String(Date.now())); } catch (e) {} }
function slowSecsLabel(s) { return s === 60 ? 'دقيقة' : (s + ' ثانية'); }
function openSlowMode() {
  if (!activeChat) return;
  const cid = activeChat.id;
  const cur = slowSecs(cid);
  const opts = [[0, 'مقفول'], [5, '٥ ثواني'], [10, '١٠ ثواني'], [30, '٣٠ ثانية'], [60, 'دقيقة']];
  openModal('الوضع البطيء',
    '<p class="muted small">بيمنع إرسال أكتر من رسالة واحدة في المدة دي. مفيد في الجروبات.</p>' +
    opts.map(([s, l]) => '<button type="button" class="btn ghost" data-slow="' + s + '" style="margin-top:8px;display:block;width:100%">' + l + (cur === s ? ' ✓' : '') + '</button>').join(''),
    'تمام', async () => closeModal());
  document.querySelectorAll('[data-slow]').forEach((b) => b.addEventListener('click', () => {
    const s = Number(b.dataset.slow);
    slowSet(cid, s);
    closeModal();
    toast(s ? 'الوضع البطيء: رسالة كل ' + slowSecsLabel(s) : 'الوضع البطيء اتقفل');
  }));
}

/* القفز لتاريخ — أول رسالة في اليوم المختار أو بعده */
function msgMsOf(x) {
  const t = x && x.ts;
  if (!t) return 0;
  if (t.toMillis) return t.toMillis();
  if (t.seconds) return t.seconds * 1000;
  return typeof t === 'number' ? t : 0;
}
async function jumpToDate(ms) {
  const snap = lastMessagesSnap;
  if (!snap) return toast('افتح محادثة الأول');
  let docs = snap.docs.filter((d) => { const x = d.data(); return x && !x.deleted; });
  /* القفز لازم يشوف التاريخ كله، وإلا «مفيش رسايل في اليوم ده» تطلع غلط */
  let capped = false;
  if (activeChat) {
    try {
      const all = await dcHistory(activeChat.id, { max: 5000 });
      capped = all.length >= 5000;
      if (all.length > docs.length) docs = all.filter((d) => { const x = d.data(); return x && !x.deleted; });
    } catch (e) {}
  }
  if (!docs.length) return toast('مفيش رسايل في المحادثة دي');
  /* اليوم أقدم من اللي حمّلناه: نقول السقف بدل ما نهبط على أقدم رسالة ونعدّيها كأنها أول اليوم */
  const _oldest = msgMsOf(docs[docs.length - 1].data());
  if (capped && ms < _oldest) return toast('اليوم ده أقدم من آخر ٥٠٠٠ رسالة — السقف ٥٠٠٠');
  /* الترتيب مش مضمون: dcHistory تنازلي، وقايمة الشات الصغير بتيجي من الـsnapshot — بنرتّب بالوقت في الحالتين */
  const asc = docs.slice().sort((a, b) => msgMsOf(a.data()) - msgMsOf(b.data()));
  const hit = asc.find((d) => msgMsOf(d.data()) >= ms);
  if (!hit) return toast('مفيش رسايل في اليوم ده');
  const go = () => { try { jumpToMessage(hit.id); } catch (e) {} };
  if (!msgCache.has(hit.id)) {
    /* نضمّ التاريخ للعرض نفسه (olderDocs) بدل زيادة msgPage — الزيادة لوحدها مش بتجيب رسايل */
    try {
      /* نافذة ٣٠٠ حوالين اليوم المطلوب بس — دفع التاريخ كله في العرض بيعيد رسم آلاف العقد مع كل رسالة */
      const idx = asc.findIndex((d) => d.id === hit.id);
      const win = asc.slice(Math.max(0, idx - 60), Math.min(asc.length, idx + 240));
      const liveIds = new Set(((lastMessagesSnap && lastMessagesSnap.docs) || []).map((d) => d.id));
      const older = win.filter((d) => !liveIds.has(d.id));
      const _seen2 = new Set(olderDocs.map((d) => d.id));
      const _rest2 = olderDocs.filter((d) => !_seen2.has(d.id));
      const _keep2 = Math.max(0, 700 - older.length);
      olderDocs = (_keep2 ? _rest2.slice(-_keep2) : []).concat(older)
        .sort((x, y) => msgMsOf(x.data()) - msgMsOf(y.data()));
      if (activeChat) applyMessagesSnap(activeChat.id, { docs: liveDocs });
    } catch (e) {}
    setTimeout(go, 400);
    return;
  }
  go();
}
function openDateJump() {
  let iso = '';
  try { iso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); } catch (e) { iso = ''; }
  openModal('القفز لتاريخ',
    '<label class="field"><span>التاريخ</span><input id="jd-date" type="date" value="' + iso + '"></label><p class="muted small">هيوديك لأول رسالة في اليوم ده أو اللي بعده.</p>',
    'روح', async () => {
      const el = document.getElementById('jd-date');
      const v = el ? el.value : '';
      if (!v) return toast('اختار تاريخ');
      closeModal();
      const ms = new Date(v + 'T00:00:00').getTime();
      setTimeout(() => jumpToDate(ms), 150);
    });
}

function tgRow(icon, label, value, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ctx-row' + (cls ? ' ' + cls : '');
  b.innerHTML = '<span class="ci"><svg viewBox="0 0 24 24" width="22" height="22">' + (TG_ICON[icon] || '') + '</svg></span><span>' + label + '</span>' + (value ? '<span class="cv">' + value + '</span>' : '');
  return b;
}
function tgPanel(rows) {
  let p = document.getElementById('ctx-panel');
  if (!p) { p = document.createElement('div'); p.id = 'ctx-panel'; p.className = 'ctx-panel'; p.hidden = true; document.body.appendChild(p); }
  /* the panel is position:fixed; keep it on <body> so it shows on any screen
     (on #screen-profile its old parent was display:none and it never appeared) */
  if (p.parentElement !== document.body) document.body.appendChild(p);
  p.classList.remove('dropdown');
  p.style.top = ''; p.style.bottom = ''; p.style.right = ''; p.style.left = '';
  p.innerHTML = '';
  rows.forEach((r) => {
    if (r === '-') { const s = document.createElement('div'); s.className = 'ctx-sep'; p.appendChild(s); return; }
    p.appendChild(r);
  });
  p.hidden = false;
  return p;
}
function tgDropdown(rows, anchor) {
  const p = tgPanel(rows);
  p.classList.add('dropdown');
  const r = anchor.getBoundingClientRect();
  p.style.top = Math.round(r.bottom + 6) + 'px';
  p.style.bottom = 'auto';
  p.style.right = 'auto';
  const w = p.offsetWidth || 220;
  /* hang the panel under the button and keep it inside the screen on both sides */
  const left = Math.min(Math.max(8, Math.round(r.right - w)), Math.max(8, window.innerWidth - w - 8));
  p.style.left = left + 'px';
  return p;
}
function tgClosePanels() {
  const p = document.getElementById('ctx-panel');
  if (p) p.hidden = true;
  document.querySelectorAll('.screen.active').forEach(() => {});
}
document.addEventListener('click', (ev) => {
  const p = document.getElementById('ctx-panel');
  if (!p || p.hidden) return;
  if (!p.contains(ev.target) && !(ev.target.closest && ev.target.closest('#chat-menu-btn,#prof-menu,#saved-menu,#chat-menu'))) p.hidden = true;
}, true);

/* ---------- chat overflow (screenshot 4) ---------- */
const menuBtn = tgClone('chat-menu-btn');
if (menuBtn) menuBtn.addEventListener('click', async (ev) => {
  ev.stopPropagation();
  if (!activeChat) return;
  const snap = await getDoc(doc(db, 'chats', activeChat.id)).catch(() => null);
  const c = snap && snap.exists() ? snap.data() : {};
  const muted = !!(c.muted || {})[me.uid];
  const archived = !!(c.archived || {})[me.uid];
  const rows = [];
  const top = tgRow('top', 'الانتقال إلى أول رسالة'); top.onclick = () => { document.getElementById('messages').scrollTop = 0; document.getElementById('messages').scrollTo({ top: 0 }); tgClosePanels(); }; rows.push(top);
  const mute = tgRow('bell', muted ? 'إلغاء الكتم' : 'كتم'); mute.onclick = async () => { tgClosePanels(); await setDoc(doc(db, 'chats', activeChat.id), { muted: { [me.uid]: !muted } }, { merge: true }); toast(muted ? 'اتفك الكتم' : 'اتكتمت'); }; rows.push(mute);
  rows.push('-');
  const call = tgRow('phone', 'اتصال'); call.onclick = () => { tgClosePanels(); document.getElementById('audio-call-btn').click(); }; rows.push(call);
  const vcall = tgRow('video', 'مكالمة مرئية'); vcall.onclick = () => { tgClosePanels(); document.getElementById('video-call-btn').click(); }; rows.push(vcall);
  const bg = tgRow('brush', 'تغيير الخلفية'); bg.onclick = () => { tgClosePanels(); tgCycleWallpaper(); }; rows.push(bg);
  rows.push('-');
  const safeRow = tgRow('reply', 'وصلت بالسلامة');
  safeRow.onclick = () => { tgClosePanels(); sendQuickText('وصلت بالسلامة ✅'); };
  rows.push(safeRow);
  const nickRow = tgRow('reply', 'اسم دلع في المحادثة');
  nickRow.onclick = () => { tgClosePanels(); openNickname(); };
  rows.push(nickRow);
  const _slow = slowSecs(activeChat.id);
  const slowRow = tgRow('bell', 'الوضع البطيء', _slow ? (slowSecsLabel(_slow)) : 'مقفول');
  slowRow.onclick = () => { tgClosePanels(); openSlowMode(); };
  rows.push(slowRow);
  const dateRow = tgRow('top', 'القفز لتاريخ');
  dateRow.onclick = () => { tgClosePanels(); openDateJump(); };
  rows.push(dateRow);
  const themeRow = tgRow('brush', 'ثيم المحادثة', CHAT_THEME_NAMES[chatThemeGet(activeChat.id)]);
  themeRow.onclick = () => { tgClosePanels(); cycleChatTheme(); };
  rows.push(themeRow);
  const tplRow = tgRow('copy', 'قوالب رسائل رسمية');
  tplRow.onclick = () => { tgClosePanels(); openFormalTemplates(); };
  rows.push(tplRow);
  const usageRow = tgRow('info', 'استهلاك البيانات', 'تقديري');
  usageRow.onclick = () => { tgClosePanels(); openDataUsage(); };
  rows.push(usageRow);
  const fileRow = tgRow('copy', 'إرسال كملف نصي');
  fileRow.onclick = () => { tgClosePanels(); sendComposerAsFile(); };
  rows.push(fileRow);
  const _ruid = activeChat.peerUid;
  if (_ruid && _ruid !== me.uid) {
    const _ron = restrictOn(_ruid);
    const restrictRow = tgRow('eye', _ron ? 'إلغاء تقييد الشخص' : 'تقييد الشخص', _ron ? 'مقيّد' : '');
    restrictRow.onclick = () => {
      tgClosePanels();
      restrictSet(_ruid, !_ron);
      toast(_ron ? 'اتفك التقييد' : 'اتقيّد — رسايله هتتبلور لحد ما تدوس عليها');
      try { applyRestrict(); } catch (e) {}
    };
    rows.push(restrictRow);
  }
  const arch = tgRow('archive', archived ? 'إرجاع من الأرشيف' : 'إخفاء المحادثة'); arch.onclick = async () => { tgClosePanels(); await setDoc(doc(db, 'chats', activeChat.id), { archived: { [me.uid]: !archived }, archivedManual: { [me.uid]: Date.now() } }, { merge: true }); toast(archived ? 'رجعت للقائمة' : 'اتأرشفت'); show('#screen-home'); renderChats(); }; rows.push(arch);
  const more = tgRow('info', 'كل خيارات المحادثة'); more.onclick = () => { tgClosePanels(); document.getElementById('chat-more-btn').click(); }; rows.push(more);
  tgDropdown(rows, menuBtn);
});

/* wallpaper variants (free, three dark tints) */
const TG_WALLS = ['', '?tint=blue', '?tint=plain'];
let tgWallIx = 0;
function applyChatWallpaper(id) {
  if (!id) return;
  let ix = 0;
  try { ix = Number(localStorage.getItem('dchat.wall.' + id) || 0) || 0; } catch (e) {}
  tgWallIx = ix;
  const m = document.getElementById('messages');
  if (!m) return;
  const tint = TG_WALLS[ix];
  m.style.backgroundImage = ix === 0 ? '' : 'url(/wallpaper.svg' + tint + ')';
  if (ix === 2) { m.style.backgroundImage = 'none'; m.style.backgroundColor = 'var(--tg-window)'; }
  else if (ix === 0) { m.style.backgroundImage = ''; m.style.backgroundColor = ''; }
}
function tgCycleWallpaper() {
  tgWallIx = (tgWallIx + 1) % TG_WALLS.length;
  try { if (activeChat) localStorage.setItem('dchat.wall.' + activeChat.id, String(tgWallIx)); } catch (e) {}
  const m = document.getElementById('messages');
  const tint = TG_WALLS[tgWallIx];
  m.style.backgroundImage = tgWallIx === 0 ? '' : 'url(/wallpaper.svg' + tint + ')';
  if (tgWallIx === 2) { m.style.backgroundImage = 'none'; m.style.backgroundColor = 'var(--tg-window)'; }
  else if (tgWallIx === 0) { m.style.backgroundImage = ''; m.style.backgroundColor = ''; }
  toast(tgWallIx === 0 ? 'خلفية الرسومات' : tgWallIx === 1 ? 'خلفية أهدى' : 'خلفية سادة');
}

/* ---------- chat search pill ---------- */
const searchPill = tgClone('chat-search-pill');
if (searchPill) searchPill.addEventListener('click', () => document.getElementById('chat-search-btn').click());

/* ---------- peer pill -> profile ---------- */
const peerPill = tgClone('peer-pill');
if (peerPill) peerPill.addEventListener('click', () => tgOpenProfile());

async function tgOpenProfile() {
  if (!activeChat) return;
  const chat = activeChat;
  if (chat.isGroup) { void openChatInfo(); return; }   /* قناة/جروب: بياناتها، مش بروفايل شخص */
  const peerUid = chat.peerUid;
  if (peerUid && peerUid === me.uid && !chat.isGroup) { window.__shellTab?.('profile'); return; }
  const p = (peerUid && !chat.isGroup) ? await loadProfile(peerUid).catch(() => null) : null;
  if (activeChat !== chat || document.body.dataset.screen !== '#screen-chat') return;
  $('#screen-profile').dataset.profileMode = 'peer';
  const name = (p && p.name) || activeChat.label || '—';
  const av = document.getElementById('prof-av');
  if (p && p.photoURL) av.innerHTML = '<img src="' + esc(p.photoURL) + '" alt="">';
  else av.textContent = (name.trim()[0] || '?').toUpperCase();
  document.getElementById('prof-name').textContent = name;
  document.getElementById('prof-state').dir = 'rtl';
  document.getElementById('prof-state').textContent = p ? presenceLabel(p) : (activeChat.isGroup ? 'جروب' : '');
  const card = document.getElementById('prof-card');
  const rows = [];
  const chatIdNow = activeChat.id;
  /* البطاقة الموسعة: نبذة، اسم المستخدم، الرقم، الانضمام، جروبات مشتركة، إحصاء المحادثة */
  if (p && p.bio) rows.push('<div class="prof-row"><b>' + esc(String(p.bio).slice(0, 160)) + '</b><span>نبذة</span></div>');
  if (p && p.username) rows.push('<div class="prof-row"><b dir="ltr">@' + esc(p.username) + '</b><span>اسم المستخدم</span></div>');
  if (p && p.phone) rows.push('<div class="prof-row"><b data-profile-phone dir="ltr">' + esc(prettyPhone(p.phone)) + '</b><span>جوال</span></div>');
  if (p && p.lastSeen) rows.push('<div class="prof-row"><b>' + esc(fmtLastSeen(p)) + '</b><span>آخر ظهور</span></div>');
  if (p && p.createdAt) {
    const t = (p.createdAt.toMillis && p.createdAt.toMillis()) || (typeof p.createdAt === 'number' ? p.createdAt : 0);
    if (t) rows.push('<div class="prof-row"><b>' + esc(new Date(t).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' })) + '</b><span>عضو من</span></div>');
  }
  rows.push('<div class="prof-row"><b dir="ltr">' + esc((peerUid || '').slice(0, 12)) + '</b><span>المعرّف</span></div>');
  const sharedGroups = peerUid ? (allChats || []).filter((c) => c.type === 'group' && !c.channel && chatIsVisible(c) && (c.members || []).includes(peerUid) && (c.members || []).includes(me.uid)) : [];
  card.innerHTML = rows.join('');
  /* الإحصاء والتابات تخص المحادثة دي مش حسابي */
  window.__profPeerChat = chatIdNow;
  const sharedRow = document.createElement('button');
  sharedRow.type = 'button';
  sharedRow.className = 'prof-row prof-row-btn';
  sharedRow.innerHTML = '<b>' + sharedGroups.length + '</b><span>الجروبات المشتركة</span>';
  sharedRow.addEventListener('click', () => {
    openModal('الجروبات المشتركة', '<div id="profile-shared-groups" class="pick-list"></div>', 'تمام', closeModal);
    const sharedList = $('#profile-shared-groups');
    if (!sharedGroups.length) sharedList.append(el('p','muted small','مفيش جروبات بينكم'));
    for (const group of sharedGroups) {
      const name = group.name || group.title || 'جروب';
      const button = el('button','btn ghost',name); button.type='button';
      button.addEventListener('click', () => { closeModal(); void openChat(group.id,null,name,{isGroup:true,members:group.members,photo:group.photo || ''}); });
      sharedList.append(button);
    }
  });
  card.appendChild(sharedRow);
  const mediaRow = document.createElement('button');
  mediaRow.type = 'button';
  mediaRow.className = 'prof-row prof-row-btn';
  mediaRow.innerHTML = '<b>افتح</b><span>الوسائط المشتركة</span>';
  mediaRow.addEventListener('click', () => {
    show('#screen-chat');
    setTimeout(() => { const b = document.getElementById('media-btn'); if (b) b.click(); }, 250);
  });
  card.appendChild(mediaRow);
  const screen = $('#screen-profile');
  // Peer profiles must keep the currently open chat for back/call/mute.
  show('#screen-profile', { keepChat: true });
  screen.querySelector('.prof-wrap').scrollTop = 0;
  window.__paintProfileMode?.();
  window.__paintProfileStats?.();
}
const profBack = document.getElementById('prof-back');
if (profBack) profBack.addEventListener('click', () => show(activeChat ? '#screen-chat' : '#screen-home'));
const profMsg = document.getElementById('prof-msg');
if (profMsg) profMsg.addEventListener('click', () => show('#screen-chat'));
const profCall = document.getElementById('prof-call');
if (profCall) profCall.addEventListener('click', () => document.getElementById('audio-call-btn').click());
const profVcall = document.getElementById('prof-vcall');
if (profVcall) profVcall.addEventListener('click', () => document.getElementById('video-call-btn').click());
const profMute = document.getElementById('prof-mute');
if (profMute) profMute.addEventListener('click', async () => {
  if (!activeChat) return;
  const snap = await getDoc(doc(db, 'chats', activeChat.id)).catch(() => null);
  const c = snap && snap.exists() ? snap.data() : {};
  const muted = !!(c.muted || {})[me.uid];
  await setDoc(doc(db, 'chats', activeChat.id), { muted: { [me.uid]: !muted } }, { merge: true });
  toast(muted ? 'اتفك الكتم' : 'اتكتمت');
});
const profMenu = document.getElementById('prof-menu');
if (profMenu) profMenu.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const rows = [];
  const cp = tgRow('copy', 'نسخ رقم الموبايل'); cp.onclick = async () => { tgClosePanels(); const t = document.querySelector('#prof-card [data-profile-phone]'); if (!t || !t.textContent.trim() || t.textContent === '—') return toast('مفيش رقم ظاهر'); const ok = await copyText(t.textContent); toast(ok ? 'اتنسخ' : 'النسخ ماحصلش'); }; rows.push(cp);
  const bl = tgRow('bell', 'كتم المحادثة'); bl.onclick = () => { tgClosePanels(); if (profMute) profMute.click(); }; if (activeChat) rows.push(bl);
  tgDropdown(rows, profMenu);
});

/* ---------- message context panel (screenshot 8) ---------- */
const tgOldActions = messageActions;
messageActions = function (ref, m) {
  const mine = m.from === me.uid;
  const rows = [];
  const strip = document.createElement('div');
  strip.className = 'ctx-react';
  ['👍', '❤️', '😂', '😮', '😢', '🔥'].forEach((e) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = e;
    b.onclick = async (ev) => {
      ev.stopPropagation();
      tgClosePanels();
      const mineNow = !!(m.reactions && Array.isArray(m.reactions[e]) && m.reactions[e].indexOf(me.uid) >= 0);
      try { await updateDoc(ref.ref, new FieldPath('reactions', e), mineNow ? arrayRemove(me.uid) : arrayUnion(me.uid)); }
      catch (err) { toast('التفاعل ماحصلش'); }
    };
    strip.appendChild(b);
  });
  /* الإيموجي المخصص كان قاصر على المودال القديم اللي مابقاش يتفتح من الضغط المطوّل — زرار ＋ هنا يوصّله */
  const plus = document.createElement('button');
  plus.type = 'button'; plus.id = 'ctx-react-more'; plus.title = 'إيموجي تاني'; plus.textContent = '＋';
  plus.onclick = (ev) => {
    ev.stopPropagation();
    tgClosePanels();
    openModal('رد فعل بإيموجي', '<label class="field"><span>اكتب إيموجي</span><input id="react-custom" maxlength="8" placeholder="🙂"></label>', 'حطّه', async () => {
      const v = (document.getElementById('react-custom')?.value || '').trim();
      if (!v) return toast('اكتب إيموجي');
      try {
        const cur = !!(m.reactions && Array.isArray(m.reactions[v]) && m.reactions[v].indexOf(me.uid) >= 0);
        await updateDoc(ref.ref, new FieldPath('reactions', v), cur ? arrayRemove(me.uid) : arrayUnion(me.uid));
        closeModal();
        toast('اتحط الرد');
      } catch (e) { try { window.__reactErr = (e && (e.code || e.message)) || String(e); } catch (_) {} toast('الرد ماحصلش'); }
    });
  };
  strip.appendChild(plus);
  rows.push(strip);
  const rep = tgRow('reply', 'رد'); rep.onclick = () => { tgClosePanels(); setReply({ ...m, id: ref.id }, ''); }; rows.push(rep);
  const cp = tgRow('copy', 'نسخ'); cp.onclick = async () => { tgClosePanels(); const t = m.text || ''; if (!t) return toast('مفيش نص يتنسخ'); const ok = await copyText(t); toast(ok ? 'اتنسخ' : 'النسخ ماحصلش'); }; rows.push(cp);
  const sel = tgRow('select', 'تحديد ونسخ'); sel.onclick = () => { tgClosePanels(); tgEnterSelect(ref.id); }; rows.push(sel);
  /* رابط الرسالة: بيفتح المحادثة ويوصّل للرسالة نفسها (?chat=<id>&msg=<id>) */
  const mlink = tgRow('copy', 'نسخ رابط الرسالة'); mlink.onclick = async () => {
    tgClosePanels();
    const cid = activeChat && activeChat.id;
    if (!cid) return toast('افتح المحادثة الأول');
    const url = location.origin + '/?chat=' + encodeURIComponent(cid) + '&msg=' + encodeURIComponent(ref.id);
    const ok = await copyText(url);
    if (ok) return toast('اتنسخ رابط الرسالة');
    /* لو الكليبورد مرفوض (متصفح/صلاحية) بنعرض الرابط نفسه عشان المستخدم ينسخه بإيده */
    openModal('رابط الرسالة',
      '<label class="field"><span>الرابط</span><input id="msg-link-input" type="text" readonly value="' + esc(url) + '"></label>' +
      '<p class="muted small">النسخ التلقائي ماحصلش — علّم على الرابط وانسخه.</p>',
      'تمام', () => closeModal());
    setTimeout(() => { try { const i = document.getElementById('msg-link-input'); if (i) { i.focus(); i.select(); } } catch (e) {} }, 120);
  }; rows.push(mlink);
  const hasMedia = m.type !== 'system' && !!(m.file || m.audioId || m.image || m.video || (m.type && m.type !== 'text'));
  const fw = tgRow('forward', hasMedia ? 'تحويل النص فقط' : 'تحويل'); fw.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById('act-forward'); if (b) b.click(); }, 60); }; rows.push(fw);
  const pin = tgRow('pin', 'تثبيت'); pin.onclick = async () => {
    tgClosePanels();
    try {
      await setDoc(doc(db, 'chats', activeChat.id), { pinnedMessage: { id: ref.id, text: (m.text || 'رسالة').slice(0, 80), by: me.uid } }, { merge: true });
      /* قايمة مثبتات خاصة بكل محادثة على المستند الخاص — أكتر من رسالة، ومحدش غيري بيشوفها */
      const cur = ((myPrivate && myPrivate.pins && myPrivate.pins[activeChat.id]) || []).filter((x) => x && x.id !== ref.id);
      cur.push({ id: ref.id, text: (m.text || 'رسالة').slice(0, 80), at: Date.now() });
      const next = Object.assign({}, (myPrivate && myPrivate.pins) || {}, { [activeChat.id]: cur.slice(-50) });
      await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { pins: next }, { merge: true });
      myPrivate = Object.assign({}, myPrivate || {}, { pins: next });
      toast('اتثبتت — ' + cur.length + ' مثبتة');
    } catch (e) { toast('التثبيت ماحصلش'); }
  }; rows.push(pin);
  if (m.type === 'sticker' && m.sticker && m.sticker.fileId) {
    const fav = tgRow('save', 'نجمة — احفظ في استيكراتي');
    fav.onclick = async () => {
      tgClosePanels();
      try {
        const snap = await getDoc(doc(db, 'fileNotes', m.sticker.fileId));
        const d = snap.exists() ? String(snap.data().data || '') : '';
        if (!d) return toast('مش لاقي صورة الستيكر');
        toast(stkLibAdd(d) ? 'اتحفظ في استيكراتي' : 'محفوظ عندك بالفعل');
      } catch (e) { toast('الحفظ ماحصلش'); }
    };
    rows.push(fav);
  }
  const rem = tgRow('bell', 'فكّرني بالرسالة'); rem.onclick = () => { tgClosePanels(); openReminder(m); }; rows.push(rem);
  if (mine) {
    const sched = ((chatMeta || {}).scheduledDeletes || {})[ref.id];
    if (sched && sched.at) {
      /* الوقت لوحده كان بيضيّع اليوم: جدولة بعد أسبوع كانت بتبان «03:49 ص» زي جدولة بعد دقيقة */
      const whenDate = new Date(sched.at);
      const whenTime = whenDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
      const sameDay = whenDate.toDateString() === new Date().toDateString();
      const when = sameDay ? whenTime : whenDate.toLocaleDateString('ar-EG-u-nu-latn', { day: '2-digit', month: '2-digit' }) + ' · ' + whenTime;
      const cr = tgRow('trash', 'إلغاء الحذف · ' + when);
      cr.onclick = async () => {
        tgClosePanels();
        try { await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('scheduledDeletes', ref.id), null); toast('اتلغت الجدولة'); }
        catch (e) { toast('ماحصلش'); }
      };
      rows.push(cr);
    } else {
      const sr = tgRow('trash', 'جدولة حذف للطرفين');
      sr.onclick = () => {
        tgClosePanels();
        const opts = [[60000, 'بعد دقيقة'], [3600000, 'بعد ساعة'], [21600000, 'بعد ٦ ساعات'], [86400000, 'بعد يوم'], [604800000, 'بعد أسبوع']];
        openModal('حذف مجدول للطرفين',
          '<p class="muted small">الرسالة هتتحذف عندك وعند الطرف التاني في الوقت اللي تختاره.</p>' +
          '<div class="hl-grid" style="grid-template-columns:1fr">' + opts.map((o) => '<button type="button" class="hl-sw" data-ms="' + o[0] + '" style="background:#1b2430;color:#e7eef7">' + o[1] + '</button>').join('') + '</div>',
          'إغلاق', () => closeModal());
        document.querySelectorAll('.hl-sw[data-ms]').forEach((b) => b.addEventListener('click', async () => {
          const at = Date.now() + Number(b.dataset.ms);
          closeModal();
          try {
            await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('scheduledDeletes', ref.id), { at, by: me.uid });
            toast('اتجدول الحذف');
          } catch (e) { toast('الجدولة ماحصلتش'); }
        }));
      };
      rows.push(sr);
    }
  }
  if (mine) { const ed = tgRow('select', 'تعديل الرسالة'); ed.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById('act-edit'); if (b) b.click(); }, 60); }; rows.push(ed); }
  const del = tgRow('trash', mine ? 'حذف للطرفين' : 'حذف عندي', '', 'danger'); del.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById(mine ? 'act-del' : 'act-hide'); if (b) b.click(); }, 60); }; rows.push(del);
  const hlr = tgRow('select', 'تظليل الرسالة بلون');
  hlr.onclick = () => {
    tgClosePanels();
    const colors = [['', 'بدون'], ['#f5d76e', 'أصفر'], ['#7ee081', 'أخضر'], ['#7fb8f5', 'أزرق'], ['#f19bb6', 'وردي']];
    openModal('تظليل الرسالة',
      '<p class="muted small">التظليل بيبان عندك انت بس.</p>' +
      '<div class="hl-grid">' + colors.map((c) => '<button type="button" class="hl-sw" data-c="' + c[0] + '" style="background:' + (c[0] || 'transparent') + '">' + c[1] + '</button>').join('') + '</div>',
      'إغلاق', () => closeModal());
    document.querySelectorAll('.hl-sw').forEach((b) => b.addEventListener('click', async () => {
      const col = b.dataset.c;
      closeModal();
      try {
        if (!activeChat) return;
        await updateDoc(doc(db, 'chats', activeChat.id), new FieldPath('highlights', ref.id, me.uid), col);
        toast(col ? 'اتظللت' : 'اتشال التظليل');
      } catch (e) { toast('ماحصلش'); }
    }));
  };
  rows.push(hlr);
  const stm = tgRow('info', 'اعملها ستوري');
  stm.onclick = () => { tgClosePanels(); storyFromMessage(m); };
  rows.push(stm);
  const hist = ((((chatMeta || {}).editLog || {})[ref.id]) || []);
  if (hist.length) {
    const hr = tgRow('info', 'سجل التعديلات (' + hist.length + ')');
    hr.onclick = () => {
      tgClosePanels();
      const fmt = (t) => { try { return new Date(t).toLocaleString('ar-EG-u-nu-latn'); } catch (e) { return '—'; } };
      const items = hist.map((h, i) => '<div class="prof-row"><b>نسخة ' + (i + 1) + '</b><span>' + esc(h.text || '') + '<br><small class="muted">' + esc(fmt(h.at)) + '</small></span></div>').join('');
      openModal('سجل تعديلات الرسالة',
        '<div class="prof-card">' + items + '<div class="prof-row"><b>الحالية</b><span>' + esc(m.text || '') + '</span></div></div>',
        'تمام', () => closeModal());
    };
    rows.push(hr);
  }
  /* وصف الصورة (Alt): الواجهة جاهزة، بس الحفظ مستني السماح بحقل alt في قواعد الرسايل.
     الصف مخفي لحد ما القواعد تتعدّل — زر بيرجّع خطأ أسوأ من ميزة ناقصة. */
  {
    const _tid = (ref && ref.ref && ref.ref.id) || (ref && ref.id) || '';
    const _reps = ((lastMessagesSnap && lastMessagesSnap.docs) || []).filter((d) => {
      const x = d.data();
      return x && !x.deleted && x.replyTo && x.replyTo.id === _tid;
    }).length;
    const thRow = tgRow('reply', _reps ? ('الردود (' + _reps + ')') : 'الردود');
    thRow.onclick = () => { tgClosePanels(); openThread(ref, m); };
    rows.push(thRow);
    const _mtId = (ref && ref.ref && ref.ref.id) || (ref && ref.id) || '';
    const _mtCur = msgTagGet((activeChat && activeChat.id) || '', _mtId);
    const mtRow = tgRow('info', _mtCur ? ('وسم الرسالة: ' + _mtCur) : 'وسم الرسالة');
    mtRow.onclick = () => { tgClosePanels(); openMsgTag(ref, m); };
    rows.push(mtRow);
    /* تثبيت الرسالة دي في المحادثة (مثبتات محلية على الجهاز) */
    const _pinId = (ref && ref.ref && ref.ref.id) || (ref && ref.id) || '';
    const _pinChat = (activeChat && activeChat.id) || '';
    const _pinned = _pinChat ? dcPinsOf(_pinChat).some((x) => dcPinId(x) === _pinId) : false;
    const pinRow = tgRow('save', _pinned ? 'شيل تثبيت الرسالة' : 'تثبيت الرسالة في المحادثة');
    pinRow.onclick = () => {
      tgClosePanels();
      if (!_pinChat || !_pinId) { toast('مش عارف الرسالة'); return; }
      const key = 'dcPins:' + _pinChat;
      const cur = dcPinsOf(_pinChat);
      const i = cur.findIndex((x) => dcPinId(x) === _pinId);
      if (i >= 0) cur.splice(i, 1);
      else cur.push({ id: _pinId, text: String(m.text || m.type || 'رسالة').slice(0, 80) });
      DCset(key, cur.slice(-20));
      try { renderLocalPins(); } catch (e) {}
      toast(i >= 0 ? 'اتشال التثبيت من المحادثة' : 'اتثبتت في المحادثة');
    };
    rows.push(pinRow);
  }
  /* وصف الصورة: القواعد بتسمح للمرسل بس بتعديل alt على رسالته، فالصف لرسايلي أنا بس —
     على صورة حد تاني الـupdateDoc هيرجع permission-denied وتوشت خطأ بلا فايدة. */
  if (mine && ((m.type === 'image') || (m.type === 'file' && m.file && /^image\//.test(String(m.file.mime || ''))))) {
    const altRow = tgRow('info', m.alt ? 'تعديل وصف الصورة' : 'وصف الصورة (Alt)');
    altRow.onclick = () => { tgClosePanels(); openImageAlt(ref, m); };
    rows.push(altRow);
  }
  rows.push('-');
  const sv = tgRow('save', (typeof starredIds !== 'undefined' && starredIds.has(ref.id)) ? 'إزالة من الرسائل المحفوظة' : 'حفظ في الرسائل المحفوظة'); sv.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById('act-star'); if (b) b.click(); }, 60); }; rows.push(sv);
  const inf = tgRow('info', 'تفاصيل الرسالة'); inf.onclick = () => {
    tgClosePanels();
    const when = m.ts && m.ts.toDate ? m.ts.toDate().toLocaleString('ar-EG-u-nu-latn') : '—';
    const _wtxt = String(m.text || '').trim();
    const _words = _wtxt ? _wtxt.split(/\s+/).length : 0;
    const _read = _words ? Math.max(1, Math.round((_words / 200) * 60)) : 0;
    openModal('تفاصيل الرسالة', '<div class="prof-card"><div class="prof-row"><b>' + esc(fmtTime(m.ts)) + '</b><span>الوقت</span></div><div class="prof-row"><b>' + esc(when) + '</b><span>التاريخ</span></div><div class="prof-row"><b>' + esc(mine ? 'أنا' : senderName(m.from)) + '</b><span>المرسل</span></div><div class="prof-row"><b>' + esc(m.type || 'text') + '</b><span>النوع</span></div><div class="prof-row"><b>' + _words + ' كلمة · ' + _wtxt.length + ' حرف</b><span>وقت القراءة ~' + _read + ' ثانية</span></div></div>', 'تمام', async () => closeModal());
  }; rows.push(inf);
  tgPanel(rows);
};

/* ---------- attach sheet (screenshots 2 & 3) ---------- */
const tgSheet = document.getElementById('attach-sheet');
/* The phone's own gallery, through the native bridge. Returns true when it took over the grid. */
async function tgDeviceGallery(grid) {
  if (!window.NativeGallery || !window.NativeGallery.list) return false;
  const camTile = grid.firstChild;
  const render = (items) => {
    grid.innerHTML = '';
    if (camTile) grid.appendChild(camTile);
    if (!items.length) {
      const line = document.createElement('p');
      line.className = 'attach-empty';
      line.textContent = 'مفيش صور أو فيديوهات على الجهاز';
      grid.appendChild(line);
      return;
    }
    const tiles = items.map((it) => {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'attach-tile';
      t.dataset.id = String(it.id);
      t.dataset.video = it.video ? '1' : '0';
      t.innerHTML = '<span class="pick"></span>' + (it.video ? '<span class="dur">▶</span>' : '');
      t.onclick = () => tgSendGalleryItem(t, it);
      grid.appendChild(t);
      return { t, it };
    });
    /* Thumbnails in small batches: the bridge hands back a data URL per tile. */
    let i = 0;
    const step = () => {
      for (let n = 0; n < 6 && i < tiles.length; n++, i++) {
        const { t, it } = tiles[i];
        try {
          const src = NativeGallery.thumb(Number(it.id), !!it.video, 220);
          if (src) t.insertAdjacentHTML('afterbegin', '<img src="' + src + '" alt="">');
        } catch (e) {}
      }
      if (i < tiles.length) setTimeout(step, 16);
    };
    step();
  };
  if (!NativeGallery.granted()) {
    grid.innerHTML = '';
    if (camTile) grid.appendChild(camTile);
    const line = document.createElement('p');
    line.className = 'attach-empty';
    line.textContent = 'اسمح بالوصول لصور الجهاز علشان تظهر هنا';
    grid.appendChild(line);
    window.__onGalleryPerm = (ok) => {
      window.__onGalleryPerm = null;
      if (!ok) return;
      let items = [];
      try { items = JSON.parse(NativeGallery.list(300) || '[]'); } catch (e) {}
      render(items);
    };
    NativeGallery.ask();
    return true;
  }
  let items = [];
  try { items = JSON.parse(NativeGallery.list(300) || '[]'); } catch (e) {}
  render(items);
  return true;
}

/* A tile in the phone's gallery: read the file through the bridge and send it as a message. */
async function tgSendGalleryItem(tile, it) {
  if (!activeChat) { toast('اختار محادثة الأول'); return; }
  if (tile.dataset.busy === '1') return;
  tile.dataset.busy = '1';
  tile.classList.add('on');
  try {
    let data = '';
    try { data = (window.NativeGallery && NativeGallery.data) ? String(NativeGallery.data(Number(it.id), !!it.video) || '') : ''; } catch (e) { data = ''; }
    if (!data || data.indexOf(',') < 0) { toast('مش قادر أقرا الملف ده من المعرض'); return; }
    const comma = data.indexOf(',');
    const mime = (data.slice(5, comma).split(';')[0]) || (it.video ? 'video/mp4' : 'image/jpeg');
    const bin = atob(data.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = (mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('quicktime', 'mov');
    const name = it.name || ((it.video ? 'فيديو-' : 'صورة-') + Date.now() + '.' + ext);
    tgCloseAttach();
    previewThenSend(new File([bytes], name, { type: mime }));
  } catch (e) {
    console.error('gallery send', e);
    toast('مش قادر أبعت الملف ده');
  } finally {
    tile.dataset.busy = '';
    tile.classList.remove('on');
  }
}

/* A tile from the conversations grid (the web has no device gallery): show it full size. */
function tgViewShot(v, isVid) {
  const open = (src) => {
    if (!src) { toast('مش قادر أفتح الملف ده'); return; }
    openMediaViewer(src, isVid ? 'video' : 'image', '');
  };
  if (v && v.url) return open(v.url);
  const f = v && v.file;
  if (f && f.fileId) {
    getDoc(doc(db, 'fileNotes', f.fileId))
      .then((s) => open(s.exists() ? String(s.data().data || '') : ''))
      .catch(() => toast('مش قادر أفتح الملف ده'));
    return;
  }
  toast('مش قادر أفتح الملف ده');
}

async function tgOpenAttach() {
  const grid = document.getElementById('attach-grid');
  /* the sheet is shown first: every option is a pill that needs no device bridge,
     and a bridge that is slow or missing must never hold the whole sheet back. */
  tgSheet.hidden = false;
  requestAnimationFrame(() => tgSheet.classList.add('open'));
  grid.innerHTML = '';
  const cam = document.createElement('button');
  cam.type = 'button'; cam.className = 'attach-tile cam';
  cam.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path fill="currentColor" d="M9 3l-1.5 2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.5L15 3H9zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/></svg>';
  cam.onclick = () => { tgCloseAttach(); openInAppCamera('photo'); };
  grid.appendChild(cam);
  if (await tgDeviceGallery(grid)) return;
  const seen = new Set();
  const shots = [];
  const push = (v) => {
    if (!v || v.deleted) return;
    const f = v.file || null;
    const mime = (f && f.mime) || '';
    const isImg = v.type === 'image' || (v.type === 'file' && mime.indexOf('image/') === 0);
    const isVid = v.type === 'video' || (v.type === 'file' && mime.indexOf('video/') === 0);
    if (!isImg && !isVid) return;
    if (!v.url && !(f && f.fileId)) return;
    const key = v.url || (f && f.fileId);
    if (seen.has(key)) return;
    seen.add(key);
    shots.push({ v, isVid, key, t: (v.ts && v.ts.toMillis) ? v.ts.toMillis() : (v.ts || 0) });
  };
  if (lastMessagesSnap) lastMessagesSnap.docs.forEach((d) => push(d.data()));
  /* آخر ٢٠ محادثة بس، وبالتوازي — مش كل المحادثات واحدة ورا التانية */
  const otherIds = (allChats || [])
    .filter((c) => !(activeChat && c.id === activeChat.id))
    .sort((a, b) => ((b.lastAt && b.lastAt.toMillis ? b.lastAt.toMillis() : 0) - (a.lastAt && a.lastAt.toMillis ? a.lastAt.toMillis() : 0)))
    .slice(0, 20)
    .map((c) => c.id);
  await Promise.all(otherIds.map(async (cid) => {
    const s2 = await getDocs(query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), limit(30))).catch(() => null);
    if (s2) s2.docs.forEach((d) => push(d.data()));
  }));
  shots.sort((a, b) => b.t - a.t);
  if (!shots.length) {
    const line = document.createElement('p');
    line.className = 'attach-empty';
    line.textContent = 'مفيش صور أو فيديوهات في المحادثات لسه';
    grid.appendChild(line);
  }
  shots.slice(0, 18).forEach(({ v, isVid }) => {
    const t = document.createElement('button');
    t.type = 'button'; t.className = 'attach-tile';
    t.innerHTML = '<span class="pick"></span>' + (isVid ? '<span class="dur">▶</span>' : '');
    t.onclick = () => tgViewShot(v, isVid);
    grid.appendChild(t);
    const f = v.file;
    if (v.url) {
      t.insertAdjacentHTML('afterbegin', isVid
        ? '<video src="' + esc(v.url) + '" muted playsinline></video>'
        : '<img src="' + esc(v.url) + '" alt="">');
    } else if (f && f.fileId) {
      /* the bytes of a file message live in fileNotes as a data URL */
      getDoc(doc(db, 'fileNotes', f.fileId)).then((snap) => {
        const data = snap.exists() ? String(snap.data().data || '') : '';
        if (!data) return;
        t.insertAdjacentHTML('afterbegin', isVid
          ? '<video src="' + esc(data) + '" muted playsinline></video>'
          : '<img src="' + esc(data) + '" alt="">');
      }).catch(() => {});
    }
  });
  tgSheet.hidden = false;
  requestAnimationFrame(() => tgSheet.classList.add('open'));
}
/* The sheet is draggable: it opens at 76% and can be pulled up to almost the full screen. */
(function attachSheetDrag() {
  const sheet = document.getElementById('attach-sheet');
  if (!sheet) return;
  let startY = 0, startH = 0, dragging = false;
  const begin = (ev) => {
    if (!sheet.classList.contains('open')) return;
    dragging = true;
    startY = ev.clientY;
    startH = sheet.getBoundingClientRect().height;
    sheet.style.transition = 'none';
    try { ev.target.setPointerCapture(ev.pointerId); } catch (e) {}
  };
  const move = (ev) => {
    if (!dragging) return;
    const h = Math.max(Math.round(innerHeight * 0.45), Math.min(Math.round(innerHeight * 0.94), startH - (ev.clientY - startY)));
    sheet.style.height = h + 'px';
  };
  const end = () => { if (!dragging) return; dragging = false; sheet.style.transition = ''; };
  sheet.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.attach-grip')) begin(ev);
  });
  sheet.addEventListener('pointermove', move);
  sheet.addEventListener('pointerup', end);
  sheet.addEventListener('pointercancel', end);
})();

window.__tgOpenAttach = tgOpenAttach;   // test hook: the sheet is opened from the clip icon

function tgCloseAttach() {
  tgSheet.classList.remove('open');
  setTimeout(() => { tgSheet.hidden = true; }, 200);
}
const pinBtn = tgClone('pin-btn');
if (pinBtn) pinBtn.addEventListener('click', (ev) => { ev.stopPropagation(); if (tgSheet.hidden) tgOpenAttach(); else tgCloseAttach(); });
/* The clip button is rebuilt with the header, which drops listeners bound to the element.
   One delegated listener keeps it working, and it opens the same single sheet as the button. */
document.addEventListener('click', (ev) => {
  const t = ev.target;
  if (!t || !t.closest || !t.closest('#pin-btn')) return;
  ev.stopPropagation();
  if (tgSheet.hidden) tgOpenAttach(); else tgCloseAttach();
}, true);
document.querySelectorAll('#attach-bar .attach-pill').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#attach-bar .attach-pill').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    const act = b.dataset.act;
    if (act === 'gallery') {
      const g = document.getElementById('attach-grid');
      if (g) g.scrollTop = 0;
      return;
    }
    tgCloseAttach();
    if (act === 'album') { const ai = document.getElementById('album-input'); if (ai) ai.click(); }
    if (act === 'sticker') { closeSheets(); stickerPicker(); }
    if (act === 'outing') { closeSheets(); outingComposer(); }
    if (act === 'file') document.getElementById('attach-btn').click();
    if (act === 'loc') document.getElementById('loc-btn').click();
    if (act === 'liveloc') {
      closeSheets();
      openModal('مشاركة الموقع المباشرة', '<p class="muted small" style="margin-top:0">موقعك هيتحدث تلقائيًا والطرف التاني هيشوفه على الخريطة لحد ما الوقت يخلص أو توقفها.</p>',
        'إغلاق', () => closeModal());
      const box = document.getElementById('modal-body');
      if (box) {
        const row = document.createElement('div');
        row.className = 'hl-grid';
        row.style.gridTemplateColumns = '1fr';
        [[15, '١٥ دقيقة'], [60, 'ساعة']].forEach(([m, label]) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'hl-sw'; b.textContent = label;
          b.style.background = '#1b2430'; b.style.color = '#e7eef7';
          b.onclick = () => { closeModal(); startLiveLocation(m); };
          row.appendChild(b);
        });
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button'; stopBtn.className = 'hl-sw'; stopBtn.textContent = 'إيقاف المشاركة';
        stopBtn.style.background = '#3a1c1c'; stopBtn.style.color = '#ffb4b4'; stopBtn.style.marginTop = '8px';
        stopBtn.onclick = () => { closeModal(); stopLiveLocation(); };
        box.appendChild(row); box.appendChild(stopBtn);
      }
    }
    if (act === 'audio') {
      // the recorder arms on a pointer press; a synthetic click would never start it.
      // Tap once here to start, tap again to stop and send — the same hands-free flow the mic uses.
      if (holdRec) finishHoldRecording(); else beginHoldRecording();
    }
    if (act === 'camera') openInAppCamera('photo');
    if (act === 'camera-video') openInAppCamera('video');
    if (act === 'contact') openContactPicker();
  });
});
document.getElementById('attach-grid').addEventListener('dblclick', () => {});
/* tapping the conversation above the sheet closes it */
document.addEventListener('click', (ev) => {
  if (!tgSheet || tgSheet.hidden) return;
  if (tgSheet.contains(ev.target)) return;
  if (ev.target.closest && ev.target.closest('#pin-btn')) return;
  tgCloseAttach();
}, true);

/* ---------- emoji panel (screenshot 9) ---------- */
const TG_EMOJI = {
  '🕘': '👍 ❤️ 😂 😮 😢 🔥 🥰 😍 🙏 👌 🎉 😊 🤔 😅 🙈 💯 👏 ✅ 😭 😂 🤝 ✨',
  '😀': '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👿 🤡 💩 👻 💀 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾',
  '🐱': '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐜 🐢 🐍 🦎 🐙 🦑 🦐 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦛 🐪 🦒 🐄 🐑 🐐 🦌 🐕 🐈 🐓 🦃 🦚 🦜 🕊 🐇 🦝 🐁 🐀 🐿 🦔',
  '🍎': '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🥬 🥒 🌶 🫑 🌽 🥕 🫒 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧇 🥞 🧈 🍳 🧀 🥓 🥩 🍗 🍖 🍔 🍟 🍕 🌭 🥪 🌮 🌯 🥙 🧆 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🥠 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 ☕ 🍵 🧃 🥤 🍺 🍻 🥂 🍷 🥃 🍸 🍹',
  '⚽': '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 🥌 🎿 ⛸ 🥾 🥿 👟 🎳 🏆 🏅 🎖 🏵 🎗 🎫 🎟 🎪 🤹 🎭 🩰 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🪘 🎷 🎺 🪗 🎸 🪕 🎻 🎲 ♟ 🎯 🎮 🕹 🎰',
  '🚗': '🚗 🚕 🚙 🚌 🚎 🏎 🚓 🚑 🚒 🚐 🚚 🚛 🚜 🦯 🦽 🦼 🛴 🚲 🛵 🏍 🛺 🚨 🚔 🚍 🚘 🚖 🚡 🚠 🚟 🚃 🚋 🚞 🚝 🚄 🚅 🚈 🚂 🚆 🚇 🚊 🚉 ✈ 🛫 🛬 🛩 💺 🛰 🚀 🛸 🚁 🛶 ⛵ 🚤 🛥 🛳 ⛴ 🚢 ⚓ ⛽ 🚧 🚦 🚥 🗺 🗿 🗽 🗼 🏰 🏯 🏟 🎡 🎢 🎠 ⛲ ⛱ 🏖 🏝 🏜 🌋 ⛰ 🏔 🗻 🏕 🏠 🏡 🏘 🏚 🏗 🏭 🏢 🏬 🏣 🏤 🏥 🏦 🏨 🏪 🏫 🏩 💒 🏛 ⛪ 🕌 🕍 🛕 🕋 ⛩ 🛤 🛣 🗾 🎑 🏞 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙 🌃 🌌 🌉 🌁',
  '💡': '⌚ 📱 📲 💻 ⌨ 🖥 🖨 🖱 🖲 🕹 🗜 💽 💾 💿 📀 📼 📷 📸 📹 🎥 📽 🎞 📞 ☎ 📟 📠 📺 📻 🎙 🎚 🎛 🧭 ⏱ ⏲ ⏰ 🕰 ⌛ ⏳ 📡 🔋 🔌 💡 🔦 🕯 🪔 🧯 🛢 💸 💵 💰 💳 💎 ⚖ 🧰 🔧 🔨 ⚒ 🛠 ⛏ 🔩 ⚙ 🧱 ⛓ 🧲 🔫 💣 🧨 🪓 🔪 🗡 ⚔ 🛡 🚬 ⚰ 🪦 🏺 🔮 📿 🧿 💈 ⚗ 🔭 🔬 🕳 🩹 🩺 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡 🧹 🧺 🧻 🚽 🚰 🚿 🛁 🛀 🧼 🪥 🧽 🧴 🛎 🔑 🗝 🚪 🪑 🛋 🛏 🖼 🛍 🎁 🎈 🎏 🎀 🪄 🎊 🎉 🎎 🏮 🎐 🧧 ✉ 📩 📨 📧 💌 📥 📤 📦 🏷 📪 📫 📬 📭 📮 📯 📜 📃 📄 📑 🧾 📊 📈 📉 🗒 🗓 📆 📅 🗑 📇 🗃 🗳 🗄 📋 📁 📂 🗂 🗞 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 🧷 🔗 📎 🖇 📐 📏 🧮 📌 📍 ✂ 🖊 🖋 ✒ 🖌 🖍 📝 ✏ 🔍 🔎 🔏 🔐 🔒 🔓',
  '❤️': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉 ☸️ ✡️ 🔯 🕎 ☯️ ☦️ 🛐 ⛎ ♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓ 🆔 ⚛️ 🉑 ☢️ ☣️ 📴 📳 🈶 🈚 🈸 🈺 🈷️ ✴️ 🆚 💮 🉐 ㊙️ ㊗️ 🈴 🈵 🈹 🈲 🅰️ 🅱️ 🆎 🆑 🅾️ 🆘 ❌ ⭕ 🛑 ⛔ 📛 🚫 💯 💢 ♨️ 🚷 🚯 🚳 🚱 🔞 📵 🚭 ❗ ❕ ❓ ❔ ‼️ ⁉️ 🔅 🔆 〽️ ⚠️ 🚸 🔱 ⚜️ 🔰 ♻️ ✅ 🈯 💹 ❇️ ✳️ ❎ 🌐 💠 Ⓜ️ 🌀 💤 🏧 🚾 ♿ 🅿️ 🈳 🈂️ 🛂 🛃 🛄 🛅 🚹 🚺 🚼 🚻 🚮 🎦 📶 🈁 🔣 ℹ️ 🔤 🔡 🔠 🆖 🆗 🆙 🆒 🆕 🆓 0️⃣ 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣ 8️⃣ 9️⃣ 🔟 🔢 #️⃣ *️⃣ ⏏️ ▶️ ⏸ ⏯ ⏹ ⏺ ⏭ ⏮ ⏩ ⏪ ⏫ ⏬ ◀️ 🔼 🔽 ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ ↙️ ↖️ ↕️ ↔️ ↪️ ↩️ ⤴️ ⤵️ 🔀 🔁 🔂 🔄 🔃 🎵 🎶 ➕ ➖ ➗ ✖️ ♾ 💲 💱 ™️ ©️ ®️ 〰️ ➰ ➿ 🔚 🔙 🔛 🔝 🔜 ✔️ ☑️ 🔘 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟤 🔺 🔻 🔸 🔹 🔶 🔷 🔳 🔲 ▪️ ▫️ ◾ ◽ ◼️ ◻️ 🟥 🟧 🟨 🟩 🟦 🟪 ⬛ ⬜ 🟫 🔈 🔇 🔉 🔊 🔔 🔕 📣 📢 👁️ 🗨️ 💬 💭 🗯️ ♠️ ♣️ ♥️ ♦️ 🃏 🎴 🀄 🕐 🕑 🕒 🕓 🕔 🕕 🕖 🕗 🕘 🕙 🕚 🕛',
  '🕌': '🕌 🕋 📿 🤲 ☪️ 🌙 ⭐ ✨ 🧿 🇪🇬 🇸🇦 🇦🇪 🇰🇼 🇶🇦 🍵 ☕ 🫖 🌴 🐪 🚢 🌹 💐 🎁 🕯 🥘 🍞 🍽 👨‍👩‍👧 🤝 🎉 ❤️ 🤍'
};
(function tgBuildEmoji() {
  const cats = document.getElementById('emoji-cats');
  const grid = document.getElementById('emoji-grid');
  if (!cats || !grid) return;
  const TG_CAT_ICONS = [
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.6"/><path d="M12 7.4V12l3.2 2" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.6"/><circle cx="9" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r=".9" fill="currentColor" stroke="none"/><path d="M8.6 14.2a4.2 4.2 0 0 0 6.8 0" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5.5 9.5 6 4.8l4.2 2.9h3.6L18 4.8l.5 4.7" stroke-linejoin="round"/><path d="M6 12.5a6 6 0 0 0 12 0" stroke-linecap="round"/><circle cx="9.4" cy="11.2" r=".9" fill="currentColor" stroke="none"/><circle cx="14.6" cy="11.2" r=".9" fill="currentColor" stroke="none"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 8.2c2.6-2.2 6.4-.6 6.4 3.1 0 3.4-3 6.9-6.4 8.3-3.4-1.4-6.4-4.9-6.4-8.3 0-3.7 3.8-5.3 6.4-3.1Z" stroke-linejoin="round"/><path d="M12 8.2V5.4c0-.9.7-1.6 1.6-1.6" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.6"/><path d="M12 3.4c3 2.4 3 14.8 0 17.2M3.4 12h17.2" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 14.5 6.2 9h11.6L20 14.5v3.1h-2.2v1.6h-2.4v-1.6H8.6v1.6H6.2v-1.6H4Z" stroke-linejoin="round"/><circle cx="7.6" cy="14.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="16.4" cy="14.6" r="1.1" fill="currentColor" stroke="none"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3.6a5.6 5.6 0 0 0-3.2 10.2v2.1h6.4v-2.1A5.6 5.6 0 0 0 12 3.6Z" stroke-linejoin="round"/><path d="M9.8 19.2h4.4M10.4 21h3.2" stroke-linecap="round"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 20.3c-4-2.6-7.2-5.4-7.2-9.1A4.3 4.3 0 0 1 12 8.3a4.3 4.3 0 0 1 7.2 2.9c0 3.7-3.2 6.5-7.2 9.1Z" stroke-linejoin="round"/></svg>'
  ];
  Object.keys(TG_EMOJI).forEach((k, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.innerHTML = TG_CAT_ICONS[i] || k; b.title = k;
    if (i === 0) b.classList.add('on');
    b.onclick = () => { cats.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); tgFillEmoji(k); };
    cats.appendChild(b);
  });
  function tgFillEmoji(k) {
    grid.innerHTML = '';
    (TG_EMOJI[k] || '').split(' ').filter(Boolean).forEach((e) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = e;
      b.onclick = () => {
        const inp = document.getElementById('msg-input');
        inp.value = inp.value + e;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
      };
      grid.appendChild(b);
    });
  }
  tgFillEmoji(Object.keys(TG_EMOJI)[0]);
  /* the search box filters: a category name shows that category, anything else filters characters */
  const esearch = document.getElementById('emoji-search');
  if (esearch) {
    esearch.addEventListener('input', () => {
      const q = esearch.value.trim();
      const firstCat = Object.keys(TG_EMOJI)[0];
      if (!q) { tgFillEmoji(firstCat); return; }
      const catHit = Object.keys(TG_EMOJI).find((k) => k.indexOf(q) >= 0);
      if (catHit) { tgFillEmoji(catHit); return; }
      const all = [];
      Object.keys(TG_EMOJI).forEach((k) => (TG_EMOJI[k] || '').split(' ').filter(Boolean)
        .forEach((e) => { if (all.indexOf(e) < 0) all.push(e); }));
      const hits = all.filter((e) => e.indexOf(q) >= 0);
      grid.innerHTML = '';
      if (!hits.length) {
        grid.innerHTML = '<p class="muted small" style="padding:10px;grid-column:1/-1">مفيش إيموجي بالاسم ده</p>';
        return;
      }
      hits.slice(0, 240).forEach((e) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = e;
        b.onclick = () => {
          const inp = document.getElementById('msg-input');
          inp.value = inp.value + e;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.focus();
        };
        grid.appendChild(b);
      });
    });
  }
  const tabs = document.querySelector('#emoji-panel .emoji-tabs');
  if (tabs) {
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'emoji-close'; x.setAttribute('aria-label', 'إغلاق');
    x.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M7 7l10 10M17 7L7 17" stroke-linecap="round"/></svg>';
    x.onclick = () => { const p = document.getElementById('emoji-panel'); p.classList.remove('open'); setTimeout(() => { p.hidden = true; }, 200); };
    tabs.appendChild(x);
    // GIFs and stickers have no source yet: say so instead of pretending to switch
    [...tabs.querySelectorAll('button')].forEach((tb) => {
      const t = (tb.textContent || '').trim();
      if (t === 'الملصقات') {
        tb.onclick = (ev) => {
          ev.preventDefault();
          const p = document.getElementById('emoji-panel');
          if (p) { p.classList.remove('open'); p.hidden = true; }
          stickerPicker();
        };
        return;
      }
      if (t !== 'صور متحركة') return;
      tb.classList.add('soon');
      tb.setAttribute('aria-disabled', 'true');
      tb.title = 'لسه مش موجود';
      tb.onclick = (ev) => { ev.preventDefault(); toast(t + ' لسه مش موجود — هيتضاف بعدين'); };
    });
  }
})();
const emojiBtn = tgClone('emoji-btn');
if (emojiBtn) emojiBtn.addEventListener('click', () => {
  const p = document.getElementById('emoji-panel');
  if (p.hidden) { p.hidden = false; requestAnimationFrame(() => p.classList.add('open')); }
  else { p.classList.remove('open'); setTimeout(() => { p.hidden = true; }, 200); }
});
const videoMsgBtn = document.getElementById('video-msg-btn');
if (videoMsgBtn) videoMsgBtn.addEventListener('click', () => { if (activeChat) openInAppCamera('video'); });

/* ---------- saved messages screen ---------- */
let savedQuery = '';
function tgRenderSaved() {
  const list = document.getElementById('saved-list');
  if (!list) return;
  const items = ((myProfile && myProfile.starred) || []).filter((x) => x && x.text)
    .filter((x) => !savedQuery || String(x.text).toLowerCase().indexOf(savedQuery.toLowerCase()) >= 0);
  if (!items.length) {
    list.innerHTML = '<p class="muted small" style="text-align:center;margin-top:40px">مفيش رسايل محفوظة لسه — دوس مطوّل على أي رسالة واختار «حفظ في الرسائل المحفوظة».</p>';
    return;
  }
  list.innerHTML = items.slice().reverse().map((s) => {
    const when = s.ts ? new Date(s.ts).toLocaleString('ar-EG-u-nu-latn', { day: '2-digit', month: 'long' }) + ' الساعة ' + new Date(s.ts).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '';
    return '<div class="saved-bubble">' + esc(s.text) + '<div class="sf"><span class="spacer"></span><span>' + esc(when) + '</span></div></div>';
  }).join('');
}
const savedBtn = tgClone('saved-btn');
if (savedBtn) savedBtn.addEventListener('click', () => { tgRenderSaved(); show('#screen-saved'); });
/* search inside the saved messages: the button opens a field above the list */
const savedSearchBtn = document.getElementById('saved-search');
if (savedSearchBtn) savedSearchBtn.addEventListener('click', () => {
  let bar = document.getElementById('saved-search-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'saved-search-bar';
    bar.className = 'chat-search-bar';
    bar.innerHTML = '<input id="saved-search-input" type="search" placeholder="بحث في المحفوظة">';
    bar.hidden = true;
    const list = document.getElementById('saved-list');
    list.parentNode.insertBefore(bar, list);
    bar.querySelector('input').addEventListener('input', (ev) => {
      savedQuery = ev.target.value.trim();
      tgRenderSaved();
    });
  }
  const open = !!bar.hidden;      // hidden right now means the tap opens it
  bar.hidden = !open;
  if (open) bar.querySelector('input').focus();
  else { savedQuery = ''; bar.querySelector('input').value = ''; tgRenderSaved(); }
});
const savedBack = document.getElementById('saved-back');
if (savedBack) savedBack.addEventListener('click', () => show('#screen-home'));
const savedFab = document.getElementById('saved-fab');
if (savedFab) savedFab.addEventListener('click', () => {
  const self = (allChats || []).find((c) => (c.members || []).length === 1 && c.members[0] === me.uid);
  if (self) openChat(self.id, null, 'رسالة لنفسك', null);
  else { show('#screen-home'); toast('افتح «رسالة لنفسك» الأول'); }
});
const savedMenu = document.getElementById('saved-menu');
if (savedMenu) savedMenu.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const rows = [];
  const cl = tgRow('trash', 'مسح كل المحفوظات', '', 'danger');
  cl.onclick = async () => { tgClosePanels(); await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { starred: [] }, { merge: true }); if (myProfile) myProfile.starred = []; tgRenderSaved(); toast('اتمسحت'); };
  rows.push(cl);
  tgPanel(rows);
});
setTimeout(() => { try { tgRenderSaved(); } catch (e) {} }, 4000);


/* a message with nothing in it must not draw a bubble at all */
function tgDropEmptyBubbles() {
  document.querySelectorAll('#messages .msg').forEach((n) => {
    if (n.dataset.tgChecked) return;
    const imgs = n.querySelectorAll('img,video,audio');
    let broken = false;
    n.querySelectorAll('img').forEach((i) => { if (i.complete && i.naturalWidth === 0 && !i.closest('.stk-wrap,.album-grid')) broken = true; });
    const text = Array.from(n.childNodes).filter((c) => c.nodeType === 3).map((c) => c.textContent).join('').trim();
    const hasMedia = Array.from(imgs).some((i) => !(i.tagName === 'IMG' && i.complete && i.naturalWidth === 0));
    // a bubble can be full of content and still have no direct text node: a poll, a file card,
    // a voice note, a quote. Those are never empty.
    const rich = n.querySelector('.poll-q,.drive-card,.voice-note,.quoted,.link-card,.tr-text,.file-caption,.msg-body,.msg-txt,.contact-card,.album-grid,.stk-wrap,.outing-card');
    if (!text && !hasMedia && !rich) { n.hidden = true; n.dataset.tgChecked = '1'; return; }
    if (broken && !text) { n.innerHTML = '<span style="opacity:.6">📷 صورة مش محمّلة</span>'; }
    n.dataset.tgChecked = '1';
  });
}
new MutationObserver(tgDropEmptyBubbles).observe(document.getElementById('messages'), { childList: true });
setInterval(tgDropEmptyBubbles, 1500);

/* ================= Telegram outer shell: tab bar, folders, contacts, settings ================= */
(function tgShell() {
  const tabs = [...document.querySelectorAll('#tabbar .tab')];
  if (!tabs.length) return;

  function channelInTab(c) {
    /* علامة القناة هي `channel` نفسها؛ مستندات قنوات قديمة (اتعملت قبل ما `type` يتكتب)
       كانت بتختفي من التبويب خالص لأن الشرط كان بيطلب `type === 'group'` كمان. */
    return !!me && c.channel === true && !c.unsubscribed?.[me.uid] && chatIsVisible(c);
  }
  function groupInTab(c) {
    return !!me && c.type === 'group' && c.channel !== true && chatIsVisible(c);
  }
  function setTab(name) {
    if (!me) return;
    /* اسم تبويب غلط كان بيسيب التبويبات كلها مقفولة والشاشة زي ما هي — نرجع للافتراضي */
    const known = tabs.map((t) => t.dataset.tab);
    if (name !== 'contacts' && !known.includes(name)) name = 'chats';
    tabs.forEach((t) => t.classList.toggle('on', t.dataset.tab === (name === 'contacts' ? 'chats' : name)));
    if (name === 'chats') show('#screen-home');
    else if (name === 'channels') { tgRenderChannels(); show('#screen-channels'); }
    else if (name === 'groups') { tgRenderGroupsTab(); show('#screen-groups'); }
    else if (name === 'contacts') { tgRenderContacts(); show('#screen-contacts'); }
    else if (name === 'settings') { tgRenderSettings(); show('#screen-settings'); }
    else if (name === 'profile') openMyProfile();
  }
  tabs.forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  window.__shellTab = setTab;

  /* unread badge on the chat tab, and the avatar on the profile tab */
  function paintBadges() {
    if (!me) return;
    const total = (allChats || []).filter(chatIsVisible).reduce((n, c) => n + (((c.unread || {})[me.uid]) || 0), 0);
    const b = document.getElementById('tab-unread');
    if (b) { b.hidden = !total; b.textContent = total > 99 ? '99+' : String(total); }
    const gtotal = (allChats || []).filter(channelInTab)
      .reduce((n, c) => n + (((c.unread || {})[me.uid]) || 0), 0);
    const gb2 = document.getElementById('tab-channels-unread');
    if (gb2) { gb2.hidden = !gtotal; gb2.textContent = gtotal > 99 ? '99+' : String(gtotal); }
    const grtotal = (allChats || []).filter(groupInTab)
      .reduce((n, c) => n + (((c.unread || {})[me.uid]) || 0), 0);
    const gb3 = document.getElementById('tab-groups-unread');
    if (gb3) { gb3.hidden = !grtotal; gb3.textContent = grtotal > 99 ? '99+' : String(grtotal); }
    const av = document.getElementById('tab-av');
    if (av && myProfile) av.textContent = initial(myProfile.name || myProfile.phone || 'م');
    if (av && myProfile && myProfile.photoURL) { av.style.backgroundImage = 'url(' + myProfile.photoURL + ')'; av.style.backgroundSize = 'cover'; av.textContent = ''; }
  }
  window.__paintShell = paintBadges;
  setInterval(paintBadges, 2500);
  paintBadges();

  /* folders: الكل، غير مقروء، and any tag that actually exists on a chat */
  function paintFolders() {
    const row = document.getElementById('folder-row');
    if (!row) return;
    const _vis = (allChats || []).filter((c) => {
      if (!me) return false;
      const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
      const isGroup = c.type === 'group';
      const peerUid = isGroup ? null : (solo ? me.uid : (c.members || []).find((u) => u !== me.uid));
      if (!peerUid && !isGroup) return false;
      const _autoDays = (myProfile && myProfile.autoArchive && Number(myProfile.autoArchive.days)) || 0;
      const _lastMs = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
      const _stale = _autoDays > 0 && _lastMs > 0 && (Date.now() - _lastMs) > _autoDays * 86400000;
      const _unread = (c.unread || {})[me.uid] || 0;
      const _manualAt = Number((c.archivedManual || {})[me.uid] || 0);
      const _inArchive = !!(c.archived || {})[me.uid] || (_stale && _unread === 0 && !(c.pinned || {})[me.uid] && _manualAt <= _lastMs);
      return !_inArchive;
    });
    const tags = new Set();
    _vis.forEach((c) => { const t = (c.tag || {})[me.uid] || autoTagFor(c); if (t) tags.add(t); });
    const unread = rowStats.unread;
    const pills = [{ k: 'all', label: 'الكل', n: rowStats.all }];
    if (unread) pills.push({ k: 'unread', label: 'غير مقروء', n: unread });
    const mediaN = rowStats.media;
    if (mediaN) pills.push({ k: 'media', label: 'ميديا', n: mediaN });
    [...tags].forEach((t) => pills.push({ k: 'tag:' + t, label: t, n: rowStats.tags[t] || 0 }));
    row.innerHTML = pills.map((p) =>
      '<button class="folder-pill' + (((p.k === 'media' && shellMediaOnly) || (p.k === 'unread' && shellUnreadOnly) || (p.k === 'all' && !shellUnreadOnly && !shellMediaOnly && chatTagFilter === 'all')) ? ' on' : '') + '" data-k="' + esc(p.k) + '" type="button">' +
      esc(p.label) + '<span class="cnt">' + p.n + '</span></button>').join('');
    row.querySelectorAll('.folder-pill').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.k;
      shellUnreadOnly = k === 'unread';
      shellMediaOnly = k === 'media';
      chatTagFilter = k.indexOf('tag:') === 0 ? k.slice(4) : 'all';
      paintFolders();
      renderChats();
    }));
  }
  window.__paintFolders = paintFolders;

  /* the groups block that sits between the stories and the chats */
  function openHomeGroup(c) {
    return openChat(c.id, null, c.name || c.title || 'جروب', {isGroup:true,members:c.members||[],photo:c.photo||c.photoURL||''});
  }
  function paintGroupsBlock(groups = homeGroups()) {
    const box = $('#home-groups');
    if (!box) return;
    if (!groups.length) { box.replaceChildren(); return; }
    const cards = groups.slice(0,12).map(c => {
      const name = c.name || c.title || 'جروب';
      const unread = Number(c.unread?.[me.uid]) || 0;
      return '<button class="hg-card" data-id="' + esc(c.id) + '" type="button">' +
        (unread ? '<span class="hg-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
        '<span class="hg-av">' + esc(initial(name)) + '</span>' +
        '<span class="hg-name">' + esc(name) + '</span></button>';
    }).join('');
    box.innerHTML = '<div class="hg-head"><b>الجروبات</b><button id="hg-all" type="button">الكل (' + groups.length + ')</button></div>' +
      '<div class="hg-row">' + cards + '</div>';
    box.querySelectorAll('.hg-card').forEach(b => b.addEventListener('click', () => {
      const c = groups.find(g => g.id === b.dataset.id);
      if (c) void openHomeGroup(c);
    }));
    $('#hg-all').addEventListener('click', () => {
      openModal('الجروبات', '<div id="home-all-groups" class="pick-list"></div>', 'تمام', closeModal);
      const list = $('#home-all-groups');
      for (const c of groups) {
        const b=el('button','btn ghost',c.name || c.title || 'جروب'); b.type='button';
        b.addEventListener('click', () => { closeModal(); void openHomeGroup(c); }); list.append(b);
      }
    });
  }
  window.__paintGroupsBlock = paintGroupsBlock;

  /* birthday banner: only when a chat partner's stored birthday is today */
  async function paintBirthday() {
    const box = document.getElementById('bday-banner');
    if (!box) return;
    const today = new Date();
    const stamp = today.toISOString().slice(0, 10);
    try { if (localStorage.getItem('bdayHidden') === stamp) return; } catch (e) {}
    const who = document.getElementById('bday-who');
    let found = '';
    for (const c of (allChats || []).slice(0, 12)) {
      const uid = (c.members || []).find((u) => u !== me.uid);
      if (!uid) continue;
      let pr = null;
      try { const s = await getDoc(doc(db, 'users', uid)); pr = s.exists() ? s.data() : null; } catch (e) { continue; }
      const bd = pr && (pr.birthday || pr.birthDate);
      if (!bd) continue;
      const d = new Date(bd);
      if (d.getDate() === today.getDate() && d.getMonth() === today.getMonth()) { found = pr.name || ''; break; }
    }
    if (!found) { box.hidden = true; return; }
    if (who) who.textContent = found;
    box.hidden = false;
  }
  window.__paintBirthday = paintBirthday;

  /* chat list header icons */
  const hs = document.getElementById('home-search-btn');
  if (hs) hs.addEventListener('click', () => { const i = document.getElementById('search-input'); if (i) { i.focus(); i.scrollIntoView({ block: 'center' }); } });
  const hf = document.getElementById('home-folder-btn');
  if (hf) hf.addEventListener('click', () => { const r = document.getElementById('folder-row'); if (r) r.scrollIntoView({ block: 'nearest' }); paintFolders(); });
  const bc = document.getElementById('bday-close');
  if (bc) bc.addEventListener('click', () => {
    const box = document.getElementById('bday-banner');
    if (box) box.hidden = true;
    try { localStorage.setItem('bdayHidden', new Date().toISOString().slice(0, 10)); } catch (e) {}
  });

  /* Contacts moved from the bottom bar to the floating button. */
  const fab = document.getElementById('fab-new');
  if (fab) fab.addEventListener('click', () => setTab('contacts'));

  /* contacts tab: every registered account in the app, plus the phone's own address book.
     The directory is read straight from users/{uid} (any signed-in account may read it);
     a person who set «الظهور» to chats-only shows up only to people they already talk to. */
  let DIR = { at: 0, rows: [] };
  function talkedTo(uid) {
    return (allChats || []).some((c) => (c.members || []).indexOf(uid) >= 0);
  }
  /* الدليل بقى في directory/{uid}: مستند بيكتبه صاحبه لما يفعّل الظهور، وقواعدُه بترجّع
     للمسجّلين المستندات اللي فيها visible == true بس — فمفيش سحب لكل الأرقام من برّه التطبيق. */
  async function loadDirectory(force) {
    if (!force && DIR.rows.length && Date.now() - DIR.at < 600000) return DIR.rows;
    let rows = [];
    try {
      const snap = await getDocs(query(collection(db, 'directory'), where('visible', '==', true), limit(300)));
      snap.forEach((d) => {
        const u = d.data() || {};
        const uid = d.id;
        if (!uid || uid === me.uid) return;
        const phone = normPhone(u.phone || '');
        const name = (u.name || '').trim();
        if (!name && !phone) return;                       // a bare shell document, nothing to show
        if (u.hidden === true || isHiddenUid(uid)) { HIDDEN_UIDS.add(uid); return; }   // حساب تجربة
        if (u.visibility === 'chats' && !talkedTo(uid)) return;
        rows.push({ uid, name: name || prettyPhone(phone), phone, photoURL: u.photoURL || '', onApp: true, lastSeen: u.lastSeen || null });
      });
    } catch (e) { console.warn('directory', e); }
    rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    DIR = { at: Date.now(), rows };
    return rows;
  }
  /* كتابة/مسح مستند الدليل حسب إعداد الظهور — الظهور الكامل بس هو اللي بيتنشر */
  async function dcSyncDirectory() {
    if (!me) return 'nome';
    /* الظهور اختياري صريح: الافتراضي «مش ظاهر» لحد ما صاحبه يختار «الكل» */
    /* الإعداد محفوظ في المستند الخاص (PRIVATE_KEYS) مش في المستند العام،
       فقراءته من myProfile لوحدها كانت بترجّع 'none' والدليل بيتشال. */
    const vis = ((myPrivate && myPrivate.searchVisibility)
      || (myProfile && myProfile.searchVisibility)
      || 'none');
    const name = String((myProfile && myProfile.name) || '').trim().slice(0, 80);
    let phone = normPhone((myProfile && myProfile.phone) || '');
    /* البروفايل مش دايمًا فيه الرقم — الرقم على مستند المستخدم. من غيره الدليل بيتنشر
       من غير رقم، والبحث بالرقم مابيلاقيش حد أبدًا. */
    if (!phone) {
      try {
        const _us = await getDoc(doc(db, 'users', me.uid));
        if (_us.exists()) phone = normPhone((_us.data() || {}).phone || '');
      } catch (e) {}
    }
    const ref = doc(db, 'directory', me.uid);
    const _hiddenAcct = (myProfile && myProfile.hidden === true) || isHiddenUid(me.uid);
    if (vis !== 'all' || _hiddenAcct || (!name && !phone)) {
      try { await deleteDoc(ref); return 'deleted'; } catch (e) { return 'delerr:' + ((e && e.code) || ''); }
    }
    try {
      await setDoc(ref, { uid: me.uid, visible: true, name, phone, photoURL: (myProfile && myProfile.photoURL) || '', at: Date.now() }, { merge: true });
      return 'written';
    } catch (e) { return 'err:' + ((e && e.code) || ''); }
  }
  window.__dcSyncDirectory = () => dcSyncDirectory();
  /* تشخيص الدليل — خلف ?qa=1 بس: بيقول كل مستند ليه اتشال بأنهي فلتر */
  // REMOVE BEFORE PUBLIC LAUNCH
  if (/[?&]qa=1/.test(location.search)) {
    window.__dcDirDebug = async () => {
      const snap = await getDocs(query(collection(db, 'directory'), where('visible', '==', true), limit(300)));
      return snap.docs.map((d) => {
        const u = d.data() || {};
        const phone = normPhone(u.phone || '');
        const reasons = [];
        if (d.id === (me && me.uid)) reasons.push('self');
        if (u.hidden === true) reasons.push('hidden-field');
        if (isHiddenUid(d.id)) reasons.push('hidden-list');
        if (!String(u.name || '').trim() && !phone) reasons.push('empty');
        if (u.visibility === 'chats' && !talkedTo(d.id)) reasons.push('chats-only');
        return { uid: d.id, name: u.name || '', phoneRaw: u.phone || '', phoneNorm: phone, reasons };
      });
    };
  }
  function deviceContacts() {
    let raw = null;
    try { raw = window.NativeContacts ? window.NativeContacts.list() : null; } catch (e) { raw = null; }
    let arr = [];
    if (Array.isArray(raw)) arr = raw;
    else if (typeof raw === 'string') { try { arr = JSON.parse(raw || '[]'); } catch (e) { arr = []; } }
    return arr.filter((c) => normPhone(c.phone || '').length >= 10).map((c) => ({
      uid: '', name: (c.name || '').trim() || prettyPhone(normPhone(c.phone)), phone: normPhone(c.phone), photoURL: '', onApp: false,
    }));
  }
  function contactRow(c, note) {
    const row = document.createElement('div');
    row.className = 'row';
    const pic = document.createElement('div');
    const _st = c.uid ? storiesOf(c.uid) : [];
    pic.className = 'pic' + (_st.length ? ' has-story' : '');
    if (c.photoURL) { const im = document.createElement('img'); im.src = c.photoURL; im.alt = ''; im.style.cssText = 'width:100%;height:100%;object-fit:cover'; pic.appendChild(im); }
    else pic.textContent = (c.name || '?').trim().charAt(0).toUpperCase();
    const body = document.createElement('div');
    body.className = 'body';
    const nameLine = document.createElement('div');
    nameLine.className = 'name';
    nameLine.appendChild(document.createTextNode(c.name || ''));
    if (c.onApp) { const b = document.createElement('span'); b.className = 'on-app'; b.textContent = 'على D CHAT'; nameLine.appendChild(b); }
    const sub = document.createElement('div');
    sub.className = 'last muted small';
    sub.textContent = c.phone ? prettyPhone(c.phone) : (note || '');
    body.appendChild(nameLine); body.appendChild(sub);
    row.appendChild(pic); row.appendChild(body);
    if (_st.length) {
      pic.style.cursor = 'pointer';
      pic.title = 'ستوري';
      pic.addEventListener('click', (ev) => { ev.stopPropagation(); openStoryViewer(_st, 0); });
    }
    row.addEventListener('click', async () => {
      if (c.uid) {
        const id = [me.uid, c.uid].sort().join('_');
        rememberContact(c.uid);
        try {
          await setDoc(doc(db, 'chats', id), { members: [me.uid, c.uid].sort(), hidden: false, createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
        } catch (e) { console.warn('open chat', e); }
        openChat(id, c.uid, c.name || prettyPhone(c.phone));
      } else {
        openModal('مش على D CHAT', '<p class="muted small">' + esc(c.name || '') + ' — ' + prettyPhone(c.phone) + ' مش مسجل في التطبيق. عايز تدعوه؟</p>', 'ابعت دعوة', async () => {
          closeModal();
          await setDoc(doc(db, 'users', me.uid, 'private', 'me'), { invites: arrayUnion({ phone: c.phone, name: c.name || '', at: Date.now() }) }, { merge: true });
          toast('اتحفظت في قايمة الدعوات');
        });
      }
    });
    return row;
  }
  function sectionTitle(text) {
    const d = document.createElement('div');
    d.className = 'muted small';
    d.style.cssText = 'padding:14px 16px 4px;font-weight:700;letter-spacing:.2px';
    d.textContent = text;
    return d;
  }
  let contactsRenderId = 0;
  async function tgRenderContacts() {
    const list = document.getElementById('contacts-list');
    if (!list || !me) return;
    const run = ++contactsRenderId, uid = me.uid;
    const q = ((document.getElementById('contacts-search') || {}).value || '').trim().toLowerCase();
    const qd = digits(q);
    const _vis = (myProfile && myProfile.searchVisibility) || 'none';
    const _visNote = _vis === 'all' ? '' :
      '<p id="dir-vis-note" class="muted small" style="padding:12px 18px;text-align:center">انت مش ظاهر في البحث وجهات الاتصال. ' +
      'عشان حد يلاقيك، فعّل «الظهور في البحث» من الإعدادات ← الخصوصية والأمان.</p>';
    list.innerHTML = _visNote + '<p class="muted small" style="padding:18px;text-align:center">بجيب جهات الاتصال…</p>';
    const dir = await loadDirectory(false);
    if (run !== contactsRenderId || me?.uid !== uid) return;
    const known = new Map(dir.map((u) => [u.phone, u]));
    const dev = deviceContacts().filter((c) => !known.has(c.phone));
    /* البحث بالرقم: المستخدم بيكتب الرقم زي ما هو في تليفونه (0100…) والمخزّن دولي (20100…)
       فالمقارنة الخام كانت مابترجّعش حاجة. بنقارن الأرقام من غير أي حاجة غير الأرقام. */
    const _pd = (x) => String(x || '').replace(/\D/g, '').replace(/^0+/, '');
    const _qdN = _pd(qd);
    const match = (c) => !q
      || (c.name || '').toLowerCase().indexOf(q) >= 0
      || (qd.length >= 3 && (String(c.phone || '').indexOf(qd) >= 0 || (_qdN.length >= 6 && _pd(c.phone).indexOf(_qdN) >= 0)));
    const onApp = dir.filter(match);
    const onPhone = dev.filter(match);
    list.innerHTML = _visNote;
    if (!onApp.length && !onPhone.length) {
      list.insertAdjacentHTML('beforeend', '<p class="muted small" style="padding:18px;text-align:center">' + (q ? 'مفيش حد بالاسم ده' : 'مفيش حد لسه — أول ما حد يسجل في التطبيق هتلاقيه هنا') + '</p>');
      return;
    }
    if (onApp.length) {
      list.appendChild(sectionTitle('على D CHAT (' + onApp.length + ')'));
      onApp.slice(0, 300).forEach((c) => list.appendChild(contactRow(c)));
    }
    if (onPhone.length) {
      list.appendChild(sectionTitle('من جهازك (' + onPhone.length + ')'));
      onPhone.slice(0, 300).forEach((c) => list.appendChild(contactRow(c)));
    }
  }
  /* أوسمة القنوات: وسم بيكتبه المستخدم على القناة، بيتحفظ على الجهاز، بيظهر جنب «قناة» وبيتفلتر بيه البحث */
  function chanTagOf(id) {
    const fromProfile = (myProfile && myProfile.chanTags && myProfile.chanTags[id]) || '';
    if (fromProfile) return String(fromProfile);
    try { return String(localStorage.getItem('dcChanTag:' + id) || ''); } catch (e) { return ''; }
  }
  async function setChanTag(id, txt) {
    const v = String(txt || '').trim().slice(0, 24);
    try { if (v) localStorage.setItem('dcChanTag:' + id, v); else localStorage.removeItem('dcChanTag:' + id); } catch (e) {}
    if (!me || !me.uid) return;
    try {
      const patch = {}; patch['chanTags.' + id] = v ? v : deleteField();
      await updateDoc(doc(db, 'users', me.uid), patch);
    } catch (e) { toast('الوسم اتحفظ على الجهاز بس — الحفظ على الحساب ماحصلش'); }
  }
  function openChanTag(c) {
    const cur = chanTagOf(c.id);
    openModal('وسم القناة',
      '<p class="muted small">الوسم بيظهر جنب اسم القناة في تاب القنوات، والبحث بيلاقيه بيه. بيتحفظ على حسابك وبيظهر على كل أجهزتك.</p>' +
      '<label class="field"><span>الوسم</span><input id="chan-tag-in" maxlength="24" value="' + esc(cur) + '"></label>',
      'حفظ', async () => {
        const inp = document.getElementById('chan-tag-in');
        await setChanTag(c.id, inp ? inp.value : '');
        closeModal();
        try { tgRenderChannels(); } catch (e) {}
        toast(chanTagOf(c.id) ? ('اتحط وسم «' + chanTagOf(c.id) + '»') : 'الوسم اتشال');
      });
  }
  function tgRenderChannels() {
    const list = $('#channels-list');
    if (!list || !me) return;
    const search = ($('#channels-search')?.value || '').trim().toLocaleLowerCase('ar');
    const channels = (allChats || []).filter(channelInTab);
    const labelFor = c => c.name || c.title || 'قناة';
    const matches = channels.filter(c => !search || labelFor(c).toLocaleLowerCase('ar').includes(search) || chanTagOf(c.id).toLocaleLowerCase('ar').includes(search));
    list.replaceChildren();
    if (!matches.length) {
      const state = !chatsLoaded ? 'بجيب القنوات…' : !channels.length ? 'لسه مفيش قنوات' : 'مفيش قنوات بالاسم ده';
      const empty = el('p','muted small',state);
      empty.style.cssText = 'padding:18px;text-align:center';
      list.append(empty); return;
    }
    for (const c of matches) {
      const name = labelFor(c), unread = Number(c.unread?.[me.uid]) || 0;
      const row = el('button','row channel-row'); row.type='button';
      const pic = el('div','pic',initial(name));
      if (c.photo || c.photoURL) { const im = el('img'); im.src=c.photo || c.photoURL; im.alt=''; pic.replaceChildren(im); }
      const body = el('div','body');
      const heading = el('div','name'); heading.append(el('b','channel-name',name),el('span','ch-tag','قناة'));
      const _tag = chanTagOf(c.id); if (_tag) { const ts2 = el('span','ch-tag',_tag); ts2.dataset.chantag = '1'; heading.append(ts2); }
      const prev = [c.lastMessage || '', channelSubs(c) + ' مشترك'].filter(Boolean).join(' · ');
      body.append(heading,el('div','prev muted small',prev)); row.append(pic,body);
      if (unread) row.append(el('span','badge',unread > 99 ? '99+' : String(unread)));
      row.addEventListener('click', () => { if (row.dataset.lp) { delete row.dataset.lp; return; } void openChat(c.id,null,name,{isGroup:true,members:c.members||[],photo:c.photo||c.photoURL||'',channel:true,owner:c.owner||null}); });
      let _lpT = 0;
      row.addEventListener('pointerdown', () => { _lpT = setTimeout(() => { _lpT = -1; row.dataset.lp = '1'; openChanTag(c); }, 550); });
      const _lpCancel = () => { if (_lpT !== -1) clearTimeout(_lpT); };
      row.addEventListener('pointerup', _lpCancel);
      row.addEventListener('pointerleave', _lpCancel);
      row.addEventListener('pointercancel', _lpCancel);
      list.append(row);
    }
  }
  function tgRenderGroupsTab() {
    const list = $('#groups-list');
    if (!list || !me) return;
    const search = ($('#groups-search')?.value || '').trim().toLocaleLowerCase('ar');
    const groups = (allChats || []).filter(groupInTab);
    const labelFor = c => c.name || c.title || 'جروب';
    const matches = groups.filter(c => !search || labelFor(c).toLocaleLowerCase('ar').includes(search));
    list.replaceChildren();
    if (!matches.length) {
      const state = !chatsLoaded ? 'بجيب الجروبات…' : !groups.length ? 'لسه مفيش جروبات' : 'مفيش جروبات بالاسم ده';
      const empty = el('p','muted small',state);
      empty.style.cssText = 'padding:18px;text-align:center';
      list.append(empty); return;
    }
    for (const c of matches) {
      const name = labelFor(c), unread = Number(c.unread?.[me.uid]) || 0;
      const row = el('button','row group-row'); row.type='button';
      const pic = el('div','pic',initial(name));
      if (c.photo || c.photoURL) { const im = el('img'); im.src=c.photo || c.photoURL; im.alt=''; pic.replaceChildren(im); }
      const body = el('div','body');
      const heading = el('div','name'); heading.append(el('b','group-name',name));
      body.append(heading,el('div','prev muted small',c.lastMessage || ''));
      row.append(pic,body);
      if (unread) row.append(el('span','badge',unread > 99 ? '99+' : String(unread)));
      row.addEventListener('click', () => void openChat(c.id,null,name,{isGroup:true,members:c.members||[],photo:c.photo||c.photoURL||''}));
      list.append(row);
    }
  }
  window.__paintChannelsTab = () => {
    if (document.body.dataset.screen === '#screen-channels') tgRenderChannels();
    if (document.body.dataset.screen === '#screen-groups') tgRenderGroupsTab();
    paintBadges();
  };
  $('#groups-search')?.addEventListener('input', tgRenderGroupsTab);
  $('#groups-back')?.addEventListener('click', () => setTab('chats'));
  $('#groups-new')?.addEventListener('click', () => { const b = document.getElementById('new-group-row'); if (b) b.click(); });
  $('#channels-search')?.addEventListener('input', tgRenderChannels);
  $('#channels-back')?.addEventListener('click', () => setTab('chats'));
  $('#channels-new')?.addEventListener('click', openNewChannel);

  window.__tgRenderContacts = tgRenderContacts;
  const cs = document.getElementById('contacts-search');
  if (cs) cs.addEventListener('input', tgRenderContacts);
  const cb = document.getElementById('contacts-back');
  if (cb) cb.addEventListener('click', () => setTab('chats'));
  const cn = document.getElementById('contacts-new');
  if (cn) cn.addEventListener('click', () => { const b = document.getElementById('new-chat-btn'); if (b) b.click(); });

  /* settings screen: every row does something real */
  /* settings backup: a plain JSON file the user owns, exported and imported by hand */
  function settingsSnapshot() {
    const keep = {};
    Object.keys(uiPrefs || {}).forEach((k) => { keep[k] = uiPrefs[k]; });
    const p = {};
    ['autoReply', 'autoArchive', 'readReceipts', 'searchVisibility', 'allowFrom', 'allowedUids', 'dnd', 'dataSaver'].forEach((k) => {
      if (myProfile && myProfile[k] !== undefined) p[k] = myProfile[k];
    });
    let local = {};
    try { local = { dataSaver: localStorage.getItem('dataSaver') || '' }; } catch (e) {}
    return { app: 'D CHAT', version: 1, exportedAt: new Date().toISOString(), uiPrefs: keep, profile: p, local };
  }
  function exportSettings() {
    try {
      const blob = new Blob([JSON.stringify(settingsSnapshot(), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'dchat-settings-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('اتصدّر');
    } catch (e) { toast('التصدير ماحصلش'); }
  }
  async function importSettings(file) {
    if (!file) return;
    let data = null;
    try { data = JSON.parse(await file.text()); } catch (e) { return toast('الملف مش JSON صالح'); }
    if (!data || typeof data !== 'object') return toast('الملف مش JSON صالح');
    if (data.uiPrefs && typeof data.uiPrefs === 'object') {
      Object.keys(data.uiPrefs).forEach((k) => { if (typeof data.uiPrefs[k] !== 'object') setUiPref(k, data.uiPrefs[k]); });
      applySkin();
    }
    if (data.profile && typeof data.profile === 'object') {
      try { await saveProfile(me.uid, data.profile); } catch (e) {}
    }
    if (data.local && data.local.dataSaver !== undefined) {
      try { localStorage.setItem('dataSaver', data.local.dataSaver); } catch (e) {}
    }
    toast('الإعدادات اترجعت');
    tgRenderSettings();
  }
  /* quiet hours: two times and an on/off, stored on the account like every other preference */
  function openDndWindow() {
    const d = (myProfile && myProfile.dnd) || { on: false, from: '22:00', to: '07:00' };
    openModal('عدم الإزعاج',
      '<p class="muted small">في الوقت ده مفيش إشعارات ولا أصوات. الرسايل بتوصل عادي وتلاقيها في المحادثة.</p>' +
      '<label class="field"><span>من</span><input id="dnd-from" type="time" value="' + esc(d.from || '22:00') + '"></label>' +
      '<label class="field"><span>لـ</span><input id="dnd-to" type="time" value="' + esc(d.to || '07:00') + '"></label>' +
      '<label class="pick-row"><input id="dnd-on" type="checkbox" ' + (d.on ? 'checked' : '') + '><span>شغّل عدم الإزعاج</span></label>',
      'احفظ', async () => {
        const on = !!document.getElementById('dnd-on').checked;
        const from = document.getElementById('dnd-from').value || '22:00';
        const to = document.getElementById('dnd-to').value || '07:00';
        closeModal();
        try { await saveProfile(me.uid, { dnd: { on, from, to } }); myProfile.dnd = { on, from, to }; toast(on ? 'عدم الإزعاج شغال' : 'عدم الإزعاج مقفول'); tgRenderSettings(); }
        catch (e) { toast('ماحفظش'); }
      });
  }

  function openSettingsBackup() {
    openModal('نسخة احتياطية من الإعدادات',
      '<p class="muted small">ملف JSON فيه شكلك وإعداداتك. بيتنزّل على جهازك، ومحدش بيشوفه غيرك.</p>' +
      '<button class="btn ghost" id="backup-export" type="button" style="margin-top:8px">نزّل الملف</button>' +
      '<button class="btn ghost" id="backup-import" type="button" style="margin-top:8px">استورد ملف</button>' +
      '<input id="backup-file" type="file" accept="application/json,.json" hidden>',
      'تمام', () => closeModal());
    const ex = document.getElementById('backup-export');
    const im = document.getElementById('backup-import');
    const fi = document.getElementById('backup-file');
    if (ex) ex.addEventListener('click', exportSettings);
    if (im && fi) {
      im.addEventListener('click', () => fi.click());
      fi.addEventListener('change', async () => { const f = fi.files && fi.files[0]; fi.value = ''; closeModal(); await importSettings(f); });
    }
  }

  function modal(title, body, okLabel, onOk) {
    openModal(title, body, okLabel || 'تمام', onOk || (() => closeModal()));
  }
  function tgRenderSettings() {
    const list = document.getElementById('settings-list');
    if (!list) return;
    const rows = [
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-6 1.8-6 4v3h12v-3c0-2.2-2.7-4-6-4zm7-2a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm1 2c-.6 0-1.2.1-1.7.2 1.1 1 1.7 2.3 1.7 3.8v3h4v-3c0-2.2-1.8-4-4-4z"/>', t: 'الحسابات', s: (() => { const n = accountsVisible().length; return n > 1 ? (n + ' حسابات على الجهاز — تبديل') : 'حساب واحد — ضيف حساب تاني'; })(), go: () => openAccountsSheet() },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-6 1.8-6 4v2h12v-2c0-2.2-2.7-4-6-4z"/>', t: 'الحساب', s: 'الاسم، الرقم، الصورة', go: () => openProfileModal('account') },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2z"/>', t: 'إعدادات المحادثات', s: 'الأرشفة، الرد الآلي، توفير البيانات', go: () => openProfileModal('chats') },
      { c: '#9b59d0', i: '<path fill="currentColor" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2a7 7 0 0 1 6.9 6H5.1A7 7 0 0 1 12 5z"/>', t: 'المظهر', s: 'الستايل، الوضع، اللون، حجم الخط', go: () => openProfileModal('appearance') },
      { c: '#37b96b', i: '<path fill="currentColor" d="M12 2a7 7 0 0 0-7 7v3l-2 4h18l-2-4V9a7 7 0 0 0-7-7zm0 20a3 3 0 0 0 3-3H9a3 3 0 0 0 3 3z"/>', t: 'الخصوصية والأمان', s: 'القفل، علامة القراءة، مين يبعتلك', go: () => openProfileModal('privacy') },
      { c: '#e5484d', i: '<path fill="currentColor" d="M12 3a5 5 0 0 0-5 5v4L5 16h14l-2-4V8a5 5 0 0 0-5-5zm0 18a2.5 2.5 0 0 0 2.4-2H9.6A2.5 2.5 0 0 0 12 21z"/>', t: 'الإشعارات', s: 'الأصوات، الإشعارات', go: async () => { openProfileModal('notifications'); await askNotifications(); } },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7z"/><path fill="currentColor" d="M12 3v9h9A9 9 0 0 0 12 3z"/>', t: 'البيانات والتخزين', s: 'المساحة المستخدمة على الجهاز', go: () => { let n = 0; try { for (const k in localStorage) if (Object.prototype.hasOwnProperty.call(localStorage, k)) n += (localStorage[k] || '').length; } catch (e) {} modal('البيانات والتخزين', '<p class="muted small">بيانات محفوظة على الجهاز: ' + Math.round(n / 1024) + ' كيلوبايت</p><p class="muted small">الصور والفيديوهات بتتحفظ في المحادثات نفسها، مش على الجهاز.</p>'); } },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', t: 'مجلدات المحادثات', s: 'فلترة المحادثات', go: () => { setTab('chats'); const r = document.getElementById('folder-row'); if (r) r.scrollIntoView({ block: 'nearest' }); toast('المجلدات فوق قايمة المحادثات'); } },
      { c: '#2bb3c0', i: '<path fill="currentColor" d="M4 5h16v10H4zM2 17h20v2H2z"/>', t: 'الأجهزة', s: 'الأجهزة اللي فاتحة الحساب، والخروج منها', go: () => { try { setTab('profile'); } catch (e) {} setTimeout(() => { try { openOwnSecurity(); } catch (e) {} }, 400); } },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M13 2 3 14h7l-1 8 10-12h-7z"/>', t: 'توفير الباقة والبطارية', s: dataSaver ? 'مفعّل — جودة أقل، ومعاينات أقل، وفيديو مش بيتحمّل لوحده' : 'مقفول — دوس للتفعيل', go: () => { dataSaver = !dataSaver; try { localStorage.setItem('dataSaver', dataSaver ? '1' : '0'); } catch (e) {} toast(dataSaver ? 'توفير الباقة اتفتح' : 'توفير الباقة اتقفل'); tgRenderSettings(); } },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M7 3h10a2 2 0 0 1 2 2v16l-7-4-7 4V5a2 2 0 0 1 2-2z"/>', t: 'الرسائل المحفوظة', s: 'كل اللي حفظته', go: () => { const b = document.getElementById('saved-btn'); if (b) b.click(); } },
      { c: '#37b96b', i: '<path fill="currentColor" d="M3 4h18v4H3zM5 9h14v11H5zm4 3v2h6v-2z"/>', t: 'الأرشيف', s: 'المحادثات المؤرشفة', go: () => { try { setTab('chats'); } catch (e) {} setTimeout(() => { const b = document.getElementById('archive-btn'); if (b) b.click(); }, 350); } },
      { c: '#e5484d', i: '<path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .8-.2 1l-2.3 2.2z"/>', t: 'سجل المكالمات', s: 'كل مكالماتك', go: () => { const b = document.getElementById('home-calllog'); if (b) b.click(); } },
      { c: '#5a6b7a', i: '<path fill="currentColor" d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7z"/><path fill="currentColor" d="M12 3v9h9A9 9 0 0 0 12 3z"/>', t: 'عدم الإزعاج', s: (() => { const d = (myProfile && myProfile.dnd) || {}; return d.on ? ('من ' + (d.from || '22:00') + ' لـ ' + (d.to || '07:00')) : 'مقفول'; })(), go: () => { openDndWindow(); } },
      { c: '#3390ec', i: '<path fill="currentColor" d="M12 8v5l4 2 .8-1.6-3.3-1.9V8z"/><path fill="currentColor" d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7z"/>', t: 'الرسايل المجدولة', s: (() => { const n = schedList().length; return n ? (n + ' رسالة مستنية') : 'مفيش رسايل مجدولة'; })(), go: () => openScheduledList() },
      { c: '#e0a500', i: '<path fill="currentColor" d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 1 0-12 0v5l-2 2v1h16v-1z"/>', t: 'التذكيرات', s: (() => { const n = remindList().length; return n ? (n + ' تذكير مستني') : 'مفيش تذكيرات'; })(), go: () => openRemindersList() },
      { c: '#7d8e9e', i: '<path fill="currentColor" d="M3 17h18v2H3zM5 7h2v8H5zm4 0h2v8H9zm4 0h2v8h-2zm4 0h2v8h-2z"/>', t: 'التوقيع', s: (() => { const v = signatureText(); return v ? ('مفعّل: ' + v.slice(0, 30)) : 'مقفول'; })(), go: () => openSignature() },
      { c: '#3390ec', i: '<path fill="currentColor" d="M10 3a7 7 0 1 0 4.2 12.6l4.6 4.6 1.4-1.4-4.6-4.6A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/>', t: 'بحث شامل', s: 'ابحث في كل المحادثات مرة واحدة', go: () => openGlobalSearch() },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M12 3v10.6l3.3-3.3 1.4 1.4L12 16.4l-4.7-4.7 1.4-1.4 3.3 3.3V3zM5 19h14v2H5z"/>', t: 'نسخة احتياطية من الإعدادات', s: 'تصدير واستيراد ملف JSON', go: () => { openSettingsBackup(); } },
      { c: '#7d8e9e', i: '<path fill="currentColor" d="M12 5c-5 0-9 4.5-9 7s4 7 9 7 9-4.5 9-7-4-7-9-7zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8z"/><path fill="currentColor" d="M3 3l18 18-1.4 1.4L1.6 4.4z"/>', t: 'الرسائل المخفية', s: 'رجّع رسائل شلتها من عندك', go: () => { const ids = Array.from(hiddenMsgs); if (!ids.length) return modal('الرسائل المخفية', '<p class="muted small">مفيش رسائل مخفية عندك.</p>'); modal('الرسائل المخفية', '<p class="muted small">عندك ' + ids.length + ' رسالة مخفية. لما ترجّعها بترجع في مكانها في المحادثة.</p>', 'رجّع الكل', async () => { closeModal(); await restoreHiddenMessages(ids); }); } },
      { c: '#9b59d0', i: '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2c1.2 0 2.4 1.6 3.1 4H8.9C9.6 5.6 10.8 4 12 4zM4.3 9h3.2c-.2 1-.3 2-.3 3s.1 2 .3 3H4.3a8 8 0 0 1 0-6zm.9 8h3.2c.5 1.7 1.3 3 2.1 3.6A8 8 0 0 1 5.2 17zm3.2-10H5.2a8 8 0 0 1 5.3-3.6C9.7 4 8.9 5.3 8.4 7zm3.6 13c-1.2 0-2.4-1.6-3.1-4h6.2c-.7 2.4-1.9 4-3.1 4zm3.6-6H8.4a11 11 0 0 1 0-6h7.2a11 11 0 0 1 0 6zm.4 2h3.2a8 8 0 0 1-5.3 3.6c.8-.6 1.6-1.9 2.1-3.6zm.4-8c-.5-1.7-1.3-3-2.1-3.6A8 8 0 0 1 19.7 7h-3.2zM19.7 9a8 8 0 0 1 0 6h-3.2c.2-1 .3-2 .3-3s-.1-2-.3-3h3.2z"/>', t: 'اللغة', s: 'العربية', go: () => modal('اللغة', '<p class="muted small">التطبيق بالعربي دلوقتي. الإنجليزي لسه مش متبني.</p>') },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M10.6 13.4a1 1 0 0 1 0-1.4l3-3a3 3 0 1 1 4.2 4.2l-1.4 1.4 1.4 1.4 1.4-1.4a5 5 0 0 0-7-7l-3 3a5 5 0 0 0 0 7l1.4-1.4a3 3 0 0 1 0-4.2zM13.4 10.6a1 1 0 0 1 0 1.4l-3 3a3 3 0 1 1-4.2-4.2l1.4-1.4L6.2 8 4.8 9.4a5 5 0 0 0 7 7l3-3a5 5 0 0 0 0-7l-1.4 1.4a3 3 0 0 1 0 4.2z"/>', t: 'رابط دعوة بانتهاء', s: (() => { const i = (myProfile && myProfile.inviteLink) || {}; return (i.code && Number(i.exp) > Date.now()) ? ('شغال — فاضل ' + Math.max(1, Math.round((Number(i.exp) - Date.now()) / 60000)) + ' دقيقة') : 'مقفول — ولّد رابط يدخل منه الناس'; })(), go: () => openInviteLink() },
      { c: '#e5484d', i: '<path fill="currentColor" d="M3 4h18v2H3zm0 7h18v2H3zm0 7h18v2H3z"/>', t: 'فلتر الكلمات', s: wordFilter.on ? ('شغال على ' + (wordFilter.words || []).length + ' كلمة') : 'مقفول — اخفي الكلمات اللي مش عايز تشوفها', go: () => openWordFilter() },
      { c: '#37b96b', i: '<path fill="currentColor" d="M18 16a3 3 0 0 0-2.2 1l-5.6-3.3a3 3 0 0 0 0-1.4L15.8 9A3 3 0 1 0 15 7c0 .2 0 .5.1.7l-5.6 3.3a3 3 0 1 0 0 4l5.6 3.3c0 .2-.1.4-.1.7a3 3 0 1 0 3-3z"/>', t: 'شارك التطبيق', s: 'ابعت لينك D CHAT لأي حد', go: () => shareApp() }
    ];
    list.innerHTML = '<div class="settings-card" id="settings-card"></div>' +
      '<div class="settings-card" id="settings-card-ux"></div>';
    const card = document.getElementById('settings-card');
    const uxCard = document.getElementById('settings-card-ux');
    const uxRows = [
      { t: 'لون فقاعتك', s: ux.bubble ? 'متغير' : 'الافتراضي', go: () => openBubbleColors() },
      { t: 'وضع التركيز', s: ux.focus ? 'مفعّل — الشريط السفلي مخفي' : 'مقفول', go: () => toggleUx('focus', 'وضع التركيز') },
      { t: 'تباين عالي', s: ux.contrast ? 'مفعّل' : 'مقفول', go: () => toggleUx('contrast', 'التباين العالي') },
      { t: 'تأثيرات الرسائل', s: ux.effects ? 'مفعّلة' : 'مقفولة', go: () => toggleUx('effects', 'تأثيرات الرسائل') },
      { t: 'تصحيح إملائي قبل الإرسال', s: ux.spell ? 'مفعّل' : 'مقفول', go: () => toggleUx('spell', 'التصحيح الإملائي') },
      { t: 'اختصارات لوحة المفاتيح', s: ux.keys ? 'مفعّلة' : 'مقفولة', go: () => toggleUx('keys', 'الاختصارات') },
      { t: 'تاريخ هجري', s: ux.hijri ? 'مفعّل — الهجري جنب الميلادي' : 'مقفول', go: () => { toggleUx('hijri', 'التاريخ الهجري'); try { rerenderMessages(); } catch (e) {} } },
      { t: 'واجهة مبسطة لكبار السن', s: ux.senior ? 'مفعّلة — خط أكبر' : 'مقفولة', go: () => toggleUx('senior', 'الواجهة المبسطة') },
      { t: 'استخدام بيد واحدة', s: ux.onehand ? 'مفعّل — الأزرار فوق' : 'مقفول', go: () => toggleUx('onehand', 'وضع اليد الواحدة') },
      { t: 'إخفاء مؤشرات الكتابة', s: ux.notyping ? 'مخفي' : 'ظاهر', go: () => toggleUx('notyping', 'إخفاء مؤشر الكتابة') },
      { t: 'إخفاء رقم الموبايل', s: ux.nophone ? 'مخفي من البروفايل' : 'ظاهر', go: () => toggleUx('nophone', 'إخفاء رقم الموبايل') },
      { t: 'وضع توفير البيانات', s: ux.datasaver ? 'مفعّل — الصور بالتحميل المتأخر' : 'مقفول', go: () => toggleUx('datasaver', 'توفير البيانات') },
      { t: 'استعادة آخر محادثة', s: ux.resume ? 'مفعّلة — بيفتح آخر محادثة لما تفتح التطبيق' : 'مقفولة', go: () => toggleUx('resume', 'استعادة آخر محادثة') },
      { t: 'إخفاء «آخر ظهور»', s: ux.nolastseen ? 'محدش يشوف آخر ظهورك' : 'آخر ظهورك ظاهر للكل', go: () => toggleUx('nolastseen', 'إخفاء آخر ظهور') },
      { t: 'تحميل الصور تلقائي', s: ux.autoload ? 'مفعّل' : 'مقفول — الصورة بتتحمل لما تدوس عليها', go: () => { toggleUx('autoload', 'تحميل الصور'); try { applyAutoload(); } catch (e) {} } },
      { t: 'إخفاء علامات القراءة', s: ux.noticks ? 'مخفية' : 'ظاهرة', go: () => { toggleUx('noticks', 'علامات القراءة'); try { renderTicks(); } catch (e) {} } },
      { t: 'حجم خط الرسائل', s: ux.fs === 's' ? 'صغير' : (ux.fs === 'l' ? 'كبير' : 'افتراضي'), go: () => { ux.fs = ux.fs === '' ? 's' : (ux.fs === 's' ? 'l' : ''); uxSave(); applyUx(); toast('حجم الخط: ' + (ux.fs === 's' ? 'صغير' : (ux.fs === 'l' ? 'كبير' : 'افتراضي'))); } },
      { t: 'إخفاء صور الأفاتار', s: ux.noavatar ? 'مخفية في القائمة' : 'ظاهرة', go: () => toggleUx('noavatar', 'صور الأفاتار') },
      { t: 'بطاقات تهنئة', s: '٤ بطاقات جاهزة', go: () => openCards() },
      { t: 'تحدي التواصل اليومي', s: (() => { const d = dayStats(); const t = new Date().toDateString(); return ((d.date === t ? d.n : 0) || 0) + ' رسالة النهاردة'; })(), go: () => toast('النهاردة: ' + ((dayStats().date === new Date().toDateString() ? dayStats().n : 0) || 0) + ' رسالة') },
      { t: 'ثيم الواجهة', s: (() => { let v = ''; try { v = localStorage.getItem('dchat.skin') || ''; } catch (e) {} return ({ '': 'الأخضر (الافتراضي)', telegram: 'أزرق', whatsapp: 'أخضر واتساب', dchat: 'D CHAT' })[v] || 'الأخضر (الافتراضي)'; })(), go: () => tgOpenSkins() },
      { t: 'أيقونة التطبيق', s: '٣ أيقونات', go: () => tgOpenIcons() },
      { t: 'لا تزعجني (نافذة ساعات)', s: dndLabel(), go: () => openDnd() },
      { t: 'فقاعات بعرض كامل', s: ux.wide ? 'مفعّلة' : 'مقفولة', go: () => toggleUx('wide', 'الفقاعات العريضة') },
      { t: 'تثبيت المحادثة في الأعلى', s: (() => { const l = pinnedChats(); return l.length ? (l.length + ' محادثة مثبتة') : 'مفيش مثبتة'; })(), go: () => togglePinChat() },
      { t: 'خط المحادثة الحالية', s: 'صغير / كبير / افتراضي', go: () => cycleChatFont() },
      { t: 'دردشة مع نفسي', s: 'محتاج تفعيل', go: null, off: true },
      { t: 'الوضع الليلي التلقائي', s: ux.autotheme ? 'مفعّل — ليلاً لوحده' : 'مقفول', go: () => toggleUx('autotheme', 'الوضع الليلي التلقائي') },
      { t: 'ترتيب المحادثات', s: ux.sortMode === 'name' ? 'الاسم أ–ي' : (ux.sortMode === 'priority' ? 'الأولوية (غير المقروء فوق)' : (ux.sortOld ? 'الأقدم فوق' : 'الأحدث فوق')), go: () => {
        const mode = ux.sortMode === 'new' || !ux.sortMode ? 'name' : ux.sortMode === 'name' ? 'priority' : ux.sortMode === 'priority' ? 'old' : 'new';
        ux.sortMode = mode;
        ux.sortOld = (mode === 'old');
        uxSave();
        toast('الترتيب: ' + (mode === 'name' ? 'الاسم أ–ي' : mode === 'priority' ? 'الأولوية — غير المقروء فوق' : mode === 'old' ? 'الأقدم فوق' : 'الأحدث فوق'));
        try { renderChats(); } catch (e) {}
      } },
      { t: 'أرشيف الستوري', s: 'كل اللي نشرته', go: () => openStoryArchive() },
      { t: 'ملخص بياناتك (بدون نص الرسايل)', s: 'بروفايل + قايمة المحادثات · لنص الرسايل: «تصدير المحادثة»', go: () => downloadMyData() },
      { t: 'تقرير الخصوصية', s: 'ملخص اختياراتك', go: () => openPrivacyReport() },
      { t: 'مقارنة نسختين من مستند', s: 'الصق النسختين وشوف الفرق سطر بسطر', go: () => openDocCompare() },
      { t: 'متجر الخلفيات (فيديو وثابت)', s: 'خلفيات جاهزة لكل محادثة', go: () => openWallpaperStore() },
      { t: 'رابط مكالمة', s: 'رابط يفتح المحادثة ويبدأ مكالمة', go: () => openCallLinkSheet() },
      { t: 'حذف الحساب', s: 'مسح نهائي لحسابك وبياناتك', go: () => openDeleteAccount() },
      { t: 'استيراد نسخة محادثات (جهاز تاني)', s: 'يرجّع الرسايل في محادثة «نسخة مستوردة»', go: () => openImportChats() },
      { t: 'نسخة كاملة لكل المحادثات', s: 'ملف واحد فيه نص كل رسايلك', go: () => exportAllChats() },
      { t: 'منع حفظ المحتوى', s: ux.nosave ? 'مفعّل — مش هتقدر تحدد نص ولا تحفظ صورة' : 'مقفول', go: () => toggleUx('nosave', 'منع حفظ المحتوى') },
      { t: 'تنبيه استهلاك البيانات', s: (() => { const mb = usageLimitMb(); return (mb ? ('تنبيه عند ' + mb + ' م.ب — استهلكت ' + usageTotalMb() + ' م.ب النهاردة') : ('مقفول — استهلكت ' + usageTotalMb() + ' م.ب النهاردة')); })(), go: () => openDataAlert() },
      { t: 'مساحة شخصية', s: ((DCL.get('notes', []).length) + ' ملاحظة على الجهاز'), go: () => openNotesSpace() },
      { t: 'تسجيل نظيف (كتم ضوضاء/صدى)', s: 'بيتطبق على الرسايل الصوتية والمكالمات', go: () => openMicProcessing() },
      { t: 'قناة التحديثات', s: 'آخر اللي نزل فعلًا', go: () => openUpdatesChannel() },
      { t: 'وضع الأطفال', s: (childState().on ? 'مفعّل — الخروج بكود' : 'بيقفل القنوات والجروبات'), go: () => openChildMode() },
      { t: 'آخر عمليات البحث', s: (recentSearches().length + ' كلمة محفوظة'), go: () => openRecentSearches() },
      { t: 'أرشيف الروابط', s: 'لينكات الرسايل المحمّلة', go: () => openLinkArchive() },
      { t: 'تشخيص الجهاز', s: 'شبكة + كاش + أخطاء (محلي)', go: () => openDiagnostics() },
      { t: 'سجل الأخطاء', s: (dcErrLog().length + ' خطأ متسجل'), go: () => openErrorLog() },
      { t: 'سجل قرارات المحادثة', s: (dcDecisions(activeChat && activeChat.id).length + ' قرار'), go: () => openDecisionsLog() },
      { t: 'ثيمات جاهزة', s: (DCL.get('themePreset', '') || 'الافتراضي'), go: () => openThemePresets() },
      { t: 'تذكير بالمتابعة', s: (dcSnoozeList().length + ' تذكير محلي'), go: () => openSnooze() },
      { t: 'إحصائيات استخدام شخصية', s: ((dayStats().n || 0) + ' رسالة النهاردة'), go: () => openUsageStats() },
      { t: 'نبضات لمسية عند الإرسال', s: HAPTIC_NAMES[Number(ux.haptic || 0) || 0], go: () => cycleHaptic() },
      { t: 'طمس المعلومات الحساسة', s: ux.maskSensitive ? 'مفعّل — الأرقام والإيميلات بتتبلور' : 'مقفول', go: () => { toggleUx('maskSensitive', 'طمس المعلومات الحساسة'); try { document.querySelectorAll('#messages .msg[data-masked]').forEach((n) => delete n.dataset.masked); applyMaskAll(); } catch (e) {} } },
      { t: 'كتم كل الإشعارات', s: ux.muteAll ? 'مكتوم' : 'شغال', go: () => toggleUx('muteAll', 'كتم الإشعارات') },
      { t: 'تصدير الرسائل المحفوظة', s: 'ملف نصي', go: () => tgExportStarred() },
      { t: 'تصدير المحادثة', s: 'ملف نصي', go: () => tgExportChat() },
      { t: 'إحصاءات المحادثة', s: 'عدد الرسايل والوسائط', go: () => tgChatStats() },
      { t: 'أرشفة الخاملة تلقائيًا', s: 'أكتر من ٣٠ يوم', go: () => tgAutoArchiveIdle(30) },
      { t: 'أذكار وأدعية', s: 'عدّاد لكل ذكر', go: () => openAzkar() },
      { t: 'كتابة عربية بالفرنكو', s: ux.franco ? 'مفعّلة — 7abiby بتتحول حبيبي' : 'مقفولة', go: () => { toggleUx('franco', 'كتابة الفرنكو'); tgRenderSettings(); } },
      { t: 'قوائم بث', s: 'رسالة واحدة لمجموعة محادثات', go: () => openBroadcast() },
      { t: 'تذكير المناسبات وأعياد الميلاد', s: (() => { const n = (DCget('dcEvents', []) || []).length; const bd = (myProfile && myProfile.birthday) || ''; return n ? (n + ' مناسبة محفوظة') : (bd ? ('عيد ميلادك ' + bd) : 'أضف مناسبة'); })(), go: () => openEventsReminders() },
      { t: 'أدوات العمرة', s: (() => { const d = DCget('dcUmrah', {}) || {}; const n = Object.keys(d).filter((k) => d[k]).length; return n ? (n + ' من ' + UMRAH_STEPS.length + ' خطوة خلصت') : 'خطوات العمرة بالترتيب'; })(), go: () => openUmrahTools() },
      { t: 'نسخة ساعة ذكية', s: (Math.min(window.innerWidth, window.innerHeight) <= 340 ? 'شغالة على الشاشة دي' : 'بتشتغل لوحدها تحت ٣٤٠ بكسل'), go: () => modal('نسخة ساعة ذكية', '<p class="muted small">على الشاشات الصغيرة جدًا (٣٤٠ بكسل أو أقل) القايمة والرسايل بتتضغط لوحدها عشان تبان من غير تمرير أفقي.</p>') },
      { t: 'نسخة تابلت وسطح مكتب', s: (window.innerWidth >= 900 ? 'شغالة على الشاشة دي' : 'بتشتغل لوحدها فوق ٩٠٠ بكسل'), go: () => modal('نسخة تابلت وسطح مكتب', '<p class="muted small">على الشاشات العريضة (٩٠٠ بكسل وأكتر) قايمة المحادثات بتقف عند عرض مقروء وبتتوسّط لوحدها. مفيش إعداد تظبطه.</p>') },
      { t: 'شارات الإنجاز', s: badgeList().length + ' شارة', go: () => openBadges() },
      { t: 'نسخ رابط البروفايل', s: 'للمشاركة', go: () => copyProfileLink() },
      { t: 'تقليل الحركة', s: ux.reduceMotion ? 'مفعّل — من غير أنيميشن' : 'مقفول', go: () => { toggleUx('reduceMotion', 'تقليل الحركة'); try { applyReduceMotion(); } catch (e) {} } },
      { t: 'إدارة التخزين', s: storageKB() + ' كيلوبايت على الجهاز', go: () => openStorageManager() },
      { t: 'المحادثات المخفية', s: (() => { const n = hiddenChatList().length; return n ? (n + ' محادثة مخفية') : 'مفيش مخفية'; })(), go: () => openHiddenManager() },
      { t: 'مؤقت استراحة رقمية', s: (() => { const l = breakLeft(); return l ? ('فاضل ' + Math.ceil(l / 60000) + ' دقيقة') : 'مقفول'; })(), go: () => openBreakTimer() },
      { t: 'وضع طيران للشات', s: ux.airplane ? 'مفعّل — الرسايل بتستنى في الطابور' : 'مقفول — أوقف الإرسال مؤقتًا', go: () => { toggleChatAirplane(); tgRenderSettings(); } },
      { t: 'القاموس الشخصي', s: (() => { const n = dictWords().length; return n ? (n + ' كلمة — اقتراحات وانت بتكتب') : 'مفيش كلمات — ضيف كلماتك'; })(), go: () => openPersonalDict() },
      { t: 'مؤشر وضوح الرسالة', s: ux.clarityOff ? 'مقفول' : 'مفعّل — تنبيه قبل الإرسال لو الرسالة مش واضحة', go: () => { toggleUx('clarityOff', 'مؤشر وضوح الرسالة'); tgRenderSettings(); } },
      { t: 'دفتر العناوين وملصقات العملاء', s: (() => { const n = addrList().length; return n ? (n + ' اسم محفوظ') : 'مفيش أسماء — ضيف أول واحد'; })(), go: () => openAddressBook() },
      { t: 'تحديات تواصل صحي', s: (() => { const c2 = challengeSnapshot(); return c2.today + '/' + c2.goal + ' رسالة النهاردة'; })(), go: () => openHealthyChallenges() },
      { t: 'دليل مهارات واهتمامات', s: (() => { const n = skillPicked().length; return n ? (n + ' مهارة مختارة') : 'اختار مهاراتك'; })(), go: () => openSkillsGuide() },
      { t: 'مؤقت الاختفاء الافتراضي', s: defVanishSec() ? ('الرسايل الجديدة تتمسح بعد ' + vanishLabel(defVanishSec())) : 'مقفول', go: () => { cycleDefVanish(); tgRenderSettings(); } },
      { t: 'تحذير الروابط المشبوهة', s: ux.linkWarnOff ? 'مقفول' : 'مفعّل — تنبيه قبل فتح رابط مختصر أو مموّه', go: () => { toggleUx('linkWarnOff', 'تحذير الروابط المشبوهة'); tgRenderSettings(); } },
      { t: 'مركز تعلم مصغر', s: '٦ نصايح سريعة للاستخدام', go: () => openLearnCenter() },
      { t: 'فعالية بتذكير', s: (() => { const n = remindList().filter((x) => x.kind === 'event').length; return n ? (n + ' فعالية مسجلة') : 'ضيف فعالية وهنبّهك في ميعادها'; })(), go: () => openEventReminder() },
      { t: 'تنبيه المعلومات الحساسة', s: ux.sensOff ? 'مقفول' : 'مفعّل — بيحذّرك لو حد طلب كود أو كلمة سر', go: () => { toggleUx('sensOff', 'تنبيه المعلومات الحساسة'); try { scanSensitiveAsk(activeChat && activeChat.id); } catch (e) {} tgRenderSettings(); } },
      { t: 'تنبيهات ذكية حسب الأهمية', s: (() => { const n = importantChats().length; return n ? (n + ' محادثة فيها رسالة مهمة') : 'مفيش رسايل مهمة دلوقتي'; })(), go: () => openImportantList() },
      { t: 'زر ذعر وأزرار طوارئ', s: lockHash() ? 'مفعّل — دوسة واحدة تقفل التطبيق' : 'مقفول — ظبط رقم سري الأول', go: () => openPanicCenter() },
      { t: 'نموذج استدامة شفاف', s: 'فلوس، بيانات، ومساحة على الجهاز', go: () => openSustainability() },
      { t: 'إحصائيات نشاط المحادثة', s: activeChat ? 'من الرسايل المحمّلة دلوقتي' : 'افتح محادثة الأول', go: () => openGroupActivity() },
      { t: 'مهام من المحادثة', s: 'بندوّر على «لازم/ابعتلي/متنساش»', go: () => openTasksFromChat() },
      { t: 'Q&A وطلب مساعدة', s: '٦ مشاكل شائعة وحلولها', go: () => openHelpCenter() },
      { t: 'فولدرات بقواعد', s: (() => { const n = folderRules().length; return n ? (n + ' قاعدة شغالة') : 'مفيش قواعد — اربط كلمة بفولدر'; })(), go: () => openFolderRules() },
      { t: 'حماية الشاشة من اللقطات', s: ux.shield ? 'مفعّلة — الشات بيتغطى لما تسيب التطبيق' : 'مقفولة', go: () => { toggleUx('shield', 'حماية الشاشة'); try { applyShield(); } catch (e) {} tgRenderSettings(); } },
      { t: 'قوالب جروبات جاهزة', s: GROUP_TEMPLATES.length + ' قوالب', go: () => openGroupTemplates() },
      { t: 'ملف تعريفي مؤقت', s: (() => { const t = tempProfile(); if (!t) return 'مقفول'; const l = Math.round((Number(t.until) - Date.now()) / 60000); return l > 0 ? ('شغال — فاضل ' + l + ' دقيقة') : 'خلص وهيرجع للأصلي'; })(), go: () => openTempProfile() },
      { t: 'حزم ستيكرات', s: STICKER_PACKS.length + ' حزم · ' + STICKER_PACKS.reduce((a, p) => a + p.items.length, 0) + ' ستيكر', go: () => openStickerPacks() },
      { t: 'القاموس الشخصي', s: (DCget('dcDict', []).length || 0) + ' كلمة', go: () => openPersonalDictionary() },
      { t: 'مؤقت التركيز', s: (() => { const f = DCget('dcFocus', null); const l = f && f.until ? Math.max(0, Math.round((f.until - Date.now()) / 60000)) : 0; return l ? (l + ' دقيقة فاضلة') : '٢٥ دقيقة تركيز'; })(), go: () => openFocusTimer() },
      { t: 'سجل اليوم', s: (() => { const log = DCget('dcDayLog', {}); const d = log[new Date().toISOString().slice(0, 10)] || {}; return (d.sent || 0) + ' رسالة · ' + (d.chats || 0) + ' محادثة'; })(), go: () => openDayLog() },
      { t: 'صندوق اقتراحات مجهول', s: (DCget('dcAnon', []).length || 0) + ' اقتراح', go: () => openAnonBox() },
      { t: 'شكاوى واقتراحات', s: (DCget('dcTickets', []).length || 0) + ' تذكرة', go: () => openTicketForm() },
      { t: 'كمّل من حيث ما وقفت', s: (() => { const l = DCget('dcLastChat', null); return l && l.name ? l.name : 'لسه مفتحتش محادثة'; })(), go: () => openContinueNav() },
      { t: 'تذكير الرسائل غير المقروءة', s: (() => { const n = unreadTotal(); return n ? (n + ' رسالة مش مقروءة') : 'كله مقروء'; })(), go: () => openUnreadDigest() },
      { t: 'إعدادات منفصلة لكل محادثة', s: activeChat ? 'للمحادثة المفتوحة' : 'افتح محادثة الأول', go: () => openPerChatSettings() },
      { t: 'ألبومات ذكية', s: (() => { const n = smartAlbums().length; return n ? (n + ' ألبوم بالشهر') : 'مفيش وسائط محمّلة'; })(), go: () => openSmartAlbums() },
      { t: 'الرسائل المحفوظة', s: (starredIds.size || 0) + ' رسالة', go: () => openSavedList() },
      { t: 'بطاقة تعريف تفاعلية', s: 'اسمك ورقمك وأزرار سريعة', go: () => openProfileCard() },
      { t: 'تثبيت أكثر من رسالة', s: (() => { const t = activeChat || (allChats || [])[0]; const n = t ? DCget('dcPins:' + t.id, []).length : 0; return n ? (n + ' رسالة مثبتة') : 'مفيش'; })(), go: () => dchatPins() },
      { t: 'نسخ احتياطي للإعدادات', s: 'ملف JSON بينزل على جهازك', go: () => dchatSettingsExport() },
      { t: 'تنظيف الكاش', s: 'بيمسح المؤقت بس', go: () => dchatCacheClean() },
      { t: 'مقارنة تواريخ', s: 'الفرق بالأيام والأسابيع', go: () => dchatDateDiff() },
      { t: 'حاسبة القسط', s: 'القسط الشهري', go: () => dchatLoan() },
      { t: 'قائمة رغبات', s: (() => { const n = DCget('dcWish', []).length; return n ? (n + ' حاجة') : 'فاضية'; })(), go: () => dchatWishlist() },
      { t: 'عدّاد العادات', s: (() => { const h = DCget('dcHabit', { days: [] }); return (h.name || 'مفيش عادة') + ' · ' + (h.days || []).length + ' مرة'; })(), go: () => dchatHabit() },
      { t: 'ملخص المحادثة', s: 'أرقام الرسايل والوسائط', go: () => dchatChatSummary() },
      { t: 'عدّاد الكلمات المفتاحية', s: 'أكتر الكلمات تكرارًا', go: () => dchatTopWords() },
      { t: 'تصدير المحادثة نص', s: 'ملف txt', go: () => dchatExportText() },
      { t: 'الناس القريبين', s: (myProfile && myProfile.nearbyOn) ? (((nearbyUntilLast || (myProfile && myProfile.nearbyUntil)) ? 'مفعّل — ٥ كم · بيتجدد من الشاشة' : 'مفعّل — افتح الشاشة عشان يظهر تاني')) : 'مقفول — اختياري', go: () => openNearby() },
      { t: 'دليل القنوات', s: ((allChats || []).filter((c) => c && (c.channel || c.type === 'channel')).length + ' قناة مشترك فيها'), go: () => openChannelsDir() },
      { t: 'ردود صوتية سريعة', s: (qvList().length ? (qvList().length + ' رد محفوظ') : 'سجّل رد قصير وابعته بضغطة'), go: () => openQuickVoice() },
      { t: 'متجر الثيمات', s: ((uiPrefs && uiPrefs.accent) || '') ? 'ثيم مخصص شغال' : 'باليتات جاهزة', go: () => openThemeStore() },
      { t: 'محرر ثيمات', s: (() => { const a = (uiPrefs && uiPrefs.accent) || ''; return a ? ('اللون ' + a) : 'اللون الافتراضي'; })(), go: () => dchatThemeEditor() },
      { t: 'سجل إخفاء المحادثات', s: (() => { const n = dcHiddenLog().length; return n ? (n + ' محادثة اتخفت من هنا') : 'مفيش محادثات مخفية'; })(), go: () => dchatAdminLog() },
      { t: 'ستوري لأشخاص مختارين', s: (() => { const a = DCget('dcStoryAudience', null); return Array.isArray(a) && a.length ? (a.length + ' شخص بس') : 'للكل'; })(), go: () => dchatStoryAudience() },
      { t: 'قائمة حضور اختيارية', s: (() => { const t = activeChat || (allChats || [])[0]; const n = t ? DCget('dcAttend:' + t.id, []).length : 0; return n ? (n + ' اسم') : 'فاضية'; })(), go: () => dchatAttendance() },
      { t: 'خلفية مموّهة', s: DCget('dcBlurBg', false) ? 'مفعّلة' : 'مقفولة', go: () => dchatBlurBg() },
      { t: 'عدّاد صداقة وألبوم ذكريات', s: 'أيام من أول رسالة + عدد الوسائط', go: () => dchatFriendship() },
      { t: 'نص مخفي (سبويلر)', s: '||النص|| بيتغطى لحد ما تدوس', go: () => { openModal('نص مخفي', '<p class="muted small">اكتب النص بين شرطتين مائلتين: <b dir="ltr">||سر||</b> — هيظهر مغطى واللي يدوس عليه يشوفه. الرسم بيعدي على richFragment، مفيش HTML خام.</p>', 'تمام', () => closeModal()); } },
      { t: 'جودة HD للصور', s: DCget('dcHd', false) ? 'مفعّلة (0.92)' : 'عادية (0.7)', go: () => dchatHdMedia() },
      { t: 'منشن للكل', s: 'يحط أسماء الكل في الخانة', go: () => { const t = activeChat || (allChats || [])[0]; if (!t) { toast('مفيش محادثات'); return; } if (!document.getElementById('msg-input')) { openChat(t.id, t.peerUid || '', t.name || ''); setTimeout(() => { try { dchatMentionAll(); } catch (e) {} }, 900); } else dchatMentionAll(); } },
      { t: 'اسم مستعار لكل جهة', s: (() => { const t = activeChat || (allChats || [])[0]; const n = t ? DCget('dcNick:' + t.id, '') : ''; return n || 'الاسم الأصلي'; })(), go: () => dchatNickname() },
      { t: 'تحويل وحدات', s: 'متر · كيلو · سنتي · قدم · بوصة', go: () => dchatUnitConvert() },
      { t: 'حاسبة النسبة', s: 'نسبة من رقم', go: () => dchatPercentCalc() },
      { t: 'كلمة مرور للمحادثة', s: (() => { const t = activeChat || (allChats || [])[0]; return t && DCget('dcPin:' + t.id, '') ? 'مقفولة' : 'مفتوحة'; })(), go: () => openChatPin() },
      { t: 'وسوم الرسايل', s: (() => { const t = activeChat || (allChats || [])[0]; const n = t ? Object.keys(DCget('dcTags:' + t.id, {})).length : 0; return n ? (n + ' وسم') : 'مفيش وسوم'; })(), go: () => openMsgTags() },
      { t: 'رد آلي خارج أوقات العمل', s: (() => { const c = workHoursGet(); if (!c || !c.from) return 'مش مظبوط'; return (c.from + ' – ' + c.to); })(), go: () => openWorkHours() },
      { t: 'خطوط عربية وأحجام', s: (() => { const f = DCget('dcFont', 'system'); return f === 'system' ? 'خط النظام' : f; })(), go: () => openArabicFonts() },
      { t: 'دردشة ذاتية', s: 'محادثة مع نفسك', go: () => openSelfChat() },
      { t: 'وضع القيادة الآمنة', s: '٣ أزرار كبيرة', go: () => openSafeDrive() },
      { t: 'منبه يومي', s: (() => { const r = DCget('dcReminder', null); return r && r.on ? ('مفعّل — ' + r.time) : 'مقفول'; })(), go: () => openDailyReminder() },
      { t: 'قائمة مهام سريعة', s: (() => { const l = DCget('dcTasks', []); const d = l.filter((x) => x && x.done).length; return l.length ? (l.length + ' مهمة · ' + d + ' خلصت') : 'مفيش مهام'; })(), go: () => openQuickTasks() },
      { t: 'ملاحظة سريعة', s: (() => { const n = DCget('dcNote', ''); return n ? String(n).slice(0, 30) : 'فاضية'; })(), go: () => openQuickNote() },
      { t: 'حاسبة العمر', s: 'بالسنين والأيام', go: () => openAgeCalc() },
      { t: 'تقسيم الفاتورة', s: 'المبلغ على عدد الناس', go: () => openBillSplit() },
      { t: 'حالة التخزين', s: (() => { try { return Math.round(localStorage.length) + ' مفتاح على الجهاز'; } catch (e) { return '—'; } })(), go: () => openStorageState() },
      { t: 'محادثات الأولوية', s: (() => { const n = DCget('dcPriority', []).length; return n ? (n + ' محادثة فوق القائمة') : 'مفيش محادثة أولوية'; })(), go: () => openPriorityChats() },
    ];
    uxRows.forEach((r) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'set-row';
      b.innerHTML = '<span class="set-ico"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7z"/></svg></span>' +
        '<span class="set-txt"><b>' + esc(r.t) + '</b><span>' + esc(r.s) + '</span></span>';
      if (r.off) { b.disabled = true; b.style.opacity = '.55'; b.setAttribute('aria-disabled', 'true'); }
      else b.addEventListener('click', () => { try { r.go(); tgRenderSettings(); } catch (e) { toast('مش شغال دلوقتي'); } });
      uxCard.appendChild(b);
    });
    rows.forEach((r) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'set-row';
      b.innerHTML = '<span class="set-ico" style="background:' + r.c + '"><svg viewBox="0 0 24 24">' + r.i + '</svg></span>' +
        '<span class="set-txt"><b>' + esc(r.t) + '</b><span>' + esc(r.s) + '</span></span>';
      b.addEventListener('click', () => { try { r.go(); } catch (e) { toast('مش شغال دلوقتي'); } });
      card.appendChild(b);
    });
  }
  window.__tgRenderSettings = tgRenderSettings;
  const sg = document.getElementById('settings-grid');
  if (sg) sg.addEventListener('click', () => { const b = document.getElementById('home-more-btn'); if (b) { setTab('chats'); b.click(); } });
  const ss = document.getElementById('settings-search');
  if (ss) ss.addEventListener('click', () => { setTab('chats'); const i = document.getElementById('search-input'); if (i) i.focus(); });
  const sm = document.getElementById('settings-more');
  if (sm) sm.addEventListener('click', () => openProfileModal());

  /* the profile's own rows: real values only, straight from the account */
  function paintProfileInfo() {
    const ph = document.getElementById('prof-info-phone');
    const id = document.getElementById('prof-info-id');
    const us = document.getElementById('prof-info-user');
    if (!me) return;
    if (ph) ph.textContent = myProfile?.phone ? prettyPhone(myProfile.phone) : '—';
    if (id) id.textContent = me.uid.slice(0, 10);
    if (us && ownProfileActive()) us.textContent = myProfile?.username ? '@' + myProfile.username : '—';
  }
  function openOwnSecurity() {
    if (!ownProfileActive()) return;
    const user = auth.currentUser;
    if (!user || user.uid !== me.uid) return;
    const hasPassword = !!user.email && user.providerData.some((provider) => provider.providerId === 'password');
    openModal('أمان الحساب والأجهزة',
      '<p class="muted small" style="margin-top:0">الأجهزة اللي فتحت D CHAT وهي متصلة. بنعرف الجهاز من اسمه ووقت آخر ظهور، ومش بنعرف مكانه.</p>' +
      '<div id="own-device-list" class="prof-card" aria-live="polite"><p class="muted small">بجيب الأجهزة…</p></div>' +
      '<p class="muted small">لما تختار خروج، الجهاز ده هيتقفل لما يفتح التطبيق تاني ويتصل بالإنترنت. ده خروج من D CHAT ومش إلغاء جلسة تسجيل الدخول من مزوّد الحساب.</p>' +
      '<button id="own-revoke-all" type="button" class="btn ghost">تسجيل الخروج من كل الأجهزة التانية</button>' +
      (hasPassword ? '<button id="own-change-password" type="button" class="btn ghost">تغيير كلمة السر</button>' :
        '<p class="muted small">الحساب مش مربوط بكلمة سر في D CHAT. أمان تسجيل الدخول من مزوّد الحساب.</p>'),
      'تمام', closeModal);
    $('#modal').dataset.surface = 'profile-security';
    $('#toast').hidden = true;
    void paintOwnDevices(user.uid, $('#own-device-list'));
    $('#own-revoke-all')?.addEventListener('click', async () => {
      const btn = $('#own-revoke-all');
      if (!btn || btn.disabled || auth.currentUser?.uid !== user.uid) return;
      if (!confirm('تسجيل الخروج من كل الأجهزة التانية؟ أي جهاز تاني هيتقفل لما يفتح D CHAT ويتصل بالإنترنت.')) return;
      btn.disabled = true; btn.textContent = 'جاري التسجيل…';
      try {
        const snaps = await getDocs(query(collection(db, 'users', user.uid, 'private'), where('kind', '==', 'dchat-session')));
        const current = deviceDocPrefix + (deviceSession?.id || '');
        const targets = snaps.docs.filter((d) => /^session_[a-f0-9]{32}$/.test(d.id) && d.id !== current && !d.data().revokedAt);
        await Promise.all(targets.map((d) => updateDoc(doc(db, 'users', user.uid, 'private', d.id), {revokedAt: serverTimestamp()})));
        btn.disabled = false; btn.textContent = 'تسجيل الخروج من كل الأجهزة التانية';
        toast(targets.length ? ('اتسجل الخروج من ' + targets.length + ' جهاز') : 'مفيش أجهزة تانية مفتوحة');
        void paintOwnDevices(user.uid, $('#own-device-list'));
      } catch (e) {
        btn.disabled = false; btn.textContent = 'تسجيل الخروج من كل الأجهزة التانية';
        toast('مش قادر أسجّل الخروج من الأجهزة دلوقتي — حاول تاني');
      }
    });
    $('#own-change-password')?.addEventListener('click', () => {
      let saving = false;
      openModal('تغيير كلمة السر',
        '<label class="field"><span>كلمة السر الحالية</span><input id="own-current-password" type="password" autocomplete="current-password"></label>' +
        '<label class="field"><span>كلمة السر الجديدة</span><input id="own-new-password" type="password" autocomplete="new-password"></label>' +
        '<label class="field"><span>كرر كلمة السر الجديدة</span><input id="own-confirm-password" type="password" autocomplete="new-password"></label>',
        'تغيير كلمة السر', async () => {
          if (saving || auth.currentUser?.uid !== user.uid) return;
          const currentInput = $('#own-current-password'), nextInput = $('#own-new-password'), confirmInput = $('#own-confirm-password');
          const current = currentInput.value, next = nextInput.value;
          if (!current || next.length < 6) return toast('اكتب كلمة السر الحالية والجديدة (٦ حروف على الأقل)');
          if (next !== confirmInput.value) return toast('كلمتا السر الجديدتان مش متطابقتين');
          if (next === current) return toast('اختار كلمة سر مختلفة');
          saving = true;
          try {
            await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
            if (auth.currentUser?.uid !== user.uid || $('#own-current-password') !== currentInput || $('#modal').hidden) return;
            await updatePassword(user, next);
            currentInput.value = nextInput.value = confirmInput.value = '';
            if ($('#own-current-password') === currentInput && !$('#modal').hidden) openOwnSecurity();
            toast('كلمة السر اتغيرت');
          } catch (e) {
            toast(e?.code === 'auth/invalid-credential' || e?.code === 'auth/wrong-password' ? 'كلمة السر الحالية مش صحيحة' : 'ماقدرناش نغير كلمة السر، حاول تاني');
          } finally { saving = false; }
        });
      $('#modal').dataset.surface = 'profile-security';
    });
  }
  async function paintOwnDevices(uid, host) {
    if (!host || me?.uid !== uid) return;
    const valid = () => host.isConnected && !$('#modal').hidden && me?.uid === uid;
    try {
      const snaps = await getDocs(query(collection(db, 'users', uid, 'private'), where('kind', '==', 'dchat-session')));
      if (!valid()) return;
      const all = snaps.docs.filter((snap) => /^session_[a-f0-9]{32}$/.test(snap.id))
        .map((snap) => ({id: snap.id, ...snap.data()})).filter((entry) => !entry.revokedAt);
      /* one row per device: repeated sessions of the same browser collapse into the newest one,
         and anything silent for a month is treated as gone */
      const monthAgo = Date.now() - 30 * 24 * 3600 * 1000;
      const byLabel = new Map();
      for (const entry of all) {
        const seen = entry.lastSeen?.toMillis?.() || 0;
        if (seen && seen < monthAgo) continue;
        const key = entry.label || ('جهاز ' + String(entry.id).slice(0, 6));
        const prev = byLabel.get(key);
        if (!prev || seen > (prev.lastSeen?.toMillis?.() || 0)) byLabel.set(key, entry);
      }
      const items = Array.from(byLabel.values());
      const current = deviceDocPrefix + (deviceSession?.id || '');
      items.sort((a, b) => Number(b.id === current) - Number(a.id === current) || (b.lastSeen?.toMillis?.() || 0) - (a.lastSeen?.toMillis?.() || 0));
      host.replaceChildren();
      if (!items.length) host.append(el('p', 'muted small', 'مفيش أجهزة مسجلة. افتح التطبيق على جهاز متصل بالإنترنت وحاول تاني.'));
      for (const entry of items) {
        const row = el('div', 'prof-row device-row'), details = el('div');
        const seen = entry.lastSeen?.toDate?.();
        const last = seen
          ? seen.toLocaleDateString('ar-EG-u-nu-latn', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' · ' +
            seen.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })
          : 'مش معروف';
        const when = el('div', 'muted small', 'آخر ظهور: ');
        const stamp = el('span', '', last);
        stamp.dir = 'ltr';
        when.append(stamp);
        details.append(el('b', '', entry.label || 'جهاز غير معروف'), when);
        row.append(details);
        if (entry.id === current) row.append(el('span', 'muted small', 'الجهاز ده'));
        else {
          const btn = el('button', 'btn ghost small-btn', 'خروج');
          btn.type = 'button';
          btn.setAttribute('aria-label', 'خروج من ' + (entry.label || 'الجهاز'));
          btn.addEventListener('click', async () => {
            if (btn.disabled || !valid()) return;
            if (!confirm('عايز تسجّل خروج من ' + (entry.label || 'الجهاز ده') + '؟ الجهاز هيتقفل لما يفتح D CHAT ويتصل بالإنترنت.')) return;
            btn.disabled = true;
            btn.textContent = 'جاري التسجيل…';
            try {
              await updateDoc(doc(db, 'users', uid, 'private', entry.id), {revokedAt: serverTimestamp()});
              if (!valid()) return;
              btn.textContent = 'طلب الخروج اتسجل';
            } catch (e) { if (valid()) { btn.disabled = false; btn.textContent = 'حاول تاني'; } }
          });
          row.append(btn);
        }
        host.append(row);
      }
    } catch (e) { if (valid()) host.replaceChildren(el('p', 'muted small', 'ماقدرناش نجيب الأجهزة. اتأكد من الاتصال وافتح القائمة تاني.')); }
  }
  function ownProfileActive() {
    const screen = $('#screen-profile');
    return !!me && screen.classList.contains('active') && screen.dataset.profileMode === 'own';
  }
  function openMyProfile() {
    if (!me) return;
    const screen = $('#screen-profile');
    screen.dataset.profileMode = 'own';
    window.__profPeerChat = null;
    show('#screen-profile');
    screen.querySelector('.prof-wrap').scrollTop = 0;
    paintOwnProfile();
    paintProfileStats();
  }
  function paintOwnProfile() {
    if (!ownProfileActive()) return;
    const p = myProfile || {};
    const name = p.name || auth.currentUser?.displayName || '—';
    const avatar = $('#prof-av');
    avatar.textContent = '';
    if (p.photoURL) {
      const img = el('img'); img.src = p.photoURL; img.alt = ''; avatar.append(img);
    } else avatar.textContent = initial(name);
    $('#prof-name').textContent = name;
    $('#prof-state').dir = p.username ? 'ltr' : 'rtl';
    $('#prof-state').textContent = p.username ? '@' + p.username : 'لسه ماحددتش اسم مستخدم';
    $('#prof-card').innerHTML = [
      ['نبذة', p.bio || 'لا توجد نبذة', false],
      ['رقم الهاتف', p.phone ? prettyPhone(p.phone) : '—', true],
      ['آخر ظهور', lastSeenMs(p) ? fmtLastSeen(p).replace(/^آخر ظهور (?:الساعة )?/, '') : 'غير متاح', false],
    ].map(([label, value, ltr]) => '<div class="prof-row"><span>' + label + '</span><b' + (ltr ? ' dir="ltr" data-profile-phone' : '') + '>' + esc(value) + '</b></div>').join('');
    paintProfileMode();
    paintProfileInfo();
    paintMyCommunities();
  }
  function profilePhotoPicker(prefix, camera) {
    return '<div class="field profile-photo-picker"><span>الصورة</span><div class="profile-photo-pick-actions">' +
      '<button class="btn ghost" type="button" id="' + prefix + '-choose">اختار صورة</button>' +
      (camera ? '<button class="btn ghost" type="button" id="' + prefix + '-capture">التقط صورة</button>' : '') +
      '</div><input id="' + prefix + '-photo" type="file" accept="image/*" hidden>' +
      (camera ? '<input id="' + prefix + '-camera" type="file" accept="image/*" capture="user" hidden>' : '') +
      '<span id="' + prefix + '-photo-name" class="muted small" aria-live="polite">لسه ما اخترتش صورة جديدة</span></div>';
  }
  function wireProfilePhotoPicker(prefix, handle) {
    const file = $('#' + prefix + '-photo');
    const camera = $('#' + prefix + '-camera');
    const status = $('#' + prefix + '-photo-name');
    $('#' + prefix + '-choose').addEventListener('click', () => file.click());
    $('#' + prefix + '-capture')?.addEventListener('click', () => camera?.click());
    for (const input of [file, camera].filter(Boolean)) input.addEventListener('change', async () => {
      const selected = input.files?.[0];
      if (selected) await handle(selected, status);
      input.value = '';
    });
  }
  function openProfileEditor(photoFirst = false) {
    if (!ownProfileActive()) return;
    const uid = me.uid;
    const p = myProfile || {};
    let photo = p.photoURL || '';
    let pendingPhoto = false, saving = false;
    const body = '<div class="prof-preview" id="own-edit-preview"><div class="prof-av"></div><p></p><p></p><p></p></div>' +
      '<label class="field"><span>الاسم</span><input id="own-edit-name" value="' + esc(p.name || '') + '"></label>' +
      '<label class="field"><span>اسم المستخدم</span><input id="own-edit-user" value="' + esc(p.username || '') + '" dir="ltr"></label>' +
      '<label class="field"><span>نبذة</span><textarea id="own-edit-bio" maxlength="160">' + esc(p.bio || '') + '</textarea></label>' +
      profilePhotoPicker('own-edit', true);
    openModal('تعديل الملف ومعاينته', body, 'حفظ', async () => {
      if (saving || pendingPhoto || !ownProfileActive() || me.uid !== uid) return;
      const name = nameInput.value.trim();
      const username = userInput.value.trim().replace(/^@/, '');
      if (!name) return toast('اكتب اسمك');
      if (username && !/^[A-Za-z0-9_.]{3,20}$/.test(username)) return toast('اسم المستخدم: من ٣ إلى ٢٠ حرف إنجليزي أو رقم أو نقطة أو _');
      const patch = { name, username, bio: bioInput.value.trim() };
      if (photo !== (p.photoURL || '')) patch.photoURL = photo;
      saving = true;
      try {
        await saveProfile(uid, patch);
        if (me?.uid !== uid) return;
        myProfile = { ...(myProfile || {}), ...patch };
        profileCache.delete(uid);
        if ($('#own-edit-preview') === preview) closeModal();
        paintOwnProfile(); renderMe();
        toast('اتحفظ الملف الشخصي');
      } catch (e) { toast('ماحفظش الملف الشخصي، حاول تاني'); }
      finally { saving = false; }
    });
    const preview = $('#own-edit-preview');
    const nameInput = $('#own-edit-name'), userInput = $('#own-edit-user'), bioInput = $('#own-edit-bio');
    function paintPreview() {
      const [av, name, user, bio] = preview.children;
      av.textContent = initial(nameInput.value || '؟');
      if (photo) { const img = el('img'); img.src = photo; img.alt = ''; av.replaceChildren(img); }
      name.textContent = nameInput.value;
      user.dir = 'ltr';
      user.textContent = userInput.value.trim() ? '@' + userInput.value.trim().replace(/^@/, '') : '';
      bio.textContent = bioInput.value;
    }
    [nameInput, userInput, bioInput].forEach((input) => input.addEventListener('input', paintPreview));
    wireProfilePhotoPicker('own-edit', async (file, status) => {
      if (pendingPhoto || saving) return;
      pendingPhoto = true;
      try { photo = await cropSquareData(file, 256); status.textContent = file.name || 'الصورة جاهزة للمعاينة'; paintPreview(); }
      catch (e) { toast('ماقدرناش نفتح الصورة'); }
      finally { pendingPhoto = false; }
    });
    paintPreview();
    if (photoFirst) $('#own-edit-choose').focus();
  }
  function paintMyCommunities() {
    const chats = allChats.filter((c) => c.type === 'group' && chatIsVisible(c) && !childBlocks(c) && !(c.unsubscribed || {})[me.uid]);
    const channels = chats.filter((c) => c.channel).length;
    const contacts = new Set((Array.isArray(myProfile?.allowedUids) ? myProfile.allowedUids : []).filter((uid) => uid && uid !== me.uid && !isHiddenUid(uid)));
    const counts = $('#prof-community-counts');
    counts.replaceChildren();
    for (const [label, value] of [['قنوات', channels], ['جروبات', chats.length - channels], ['جهات الاتصال', contacts.size]]) {
      const item = el('div'); item.append(el('strong', '', chatsLoaded || label === 'جهات الاتصال' ? String(value) : '…'), document.createTextNode(label)); counts.append(item);
    }
    const list = $('#prof-community-list');
    list.replaceChildren();
    for (const c of chats) {
      const label = c.name || c.title || (c.channel ? 'قناة' : 'جروب');
      const row = el('div', 'prof-community-row');
      const pic = el('div', 'pic', initial(label));
      if (c.photo || c.photoURL) { const img = el('img'); img.src = c.photo || c.photoURL; img.alt = ''; pic.replaceChildren(img); }
      const details = el('div', 'prof-community-label');
      const size = c.channel ? channelSubs(c) : groupMembers(c.members).length;
      details.append(el('b', '', label), el('div', 'muted small', (c.channel ? 'قناة · ' : 'جروب · ') + size + (c.channel ? ' مشترك' : ' عضو')));
      row.append(pic, details);
      if (isCommunityManager(c)) {
        const linkButton = el('button', 'btn ghost small-btn', 'دعوة انضمام');
        linkButton.type = 'button';
        linkButton.addEventListener('click', () => openCommunityInvites(c));
        row.append(linkButton);
      } else {
        const linkButton = el('button', 'btn ghost small-btn', 'رابط للأعضاء');
        linkButton.type = 'button';
        linkButton.addEventListener('click', async () => {
          const link = communityLinkFor(c.id);
          const ok = await copyText(link);
          if (ok) toast('اتنسخ رابط الأعضاء الحاليين');
          else openModal('رابط للأعضاء الحاليين', '<label class="field"><span>انسخ الرابط</span><input readonly dir="ltr" value="' + esc(link) + '"></label>', 'تمام', closeModal);
        });
        row.append(linkButton);
      }
      if (canEditCommunity(c)) {
        const edit = el('button', 'btn ghost small-btn', 'تعديل'); edit.type = 'button';
        edit.addEventListener('click', () => editCommunity(c)); row.append(edit);
      }
      list.append(row);
    }
    if (!chats.length) list.append(el('p', 'muted small', chatsLoaded ? 'لسه مفيش قنوات أو جروبات' : 'بجيب القنوات والجروبات…'));
  }
  function canEditCommunity(c) {
    return !!me && (c.owner === me.uid || c.createdBy === me.uid || groupIsAdmin(c.admins));
  }
  function editCommunity(c) {
    if (!ownProfileActive() || !canEditCommunity(c)) return;
    const uid = me.uid;
    let photo = c.photo || c.photoURL || '', photoChanged = false, busy = false;
    openModal(c.channel ? 'تعديل القناة' : 'تعديل الجروب',
      '<label class="field"><span>الاسم</span><input id="own-chat-name" value="' + esc(c.name || c.title || '') + '"></label>' +
      '<div id="own-chat-preview" class="prof-av"></div>' +
      profilePhotoPicker('own-chat', false), 'حفظ', async () => {
      if (busy || !ownProfileActive() || me.uid !== uid) return;
      const current = allChats.find((x) => x.id === c.id);
      if (!current || !canEditCommunity(current)) return toast('تعديل البيانات للمشرفين بس');
      const name = nameInput.value.trim();
      if (!name) return toast('اكتب الاسم');
      busy = true;
      try { await updateDoc(doc(db, 'chats', c.id), photoChanged ? {name, photo} : {name});
        if ($('#own-chat-preview') === preview) closeModal();
        toast('اتحفظت البيانات');
      } catch (e) { toast('ماحفظش التعديل'); }
      finally { busy = false; }
    });
    const nameInput = $('#own-chat-name'), preview = $('#own-chat-preview');
    const draw = () => {
      preview.textContent = initial(nameInput.value || '؟');
      if (photo) { const img = el('img'); img.src = photo; img.alt = ''; preview.replaceChildren(img); }
    };
    nameInput.addEventListener('input', draw);
    wireProfilePhotoPicker('own-chat', async (file, status) => {
      if (busy) return;
      busy = true;
      try { photo = await cropSquareData(file, 256); photoChanged = true; status.textContent = file.name || 'الصورة جاهزة للمعاينة'; draw(); }
      catch (err) { toast('ماقدرناش نفتح الصورة'); }
      finally { busy = false; }
    });
    draw();
  }
  /* own profile shows the three pills; a peer's profile keeps the call/mute actions */
  function paintProfileMode() {
    const pills = document.getElementById('prof-pills');
    const acts = document.querySelector('#screen-profile .prof-actions');
    if (!pills || !acts) return;
    const mine = $('#screen-profile').dataset.profileMode === 'own';
    pills.hidden = !mine;
    acts.hidden = mine;
    for (const id of ['prof-own-sections','prof-info']) document.getElementById(id).hidden = !mine;
    /* the counters, the two tabs and their list belong to the account holder only:
       on somebody else's profile they would show my own numbers and my own archive */
    for (const id of ['prof-counters','prof-tabs','prof-list']) {
      const node = document.getElementById(id);
      if (node) node.hidden = !mine;
    }
  }
  window.__paintProfileMode = paintProfileMode;
  $('#pill-photo').addEventListener('click', () => openProfileEditor(true));
  $('#pill-edit').addEventListener('click', () => openProfileEditor());
  $('#pill-settings').addEventListener('click', () => $('#prof-own-settings').scrollIntoView({block:'start', behavior:'smooth'}));
  $('#prof-own-privacy').addEventListener('click', () => openProfileModal('privacy'));
  $('#prof-own-share').addEventListener('click', openInviteLink);
  $('#prof-own-security').addEventListener('click', openOwnSecurity);
  window.__paintOwnProfile = paintOwnProfile;

  /* counters and the two tabs, built from the account's own data only */
  async function paintProfileStats() {
    if (!me) return;
    const uid = me.uid, peerChat = window.__profPeerChat;
    const self = peerChat ? { id: peerChat } : (allChats || []).find((c) => (c.members || []).length === 1 && c.members[0] === me.uid);
    let media = 0, files = 0, links = 0, posts = [];
    if (self) {
      try {
        const snap = await getDocs(query(collection(db, 'chats', self.id, 'messages'), orderBy('ts', 'desc'), limit(200)));
        snap.docs.forEach((d) => {
          const v = d.data();
          if (v.type === 'image' || v.type === 'video' || (v.file && /^(image|video)\//.test(v.file.mime || ''))) media++;
          else if (v.type === 'file') files++;
          if (/https?:\/\//.test(String(v.text || ''))) links++;
          if (v.text) posts.push({ text: v.text, ts: (v.ts && v.ts.toMillis) ? v.ts.toMillis() : 0 });
        });
      } catch (e) {}
    }
    if (me?.uid !== uid || peerChat !== window.__profPeerChat || document.body.dataset.screen !== '#screen-profile') return;
    const set = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
    set('cnt-media', media); set('cnt-files', files); set('cnt-links', links);
    window.__profPosts = posts.slice(0, 20);
    window.__profArch = (allChats || []).filter((c) => chatIsVisible(c) && (c.archived || {})[me.uid]).map((c) => ({ text: c.title || c.name || 'محادثة', ts: (c.lastAt && c.lastAt.toMillis) ? c.lastAt.toMillis() : 0 }));
    paintProfList(window.__profTab || 'posts');
  }
  function paintProfList(tab) {
    window.__profTab = tab;
    const box = document.getElementById('prof-list');
    if (!box) return;
    const items = (tab === 'arch' ? (window.__profArch || []) : (window.__profPosts || []));
    box.innerHTML = items.length ? '' : '<p class="muted small" style="text-align:center;padding:16px">' + (tab === 'arch' ? 'مفيش محادثات مؤرشفة' : 'لسه مفيش منشورات') + '</p>';
    items.forEach((it) => {
      const d = document.createElement('div');
      d.className = 'prof-item';
      d.innerHTML = esc(String(it.text).slice(0, 140)) + '<span class="when">' + (it.ts ? new Date(it.ts).toLocaleDateString('ar-EG-u-nu-latn', { day: '2-digit', month: 'long' }) : '') + '</span>';
      box.appendChild(d);
    });
  }
  window.__paintProfileStats = paintProfileStats;
  document.querySelectorAll('#prof-tabs .prof-tab').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#prof-tabs .prof-tab').forEach((x) => x.classList.toggle('on', x === b));
    paintProfList(b.dataset.t);
  }));


  window.__paintProfileInfo = paintProfileInfo;


  setTimeout(() => { try { paintFolders(); paintBirthday(); paintGroupsBlock(); } catch (e) {} }, 3000);
  setInterval(() => { try { paintGroupsBlock(); } catch (e) {} }, 4000);
  const ds = document.getElementById('drawer-story-add');
  if (ds) ds.addEventListener('click', () => { if (typeof addStory === 'function') addStory(); });
  setInterval(() => { try { paintFolders(); } catch (e) {} }, 15000);
})();


/* ---------- تجربة الاستخدام: التطبيق عند الإقلاع، زر الخروج من وضع التركيز، والاختصارات ---------- */
try {
  const chip = document.createElement('button');
  chip.id = 'dc-focus-exit';
  chip.type = 'button';
  chip.className = 'dc-focus-exit';
  chip.textContent = 'خروج من وضع التركيز';
  chip.hidden = true;
  chip.addEventListener('click', () => toggleUx('focus', 'وضع التركيز'));
  document.body.appendChild(chip);
  applyUx();
} catch (e) { console.warn('ux boot', String(e)); }

document.addEventListener('keydown', (e) => {
  try {
    if (!ux.keys) return;
    const t2 = e.target;
    const typing = t2 && (t2.tagName === 'INPUT' || t2.tagName === 'TEXTAREA' || t2.isContentEditable);
    const k = String(e.key || '');
    if (k === 'Escape') {
      const v = document.getElementById('story-view');
      if (v && !v.hidden) { v.hidden = true; return; }
      const m = document.getElementById('modal');
      if (m && !m.hidden) { try { closeModal(); } catch (er) {} return; }
      /* Esc كان بيقفل المودال بس — قايمة الرسالة وقايمة المحادثة كانت بتفضل مفتوحة */
      const cp = document.getElementById('ctx-panel');
      if (cp && !cp.hidden) { cp.hidden = true; return; }
      const cm = document.getElementById('chat-menu');
      if (cm && !cm.hidden) { cm.hidden = true; return; }
      const bar = document.getElementById('chat-search-bar');
      if (bar && !bar.hidden) { bar.hidden = true; chatSearch = ''; try { rerenderMessages(); } catch (er) {} return; }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'k') {
      e.preventDefault();
      const i = document.getElementById('search-input');
      if (i) { i.focus(); i.select(); }
      return;
    }
    if (!typing && k === '/') {
      e.preventDefault();
      const i = document.getElementById('search-input');
      if (i) i.focus();
    }
  } catch (err) {}
});

/* فحص الملف المؤقت بعد ما الحساب يفتح */
setTimeout(() => { try { if (typeof applyTempProfile === 'function') applyTempProfile(); } catch (e) {} }, 5000);
/* ولو التطبيق سايب مفتوح: نعيد الفحص كل دقيقة وعند الرجوع للتطبيق */
setInterval(() => { try { if (document.visibilityState === 'visible' && typeof applyTempProfile === 'function') applyTempProfile(); } catch (e) {} }, 60000);
document.addEventListener('visibilitychange', () => { try { if (document.visibilityState === 'visible' && typeof applyTempProfile === 'function') applyTempProfile(); } catch (e) {} });
/* ==== دفعة محلية (بتشتغل من غير شبكة): مساحة شخصية · دفتر عناوين · تسجيل نظيف · قناة تحديثات ==== */
const DCL = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('dchat.' + k)); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('dchat.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};
function micProc() {
  const o = DCL.get('recopts', {});
  return { echoCancellation: o.echo !== false, noiseSuppression: o.noise !== false, autoGainControl: o.gain !== false };
}
const DC_IN = 'flex:1;background:#16233a;border:1px solid #22304a;border-radius:12px;padding:10px;color:#e7eef7;font:inherit';
const DC_BTN = 'background:#1d4ed8;color:#fff;border:0;border-radius:12px;padding:10px 14px;font:inherit';
const DC_CARD = 'display:flex;gap:8px;align-items:flex-start;background:#132033;border:1px solid #22304a;border-radius:12px;padding:9px 11px;margin:6px 0';

function openNotesSpace() {
  openModal('مساحة شخصية',
    '<p class="muted small">ملاحظاتك انت بس — متخزنة على الجهاز، مبتتبعتش لحد ومش بتتزامن مع أجهزة تانية.</p>' +
    '<div style="display:flex;gap:8px"><input id="nt-in" placeholder="اكتب ملاحظة" style="' + DC_IN + '"><button type="button" id="nt-add" style="' + DC_BTN + '">أضف</button></div>' +
    '<div id="nt-list" style="margin-top:10px"></div>' +
    '<button type="button" id="nt-exp" style="width:100%;margin-top:10px;background:#16233a;color:#cfe0f5;border:1px solid #22304a;border-radius:12px;padding:9px;font:inherit">صدّر ملاحظاتي (ملف)</button>', 'تمام', async () => closeModal());
  const paint = () => {
    const box = document.getElementById('nt-list');
    if (!box) return;
    const cur = DCL.get('notes', []);
    box.innerHTML = cur.length
      ? cur.map((n, i) => '<div style="' + DC_CARD + '"><div style="flex:1;white-space:pre-wrap">' + esc(n.t) + '</div><button type="button" data-nt-del="' + i + '" style="background:#3b1d24;color:#ffb4b4;border:0;border-radius:10px;padding:6px 10px;font:inherit">حذف</button></div>').join('')
      : '<p class="muted small">لسه فاضي.</p>';
    box.onclick = (ev) => {
      const d = ev.target && ev.target.closest ? ev.target.closest('[data-nt-del]') : null;
      if (!d) return;
      const list = DCL.get('notes', []);
      list.splice(Number(d.getAttribute('data-nt-del')), 1);
      DCL.set('notes', list);
      paint();
      toast('اتشالت');
    };
  };
  const add = () => {
    const i = document.getElementById('nt-in');
    const v = (i && i.value || '').trim();
    if (!v) { toast('اكتب حاجة الأول'); return; }
    const cur = DCL.get('notes', []);
    cur.unshift({ t: v, at: Date.now() });
    DCL.set('notes', cur.slice(0, 200));
    if (i) i.value = '';
    paint();
    toast('اتحفظت على الجهاز');
  };
  setTimeout(() => {
    paint();
    const b = document.getElementById('nt-add');
    if (b) b.onclick = add;
    const i = document.getElementById('nt-in');
    if (i) i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } });
    const ex = document.getElementById('nt-exp');
    if (ex) ex.onclick = () => {
      const cur = DCL.get('notes', []);
      const txt = 'مساحة شخصية — ' + cur.length + ' ملاحظة\n\n' + cur.map((n, i) => (i + 1) + '. ' + n.t).join('\n\n');
      toast(dcSaveFile('dchat-notes.txt', txt) ? 'الملف نزل' : 'التنزيل مامشيش');
    };
  }, 60);
}


function openMicProcessing() {
  const o = DCL.get('recopts', {});
  const line = (id, t, sub, on) => '<label style="display:flex;gap:10px;align-items:center;padding:10px 2px"><input id="' + id + '" type="checkbox"' + (on ? ' checked' : '') + '><span><b>' + t + '</b><br><span class="muted small">' + sub + '</span></span></label>';
  openModal('تسجيل نظيف',
    line('mp-noise', 'كتم الضوضاء', 'بيخفف صوت المروحة والشارع', o.noise !== false) +
    line('mp-echo', 'إلغاء الصدى', 'بيقلل رجوع صوتك من السماعة', o.echo !== false) +
    line('mp-gain', 'تعديل الصوت تلقائي', 'بيرفع صوتك لو واطي', o.gain !== false) +
    '<p class="muted small">بيتطبق على الرسايل الصوتية الجديدة والمكالمات. الإعداد بيتحفظ على الجهاز.</p>', 'حفظ', async () => {
      DCL.set('recopts', {
        noise: !!(document.getElementById('mp-noise') || {}).checked,
        echo: !!(document.getElementById('mp-echo') || {}).checked,
        gain: !!(document.getElementById('mp-gain') || {}).checked,
      });
      closeModal();
      toast('إعدادات التسجيل اتحفظت');
    });
}

const APP_UPDATES = [
  { v: 'v408', t: 'قراءة أقل بكتير: الرسايل بتتحمّل ١٠٠ في المرة، والوسايط ٢٠٠ مع «حمّل أكتر»، وكاش للبروفايلات ١٥ دقيقة.' },
  { v: 'v406', t: 'المنشن: اختيار الاسم مبقاش يبعت لوحده، وأول ما تكتب @ بتظهر القايمة على طول.' },
  { v: 'v405', t: 'الستوري: أرشيف لستوريك انت، والبروفايل المؤقت بيرجع لوحده.' },
  { v: 'v403', t: 'ألوان الفقاعات وتباين أعلى للهجري.' },
  { v: 'v400', t: 'شريط الكتابة: سطر واحد بيطول لوحده، ومفيش طبقات فوق النص.' },
];
function openUpdatesChannel() {
  const body = APP_UPDATES.map((u) => '<div style="' + DC_CARD + '"><div style="flex:1"><b>' + esc(u.v) + '</b><br><span class="muted small">' + esc(u.t) + '</span></div></div>').join('');
  openModal('قناة التحديثات', body + '<p class="muted small">اللي مكتوب هنا هو اللي نزل على النسخة اللايف فعلًا.</p>', 'تمام', async () => closeModal());
}
setTimeout(() => { try { applyChildMode(); } catch (e) {} }, 150);
/* ==== دفعة محلية ٢: وضع الأطفال · سجل البحث · تصدير الدفتر والملاحظات ==== */
function dcSaveFile(name, text) {
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) {} }, 1500);
    return true;
  } catch (e) { return false; }
}
function childState() { const c = DCL.get('child', { on: false, hash: '' }); return { on: !!c.on, hash: c.hash || '' }; }
/* وضع الأطفال: مش بيخفي زراير بس — بيقفل القنوات والجروبات فعليًا (الرسم والفتح والبحث) */
function childBlocks(c) {
  const st = childState();
  if (!st.on || !c) return false;
  return !!(c.type === 'group' || c.channel || (c.members || []).length > 2);
}
function applyChildMode() {
  const st = childState();
  ['channels', 'groups'].forEach((t) => {
    document.querySelectorAll('[data-tab="' + t + '"]').forEach((b) => { b.style.display = st.on ? 'none' : ''; });
  });
  document.documentElement.classList.toggle('child-mode', st.on);
}
function openChildMode() {
  const st = childState();
  if (!st.on) {
    openModal('وضع الأطفال',
      '<p class="muted small">بيقفل «القنوات» و«الجروبات» ويخلي الشات للأهل والأصحاب بس. الخروج منه بكود انت بتحدده.</p>' +
      '<label class="field"><span>كود من ٤ لـ٦ أرقام</span><input id="cm-pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>' +
      '<label class="field"><span>تأكيد الكود</span><input id="cm-pin2" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>', 'فعّل', async () => {
        const a = ((document.getElementById('cm-pin') || {}).value || '').trim();
        const b = ((document.getElementById('cm-pin2') || {}).value || '').trim();
        if (!/^[0-9]{4,6}$/.test(a)) { toast('الكود ٤ لـ٦ أرقام'); return; }
        if (a !== b) { toast('الكودين مش زي بعض'); return; }
        DCL.set('child', { on: true, hash: pinHash(a) });
        applyChildMode();
        closeModal();
        toast('وضع الأطفال اتفعّل');
      });
    return;
  }
  openModal('قفل وضع الأطفال',
    '<label class="field"><span>اكتب الكود عشان تخرج</span><input id="cm-off" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>', 'اقفل', async () => {
      const v = ((document.getElementById('cm-off') || {}).value || '').trim();
      if (!pinMatches(st.hash, v)) { toast('الكود غلط'); return; }
      DCL.set('child', { on: false, hash: st.hash });
      applyChildMode();
      closeModal();
      toast('وضع الأطفال اتقفل');
    });
}
function recentSearches() { const r = DCL.get('recentSearch', []); return Array.isArray(r) ? r : []; }
function saveRecentSearch(q) {
  const v = String(q || '').trim();
  if (!v) return;
  const cur = recentSearches().filter((x) => x !== v);
  cur.unshift(v);
  DCL.set('recentSearch', cur.slice(0, 8));
}
function openRecentSearches() {
  const cur = recentSearches();
  openModal('آخر عمليات البحث',
    cur.length ? cur.map((q, i) => '<button type="button" data-rs="' + esc(q) + '" style="display:block;width:100%;text-align:start;background:#16233a;border:1px solid #22304a;border-radius:12px;padding:9px 11px;margin:6px 0;color:#e7eef7;font:inherit">' + esc(q) + '</button>').join('')
      : '<p class="muted small">لسه مفيش بحث متسجل.</p>', 'تمام', async () => closeModal());
}
document.addEventListener('click', (ev) => {
  const b = ev.target && ev.target.closest ? ev.target.closest('[data-rs]') : null;
  if (!b) return;
  const q = b.getAttribute('data-rs') || '';
  const inp = document.getElementById('chat-search-input');
  if (inp) { inp.value = q; }
  chatSearch = q.toLowerCase();
  closeModal();
  try { rerenderMessages(); collectSearchHits(); } catch (e) {}
  toast('بيدوّر على: ' + q);
}, true);
setTimeout(() => {
  try { applyChildMode(); } catch (e) {}
  try {
    const inp = document.getElementById('chat-search-input');
    if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveRecentSearch(inp.value); });
  } catch (e) {}
}, 1200);
/* ==== دفعة محلية ٣: أرشيف الروابط · لوحة تشخيص وتخزين · سجل الأخطاء · تنبيه رجوع الشبكة ==== */
function dcErrLog() { const a = DCL.get('errlog', []); return Array.isArray(a) ? a : []; }
function dcErrPush(msg, where) {
  try {
    const a = dcErrLog();
    a.unshift({ t: Date.now(), m: String(msg || '').slice(0, 300), w: String(where || '').slice(0, 80) });
    DCL.set('errlog', a.slice(0, 30));
  } catch (e) {}
}
window.addEventListener('error', (e) => dcErrPush((e && e.message) || 'error', (e && e.filename) || ''));
window.addEventListener('unhandledrejection', (e) => dcErrPush((e && e.reason && (e.reason.message || e.reason)) || 'rejection', 'promise'));
window.addEventListener('online', () => { try { toast('رجعت الشبكة'); } catch (e) {} });
window.addEventListener('offline', () => { try { toast('الشبكة وقعت — اللي هتبعته هيستنى'); } catch (e) {} });

function dcLinkArchive() {
  const seen = new Set();
  const out = [];
  try {
    document.querySelectorAll('#messages .msg a[href]').forEach((a) => {
      const u = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
      seen.add(u);
      out.push(u);
    });
    document.querySelectorAll('#messages .msg').forEach((n) => {
      const m = String(n.textContent || '').match(/https?:\/\/[^\s<>"']+/g) || [];
      m.forEach((u) => { if (!seen.has(u)) { seen.add(u); out.push(u); } });
    });
  } catch (e) {}
  return out.slice(0, 200);
}
function openLinkArchive() {
  const links = dcLinkArchive();
  const body = links.length
    ? links.map((u, i) => '<div style="' + DC_CARD + '"><div style="flex:1;word-break:break-all"><span class="muted small">' + (i + 1) + '.</span> ' + esc(u) + '</div>' +
      '<button type="button" data-lk-copy="' + esc(u) + '" style="background:#16233a;color:#cfe0f5;border:1px solid #22304a;border-radius:10px;padding:6px 10px;font:inherit">نسخ</button></div>').join('')
    : '<p class="muted small">مفيش روابط في الرسايل المحمّلة دلوقتي. افتح المحادثة وحمّل الرسايل الأقدم الأول.</p>';
  openModal('أرشيف الروابط', '<p class="muted small">كل اللينكات اللي في الرسايل المحمّلة في المحادثة المفتوحة.</p>' + body, 'تمام', async () => closeModal());
}
document.addEventListener('click', (ev) => {
  const b = ev.target && ev.target.closest ? ev.target.closest('[data-lk-copy]') : null;
  if (!b) return;
  const u = b.getAttribute('data-lk-copy') || '';
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(u).then(() => toast('اللينك اتنسخ'), () => toast('النسخ مامشيش'));
    else toast('النسخ مامشيش على المتصفح ده');
  } catch (e) { toast('النسخ مامشيش'); }
}, true);

function dcStoreSizes() {
  const rows = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf('dchat.') !== 0 && k.indexOf('dcprof:') !== 0 && k.indexOf('lock:') !== 0) continue;
      const v = localStorage.getItem(k) || '';
      rows.push({ k, n: v.length });
    }
  } catch (e) {}
  return rows.sort((a, b) => b.n - a.n);
}
function dcKb(n) { return (n < 1024 ? n + ' حرف' : (n / 1024).toFixed(1) + ' ك.ب'); }
function openDiagnostics() {
  const rows = dcStoreSizes();
  const total = rows.reduce((a, r) => a + r.n, 0);
  const errs = dcErrLog();
  const online = (typeof navigator !== 'undefined' && navigator.onLine) ? 'متصل' : 'مش متصل';
  const body =
    '<div style="' + DC_CARD + '"><div style="flex:1"><b>الشبكة</b><br><span class="muted small">' + online + '</span></div></div>' +
    '<div style="' + DC_CARD + '"><div style="flex:1"><b>تخزين المتصفح</b><br><span class="muted small">' + rows.length + ' مفتاح · ' + dcKb(total) + '</span></div>' +
    '<button type="button" id="dg-clear" style="background:#3b1d24;color:#ffb4b4;border:0;border-radius:10px;padding:6px 10px;font:inherit">امسح الكاش</button></div>' +
    (rows.length ? '<div style="margin-top:6px">' + rows.slice(0, 8).map((r) => '<div class="muted small" style="display:flex;justify-content:space-between;padding:3px 2px"><span style="word-break:break-all">' + esc(r.k) + '</span><span>' + dcKb(r.n) + '</span></div>').join('') + '</div>' : '') +
    '<div style="' + DC_CARD + '"><div style="flex:1"><b>قراءات الجلسة</b><br><span class="muted small">' + esc(readStatsLine()) + '</span></div></div>' +
    '<div style="' + DC_CARD + '"><div style="flex:1"><b>أخطاء متسجلة</b><br><span class="muted small">' + errs.length + ' من آخر ٣٠</span></div>' +
    '<button type="button" id="dg-errs" style="background:#16233a;color:#cfe0f5;border:1px solid #22304a;border-radius:10px;padding:6px 10px;font:inherit">اعرض</button></div>';
  openModal('تشخيص الجهاز', body + '<p class="muted small">بيقرأ من الجهاز بس — مفيش أي قراءة من السيرفر.</p>', 'تمام', async () => closeModal());
  setTimeout(() => {
    const c = document.getElementById('dg-clear');
    if (c) c.onclick = () => {
      let n = 0;
      dcStoreSizes().forEach((r) => {
        if (r.k.indexOf('dcprof:') === 0 || r.k === 'dchat.hiddenCache') { try { localStorage.removeItem(r.k); n++; } catch (e) {} }
      });
      closeModal();
      toast('اتمسح ' + n + ' مفتاح كاش — الرسايل نفسها مش بتتأثر');
    };
    const e2 = document.getElementById('dg-errs');
    if (e2) e2.onclick = () => openErrorLog();
  }, 60);
}
function openErrorLog() {
  const errs = dcErrLog();
  const body = errs.length
    ? errs.map((x) => '<div style="' + DC_CARD + '"><div style="flex:1"><span class="muted small">' + esc(new Date(x.t).toLocaleString('ar-EG')) + ' · ' + esc(x.w) + '</span><br>' + esc(x.m) + '</div></div>').join('')
    : '<p class="muted small">مفيش أخطاء متسجلة — ده خبر حلو.</p>';
  openModal('سجل الأخطاء', body, 'تمام', async () => {
    if (errs.length) { const txt = errs.map((x) => new Date(x.t).toISOString() + ' | ' + x.w + ' | ' + x.m).join('\n'); dcSaveFile('dchat-errors.txt', txt); }
    closeModal();
  });
}
function dcDecisions(chatId) {
  const all = DCL.get('decisions', {});
  const cur = all[String(chatId || '')];
  return Array.isArray(cur) ? cur : [];
}
function openDecisionsLog() {
  /* المحادثة النشطة، ولو انت واقف في الإعدادات بنستخدم آخر محادثة فتحتها */
  const cid = String((activeChat && activeChat.id) || (function () { try { return localStorage.getItem('dchat.lastChat') || ''; } catch (e) { return ''; } })());
  if (!cid) { toast('افتح محادثة الأول'); return; }
  openModal('سجل قرارات المحادثة',
    '<p class="muted small">قرارات مكتوبة على جهازك — مفيدة لما ترجعوا لموضوع قديم.</p>' +
    '<div style="display:flex;gap:8px"><input id="dl-in" placeholder="اكتب القرار" style="' + DC_IN + '"><button type="button" id="dl-add" style="' + DC_BTN + '">أضف</button></div>' +
    '<div id="dl-list" style="margin-top:10px"></div>' +
    '<button type="button" id="dl-exp" style="width:100%;margin-top:10px;background:#16233a;color:#cfe0f5;border:1px solid #22304a;border-radius:12px;padding:9px;font:inherit">صدّر السجل (ملف)</button>', 'تمام', async () => closeModal());
  const paint = () => {
    const box = document.getElementById('dl-list');
    if (!box) return;
    const cur = dcDecisions(cid);
    box.innerHTML = cur.length
      ? cur.map((d, i) => '<div style="' + DC_CARD + '"><div style="flex:1"><span class="muted small">' + esc(new Date(d.at).toLocaleDateString('ar-EG')) + '</span><br>' + esc(d.t) + '</div><button type="button" data-dl-del="' + i + '" style="background:#3b1d24;color:#ffb4b4;border:0;border-radius:10px;padding:6px 10px;font:inherit">حذف</button></div>').join('')
      : '<p class="muted small">مفيش قرارات متسجلة.</p>';
    box.onclick = (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-dl-del]') : null;
      if (!b) return;
      const all = DCL.get('decisions', {});
      const arr = dcDecisions(cid);
      arr.splice(Number(b.getAttribute('data-dl-del')), 1);
      all[cid] = arr;
      DCL.set('decisions', all);
      paint();
      toast('اتشال');
    };
  };
  setTimeout(() => {
    paint();
    const b = document.getElementById('dl-add');
    if (b) b.onclick = () => {
      const i = document.getElementById('dl-in');
      const v = (i && i.value || '').trim();
      if (!v) { toast('اكتب القرار'); return; }
      const all = DCL.get('decisions', {});
      const arr = dcDecisions(cid);
      arr.unshift({ t: v, at: Date.now() });
      all[cid] = arr.slice(0, 100);
      DCL.set('decisions', all);
      if (i) i.value = '';
      paint();
      toast('اتسجل');
    };
    const ex = document.getElementById('dl-exp');
    if (ex) ex.onclick = () => {
      const arr = dcDecisions(cid);
      const txt = 'قرارات المحادثة — ' + arr.length + '\n\n' + arr.map((d, i) => (i + 1) + '. [' + new Date(d.at).toLocaleDateString('ar-EG') + '] ' + d.t).join('\n');
      toast(dcSaveFile('dchat-decisions.txt', txt) ? 'الملف نزل' : 'التنزيل مامشيش');
    };
  }, 60);
}
const DC_THEMES = [
  { k: 'أزرق', accent: '#1d4ed8', out: '#1d4ed8', fg: '#ffffff' },
  { k: 'ليلي', accent: '#2b3a55', out: '#243b53', fg: '#e7eef7' },
  { k: 'أخضر', accent: '#0f766e', out: '#0f766e', fg: '#ffffff' },
  { k: 'بنفسجي', accent: '#6d28d9', out: '#5b21b6', fg: '#ffffff' },
  { k: 'برتقالي', accent: '#c2410c', out: '#b45309', fg: '#ffffff' },
  { k: 'رمادي', accent: '#475569', out: '#334155', fg: '#f1f5f9' },
];
function dcApplyTheme(t) {
  if (!t) return;
  const r = document.documentElement;
  try {
    r.style.setProperty('--brand', t.accent);
    r.style.setProperty('--tg-out', t.out);
    r.style.setProperty('--bubble-out', t.out);
    r.style.setProperty('--out-fg', t.fg);
  } catch (e) {}
  DCL.set('themePreset', t.k);
}
function openThemePresets() {
  const cur = DCL.get('themePreset', '');
  const body = DC_THEMES.map((t) => '<button type="button" data-th="' + esc(t.k) + '" style="display:flex;align-items:center;gap:10px;width:100%;text-align:start;background:#16233a;border:1px solid ' + (cur === t.k ? '#3b82f6' : '#22304a') + ';border-radius:12px;padding:10px;margin:6px 0;color:#e7eef7;font:inherit">' +
    '<span style="width:22px;height:22px;border-radius:50%;background:' + t.out + ';border:1px solid #22304a"></span>' +
    '<span style="flex:1">' + esc(t.k) + '</span>' + (cur === t.k ? '<span class="muted small">مطبّق</span>' : '') + '</button>').join('');
  openModal('ثيمات جاهزة', '<p class="muted small">ثيم = لون التطبيق + لون الفقاعة + لون نص رسايلك، مرة واحدة.</p>' + body +
    '<button type="button" id="th-reset" style="width:100%;margin-top:8px;background:#16233a;color:#cfe0f5;border:1px solid #22304a;border-radius:12px;padding:9px;font:inherit">رجّع الافتراضي</button>', 'تمام', async () => closeModal());
  setTimeout(() => {
    document.querySelectorAll('[data-th]').forEach((b) => { b.onclick = () => { const t = DC_THEMES.find((x) => x.k === b.getAttribute('data-th')); dcApplyTheme(t); closeModal(); toast('الثيم: ' + (t ? t.k : '')); }; });
    const r = document.getElementById('th-reset');
    if (r) r.onclick = () => {
      const d = document.documentElement.style;
      try { d.removeProperty('--brand'); d.removeProperty('--tg-out'); d.removeProperty('--bubble-out'); d.removeProperty('--out-fg'); } catch (e) {}
      DCL.set('themePreset', '');
      closeModal(); toast('رجعت الافتراضي');
    };
  }, 60);
}


setTimeout(() => { try { const k = DCL.get('themePreset', ''); if (k) dcApplyTheme(DC_THEMES.find((t) => t.k === k)); } catch (e) {} }, 900);
function dcSnoozeList() { const a = DCL.get('snooze', []); return Array.isArray(a) ? a : []; }
function dcSnoozeAdd(hours, label, chatId) {
  const h = Number(hours) || 0;
  if (!(h > 0)) return false;
  const arr = dcSnoozeList();
  arr.unshift({ chatId: String(chatId || ''), label: String(label || ''), at: Date.now() + h * 3600000 });
  DCL.set('snooze', arr.slice(0, 20));
  return true;
}
function dcSnoozeDue() {
  const now = Date.now();
  const arr = dcSnoozeList();
  const due = arr.filter((x) => x && x.at && x.at <= now);
  if (due.length) DCL.set('snooze', arr.filter((x) => !(x && x.at && x.at <= now)));
  return due;
}
function openSnooze() {
  const arr = dcSnoozeList();
  const label = (activeChat && (activeChat.name || activeChat.peerName)) || 'المحادثة المفتوحة';
  const list = arr.length
    ? arr.map((x, i) => '<div style="' + DC_CARD + '"><div style="flex:1"><b>' + esc(x.label || 'محادثة') + '</b><br><span class="muted small">' + esc(new Date(x.at).toLocaleString('ar-EG')) + '</span></div><button type="button" data-sn-del="' + i + '" style="background:#3b1d24;color:#ffb4b4;border:0;border-radius:10px;padding:6px 10px;font:inherit">حذف</button></div>').join('')
    : '<p class="muted small">مفيش تذكيرات.</p>';
  openModal('تذكير بالمتابعة',
    '<p class="muted small">تذكير محلي: التطبيق ينبّهك لما تكون فاتحه. مش إشعار نظام.</p>' +
    '<div style="display:flex;gap:8px"><input id="sn-h" inputmode="numeric" placeholder="بعد كام ساعة" style="' + DC_IN + '"><button type="button" id="sn-add" style="' + DC_BTN + '">ذكّرني</button></div>' +
    '<div id="sn-list" style="margin-top:10px">' + list + '</div>', 'تمام', async () => closeModal());
  setTimeout(() => {
    const add = document.getElementById('sn-add');
    if (add) add.onclick = () => {
      const h = ((document.getElementById('sn-h') || {}).value || '').trim();
      if (!dcSnoozeAdd(h, label, (activeChat && activeChat.id) || '')) { toast('اكتب عدد ساعات أكبر من صفر'); return; }
      closeModal();
      toast('هفكّرك بعد ' + h + ' ساعة');
    };
    const box = document.getElementById('sn-list');
    if (box) box.onclick = (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-sn-del]') : null;
      if (!b) return;
      const a2 = dcSnoozeList();
      a2.splice(Number(b.getAttribute('data-sn-del')), 1);
      DCL.set('snooze', a2);
      closeModal();
      toast('اتشال');
    };
  }, 60);
}
function dcSnoozeTick() {
  try {
    const due = dcSnoozeDue();
    due.forEach((x) => toast('تذكير: ' + (x.label || 'محادثة')));
  } catch (e) {}
}
setTimeout(() => { dcSnoozeTick(); setInterval(dcSnoozeTick, 60000); }, 4000);


/* ---------- مقارنة نسختين من مستند ---------- */
/* مقارنة سطرية بسيطة (LCS): بتطلع الأسطر اللي اتشالت والأسطر اللي اتضافت،
   وبتفضل الأسطر المشتركة في مكانها عشان الفرق يبان في سياقه. */
function docDiffLines(a, b) {
  const A = String(a || '').split('\n');
  const B = String(b || '').split('\n');
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ k: '=', s: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ k: '-', s: A[i] }); i++; }
    else { out.push({ k: '+', s: B[j] }); j++; }
  }
  while (i < n) { out.push({ k: '-', s: A[i] }); i++; }
  while (j < m) { out.push({ k: '+', s: B[j] }); j++; }
  return out;
}
function docDiffStats(rows) {
  let add = 0, del = 0, same = 0;
  (rows || []).forEach((r) => { if (r.k === '+') add++; else if (r.k === '-') del++; else same++; });
  return { add, del, same, changed: add + del };
}
function openDocCompare() {
  openModal('مقارنة نسختين من مستند',
    '<label class="field"><span>النسخة القديمة</span><textarea id="dcmp-a" rows="6" placeholder="الصق النسخة الأولى هنا"></textarea></label>' +
    '<label class="field"><span>النسخة الجديدة</span><textarea id="dcmp-b" rows="6" placeholder="الصق النسخة التانية هنا"></textarea></label>' +
    '<button class="btn" id="dcmp-go" type="button">قارن</button>' +
    '<div id="dcmp-out" class="muted small" style="margin-top:10px"></div>',
    'تمام', async () => { closeModal(); });
  const go = document.getElementById('dcmp-go');
  if (!go) return;
  go.addEventListener('click', () => {
    const a = (document.getElementById('dcmp-a') || {}).value || '';
    const b = (document.getElementById('dcmp-b') || {}).value || '';
    const out = document.getElementById('dcmp-out');
    if (!out) return;
    if (!a.trim() && !b.trim()) { out.textContent = 'الصق النسختين الأول.'; return; }
    const rows = docDiffLines(a, b);
    const st = docDiffStats(rows);
    const head = st.changed ? ('اتضاف ' + st.add + ' سطر · اتشال ' + st.del + ' سطر · مشترك ' + st.same) : 'النسختين متطابقتين سطر بسطر';
    out.replaceChildren(el('div', null, head));
    const box = el('div', 'dcmp-box');
    box.setAttribute('dir', 'auto');
    rows.slice(0, 400).forEach((r) => {
      const row = el('div', 'dcmp-row dcmp-' + (r.k === '+' ? 'add' : r.k === '-' ? 'del' : 'same'));
      row.textContent = (r.k === '+' ? '+ ' : r.k === '-' ? '− ' : '  ') + r.s;
      box.appendChild(row);
    });
    if (rows.length > 400) box.appendChild(el('div', 'muted small', 'الفرق أطول من ٤٠٠ سطر — اللي فوق أول ٤٠٠ بس.'));
    out.appendChild(box);
  });
}

/* ---------- منع حفظ المحتوى ---------- */
/* مش حماية مطلقة (مفيش حاجة في المتصفح بتمنع سكرين شوت)، لكنها بتقفل الطرق
   العادية: تحديد النص، قائمة الضغط المطول، سحب الصورة، واختصار الطباعة. */
let noSaveWired = false;
function applyNoSave(on) {
  if (!noSaveWired) {
    noSaveWired = true;
    document.addEventListener('contextmenu', (ev) => {
      if (!ux.nosave) return;
      const t = ev.target;
      if (t && t.closest && t.closest('#messages, .msg, .voice-note, #story-viewer, .album-bubble')) ev.preventDefault();
    }, true);
    document.addEventListener('dragstart', (ev) => {
      if (!ux.nosave) return;
      const t = ev.target;
      if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || (t.closest && t.closest('#messages')))) ev.preventDefault();
    }, true);
    document.addEventListener('keydown', (ev) => {
      if (!ux.nosave) return;
      if (ev.key === 'PrintScreen' || (ev.ctrlKey && ev.shiftKey && (ev.key === 'S' || ev.key === 's')) || (ev.metaKey && ev.shiftKey && (ev.key === '4' || ev.key === '3'))) {
        try { toast('منع حفظ المحتوى مفعّل — المحتوى ده مش بيتحفظ'); } catch (e) {}
      }
    }, true);
    document.addEventListener('copy', (ev) => {
      if (!ux.nosave) return;
      const sel = window.getSelection ? window.getSelection() : null;
      const text = String(sel || '');
      if (!text) return;
      /* الشرط: التحديد نفسه جوه شاشة الرسايل — مش إن الشاشة موجودة في الصفحة،
         وإلا النسخ بيقفل في التطبيق كله. */
      const node = sel && sel.anchorNode;
      const host = node && (node.nodeType === 1 ? node : node.parentElement);
      const insideMsgs = !!(host && host.closest && host.closest('#messages'));
      if (insideMsgs) { ev.preventDefault(); try { toast('النسخ مقفول — «منع حفظ المحتوى» مفعّل'); } catch (e) {} }
    }, true);
  }
}

/* ---------- تنبيه استهلاك البيانات ---------- */
/* تقدير من أحجام الوسائط اللي التطبيق نزّلها فعلاً (نفس مصدر «استهلاك البيانات»)،
   متجمّع لكل محادثة ولكل يوم. التنبيه بيطلع مرة واحدة في اليوم لما يعدّي الحد. */
const USAGE_KEY = 'dchat.usage.v1';
function usageTodayKey(now) {
  const d = now ? new Date(now) : new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function usageLoad(now) {
  const day = usageTodayKey(now);
  let st = null;
  try { st = JSON.parse(localStorage.getItem(USAGE_KEY) || 'null'); } catch (e) { st = null; }
  if (!st || st.day !== day) st = { day, chats: {}, alerted: 0 };
  if (!st.chats) st.chats = {};
  return st;
}
function usageSave(st) { try { localStorage.setItem(USAGE_KEY, JSON.stringify(st)); } catch (e) {} }
function usageSetChat(st, chatId, bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  const prev = Number(st.chats[chatId] || 0);
  if (b > prev) { st.chats[chatId] = b; return true; }
  return false;
}
function usageTotalBytes(st) { return Object.keys(st.chats || {}).reduce((a, k) => a + (Number(st.chats[k]) || 0), 0); }
function usageTotalMb(st) { return Math.round((usageTotalBytes(st || usageLoad()) / 1048576) * 10) / 10; }
function usageLimitMb() { return Number(ux.dataAlert || 0); }
function usageCrossed(st, limitMb) {
  const lim = Number(limitMb) || 0;
  if (!lim) return false;
  if (usageTotalBytes(st) < lim * 1048576) return false;
  if (st.alerted) return false;
  st.alerted = 1;
  return true;
}
function usageScanChat(chatId, docs) {
  let bytes = 0;
  (docs || []).forEach((d) => {
    const x = (d && d.data) ? d.data() : (d || {});
    const f = x.file || null;
    bytes += Number((f && f.size) || 0);
    if (x.audio && x.audio.size) bytes += Number(x.audio.size);
    if (x.media && x.media.size) bytes += Number(x.media.size);
  });
  if (!bytes) return;
  const st = usageLoad();
  if (!usageSetChat(st, chatId, bytes)) return;
  usageSave(st);
  if (usageCrossed(st, usageLimitMb())) {
    usageSave(st);
    const mb = usageTotalMb(st);
    try { toast('تنبيه: استهلكت ' + mb + ' م.ب النهاردة (الحد ' + usageLimitMb() + ' م.ب)'); } catch (e) {}
    try { if (window.Notification && Notification.permission === 'granted') new Notification('D CHAT — استهلاك بيانات', { body: 'وصلت ' + mb + ' م.ب النهاردة' }); } catch (e) {}
  }
}
function openDataAlert() {
  const st = usageLoad();
  const opts = [0, 20, 50, 100, 250];
  const body = '<div class="prof-card"><div class="prof-row"><b>' + usageTotalMb(st) + ' م.ب</b><span>استهلاك النهاردة (تقديري)</span></div>' +
    '<div class="prof-row"><b>' + (usageLimitMb() ? (usageLimitMb() + ' م.ب') : 'مقفول') + '</b><span>حد التنبيه</span></div></div>' +
    '<p class="muted small">التنبيه بيطلع مرة واحدة في اليوم لما الاستهلاك يعدّي الحد. الأرقام تقديرية من أحجام الوسائط المنزّلة، مش عدّاد شبكة.</p>' +
    '<button class="btn" id="dua-cycle" type="button">غيّر الحد</button>';
  openModal('تنبيه استهلاك البيانات', body, 'تمام', async () => closeModal());
  const b = document.getElementById('dua-cycle');
  if (b) b.addEventListener('click', () => {
    const i = opts.indexOf(usageLimitMb());
    ux.dataAlert = opts[(i + 1) % opts.length] || 0;
    uxSave();
    toast(ux.dataAlert ? ('التنبيه عند ' + ux.dataAlert + ' م.ب') : 'التنبيه اتقفل');
    closeModal();
  });
}

/* ---------- نسخة كاملة لكل المحادثات (قراءة بس) ---------- */
/* صف واحد لكل رسالة: النص + نوعها + بيانات الملف/الصوت/الصورة لو موجودة.
   دالة مستقلة عشان تتفحص محليًا من غير شبكة. */
function exportMsgRow(id, m) {
  m = m || {};
  const row = {
    id: String(id || ''),
    from: m.from || '',
    type: m.type || 'text',
    text: String(m.text || ''),
    at: m.ts && m.ts.toMillis ? m.ts.toMillis() : 0,
  };
  if (m.file) row.file = { name: m.file.name || '', size: Number(m.file.size || 0), url: m.file.url || '' };
  if (m.audioId) row.voice = { audioId: m.audioId, secs: Number(m.secs || 0) };
  if (m.media && m.media.url) row.media = { url: m.media.url, type: m.media.type || '' };
  if (m.url) row.url = m.url;
  if (m.sticker) row.sticker = m.sticker;
  if (m.replyTo && m.replyTo.text) row.replyTo = String(m.replyTo.text).slice(0, 200);
  if (m.poll && m.poll.q) row.poll = { q: String(m.poll.q), opts: (m.poll.opts || []).slice(0, 12) };
  return row;
}
async function exportAllChats() {
  try {
    if (!me || !me.uid) { toast('سجّل الدخول الأول'); return; }
    const list = (allChats || []).slice();
    if (!list.length) { toast('مفيش محادثات تتصدّر'); return; }
    toast('بيجمع المحادثات…');
    const out = { app: 'D CHAT', kind: 'full-chats', exportedAt: new Date().toISOString(), uid: me.uid, chats: [] };
    let total = 0;
    for (const ch of list) {
      let msgs = [];
      try {
        const snap = await getDocs(query(collection(db, 'chats', ch.id, 'messages'), orderBy('ts', 'asc'), limit(400)));
        msgs = snap.docs.map((d) => exportMsgRow(d.id, d.data()));
      } catch (e) { msgs = []; }
      total += msgs.length;
      out.chats.push({ id: ch.id, name: ch.name || '', type: ch.type || 'direct', members: (ch.members || []).length, messages: msgs });
    }
    const txt = JSON.stringify(out, null, 1);
    const blob = new Blob([txt], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dchat-chats-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 5000);
    toast('اتنزّل: ' + out.chats.length + ' محادثة · ' + total + ' رسالة');
  } catch (e) { toast('التصدير ماحصلش'); }
}
/* متجر الخلفيات: نفس المنتقي بس بيتفتح من الإعدادات على آخر محادثة */
function openWallpaperStore() {
  let cid = (activeChat && activeChat.id) || '';
  if (!cid) { try { cid = localStorage.getItem('dchat.lastChat') || ''; } catch (e) { cid = ''; } }
  if (!cid) { toast('افتح محادثة الأول عشان تختار خلفيتها'); return; }
  openWallpaperPicker(cid);
}

/* ---------- حذف الحساب من التطبيق ---------- */
/* بيمسح اللي التطبيق مسموح له يمسحه: البروفايل، البيانات الخاصة، ورسايلك في المحادثات
   اللي انت عضو فيها. بعدها بيقفل حساب الدخول نفسه. أي حاجة القواعد ماسمحتش بمسحها
   بتتسجل في التقرير اللي بيظهر للمستخدم — مفيش «تم الحذف» كدبة. */
async function deleteMyAccountData(user) {
  const report = { profile: false, privates: 0, messages: 0, chats: 0, failed: 0 };
  /* القواعد مابتسمحش للمستخدم يمسح مستنده، فبنمسح الحقول نفسها (حذف ناعم):
     الاسم والصورة والبايو والرقم بيروحوا، والمستند بيفضل فاضي. */
  try {
    await setDoc(doc(db, 'users', user.uid), {
      name: 'حساب محذوف', bio: '', username: '', phone: '', photo: '', photoURL: '',
      deletedAt: serverTimestamp(), deleted: true, online: false,
    }, { merge: false });
    report.profile = true;
  } catch (e) { report.failed++; }
  try {
    const ps = await getDocs(collection(db, 'users', user.uid, 'private'));
    for (const d of ps.docs) {
      try { await deleteDoc(d.ref); report.privates++; } catch (e) { report.failed++; }
    }
  } catch (e) { report.failed++; }
  /* كل المحادثات من السيرفر، مش اللي متحمّل في القايمة: قايمة الجهاز فيها حد، والباقي بيتسحب
     بالاستعلام ده. */
  let myChats = (allChats || []);
  try {
    const q = query(collection(db, 'chats'), where('members', 'array-contains', user.uid));
    const snap = await getDocs(q);
    const fromServer = snap.docs.map((d) => ({ id: d.id }));
    const seen = new Set(fromServer.map((c) => c.id));
    myChats = fromServer.concat((allChats || []).filter((c) => c && !seen.has(c.id)));
  } catch (e) { report.failed++; }
  for (const ch of myChats) {
    try {
      /* كل المحادثات، وكل رسايلي فيها — بندور على دفعات لحد ما تخلص، مش أول ٢٠٠ بس */
      for (let round = 0; round < 25; round++) {
        const snap = await getDocs(query(collection(db, 'chats', ch.id, 'messages'), where('from', '==', user.uid), limit(200)));
        if (!snap.docs.length) break;
        for (const d of snap.docs) {
          try { await deleteDoc(d.ref); report.messages++; } catch (e) { report.failed++; }
        }
        if (snap.docs.length < 200) break;
      }
      report.chats++;
    } catch (e) { report.failed++; }
  }
  return report;
}
function openDeleteAccount() {
  const u = auth.currentUser;
  if (!u) { toast('سجّل الدخول الأول'); return; }
  openModal('حذف الحساب',
    '<p class="muted small">ده بيمسح حسابك وبياناتك: اسمك وصورتك ورقمك ورسايلك في محادثاتك، وبيقفل حساب الدخول. ' +
    'مش بنقدر نرجّعها بعد كده. ملاحظة: مستند البروفايل بيفضل موجود فاضي (من غير بيانات) لأن قواعد قاعدة البيانات مابتسمحش بمسحه.</p>' +
    '<label class="field"><span>كلمة السر (تأكيد)</span><input id="delacc-pass" type="password" autocomplete="current-password"></label>' +
    '<label class="field"><span>اكتب كلمة <b>حذف</b> للتأكيد</span><input id="delacc-word" type="text" autocomplete="off" placeholder="حذف"></label>',
    'احذف حسابي', async () => {
      const pass = ($('#delacc-pass') || {}).value || '';
      const word = (($('#delacc-word') || {}).value || '').trim();
      if (word !== 'حذف') { toast('اكتب كلمة «حذف» عشان نكمل'); return; }
      if (!pass) { toast('اكتب كلمة السر'); return; }
      const user = auth.currentUser;
      if (!user) return;
      try {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pass));
      } catch (e) {
        toast(e?.code === 'auth/wrong-password' || e?.code === 'auth/invalid-credential' ? 'كلمة السر مش صحيحة' : 'مقدرناش نتأكد من كلمة السر');
        return;
      }
      toast('بنمسح بياناتك…');
      const rep = await deleteMyAccountData(user);
      try { await deleteUser(user); } catch (e) {
        toast('اتمسحت بياناتك، بس حساب الدخول محتاج تسجيل دخول جديد عشان يتمسح — سجّل خروج ودخول وجرب تاني');
        return;
      }
      /* الحساب المحذوف بس: مفاتيحه هو، ومكانه في قايمة حسابات الجهاز، مش بيانات أي حساب تاني. */
      const gone = [];
      try {
        const uid = user.uid;
        const kill = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.indexOf(uid) >= 0) kill.push(k);
        }
        kill.forEach((k) => { try { localStorage.removeItem(k); gone.push(k); } catch (e) {} });
        const rest = readAccounts().filter((a) => a.uid !== uid);
        writeAccounts(rest);
        if (rest.length && localStorage.getItem(ACTIVE_SLOT_KEY) === accountSlotName(uid)) {
          try { localStorage.setItem(ACTIVE_SLOT_KEY, rest[0].slot); } catch (e) {}
        }
        gone.push('dcAccounts');
      } catch (e) {}
      openModal('اتمسح الحساب',
        '<div class="prof-card">' +
        '<div class="prof-row"><b>' + rep.chats + '</b><span>محادثة اتفحصت</span></div>' +
        '<div class="prof-row"><b>' + rep.messages + '</b><span>رسالة اتمسحت</span></div>' +
        '<div class="prof-row"><b>' + rep.privates + '</b><span>مستند خاص اتمسح</span></div>' +
        '<div class="prof-row"><b>' + rep.failed + '</b><span>عملية فشلت</span></div>' +
        '<div class="prof-row"><b>' + gone.length + '</b><span>مفتاح محلي اتمسح</span></div>' +
        '</div><p class="muted small">مفاتيح الحسابات التانية على الجهاز زي ما هي.</p>',
        'تمام', () => { closeModal(); try { location.reload(); } catch (e) {} });
    });
  $('#modal').dataset.surface = 'delete-account';
}

/* ---------- استقبال رد الإشعار من الـservice worker ---------- */
try {
  if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = (ev && ev.data) || {};
      if (d.type === 'dchat-open' && d.chatId) { try { void openChatFromLink(d.chatId); } catch (e) {} return; }
      if (d.type !== 'dchat-reply' || !d.chatId || !String(d.text || '').trim()) return;
      handleNotificationReply(d.chatId, String(d.text));
    });
  }
} catch (e) {}
/* الرد بيتبع نفس مسار الإرسال العادي: لو النت قطع بيتسجل في الطابور زي أي رسالة */
async function handleNotificationReply(chatId, text) {
  try {
    let chat = (allChats || []).find((c) => c.id === chatId);
    if (!chat) {
      /* القايمة بتحمّل أول ١٠٠ محادثة — الرد من إشعار محادثة قديمة كان بيضيع */
      try {
        const _s = await getDoc(doc(db, 'chats', chatId));
        if (_s.exists()) chat = Object.assign({ id: chatId }, _s.data() || {});
      } catch (e) {}
    }
    if (!chat) { toast('المحادثة مش موجودة'); return; }
    /* allChats مافيهاش peerUid — الطرف التاني هو العضو اللي مش أنا */
    const peerUid = ((chat.members || []).find((u) => u !== me.uid)) || chat.peerUid || '';
    if (!peerUid) { toast('المحادثة مش موجودة'); return; }
    const clientId = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)));
    const payload = { from: me.uid, text: String(text).slice(0, 4000), ts: serverTimestamp(), type: 'text' };
    const ref = doc(db, 'chats', chatId, 'messages', clientId);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await outboxAddLocked({ localId: clientId, clientId, chatId, peerUid, text: payload.text, silent: false, mentions: [], replyTo: null });
      toast('الرد اتسجل في الطابور');
      return;
    }
    await setDoc(ref, payload);
    armMsgAck(chatId, clientId, null);
    try { await touchChat(chatId, peerUid, { lastMessage: String(payload.text).slice(0, 80), unread: { [peerUid]: increment(1) } }); } catch (e) {}
    toast('اتبعث الرد من الإشعار');
  } catch (e) { toast('الرد مابعتش'); }
}
/* إشعار من الـservice worker لو مدعوم، وإلا الإشعار العادي */
async function notifyViaSw(title, body, data) {
  try {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || !reg.showNotification) return false;
    await reg.showNotification(title, {
      body, tag: (data && data.tag) || 'dchat', data: data || {},
      actions: [{ action: 'reply', type: 'text', placeholder: 'اكتب رد' }, { action: 'open', title: 'افتح' }],
    });
    return true;
  } catch (e) { return false; }
}
window.__notifyViaSw = notifyViaSw;

/* ---------- روابط المكالمة ---------- */
function callLinkFor(chatId) {
  if (!chatId) return '';
  return location.origin + '/?call=' + encodeURIComponent(chatId);
}
function openCallLinkSheet(chatId) {
  let id = chatId || (activeChat && activeChat.id) || '';
  if (!id) { try { id = localStorage.getItem('dchat.lastChat') || ''; } catch (e) { id = ''; } }
  if (!id) { toast('افتح محادثة الأول'); return; }
  const link = callLinkFor(id);
  openModal('رابط مكالمة',
    '<p class="muted small">ابعت الرابط ده لأي حد في المحادثة؛ لما يفتحه التطبيق بيفتح المحادثة ويبدأ مكالمة صوتية.</p>' +
    '<label class="field"><span>الرابط</span><input id="call-link-out" type="text" readonly value="' + esc(link) + '" dir="ltr"></label>' +
    '<button class="btn ghost" id="call-link-copy" type="button">انسخ الرابط</button>',
    'تمام', async () => closeModal());
  const b = document.getElementById('call-link-copy');
  if (b) b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); toast('الرابط اتنسخ'); }
    catch (e) { try { document.getElementById('call-link-out').select(); document.execCommand('copy'); toast('الرابط اتنسخ'); } catch (e2) { toast('انسخه من الخانة'); } }
  });
}
window.__openCallLinkSheet = openCallLinkSheet;
/* فتح رابط مكالمة: بيفتح المحادثة ويبدأ مكالمة صوتية، وبعدها بينضف الرابط من العنوان */
async function handleCallLink() {
  let cid = '';
  try { cid = new URLSearchParams(location.search).get('call') || ''; } catch (e) { return; }
  if (!cid || !me?.uid) return;
  let opened = false;
  try { opened = await openChatById(cid); } catch (e) {}
  try {
    const url = new URL(location.href);
    if (url.searchParams.get('call') === cid) { url.searchParams.delete('call'); history.replaceState(null, '', url); }
  } catch (e) {}
  /* مكالمة في محادثة مش مفتوحة = مكالمة في المكان الغلط — فبنوقف هنا */
  if (!opened) return toast('المحادثة مش موجودة');
  try { await startCall('audio'); } catch (e) { toast('المكالمة مابدأتش'); }
}

/* وقف الاشتراكات وانت بره التطبيق: مفيش قراءات على الفاضي، وبترجع لما ترجع */
let bgPaused = false;
document.addEventListener('visibilitychange', () => {
  try {
    if (document.visibilityState === 'hidden') {
      if (bgPaused) return;
      bgPaused = true;
      try { if (chatsUnsub) { chatsUnsub(); chatsUnsub = null; } } catch (e) {}
      try { if (storiesUnsub) { storiesUnsub(); storiesUnsub = null; } } catch (e) {}
      return;
    }
    if (!bgPaused) return;
    bgPaused = false;
    if (me && me.uid) { try { watchChats(); } catch (e) {} }
    if (storiesLoaded) { try { watchStories(); } catch (e) {} }
  } catch (e) {}
});

/* ---------- نقل المحادثات بين الأجهزة (استيراد نسخة) ---------- */
/* بيقرا الملف اللي «نسخة كاملة لكل المحادثات» بيعمله، ويرجّع الرسايل في محادثة واحدة
   باسم «نسخة مستوردة» على الجهاز الجديد. الرسايل بتتكتب باسمك انت (القواعد مابتسمحش
   نكتب باسم حد تاني)، وكل رسالة فيها الحقول الأصلية: النوع، الوقت، ومن مين. */
function importSummary(data) {
  if (!data || data.kind !== 'full-chats' || !Array.isArray(data.chats)) return null;
  let msgs = 0, chats = 0;
  for (const c of data.chats) {
    const list = Array.isArray(c.messages) ? c.messages : [];
    if (list.length) { chats++; msgs += list.length; }
  }
  return { chats, msgs, exportedAt: data.exportedAt || '' };
}
async function importChatsData(data, onProgress) {
  const sum = importSummary(data);
  if (!sum) throw new Error('الملف مش نسخة محادثات');
  const rows = [];
  for (const c of data.chats) {
    for (const m of (c.messages || [])) rows.push({ chat: c, m });
  }
  if (!rows.length) return { written: 0, skipped: 0, chatId: '' };
  const chatId = 'imported_' + (me.uid || 'me') + '_' + Date.now().toString(36);
  await setDoc(doc(db, 'chats', chatId), {
    members: [me.uid], type: 'group', name: 'نسخة مستوردة', createdBy: me.uid, admins: [me.uid],
    createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: 'نسخة مستوردة (' + rows.length + ' رسالة)',
  }, { merge: true });
  let written = 0, skipped = 0;
  for (const { chat, m } of rows) {
    try {
      const ref = doc(collection(db, 'chats', chatId, 'messages'));
      await setDoc(ref, {
        from: me.uid, type: m.type || 'text', text: String(m.text || ''),
        ts: m.at ? new Date(Number(m.at)) : serverTimestamp(),
        importedFrom: { chat: String(chat.id || ''), chatName: String(chat.name || ''), sender: String(m.from || ''), id: String(m.id || '') },
      });
      written++;
    } catch (e) { skipped++; }
    if (onProgress && written % 10 === 0) { try { onProgress(written, rows.length); } catch (e) {} }
  }
  try { await touchChat(chatId, '', { lastMessage: 'نسخة مستوردة (' + written + ' رسالة)' }); } catch (e) {}
  return { written, skipped, chatId };
}
function openImportChats() {
  openModal('استيراد نسخة محادثات',
    '<p class="muted small">اختار ملف «نسخة كاملة لكل المحادثات» اللي نزّلته من الجهاز التاني. الرسايل هتتجمع في محادثة واحدة اسمها «نسخة مستوردة».</p>' +
    '<label class="field"><span>الملف</span><input id="imp-file" type="file" accept="application/json,.json"></label>' +
    '<div id="imp-out" class="muted small"></div>',
    'تمام', async () => closeModal());
  const inp = document.getElementById('imp-file');
  if (!inp) return;
  inp.addEventListener('change', async () => {
    const out = document.getElementById('imp-out');
    const f = inp.files && inp.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const sum = importSummary(data);
      if (!sum) { if (out) out.textContent = 'الملف مش نسخة محادثات صالحة.'; return; }
      if (out) out.textContent = 'بنستورد ' + sum.msgs + ' رسالة من ' + sum.chats + ' محادثة…';
      const res = await importChatsData(data, (n, t) => { if (out) out.textContent = 'اتكتب ' + n + ' من ' + t + '…'; });
      if (out) out.textContent = 'خلص: ' + res.written + ' رسالة' + (res.skipped ? (' · ' + res.skipped + ' فشلت') : '');
      toast('النسخة اتستوردت: ' + res.written + ' رسالة');
      try { await watchChats(); } catch (e) {}
    } catch (e) { if (out) out.textContent = 'مقدرناش نقرا الملف: ' + String(e.message || e).slice(0, 80); }
  });
}

/* ---------- بوابة الهوكات: الهوكات اللي بتكتب ----------
   الهوكات اللي بتغيّر بيانات أو إعدادات (بتكتب على الحساب أو على الجهاز) مابتشتغلش للمستخدم العادي:
   بترجّع 'QA_ONLY' إلا لو الصفحة اتفتحت بـ?qa=1 أو localStorage.dcQA='1'.
   هوكات القراءة سايبينها زي ما هي — القياس محتاجها. */
const DC_QA_WRITE_HOOKS = ['__dcAdminEvent', '__dcAdminLogAdd', '__dcBackupRestore', '__dcBroadcast', '__dcChatPerms', '__dcCheckEvents', '__dcCheckReminder', '__dcExpireLiveLoc', '__dcMsgAct', '__dcOpenNearby', '__handleInviteLink', '__loadHiddenUids', '__markVoiceHeard', '__openContactPicker', '__openInviteLink', '__openRemindersList', '__openSignature', '__openWallpaperPicker', '__refreshSettings', '__sendLocation', '__setUiPref', '__shareTargetPicker', '__showLock', '__sweepExpiredLiveLoc', '__tgSelfChat'];
try {
  if (!dcQaOn()) {
    DC_QA_WRITE_HOOKS.forEach((n) => {
      try { if (typeof window[n] === 'function') window[n] = () => 'QA_ONLY'; } catch (e) {}
    });
  }
} catch (e) {}
window.__dcQaWriteHooks = () => DC_QA_WRITE_HOOKS.slice();
