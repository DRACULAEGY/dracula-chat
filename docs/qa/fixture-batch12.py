"""فيكستشر الدفعة ١ (١٢ بند ظاهرين في الإعدادات) — بروتوكول dcprobe: بروفايل نضيف، ١٢ فحص."""
import json, sys, time
sys.path.insert(0, '/workspace/dchat-profile-qa'); sys.path.insert(0, '/home/sandbox')
import dcprobe as D
from websocket import create_connection

PHONE = '01000000036'
creds = json.load(open('/home/sandbox/dchat-review-accts/creds.json'))
PW = open(creds[PHONE]['pw_file'] + '.test').read().strip()
CID = 'LvIe7K8YnnXLjUNmnwLh5zqsDou2_rGGxdk2S7NUR5wf9lrRqW8AlGSf1'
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
        if 'exceptionDetails' in r: return 'ERR:' + str(r['exceptionDetails'])[:140]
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
    c.pump(7)
    return p, c


def go_settings(c):
    c.ev("(()=>{const t=document.querySelector('[data-tab=settings]');if(t)t.click();return 1})()")
    c.until("document.body.dataset.screen==='#screen-settings'", 20)
    c.pump(2)


def row(c, title):
    return c.ev("(()=>{const r=[...document.querySelectorAll('.set-row')].find(x=>x.innerText.includes(%s));if(!r)return 'NOROW';r.click();return 'OK'})()" % json.dumps(title))


def modal_text(c):
    return c.ev("(()=>{const m=document.getElementById('modal');if(!m||m.hidden)return 'NOMODAL';const t=document.getElementById('modal-title');return ((t?t.innerText:'')+' | '+(document.getElementById('modal-body').innerText||'')).replace(/\\n+/g,' | ')})()")


def close_modal(c):
    c.ev("(()=>{const b=document.getElementById('modal-cancel');if(b)b.click();else{const o=document.getElementById('modal-ok');if(o)o.click()}return 1})()")
    c.pump(.6)


def ok_modal(c):
    c.ev("(()=>{const o=document.getElementById('modal-ok');if(o)o.click();return 1})()")
    c.pump(.8)


def seed_self_chat(uid):
    import datetime as dt
    now = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    import sa
    sa.api(sa.FS + '/chats/' + uid, {'fields': {
        'members': {'arrayValue': {'values': [{'stringValue': uid}]}},
        'createdAt': {'timestampValue': now}, 'lastAt': {'timestampValue': now},
        'lastMessage': {'stringValue': 'QA الدفعة'}}}, 'PATCH')
    return uid


def seed_spoiler_msg(uid):
    import datetime as dt
    import sa
    now = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    sa.api(sa.FS + '/chats/' + uid + '/messages/qa_spoiler_1', {'fields': {
        'from': {'stringValue': uid}, 'type': {'stringValue': 'text'},
        'text': {'stringValue': 'ده ||سر|| مخفي'},
        'ts': {'timestampValue': now}}}, 'PATCH')


def sc_batch(profile):
    chk = {}
    UID = creds[PHONE]['uid']
    seed_self_chat(UID)
    seed_spoiler_msg(UID)
    p, c = boot(profile, 'batch12')
    try:
        STATE['ctx'] = D.preflight(c, CID)
        # نفتح محادثة الأول (لازم لـ«كمّل من حيث ما وقفت» و«إعدادات المحادثة»)
        c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]')||document.querySelector('[data-chat-id=\"%s\"]');if(r)r.click();return 1})()" % (UID, CID))
        c.until("document.body.dataset.screen==='#screen-chat'", 25)
        c.pump(4)
        go_settings(c)

        # ١) القاموس الشخصي
        r = row(c, 'القاموس الشخصي')
        t1 = modal_text(c) if r == 'OK' else ''
        c.ev("(()=>{const i=document.getElementById('dict-new');if(!i)return 0;i.value='سمسم';return 1})()")
        ok_modal(c)
        t1b = modal_text(c)
        chk['القاموس الشخصي: اتفتح واتضافت كلمة'] = (r == 'OK') and ('سمسم' in str(t1b)) and ('NOMODAL' not in str(t1b))
        close_modal(c)

        # ٢) مؤقت التركيز
        r = row(c, 'مؤقت التركيز')
        t2 = str(modal_text(c))
        ok_modal(c)
        f2 = c.ev("(()=>{try{const f=JSON.parse(localStorage.getItem('dcFocus')||'null');const u=JSON.parse(localStorage.getItem('dchat.ux')||'{}');return !!(f&&f.until>Date.now())&&u.muteAll===true}catch(e){return false}})()")
        close_modal(c)
        r = row(c, 'مؤقت التركيز')
        ok_modal(c)
        f2b = c.ev("(()=>{try{const u=JSON.parse(localStorage.getItem('dchat.ux')||'{}');return u.muteAll===false}catch(e){return false}})()")
        close_modal(c)
        chk['مؤقت التركيز: بيكتم الكل ويرجّعه'] = (r == 'OK') and f2 is True and f2b is True

        # ٣) سجل اليوم
        r = row(c, 'سجل اليوم')
        t3 = str(modal_text(c))
        chk['سجل اليوم: بيعرض عدّادات'] = (r == 'OK') and ('رسالة بعتّها النهاردة' in t3) and ('محادثة فتحتها النهاردة' in t3)
        close_modal(c)

        # ٤) صندوق اقتراحات مجهول
        r = row(c, 'صندوق اقتراحات مجهول')
        before = str(modal_text(c))
        c.ev("(()=>{const i=document.getElementById('anon-txt');if(!i)return 0;i.value='اقتراح تجربة';return 1})()")
        ok_modal(c)
        after = str(modal_text(c))
        chk['صندوق مجهول: محلي ومفيش وعد بإرسال'] = (r == 'OK') and ('1 اقتراح' in after) and ('مفيش إرسال' in after)
        close_modal(c)

        # ٥) شكاوى برقم تذكرة
        r = row(c, 'شكاوى واقتراحات')
        c.ev("(()=>{const i=document.getElementById('tkt-txt');if(!i)return 0;i.value='تجربة شكوى';return 1})()")
        ok_modal(c)
        t5 = str(modal_text(c))
        chk['شكاوى: رقم تذكرة ظهر'] = (r == 'OK') and ('T-' in t5)
        close_modal(c)

        # ٦) كمّل من حيث ما وقفت
        r = row(c, 'كمّل من حيث ما وقفت')
        t6 = str(modal_text(c))
        chk['كمّل من حيث ما وقفت: بيعرف آخر محادثة'] = (r == 'OK') and ('NOMODAL' not in t6) and ('لسه مفتحتش' not in t6)
        close_modal(c)

        # ٧) تذكير غير المقروءة
        r = row(c, 'تذكير الرسائل غير المقروءة')
        t7 = str(modal_text(c))
        chk['تذكير غير المقروءة: بيعدّ'] = (r == 'OK') and ('مش مقروءة' in t7)
        close_modal(c)

        # ٨) إعدادات المحادثة
        r = row(c, 'إعدادات منفصلة لكل محادثة')
        t8 = str(modal_text(c))
        has_accent = c.ev("!!document.getElementById('chat-accent')") is True
        chk['إعدادات المحادثة: كتم + لون'] = (r == 'OK') and ('كتم إشعارات المحادثة' in t8) and has_accent
        c.ev("(()=>{const m=document.getElementById('chat-mute');if(m)m.checked=true;return 1})()")
        ok_modal(c)
        saved = c.ev("(()=>{try{const ks=Object.keys(localStorage).filter(k=>k.indexOf('dcChatCfg:')===0);for(const k of ks){const v=JSON.parse(localStorage.getItem(k)||'{}');if(v&&v.mute===true)return k}return ''}catch(e){return ''}})()")
        muted_off = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcChatCfg:')===0);const id=k?k.split(':')[1]:'';return typeof window.__dcShouldNotify==='function'?window.__dcShouldNotify(id):'NOFN'}catch(e){return 'ERR'}})()")
        chk['كتم المحادثة: بيمنع الإشعار فعلًا'] = (saved != '') and (muted_off is False)
        close_modal(c)

        # ٩) ألبومات ذكية
        r = row(c, 'ألبومات ذكية')
        t9 = str(modal_text(c))
        chk['ألبومات ذكية: قايمة ألبومات'] = (r == 'OK') and ('NOMODAL' not in t9) and ('وسيط' in t9 or 'مفيش' in t9)
        close_modal(c)

        # ١٠) الرسائل المحفوظة
        r = row(c, 'الرسائل المحفوظة')
        t10 = str(modal_text(c))
        chk['الرسائل المحفوظة: بتفتح'] = (r == 'OK') and ('رسالة محفوظة' in t10)
        close_modal(c)

        # ١١) بطاقة تعريف تفاعلية
        r = row(c, 'بطاقة تعريف تفاعلية')
        t11 = str(modal_text(c))
        btns = c.ev("!!(document.getElementById('card-copy-name')&&document.getElementById('card-copy-phone')&&document.getElementById('card-share'))")
        chk['بطاقة تعريف: ٣ أزرار'] = (r == 'OK') and btns is True
        close_modal(c)

        # ٣٠) ستوري لأشخاص مختارين
        r = row(c, 'ستوري لأشخاص مختارين')
        c.ev("(()=>{const b=document.querySelector('[data-aud]');if(b)b.click();return 1})()")
        c.pump(1)
        aud = c.ev("(()=>{try{const a=JSON.parse(localStorage.getItem('dcStoryAudience')||'null');return Array.isArray(a)?a.length:0}catch(e){return -1}})()")
        vis = c.ev("(()=>{try{return typeof window.__dcStoryVisible==='function'?window.__dcStoryVisible('zzz_not_listed'):'NOFN'}catch(e){return 'ERR'}})()")
        chk['ستوري مختارين: غير المختار مابيشوفش'] = (r == 'OK') and (aud == 1) and (vis is False)
        close_modal(c)

        # ٣١) قائمة حضور
        r = row(c, 'قائمة حضور اختيارية')
        c.ev("(()=>{const i=document.getElementById('att-name');if(!i)return 0;i.value='محمد';return 1})()")
        ok_modal(c)
        att = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcAttend:')===0);return k?JSON.parse(localStorage.getItem(k)).length:0}catch(e){return -1}})()")
        chk['قائمة حضور: الاسم اتضاف'] = (r == 'OK') and (att == 1)
        close_modal(c)

        # ٣٢) خلفية مموّهة
        r = row(c, 'خلفية مموّهة')
        c.pump(1)
        bf = c.ev("(()=>{const m=document.getElementById('messages');return m?String(m.style.backdropFilter||''):''})()")
        chk['خلفية مموّهة: التأثير اتطبق'] = (r == 'OK') and ('blur' in str(bf))
        go_settings(c)

        # ٣٣) عدّاد صداقة
        r = row(c, 'عدّاد صداقة')
        d33 = c.ev("(()=>{const e=document.getElementById('fr-days');return e?e.textContent.trim():''})()")
        chk['عدّاد صداقة: بيعرض أيام ووسائط'] = (r == 'OK') and (d33 != '')
        close_modal(c)

        # ٣٤) نص مخفي
        sp = c.ev("(()=>{try{return typeof window.__dcSpoiler==='function'?String(window.__dcSpoiler('ده ||سر|| مخفي')).indexOf('dc-spoiler')>=0:'NOFN'}catch(e){return 'ERR'}})()")
        chk['نص مخفي: بيتغطى'] = sp is True

        # ٣٥) جودة HD
        r = row(c, 'جودة HD')
        c.pump(1)
        q = c.ev("(()=>{try{return window.__dcImgQuality()}catch(e){return -1}})()")
        chk['جودة HD: الجودة اتغيرت'] = (r == 'OK') and (q == 0.92)
        go_settings(c)


        # ٣٧) اسم مستعار
        r = row(c, 'اسم مستعار')
        c.ev("(()=>{const i=document.getElementById('nick-in');if(!i)return 0;i.value='أحمد';return 1})()")
        ok_modal(c)
        nk = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcNick:')===0);return k?JSON.parse(localStorage.getItem(k)):''}catch(e){return ''}})()")
        chk['اسم مستعار: اتحفظ'] = (r == 'OK') and (nk == 'أحمد')
        close_modal(c)

        # ٣٨) تحويل وحدات
        r = row(c, 'تحويل وحدات')
        ok_modal(c)
        u = c.ev("(()=>{const e=document.getElementById('u-out');return e?e.textContent.trim():''})()")
        chk['تحويل وحدات: ١ متر = ٣.٢٨١ قدم'] = (r == 'OK') and (u == '3.281')
        close_modal(c)

        # ٣٩) حاسبة النسبة
        r = row(c, 'حاسبة النسبة')
        ok_modal(c)
        pc = c.ev("(()=>{const e=document.getElementById('pc-out');return e?e.textContent.trim():''})()")
        chk['حاسبة النسبة: ١٥٪ من ٢٠٠ = ٣٠'] = (r == 'OK') and (pc == '30')
        close_modal(c)

        # ٤٠) الاسم المستعار في القايمة
        nick_set = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcNick:')===0);if(!k)return false;return k.split(':')[1]}catch(e){return false}})()")
        if nick_set:
            c.ev("(()=>{const t=document.querySelector('[data-tab=chats]');if(t)t.click();return 1})()")
            c.pump(3)
            rowtxt = c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');return r?r.innerText:''})()" % nick_set)
            chk['اسم مستعار: بيظهر في القايمة'] = 'أحمد' in str(rowtxt)
        else:
            chk['اسم مستعار: بيظهر في القايمة'] = False

        # ٤١) سبويلر في رسالة حقيقية
        c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(r)r.click();return 1})()" % UID)
        c.until("document.body.dataset.screen==='#screen-chat'", 20)
        c.pump(4)
        spd = c.ev("!!document.querySelector('#messages .dc-spoiler')")
        chk['نص مخفي: ظاهر في رسالة فعلية'] = spd is True

        # ٤٢+٤٣) البلور والخط بيفضلوا بعد الريلود
        c.ev("(()=>{location.reload();return 1})()")
        c.pump(14)
        bl = c.ev("(()=>{const m=document.getElementById('messages');return m?String(m.style.backdropFilter||''):''})()")
        fo = c.ev("(()=>{const m=document.getElementById('messages');return m?String(m.style.fontFamily||''):''})()")
        chk['خلفية مموّهة: بتفضل بعد الريلود'] = 'blur' in str(bl)
        chk['الخط: بيفضل بعد الريلود'] = str(fo).strip() != ''

        # ٢٣) كلمة مرور للمحادثة
        c.ev("(()=>{const b=document.getElementById('modal-cancel');if(b)b.click();return 1})()")
        c.pump(1)
        go_settings(c)
        r = row(c, 'كلمة مرور للمحادثة')
        t23 = str(modal_text(c))
        c.ev("(()=>{const i=document.getElementById('pin-set');if(!i)return 0;i.value='4321';return 1})()")
        ok_modal(c)
        pin_set = c.ev("(()=>{try{return Object.keys(localStorage).filter(k=>k.indexOf('dcPin:')===0).length}catch(e){return -1}})()")
        blocked = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcPin:')===0);if(!k)return 'NOKEY';const id=k.split(':')[1];window.__dcAskPinOpen(id,'','');const m=document.getElementById('modal');return !!(m&&!m.hidden&&document.getElementById('pin-in'))}catch(e){return 'ERR'}})()")
        c.ev("(()=>{const i=document.getElementById('pin-in');if(i)i.value='0000';const o=document.getElementById('modal-ok');if(o)o.click();return 1})()")
        c.pump(1)
        still_locked = c.ev("(()=>{const m=document.getElementById('modal');return !!(m&&!m.hidden&&document.getElementById('pin-in'))})()")
        chk['قفل المحادثة: بيمنع الغلط'] = (r == 'OK') and ('كلمة سر' in t23) and (pin_set == 1) and (blocked is True) and (still_locked is True)
        c.ev("(()=>{const i=document.getElementById('pin-in');if(i)i.value='4321';const o=document.getElementById('modal-ok');if(o)o.click();return 1})()")
        c.pump(2)
        unlocked = c.ev("(()=>{const m=document.getElementById('modal');return !(m&&!m.hidden)})()")
        chk['قفل المحادثة: بيفتح بالصح'] = unlocked is True
        close_modal(c)

        # ٢٤) وسوم الرسايل
        go_settings(c)
        r = row(c, 'وسوم الرسايل')
        c.ev("(()=>{const i=document.getElementById('tag-txt');if(!i)return 0;i.value='مهم';return 1})()")
        ok_modal(c)
        tg = c.ev("(()=>{try{const k=Object.keys(localStorage).find(x=>x.indexOf('dcTags:')===0);if(!k)return 0;return Object.keys(JSON.parse(localStorage.getItem(k)||'{}')).length}catch(e){return -1}})()")
        t24 = str(modal_text(c))
        chk['وسوم الرسايل: الوسم اتخزن وظهر'] = (r == 'OK') and (tg == 1) and ('مهم' in t24)
        close_modal(c)

        # ٢٥) رد آلي خارج أوقات العمل
        r = row(c, 'رد آلي خارج أوقات العمل')
        c.ev("(()=>{const now=new Date();const f=String(now.getHours()).padStart(2,'0')+':00';const t=String(Math.min(23,now.getHours()+1)).padStart(2,'0')+':59';const a=document.getElementById('wh-from'),b=document.getElementById('wh-to');if(a)a.value=f;if(b)b.value=t;return 1})()")
        ok_modal(c)
        inwork = c.ev("(()=>{try{return window.__dcInWorkHours()}catch(e){return 'ERR'}})()")
        c.ev("(()=>{try{localStorage.setItem('dcWorkHours',JSON.stringify({from:'00:00',to:'00:01'}));return 1}catch(e){return 0}})()")
        outwork = c.ev("(()=>{try{return window.__dcInWorkHours()}catch(e){return 'ERR'}})()")
        chk['رد آلي خارج أوقات العمل: الشرط بيفرّق'] = (r == 'OK') and (inwork is True) and (outwork is False)
        close_modal(c)

        # ٢٠) خطوط عربية
        r = row(c, 'خطوط عربية')
        t20 = str(modal_text(c))
        c.ev("(()=>{const b=document.querySelector('[data-font=cairo]');if(b)b.click();return 1})()")
        c.pump(1)
        ft = c.ev("(()=>{try{return localStorage.getItem('dcFont')||''}catch(e){return ''}})()")
        chk['خطوط عربية: اتغير الخط'] = (r == 'OK') and ('خط' in t20) and (str(ft).strip('"') == 'cairo')
        close_modal(c)

        # ٢١) دردشة ذاتية
        r = row(c, 'دردشة ذاتية')
        t21 = str(modal_text(c))
        chk['دردشة ذاتية: بتفتح'] = (r == 'OK') and ('محادثة مع نفسك' in t21)
        close_modal(c)

        # ٢٢) وضع القيادة الآمنة
        r = row(c, 'وضع القيادة الآمنة')
        t22 = str(modal_text(c))
        n22 = c.ev("(()=>{const a=document.getElementById('drive-call'),b=document.getElementById('drive-reply'),d=document.getElementById('drive-home');return !!(a&&b&&d)})()")
        chk['وضع القيادة: ٣ أزرار كبيرة'] = (r == 'OK') and n22 is True
        close_modal(c)

        # ١٤) منبه يومي
        r = row(c, 'منبه يومي')
        t14 = str(modal_text(c))
        ok_modal(c)
        rm = c.ev("(()=>{try{const v=JSON.parse(localStorage.getItem('dcReminder')||'null');return !!(v&&v.on)}catch(e){return false}})()")
        close_modal(c)
        fired = c.ev("(()=>{try{const now=new Date();const t=String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');const r=JSON.parse(localStorage.getItem('dcReminder')||'{}');r.time=t;r.lastFired='';localStorage.setItem('dcReminder',JSON.stringify(r));if(typeof window.__dcCheckReminder==='function')window.__dcCheckReminder();const after=JSON.parse(localStorage.getItem('dcReminder')||'{}');return after.lastFired===now.toISOString().slice(0,10)}catch(e){return 'ERR'}})()")
        chk['منبه يومي: بيطلع إشعار فعلًا'] = (r == 'OK') and ('منبه يومي' in t14) and rm is True and (fired is True)

        # ١٥) قائمة مهام
        r = row(c, 'قائمة مهام سريعة')
        c.ev("(()=>{const i=document.getElementById('task-new');if(!i)return 0;i.value='مهمة تجربة';return 1})()")
        ok_modal(c)
        t15 = str(modal_text(c))
        chk['قائمة مهام: اتضافت'] = (r == 'OK') and ('مهمة تجربة' in t15)
        close_modal(c)

        # ١٦) ملاحظة سريعة
        r = row(c, 'ملاحظة سريعة')
        c.ev("(()=>{const i=document.getElementById('note-txt');if(!i)return 0;i.value='ملاحظة تجربة';return 1})()")
        ok_modal(c)
        nt = c.ev("(()=>{try{const v=localStorage.getItem('dcNote')||'';return v.indexOf('ملاحظة تجربة')>=0}catch(e){return false}})()")
        chk['ملاحظة سريعة: اتحفظت'] = (r == 'OK') and nt is True
        close_modal(c)

        # ١٧) حاسبة العمر
        r = row(c, 'حاسبة العمر')
        c.ev("(()=>{const i=document.getElementById('age-date');if(!i)return 0;i.value='2005-06-22';return 1})()")
        ok_modal(c)
        t17 = str(modal_text(c))
        chk['حاسبة العمر: حسبت'] = (r == 'OK') and ('سنة' in t17) and ('يوم' in t17)
        close_modal(c)

        # ١٨) تقسيم الفاتورة
        r = row(c, 'تقسيم الفاتورة')
        c.ev("(()=>{const a=document.getElementById('bill-total'),b=document.getElementById('bill-people');if(a)a.value='100';if(b)b.value='4';return 1})()")
        ok_modal(c)
        t18 = str(modal_text(c))
        chk['تقسيم الفاتورة: حسبت ٢٥'] = (r == 'OK') and ('25' in t18)
        close_modal(c)

        # ١٩) حالة التخزين
        r = row(c, 'حالة التخزين')
        t19 = str(modal_text(c))
        chk['حالة التخزين: بتعدّ'] = (r == 'OK') and ('كيلو' in t19 or 'ك.ب' in t19)
        close_modal(c)

        # ١٢) محادثات الأولوية
        r = row(c, 'محادثات الأولوية')
        n = c.ev("(()=>{const b=document.querySelector('[data-prio]');if(!b)return 'NOBTN';b.click();return 'ok'})()")
        c.pump(1)
        t12 = str(modal_text(c))
        pr = c.ev("(()=>{try{return JSON.parse(localStorage.getItem('dcPriority')||'[]').length}catch(e){return -1}})()")
        chk['محادثات الأولوية: التعليم اشتغل'] = (r == 'OK') and (n == 'ok') and (isinstance(pr, int) and pr >= 1) and ('⚡' in t12)
        close_modal(c)
    finally:
        p.kill()
    try:
        import sa
        uid = creds[PHONE]['uid']
        d = sa.api(sa.FS + '/users/' + uid + '/private/feedback')
        tickets = ((d.get('fields') or {}).get('tickets') or {}).get('arrayValue', {}).get('values', [])
        chk['شكاوى: اتكتبت على السيرفر'] = len(tickets) >= 1
    except Exception:
        chk['شكاوى: اتكتبت على السيرفر'] = False
    try:
        src = open('/home/sandbox/dc/web/app.js', encoding='utf-8').read()
        i_guard = src.index('if (childState().on && !_childC && chatId)')
        i_last = src.index("localStorage.setItem('dcLastChat'", i_guard)
        chk['آخر محادثة بتتسجل بعد فحص الأطفال'] = i_last > i_guard
        chk['حد تحميل المحادثات ٥٠'] = 'chatsHasMore = snap.docs.length >= 50' in src
    except Exception:
        chk['آخر محادثة بتتسجل بعد فحص الأطفال'] = False
        chk['حد تحميل المحادثات ٥٠'] = False
    return chk


if __name__ == '__main__':
    name, idx = sys.argv[1], sys.argv[2]
    fn = {'batch12': sc_batch}[name]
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
