// فيكستشر محلي لبانر «مش قادر أوصل للسيرفر» + تغطية كل الاشتراكات
const fs = require('fs');
const src = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0; const j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
  throw new Error('unbalanced');
}
// ---- دوم وهمي بسيط
class El {
  constructor(tag) { this.tagName = (tag || 'div').toUpperCase(); this.children = []; this.listeners = {}; this.className = ''; this.id = ''; this._text = ''; }
  appendChild(c) { this.children.push(c); c.parent = this; if (c.id) byId[c.id] = c; return c; }
  replaceChildren() { this.children = []; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  classList = { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } };
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() { (this.listeners.click || []).forEach((f) => f()); }
}
const byId = {};
const document = {
  createElement: (t) => new El(t),
  getElementById: (id) => byId[id] || null,
  body: new El('body'),
};
const toast = () => {};
const navigator = { onLine: true };
const window = { addEventListener: () => {} };
let me = { uid: 'u1' }, activeChat = null, storiesLoaded = false;
const watchChats = () => { watched++; }; let watched = 0;
const watchStories = () => {};
const subscribeMessages = () => {};
const initCalls = () => {};
const onSnapshot = (...a) => { registered.push(a); return () => {}; };
const registered = [];
eval(grab('hhmm')); eval(grab('renderServerBanner')); eval(grab('markServerOk')); eval(grab('markServerDown')); eval(grab('retryServerNow'));
globalThis.serverState = { down: false, lastOkAt: 0, reason: '', lastRetryAt: 0 };
const serverState = globalThis.serverState;
eval(grab('listen'));

let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };

t('بانر مخفي في البداية', (() => { renderServerBanner(); const b = document.getElementById('server-bar'); return !b || !b.classList.contains('on'); })());
markServerDown({ code: 'resource-exhausted' });
const bar = document.getElementById('server-bar');
t('البانر ظهر لما السيرفر رفض', !!bar && bar.classList.contains('on'));
t('نص البانر بيقول مش قادر أوصل', /مش قادر أوصل للسيرفر/.test(bar.textContent), bar.textContent);
t('فيه زرار «حدّث»', bar.children.some((c) => c.tagName === 'BUTTON' && c.textContent === 'حدّث'));
t('مفيش كلمة «مفيش نت» في بانر السيرفر', !/مفيش نت/.test(bar.textContent), bar.textContent);
markServerOk();
t('البانر اختفى لما رجع الاتصال', !document.getElementById('server-bar').classList.contains('on'));
t('وقت آخر تحديث بيتسجل', serverState.lastOkAt > 0);
// أوفلاين: بانر السيرفر مايظهرش (بانر النت هو اللي بيظهر)
navigator.onLine = false; markServerDown({ code: 'unavailable' }); renderServerBanner();
t('وانت أوفلاين بانر السيرفر مايظهرش', !document.getElementById('server-bar').classList.contains('on'));
navigator.onLine = true; renderServerBanner();
t('لما النت يرجع البانر يرجع', document.getElementById('server-bar').classList.contains('on'));
// زرار حدّث
const before = watched;
document.getElementById('server-bar').children.find((c) => c.tagName === 'BUTTON').click();
t('زرار «حدّث» بيعيد الاشتراكات', watched === before + 1 && serverState.down === false, { watched, down: serverState.down });
// listen بتمرر error callback
registered.length = 0;
const un = listen({}, (snap) => {});
t('listen بتبعت ٤ أرجومنتس (ref, next, error)', registered[0] && registered[0].length === 3, registered[0] && registered[0].length);
registered.length = 0;
listen({}, { includeMetadataChanges: true }, (snap) => {});
t('listen بتشتغل مع options', registered[0] && registered[0].length === 4, registered[0] && registered[0].length);
// كل الاشتراكات في الملف بقت listen
const sites = (src.match(/\blisten\(/g) || []).length;
const raw = (src.match(/\bonSnapshot\(/g) || []).length;
t('١٣ موقع اشتراك كلهم listen', sites >= 14, { listen: sites, onSnapshot: raw });
const listenBody = grab('listen');
const insideListen = (listenBody.match(/\bonSnapshot\(/g) || []).length;
t('onSnapshot مابيتنادى مباشرة إلا جوه listen', raw === insideListen && insideListen >= 1, { raw, insideListen });
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
