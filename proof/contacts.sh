#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.READ_CONTACTS || true
adb shell pm grant com.dracula.chat android.permission.POST_NOTIFICATIONS 2>/dev/null || true
# seed two contacts properly: one on the app (TesterB) and one not
python3 - <<'PYSEED'
import subprocess, re
def adb(*a): return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=60)
def seed(name, phone):
    adb('shell','content','insert','--uri','content://com.android.contacts/raw_contacts','--bind','account_type:s:','--bind','account_name:s:')
    out = adb('shell','content','query','--uri','content://com.android.contacts/raw_contacts','--projection','_id','--sort','_id DESC').stdout
    ids = re.findall(r'^\s*(\d+)\s*$', out, re.M)
    rid = ids[0] if ids else '1'
    adb('shell','content','insert','--uri','content://com.android.contacts/data','--bind','raw_contact_id:i:'+rid,'--bind','mimetype:s:vnd.android.cursor.item/name','--bind','data1:s:'+name)
    adb('shell','content','insert','--uri','content://com.android.contacts/data','--bind','raw_contact_id:i:'+rid,'--bind','mimetype:s:vnd.android.cursor.item/phone_v2','--bind','data1:s:'+phone,'--bind','data2:i:2)
    print('seeded', name, phone, 'raw', rid)
seed('TesterB', '01000000012')
seed('محمود', '01099998888')
print(adb('shell','content','query','--uri','content://com.android.contacts/data','--projection','data1','--where',"mimetype='vnd.android.cursor.item/phone_v2'").stdout[:300])
PYSEED
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 15
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward --remove-all || true; adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
timeout 90 node proof/cdp.mjs signin > "$OUT/contacts-signin.log" 2>&1 || true; tail -c 120 "$OUT/contacts-signin.log"
sleep 3
timeout 40 node proof/cdp.mjs eval-js "document.querySelector('#contacts-btn').click()" > "$OUT/contacts-open.log" 2>&1 || true
sleep 8
adb exec-out screencap -p > "$OUT/contacts-tab.png" || true
timeout 40 node proof/cdp.mjs eval-js "document.querySelectorAll('#contacts-list .row').length + '|' + document.querySelector('#contacts-state').textContent.slice(0,60)" > "$OUT/contacts-count.log" 2>&1 || true
cat "$OUT/contacts-count.log"
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/contacts-ui.xml" || true
ls -la "$OUT"
