import pathlib, json
import base64,json,subprocess,tempfile,time,urllib.request as u
from pathlib import Path
from websocket import create_connection
K='AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY'
creds=json.load(open('/home/sandbox/dchat-review-accts/creds.json')); A=creds['01000000036']
pwa=Path(A['pw_file']+'.test').read_text()
class Cdp:
 def __init__(self,url):self.ws=create_connection(url,timeout=40,suppress_origin=True);self.i=0
 def send(self,m,**p):
  self.i+=1;self.ws.send(json.dumps({'id':self.i,'method':m,'params':p}))
  while True:
   r=json.loads(self.ws.recv())
   if r.get('id')==self.i: return r.get('result',{})
 def ev(self,c):
  r=self.send('Runtime.evaluate',expression=c,returnByValue=True,awaitPromise=True)
  if 'exceptionDetails' in r: return {'ERR':str(r['exceptionDetails'])[:300]}
  return r.get('result',{}).get('value')
 def until(self,c,n=30):
  t=time.monotonic()
  while time.monotonic()-t<n:
   v=self.ev(c)
   if v:return v
   time.sleep(.3)
  return None
def shot(c,n): Path('/downloads/'+n+'.png').write_bytes(base64.b64decode(c.send('Page.captureScreenshot',format='png')['data']))
import sys, random
port=10311+random.randint(0,50); prof=tempfile.mkdtemp(prefix='dchat-smoke-')
p=subprocess.Popen(['google-chrome','--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=%d'%port,'--user-data-dir='+prof,'about:blank'],stdout=open('/tmp/smoke.log','w'),stderr=subprocess.STDOUT)
fails=[]
def chk(name,cond,detail=''):
    print(('PASS ' if cond else 'FAIL ')+name+(' :: '+str(detail) if detail else ''))
    if not cond: fails.append(name)
try:
    url=None
    for _ in range(80):
        try:
            for x in json.load(u.urlopen('http://127.0.0.1:%d/json/list'%port,timeout=2)):
                if x['type']=='page': url=x['webSocketDebuggerUrl']
        except Exception: pass
        if url:break
        time.sleep(.2)
    c=Cdp(url)
    c.send('Runtime.enable')
    c.send('Emulation.setDeviceMetricsOverride',mobile=True,width=390,height=844,deviceScaleFactor=1)
    c.send('Page.navigate',url='https://dracula-chat.web.app/?smoke='+str(time.time_ns()))
    c.until("document.body?.dataset.screen==='#screen-auth' && !!document.querySelector('#auth-phone')",60)
    c.ev("(()=>{window.__errs=[];window.addEventListener('error',e=>window.__errs.push(String(e.message)));window.addEventListener('unhandledrejection',e=>window.__errs.push('rej:'+String((e.reason&&e.reason.message)||e.reason)));return 1})()")
    c.ev("(()=>{document.querySelector('#auth-phone').value='01000000036';document.querySelector('#auth-pass').value=%s;document.querySelector('#auth-submit').click();return true})()"%json.dumps(pwa))
    c.until("['#screen-home','#screen-perms'].includes(document.body.dataset.screen)",45)
    c.ev("if(document.body.dataset.screen==='#screen-perms')document.querySelector('#perms-done').click();true")
    c.until("document.body.dataset.screen==='#screen-home'",35)
    time.sleep(7)
    rows=c.ev("document.querySelectorAll('#chat-list .row').length")
    chk('شاشة المحادثات فيها صفوف', rows>=1, rows)
    c.ev("document.querySelector('[data-tab=settings]').click();true"); time.sleep(3)
    srows=c.ev("(()=>{const c=document.getElementById('settings-card-ux');return c?c.querySelectorAll('.set-row').length:-1})()")
    allrows=c.ev("document.querySelectorAll('.set-row').length")
    chk('شاشة الإعدادات فيها 40 صف في الكارت و60 في الصفحة', srows>=40 and allrows>=60, 'card='+str(srows)+' all='+str(allrows))
    c.ev("document.querySelector('[data-tab=chats]').click();true"); time.sleep(2)
    c.ev("(()=>{const i=document.querySelector('#search-input');i.value='حساب';i.dispatchEvent(new Event('input',{bubbles:true}));return 1})()"); time.sleep(2.5)
    frows=c.ev("document.querySelectorAll('#chat-list .row').length")
    cnt=c.ev("(()=>{const x=document.getElementById('search-count');return x?x.innerText:'none'})()")
    chk('البحث بيفلتر', frows>=1 and str(frows) in str(cnt), 'rows='+str(frows)+' count='+str(cnt))
    c.ev("(()=>{const x=document.getElementById('search-clear');if(x)x.click();return 1})()"); time.sleep(1.5)
    chk('مسح البحث بيرجّع القائمة', c.ev("document.querySelectorAll('#chat-list .row').length")==rows)
    # ---- شاشة أفقية: عمود واحد، مفيش قص ولا تمرير أفقي ----
    c.ev("(()=>{const r=document.querySelector('#chat-list .row');if(r)r.click();return !!r})()")
    c.until("document.body.dataset.screen==='#screen-chat'", 25)
    time.sleep(2.5)
    c.send('Emulation.setDeviceMetricsOverride',mobile=True,width=844,height=390,deviceScaleFactor=2)
    time.sleep(2.5)
    hx=c.ev("Math.round(document.documentElement.scrollWidth)-Math.round(window.innerWidth)")
    comp=c.ev("(()=>{const r=document.getElementById('composer').getBoundingClientRect();return {top:Math.round(r.top),bottom:Math.round(r.bottom),vh:window.innerHeight}})()")
    homevis=c.ev("getComputedStyle(document.getElementById('screen-home')).display")
    ok_land = (hx is not None and hx<=1) and isinstance(comp,dict) and comp.get('bottom',9999)<=comp.get('vh',0)+1 and comp.get('top',0)>=0 and homevis=='none'
    chk('شاشة أفقية 844×390: عمود واحد بدون قص ولا تمرير أفقي', ok_land, {'hscroll':hx,'composer':comp,'home':homevis})
    # ---- الكومبوزر لازم يفضل ملزوق في آخر الشاشة، والشاشة نفسها ماتطولش أكتر من الـviewport ----
    def geom():
        return c.ev("(()=>{const f=document.getElementById('composer').getBoundingClientRect();const sc=document.getElementById('screen-chat').getBoundingClientRect();const ms=document.getElementById('messages');return {top:Math.round(f.top),bottom:Math.round(f.bottom),vh:Math.round(window.innerHeight),scr:Math.round(sc.height),msgs:Math.round(ms.getBoundingClientRect().height),n:document.querySelectorAll('#messages .msg').length}})()")
    gl = geom()
    chk('أفقي: شاشة المحادثة مش أطول من الشاشة', isinstance(gl,dict) and gl.get('scr',9999) <= gl.get('vh',0)+1, gl)
    chk('أفقي: الكومبوزر ملزوق في آخر الشاشة (فرق 0–12px عن vh)', isinstance(gl,dict) and 0 <= gl.get('vh',0)-gl.get('bottom',0) <= 12 and gl.get('top',0) > gl.get('vh',0)*0.4, gl)
    c.send('Emulation.setDeviceMetricsOverride',mobile=True,width=390,height=844,deviceScaleFactor=1)
    time.sleep(2.5)
    gp = geom()
    chk('عمودي 390×844: شاشة المحادثة مش أطول من الشاشة', isinstance(gp,dict) and gp.get('scr',9999) <= gp.get('vh',0)+1, gp)
    chk('عمودي 390×844: الكومبوزر ملزوق في آخر الشاشة (فرق 0–12px عن vh)', isinstance(gp,dict) and 0 <= gp.get('vh',0)-gp.get('bottom',0) <= 12 and gp.get('top',0) > gp.get('vh',0)*0.4, gp)
    chk('الرسايل بتتمرر جوه المحادثة مش بتطول الشاشة', isinstance(gp,dict) and gp.get('msgs',9999) <= gp.get('vh',0)+1, gp)
    c.send('Emulation.setDeviceMetricsOverride',mobile=True,width=390,height=844,deviceScaleFactor=1)
    time.sleep(1.5)
    errs=c.ev("window.__errs") or []
    chk('مفيش أخطاء في الكونسول', len(errs)==0, errs[:3])
finally:
    p.kill()
print('RESULT:', 'PASS' if not fails else 'FAIL '+','.join(fails))
sys.exit(0 if not fails else 1)

