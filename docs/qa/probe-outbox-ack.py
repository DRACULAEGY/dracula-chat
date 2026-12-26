"""قياس وقت إزالة عنصر الطابور بعد الإرسال وانت بره المحادثة (رن واحد سريع)."""
import json, sys, time
sys.path.insert(0,'/workspace/dchat-profile-qa'); sys.path.insert(0,'/home/sandbox')
import dcprobe as D, sa
from websocket import create_connection
CID='LvIe7K8YnnXLjUNmnwLh5zqsDou2_rGGxdk2S7NUR5wf9lrWqw8AlGSf1'
creds=json.load(open('/home/sandbox/dchat-review-accts/creds.json')); PW=open(creds['01000000036']['pw_file']+'.test').read().strip()
TXT='ACK-%d'%int(time.time())
class C:
    def __init__(s,url): s.ws=create_connection(url,timeout=45,suppress_origin=True); s.i=0
    def send(s,m,**p):
        s.i+=1; s.ws.send(json.dumps({'id':s.i,'method':m,'params':p}))
        while True:
            r=json.loads(s.ws.recv())
            if r.get('id')==s.i: return r.get('result',{})
    def ev(s,c):
        r=s.send('Runtime.evaluate',expression=c,returnByValue=True,awaitPromise=True)
        return r.get('result',{}).get('value')
    def until(s,c,n=25):
        t=time.monotonic()
        while time.monotonic()-t<n:
            v=s.ev(c)
            if v: return v
            time.sleep(.4)
p,ws=D.launch(D.fresh_profile('ack')); c=C(ws)
c.send('Runtime.enable'); c.send('Page.enable')
c.send('Emulation.setDeviceMetricsOverride',mobile=True,width=390,height=844,deviceScaleFactor=2)
c.send('Page.navigate',url=D.SITE+'?ack=%d'%time.time_ns())
try:
    c.until("document.body?.dataset.screen==='#screen-auth'",50)
    c.ev("(()=>{document.querySelector('#auth-phone').value='01000000036';document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return 1})()"%json.dumps(PW))
    c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)",40)
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    c.until("document.body.dataset.screen==='#screen-home'",30); time.sleep(5)
    ctx=D.preflight(c,CID)
    c.ev("(()=>{const r=document.querySelector('[data-chat-id=\"%s\"]');if(!r)return 'NF';r.click();return 'OK'})()"%CID)
    c.until("document.body.dataset.screen==='#screen-chat'",20); time.sleep(3)
    t0=time.monotonic()
    c.ev("(()=>{const i=document.getElementById('msg-input');i.focus();i.value=%s;i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1})()"%json.dumps(TXT))
    time.sleep(.5)
    c.ev("(()=>{const b=document.getElementById('back-btn');if(!b)return 'NOBACK';b.click();return 1})()")
    def q():
        return c.ev("(()=>{try{const ks=Object.keys(localStorage).filter(k=>k.indexOf('outbox:')===0);let n=0,raw=[];ks.forEach(k=>{try{const v=JSON.parse(localStorage.getItem(k)||'[]');(Array.isArray(v)?v:[]).forEach(x=>{raw.push(String((x&&x.text)||'').slice(0,24));if(String((x&&x.text)||'').includes(%s))n++})}catch(e){raw.push('BAD:'+k)}});return JSON.stringify({n:n,keys:ks.length,raw:raw.slice(0,6)})}catch(e){return 'ERR '+e}})()"%json.dumps(TXT))
    removed=None
    while time.monotonic()-t0 < 30:
        v=q(); n=(json.loads(v).get('n') if isinstance(v,str) and v.startswith('{') else None)
        if n==0: removed=round(time.monotonic()-t0,1); break
        time.sleep(1.5)
    print(json.dumps({'text':TXT,'removed_after_s':removed,'queue_now':q(),'ctx':ctx,'version':D.live_version()},ensure_ascii=False))
finally:
    p.kill()
