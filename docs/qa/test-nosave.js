// فيكستشر محلي لـ«منع حفظ المحتوى»: دوم وهمي بسيط + الدالة من app.js نفسه
const fs = require('fs');
const src = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0; const j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
  throw new Error('unbalanced');
}
const listeners = {};
const toasts = [];
const document = {
  addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
  querySelector: (s) => (s === '#messages' ? {} : null),
};
const window = { getSelection: () => ({ toString: () => global.__sel || '' }) };
const toast = (m) => toasts.push(m);
const ux = { nosave: false };
let noSaveWired = false;
eval(grab('applyNoSave'));
applyNoSave(true);
ux.nosave = true;
applyNoSave(true); // النداء التاني مايضيفش مستمعين جداد

let pass = 0, fail = 0;
const t = (n, c, extra) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, extra === undefined ? '' : JSON.stringify(extra)); } };
const fire = (type, target, extra) => {
  let prevented = false;
  const ev = Object.assign({ target, preventDefault: () => { prevented = true; } }, extra || {});
  (listeners[type] || []).forEach((fn) => fn(ev));
  return prevented;
};
const inside = { closest: (s) => (s.includes('#messages') ? {} : null), tagName: 'DIV' };
const outside = { closest: () => null, tagName: 'DIV' };

t('المستمعين اتسجلوا مرة واحدة بس', listeners.contextmenu.length === 1 && listeners.copy.length === 1, Object.keys(listeners).map(k => k + ':' + listeners[k].length));
t('قفل — الضغط المطول جوه الرسايل', fire('contextmenu', inside) === true);
t('قفل — الضغط المطول بره الرسايل عادي', fire('contextmenu', outside) === false);
ux.nosave = false;
t('مقفول — الضغط المطول شغال عادي', fire('contextmenu', inside) === false);
ux.nosave = true;
t('قفل — سحب صورة ممنوع', fire('dragstart', { tagName: 'IMG', closest: () => null }) === true);
t('قفل — سحب نص عادي مش ممنوع', fire('dragstart', { tagName: 'SPAN', closest: () => null }) === false);
global.__sel = 'نص محدد';
t('قفل — النسخ ممنوع', fire('copy', inside) === true && toasts.length >= 1, toasts);
const before = toasts.length;
fire('keydown', inside, { key: 'PrintScreen' });
t('قفل — طباعة الشاشة بتنبّه', toasts.length === before + 1, toasts.slice(-1));
ux.nosave = false;
global.__sel = 'نص';
t('مقفول — النسخ شغال', fire('copy', inside) === false);
t('ستايل القفل موجود في style.css', /\.dc-nosave #messages[^}]*user-select:none/.test(fs.readFileSync('/home/sandbox/dc/web/style.css', 'utf8')));
t('المفتاح في UX_DEFAULT', /nosave: false/.test(src));
t('سطر الإعدادات موجود', src.includes("toggleUx('nosave', 'منع حفظ المحتوى')"));
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
