"""فيكستشر «وسائط تُفتح مرة واحدة» — بروتوكول dcprobe: بروفايل نضيف، حسابين، وتأكيد من السيرفر.

فيه حالة القفل الجماعي: رسالتين «تُفتح مرة واحدة»، نفتح واحدة، والتانية لازم تفضل مقفولة.

 ١. مفتاح «تُفتح مرة واحدة» موجود في نافذة المعاينة
 ٢. رسالتين اتبعتوا وظهرتوا مقفولين عند المرسل (مفيش <img> جوه الرسالة)
 ٣. السيرفر: الرسالتين عليهم once:true
 ٤. السيرفر: البايتات مش جوه الرسالة (fileId بس، مفيش data)
 ٥. السيرفر: البايتات في مستند fileNotes
 ٦. المستلم: الاتنين مقفولين قبل الفتح
 ٧. أول ضغطة بتفتح الشاشة الكاملة بصورة
 ٨. شاشة العرض من غير شريط تنزيل/تعديل
 ٩. بعد الإغلاق: الزرار «اتفتحت» والضغطة التانية مابتفتحش
 ١٠. التانية لسه مقفولة وزرارها «افتح مرة واحدة» (مش اتقفلت مع الأولى)
 ١١. والتانية بتفتح فعلًا لما تدوس عليها
"""
import json, sys, time, base64
sys.path.insert(0, '/workspace/dchat-profile-qa'); sys.path.insert(0, '/home/sandbox')
import dcprobe as D, sa
from websocket import create_connection

A = '01000000036'
B = '01000000037'
creds = json.load(open('/home/sandbox/dchat-review-accts/creds.json'))
UA, UB = creds[A]['uid'], creds[B]['uid']
CID = '_'.join(sorted([UA, UB]))
PWA = open(creds[A]['pw_file'] + '.test').read().strip()
PWB = open(creds[B]['pw_file'] + '.test').read().strip()
STATE = {'ctx': None}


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
        if 'exceptionDetails' in r: return 'ERR:' + str(r['exceptionDetails'])[:160]
        return r.get('result', {}).get('value')
    def until(s, c, n=30):
        t = time.monotonic()
        while time.monotonic() - t < n:
            v = s.ev(c)
            if v: return v
            s.pump(.3)
        return None


def boot(profile, phone, pw, tag):
    p, ws = D.launch(profile)
    c = Cdp(ws); c.send('Runtime.enable'); c.send('Page.enable')
    c.send('Emulation.setDeviceMetricsOverride', mobile=True, width=390, height=844, deviceScaleFactor=2)
    c.send('Page.navigate', url=D.SITE + '?%s=%d' % (tag, time.time_ns()))
    if not c.until("document.body?.dataset.screen==='#screen-auth'", 60):
        p.kill(); raise D.SkipRun('شاشة الدخول مظهرتش')
    c.ev("(()=>{document.querySelector('#auth-phone').value=%s;document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()"
         % (json.dumps(phone), json.dumps(pw)))
    if not c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)", 50):
        p.kill(); raise D.SkipRun('الدخول مكملش')
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    if not c.until("document.body.dataset.screen==='#screen-home'", 40):
        p.kill(); raise D.SkipRun('الرئيسية مفتحتش')
    c.pump(8)
    return p, c


def open_chat(c, cid):
    r = c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(!r)return 'NOTFOUND';r.click();return 'OK'})()" % cid)
    if r != 'OK':
        raise D.SkipRun('المحادثة مش في القايمة (%s)' % r)
    if not c.until("document.body.dataset.screen==='#screen-chat'", 25):
        raise D.SkipRun('شاشة المحادثة مفتحتش')
    c.pump(5)


def send_once_js(color):
    return """(async()=>{const cv=document.createElement('canvas');cv.width=90;cv.height=90;
      const g=cv.getContext('2d');g.fillStyle='%s';g.fillRect(0,0,90,90);
      const blob=await new Promise(r=>cv.toBlob(r,'image/png'));
      const f=new File([blob],'once.png',{type:'image/png'});
      const inp=document.getElementById('file-input');
      const dt=new DataTransfer();dt.items.add(f);inp.files=dt.files;
      inp.dispatchEvent(new Event('change'));return 1})()""" % color


def bubble_js(idx, extra):
    """idx: ترتيب فقاعة «تُفتح مرة واحدة» في الشاشة (0 أو 1)."""
    return ("(()=>{const bs=[...document.querySelectorAll('.msg')].filter(x=>x.innerText.includes('تُفتح مرة واحدة'));"
            "if(bs.length<%d)return '';const b=bs[%d];%s})()" % (idx + 1, idx, extra))


def count_locked(c):
    v = c.ev("(()=>{const bs=[...document.querySelectorAll('.msg')].filter(x=>x.innerText.includes('تُفتح مرة واحدة'));"
             "return JSON.stringify(bs.map(b=>{const btn=b.querySelector('button');return {img:!!b.querySelector('img'),btn:btn?btn.innerText:'',dis:btn?!!btn.disabled:false}}))})()")
    try: return json.loads(v)
    except Exception: return []


def once_docs():
    q = {'structuredQuery': {'from': [{'collectionId': 'messages'}], 'limit': 30}}
    r = sa.api(sa.FS + '/chats/%s:runQuery' % CID, q, 'POST')
    return [x['document'] for x in r if 'document' in x and ((x['document'].get('fields') or {}).get('once'))]


def cleanup():
    try:
        q = {'structuredQuery': {'from': [{'collectionId': 'messages'}], 'limit': 50}}
        r = sa.api(sa.FS + '/chats/%s:runQuery' % CID, q, 'POST')
        for x in r:
            d = x.get('document')
            if not d: continue
            mid = d['name'].split('/')[-1]
            for coll in ('chats/%s/messages' % CID, 'fileNotes'):
                try: sa.api(sa.FS + '/%s/%s' % (coll, mid), None, 'DELETE')
                except Exception: pass
        try: sa.api(sa.FS + '/chats/%s' % CID, None, 'DELETE')
        except Exception: pass
    except Exception:
        pass


def sc_viewonce(profile):
    chk = {}
    cleanup()
    ts = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    sa.api(sa.FS + '/chats/%s' % CID, {'fields': {
        'members': {'arrayValue': {'values': [{'stringValue': UA}, {'stringValue': UB}]}},
        'createdAt': {'timestampValue': ts}, 'lastAt': {'timestampValue': ts},
        'lastMessage': {'stringValue': 'QA وسائط'},
    }}, 'PATCH')

    # ---------- المرسل: رسالتين «تُفتح مرة واحدة» ----------
    pa, ca = boot(profile + '-a', A, PWA, 'once_a')
    try:
        open_chat(ca, CID)
        STATE['ctx'] = D.preflight(ca, CID)
        ca.ev(send_once_js('#e91e63'))
        chk['مفتاح «تُفتح مرة واحدة» موجود'] = ca.until("!document.getElementById('modal').hidden && !!document.getElementById('preview-once')", 25) is True
        ca.ev("(()=>{const cb=document.getElementById('preview-once');cb.checked=true;document.getElementById('modal-ok').click();return 1})()")
        ca.until(bubble_js(0, "return 'OK'"), 40)
        ca.ev(send_once_js('#2196f3'))
        ca.until("!document.getElementById('modal').hidden && !!document.getElementById('preview-once')", 25)
        ca.ev("(()=>{const cb=document.getElementById('preview-once');cb.checked=true;document.getElementById('modal-ok').click();return 1})()")
        ca.until(bubble_js(1, "return 'OK'"), 40)
        ca.pump(2)
        sb = count_locked(ca)
        chk['رسالتين مقفولين عند المرسل'] = len(sb) >= 2 and all((not x['img']) for x in sb)
    finally:
        pa.kill()

    # ---------- السيرفر ----------
    docs = once_docs()
    chk['السيرفر: الرسالتين بـonce:true'] = len(docs) >= 2
    no_bytes = True; has_id = True
    for d in docs[:2]:
        f = (d.get('fields') or {})
        file = (f.get('file') or {}).get('mapValue', {}).get('fields', {}) or {}
        if 'data' in file: no_bytes = False
        if not (file.get('fileId') or {}).get('stringValue'): has_id = False
    chk['السيرفر: البايتات مش جوه الرسالة'] = no_bytes and has_id
    notes = 0
    for d in docs[:2]:
        mid = d['name'].split('/')[-1]
        try:
            n = sa.api(sa.FS + '/fileNotes/%s' % mid) or {}
            if ((n.get('fields') or {}).get('data') or {}).get('stringValue'): notes += 1
        except Exception:
            pass
    chk['السيرفر: البايتات في fileNotes'] = notes >= 2

    # ---------- المستلم ----------
    pb, cb_ = boot(profile + '-b', B, PWB, 'once_b')
    try:
        open_chat(cb_, CID)
        cb_.until(bubble_js(1, "return 'OK'"), 40)
        rb = count_locked(cb_)
        chk['المستلم: الاتنين مقفولين قبل الفتح'] = len(rb) >= 2 and all((not x['img']) and ('افتح' in str(x['btn'])) for x in rb)

        cb_.ev(bubble_js(0, "b.querySelector('button').click();return 1"))
        chk['أول ضغطة فتحت الشاشة الكاملة بصورة'] = cb_.until(
            "(()=>{const v=document.getElementById('media-viewer');if(!v)return false;"
            "const i=v.querySelector('.mv-img');return !!(i&&String(i.getAttribute('src')||'').indexOf('data:')===0)})()", 25) is True
        chk['شاشة العرض من غير شريط تنزيل/تعديل'] = cb_.ev(
            "(()=>{const v=document.getElementById('media-viewer');if(!v)return 'NOVIEWER';const bar=v.querySelector('.mv-bar');return !!(bar&&bar.hidden)})()") is True
        cb_.ev("(()=>{const v=document.getElementById('media-viewer');if(v)v.querySelector('.mv-x').click();return 1})()")
        cb_.pump(2)
        after = count_locked(cb_)
        first = after[0] if after else {}
        chk['بعد الإغلاق: الأولى «اتفتحت»'] = ('اتفتحت' in str(first.get('btn', ''))) and first.get('dis') is True
        cb_.ev(bubble_js(0, "b.querySelector('button').click();return 1"))
        cb_.pump(2)
        chk['الضغطة التانية على الأولى مابتفتحش'] = cb_.ev("!document.getElementById('media-viewer')") is True
        # ★ الحالة اللي كانت ناقصة: التانية لازم تفضل مقفولة
        second = after[1] if len(after) > 1 else {}
        chk['التانية لسه مقفولة (مش اتقفلت مع الأولى)'] = ('افتح' in str(second.get('btn', ''))) and second.get('dis') is False
        cb_.ev(bubble_js(1, "b.querySelector('button').click();return 1"))
        chk['والتانية بتفتح فعلًا'] = cb_.until(
            "(()=>{const v=document.getElementById('media-viewer');if(!v)return false;"
            "const i=v.querySelector('.mv-img');return !!(i&&String(i.getAttribute('src')||'').indexOf('data:')===0)})()", 25) is True
    finally:
        pb.kill()
        cleanup()
    return chk


if __name__ == '__main__':
    name, idx = sys.argv[1], sys.argv[2]
    fn = {'viewonce': sc_viewonce}[name]
    t0 = time.time()
    rec = {'fixture': name, 'run': int(idx), 'version': D.live_version()}
    try:
        checks = fn(D.fresh_profile(name)); rec['checks'] = {k: bool(v) for k, v in checks.items()}; rec['skipped'] = None
    except D.SkipRun as e:
        rec['checks'] = None; rec['skipped'] = str(e)
    except Exception as e:
        rec['checks'] = None; rec['skipped'] = 'ERR ' + str(e)[:200]
    rec['ctx'] = STATE['ctx']; rec['seconds'] = round(time.time() - t0)
    print('RUN', json.dumps(rec, ensure_ascii=False))
