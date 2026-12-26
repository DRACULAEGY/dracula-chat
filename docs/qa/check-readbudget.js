// فحوص ثابتة لخطة تقليل القراءات (بدون شبكة)
const fs = require('fs');
const app = fs.readFileSync('/home/sandbox/dc/web/app.js', 'utf8');
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
t('كاش دائم IndexedDB مفعّل', /initializeFirestore\(app, \{ localCache: persistentLocalCache/.test(app));
t('مدير تابات متعدد', /persistentMultipleTabManager\(\)/.test(app));
t('قايمة المحادثات ٣٠', /members', 'array-contains', me\.uid\), limit\(30\)/.test(app));
t('الترقيم لسه شغال', /chatsHasMore = snap\.docs\.length >= 30/.test(app));
t('الرسايل ٤٠', /let msgPage = 40;/.test(app) && /msgPage = 40;/.test(app));
t('«حمّل الأقدم» لسه موجود', /msgPage \|\| 300\) \+ 400/.test(app));
t('الستوري مش بيتحمّل عند الفتح', !/watchChats\(\);\s*\n\s*watchStories\(\);/.test(app));
t('الستوري بيتحمّل عند الطلب', /function loadStories\(\)/.test(app) && /loadStories\(\); toast\('بنحمّل الستوري…'\)/.test(app));
t('وقفة اشتراكات في الخلفية', /bgPaused/.test(app) && /document\.visibilityState === 'hidden'/.test(app));
t('عدّاد القراءات موجود', /function readStatsLine\(\)/.test(app) && /countReads\(/.test(app));
t('العدّاد في شاشة التشخيص', /قراءات الجلسة/.test(app));
t('getDocFromServer لسه مستخدم للمحتاج حداثة', /getDocFromServer\(/.test(app));
console.log('RESULT', pass + '/' + (pass + fail), fail ? 'FAIL' : 'PASS');
process.exit(fail ? 1 : 0);
