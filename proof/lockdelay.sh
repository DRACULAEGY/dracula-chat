#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell svc power stayon true || true
adb logcat -c || true
adb shell am start -n com.dracula.chat/.MainActivity; sleep 14
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/d00-at-launch.xml" || true
echo "at launch:"; grep -o 'text="[^"]*"' "$OUT/d00-at-launch.xml" | head -8
# create the lock password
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
    if save:
        adb('shell','input','tap',str(save[0][0]),str(save[0][1])); time.sleep(3)
PY
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/d0-ui.xml" || true
echo "lock created check:"; grep -o 'كلمة القفل' "$OUT/d0-ui.xml" | head -2
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward --remove-all || true; adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done

# 1) one-minute delay: background for two minutes, the lock must be up
timeout 40 node proof/cdp.mjs eval-js "window.NativeLock.setLockDelay(60000)" > "$OUT/d1-set.log" 2>&1 || true
cat "$OUT/d1-set.log"
adb shell input keyevent KEYCODE_HOME; sleep 125
adb shell am start -n com.dracula.chat/.MainActivity; sleep 8
adb exec-out screencap -p > "$OUT/d1-locked-after-2min.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/d1-ui.xml" || true

# 2) never: background for two minutes, must NOT be locked
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); adb forward --remove-all || true; adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
timeout 40 node proof/cdp.mjs eval-js "window.NativeLock.setLockDelay(-1)" > "$OUT/d2-set.log" 2>&1 || true
cat "$OUT/d2-set.log"
adb shell input keyevent KEYCODE_HOME; sleep 125
adb shell am start -n com.dracula.chat/.MainActivity; sleep 8
adb exec-out screencap -p > "$OUT/d2-unlocked-after-2min.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/d2-ui.xml" || true

python3 - <<'PY'
import re, os, json
OUT=os.environ['OUT']
def labels(name):
    p=os.path.join(OUT,name)
    if not os.path.exists(p): return ''
    t=open(p,encoding='utf-8',errors='ignore').read()
    return ' | '.join(x for x in re.findall(r'(?:text|content-desc)="([^"]*)"', t) if x.strip())
def is_locked(name):
    # the lock screen has a «كلمة القفل» field and a «فتح» button; the sign-in screen has neither
    l = labels(name)
    return ('كلمة القفل' in l) and ('فتح' in l)
res={'d1_locked': is_locked('d1-ui.xml'), 'd2_locked': is_locked('d2-ui.xml'),
     'locked_with_1min_after_2min_background': is_locked('d1-ui.xml'),
     'not_locked_with_never_after_2min': not is_locked('d2-ui.xml'),
     'd1_labels': labels('d1-ui.xml')[:160], 'd2_labels': labels('d2-ui.xml')[:160]}
json.dump(res, open(os.path.join(OUT,'lockdelay-result.json'),'w'), ensure_ascii=False, indent=1)
print('RESULT', json.dumps(res, ensure_ascii=False))
PY
ls -la "$OUT"
