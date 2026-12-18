#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
adb wait-for-device
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell svc power stayon true || true

# set the app lock password with adb taps (native screen)
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/" ; sleep 12
adb exec-out screencap -p > "$OUT/c0-setup.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
adb shell cat /sdcard/ui.xml > "$OUT/ui-setup.xml" || true
python3 - <<'PY'
import re, subprocess, time, os
OUT=os.environ['OUT']
def adb(*a): return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=120)
def dump():
    adb('shell','uiautomator','dump','/sdcard/ui.xml')
    return adb('shell','cat','/sdcard/ui.xml').stdout or ''
def nodes(x): return [dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(1))) for m in re.finditer(r'<node\b([^>]*)>', x)]
def bc(n):
    m=re.search(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', n.get('bounds',''))
    if not m: return None
    x1,y1,x2,y2=map(int,m.groups()); return ((x1+x2)//2,(y1+y2)//2)
def lbl(n): return ((n.get('text') or '')+' '+(n.get('content-desc') or '')).strip()
x=dump(); ns=nodes(x)
lock=[bc(n) for n in ns if 'EditText' in (n.get('class') or '') and 'كلمة القفل' in lbl(n)]
print('lock fields', lock)
if lock:
    adb('shell','input','tap',str(lock[0][0]),str(lock[0][1])); time.sleep(0.8)
    adb('shell','input','text','1234'); time.sleep(0.6)
    adb('shell','input','keyevent','61'); time.sleep(0.6)
    adb('shell','input','text','1234'); time.sleep(0.6)
    adb('shell','input','keyevent','111'); time.sleep(0.8)
    ns=nodes(dump())
    save=[bc(n) for n in ns if (n.get('text') or '')=='حفظ']
    print('save', save)
    if save:
        adb('shell','input','tap',str(save[0][0]),str(save[0][1])); time.sleep(3)
PY
adb exec-out screencap -p > "$OUT/c1-unlocked.png" || true

# sign in over CDP (debug build only)
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
node proof/signin.mjs > "$OUT/signin.log" 2>&1 || true
cat "$OUT/signin.log"
adb exec-out screencap -p > "$OUT/c2-signed-in.png" || true

# relock: force stop and reopen
adb shell am force-stop com.dracula.chat; sleep 2
adb shell am start -n com.dracula.chat/.MainActivity; sleep 10
adb exec-out screencap -p > "$OUT/c3-locked.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
adb shell cat /sdcard/ui.xml > "$OUT/ui-locked.xml" || true

# a call rings in while the lock is up
node proof/ring.mjs > "$OUT/ring.log" 2>&1 || true
cat "$OUT/ring.log"
sleep 12
adb exec-out screencap -p > "$OUT/c4-incoming-while-locked.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
adb shell cat /sdcard/ui.xml > "$OUT/ui-incoming.xml" || true
python3 - <<'PY'
import re, os, json
OUT=os.environ['OUT']
txt=open(os.path.join(OUT,'ui-incoming.xml'),encoding='utf-8',errors='ignore').read()
labels=re.findall(r'(?:text|content-desc)="([^"]*)"', txt)
joined=' | '.join(labels)
res={'lock_visible_when_call_rings': 'قفل التطبيق' in joined,
     'incoming_screen_visible': 'واردة' in joined,
     'labels_sample': joined[:400]}
json.dump(res, open(os.path.join(OUT,'calllock-result.json'),'w'), ensure_ascii=False, indent=1)
print('RESULT', json.dumps(res, ensure_ascii=False))
PY
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
