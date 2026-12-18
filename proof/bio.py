#!/usr/bin/env python3
"""Enrols a fingerprint on the emulator, then proves the app unlocks with it."""
import subprocess, re, time, os, json
OUT = os.environ.get('OUT', 'proof-out'); os.makedirs(OUT, exist_ok=True)
LOG = open(os.path.join(OUT, 'bio.log'), 'w', encoding='utf-8')
res = {}
def log(*a):
    m=' '.join(str(x) for x in a); print(m, flush=True); LOG.write(m+'\n'); LOG.flush()
def adb(*a, timeout=180):
    try: return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired: return subprocess.CompletedProcess([],1,'','timeout')
def shot(n):
    with open(os.path.join(OUT,n+'.png'),'wb') as f:
        subprocess.run(['adb','exec-out','screencap','-p'], stdout=f, timeout=180)
    log('shot', n)
def ui():
    for _ in range(3):
        adb('shell','uiautomator','dump','/sdcard/ui.xml')
        x=adb('shell','cat','/sdcard/ui.xml').stdout or ''
        if '<hierarchy' in x:
            return [dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1))) for m in re.finditer(r'<node\b([^>]*)>', x)]
        time.sleep(1.5)
    return []
def bc(n):
    m=re.search(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', n.get('bounds',''))
    if not m: return None
    x1,y1,x2,y2=map(int,m.groups())
    return None if (x2<=x1 or y2<=y1) else ((x1+x2)//2,(y1+y2)//2)
def label(n): return ((n.get('text') or '')+' '+(n.get('content-desc') or '')).strip()
def alltext(ns): return ' | '.join(t for t in (label(n) for n in ns) if t)
def find(ns, pat, exact=False):
    rx=re.compile(pat)
    for n in ns:
        t=label(n)
        if (t==pat) if exact else rx.search(t):
            b=bc(n)
            if b: return b,t
    return None,None
def edits(ns, lock=None):
    out=[]
    for n in ns:
        if 'EditText' in (n.get('class') or ''):
            b=bc(n)
            if not b: continue
            is_lock='كلمة القفل' in label(n)
            if lock is None or is_lock==lock: out.append(b)
    return out
def tap(p):
    if not p: return False
    adb('shell','input','tap',str(p[0]),str(p[1])); time.sleep(0.7); return True
def typ(t): adb('shell','input','text',t); time.sleep(0.6)
def kb(): adb('shell','input','keyevent','111'); time.sleep(0.5)
def finger():
    adb('emu','finger','touch','1'); time.sleep(1.4)

def unlock_device():
    adb('shell','input','keyevent','224'); time.sleep(1)
    adb('shell','input','keyevent','82'); time.sleep(1)
    adb('shell','input','swipe','540','1800','540','700'); time.sleep(1.5)
    adb('shell','input','text','1234'); time.sleep(0.5)
    adb('shell','input','keyevent','66'); time.sleep(1.5)

def enrol():
    adb('shell','locksettings','set-pin','1234'); time.sleep(1)
    unlock_device()
    adb('shell','am','start','-a','android.settings.SECURITY_SETTINGS'); time.sleep(4)
    shot('b0-security')
    taps=[r'^Fingerprint$', r'^Fingerprints$', r'^Add fingerprint$', r'^Add a fingerprint$',
          r'^I agree$', r'^Agree$', r'^Next$', r'^Continue$', r'^Set up$', r'^Set up fingerprint$',
          r'^Done$', r'^Fingerprint \+ PIN$', r'^Fingerprint \+ Pattern$', r'^Add$']
    for i in range(45):
        ns=ui(); txt=alltext(ns)
        if re.search(r'[Tt]ouch the sensor|[Ll]ift|[Hh]old|[Pp]lace your finger|[Tt]ry again', txt):
            finger(); log(i, 'finger touch'); continue
        if re.search(r'[Ee]nrolled|Fingerprint 1|fingerprint is set', txt):
            log(i, 'enrolled?', txt[:200]); res['enrolled']=True; break
        # PIN confirm screen (device credential re-entry)
        e=edits(ns)
        if e and re.search(r'PIN|pin|[Cc]onfirm', txt):
            tap(e[0]); typ('1234'); adb('shell','input','keyevent','66'); time.sleep(2); continue
        if re.search(r'PIN|PIN code|device PIN', txt) and not e:
            adb('shell','input','keyevent','66'); time.sleep(1.5); continue
        done=False
        for p in taps:
            b,t=find(ns,p)
            if b:
                log(i,'tap',t); tap(b); done=True; time.sleep(1.8); break
        if not done:
            log(i,'no match; texts:', txt[:300])
            if i%6==0: shot('b-step-%02d'%i)
            time.sleep(1.5)
    shot('b9-after-enrol')
    d=adb('shell','dumpsys','fingerprint').stdout or ''
    log('dumpsys fingerprint:', d[-600:])
    res['enrolled'] = res.get('enrolled') or ('Enrolled' in d or 'enrolled' in d.lower())

def main():
    adb('shell','svc','power','stayon','true')
    # 1. first open -> set the app password
    adb('shell','am','start','-n','com.dracula.chat/.MainActivity'); time.sleep(9)
    ns=ui(); e=edits(ns, True)
    log('setup fields', len(e), alltext(ns)[:200])
    if len(e)>=2:
        tap(e[0]); typ('1234'); adb('shell','input','keyevent','61'); time.sleep(0.5); typ('1234'); kb()
        ns=ui(); b,_=find(ns,'حفظ'); tap(b); time.sleep(3)
    shot('b1-password-set')
    # 2. enrol a fingerprint
    enrol()
    # 3. relaunch: the lock screen must offer fingerprint
    adb('shell','am','force-stop','com.dracula.chat'); time.sleep(2)
    adb('shell','am','start','-n','com.dracula.chat/.MainActivity'); time.sleep(9)
    shot('b2-lock-with-fingerprint')
    ns=ui(); txt=alltext(ns)
    log('lock screen:', txt[:300])
    res['fingerprint_button']= 'البصمة' in txt
    b,t=find(ns,'البصمة')
    if tap(b):
        time.sleep(3); shot('b3-biometric-prompt')
        ns=ui(); log('prompt:', alltext(ns)[:300])
        for _ in range(3):
            finger()
            ns=ui()
            if 'قفل التطبيق' not in alltext(ns): break
        time.sleep(2); shot('b4-fingerprint-unlocked')
        res['fingerprint_unlocked']= 'قفل التطبيق' not in alltext(ns)
        log('after fingerprint:', alltext(ns)[:300])
    json.dump(res, open(os.path.join(OUT,'bio-result.json'),'w'), ensure_ascii=False, indent=1)
    log('RESULT', json.dumps(res, ensure_ascii=False))

if __name__=='__main__': main()
