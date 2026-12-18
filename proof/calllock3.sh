#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell svc power stayon true || true

adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 14
python3 - <<'PY'
import re, subprocess, time
def adb(*a): return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=180)
def dump():
    adb('shell','uiautomator','dump','/sdcard/ui.xml')
    return adb('shell','cat','/sdcard/ui.xml').stdout or ''
def nodes(x): return [dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1))) for m in re.finditer(r'<node\b([^>]*)>', x)]
def bc(n):
    m=re.search(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', n.get('bounds',''))
    if not m: return None
    x1,y1,x2,y2=map(int,m.groups()); return ((x1+x2)//2,(y1+y2)//2)
def lbl(n): return ((n.get('text') or '')+' '+(n.get('content-desc') or '')).strip()
ns=nodes(dump())
lock=[bc(n) for n in ns if 'EditText' in (n.get('class') or '') and 'كلمة القفل' in lbl(n)]
print('lock fields', lock)
if lock:
    adb('shell','input','tap',str(lock[0][0]),str(lock[0][1])); time.sleep(0.8)
    adb('shell','input','text','1234'); time.sleep(0.6)
    adb('shell','input','keyevent','61'); time.sleep(0.6)
    adb('shell','input','text','1234'); time.sleep(0.6)
    adb('shell','input','keyevent','111'); time.sleep(0.8)
    save=[bc(n) for n in nodes(dump()) if (n.get('text') or '')=='حفظ']
    print('save', save)
    if save:
        adb('shell','input','tap',str(save[0][0]),str(save[0][1])); time.sleep(3)
PY
adb exec-out screencap -p > "$OUT/e1-password-set.png" || true

# relock
adb shell am force-stop com.dracula.chat; sleep 2
adb shell am start -n com.dracula.chat/.MainActivity; sleep 10
adb exec-out screencap -p > "$OUT/e2-locked.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-locked.xml" || true

PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
curl -s --max-time 10 http://127.0.0.1:9222/json/version | head -c 120; echo

timeout 60 node proof/cdp.mjs status > "$OUT/cdp-status.log" 2>&1 || true
cat "$OUT/cdp-status.log"

# 1. the bridge: app reports a call screen -> lock must hide; then it must come back
timeout 40 node proof/cdp.mjs call-on > "$OUT/cdp-on.log" 2>&1 || true
cat "$OUT/cdp-on.log"; sleep 2
adb exec-out screencap -p > "$OUT/e3-bridge-on.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-bridge-on.xml" || true
timeout 40 node proof/cdp.mjs call-off > "$OUT/cdp-off.log" 2>&1 || true
cat "$OUT/cdp-off.log"; sleep 2
adb exec-out screencap -p > "$OUT/e4-bridge-off.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-bridge-off.xml" || true

# 2. a real call: sign in, relock, ring
timeout 90 node proof/cdp.mjs signin > "$OUT/cdp-signin.log" 2>&1 || true
cat "$OUT/cdp-signin.log"
adb exec-out screencap -p > "$OUT/e5-signed-in.png" || true
adb shell am force-stop com.dracula.chat; sleep 2
adb shell am start -n com.dracula.chat/.MainActivity; sleep 10
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-relocked.xml" || true
adb exec-out screencap -p > "$OUT/e6-relocked.png" || true
timeout 90 node proof/ring.mjs > "$OUT/ring.log" 2>&1 || true
cat "$OUT/ring.log"
sleep 14
timeout 40 node proof/cdp.mjs layout > "$OUT/cdp-layout.log" 2>&1 || true
cat "$OUT/cdp-layout.log"
adb exec-out screencap -p > "$OUT/e7-incoming-while-locked.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-incoming.xml" || true

python3 - <<'PY'
import re, os, json
OUT=os.environ['OUT']
def labels(name):
    p=os.path.join(OUT,name)
    if not os.path.exists(p): return ''
    t=open(p,encoding='utf-8',errors='ignore').read()
    return ' | '.join(x for x in re.findall(r'(?:text|content-desc)="([^"]*)"', t) if x.strip())
def log(name):
    p=os.path.join(OUT,name)
    return open(p,encoding='utf-8',errors='ignore').read()[-300:] if os.path.exists(p) else ''
res={
 'lock_up_before_call': 'قفل التطبيق' in labels('ui-locked.xml'),
 'bridge_reports_bridge_object': 'object' in log('cdp-status.log'),
 'bridge_hides_lock': 'قفل التطبيق' not in labels('ui-bridge-on.xml'),
 'bridge_restores_lock': 'قفل التطبيق' in labels('ui-bridge-off.xml'),
 'signed_in': 'home' in log('cdp-signin.log'),
 'lock_visible_when_call_rings': 'قفل التطبيق' in labels('ui-incoming.xml'),
 'incoming_screen_visible': 'واردة' in labels('ui-incoming.xml'),
 'status_log': log('cdp-status.log'),
 'incoming_labels': labels('ui-incoming.xml')[:250],
}
json.dump(res, open(os.path.join(OUT,'calllock-result.json'),'w'), ensure_ascii=False, indent=1)
print('RESULT', json.dumps(res, ensure_ascii=False))
PY
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
