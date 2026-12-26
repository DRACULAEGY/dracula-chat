// فحص محلي لمفتاح مشروع الفحص (?proj=qa)
const fs = require('fs');
const src = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  let d = 0; const j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
}
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const PROD = { projectId: 'dracula-chat' };
const QA = { projectId: 'dchat-qa' };
let window = { __DC_QA_CONFIG: null };
let location = { search: '', hostname: 'dracula-chat.web.app' };
globalThis.PROD_FIREBASE_CONFIG = PROD;
globalThis.QA_FIREBASE_CONFIG = null;
eval(grab('pickFirebaseConfig'));
t('بدون باراميتر → الإنتاج', pickFirebaseConfig().cfg.projectId === 'dracula-chat' && pickFirebaseConfig().qa === false);
location = { search: '?proj=qa', hostname: 'dracula-chat.web.app' };
window.__DC_QA_CONFIG = null; globalThis.QA_FIREBASE_CONFIG = null;
t('?proj=qa بدون config → إنتاج + تنبيه', (() => { const r = pickFirebaseConfig(); return r.cfg.projectId === 'dracula-chat' && r.missing === true; })());
window.__DC_QA_CONFIG = QA; globalThis.QA_FIREBASE_CONFIG = QA;
t('?proj=qa مع config → مشروع الفحص', (() => { const r = pickFirebaseConfig(); return r.cfg.projectId === 'dchat-qa' && r.qa === true; })());
location = { search: '', hostname: 'qa.dracula-chat.web.app' };
t('دومين qa. → مشروع الفحص', pickFirebaseConfig().qa === true);
location = { search: '', hostname: 'dracula-chat.web.app' };
t('الدومين العادي → إنتاج', pickFirebaseConfig().qa === false);
t('qa-config.js موجود ومربوط في index.html', fs.existsSync('/home/sandbox/dc/web/qa-config.js') && fs.readFileSync('/home/sandbox/dc/web/index.html', 'utf8').includes('qa-config.js'));
t('مفتاح الإنتاج زي ما هو', /apiKey: "AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY"/.test(src));
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
