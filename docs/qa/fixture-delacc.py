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




def boot_as(profile, phone, pw, tag):
    p, ws = D.launch(profile)
    c = Cdp(ws); c.send('Runtime.enable'); c.send('Page.enable')
    c.send('Emulation.setDeviceMetricsOverride', mobile=True, width=390, height=844, deviceScaleFactor=2)
    c.send('Page.navigate', url=D.SITE + '?%s=%d' % (tag, time.time_ns()))
    if not c.until("document.body?.dataset.screen==='#screen-auth'", 60):
        p.kill(); raise D.SkipRun('شاشة الدخول مظهرتش')
    c.ev("(()=>{document.querySelector('#auth-phone').value=%s;document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()" % (json.dumps(phone), json.dumps(pw)))
    if not c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)", 50):
        p.kill(); raise D.SkipRun('الدخول مكملش')
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    if not c.until("document.body.dataset.screen==='#screen-home'", 40):
        p.kill(); raise D.SkipRun('الرئيسية مفتحتش')
    c.pump(5)
    return p, c

def sc_delacc(profile):
    import json as J, urllib.request as U
    KEY = 'AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY'
    import sys as _s; _s.path.insert(0,'/home/sandbox'); import sa as _sa
    acc = J.load(open('/home/sandbox/dchat-review-accts/throwaway.json'))
    # حساب نضيف لكل رن: بنعمل واحد جديد ونزرع له بروفايل
    acc['uid'] = ''
    def _mk():
        body = J.dumps({'email': acc['email'], 'password': acc['pass'], 'returnSecureToken': True}).encode()
        req = U.Request('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + KEY, data=body, headers={'Content-Type': 'application/json'})
        return J.loads(U.urlopen(req, timeout=25).read())
    try:
        r = _mk(); acc['uid'] = r['localId']
    except Exception:
        body = J.dumps({'email': acc['email'], 'password': acc['pass'], 'returnSecureToken': True}).encode()
        req = U.Request('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY, data=body, headers={'Content-Type': 'application/json'})
        acc['uid'] = J.loads(U.urlopen(req, timeout=25).read())['localId']
    _sa.api(_sa.FS + '/users/' + acc['uid'], {'fields': {'name': {'stringValue': 'حساب اختبار الحذف'}, 'phone': {'stringValue': acc['phone']}}}, 'PATCH')
    def auth_exists():
        body = J.dumps({'email': acc['email'], 'password': acc['pass'], 'returnTrue': True}).encode()
        req = U.Request('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY, data=body, headers={'Content-Type': 'application/json'})
        try:
            U.urlopen(req, timeout=20).read(); return True
        except Exception: return False
    p, c = boot_as(profile, acc['phone'], acc['pass'], 'del')
    try:
        chk = {}
        uid = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dchat.session.v1.')===0);return k?k.slice('dchat.session.v1.'.length):''}catch(e){return ''}})()")
        if uid != acc['uid']:
            raise D.SkipRun('دخلنا بحساب تاني (%s) — الرن ملغي' % uid)
        chk['دخلنا بحساب الاختبار'] = True
        STATE['ctx'] = {'uid': uid, 'chat_id': '-', 'queue': 0}
        chk['الحساب موجود قبل الحذف'] = auth_exists()
        go_settings(c)
        chk['سطر حذف الحساب موجود'] = click_row(c, 'حذف الحساب') == 'OK'
        c.pump(1)
        c.ev("(()=>{document.getElementById('delacc-pass').value=%s;document.getElementById('delacc-word').value='حذف';return 1})()" % J.dumps(acc['pass']))
        c.ev("(()=>{const b=[...document.querySelectorAll('.modal-card button')].find(x=>x.innerText.includes('احذف حسابي'));if(!b)return 0;b.click();return 1})()")
        gone = False
        for _ in range(25):
            c.pump(1)
            if not auth_exists(): gone = True; break
        chk['حساب الدخول اتمسح'] = gone
        # حذف ناعم: المستند بيفضل، بس من غير بيانات شخصية
        try:
            d = _sa.api(_sa.FS + '/users/' + acc['uid'])
            f = d.get('fields') or {}
            name = (f.get('name') or {}).get('stringValue', '')
            phone = (f.get('phone') or {}).get('stringValue', '')
            bio = (f.get('bio') or {}).get('stringValue', '')
            deleted = (f.get('deleted') or {}).get('booleanValue', False)
            chk['البروفايل اتفضّى من البيانات'] = deleted is True and phone == '' and bio == '' and name in ('حساب محذوف', '')
        except Exception:
            chk['البروفايل اتفضّى من البيانات'] = False
        return chk
    finally:
        p.kill()

if __name__ == '__main__':
    import os
    name, idx = sys.argv[1], sys.argv[2]
    fn = {'delacc': sc_delacc}[name]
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
