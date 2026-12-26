// فيكستشر محلي: بياخد دوال المقارنة من app.js نفسه ويجربها (من غير شبكة)
const fs = require('fs');
const src = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
function grab(name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
eval(grab('docDiffLines')); eval(grab('docDiffStats'));
let pass = 0, fail = 0;
const t = (n, c, extra) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, extra === undefined ? '' : JSON.stringify(extra)); } };
const A = 'سطر ١\nسطر ٢\nسطر ٣\nسطر ٤';
const B = 'سطر ١\nسطر ٢ معدّل\nسطر ٣\nسطر ٥';
const rows = docDiffLines(A, B);
const st = docDiffStats(rows);
t('عدد الأسطر = max(A,B) + التعديلات', rows.length === 6, rows.length);
t('سطر مشترك واحد على الأقل', st.same >= 2, st);
t('في سطر متشال', st.del === 2, st.del);
t('في سطر متضاف', st.add === 2, st.add);
t('الأسطر المشتركة بترتيبها', rows.filter(r => r.k === '=').map(r => r.s).join('|') === 'سطر ١|سطر ٣', rows.filter(r => r.k === '=').map(r => r.s));
t('نص فاضي vs نص', docDiffStats(docDiffLines('', 'أ\nب')).add === 2, docDiffStats(docDiffLines('', 'أ\nب')));
t('متطابقين', docDiffStats(docDiffLines(A, A)).changed === 0, docDiffStats(docDiffLines(A, A)));
t('نص عربي طويل متطابق', docDiffStats(docDiffLines('مرحبا بالعالم\n'.repeat(200), 'مرحبا بالعالم\n'.repeat(200))).changed === 0);
t('أداء: ٣٠٠ سطر', (() => { const a = Array.from({length:300},(_,i)=>'ل'+i).join('\n'); const b = a.replace('ل150','ل١٥٠'); const t0=Date.now(); const r=docDiffLines(a,b); return Date.now()-t0 < 1500 && docDiffStats(r).changed === 2; })());
t('السطر الجديد بيظهر بعلامة +', rows.some(r => r.k === '+' && r.s === 'سطر ٥'), rows);
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
