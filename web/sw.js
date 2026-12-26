// Minimal service worker: makes the site installable and keeps the shell working offline.
// Network first for everything on our own origin, cache only as a fallback, so a deploy is never
// pinned behind a stale copy. Cross-origin traffic (Firebase, Google) is never touched.
//
// Cache keys are version-free on purpose: the page requests the scripts with a cache-busting query,
// the cache stores them under their bare path, and every new deploy overwrites that same key. An
// offline load can therefore never be handed the previous build, and no per-version entry exists
// that could go stale. Matching is exact on the normalised key, never loose on the query string.
const CACHE = 'dchat-v20';
const CORE = ['/', '/index.html', '/style.css', '/app.js', '/manifest.webmanifest',
  '/icon-192.png', '/icon-512.png', '/icon-512-maskable.png'];

const keyFor = (req) => {
  const u = new URL(req.url);
  return u.origin + u.pathname;
};

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/__/')) return;
  const isAsset = /\.(css|js|png|webmanifest|html)$/.test(url.pathname) || url.pathname === '/';
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && isAsset) {
          const copy = res.clone();
          const key = keyFor(req);
          caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(keyFor(req)).then((hit) => {
        if (hit) return hit;
        // a page we have never cached can still open the shell; a missing script or stylesheet
        // must not be answered with HTML, which would only look like a broken app.
        if (req.mode === 'navigate') return caches.match('/index.html');
        return Response.error();
      }))
  );
});

/* ---------- الرد من الإشعار ---------- */
/* الإشعار بيطلع من الـservice worker عشان يبقى فيه زرار «رد»، والرد بيرجع للصفحة
   اللي بتبعته بنفس مسار الإرسال (مع الطابور لو النت قطع). */
self.addEventListener('notificationclick', (event) => {
  const data = (event.notification && event.notification.data) || {};
  event.notification.close();
  const text = (event.reply || '').trim();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const target = all.find((c) => c.focused) || all[0];
    if (text && data.chatId) {
      if (target) { target.postMessage({ type: 'dchat-reply', chatId: data.chatId, text }); return; }
      return;
    }
    if (target) { target.postMessage({ type: 'dchat-open', chatId: data.chatId || '' }); target.focus(); return; }
    if (data.chatId) await self.clients.openWindow('/?chat=' + encodeURIComponent(data.chatId));
  })());
});
