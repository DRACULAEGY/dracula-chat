#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell pm grant com.dracula.chat android.permission.POST_NOTIFICATIONS || true
adb shell svc power stayon true || true
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 16
python3 - <<'PY'
import re, subprocess, time
def adb(*a): return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=180)
def dump():
    adb('shell','uiautomator','dump','/sdcard/ui.xml'); return adb('shell','cat','/sdcard/ui.xml').stdout or ''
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
    save=[bc(n) for n in nodes(dump()) if (n.get('text') or '')=='حفظ']
    print('save', save)
    if save:
        adb('shell','input','tap',str(save[0][0]),str(save[0][1])); time.sleep(3)
PY
# leave the keyboard up, the way a user leaves it after typing, then show the call screen
adb shell input tap 160 300; sleep 1
adb exec-out screencap -p > "$OUT/g1-keyboard-up.png" || true
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
timeout 40 node proof/cdp.mjs status > "$OUT/g2-status.log" 2>&1 || true
timeout 40 node proof/cdp.mjs callui > "$OUT/g3-callui-with-keyboard.log" 2>&1 || true
cat "$OUT/g3-callui-with-keyboard.log"
sleep 2
adb exec-out screencap -p > "$OUT/g4-callui.png" || true
timeout 40 node proof/cdp.mjs layout > "$OUT/g5-layout.log" 2>&1 || true
cat "$OUT/g5-layout.log"
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
