// فيكستشر محلي لمنطق «تنبيه استهلاك البيانات» — بدون دوم وبدون شبكة
const fs = require('fs');
const src = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0; const j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
  throw new Error('unbalanced ' + name);
}
const store = {};
const localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
const ux = { dataAlert: 0 };
let USAGE_KEY = 'dchat.usage.v1';
const now = new Date(2026, 11, 25, 22, 0, 0).getTime();
eval(grab('usageTodayKey')); eval(grab('usageLoad')); eval(grab('usageSave'));
eval(grab('usageSetChat')); eval(grab('usageTotalBytes')); eval(grab('usageTotalMb'));
eval(grab('usageLimitMb')); eval(grab('usageCrossed'));

let pass = 0, fail = 0;
const t = (n, c, extra) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, extra === undefined ? '' : JSON.stringify(extra)); } };

let st = usageLoad(now);
t('بداية نضيفة', st.day === '2026-12-25' && usageTotalBytes(st) === 0, st);
t('زيادة محادثة', usageSetChat(st, 'c1', 10 * 1048576) === true);
t('نفس الرقم مايزيدش', usageSetChat(st, 'c1', 10 * 1048576) === false);
t('رقم أقل ماينقصش', usageSetChat(st, 'c1', 5 * 1048576) === false && usageTotalBytes(st) === 10 * 1048576);
usageSave(st);
t('اتحفظ ورجع', usageTotalMb(usageLoad(now)) === 10);
t('حد مقفول ماينبهش', usageCrossed(st, 0) === false);
t('تحت الحد ماينبهش', usageCrossed(st, 50) === false);
t('عدّى الحد ينبه', usageCrossed(st, 5) === true);
t('التنبيه مرة واحدة بس', usageCrossed(st, 5) === false);
t('محادثة تانية بتتجمع', usageSetChat(st, 'c2', 45 * 1048576) === true && usageTotalMb(st) === 55);
t('يوم جديد بيبدأ من صفر', (() => { const st2 = usageLoad(new Date(2026, 11, 26, 1, 0, 0).getTime()); return st2.day === '2026-12-26' && usageTotalBytes(st2) === 0 && st2.alerted === 0; })());
t('الحد بيتقري من الإعدادات', (() => { ux.dataAlert = 100; return usageLimitMb() === 100; })());
t('سطر الإعدادات موجود', src.includes("t: 'تنبيه استهلاك البيانات'"));
t('المفتاح في UX_DEFAULT', /dataAlert: 0/.test(src));
t('النداء مربوط بلقطة الرسايل', src.includes('usageScanChat(chatId, docs)'));
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
