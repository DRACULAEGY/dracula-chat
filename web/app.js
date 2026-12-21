import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signInWithPopup, GoogleAuthProvider, signInWithCredential, signOut,
  linkWithPopup, reauthenticateWithPopup,
  updateProfile, EmailAuthProvider, linkWithCredential, fetchSignInMethodsForEmail
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, collection, query, where, onSnapshot,
  addDoc, orderBy, limit, serverTimestamp, getDocs, deleteDoc, arrayUnion, arrayRemove, increment, FieldPath
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import {
  getStorage, ref as storageRef, uploadBytes, getDownloadURL
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';

/* ------------------------------------------------------------------ config */
const firebaseConfig = {
  apiKey: "AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY",
  authDomain: "dracula-chat.firebaseapp.com",
  projectId: "dracula-chat",
  storageBucket: "dracula-chat.firebasestorage.app",
  messagingSenderId: "454402247171",
  appId: "1:454402247171:web:3564cc5405444f56545c36"
};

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
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
auth.languageCode = 'ar';

/* ------------------------------------------------------------------ helpers */
const $ = (s) => document.querySelector(s);
const chatMembers = (peerUid) => (peerUid === me.uid ? [me.uid] : [me.uid, peerUid].sort());
const groupMembers = (ids) => Array.from(new Set([me.uid].concat(ids || []))).sort();
/* The chat document is only bookkeeping: its members, its last line, the unread badge.
   A message that is already written must never be reported as failed because this part broke. */
const touchChat = async (id, peerUid, patch) => {
  try {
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
    await setDoc(doc(db, 'chats', id), { members: chatMembers(peerUid), lastAt: serverTimestamp(), lastFrom: me.uid, ...patch }, { merge: true });
    return true;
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
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
const TOP_LEVEL = ['#screen-home', '#screen-groups', '#screen-contacts', '#screen-settings', '#screen-profile'];
function show(screen) {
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
  if (same) return 'النهاردة';
  const y = new Date(today.getTime() - 864e5);
  if (d.toDateString() === y.toDateString()) return 'امبارح';
  return d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' });
}
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();

/* ------------------------------------------------------------------ state */
let me = null;             // firebase user
let myProfile = null;      // users/{uid} — public profile + the private settings merged for the UI
let myPrivate = null;      // users/{uid}/private/me — the owner's own fields (token, settings)
const PRIVATE_KEYS = ['hiddenMsgs', 'pushToken', 'pushTokenAt', 'pushDiag', 'allowFrom', 'searchVisibility', 'readReceipts', 'starred', 'seenStories', 'callLog', 'autoReply', 'allowedUids', 'autoArchive'];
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
async function loadPrivate(uid) {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'me'));
    myPrivate = snap.exists() ? snap.data() : {};
  } catch (e) { myPrivate = {}; }
  myProfile = Object.assign({}, myProfile || {}, myPrivate || {});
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
let lastPeerState = '';
let peerReads = 0;        // peer's last-read timestamp (ms)
let typingSentAt = 0;
let typingTimer = null;
let replyTo = null;          // {id, text, from, quote}
let chatSearch = '';         // in-chat search text
let archivedView = false;
let starredIds = new Set();  // message ids this user starred
let hiddenMsgs = new Set();  // messages removed for me only
let recorder = null, recChunks = [], recStart = 0, recSpokenMs = 0;
let dataSaver = (() => { try { return localStorage.getItem('dataSaver') === '1'; } catch (e) { return false; } })();     // {id, peerUid, peer}
let messagesUnsub = null;
let peerUnsub = null;
let allChats = [];
const profileCache = new Map();

async function loadProfile(uid) {
  if (profileCache.has(uid)) return profileCache.get(uid);
  const snap = await getDoc(doc(db, 'users', uid));
  const p = snap.exists() ? snap.data() : { name: 'مستخدم', phone: '' };
  profileCache.set(uid, p);
  return p;
}

/* ------------------------------------------------------------------ auth UI */
let authMode = 'signin';
document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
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
      await signInWithEmailAndPassword(auth, phoneEmail(phone), pass);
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
    if ($('#priv-visibility')) $('#priv-visibility').value = d.searchVisibility || 'all';
    if ($('#priv-allow')) $('#priv-allow').value = d.allowFrom || 'all';
    if ($('#prof-receipts')) $('#prof-receipts').checked = d.readReceipts !== false;
    if ($('#prof-autoreply')) $('#prof-autoreply').checked = !!(d.autoReply && d.autoReply.on);
    if ($('#auto-archive')) $('#auto-archive').value = String((d.autoArchive && d.autoArchive.days) || 0);
    const up = d.uiPrefs || uiPrefs || {};
    if ($('#ui-skin')) $('#ui-skin').value = up.skin || 'telegram';
    if ($('#ui-theme')) $('#ui-theme').value = up.theme || 'dark';
    if ($('#ui-accent')) $('#ui-accent').value = up.accent || '#5288c1';
    if ($('#ui-fs')) $('#ui-fs').value = String(Number(up.fontSize || 15));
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

/* ------------------------------------------------------------------ auth state */
onAuthStateChanged(auth, async (user) => {
  me = user;
  if (myProfileUnsub) { myProfileUnsub(); myProfileUnsub = null; }
  if (!user) {
    show('#screen-auth');
    if (chatsUnsub) { chatsUnsub(); chatsUnsub = null; }
    return;
  }
  loadPrivate(user.uid);
  myProfileUnsub = onSnapshot(doc(db, 'users', user.uid), (snap) => {
    myProfile = Object.assign({}, snap.exists() ? snap.data() : {}, myPrivate || {});
    refreshSettingsControls();
    starredIds = new Set(((myProfile.starred) || []).map((s) => s.id));
    hiddenMsgs = new Set((myProfile.hiddenMsgs || []).filter(Boolean));
    renderMe();
    renderStories();
  });
  let permsDone = '1';
  try { permsDone = localStorage.getItem('permsDone') || ''; } catch (e) {}
  if (permsDone === '1') show('#screen-home'); else openPermissionScreen();
  if (window.__fcmToken) window.__setPushToken(window.__fcmToken);
  watchChats();
  watchStories();
  initCalls();
});

function renderMe() {
  const img = $('#me-avatar');
  if (myProfile?.photoURL) { img.src = myProfile.photoURL; } else { img.removeAttribute('src'); }
  $('#me-initial').textContent = initial(myProfile?.name);
}

/* ------------------------------------------------------------------ home list */
function watchChats() {
  if (chatsUnsub) chatsUnsub();
  const q = query(collection(db, 'chats'), where('members', 'array-contains', me.uid));
  chatsUnsub = onSnapshot(q, (snap) => {
    chatsLoaded = true;
    allChats = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    maybeAutoReply(allChats);
    allChats.sort((a, b) => {
      const pa = (a.pinned || {})[me.uid] ? 1 : 0, pb = (b.pinned || {})[me.uid] ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return (b.lastAt?.seconds || 0) - (a.lastAt?.seconds || 0);
    });
    renderChats();
  }, (err) => { console.error(err); toast('مش قادر يجيب المحادثات'); });
}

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
async function renderChats() {
  const box = $('#chat-list');
  if (!box) return;
  // Build the rows off-screen and swap them in at the end. Clearing first and then awaiting a
  // profile read for every row is what left the list empty for seconds after sign-in.
  const frag = document.createDocumentFragment();
  const filter = ((($('#search-input') || {}).value) || '').trim();
  let shown = 0;
  for (const c of allChats) {
   try {
    const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
    const isGroup = c.type === 'group';
    const peerUid = isGroup ? null : (solo ? me.uid : (c.members || []).find((u) => u !== me.uid));
    if (!peerUid && !isGroup) continue;
    const _autoDays = (myProfile && myProfile.autoArchive && Number(myProfile.autoArchive.days)) || 0;
    const _lastMs = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
    const _stale = _autoDays > 0 && _lastMs > 0 && (Date.now() - _lastMs) > _autoDays * 86400000;
    const _unread = (c.unread || {})[me.uid] || 0;
    const _manualAt = Number((c.archivedManual || {})[me.uid] || 0);
    const _inArchive = !!(c.archived || {})[me.uid] || (_stale && _unread === 0 && !(c.pinned || {})[me.uid] && _manualAt <= _lastMs);
    if (_inArchive !== archivedView) continue;
    if (!archivedView && (c.type === 'group' || (c.members || []).length > 2)) continue;   // groups have their own block
    if (shellUnreadOnly && !((c.unread || {})[me.uid] || 0)) continue;
    if (chatTagFilter !== 'all' && ((c.tag || {})[me.uid] || '') !== chatTagFilter) continue;
    const p = isGroup ? { name: c.name || 'جروب', photoURL: c.photo || '' } : await loadProfile(peerUid);
    const label = isGroup ? (c.name || 'جروب') : solo ? 'رسالة لنفسك' : (c.title || p.name || prettyPhone(p.phone));
    if (filter && !label.includes(filter) && !(c.lastMessage || '').includes(filter)) continue;
    shown++;
    const row = el('div', 'row');
    const pic = el('div', 'pic');
    if (p.photoURL) { const i = el('img'); i.src = p.photoURL; pic.appendChild(i); } else pic.textContent = initial(label);
    const body = el('div', 'body');
    const nameLine = el('div', 'name');
    nameLine.appendChild(el('b', null, label));
    if ((c.muted || {})[me.uid]) nameLine.appendChild(el('span', 'muted-ico', ' 🔇'));
    if ((c.pinned || {})[me.uid]) nameLine.appendChild(el('span', 'muted-ico', ' 📌'));
    nameLine.appendChild(el('span', null, c.lastAt ? fmtTime(c.lastAt) : ''));
    const unread = (c.unread || {})[me.uid] || 0;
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
    row.addEventListener('click', () => openChat(c.id, peerUid, label, isGroup ? { isGroup: true, members: c.members || [], photo: c.photo || '' } : null));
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
  // "no conversations" must never be shown while the list is still loading — that reads as a broken app
  $('#empty-home').hidden = shown > 0 || !chatsLoaded;
}
/* ------------------------------------------------------------------ stories (24h) */
let stories = [];
let storiesUnsub = null;

function watchStories() {
  if (storiesUnsub) storiesUnsub();
  const q = query(collection(db, 'stories'), orderBy('at', 'desc'), limit(60));
  storiesUnsub = onSnapshot(q, (snap) => {
    const now = Date.now();
    stories = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => !s.expiresAt || s.expiresAt > now);   // anything older than 24h is gone
    renderStories();
  }, () => {});
}

function renderStories() {
  const strip = $('#story-strip');
  if (!strip) return;
  strip.innerHTML = '';
  const seen = new Set((myProfile && myProfile.seenStories) || []);
  // one bubble per author, newest first
  const byAuthor = new Map();
  for (const s of stories) {
    if (s.from === me.uid) continue;
    if (!byAuthor.has(s.from)) byAuthor.set(s.from, []);
    byAuthor.get(s.from).push(s);
  }
  const mine = stories.filter((s) => s.from === me.uid);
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

async function addStory() {
  openModal('ستوري جديدة', `
    <label class="field"><span>نص الستوري (بتختفي بعد 24 ساعة)</span><input id="story-text" placeholder="اكتب حاجة"></label>
    <button class="btn ghost" id="story-photo" type="button">أو صورة من درايف</button>
    <input id="story-file" type="file" accept="image/*" hidden>
  `, 'انشر', async () => {
    const text = $('#story-text').value.trim();
    if (!text) return toast('اكتب حاجة');
    await postStory({ kind: 'text', text });
    closeModal();
  });
  $('#story-photo').addEventListener('click', () => $('#story-file').click());
  $('#story-file').addEventListener('change', async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    toast('بنرفع الصورة على درايف…');
    try {
      const token = await driveConnect();
      const up = await driveUpload(f, token);
      await postStory({ kind: 'photo', text: up.name || f.name, drive: { id: up.id, name: up.name || f.name, mime: up.mimeType || f.type, size: Number(up.size || f.size) } });
      closeModal();
    } catch (e) { toast('الصورة مابعتتش'); }
  });
}

async function postStory(data) {
  const now = Date.now();
  await addDoc(collection(db, 'stories'), {
    from: me.uid, at: now, expiresAt: now + 24 * 60 * 60 * 1000, ...data,
  });
  toast('الستوري اتنشرت');
}

function openStoryViewer(list, idx) {
  const s = list[idx];
  if (!s) return;
  const body = s.kind === 'photo' && s.drive
    ? `<p class="muted small">صورة على درايف: ${esc(s.text || '')}</p><button class="btn ghost" id="story-open" type="button">افتح الصورة</button>`
    : `<p class="story-text">${esc(s.text || '')}</p>`;
  openModal('ستوري', `${body}<p class="muted small">بتختفي بعد ٢٤ ساعة من النشر</p>`, 'تمام', async () => { closeModal(); });
  if ($('#story-open')) {
    $('#story-open').addEventListener('click', async () => {
      try {
        const token = await driveConnect();
        const r = await fetch(`https://www.googleapis.com/drive/v3/files/${s.drive.id}?alt=media`, { headers: { Authorization: 'Bearer ' + token } });
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
      } catch (e) { toast('مش قادر أفتح الصورة'); }
    });
  }
  // mark seen so the ring goes away
  const seen = Array.from(new Set([...((myProfile && myProfile.seenStories) || []), s.id])).slice(-200);
  setDoc(doc(db, 'users', me.uid), { seenStories: seen }, { merge: true }).catch(() => {});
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
        const uid = snap.exists() ? String(snap.data().uid || '') : '';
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
        const id = [me.uid, uid].sort().join('_');
        rememberContact(ph);
        await setDoc(doc(db, 'chats', id), { members: [me.uid, uid].sort(), createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
        openChat(id, uid, c.name || prettyPhone(ph));
      } else {
        openModal('مش على D CHAT', `<p class="muted small">${esc(String(c.name || ''))} — ${prettyPhone(ph)} مش مسجل في التطبيق. عايز تدعوه؟</p>`, 'ابعت دعوة', async () => {
          closeModal();
          await setDoc(doc(db, 'users', me.uid), { invites: arrayUnion({ phone: ph, name: c.name || '', at: Date.now() }) }, { merge: true });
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
  show('#screen-contacts');
  // the tab renderer owns the list: directory first, then the phone's own address book
  if (typeof window.__tgRenderContacts === 'function') { window.__tgRenderContacts(); return; }
  const state = $('#contacts-state');
  if (state) state.hidden = true;
}
$('#contacts-back').addEventListener('click', () => show('#screen-home'));

$('#search-input').addEventListener('input', renderChats);

$('#me-btn').addEventListener('click', () => openProfileModal());
$('#contacts-btn').addEventListener('click', showContacts);

$('#new-chat-btn').addEventListener('click', () => {
  openModal('محادثة جديدة', `
    <label class="field"><span>رقم الموبايل</span>
      <input id="new-phone" type="tel" inputmode="tel" placeholder="01xxxxxxxxx"></label>
    <button class="btn ghost" id="self-chat" type="button" style="margin-top:10px">رسالة لنفسك — ملاحظات وروابط</button>
  `, 'ابدأ', async () => {
    const raw = $('#new-phone').value;
    const phone = normPhone(raw);
    if (phone.length < 10) return toast('رقم مش صح');
    const snap = await getDoc(doc(db, 'phones', phone));
    if (!snap.exists()) return toast('مفيش حد مسجل بالرقم ده');
    const peerUid = snap.data().uid;
    if (peerUid === me.uid) return toast('ده رقمك انت');
    const chatId = chatMembers(peerUid).join('_');
    await setDoc(doc(db, 'chats', chatId), {
      members: chatMembers(peerUid), createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '',
    }, { merge: true });
    closeModal();
    const p = await loadProfile(peerUid);
    openChat(chatId, peerUid, p.name || prettyPhone(p.phone));
  });
  const selfBtn = $('#self-chat');
  if (selfBtn) selfBtn.addEventListener('click', async () => {
    closeModal();
    await setDoc(doc(db, 'chats', me.uid), { members: [me.uid], createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
    openChat(me.uid, me.uid, 'رسالة لنفسك');
  });
});

/* ------------------------------------------------------------------ profile */
async function openProfileModal() {
  if (!myProfile || !myProfile.name) {
    try {
      const snap = await getDoc(doc(db, 'users', me.uid));
      if (snap.exists()) myProfile = { ...(myProfile || {}), ...snap.data() };
    } catch (e) { console.warn('profile load failed', String(e)); }
  }
  const p = myProfile || {};
  const hasLockBridge = !!(window.NativeLock && window.NativeLock.getLockDelay);
  refreshSettingsControls();
  openModal('حسابي', `
    <div class="profile-edit">
      <div class="avatar-pick" id="avatar-pick">
        ${p.photoURL ? `<img id="avatar-preview" src="${p.photoURL}">` : `<div id="avatar-preview" class="pic big">${initial(p.name || p.phone || 'م')}</div>`}
        <button class="btn ghost small-btn" id="pick-photo" type="button">من الملفات</button>
        <button class="btn ghost small-btn" id="pick-camera" type="button">كاميرا</button>
        <input id="photo-input" type="file" accept="image/*" hidden>
        <input id="photo-camera" type="file" accept="image/*" capture="user" hidden>
      </div>
      <label class="field"><span>الاسم</span><input id="prof-name" value="${(p.name || '').replace(/"/g, '&quot;')}"></label>
      <label class="field"><span>رقم الموبايل</span><input id="prof-phone" value="${prettyPhone(p.phone || '')}" inputmode="tel"></label>
      <div class="field" id="push-status">
        <span>الإشعارات</span>
        <p class="muted small" id="push-status-text">بنتأكد…</p>
        <button class="btn" id="push-enable" type="button" hidden>فعّل</button>
        <button class="btn ghost" id="push-test" type="button">جرّب الإشعار</button>
      </div>
      <label class="field"><span>ظهوري في البحث</span>
        <select id="priv-visibility">
          <option value="all">الكل</option>
          <option value="chats">اللي كلّمتهم أنا</option>
          <option value="none">محدش</option>
        </select></label>
      <label class="field"><span>مين يقدر يبعتلي ويتصل بيا</span>
        <select id="priv-allow">
          <option value="all">الكل</option>
          <option value="chats">اللي كلّمتهم أنا</option>
          <option value="none">محدش</option>
        </select></label>
      <label class="field"><span>بيقفل التطبيق بكلمة السر بعد</span>
        <select id="lock-delay">
          <option value="0">فورًا — أول ما أخرج</option>
          <option value="60000">دقيقة</option>
          <option value="300000">5 دقايق</option>
          <option value="900000">15 دقيقة</option>
          <option value="1800000">30 دقيقة</option>
          <option value="-1">مبيقفلش لوحده</option>
        </select></label>
      <p class="muted small">«فورًا» يعني أول ما تخرج من التطبيق يطلب منك الرقم السري تاني.</p>
      <label class="field"><span>أرشفة تلقائية للمحادثات اللي ساكتة</span>
        <select id="auto-archive">
          <option value="0">مقفولة</option>
          <option value="7">بعد 7 أيام</option>
          <option value="30">بعد 30 يوم</option>
          <option value="90">بعد 3 شهور</option>
        </select></label>
      <p class="muted small">المحادثة اللي مفيش فيها كلام جديد بتتحول للأرشيف لوحدها. أول ما يجيلها رسالة بترجع للقايمة. مفيش حاجة بتتمسح.</p>
      <label class="toggle-row"><input type="checkbox" id="prof-data-saver" ${dataSaver ? 'checked' : ''}> <span>توفير البيانات — جودة أقل وبيوفر في النت</span></label>
      <label class="toggle-row"><input type="checkbox" id="prof-receipts" ${(p.readReceipts !== false) ? 'checked' : ''}> <span>علامة القراءة (✓✓) — اقفلها لو مش عايزه يشوف إنك قريت</span></label>
      <div class="sheet-label" style="margin-top:14px">الشكل</div>
      <label class="field"><span>الستايل</span><select id="ui-skin"><option value="telegram">تيليجرام</option><option value="whatsapp">واتساب</option></select></label>
      <label class="field"><span>الوضع</span><select id="ui-theme"><option value="dark">ليلي</option><option value="light">نهاري</option><option value="system">حسب النظام</option></select></label>
      <label class="field"><span>اللون</span><input id="ui-accent" type="color" style="width:64px;height:36px;padding:2px"></label>
      <label class="field"><span>حجم الخط</span><input id="ui-fs" type="range" min="13" max="20" step="1"></label>
      <label class="toggle-row"><input type="checkbox" id="prof-autoreply" ${((p.autoReply || {}).on) ? 'checked' : ''}> <span>رد آلي لما أكون مش فاضي</span></label>
      <label class="field"><span>نص الرد الآلي</span>
        <input id="prof-autoreply-text" value="${((p.autoReply || {}).text || 'مشغول دلوقتي، هرد عليك أول ما أفضى').replace(/"/g, '&quot;')}"></label>
      <p class="muted small">الرد الآلي بيتبعت تلقائيًا من حسابك مرة كل ساعة لكل محادثة، والتطبيق مفتوح بس. مقفول افتراضيًا.</p>
      <p class="muted small">${auth.currentUser?.email || ''}</p>
      <button class="btn ghost" id="signout-btn" type="button" style="margin-top:10px">تسجيل الخروج</button>
    </div>
  `, 'حفظ', async () => {
    if (window.NativeLock && window.NativeLock.setLockDelay) {
      window.NativeLock.setLockDelay(Number($('#lock-delay').value));
    }
    const name = $('#prof-name').value.trim();
    const phone = normPhone($('#prof-phone').value);
    if (name.length < 2) return toast('اكتب اسمك');
    dataSaver = $('#prof-data-saver').checked;
    try { localStorage.setItem('dataSaver', dataSaver ? '1' : '0'); } catch (e) {}
    if (pc) tuneSenders(pc, call && call.kind);
    try {
    await saveProfile(me.uid, {
      name, phone,
      readReceipts: $('#prof-receipts').checked,
      searchVisibility: $('#priv-visibility').value,
      allowFrom: $('#priv-allow').value,
      autoReply: { on: $('#prof-autoreply').checked, text: ($('#prof-autoreply-text').value || '').trim().slice(0, 300) },
      autoArchive: { days: Number(($('#auto-archive') || {}).value || 0) },
    });
    myProfile = Object.assign({}, myProfile, { autoReply: { on: $('#prof-autoreply').checked, text: ($('#prof-autoreply-text').value || '').trim().slice(0, 300) }, autoArchive: { days: Number(($('#auto-archive') || {}).value || 0) } });
    renderChats();
    try { await setDoc(doc(db, 'users', me.uid), { visibility: $('#priv-visibility').value || 'all' }, { merge: true }); } catch (e) {}
    if (phone.length >= 10) await reservePhone(phone, me.uid);
    await updateProfile(auth.currentUser, { displayName: name });
    closeModal(); toast('اتحفظ');
    } catch (e) {
      /* a silent save is the worst outcome: say it failed and keep the sheet open */
      console.error('settings save', e);
      toast('ماحفظش — حاول تاني (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
    }
  });
  $('#pick-photo').addEventListener('click', () => $('#photo-input').click());
  if ($('#pick-camera')) $('#pick-camera').addEventListener('click', () => $('#photo-camera').click());
  const handlePhoto = async (ev) => {
    const f = ev.target.files?.[0]; if (!f) return;
    toast('بيرفع الصورة…');
    try {
      const url = await cropSquareData(f, 256);      // inline data URL: Storage needs Blaze on this project
      if (url.length > 400000) return toast('الصورة كبيرة، جرب صورة أصغر');
      await saveProfile(me.uid, { photoURL: url });
      const prev = $('#avatar-preview');
      const img = el('img'); img.id = 'avatar-preview'; img.src = url;
      prev.replaceWith(img);
      toast('اتغيرت الصورة');
    } catch (e) { console.error(e); toast('مش قادر يرفع الصورة'); }
  };
  $('#photo-input').addEventListener('change', handlePhoto);
  if ($('#photo-camera')) $('#photo-camera').addEventListener('change', handlePhoto);
  $('#signout-btn').addEventListener('click', async () => { closeModal(); await signOut(auth); });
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
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal-ok').textContent = okText || 'تمام';
  modalOkHandler = onOk;
  $('#modal').hidden = false;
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
  if ($('#priv-visibility')) $('#priv-visibility').value = (myProfile && myProfile.searchVisibility) || 'all';
  if ($('#auto-archive')) $('#auto-archive').value = String(((myProfile && myProfile.autoArchive) || {}).days || 0);
  if ($('#priv-allow')) $('#priv-allow').value = (myProfile && myProfile.allowFrom) || 'all';
  if ($('#lock-delay') && window.NativeLock && window.NativeLock.getLockDelay) {
    try { $('#lock-delay').value = String(window.NativeLock.getLockDelay()); } catch (e) {}
  }
}
function closeModal() { $('#modal').hidden = true; modalOkHandler = null; }
$('#modal-cancel').addEventListener('click', closeModal);
$('#modal-ok').addEventListener('click', async () => { if (modalOkHandler) await modalOkHandler(); });

/* ------------------------------------------------------------------ chat */
// ---- incremental message rendering -------------------------------------------------
// Rebuilding the whole list on every snapshot killed voice playback and jumped the scroll.
// Now each message is built once, cached by a signature of what it displays, and only the
// ones that actually changed are rebuilt; the rest keep their DOM, and their audio, alive.
let msgCache = new Map();   // id -> { sig, nodes }
let pendingMsgs = [];       // sent but not yet echoed back by Firestore
const dayCache = new Map(); // day label -> divider node

function msgSignature(id, m) {
  return JSON.stringify([
    id, m.type || 'text', m.text || '', m.deleted ? 1 : 0, m.editedAt || 0,
    m.reactions || null, m.secs || 0, m.audioId || '', m.file || null,
    m.ts && m.ts.seconds ? m.ts.seconds : 0, starredIds.has(id) ? 1 : 0,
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
  return false;
}
function wireBubble(node, d, m) {
  const mine = m.from === me.uid;
  if (activeChat && activeChat.isGroup && !mine) {
    const lbl = el('div', 'sender', senderName(m.from));
    lbl.dataset.uid = m.from || '';
    node.insertBefore(lbl, node.firstChild);
  }
  node.dataset.mid = d.id;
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
  if (!m.deleted) node.addEventListener('click', (ev) => {
    // a control inside the bubble (play, اعرض الصورة, شغّل الفيديو, a link) does its own job;
    // without this the action sheet opened on top of whatever the tap was meant to do
    if (ev && ev.target && ev.target.closest && ev.target.closest('button, a, video, audio, input, textarea, select')) return;
    if (selectMode) return toggleSelected(node, d.id);
    messageActions(d, m);
  });
  return node;
}
function deletedBubble(m) {
  const b = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them') + ' deleted', 'تم حذف الرسالة');
  b.appendChild(el('span', 't', fmtTime(m.ts)));
  return b;
}

function buildMessageNodes(d, m) {
  const out = [];
    if (m.type === 'audio') {
      const bub = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'));
      const au = el('audio');
      au.controls = true; au.src = m.url; au.style.maxWidth = '220px';
      bub.appendChild(au);
      bub.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(wireBubble(bub, d, m));
      return out;
    }
    if (m.type === 'location') {
      const lb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      lb.appendChild(el('div', null, '📍 موقعي'));
      const a = el('a', 'loc-link', 'افتح على الخريطة');
      a.href = 'https://maps.google.com/?q=' + m.lat + ',' + m.lon;
      a.target = '_blank'; a.rel = 'noopener';
      a.style.cssText = 'display:inline-block;margin-top:6px;color:#0b1220;background:#38bdf8;padding:6px 10px;border-radius:10px;text-decoration:none;font-size:13px';
      lb.appendChild(a);
      lb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(lb, d, m));
      return out;
    }
    if (m.type === 'voice' && (m.audio || m.audioId)) {
      const vb = el('div', 'msg voice-msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      vb.appendChild(voiceBubble(m));
      vb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(vb, d, m));
      return out;
    }
    if (m.type === 'file' && m.file) {
      const fb = el('div', 'msg ' + (m.from === me.uid ? 'me' : 'them'), '');
      fb.appendChild(inlineFileBubble(m));
      fb.appendChild(el('span', 't', fmtTime(m.ts)));
      out.push(m.deleted ? deletedBubble(m) : wireBubble(fb, d, m));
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
    if (m.forwarded && !m.deleted) bubble.appendChild(el('span', 'edited', '↪︎ محوّلة'));
    bubble.appendChild(document.createTextNode(m.deleted ? 'تم حذف الرسالة' : (m.text || '')));
    if (m.editedAt && !m.deleted) bubble.appendChild(el('span', 'edited', 'معدلة'));
    if (starredIds.has(d.id)) bubble.appendChild(el('span', 'starred', '★'));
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
  let lastDay = '';
  snap.forEach((d) => {
    const m = d.data();
    if (m.expiresAt && m.expiresAt < Date.now()) return;
    if (hiddenMsgs.has(d.id)) return;   // removed for me only
    if (chatSearch && !m.deleted && !String(m.text || '').toLowerCase().includes(chatSearch)) return;
    const day = fmtDay(m.ts);
    if (day && day !== lastDay) {
      let dn = dayCache.get(day);
      if (!dn) { dn = el('div', 'day', day); dayCache.set(day, dn); }
      desired.push(dn); lastDay = day;
    }
    const sig = msgSignature(d.id, m);
    let entry = msgCache.get(d.id);
    if (!entry || entry.sig !== sig) {
      entry = { sig, nodes: buildMessageNodes(d, m) };
      msgCache.set(d.id, entry);
    }
    entry.nodes.forEach((n) => desired.push(n));
    keep.add(d.id);
    if (m.from === me.uid && m.text) {
      const realMs = m.ts && m.ts.toMillis ? m.ts.toMillis() : 0;
      const i = pendingMsgs.findIndex((p) => p.text === m.text && realMs && Math.abs(realMs - p.tsLocal) < 120000);
      if (i >= 0) pendingMsgs.splice(i, 1);
    }
  });
  // what you just sent appears immediately, with a clock, until the server echoes it back
  pendingMsgs.forEach((pm) => {
    const node = el('div', 'msg me pending', '');
    node.appendChild(document.createTextNode(pm.text));
    node.appendChild(el('span', 't', fmtTime(pm.tsLocal)));
    node.appendChild(el('span', 'tick', '🕘'));
    desired.push(node);
  });
  Array.from(msgCache.keys()).forEach((id) => { if (!keep.has(id)) msgCache.delete(id); });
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
  if (desired.length !== before || nearBottom) box.scrollTop = box.scrollHeight;
  renderTicks();
  markChatRead();
  scheduleVanish();
}

function resetMessageCache() { msgCache.clear(); dayCache.clear(); }

/* ---------- multi-select ---------- */
let selectMode = false;
const selectedIds = new Set();
function updateSelectBar() {
  const c = document.getElementById('select-count');
  if (c) c.textContent = selectedIds.size ? String(selectedIds.size) + ' محدد' : 'اختار رسايل';
}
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
function selectedTexts() {
  const out = [];
  const docs = (lastMessagesSnap && lastMessagesSnap.docs) || [];
  selectedIds.forEach((id) => {
    const d = docs.find((x) => x.id === id);
    if (d) out.push(String(d.data().text || '').slice(0, 1000));
  });
  return out.filter(Boolean);
}
async function forwardTexts(texts) {
  const others = (allChats || []).filter((c) => c.id !== (activeChat && activeChat.id));
  if (!others.length) return toast('مفيش محادثة تانية تحوّل عليها');
  if (!texts.length) return toast('مفيش نص يتحوّل');
  const lines = [];
  for (const c of others.slice(0, 25)) {
    const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
    const peer = solo ? me.uid : (c.members || []).find((u) => u !== me.uid);
    const pr = peer ? await loadProfile(peer).catch(() => null) : null;
    const label = solo ? 'رسالة لنفسك' : (c.title || (pr && pr.name) || prettyPhone(pr && pr.phone));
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
      for (const t of texts) {
        await addDoc(collection(db, 'chats', cid, 'messages'), { from: me.uid, type: 'text', forwarded: true, text: t, ts: serverTimestamp() });
      }
      if (peer) await touchChat(cid, peer, { lastMessage: '↪︎ ' + texts[0].slice(0, 60), unread: { [peer]: increment(1) } });
      toast('اتحوّلت');
      setSelectMode(false);
    } catch (e) { console.error('forward', e); toast('التحويل ماحصلش'); }
  }));
}

// tapping the quoted line jumps to the message it answers
function jumpToMessage(id) {
  const entry = msgCache.get(id);
  if (!entry || !entry.nodes.length) return toast('الرسالة الأصلية مش محمّلة');
  const n = entry.nodes[0];
  n.scrollIntoView({ behavior: 'smooth', block: 'center' });
  n.classList.add('flash');
  setTimeout(() => n.classList.remove('flash'), 1400);
}

// Newest first, and older ones on demand — a long conversation opens at its recent end
// and nothing is unreachable behind a fixed cap.
let msgPage = 300;
function subscribeMessages(chatId) {
  if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
  const q = query(collection(db, 'chats', chatId, 'messages'), orderBy('ts', 'desc'), limit(msgPage));
  messagesUnsub = onSnapshot(q, (snap) => {
    // read the hidden list at render time, straight from the private record as well as memory
    const hiddenNow = new Set(Array.from(hiddenMsgs).concat(((myPrivate && myPrivate.hiddenMsgs) || [])));
    const docs = snap.docs.slice().reverse().filter((d) => !hiddenNow.has(d.id));
    lastMessagesSnap = { docs, forEach: (fn) => docs.forEach(fn) };
    renderMessageList(lastMessagesSnap);
  });
}
function loadOlderMessages() {
  if (!activeChat) return;
  msgPage += 300;
  subscribeMessages(activeChat.id);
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
      await setDoc(doc(db, 'calls', call.id), { stats: { [me.uid]: out } }, { merge: true });
    } catch (e) { /* never let diagnostics break a call */ }
  }, 4000);
}
function stopCallStats() { if (statsTimer) { clearInterval(statsTimer); statsTimer = null; } }

/* --------------------------------------------------- read receipts, typing, unread */
function receiptsOn() { return (myProfile || {}).readReceipts !== false; }

// Own messages show one tick when sent and two when the peer has read them.
function renderTicks() {
  if (!receiptsOn()) { document.querySelectorAll('.tick').forEach((t) => { t.textContent = ''; }); return; }
  document.querySelectorAll('.tick').forEach((t) => {
    const ts = Number(t.dataset.ts || 0);
    t.textContent = peerReads && ts && peerReads >= ts ? '✓✓' : '✓';
    t.classList.toggle('read', !!(peerReads && ts && peerReads >= ts));
  });
}

// Tell the chat we have read up to now, and clear our unread badge on it.
async function markChatRead() {
  if (!activeChat) return;
  const { id } = activeChat;
  const now = Date.now();
  try {
    if (receiptsOn()) await setDoc(doc(db, 'chats', id), { reads: { [me.uid]: now }, unread: { [me.uid]: 0 } }, { merge: true });
    else await setDoc(doc(db, 'chats', id), { unread: { [me.uid]: 0 } }, { merge: true });
  } catch (e) { /* not fatal */ }
}

// Tap any message: reply, quote, star, react. Your own message can also be edited or deleted for both.
function messageActions(ref, m) {
  const mine = m.from === me.uid;
  const q = (s) => esc(s);
  openModal('الرسالة', `
    <p class="muted small" style="margin-top:0">${q((m.text || '').slice(0, 90))}</p>
    <div class="reacting" id="react-row">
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
  `, 'تمام', async () => { closeModal(); });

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
      await setDoc(doc(db, 'users', me.uid), {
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
      const solo = (c.members || []).length === 1 && (c.members || [])[0] === me.uid;
      const peer = solo ? me.uid : (c.members || []).find((u) => u !== me.uid);
      const pr = peer ? await loadProfile(peer).catch(() => null) : null;
      const label = solo ? 'رسالة لنفسك' : (c.title || (pr && pr.name) || prettyPhone(pr && pr.phone));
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
          from: me.uid, type: 'text', forwarded: true, text: String(m.text || '').slice(0, 1000), ts: serverTimestamp(),
        });
        if (peer) await touchChat(cid, peer, { lastMessage: '↪︎ ' + String(m.text || '').slice(0, 60), unread: { [peer]: increment(1) } });
        toast('اتحوّلت');
      } catch (e) { console.error('forward', e); toast('التحويل ماحصلش'); }
    }));
  });
  $('#act-hide').addEventListener('click', async () => {
    closeModal();
    hiddenMsgs.add(ref.id);
    rerenderMessages();
    try { await saveProfile(me.uid, { hiddenMsgs: arrayUnion(ref.id) }); toast('اتشالت عندك'); }
    catch (e) { hiddenMsgs.delete(ref.id); rerenderMessages(); toast('الحذف ماحصلش'); }
  });
  $('#act-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(m.text || ''); toast('اتنسخت'); } catch (e) { toast('مش قادر أنسخ'); }
    closeModal();
  });
  if (mine) {
    $('#act-edit').addEventListener('click', () => {
      closeModal();
      openModal('تعديل الرسالة', '<label class="field"><span>النص</span><input id="edit-text" value="' + q(m.text) + '"></label>', 'حفظ', async () => {
        const v = $('#edit-text').value.trim();
        if (!v) return toast('اكتب حاجة');
        try { await updateDoc(ref.ref, { text: v, editedAt: Date.now() }); closeModal(); }
        catch (e) { toast('التعديل ماحصلش: ' + (e && (e.code || e.message))); }
      });
    });
    $('#act-del').addEventListener('click', async () => {
      closeModal();
      try {
        await updateDoc(ref.ref, { deleted: true, text: '', editedAt: Date.now() });
        // The payload goes with the message; otherwise the audio or file sits in the database for good.
        if (m.audioId) await deleteDoc(doc(db, 'voiceNotes', m.audioId)).catch(() => {});
        if (m.file && m.file.fileId) await deleteDoc(doc(db, 'fileNotes', m.file.fileId)).catch(() => {});
        toast('اتحذفت عند الطرفين');
      }
      catch (e) { toast('الحذف ماحصلش: ' + (e && (e.code || e.message))); }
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
function askChatPin(chatId, title) {
  return new Promise((resolve) => {
    openModal(title || 'المحادثة مقفولة', `
      <label class="field"><span>اكتب الرقم السري</span>
        <input id="chat-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>
      <p class="muted small">الرقم ده على الجهاز ده بس، ومحدش يقدر يفتح المحادثة من غيره.</p>`, 'افتح', async () => {
      const v = ($('#chat-pin') && $('#chat-pin').value || '').trim();
      if (v !== chatPin(chatId)) { toast('الرقم غلط'); return; }
      chatUnlocked.add(chatId);
      closeModal();
      resolve(true);
    });
    const cancel = $('#modal-cancel');
    if (cancel) cancel.addEventListener('click', () => resolve(false), { once: true });
    setTimeout(() => { const i = $('#chat-pin'); if (i) i.focus(); }, 120);
  });
}

async function openChat(chatId, peerUid, label, meta) {
  if (chatPin(chatId) && !chatUnlocked.has(chatId)) {
    const ok = await askChatPin(chatId);
    if (!ok) { show('#screen-home'); return; }
  }
  const isGroup = !!(meta && meta.isGroup);
  activeChat = { id: chatId, peerUid, label, isGroup, members: (meta && meta.members) || null };
  $('#peer-name').textContent = label;
  $('#peer-avatar').removeAttribute('src');
  $('#peer-state').textContent = isGroup ? (groupMembers(activeChat.members).length + ' أعضاء') : '';
  if (isGroup) {
    if (meta && meta.photo) $('#peer-avatar').src = meta.photo;
  } else {
    const p = await loadProfile(peerUid);
    if (p.photoURL) $('#peer-avatar').src = p.photoURL;
  }
  show('#screen-chat');
  $('#messages').innerHTML = '';
  resetMessageCache();
  msgPage = 300;
  // fetch the hidden list fresh for this chat instead of trusting whatever arrived first
  try {
    const pv = await getDoc(doc(db, 'users', me.uid, 'private', 'me'));
    if (pv.exists()) {
      myPrivate = pv.data();
      hiddenMsgs = new Set((myPrivate.hiddenMsgs || []).filter(Boolean));
    }
  } catch (e) { console.warn('private record', String(e)); }
  if (messagesUnsub) messagesUnsub();
  if (peerUnsub) { peerUnsub(); peerUnsub = null; }
  if (!isGroup && peerUid) peerUnsub = onSnapshot(doc(db, 'users', peerUid), (s) => {
    if (!s.exists()) return;
    const d = s.data();
    $('#peer-name').textContent = d.name || label;
    if (d.photoURL) $('#peer-avatar').src = d.photoURL;
    lastPeerState = d.online ? 'متصل دلوقتي' : (d.phone ? prettyPhone(d.phone) : '');
    if ($('#peer-state').textContent !== 'بيكتب…') $('#peer-state').textContent = lastPeerState;
  });
  if (chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
  chatDocUnsub = onSnapshot(doc(db, 'chats', chatId), (s) => {
    if (!s.exists()) return;
    const c = s.data() || {};
    if (activeChat && activeChat.isGroup && c.members) activeChat.members = c.members;
    const ty = c.typing || {};
    const t = Object.keys(ty).filter((u) => u !== me.uid).reduce((mx, u) => Math.max(mx, Number(ty[u] || 0)), 0);
    if (Date.now() - t < 5000) {
      $('#peer-state').textContent = 'بيكتب…';
      clearTimeout(window.__typingHide);
      window.__typingHide = setTimeout(() => {
        const st = $('#peer-state');
        if (st.textContent === 'بيكتب…') st.textContent = lastPeerState;
      }, 5200);
    }
    vanishSec = Number((c.vanish || {}).seconds || 0);
    peerReads = (activeChat && activeChat.isGroup)
      ? Object.keys(c.reads || {}).filter((u) => u !== me.uid).reduce((mx, u) => Math.max(mx, Number((c.reads || {})[u] || 0)), 0)
      : (c.reads || {})[peerUid] || 0;
    renderTicks();
    const pin = c.pinnedMessage;
    if (pin && pin.text) {
      $('#pinned-text').textContent = pin.text.slice(0, 120);
      $('#pinned-bar').hidden = false;
    } else { $('#pinned-bar').hidden = true; }
  });
  try { const d = localStorage.getItem('draft:' + chatId); if (d) $('#msg-input').value = d; else $('#msg-input').value = ''; } catch (e) {}
  replyTo = null; $('#reply-bar').hidden = true;
  subscribeMessages(chatId);
  setPresence(true);
}

/* swipe a message to the side to reply to it — the gesture a chat app is expected to have */
let swipeStart = null;
const msgBox = $('#messages');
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
    toast('بتنزل رد على الرسالة دي');
  };
  msgBox.addEventListener('touchend', endSwipe);
  msgBox.addEventListener('touchcancel', () => { if (swipeStart) { swipeStart.node.style.transform = ''; swipeStart = null; } });
}

if ($('#sel-cancel')) $('#sel-cancel').addEventListener('click', () => setSelectMode(false));
if ($('#sel-hide')) $('#sel-hide').addEventListener('click', async () => {
  if (!selectedIds.size) return toast('اختار رسالة الأول');
  const ids = Array.from(selectedIds);
  ids.forEach((id) => hiddenMsgs.add(id));
  rerenderMessages();
  setSelectMode(false);
  try { for (const id of ids) await saveProfile(me.uid, { hiddenMsgs: arrayUnion(id) }); toast('اتشالت عندك'); }
  catch (e) { toast('الحذف ماحصلش'); }
});
if ($('#sel-forward')) $('#sel-forward').addEventListener('click', async () => {
  const texts = selectedTexts();
  if (!texts.length) return toast('مفيش رسالة نصية في اللي اخترته');
  await forwardTexts(texts);
});

$('#back-btn').addEventListener('click', () => {
  setPresence(false);
  if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
  if (peerUnsub) { peerUnsub(); peerUnsub = null; }
  if (chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
  activeChat = null;
  show('#screen-home');
});

$('#msg-input').addEventListener('input', () => {
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingSentAt = 0; }, 3000);
  sendTyping();
});

$('#composer').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const input = $('#msg-input');
  const text = input.value.trim();
  if (!text || !activeChat) return;
  input.value = '';
  refreshComposerButtons();
  const { id, peerUid } = activeChat;
  const payload = { from: me.uid, text, ts: serverTimestamp(), type: 'text' };
  if (vanishSec) payload.expiresAt = Date.now() + vanishSec * 1000;
  if (replyTo) payload.replyTo = { id: replyTo.id, text: replyTo.text, quote: replyTo.quote || '', from: replyTo.from };
  rememberContact(peerUid);
  const pending = { text, tsLocal: Date.now() };
  pendingMsgs.push(pending);
  rerenderMessages();
  let sentRef = null;
  try {
    sentRef = await addDoc(collection(db, 'chats', id, 'messages'), payload);
  } catch (e) {
    pendingMsgs = pendingMsgs.filter((p) => p !== pending);
    rerenderMessages();
    console.error('message write', e);
    input.value = text;
    return toast('الرسالة مابعتتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
  replyTo = null; $('#reply-bar').hidden = true;
  if (sentRef) notifyMessage(id, sentRef.id);
  try { localStorage.removeItem('draft:' + id); } catch (e) {}
  await touchChat(id, peerUid, {
    lastMessage: text.slice(0, 80),
    unread: { [peerUid]: increment(1) },
    typing: { [me.uid]: 0 },
  });
});

/* --------------------------------------------------- batch 2: pins, search, mute, archive, stars, voice, drafts */
$('#chat-search-btn').addEventListener('click', () => {
  const bar = $('#chat-search-bar');
  bar.hidden = !bar.hidden;
  if (!bar.hidden) $('#chat-search-input').focus(); else { chatSearch = ''; rerenderMessages(); }
});
$('#chat-search-input').addEventListener('input', (e) => { chatSearch = e.target.value.trim().toLowerCase(); rerenderMessages(); });
$('#chat-search-close').addEventListener('click', () => { chatSearch = ''; $('#chat-search-input').value = ''; $('#chat-search-bar').hidden = true; rerenderMessages(); });

let lastMessagesSnap = null;
function rerenderMessages() { if (lastMessagesSnap) renderMessageList(lastMessagesSnap); }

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
  openModal('خيارات المحادثة', `
    <button class="btn ghost" id="opt-pin-msg" type="button">ثبّت آخر رسالة فوق</button>
    <button class="btn ghost" id="opt-mute" type="button" style="margin-top:8px">${muted ? 'شيل الكتم' : 'اكتم المحادثة'}</button>
    <button class="btn ghost" id="opt-archive" type="button" style="margin-top:8px">${archived ? 'رجّعها من الأرشيف' : 'أرشفة المحادثة'}</button>
    <button class="btn ghost" id="opt-pin-chat" type="button" style="margin-top:8px">${pinned ? 'شيلها من فوق القايمة' : 'خلّي المحادثة فوق القايمة'}</button>
    <button class="btn ghost" id="opt-vanish" type="button" style="margin-top:8px">رسايل بتتمسح لوحدها: ${vanishLabel((c.vanish || {}).seconds)}</button>
    <button class="btn ghost" id="opt-select" type="button" style="margin-top:8px">تحديد رسايل</button>
    <button class="btn ghost" id="opt-calllog" type="button" style="margin-top:8px">سجل المكالمات</button>
    <button class="btn ghost" id="opt-chatlock" type="button" style="margin-top:8px">${chatPin(id) ? 'شيل القفل السري' : 'اقفل المحادثة برقم سري'}</button>
    <button class="btn ghost" id="opt-export" type="button" style="margin-top:8px">تصدير المحادثة</button>
    <button class="btn ghost" id="opt-tag" type="button" style="margin-top:8px">التصنيف: ${tagLabel(((c.tag || {})[me.uid]) || '')}</button>
  `, 'تمام', async () => { closeModal(); });
  $('#opt-pin-msg').addEventListener('click', async () => {
    closeModal();
    const msgs = lastMessagesSnap ? lastMessagesSnap.docs.filter((d) => !d.data().deleted) : [];
    const last = msgs[msgs.length - 1];
    if (!last) return toast('مفيش رسالة تتثبت');
    await setDoc(doc(db, 'chats', id), { pinnedMessage: { id: last.id, text: last.data().text || 'رسالة', by: me.uid } }, { merge: true });
    toast('اتثبتت فوق');
  });
  $('#opt-mute').addEventListener('click', async () => {
    closeModal();
    await setDoc(doc(db, 'chats', id), { muted: { [me.uid]: !muted } }, { merge: true });
    toast(muted ? 'اتفك الكتم' : 'اتكتمت');
    renderChats();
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
  $('#opt-vanish').addEventListener('click', async () => {
    closeModal();
    const cur = Number((c.vanish || {}).seconds || 0);
    openModal('الرسايل اللي بتتمسح لوحدها', `
      <label class="field"><span>الرسايل الجديدة تتمسح بعد قد إيه؟</span>
        <select id="vanish-sel" style="width:100%;box-sizing:border-box;padding:10px;border-radius:12px;background:#0b1220;color:#e6eefc;border:1px solid #22304a">
          <option value="0">متتمسحش</option>
          <option value="60">دقيقة</option>
          <option value="3600">ساعة</option>
          <option value="86400">24 ساعة</option>
        </select></label>
      <p class="muted small">ده بيخص المحادثة دي لوحدها.<br>الرسايل القديمة زي ما هي.</p>`, 'احفظ', async () => {
      const sel = $('#vanish-sel');
      const sec = Number(sel ? sel.value : 0);
      await setDoc(doc(db, 'chats', id), { vanish: { seconds: sec } }, { merge: true });
      vanishSec = sec;
      toast(sec ? 'الرسايل الجديدة هتتمسح لوحدها' : 'الرسايل مش هتتمسح');
    });
    const sel = $('#vanish-sel'); if (sel) sel.value = String(cur);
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
      try { localStorage.setItem('lock:' + id, v); } catch (e) {}
      chatUnlocked.add(id);
      closeModal();
      toast('اتقفلت — هيتطلب الرقم في المرة الجاية');
    });
  });
  $('#opt-select').addEventListener('click', () => {
    closeModal();
    setSelectMode(true);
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
  const rows = all.slice().sort((a, b) => b.at - a.at).slice(0, 40);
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

$('#saved-btn').addEventListener('click', () => {
  const list = (myProfile && myProfile.starred) || [];
  openModal('المحفوظات', list.length
    ? list.map((s) => `<div class="saved-row"><span>${esc(s.text || '')}</span></div>`).join('')
    : '<p class="muted small">مفيش رسايل محفوظة لسه — دوس على أي رسالة واختار «نجمة لحفظها».</p>', 'تمام', async () => { closeModal(); });
});

/* share my location as a message */
async function sendLocation(lat, lon) {
  if (!activeChat) return;
  const { id, peerUid } = activeChat;
  const payload = { from: me.uid, type: 'location', lat, lon, ts: serverTimestamp() };
  if (vanishSec) payload.expiresAt = Date.now() + vanishSec * 1000;
  rememberContact(peerUid);
  const locRef = await addDoc(collection(db, 'chats', id, 'messages'), payload);
  await touchChat(id, peerUid, { lastMessage: '📍 موقع', unread: { [peerUid]: increment(1) } });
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
$('#mic-btn').addEventListener('click', async () => {
  if (!activeChat) return;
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


/* One push per recipient, sent by the sender's own client. The worker verifies the ID token,
   looks the recipient's FCM token up on their private document, and talks to FCM. */
/* One push per message, sent by the sender's own client. The request names no recipient and
   carries no text: the server checks the ID token, reads the message and its chat, and tells
   the other members itself. */
async function notifyMessage(chatId, msgId) {
  try {
    const u = auth.currentUser;
    if (!u || !chatId || !msgId) return;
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
    await touchChat(id, peerUid, { lastMessage: '🎤 رسالة صوتية', unread: { [peerUid]: increment(1) } });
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

function renderMedia() {
  const box = $('#media-list');
  const empty = $('#media-empty');
  if (!box) return;
  box.innerHTML = '';
  const q = mediaQuery.trim().toLowerCase();
  const items = mediaItems.filter((it) => it.kind === mediaSection && (!q || String(it.name || '').toLowerCase().includes(q)));
  empty.hidden = items.length > 0;
  items.forEach((it) => {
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
    const q = query(collection(db, 'chats', activeChat.id, 'messages'), orderBy('ts', 'desc'), limit(500));
    const snap = await getDocs(q);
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
    const wrap = el('div', 'media-view');
    wrap.innerHTML = '<button class="media-close" type="button" aria-label="إغلاق">×</button>';
    const node = document.createElement(isVideo ? 'video' : 'img');
    node.src = url;
    if (isVideo) { node.controls = true; node.autoplay = true; node.playsInline = true; }
    wrap.appendChild(node);
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.classList.contains('media-close')) { wrap.remove(); URL.revokeObjectURL(url); } });
    document.body.appendChild(wrap);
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
  let q = 0.82, out = c.toDataURL('image/jpeg', q);
  while (out.length > INLINE_MAX && q > 0.3) { q -= 0.12; out = c.toDataURL('image/jpeg', q); }
  return { data: out, mime: 'image/jpeg' };
}
function inlineFileBubble(m) {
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
          col.remove(); card.removeChild(btn);
        } else if (mime.startsWith('video')) {
          // a clip recorded in the app plays here, not in another tab
          const v = el('video', 'inline-video');
          v.controls = true; v.playsInline = true; v.preload = 'metadata'; v.src = d;
          v.style.maxWidth = '100%'; v.style.borderRadius = '12px';
          card.replaceChild(v, thumb);
          col.remove(); card.removeChild(btn);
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
    v.controls = true; v.playsInline = true; v.preload = 'metadata'; v.src = f.data;
    v.style.maxWidth = '100%'; v.style.borderRadius = '12px';
    card.replaceChild(v, thumb);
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
$('#file-input').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  await sendFileBlob(f);
});

async function sendFileBlob(f) {
  if (!f || !activeChat) return;
  const { id, peerUid } = activeChat;
  const isImg = String(f.type || '').startsWith('image/');
  try {
    let data, mime = f.type || 'application/octet-stream';
    if (isImg) { const small = await shrinkImage(f); data = small.data; mime = small.mime; }
    else { data = await readAsDataUrl(f); }
    if (data.length > INLINE_MAX) {
      return toast('الملف ده كبير على الإرسال جوه الشات' + (fmtSize(f.size) ? ' (' + fmtSize(f.size) + ')' : '') + ' — الحد حوالي ٥٠٠ كيلو');
    }
    rememberContact(peerUid);
    const msgRef = doc(collection(db, 'chats', id, 'messages'));
    // payload first, for the same reason as a voice note
    await setDoc(doc(db, 'fileNotes', msgRef.id), {
      data, name: f.name, mime, size: Number(f.size || 0), from: me.uid, chatId: id, members: chatMembers(peerUid), ts: serverTimestamp(),
    });
    try {
      await setDoc(msgRef, {
        from: me.uid, type: 'file', text: f.name,
        file: { name: f.name, mime, size: Number(f.size || 0), fileId: msgRef.id },
        ts: serverTimestamp(),
      });
    } catch (e) {
      await deleteDoc(doc(db, 'fileNotes', msgRef.id)).catch(() => {});
      throw e;
    }
    await touchChat(id, peerUid, { lastMessage: '📎 ' + f.name, unread: { [peerUid]: increment(1) } });
    notifyMessage(id, msgRef.id);
    toast('اتبعت');
  } catch (e) {
    console.error('inline file', e);
    toast('الملف مابعتش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

/* ---------------- camera capture: a photo, or a short clip, taken inside the app ---------------- */
const CAM_VIDEO_MAX_BYTES = 525000;   // the base64 of this still fits one Firestore document
const CAM_VIDEO_MAX_MS = 10000;

if ($('#cam-photo-row')) $('#cam-photo-row').addEventListener('click', () => { closeSheets(); openInAppCamera('photo'); });
if ($('#cam-photo')) $('#cam-photo').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (f) await sendFileBlob(f);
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
      await sendFileBlob(file);
    }, { once: true });
    try { rec.stop(); } catch (e) { teardown(); }
  }
  rec.start(250);
  toast('بنسجل فيديو — ١٠ ثواني كحد أقصى');
}
if ($('#cam-video-row')) $('#cam-video-row').addEventListener('click', () => { closeSheets(); openInAppCamera('video'); });

let presenceTimer = null;
function setPresence(on) {
  clearTimeout(presenceTimer);
  const write = (v) => saveProfile(me.uid, { online: v, lastSeen: serverTimestamp() }).catch(() => {});
  if (on) { write(true); presenceTimer = setInterval(() => write(true), 45000); }
  else { write(false); }
}
document.addEventListener('visibilitychange', () => {
  if (!me) return;
  saveProfile(me.uid, { online: !document.hidden, lastSeen: serverTimestamp() }).catch(() => {});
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
  incomingUnsub = onSnapshot(q, (snap) => {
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
    ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } }
    : { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false };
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
  iceUnsub = onSnapshot(collection(db, 'calls', call.id, 'ice'), (snap) => {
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
  if (!u) return;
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
  if (!u || !t) return;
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

async function startCall(kind) {
  if (!activeChat) return;
  if (call) return toast('فيه مكالمة شغالة');
  const peerUid = activeChat.peerUid;
  const peer = await loadProfile(peerUid);
  const callId = doc(collection(db, 'calls')).id;
  call = { id: callId, role: 'caller', peerUid, kind, peer, label: activeChat.label };
  showCallUI();
  startGiveUpTimer();
  setCallStatus('بيرن…');
  try {
    localStream = await getMedia(kind);
  } catch (e) {
    const explained = mediaTrouble(e, kind);
    setCallStatus(call.kind === 'video' ? 'الكاميرا مقفولة' : 'المايك مقفول');
    if (!explained) toast('من غير إذن الكاميرا والمايك مفيش مكالمة — الإذن من إعدادات التطبيق');
    setTimeout(() => endCall(true), 2500);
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
  callDocUnsub = onSnapshot(doc(db, 'calls', callId), async (snap) => {
    const d = snap.data();
    if (!d) return;
    if (d.status === 'accepted' || d.answer) { clearTimeout(ringTimer); }
    if (d.answer && !pc.currentRemoteDescription) {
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
  callDocUnsub = onSnapshot(doc(db, 'calls', d.id), (snap) => {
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
    updateDoc(doc(db, 'users', me.uid), { callLog: arrayUnion(entry) }).catch(() => {});
  } catch (e) {}
  myProfile = myProfile || {};
  const list = Array.isArray(myProfile.callLog) ? myProfile.callLog.slice() : [];
  list.push(entry);
  myProfile.callLog = list.slice(-200);
}

function cleanupCall() {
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

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});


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
    else if (m.type === 'location') body = '📍 موقع: https://maps.google.com/?q=' + m.lat + ',' + m.lon;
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
async function maybeAutoReply(chats) {
  const cfg = (myProfile && myProfile.autoReply) || null;
  if (!cfg || !cfg.on || !String(cfg.text || '').trim()) { autoMeta = {}; return; }
  const prev = autoMeta || {};
  const now = Date.now();
  for (const c of chats) {
    const at = c.lastAt && c.lastAt.toMillis ? c.lastAt.toMillis() : 0;
    const from = c.lastFrom || '';
    const before = prev[c.id] || {};
    const isNew = from && from !== me.uid && from !== before.from && at && (now - at) < 120000;
    const skip = !isNew || c.lastAuto || (activeChat && activeChat.id === c.id) || (autoLast[c.id] && now - autoLast[c.id] < 3600000);
    if (skip) continue;
    const peerUid = from;
    if (!peerUid || peerUid === me.uid) continue;
    autoLast[c.id] = now;
    try {
      rememberContact(peerUid);
      await addDoc(collection(db, 'chats', c.id, 'messages'), { from: me.uid, text: String(cfg.text).slice(0, 500), ts: serverTimestamp(), type: 'text', auto: true });
      await setDoc(doc(db, 'chats', c.id), {
        members: chatMembers(peerUid), lastMessage: String(cfg.text).slice(0, 80),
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
  rows.push(mk('الرسائل المحفوظة', () => { const b = document.getElementById('saved-btn'); if (b) b.click(); }));
  rows.push(mk('الأرشيف', () => { const b = document.getElementById('archive-btn'); if (b) b.click(); }));
  rows.push(mk('سجل المكالمات', () => { const b = document.getElementById('home-calllog'); if (b) b.click(); }));
  tgDropdown(rows, ev.currentTarget);
});
if ($('#chat-menu-btn')) $('#chat-menu-btn').addEventListener('click', (ev) => { ev.stopPropagation(); toggleSheet('chat-menu'); });
if ($('#pin-btn')) $('#pin-btn').addEventListener('click', (ev) => { ev.stopPropagation(); toggleSheet('attach-menu'); });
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

function voiceBubble(m) {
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
  if (!people.length) return toast('محتاج حد في المحادثات الأول');
  const rows = people.map((u) => '<label class="pick-row"><input type="checkbox" value="' + esc(u) + '"><span data-uid="' + esc(u) + '">عضو</span></label>').join('');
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

async function createGroup(name, ids) {
  try {
    const ref = doc(collection(db, 'chats'));
    const members = groupMembers(ids);
    await setDoc(ref, {
      type: 'group', name, members, admins: [me.uid], createdBy: me.uid,
      createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: 'جروب جديد', photo: '',
    });
    toast('الجروب اتعمل');
    openChat(ref.id, null, name, { isGroup: true, members });
  } catch (e) {
    console.error('create group', e);
    toast('الجروب ماعملش (' + ((e && (e.code || e.message)) || 'خطأ') + ')');
  }
}

async function openGroupInfo() {
  if (!activeChat || !activeChat.isGroup) return;
  const members = groupMembers(activeChat.members || []);
  const rows = members.map((u) => '<div class="pick-row"><span data-gm="' + esc(u) + '">' + (u === me.uid ? 'أنا' : 'عضو') + '</span></div>').join('');
  openModal('بيانات الجروب', '<label class="field"><span>اسم الجروب</span><input id="group-rename" value="' + esc(activeChat.label || '') + '" maxlength="60"></label><div class="group-pill">' + members.length + ' أعضاء</div><div class="pick-list">' + rows + '</div>', 'حفظ', async () => {
    const nm = (($('#group-rename') || {}).value || '').trim();
    if (!nm || nm === activeChat.label) return;
    try {
      await updateDoc(doc(db, 'chats', activeChat.id), { name: nm });
      activeChat.label = nm;
      $('#peer-name').textContent = nm;
      toast('الاسم اتغير');
    } catch (e) { toast('الاسم ماغيرش'); }
  });
  members.forEach((u) => {
    if (u === me.uid) return;
    loadProfile(u).then((pr) => {
      const n = document.querySelector('.pick-row span[data-gm="' + u + '"]');
      if (n) n.textContent = pr.name || prettyPhone(pr.phone) || 'عضو';
    }).catch(() => {});
  });
}

if ($('#new-group-row')) $('#new-group-row').addEventListener('click', () => { closeSheets(); openNewGroup(); });
if ($('#peer-name')) $('#peer-name').addEventListener('click', () => { if (activeChat && activeChat.isGroup) openGroupInfo(); });
if ($('#peer-avatar')) $('#peer-avatar').addEventListener('click', () => { if (activeChat && activeChat.isGroup) openGroupInfo(); });

/* ---------------- skins: Telegram is the default look, WhatsApp is the second ----------------
   The choice lives in localStorage now and is written to the account with the theme screen.
   Everything reads tokens (see the SKINS block in style.css), so a new accent is a value, not a rewrite. */
const uiPrefs = (() => { try { return JSON.parse(localStorage.getItem('uiPrefs') || '{}') || {}; } catch (e) { return {}; } })();
function applySkin() {
  const root = document.documentElement;
  const skin = uiPrefs.skin || 'telegram';
  let theme = uiPrefs.theme || 'dark';
  if (theme === 'system') theme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
  root.dataset.skin = skin;
  root.dataset.theme = theme;
  if (uiPrefs.accent) root.style.setProperty('--brand', uiPrefs.accent);
  if (uiPrefs.fontSize) root.style.fontSize = uiPrefs.fontSize + 'px';
}
function setUiPref(key, value) {
  uiPrefs[key] = value;
  try { localStorage.setItem('uiPrefs', JSON.stringify(uiPrefs)); } catch (e) {}
  applySkin();
  try { setDoc(doc(db, 'users', me.uid), { uiPrefs }, { merge: true }).catch(() => {}); } catch (e) {}
}
window.__setUiPref = setUiPref;
applySkin();

/* ---------------- the real camera: a live preview, a shutter, a flip ----------------
   The file input stays as a last resort only: on Android a capture input goes through the
   app's file chooser, which opened the file picker instead of the camera. */
let camState = null;
function camOverlay() {
  let ov = $('#cam-overlay');
  if (ov) return ov;
  ov = el('div', 'cam-overlay');
  ov.id = 'cam-overlay';
  ov.innerHTML = '<video id="cam-preview" autoplay playsinline muted></video>' +
    '<div class="cam-top"><button type="button" id="cam-close" class="cam-btn">✕</button><span id="cam-timer"></span><button type="button" id="cam-flip" class="cam-btn">⟲</button></div>' +
    '<div class="cam-bottom"><button type="button" id="cam-shutter" class="cam-shutter"></button></div>';
  document.body.appendChild(ov);
  $('#cam-close').addEventListener('click', () => closeInAppCamera());
  $('#cam-flip').addEventListener('click', () => { if (camState) { camState.facing = camState.facing === 'user' ? 'environment' : 'user'; openInAppCamera(camState.kind, true); } });
  $('#cam-shutter').addEventListener('click', () => { if (camState) takeShot(); });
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
      await sendFileBlob(new File([blob], 'فيديو-' + Date.now() + '.webm', { type: 'video/webm' }));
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
  c.getContext('2d').drawImage(video, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const facing = camState.facing;
  closeInAppCamera();
  if (!blob) return toast('الصورة ماطلعتش');
  await sendFileBlob(new File([blob], 'صورة-' + Date.now() + '.jpg', { type: 'image/jpeg' }));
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
setInterval(tgPaintPeerAvatar, 1200);

/* ---------- empty state ---------- */
function tgSyncEmpty() {
  const box = document.getElementById('chat-empty');
  const list = document.getElementById('messages');
  if (!box || !list) return;
  const real = Array.from(list.children).some((n) => !n.classList.contains('day') && !n.hidden);
  box.hidden = real;
}
new MutationObserver(tgSyncEmpty).observe(document.getElementById('messages'), { childList: true, subtree: false });
setInterval(tgSyncEmpty, 900);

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
function tgRow(icon, label, value, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ctx-row' + (cls ? ' ' + cls : '');
  b.innerHTML = '<span class="ci"><svg viewBox="0 0 24 24" width="22" height="22">' + (TG_ICON[icon] || '') + '</svg></span><span>' + label + '</span>' + (value ? '<span class="cv">' + value + '</span>' : '');
  return b;
}
function tgPanel(rows) {
  const p = document.getElementById('ctx-panel');
  /* the panel is position:fixed; keep it on <body> so it shows on any screen
     (on #screen-profile its old parent was display:none and it never appeared) */
  if (p.parentElement !== document.body) document.body.appendChild(p);
  p.classList.remove('dropdown');
  p.style.top = ''; p.style.bottom = ''; p.style.right = '';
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
  const arch = tgRow('archive', archived ? 'إرجاع من الأرشيف' : 'إخفاء المحادثة'); arch.onclick = async () => { tgClosePanels(); await setDoc(doc(db, 'chats', activeChat.id), { archived: { [me.uid]: !archived }, archivedManual: { [me.uid]: Date.now() } }, { merge: true }); toast(archived ? 'رجعت للقائمة' : 'اتأرشفت'); show('#screen-home'); renderChats(); }; rows.push(arch);
  const more = tgRow('info', 'كل خيارات المحادثة'); more.onclick = () => { tgClosePanels(); document.getElementById('chat-more-btn').click(); }; rows.push(more);
  tgDropdown(rows, menuBtn);
});

/* wallpaper variants (free, three dark tints) */
const TG_WALLS = ['', '?tint=blue', '?tint=plain'];
let tgWallIx = 0;
function tgCycleWallpaper() {
  tgWallIx = (tgWallIx + 1) % TG_WALLS.length;
  const m = document.getElementById('messages');
  const tint = TG_WALLS[tgWallIx];
  m.style.backgroundImage = tgWallIx === 0 ? '' : 'url(/wallpaper.svg' + tint + ')';
  if (tgWallIx === 2) { m.style.backgroundImage = 'none'; m.style.backgroundColor = '#0e1621'; }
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
  const peerUid = activeChat.peerUid;
  const p = (peerUid && !activeChat.isGroup) ? await loadProfile(peerUid).catch(() => null) : null;
  const name = (p && p.name) || activeChat.label || '—';
  const av = document.getElementById('prof-av');
  if (p && p.photoURL) av.innerHTML = '<img src="' + esc(p.photoURL) + '" alt="">';
  else av.textContent = (name.trim()[0] || '?').toUpperCase();
  document.getElementById('prof-name').textContent = name;
  document.getElementById('prof-state').textContent = p ? (p.online ? 'متصل دلوقتي' : (p.phone ? prettyPhone(p.phone) : '')) : (activeChat.isGroup ? 'جروب' : '');
  const card = document.getElementById('prof-card');
  const rows = [];
  if (p && p.phone) rows.push('<div class="prof-row"><b dir="ltr">' + esc(prettyPhone(p.phone)) + '</b><span>جوال</span></div>');
  rows.push('<div class="prof-row"><b dir="ltr">' + esc((peerUid || '').slice(0, 12)) + '</b><span>المعرّف</span></div>');
  card.innerHTML = rows.join('');
  show('#screen-profile');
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
  const cp = tgRow('copy', 'نسخ رقم الموبايل'); cp.onclick = () => { tgClosePanels(); const t = document.querySelector('#prof-card b'); if (t) navigator.clipboard.writeText(t.textContent).then(() => toast('اتنسخ'), () => toast('النسخ ماحصلش')); }; rows.push(cp);
  const bl = tgRow('bell', 'كتم المحادثة'); bl.onclick = () => { tgClosePanels(); if (profMute) profMute.click(); }; rows.push(bl);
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
  rows.push(strip);
  const rep = tgRow('reply', 'رد'); rep.onclick = () => { tgClosePanels(); setReply({ ...m, id: ref.id }, ''); }; rows.push(rep);
  const cp = tgRow('copy', 'نسخ'); cp.onclick = () => { tgClosePanels(); const t = m.text || ''; if (!t) return toast('مفيش نص يتنسخ'); navigator.clipboard.writeText(t).then(() => toast('اتنسخ'), () => toast('النسخ ماحصلش')); }; rows.push(cp);
  const sel = tgRow('select', 'تحديد ونسخ'); sel.onclick = () => { tgClosePanels(); if (typeof tgEnterSelect === 'function') tgEnterSelect(ref.id); }; rows.push(sel);
  const fw = tgRow('forward', 'تحويل'); fw.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById('act-forward'); if (b) b.click(); }, 60); }; rows.push(fw);
  const pin = tgRow('pin', 'تثبيت'); pin.onclick = async () => { tgClosePanels(); try { await setDoc(doc(db, 'chats', activeChat.id), { pinnedMessage: { id: ref.id, text: (m.text || 'رسالة').slice(0, 80), by: me.uid } }, { merge: true }); toast('اتثبتت فوق'); } catch (e) { toast('التثبيت ماحصلش'); } }; rows.push(pin);
  const del = tgRow('trash', mine ? 'حذف' : 'حذف عندي', '', 'danger'); del.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById(mine ? 'act-del' : 'act-hide'); if (b) b.click(); }, 60); }; rows.push(del);
  rows.push('-');
  const sv = tgRow('save', 'حفظ في الرسائل المحفوظة'); sv.onclick = () => { tgClosePanels(); tgOldActions(ref, m); setTimeout(() => { const b = document.getElementById('act-star'); if (b) b.click(); }, 60); }; rows.push(sv);
  const inf = tgRow('info', 'تفاصيل الرسالة'); inf.onclick = () => {
    tgClosePanels();
    const when = m.ts && m.ts.toDate ? m.ts.toDate().toLocaleString('ar-EG') : '—';
    openModal('تفاصيل الرسالة', '<div class="prof-card"><div class="prof-row"><b>' + esc(fmtTime(m.ts)) + '</b><span>الوقت</span></div><div class="prof-row"><b>' + esc(when) + '</b><span>التاريخ</span></div><div class="prof-row"><b>' + esc(mine ? 'أنا' : senderName(m.from)) + '</b><span>المرسل</span></div><div class="prof-row"><b>' + esc(m.type || 'text') + '</b><span>النوع</span></div></div>', 'تمام', async () => closeModal());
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
      t.onclick = () => t.classList.toggle('on');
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

async function tgOpenAttach() {
  const grid = document.getElementById('attach-grid');
  grid.innerHTML = '';
  const cam = document.createElement('button');
  cam.type = 'button'; cam.className = 'attach-tile cam';
  cam.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path fill="currentColor" d="M9 3l-1.5 2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.5L15 3H9zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/></svg>';
  cam.onclick = () => { tgCloseAttach(); openInAppCamera('photo'); };
  grid.appendChild(cam);
  if (await tgDeviceGallery(grid)) { tgSheet.hidden = false; requestAnimationFrame(() => tgSheet.classList.add('open')); return; }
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
  const otherIds = (allChats || []).map((c) => c.id).filter((id) => !(activeChat && id === activeChat.id));
  for (const cid of otherIds) {
    const s2 = await getDocs(query(collection(db, 'chats', cid, 'messages'), orderBy('ts', 'desc'), limit(30))).catch(() => null);
    if (s2) s2.docs.forEach((d) => push(d.data()));
  }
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
    t.onclick = () => t.classList.toggle('on');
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
document.querySelectorAll('#attach-bar .attach-pill').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#attach-bar .attach-pill').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    const act = b.dataset.act;
    if (act === 'gallery') return;
    tgCloseAttach();
    if (act === 'file') document.getElementById('attach-btn').click();
    if (act === 'loc') document.getElementById('loc-btn').click();
    if (act === 'audio') document.getElementById('mic-hold-btn').click();
    if (act === 'camera') openInAppCamera('photo');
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
  '❤️': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉 ☸️ ✡️ 🔯 🕎 ☯️ ☦️ 🛐 ⛎ ♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓ 🆔 ⚛️ 🉑 ☢️ ☣️ 📴 📳 🈶 🈚 🈸 🈺 🈷️ ✴️ 🆚 💮 🉐 ㊙️ ㊗️ 🈴 🈵 🈹 🈲 🅰️ 🅱️ 🆎 🆑 🅾️ 🆘 ❌ ⭕ 🛑 ⛔ 📛 🚫 💯 💢 ♨️ 🚷 🚯 🚳 🚱 🔞 📵 🚭 ❗ ❕ ❓ ❔ ‼️ ⁉️ 🔅 🔆 〽️ ⚠️ 🚸 🔱 ⚜️ 🔰 ♻️ ✅ 🈯 💹 ❇️ ✳️ ❎ 🌐 💠 Ⓜ️ 🌀 💤 🏧 🚾 ♿ 🅿️ 🈳 🈂️ 🛂 🛃 🛄 🛅 🚹 🚺 🚼 🚻 🚮 🎦 📶 🈁 🔣 ℹ️ 🔤 🔡 🔠 🆖 🆗 🆙 🆒 🆕 🆓 0️⃣ 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣ 8️⃣ 9️⃣ 🔟 🔢 #️⃣ *️⃣ ⏏️ ▶️ ⏸ ⏯ ⏹ ⏺ ⏭ ⏮ ⏩ ⏪ ⏫ ⏬ ◀️ 🔼 🔽 ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ ↙️ ↖️ ↕️ ↔️ ↪️ ↩️ ⤴️ ⤵️ 🔀 🔁 🔂 🔄 🔃 🎵 🎶 ➕ ➖ ➗ ✖️ ♾ 💲 💱 ™️ ©️ ®️ 〰️ ➰ ➿ 🔚 🔙 🔛 🔝 🔜 ✔️ ☑️ 🔘 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟤 🔺 🔻 🔸 🔹 🔶 🔷 🔳 🔲 ▪️ ▫️ ◾ ◽ ◼️ ◻️ 🟥 🟧 🟨 🟩 🟦 🟪 ⬛ ⬜ 🟫 🔈 🔇 🔉 🔊 🔔 🔕 📣 📢 👁️ 🗨️ 💬 💭 🗯️ ♠️ ♣️ ♥️ ♦️ 🃏 🎴 🀄 🕐 🕑 🕒 🕓 🕔 🕕 🕖 🕗 🕘 🕙 🕚 🕛'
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
    const when = s.ts ? new Date(s.ts).toLocaleString('ar-EG', { day: '2-digit', month: 'long' }) + ' الساعة ' + new Date(s.ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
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
  cl.onclick = async () => { tgClosePanels(); await setDoc(doc(db, 'users', me.uid), { starred: [] }, { merge: true }); if (myProfile) myProfile.starred = []; tgRenderSaved(); toast('اتمسحت'); };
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
    n.querySelectorAll('img').forEach((i) => { if (i.complete && i.naturalWidth === 0) broken = true; });
    const text = Array.from(n.childNodes).filter((c) => c.nodeType === 3).map((c) => c.textContent).join('').trim();
    const hasMedia = Array.from(imgs).some((i) => !(i.tagName === 'IMG' && i.complete && i.naturalWidth === 0));
    if (!text && !hasMedia) { n.hidden = true; n.dataset.tgChecked = '1'; return; }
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

  function setTab(name) {
    tabs.forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
    if (name === 'chats') show('#screen-home');
    else if (name === 'groups') { tgRenderGroups(); show('#screen-groups'); }
    else if (name === 'contacts') { tgRenderContacts(); show('#screen-contacts'); }
    else if (name === 'settings') { tgRenderSettings(); show('#screen-settings'); }
    else if (name === 'profile') show('#screen-profile');
  }
  tabs.forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  window.__shellTab = setTab;

  /* unread badge on the chat tab, and the avatar on the profile tab */
  function paintBadges() {
    const total = (allChats || []).reduce((n, c) => n + (((c.unread || {})[me.uid]) || 0), 0);
    const b = document.getElementById('tab-unread');
    if (b) { b.hidden = !total; b.textContent = total > 99 ? '99+' : String(total); }
    const gtotal = (allChats || []).filter((c) => c.type === 'group' || (c.members || []).length > 2)
      .reduce((n, c) => n + (((c.unread || {})[me.uid]) || 0), 0);
    const gb2 = document.getElementById('tab-groups-unread');
    if (gb2) { gb2.hidden = !gtotal; gb2.textContent = gtotal > 99 ? '99+' : String(gtotal); }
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
    const tags = new Set();
    (allChats || []).forEach((c) => { const t = (c.tag || {})[me.uid]; if (t) tags.add(t); });
    const unread = (allChats || []).filter((c) => (((c.unread || {})[me.uid]) || 0) > 0).length;
    const pills = [{ k: 'all', label: 'الكل', n: (allChats || []).length }];
    if (unread) pills.push({ k: 'unread', label: 'غير مقروء', n: unread });
    [...tags].forEach((t) => pills.push({ k: 'tag:' + t, label: t, n: (allChats || []).filter((c) => (c.tag || {})[me.uid] === t).length }));
    row.innerHTML = pills.map((p) =>
      '<button class="folder-pill' + ((chatTagFilter === 'all' && p.k === 'all' && !shellUnreadOnly) ? ' on' : '') + '" data-k="' + esc(p.k) + '" type="button">' +
      esc(p.label) + '<span class="cnt">' + p.n + '</span></button>').join('');
    row.querySelectorAll('.folder-pill').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.k;
      shellUnreadOnly = k === 'unread';
      chatTagFilter = k.indexOf('tag:') === 0 ? k.slice(4) : 'all';
      paintFolders();
      renderChats();
    }));
  }
  window.__paintFolders = paintFolders;

  /* the groups block that sits between the stories and the chats */
  function paintGroupsBlock() {
    const box = document.getElementById('home-groups');
    if (!box) return;
    const groups = (allChats || []).filter((c) => c.type === 'group' || (c.members || []).length > 2);
    if (!groups.length) { box.innerHTML = ''; return; }
    const cards = groups.slice(0, 12).map((c) => {
      const name = c.name || 'جروب';
      const unread = ((c.unread || {})[me.uid] || 0);
      return '<button class="hg-card" data-id="' + esc(c.id) + '" type="button">' +
        (unread ? '<span class="hg-badge">' + unread + '</span>' : '') +
        '<span class="hg-av">' + esc(initial(name)) + '</span>' +
        '<span class="hg-name">' + esc(name) + '</span></button>';
    }).join('');
    box.innerHTML = '<div class="hg-head"><b>الجروبات</b><button id="hg-all" type="button">الكل (' + groups.length + ')</button></div>' +
      '<div class="hg-row">' + cards + '</div>';
    box.querySelectorAll('.hg-card').forEach((b) => b.addEventListener('click', () => {
      const c = groups.find((g) => g.id === b.dataset.id);
      if (c && typeof openChat === 'function') openChat(c.id, null, c.name || 'جروب', null);
    }));
    const all = document.getElementById('hg-all');
    if (all) all.addEventListener('click', () => setTab('groups'));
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

  /* the floating new-chat button */
  const fab = document.getElementById('fab-new');
  if (fab) fab.addEventListener('click', () => { const b = document.getElementById('new-chat-btn'); if (b) b.click(); });

  /* contacts tab: every registered account in the app, plus the phone's own address book.
     The directory is read straight from users/{uid} (any signed-in account may read it);
     a person who set «الظهور» to chats-only shows up only to people they already talk to. */
  let DIR = { at: 0, rows: [] };
  function talkedTo(uid) {
    return (allChats || []).some((c) => (c.members || []).indexOf(uid) >= 0);
  }
  async function loadDirectory(force) {
    if (!force && DIR.rows.length && Date.now() - DIR.at < 60000) return DIR.rows;
    let rows = [];
    try {
      const snap = await getDocs(query(collection(db, 'users'), limit(300)));
      snap.forEach((d) => {
        const u = d.data() || {};
        const uid = d.id;
        if (!uid || uid === me.uid) return;
        const phone = normPhone(u.phone || '');
        const name = (u.name || '').trim();
        if (!name && !phone) return;                       // a bare shell document, nothing to show
        if (u.visibility === 'chats' && !talkedTo(uid)) return;
        rows.push({ uid, name: name || prettyPhone(phone), phone, photoURL: u.photoURL || '', onApp: true, lastSeen: u.lastSeen || null });
      });
    } catch (e) { console.warn('directory', e); }
    rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    DIR = { at: Date.now(), rows };
    return rows;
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
    pic.className = 'pic';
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
    row.addEventListener('click', async () => {
      if (c.uid) {
        const id = [me.uid, c.uid].sort().join('_');
        rememberContact(c.uid);
        try {
          await setDoc(doc(db, 'chats', id), { members: [me.uid, c.uid].sort(), createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastMessage: '' }, { merge: true });
        } catch (e) { console.warn('open chat', e); }
        openChat(id, c.uid, c.name || prettyPhone(c.phone));
      } else {
        openModal('مش على D CHAT', '<p class="muted small">' + esc(c.name || '') + ' — ' + prettyPhone(c.phone) + ' مش مسجل في التطبيق. عايز تدعوه؟</p>', 'ابعت دعوة', async () => {
          closeModal();
          await setDoc(doc(db, 'users', me.uid), { invites: arrayUnion({ phone: c.phone, name: c.name || '', at: Date.now() }) }, { merge: true });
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
  async function tgRenderContacts() {
    const list = document.getElementById('contacts-list');
    if (!list) return;
    const q = ((document.getElementById('contacts-search') || {}).value || '').trim().toLowerCase();
    const qd = digits(q);
    list.innerHTML = '<p class="muted small" style="padding:18px;text-align:center">بجيب جهات الاتصال…</p>';
    const [dir] = await Promise.all([loadDirectory(false)]);
    const known = new Map(dir.map((u) => [u.phone, u]));
    const dev = deviceContacts().filter((c) => !known.has(c.phone));
    const match = (c) => !q || (c.name || '').toLowerCase().indexOf(q) >= 0 || (qd.length >= 3 && c.phone.indexOf(qd) >= 0);
    const onApp = dir.filter(match);
    const onPhone = dev.filter(match);
    list.innerHTML = '';
    if (!onApp.length && !onPhone.length) {
      list.innerHTML = '<p class="muted small" style="padding:18px;text-align:center">' + (q ? 'مفيش حد بالاسم ده' : 'مفيش حد لسه — أول ما حد يسجل في التطبيق هتلاقيه هنا') + '</p>';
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
  /* groups tab: only his group chats, with their own unread count */
  function tgRenderGroups() {
    const list = document.getElementById('groups-list');
    if (!list) return;
    const q = ((document.getElementById('groups-search') || {}).value || '').trim();
    const groups = (allChats || []).filter((c) => c.type === 'group' || (c.members || []).length > 2);
    list.innerHTML = '';
    if (!groups.length) { list.innerHTML = '<p class="muted small" style="padding:18px;text-align:center">لسه مفيش جروبات</p>'; return; }
    groups.forEach((c) => {
      const name = c.name || 'جروب';
      if (q && name.indexOf(q) < 0) return;
      const unread = ((c.unread || {})[me.uid] || 0);
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<div class="pic">' + esc(initial(name)) + '</div><div class="body"><div class="name">' + esc(name) + '</div>' +
        '<div class="prev muted small">' + esc(c.lastMessage || '') + '</div></div>' +
        (unread ? '<span class="badge">' + unread + '</span>' : '');
      row.addEventListener('click', () => { if (typeof openChat === 'function') openChat(c.id, null, name, null); });
      list.appendChild(row);
    });
  }
  window.__tgRenderGroups = tgRenderGroups;
  const gs = document.getElementById('groups-search');
  if (gs) gs.addEventListener('input', tgRenderGroups);
  const gb = document.getElementById('groups-back');
  if (gb) gb.addEventListener('click', () => setTab('chats'));
  const gn = document.getElementById('groups-new');
  if (gn) gn.addEventListener('click', () => { const b = document.getElementById('new-group-row'); if (b) { setTab('chats'); b.click(); } });

  window.__tgRenderContacts = tgRenderContacts;
  const cs = document.getElementById('contacts-search');
  if (cs) cs.addEventListener('input', tgRenderContacts);
  const cb = document.getElementById('contacts-back');
  if (cb) cb.addEventListener('click', () => setTab('chats'));
  const cn = document.getElementById('contacts-new');
  if (cn) cn.addEventListener('click', () => { const b = document.getElementById('new-chat-btn'); if (b) b.click(); });

  /* settings screen: every row does something real */
  function modal(title, body, okLabel, onOk) {
    openModal(title, body, okLabel || 'تمام', onOk || (() => closeModal()));
  }
  function tgRenderSettings() {
    const list = document.getElementById('settings-list');
    if (!list) return;
    const rows = [
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-6 1.8-6 4v2h12v-2c0-2.2-2.7-4-6-4z"/>', t: 'الحساب', s: 'الاسم، الرقم، الصورة', go: () => show('#screen-profile') },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2z"/>', t: 'إعدادات المحادثات', s: 'الخلفية، الوضع الليلي، المؤثرات', go: () => openProfileModal() },
      { c: '#37b96b', i: '<path fill="currentColor" d="M12 2a7 7 0 0 0-7 7v3l-2 4h18l-2-4V9a7 7 0 0 0-7-7zm0 20a3 3 0 0 0 3-3H9a3 3 0 0 0 3 3z"/>', t: 'الخصوصية والأمان', s: 'القفل، علامة القراءة، مين يبعتلك', go: () => openProfileModal() },
      { c: '#e5484d', i: '<path fill="currentColor" d="M12 3a5 5 0 0 0-5 5v4L5 16h14l-2-4V8a5 5 0 0 0-5-5zm0 18a2.5 2.5 0 0 0 2.4-2H9.6A2.5 2.5 0 0 0 12 21z"/>', t: 'الإشعارات', s: 'الأصوات، الإشعارات', go: async () => { await askNotifications(); const st = (typeof Notification !== 'undefined') ? Notification.permission : 'غير معروف'; modal('الإشعارات', '<p class="muted small">حالة إذن الإشعارات على الجهاز: ' + esc(st) + '</p><p class="muted small">لو مقفولة، افتح إعدادات الموبايل واسمح للإشعارات من هناك.</p>'); } },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7z"/><path fill="currentColor" d="M12 3v9h9A9 9 0 0 0 12 3z"/>', t: 'البيانات والتخزين', s: 'المساحة المستخدمة على الجهاز', go: () => { let n = 0; try { for (const k in localStorage) if (Object.prototype.hasOwnProperty.call(localStorage, k)) n += (localStorage[k] || '').length; } catch (e) {} modal('البيانات والتخزين', '<p class="muted small">بيانات محفوظة على الجهاز: ' + Math.round(n / 1024) + ' كيلوبايت</p><p class="muted small">الصور والفيديوهات بتتحفظ في المحادثات نفسها، مش على الجهاز.</p>'); } },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', t: 'مجلدات المحادثات', s: 'فلترة المحادثات', go: () => { setTab('chats'); const r = document.getElementById('folder-row'); if (r) r.scrollIntoView({ block: 'nearest' }); toast('المجلدات فوق قايمة المحادثات'); } },
      { c: '#2bb3c0', i: '<path fill="currentColor" d="M4 5h16v10H4zM2 17h20v2H2z"/>', t: 'الأجهزة', s: 'الجهاز اللي فاتح عليه', go: () => modal('الأجهزة', '<p class="muted small">' + esc(String(navigator.userAgent).slice(0, 110)) + '</p><p class="muted small">ده الجهاز الوحيد اللي فاتح عليه الحساب دلوقتي.</p>') },
      { c: '#f0a13a', i: '<path fill="currentColor" d="M13 2 3 14h7l-1 8 10-12h-7z"/>', t: 'توفير الطاقة', s: 'توفير البيانات في الوسائط', go: () => { const on = localStorage.getItem('dataSaver') === '1'; localStorage.setItem('dataSaver', on ? '0' : '1'); toast(on ? 'توفير البيانات اتقفل' : 'توفير البيانات اتفتح'); } },
      { c: '#4f8ef7', i: '<path fill="currentColor" d="M7 3h10a2 2 0 0 1 2 2v16l-7-4-7 4V5a2 2 0 0 1 2-2z"/>', t: 'الرسائل المحفوظة', s: 'كل اللي حفظته', go: () => { const b = document.getElementById('saved-btn'); if (b) b.click(); } },
      { c: '#37b96b', i: '<path fill="currentColor" d="M3 4h18v4H3zM5 9h14v11H5zm4 3v2h6v-2z"/>', t: 'الأرشيف', s: 'المحادثات المؤرشفة', go: () => { const b = document.getElementById('archive-btn'); if (b) b.click(); } },
      { c: '#e5484d', i: '<path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .8-.2 1l-2.3 2.2z"/>', t: 'سجل المكالمات', s: 'كل مكالماتك', go: () => { const b = document.getElementById('home-calllog'); if (b) b.click(); } },
      { c: '#9b59d0', i: '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2c1.2 0 2.4 1.6 3.1 4H8.9C9.6 5.6 10.8 4 12 4zM4.3 9h3.2c-.2 1-.3 2-.3 3s.1 2 .3 3H4.3a8 8 0 0 1 0-6zm.9 8h3.2c.5 1.7 1.3 3 2.1 3.6A8 8 0 0 1 5.2 17zm3.2-10H5.2a8 8 0 0 1 5.3-3.6C9.7 4 8.9 5.3 8.4 7zm3.6 13c-1.2 0-2.4-1.6-3.1-4h6.2c-.7 2.4-1.9 4-3.1 4zm3.6-6H8.4a11 11 0 0 1 0-6h7.2a11 11 0 0 1 0 6zm.4 2h3.2a8 8 0 0 1-5.3 3.6c.8-.6 1.6-1.9 2.1-3.6zm.4-8c-.5-1.7-1.3-3-2.1-3.6A8 8 0 0 1 19.7 7h-3.2zM19.7 9a8 8 0 0 1 0 6h-3.2c.2-1 .3-2 .3-3s-.1-2-.3-3h3.2z"/>', t: 'اللغة', s: 'العربية', go: () => modal('اللغة', '<p class="muted small">التطبيق بالعربي دلوقتي. الإنجليزي لسه مش متبني.</p>') }
    ];
    list.innerHTML = '<div class="settings-card" id="settings-card"></div>';
    const card = document.getElementById('settings-card');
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
    if (ph) ph.textContent = prettyPhone((myProfile && myProfile.phone) || '');
    if (id) id.textContent = me.uid.slice(0, 10);
    if (us) us.textContent = '@' + String(me.uid).slice(0, 8).toLowerCase();
  }
  /* own profile shows the three pills; a peer's profile keeps the call/mute actions */
  function paintProfileMode() {
    const pills = document.getElementById('prof-pills');
    const acts = document.querySelector('#screen-profile .prof-actions');
    if (!pills || !acts) return;
    const mine = !window.__viewingUid || window.__viewingUid === me.uid;
    pills.hidden = !mine;
    acts.hidden = mine;
  }
  window.__paintProfileMode = paintProfileMode;
  const pp = document.getElementById('pill-photo');
  if (pp) pp.addEventListener('click', () => { openProfileModal(); setTimeout(() => { const b = document.getElementById('pick-photo'); if (b) b.click(); }, 400); });
  const pe = document.getElementById('pill-edit');
  if (pe) pe.addEventListener('click', () => openProfileModal());
  const ps = document.getElementById('pill-settings');
  if (ps) ps.addEventListener('click', () => { setTab('settings'); });
  setInterval(() => { try { paintProfileMode(); } catch (e) {} }, 2000);

  /* counters and the two tabs, built from the account's own data only */
  async function paintProfileStats() {
    if (!me) return;
    const self = (allChats || []).find((c) => (c.members || []).length === 1 && c.members[0] === me.uid);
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
    const set = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
    set('cnt-media', media); set('cnt-files', files); set('cnt-links', links);
    window.__profPosts = posts.slice(0, 20);
    window.__profArch = (allChats || []).filter((c) => (c.archived || {})[me.uid]).map((c) => ({ text: c.title || c.name || 'محادثة', ts: (c.lastAt && c.lastAt.toMillis) ? c.lastAt.toMillis() : 0 }));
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
      d.innerHTML = esc(String(it.text).slice(0, 140)) + '<span class="when">' + (it.ts ? new Date(it.ts).toLocaleDateString('ar-EG', { day: '2-digit', month: 'long' }) : '') + '</span>';
      box.appendChild(d);
    });
  }
  window.__paintProfileStats = paintProfileStats;
  document.querySelectorAll('#prof-tabs .prof-tab').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#prof-tabs .prof-tab').forEach((x) => x.classList.toggle('on', x === b));
    paintProfList(b.dataset.t);
  }));
  setInterval(() => { try { if (document.getElementById('screen-profile').classList.contains('active')) paintProfileStats(); } catch (e) {} }, 6000);

  window.__paintProfileInfo = paintProfileInfo;
  setInterval(() => { try { paintProfileInfo(); } catch (e) {} }, 3000);
  setTimeout(() => { try { paintProfileInfo(); } catch (e) {} }, 1200);

  setTimeout(() => { try { paintFolders(); paintBirthday(); paintGroupsBlock(); } catch (e) {} }, 3000);
  setInterval(() => { try { paintGroupsBlock(); } catch (e) {} }, 4000);
  const ds = document.getElementById('drawer-story-add');
  if (ds) ds.addEventListener('click', () => { if (typeof addStory === 'function') addStory(); });
  setInterval(() => { try { paintFolders(); } catch (e) {} }, 15000);
})();
