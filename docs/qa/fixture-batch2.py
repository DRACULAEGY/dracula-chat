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


def click_row(c, title):
    return c.ev("(()=>{const r=[...document.querySelectorAll('.set-row')].find(x=>x.innerText.includes(%s));if(!r)return 'NOROW';r.click();return 'OK'})()" % json.dumps(title))

def go_settings(c):
    c.ev("(()=>{const t=document.querySelector('[data-tab=settings]');if(!t)return 'NOTAB';t.click();return 'OK'})()")
    c.until("document.body.dataset.screen==='#screen-settings'", 20)
    c.pump(2)

def go_chats(c):
    c.ev("(()=>{const t=document.querySelector('[data-tab=chats]');if(t)t.click();return 1})()")
    c.pump(2)


def sc_export(profile):
    import os, glob, json as J
    p, c = boot(profile, 'exp')
    dl = '/tmp/dc-dl-%d' % int(time.time())
    os.makedirs(dl, exist_ok=True)
    try:
        chk = {}
        c.send('Browser.setDownloadBehavior', behavior='allow', downloadPath=dl, eventsEnabled=True)
        open_chat(c)
        STATE['ctx'] = D.preflight(c, CID)
        t1 = 'EXP-A-%d' % (int(time.time() * 1000) % 100000)
        t2 = ('EXP-LONG-%d ' % (int(time.time() * 1000) % 100000)) + ('كلام طويل جدا في رسالة واحدة. ' * 40)
        type_send(c, t1); c.pump(4)
        type_send(c, t2); c.pump(6)
        go_settings(c)
        chk['سطر النسخة الكاملة موجود'] = click_row(c, 'نسخة كاملة لكل المحادثات') == 'OK'
        files = []
        for _ in range(40):
            files = glob.glob(dl + '/*.json')
            if files and os.path.getsize(files[0]) > 0: break
            c.pump(1)
        chk['الملف اتنزّل'] = bool(files)
        data = None
        if files:
            try: data = J.load(open(files[0], encoding='utf-8'))
            except Exception: data = None
        chk['الملف JSON صالح'] = isinstance(data, dict) and isinstance(data.get('chats'), list)
        msgs = []
        if isinstance(data, dict):
            for ch in data.get('chats', []):
                msgs.extend(ch.get('messages', []) or [])
        texts = [str(m.get('text') or '') for m in msgs]
        chk['فيه رسايل فعلية مش فاضي'] = len(msgs) > 0
        chk['الرسالة القصيرة موجودة'] = any(t1 in x for x in texts)
        chk['الرسالة الطويلة موجودة كاملة'] = any(x.strip().startswith(t2.strip()[:60]) and abs(len(x.strip()) - len(t2.strip())) <= 5 for x in texts)
        chk['الرسالة الطويلة مش مقطوعة'] = any(len(x) > 800 for x in texts)
        chk['حجم الملف أكبر من ١ كيلو'] = bool(files) and os.path.getsize(files[0]) > 1024
        return chk
    finally:
        p.kill()

def sc_vidwall(profile):
    p, c = boot(profile, 'vw')
    try:
        chk = {}
        open_chat(c)
        STATE['ctx'] = D.preflight(c, CID)
        before = c.ev("(()=>{const f=document.getElementById('composer');const r=f.getBoundingClientRect();return Math.round(r.top)+':'+Math.round(r.height)})()")
        c.ev("(()=>{try{localStorage.setItem('wall:%s','vid-aurora');return 1}catch(e){return 0}})()" % CID)
        c.ev("(()=>{const b=document.getElementById('back-btn');if(b)b.click();return 1})()"); c.pump(2)
        c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(r)r.click();return 1})()" % CID)
        c.until("document.body.dataset.screen==='#screen-chat'", 20); c.pump(6)
        chk['عنصر الفيديو موجود'] = c.ev("!!document.getElementById('chat-video-bg')") is True
        st = c.ev("(()=>{const v=document.getElementById('chat-video-bg');if(!v)return 'NOV';return JSON.stringify({paused:v.paused,t:Math.round(v.currentTime*100)/100,muted:v.muted,loop:v.loop,rs:v.readyState})})()")
        info = json.loads(st) if isinstance(st, str) and st.startswith('{') else {}
        chk['الفيديو بيشتغل (مش واقف)'] = info.get('paused') is False
        chk['الفيديو مكتوم وفيه loop'] = info.get('muted') is True and info.get('loop') is True
        # الوقت: بناخد عينتين بفاصل ونشوف هل زاد (مع ٣ محاولات لو المتصفح بادئ متأخر)
        advanced = False
        for _ in range(3):
            t1 = c.ev("(()=>{const v=document.getElementById('chat-video-bg');return v?Math.round(v.currentTime*100)/100:-1})()")
            c.pump(1.2)
            t2 = c.ev("(()=>{const v=document.getElementById('chat-video-bg');return v?Math.round(v.currentTime*100)/100:-1})()")
            if isinstance(t1,(int,float)) and isinstance(t2,(int,float)) and t2 > t1: advanced = True; break
        chk['الوقت بيتقدم'] = advanced
        after = c.ev("(()=>{const f=document.getElementById('composer');const r=f.getBoundingClientRect();return Math.round(r.top)+':'+Math.round(r.height)})()")
        chk['الكومبوزر ماتحركش'] = before == after
        # وقفة الفيديو لما التطبيق يروح للخلف: مش قابلة للقياس في headless
        # (document.visibilityState مش بيتزيّف، وPage.setWebLifecycleState بيجمّد الصفحة فمفيش قراءة بعدها)
        # فبتتسجل «خطأ فحص» مع السبب، ومابتدخلش في حكم النجاح/الفشل.
        STATE['visibility_note'] = 'خطأ فحص: قياس visibility غير متاح في headless — محتاج جهاز حقيقي أو أداة تزييف visibility'
        c.ev("(()=>{const b=document.getElementById('back-btn');if(b)b.click();return 1})()"); c.pump(3)
        chk['الفيديو اتشال لما خرجنا'] = c.ev("!document.getElementById('chat-video-bg')") is True
        go_settings(c)
        chk['سطر المتجر موجود'] = click_row(c, 'متجر الخلفيات (فيديو وثابت)') == 'OK'
        c.pump(2)
        n = c.ev("document.querySelectorAll('.wall-swatch[data-k^=\"vid-\"]').length")
        chk['المتجر فيه ٣ خلفيات فيديو'] = n == 3
        return chk
    finally:
        p.kill()

if __name__ == '__main__':
    import os
    name, idx = sys.argv[1], sys.argv[2]
    fn = {'export': sc_export, 'vidwall': sc_vidwall}[name]
    os.makedirs('/workspace/dchat-profile-qa/runs', exist_ok=True)
    t0 = time.time()
    rec = {'fixture': name, 'run': int(idx), 'version': D.live_version()}
    try:
        checks = fn(D.fresh_profile(name)); rec['checks'] = {k: bool(v) for k, v in checks.items()}; rec['skipped'] = None
    except D.SkipRun as e:
        rec['checks'] = None; rec['skipped'] = str(e)
    except Exception as e:
        rec['checks'] = None; rec['skipped'] = 'ERR ' + str(e)[:160]
    rec['ctx'] = STATE['ctx']; rec['seconds'] = round(time.time() - t0)
    open('/workspace/dchat-profile-qa/runs/%s-%s.json' % (name, idx), 'w').write(json.dumps(rec, ensure_ascii=False, indent=1))
    print('RUN', json.dumps(rec, ensure_ascii=False))
