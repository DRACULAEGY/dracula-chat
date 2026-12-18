#!/usr/bin/env python3
"""Drives the app-lock proof on the emulator with adb only (works on a release build)."""
import subprocess, re, time, os, json, sys

OUT = os.environ.get('OUT', 'proof-out')
os.makedirs(OUT, exist_ok=True)
LOG = open(os.path.join(OUT, 'lock.log'), 'w', encoding='utf-8')
res = {}

def log(*a):
    m = ' '.join(str(x) for x in a)
    print(m, flush=True)
    LOG.write(m + '\n'); LOG.flush()

def adb(*args, timeout=180):
    try:
        return subprocess.run(['adb'] + list(args), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        log('adb timeout', args)
        return subprocess.CompletedProcess([], 1, '', 'timeout')

def shot(name):
    p = os.path.join(OUT, name + '.png')
    try:
        with open(p, 'wb') as f:
            subprocess.run(['adb', 'exec-out', 'screencap', '-p'], stdout=f, timeout=180)
        log('shot', name)
    except Exception as e:
        log('shot failed', name, e)

def ui():
    for _ in range(3):
        adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
        x = adb('shell', 'cat', '/sdcard/ui.xml').stdout or ''
        if '<hierarchy' in x:
            nodes = []
            for m in re.finditer(r'<node\b([^>]*)>', x):
                nodes.append(dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1))))
            return nodes
        time.sleep(1.5)
    return []

def bcenter(n):
    m = re.search(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', n.get('bounds', ''))
    if not m:
        return None
    x1, y1, x2, y2 = map(int, m.groups())
    if x2 <= x1 or y2 <= y1:
        return None
    return ((x1 + x2) // 2, (y1 + y2) // 2)

def label(n):
    return ((n.get('text') or '') + ' ' + (n.get('content-desc') or '')).strip()

def alltext(nodes):
    return ' | '.join(t for t in (label(n) for n in nodes) if t)

def find(nodes, pat, exact=False):
    rx = re.compile(pat)
    for n in nodes:
        t = label(n)
        if (t == pat) if exact else rx.search(t):
            b = bcenter(n)
            if b:
                return b, t
    return None, None

def edits(nodes, lock=None):
    out = []
    for n in nodes:
        if 'EditText' in (n.get('class') or ''):
            b = bcenter(n)
            if not b:
                continue
            is_lock = 'كلمة القفل' in label(n)
            if lock is None or is_lock == lock:
                out.append(b)
    return out

def lock_edits(nodes): return edits(nodes, True)
def web_edits(nodes): return edits(nodes, False)

def tap(pt):
    if not pt:
        return False
    adb('shell', 'input', 'tap', str(pt[0]), str(pt[1]))
    time.sleep(0.8)
    return True

def typ(t):
    adb('shell', 'input', 'text', t)
    time.sleep(0.8)

def hide_kb():
    adb('shell', 'input', 'keyevent', '111')
    time.sleep(0.6)

def launch():
    adb('shell', 'am', 'start', '-n', 'com.dracula.chat/.MainActivity')
    time.sleep(9)

def key(k): adb('shell','input','keyevent',k); time.sleep(0.5)

def lock_title(txt):
    return ('قفل التطبيق' in txt) and ('أنشئ' not in txt)

def main():
    adb('shell','svc','power','stayon','true')
    adb('shell','settings','put','system','screen_off_timeout','3600000')
    log('wm size:', adb('shell','wm','size').stdout.strip())

    # ---- 1. first open: set the app password
    launch()
    shot('1-lock-setup')
    nodes = ui(); txt = alltext(nodes)
    log('setup screen:', txt[:300])
    res['setup_screen'] = 'أنشئ' in txt
    e = lock_edits(nodes)
    log('setup edit fields:', len(e))
    if e:
        tap(e[0]); typ('1234'); key('61'); typ('1234'); hide_kb()
        nodes = ui()
        b, t = find(nodes, 'حفظ', exact=True)
        log('save button:', t, b)
        tap(b); time.sleep(3)
    shot('2-after-setup')
    nodes = ui(); txt = alltext(nodes)
    res['setup_done_unlocked'] = 'أنشئ' not in txt and not lock_title(txt)
    log('after setup:', txt[:300])

    # ---- 2. lock on open
    adb('shell','am','force-stop','com.dracula.chat'); time.sleep(2)
    launch()
    shot('3-lock-on-open')
    nodes = ui(); txt = alltext(nodes)
    res['lock_on_open'] = lock_title(txt)
    log('lock screen:', txt[:300])

    # ---- 3. wrong password refused
    e = lock_edits(nodes)
    if e:
        tap(e[0]); typ('9999'); hide_kb()
        nodes = ui()
        b, t = find(nodes, 'فتح', exact=True)
        log('unlock button:', t, b)
        tap(b); time.sleep(2.5)
    shot('4-wrong-password')
    nodes = ui(); txt = alltext(nodes)
    res['wrong_refused'] = ('غلط' in txt) and lock_title(txt)
    log('wrong pw screen:', txt[:300])

    # ---- 4. right password unlocks
    e = lock_edits(nodes)
    if e:
        tap(e[0]); typ('1234'); hide_kb()
        nodes = ui()
        b, t = find(nodes, 'فتح', exact=True)
        tap(b); time.sleep(3)
    shot('5-unlocked')
    nodes = ui(); txt = alltext(nodes)
    res['right_password_unlocks'] = not lock_title(txt) and ('أنشئ' not in txt)
    log('unlocked screen:', txt[:300])

    # ---- 5. sign in as the test account (web form)
    def screen_size():
        out = adb('shell','wm','size').stdout
        m = re.search(r'(\d+)x(\d+)', out or '')
        return (int(m.group(1)), int(m.group(2))) if m else (320, 640)

    def ensure_signin():
        nodes = ui()
        if 'الاسم' in alltext(nodes):          # the signup tab is active: switch back to sign in
            tabs = sorted([b for b in (bcenter(n) for n in nodes if (n.get('text') or '') == 'دخول') if b], key=lambda p: p[1])
            log('switching back to signin via tab', tabs[:1])
            if tabs: tap(tabs[0]); time.sleep(2.5)
        return ui()

    def submit():
        hide_kb(); time.sleep(0.8)
        nodes = ui()
        cands = sorted([b for b in (bcenter(n) for n in nodes if (n.get('text') or '') == 'دخول') if b], key=lambda p: p[1])
        log('submit candidates:', cands)
        big = [c for c in cands if c[1] > 300]
        if big:
            tap(big[-1])
        else:
            w, h = screen_size()
            tap((w // 2, int(h * 0.885)))
        time.sleep(12)

    signed = False
    nodes = ensure_signin()
    for attempt in range(2):
        e = web_edits(nodes)
        log('attempt', attempt, 'web edit fields:', len(e), [label(n) for n in nodes if 'EditText' in (n.get('class') or '')])
        if len(e) < 2:
            nodes = ensure_signin(); e = web_edits(nodes)
        if len(e) < 2:
            break
        phone_i, pass_i = (0, 1) if len(e) == 2 else (1, 2)
        tap(e[phone_i])
        adb('shell','input','keyevent','123')
        for _ in range(15): adb('shell','input','keyevent','67')
        for c in '01000000011': typ(c)
        nodes = ui(); e = web_edits(nodes)
        if len(e) >= 2:
            tap(e[pass_i] if len(e) > pass_i else e[-1])
            adb('shell','input','keyevent','123')
            for _ in range(15): adb('shell','input','keyevent','67')
            for c in 'test1234': typ(c)
        nodes = ui()
        log('fields now:', [label(n) for n in nodes if 'EditText' in (n.get('class') or '')])
        submit()
        nodes = ui(); txt = alltext(nodes)
        log('after submit:', txt[:300])
        signed = 'الدخول بحساب جوجل' not in txt
        if signed: break
        nodes = ensure_signin()
    shot('6-signed-in')
    res['signed_in'] = signed
    log('signed_in:', signed)

    # ---- 6. locked, then a call rings in: the lock must not block the call screen
    adb('shell','am','force-stop','com.dracula.chat'); time.sleep(2)
    launch()
    nodes = ui(); txt = alltext(nodes)
    log('locked before ring:', txt[:200])
    r = subprocess.run(['node','proof/ring.mjs'], capture_output=True, text=True, timeout=180)
    log('ring:', (r.stdout or '')[-300:], (r.stderr or '')[-200:])
    time.sleep(12)
    shot('7-incoming-while-locked')
    nodes = ui(); txt = alltext(nodes)
    res['lock_hidden_for_call'] = not lock_title(txt)
    res['call_not_blocked'] = res['lock_hidden_for_call'] and ('واردة' in txt)
    log('incoming screen:', txt[:400])

    json.dump(res, open(os.path.join(OUT,'lock-result.json'),'w'), ensure_ascii=False, indent=1)
    log('RESULT', json.dumps(res, ensure_ascii=False))

if __name__ == '__main__':
    main()
