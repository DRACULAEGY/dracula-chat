"""بروتوكول القياس الموحد — إلزامي لأي فيكستشر لايف.

القواعد:
1) كونتي��ست نضيف لكل رن (بروفايل متصفح جديد).
2) Pre-flight قبل أي سيناريو: الطابور فاضي · معرّف المحادثة معروف · النت متصل. أي شرط مش متحقق → الرن يتلغي.
3) كل فحص مرتين ورا بعض على نفس النسخة. PASS بس لو الاتنين متفقين، وأي اختلاف = «غير حاسم».
4) كل نتيجة تتسجل بالـuid والـchat id وطول الطابور وإصدار app.js.
"""
import json, os, subprocess, tempfile, time, urllib.request as u, random

RESULTS = '/workspace/dchat-profile-qa/results.jsonl'
SITE = os.environ.get('DC_SITE') or 'https://dracula-chat.web.app/'

class SkipRun(Exception):
    """الرن ملغي: شرط من شروط الـpre-flight مش متحقق."""

class CheckError(Exception):
    """عيب في كود الفحص نفسه (مش في التطبيق): استثناء من الـassert، قراءة خارج أوريجن التطبيق،
    أو خطأ في الفيكستشر. بيتصنّف «خطأ فحص» ومابيتحسبش «فاشل»."""

def live_version():
    try:
        html = u.urlopen(SITE + 'index.html?ts=%d' % time.time_ns(), timeout=15).read().decode('utf-8', 'ignore')
        import re
        m = re.search(r'app\.js\?v=(\d+)', html)
        return m.group(1) if m else 'unknown'
    except Exception:
        return 'unknown'

def fresh_profile(tag='probe'):
    return tempfile.mkdtemp(prefix='dc-%s-' % tag)

def launch(profile, port=None):
    port = port or (13100 + random.randint(0, 200))
    p = subprocess.Popen(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu',
                          '--disable-dev-shm-usage', '--remote-debugging-port=%d' % port,
                          '--user-data-dir=' + profile, 'about:blank'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws = None
    for _ in range(90):
        try:
            for x in json.load(u.urlopen('http://127.0.0.1:%d/json/list' % port, timeout=2)):
                if x['type'] == 'page':
                    ws = x['webSocketDebuggerUrl']
        except Exception:
            pass
        if ws:
            break
        time.sleep(.2)
    if not ws:
        p.kill()
        raise SkipRun('المتصفح مافتحش')
    return p, ws

def preflight(c, chat_id=None):
    """بيرجع dict بالسياق، أو يرمي SkipRun."""
    q = c.ev("(()=>{const ks=Object.keys(localStorage).filter(k=>k.indexOf('outbox:')===0);return ks.reduce((a,k)=>a+JSON.parse(localStorage.getItem(k)||'[]').length,0)})()")
    if not isinstance(q, int):
        raise SkipRun('مقدرتش أقرا الطابور')
    if q != 0:
        raise SkipRun('الطابور مش فاضي (%s)' % q)
    online = c.ev("navigator.onLine")
    if online is not True:
        raise SkipRun('الجهاز مش متصل')
    cid = chat_id or c.ev("(()=>{const r=document.querySelector('[data-chat-id]');return r?r.getAttribute('data-chat-id'):''})()")
    if not cid:
        raise SkipRun('مفيش محادثة معروفة')
    uid = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dchat.session.v1.')===0);if(k)return k.slice('dchat.session.v1.'.length);const m=Object.keys(localStorage).find(x=>x.indexOf('firebase:authUser:')===0);if(m){const j=JSON.parse(localStorage.getItem(m)||'{}');return (j.uid||'')}return ''}catch(e){return ''}})()") or 'unknown'
    return {'queue': q, 'chat_id': cid, 'uid': uid, 'online': True}

def classify(run1, run2):
    """run1/run2: dict اسم→bool. بيرجع (تصنيف، تفاصيل)."""
    if isinstance(run1, dict) and run1.get('__check_error') or isinstance(run2, dict) and run2.get('__check_error'):
        return 'خطأ فحص', str((run1 or {}).get('__check_error') or (run2 or {}).get('__check_error'))
    if run1 is None or run2 is None:
        return 'متختبرش', 'رن ملغي أو مكتملش'
    if set(run1) != set(run2):
        return 'متختبرش', 'الفحوص مختلفة بين الرنين'
    diff = [k for k in run1 if bool(run1[k]) != bool(run2[k])]
    if diff:
        return 'غير حاسم', 'الرنين اختلفوا في: ' + '، '.join(diff)
    if all(bool(v) for v in run1.values()):
        return 'مقاس', 'الرنين اتفقوا على النجاح (%d فحص)' % len(run1)
    bad = [k for k, v in run1.items() if not bool(v)]
    return 'فاشل', 'الرنين اتفقوا على الفشل في: ' + '، '.join(bad)

def record(name, verdict, detail, ctx, version=None, extra=None):
    row = {'at': time.strftime('%Y-%m-%dT%H:%M:%S'), 'fixture': name, 'verdict': verdict,
           'detail': detail, 'version': version or live_version(),
           'uid': (ctx or {}).get('uid'), 'chat_id': (ctx or {}).get('chat_id'),
           'queue': (ctx or {}).get('queue')}
    if extra:
        row.update(extra)
    try:
        with open(RESULTS, 'a', encoding='utf-8') as f:
            f.write(json.dumps(row, ensure_ascii=False) + '\n')
    except Exception:
        pass
    return row

def run_scenario(name, scenario, attempts=2):
    """scenario(profile) -> dict فحص→bool أو يرمي SkipRun. بيرجع (تصنيف، تفاصيل، سياق)."""
    runs, ctx = [], None
    for i in range(attempts):
        prof = fresh_profile(name)
        try:
            runs.append(scenario(prof))
        except CheckError as e:
            runs.append({'__check_error': str(e)})
            ctx = ctx or {'check_error': str(e)}
        except SkipRun as e:
            runs.append(None)
            ctx = ctx or {'skipped': str(e)}
        except Exception as e:
            runs.append(None)
            ctx = ctx or {'error': str(e)[:120]}
    if ctx and ctx.get('check_error'):
        return 'خطأ فحص', str(ctx['check_error']), ctx
    if ctx and ctx.get('skipped'):
        return 'متختبرش', 'الرن اتلغى: ' + ctx['skipped'], ctx
    verdict, detail = classify(runs[0] if runs else None, runs[1] if len(runs) > 1 else None)
    return verdict, detail, ctx
