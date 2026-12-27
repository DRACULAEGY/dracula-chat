"""فيكستشر الدفعة ٥ — ١٠ بنود، كل بند بأثر واحد."""
import json, sys, time
sys.path.insert(0, '/workspace/dchat-profile-qa'); sys.path.insert(0, '/home/sandbox')
import dcprobe as D
from websocket import create_connection

PHONE = '01000000036'
creds = json.load(open('/home/sandbox/dchat-review-accts/creds.json'))
PW = open(creds[PHONE]['pw_file'] + '.test').read().strip()
UID = creds[PHONE]['uid']


class Cdp:
    def __init__(s, url):
        s.ws = create_connection(url, timeout=45, suppress_origin=True); s.i = 0
    def send(s, m, **p):
        s.i += 1; s.ws.send(json.dumps({'id': s.i, 'method': m, 'params': p}))
        while True:
            r = json.loads(s.ws.recv())
            if r.get('method') == 'Fetch.requestPaused': s._p(r['params']); continue
            if r.get('id') == s.i: return r.get('result', {})
    def _p(s, p):
        s.i += 1; s.ws.send(json.dumps({'id': s.i, 'method': 'Fetch.continueRequest', 'params': {'requestId': p['requestId']}}))
    def pump(s, secs):
        t = time.monotonic(); s.ws.settimeout(.5)
        while time.monotonic() - t < secs:
            try: r = json.loads(s.ws.recv())
            except Exception: continue
            if r.get('method') == 'Fetch.requestPaused': s._p(r['params'])
        s.ws.settimeout(45)
    def ev(s, c):
        r = s.send('Runtime.evaluate', expression=c, returnByValue=True, awaitPromise=True)
        if 'exceptionDetails' in r: return 'ERR'
        return r.get('result', {}).get('value')
    def until(s, c, n=25):
        t = time.monotonic()
        while time.monotonic() - t < n:
            v = s.ev(c)
            if v: return v
            s.pump(.3)
        return None


def boot(profile, tag):
    p, ws = D.launch(profile)
    c = Cdp(ws); c.send('Runtime.enable'); c.send('Page.enable')
    c.send('Emulation.setDeviceMetricsOverride', mobile=True, width=390, height=844, deviceScaleFactor=2)
    c.send('Page.navigate', url=D.SITE + '?%s=%d' % (tag, time.time_ns()))
    if not c.until("document.body?.dataset.screen==='#screen-auth'", 60):
        p.kill(); raise D.SkipRun('شاشة الدخول مظهرتش')
    c.ev("(()=>{document.querySelector('#auth-phone').value=%s;document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()"
         % (json.dumps(PHONE), json.dumps(PW)))
    if not c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)", 50):
        p.kill(); raise D.SkipRun('الدخول مكملش')
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    if not c.until("document.body.dataset.screen==='#screen-home'", 40):
        p.kill(); raise D.SkipRun('الرئيسية مفتحتش')
    c.pump(6)
    return p, c


def go_settings(c):
    c.ev("(()=>{const t=document.querySelector('[data-tab=settings]');if(t)t.click();return 1})()")
    c.until("document.body.dataset.screen==='#screen-settings'", 20)
    c.pump(2)


def row(c, title):
    return c.ev("(()=>{const r=[...document.querySelectorAll('.set-row')].find(x=>x.innerText.includes(%s));if(!r)return 'NOROW';r.click();return 'OK'})()" % json.dumps(title))


def mtext(c):
    return c.ev("(()=>{const m=document.getElementById('modal');if(!m||m.hidden)return 'NOMODAL';const t=document.getElementById('modal-title');return ((t?t.innerText:'')+' | '+(document.getElementById('modal-body').innerText||''))})()")


def ok(c):
    c.ev("(()=>{const o=document.getElementById('modal-ok');if(o)o.click();return 1})()")
    c.pump(.8)


def close(c):
    c.ev("(()=>{const b=document.getElementById('modal-cancel');if(b)b.click();return 1})()")
    c.pump(.6)


def seed(uid):
    import datetime as dt, sa
    now = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    sa.api(sa.FS + '/chats/' + uid, {'fields': {
        'members': {'arrayValue': {'values': [{'stringValue': uid}]}},
        'createdAt': {'timestampValue': now}, 'lastAt': {'timestampValue': now},
        'lastMessage': {'stringValue': 'QA الدفعة ٥'}}}, 'PATCH')
    sa.api(sa.FS + '/chats/' + uid + '/messages/qa_b5_1', {'fields': {
        'from': {'stringValue': uid}, 'type': {'stringValue': 'text'},
        'text': {'stringValue': 'رسالة تجربة للدفعة الخامسة كلمات مفتاحية هنا'},
        'ts': {'timestampValue': now}}}, 'PATCH')


def sc(profile):
    chk = {}
    seed(UID)
    p, c = boot(profile, 'b5')
    try:
        c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(r)r.click();return 1})()" % UID)
        c.until("document.body.dataset.screen==='#screen-chat'", 20)
        c.until("document.querySelectorAll('#messages .msg').length>0", 20)
        c.pump(2)
        go_settings(c)

        r = row(c, 'تثبيت أكثر من رسالة')
        ok(c)
        pins = c.ev("(()=>{try{return window.__dcPinCount()}catch(e){return -1}})()")
        t = str(mtext(c))
        chk['تثبيت أكثر من رسالة'] = (r == 'OK') and (pins == 1) and ('1. ' in t)
        close(c)

        r = row(c, 'نسخ احتياطي للإعدادات')
        sz = c.ev("(()=>{try{return window.__dcExportSize()}catch(e){return -1}})()")
        chk['نسخ احتياطي للإعدادات'] = (r == 'OK') and (isinstance(sz, int) and sz > 0)
        close(c)

        c.ev("(()=>{try{localStorage.setItem('tr:qa1','x');localStorage.setItem('draft:qa1','y');return 1}catch(e){return 0}})()")
        before = c.ev("(()=>{try{let n=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&(k.indexOf('tr:')===0||k.indexOf('draft:')===0))n++;}return n}catch(e){return -1}})()")
        r = row(c, 'تنظيف الكاش')
        ok(c)
        after = c.ev("(()=>{try{let n=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&(k.indexOf('tr:')===0||k.indexOf('draft:')===0))n++;}return n}catch(e){return -1}})()")
        chk['تنظيف الكاش'] = (r == 'OK') and (before == 2) and (after == 0)
        close(c)

        r = row(c, 'مقارنة تواريخ')
        c.ev("(()=>{const a=document.getElementById('dd-a'),b=document.getElementById('dd-b');if(a)a.value='2026-01-01';if(b)b.value='2026-01-11';return 1})()")
        ok(c)
        dd = c.ev("(()=>{const e=document.getElementById('dd-out');return e?e.textContent.trim():''})()")
        chk['مقارنة تواريخ'] = (r == 'OK') and str(dd).startswith('10')
        close(c)

        r = row(c, 'حاسبة القسط')
        ok(c)
        ln = c.ev("(()=>{const e=document.getElementById('ln-out');return e?e.textContent.trim():''})()")
        chk['حاسبة القسط'] = (r == 'OK') and ('في الشهر' in str(ln))
        close(c)

        r = row(c, 'قائمة رغبات')
        c.ev("(()=>{const i=document.getElementById('wish-txt');if(!i)return 0;i.value='لابتوب';return 1})()")
        ok(c)
        wl = c.ev("(()=>{try{return JSON.parse(localStorage.getItem('dcWish')||'[]').length}catch(e){return -1}})()")
        chk['قائمة رغبات'] = (r == 'OK') and (wl == 1) and ('لابتوب' in str(mtext(c)))
        close(c)

        r = row(c, 'عدّاد العادات')
        c.ev("(()=>{const i=document.getElementById('hb-name');if(!i)return 0;i.value='مشي';return 1})()")
        ok(c)
        hb = c.ev("(()=>{try{return window.__dcHabitDays()}catch(e){return -1}})()")
        chk['عدّاد العادات'] = (r == 'OK') and (hb == 1) and ('خلصت النهاردة' in str(mtext(c)))
        close(c)

        r = row(c, 'ملخص المحادثة')
        t = str(mtext(c))
        chk['ملخص المحادثة'] = (r == 'OK') and ('رسالة محمّلة' in t) and ('وسائط' in t)
        close(c)

        r = row(c, 'عدّاد الكلمات المفتاحية')
        t = str(mtext(c))
        chk['عدّاد الكلمات المفتاحية'] = (r == 'OK') and ('كلمات' in t or 'مفيش' in t)
        close(c)

        r = row(c, 'تصدير المحادثة نص')
        el = c.ev("(()=>{try{return window.__dcExportLines()}catch(e){return -1}})()")
        t = str(mtext(c))
        chk['تصدير المحادثة نص'] = (r == 'OK') and (isinstance(el, int) and el >= 1) and ('رسالة' in t)
        close(c)
    finally:
        p.kill()
    return chk


if __name__ == '__main__':
    idx = sys.argv[1]
    t0 = time.time()
    rec = {'fixture': 'batch5', 'run': int(idx), 'version': D.live_version()}
    try:
        checks = sc(D.fresh_profile('b5')); rec['checks'] = {k: bool(v) for k, v in checks.items()}; rec['skipped'] = None
    except D.SkipRun as e:
        rec['checks'] = None; rec['skipped'] = str(e)
    except Exception as e:
        rec['checks'] = None; rec['skipped'] = 'ERR ' + str(e)[:160]
    rec['seconds'] = round(time.time() - t0)
    print('RUN', json.dumps(rec, ensure_ascii=False))
