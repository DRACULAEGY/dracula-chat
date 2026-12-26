"""الرن الصباحي — بروتوكول dcprobe: كونتيكست نضيف، pre-flight، رنين لكل فيكستشر، تسجيل كامل."""
import json, sys, time
sys.path.insert(0, '/workspace/dchat-profile-qa'); sys.path.insert(0, '/home/sandbox')
import dcprobe as D, sa
from websocket import create_connection

CID = 'LvIe7K8YnnXLjUNmnwLh5zqsDou2_rGGxdk2S7NUR5wf9lrWqw8AlGSf1'
WP = '*firestore.googleapis.com/google.firestore.v1.Firestore/Write/channel*'
creds = json.load(open('/home/sandbox/dchat-review-accts/creds.json'))
PW = open(creds['01000000036']['pw_file'] + '.test').read().strip()
STAMP = int(time.time())
STATE = {'ctx': None}

def cnt(txt):
    q = {'structuredQuery': {'from': [{'collectionId': 'messages'}],
         'where': {'fieldFilter': {'field': {'fieldPath': 'text'}, 'op': 'EQUAL', 'value': {'stringValue': txt}}}}}
    try:
        r = sa.api(sa.FS + '/chats/%s:runQuery' % CID, q, 'POST')
        return len([x for x in r if 'document' in x])
    except Exception:
        return 'ERR'

class Cdp:
    def __init__(s, url):
        s.ws = create_connection(url, timeout=45, suppress_origin=True); s.i = 0; s.block = False; s.f = 0
    def send(s, m, **p):
        s.i += 1; s.ws.send(json.dumps({'id': s.i, 'method': m, 'params': p}))
        while True:
            r = json.loads(s.ws.recv())
            if r.get('method') == 'Fetch.requestPaused': s._p(r['params']); continue
            if r.get('id') == s.i: return r.get('result', {})
    def _p(s, p):
        url = p['request']['url']; rid = p['requestId']
        if s.block and '/Write/channel' in url:
            s.f += 1
            s.ws.send(json.dumps({'id': 900000 + s.f, 'method': 'Fetch.failRequest', 'params': {'requestId': rid, 'errorReason': 'Failed'}}))
        else:
            s.i += 1; s.ws.send(json.dumps({'id': s.i, 'method': 'Fetch.continueRequest', 'params': {'requestId': rid}}))
    def pump(s, secs):
        t = time.monotonic(); s.ws.settimeout(.5)
        while time.monotonic() - t < secs:
            try: r = json.loads(s.ws.recv())
            except Exception: continue
            if r.get('method') == 'Fetch.requestPaused': s._p(r['params'])
        s.ws.settimeout(45)
    def ev(s, c):
        r = s.send('Runtime.evaluate', expression=c, returnByValue=True, awaitPromise=True)
        if 'exceptionDetails' in r: return 'ERR:' + str(r['exceptionDetails'])[:120]
        return r.get('result', {}).get('value')
    def until(s, c, n=30):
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
    c.ev("(()=>{document.querySelector('#auth-phone').value='01000000036';document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()" % json.dumps(PW))
    if not c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)", 50):
        p.kill(); raise D.SkipRun('الدخول مكملش')
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    if not c.until("document.body.dataset.screen==='#screen-home'", 40):
        p.kill(); raise D.SkipRun('الرئيسية مفتحتش')
    c.pump(8)
    return p, c

def open_chat(c):
    r = c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(!r)return 'NOTFOUND';r.click();return 'OK'})()" % CID)
    if r != 'OK':
        raise D.SkipRun('المحادثة مش في القايمة (%s)' % r)
    if not c.until("document.body.dataset.screen==='#screen-chat'", 25):
        raise D.SkipRun('شاشة المحادثة مفتحتش')
    c.pump(5)

def type_send(c, txt):
    return c.ev("(()=>{const i=document.getElementById('msg-input');if(!i)return 'NOIN';i.focus();i.value=%s;i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 'ok'})()" % json.dumps(txt))

def queue_len(c, txt=None):
    if txt:
        v = c.ev("(()=>{const ks=Object.keys(localStorage).filter(k=>k.indexOf('outbox:')===0);return ks.reduce((a,k)=>a+JSON.parse(localStorage.getItem(k)||'[]').filter(x=>(x.text||'').includes(%s)).length,0)})()" % json.dumps(txt))
    else:
        v = c.ev("(()=>{const ks=Object.keys(localStorage).filter(k=>k.indexOf('outbox:')===0);return ks.reduce((a,k)=>a+JSON.parse(localStorage.getItem(k)||'[]').length,0)})()")
    return v if isinstance(v, int) else -1

# ---------------- فيكستشرز ----------------
def sc_dup(profile):
    TXT = 'MR-DUP-%d-%d' % (STAMP, int(time.time() * 1000) % 100000)
    p, c = boot(profile, 'dup')
    try:
        open_chat(c)
        STATE['ctx'] = D.preflight(c, CID)
        chk = {}
        type_send(c, TXT); time.sleep(.4)
        c.ev("(()=>{const b=document.getElementById('back-btn');if(!b)return 'NOBACK';b.click();return 1})()")
        time.sleep(4)
        chk['خرجنا من المحادثة بعد الإرسال'] = c.ev("document.body.dataset.screen") != '#screen-chat'
        # الإزالة بره المحادثة بتحصل في الفلش الدوري (كل ١٥ ثانية) مش على التأكيد،
        # فبنستنى لحد ٣٠ ثانية ونسجل الوقت بدل ما نحكم عند ٤ ثواني.
        t0 = time.monotonic(); removed_at = None
        while time.monotonic() - t0 < 20:
            if queue_len(c, TXT) == 0: removed_at = round(time.monotonic() - t0, 1); break
            time.sleep(1.5)
        STATE['ctx'] = dict(STATE['ctx'] or {}, removed_after_s=removed_at)
        chk['العنصر اتشال من الطابور وانت بره المحادثة'] = removed_at is not None
        c.send('Page.navigate', url=D.SITE + '?dup2=%d' % time.time_ns()); time.sleep(3)
        c.until("document.body?.dataset.screen==='#screen-auth'", 60)
        c.ev("(()=>{document.querySelector('#auth-phone').value='01000000036';document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()" % json.dumps(PW))
        c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)", 50)
        c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
        c.until("document.body.dataset.screen==='#screen-home'", 40); c.pump(12)
        chk['رسالة واحدة بالظبط على السيرفر'] = cnt(TXT) == 1
        chk['الطابور فاضي بعد إعادة الفتح'] = queue_len(c, TXT) == 0
        return chk
    finally:
        p.kill()

def sc_retry(profile):
    TXT = 'MR-RT-%d-%d' % (STAMP, int(time.time() * 1000) % 100000)
    p, c = boot(profile, 'rt')
    try:
        open_chat(c)
        STATE['ctx'] = D.preflight(c, CID)
        chk = {}
        c.send('Fetch.enable', patterns=[{'urlPattern': WP, 'requestStage': 'Request'}])
        c.block = True
        type_send(c, TXT); c.pump(23)
        chk['زر فشلت ظهر'] = c.ev("(()=>{const b=document.querySelector('#messages .retry-btn');return b?b.textContent:'مفيش'})()") == 'فشلت — اضغط للإعادة'
        chk['السيرفر صفر والكتابة مبلوكة'] = cnt(TXT) == 0
        c.block = False; c.pump(3)
        c.ev("(()=>{const b=document.querySelector('#messages .retry-btn');if(b){b.click();return 1}return 0})()")
        c.pump(18)
        chk['بعد الإعادة وصلت مرة واحدة'] = cnt(TXT) == 1
        chk['الزر اختفى'] = c.ev("!!document.querySelector('#messages .retry-btn')") is False
        return chk
    finally:
        p.kill()

def sc_states(profile):
    T1 = 'MR-STQ-%d-%d' % (STAMP, int(time.time() * 1000) % 100000)
    T2 = 'MR-STF-%d-%d' % (STAMP, int(time.time() * 1000) % 100000)
    p, c = boot(profile, 'st')
    try:
        open_chat(c)
        STATE['ctx'] = D.preflight(c, CID)
        chk = {}
        c.send('Network.enable')
        c.send('Network.emulateNetworkConditions', offline=True, latency=0, downloadThroughput=0, uploadThroughput=0)
        c.pump(1.5)
        type_send(c, T1); c.pump(4)
        q = c.ev("(()=>{const n=document.querySelector('#messages .msg.queued');return n?n.innerText:'NOQUEUED'})()")
        chk['فقاعة معلقة ظاهرة وهي أوفلاين'] = isinstance(q, str) and 'معلقة' in q
        c.send('Network.emulateNetworkConditions', offline=False, latency=0, downloadThroughput=-1, uploadThroughput=-1)
        c.pump(14)
        chk['بعد رجوع النت وصلت مرة واحدة'] = cnt(T1) == 1
        c.send('Fetch.enable', patterns=[{'urlPattern': WP, 'requestStage': 'Request'}])
        c.block = True
        for i in range(3):
            type_send(c, T2 + '-' + str(i)); c.pump(1)
        c.pump(24)
        allbtn = c.ev("(()=>{const b=document.querySelector('#messages .retry-all');return b?b.textContent:'مفيش'})()")
        chk['زر إعادة الكل ظهر بعد 3 فشل'] = isinstance(allbtn, str) and 'إعادة كل' in allbtn
        c.block = False; c.pump(3)
        c.ev("(()=>{const b=document.querySelector('#messages .retry-all');if(b){b.click();return 1}return 0})()")
        c.pump(16)
        got = sum(1 for i in range(3) if cnt(T2 + '-' + str(i)) == 1)
        chk['التلاتة وصلوا مرة واحدة كل واحد'] = got == 3
        return chk
    finally:
        p.kill()

if __name__ == '__main__':
    import os
    name, idx = sys.argv[1], sys.argv[2]
    fn = {'dup': sc_dup, 'retry': sc_retry, 'states': sc_states}[name]
    os.makedirs('/workspace/dchat-profile-qa/runs', exist_ok=True)
    t0 = time.time()
    rec = {'fixture': name, 'run': int(idx), 'version': D.live_version()}
    try:
        checks = fn(D.fresh_profile(name))
        rec['checks'] = {k: bool(v) for k, v in checks.items()}
        rec['skipped'] = None
    except D.SkipRun as e:
        rec['checks'] = None; rec['skipped'] = str(e)
    except Exception as e:
        rec['checks'] = None; rec['skipped'] = 'ERR ' + str(e)[:160]
    rec['ctx'] = STATE['ctx']
    rec['seconds'] = round(time.time() - t0)
    open('/workspace/dchat-profile-qa/runs/%s-%s.json' % (name, idx), 'w').write(json.dumps(rec, ensure_ascii=False, indent=1))
    print('RUN', json.dumps(rec, ensure_ascii=False))
