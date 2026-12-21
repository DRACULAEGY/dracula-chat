#!/usr/bin/env bash
# 0.4.x push proof: a real FCM token on the emulator, a real message from the other test account,
# the Apps Script sender delivering it while the app is closed, then the replay guard.
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell pm grant com.dracula.chat android.permission.CAMERA 2>/dev/null || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO 2>/dev/null || true
adb shell svc power stayon true || true
adb logcat -c || true
adb shell am start -n com.dracula.chat/.MainActivity; sleep 16
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward --remove-all || true
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
# the permission screen comes before the sign-in form, and only after the web app has loaded:
# wait for it, clear it, then sign in, and only then look for the home screen
for i in $(seq 1 12); do
  timeout 40 node proof/cdp.mjs eval-js "(() => { const d=document.getElementById('perms-done'); if (d && document.querySelector('#screen-perms.active')) { d.click(); return 'perms cleared'; } return 'waiting'; })()" > "$OUT/p0-perms.log" 2>&1 || true
  grep -q 'perms cleared' "$OUT/p0-perms.log" && break
  sleep 3
done
cat "$OUT/p0-perms.log"
sleep 2
PROOF_PHONE=01000000032 timeout 90 node proof/cdp.mjs signin > "$OUT/p1-signin.log" 2>&1 || true
cat "$OUT/p1-signin.log"
sleep 6
# say exactly where the app stands after the attempt
timeout 60 node proof/cdp.mjs eval-js "(() => { const act=[...document.querySelectorAll('.screen.active')].map(s=>s.id); return JSON.stringify({active:act, authErr:(document.getElementById('auth-error')||{}).textContent||'', hasName:!!document.getElementById('auth-name'), hasPhone:!!document.getElementById('auth-phone'), signedIn:!!(window.firebase && firebase.auth && firebase.auth().currentUser)}); })()" > "$OUT/p1b-where.log" 2>&1 || true
cat "$OUT/p1b-where.log"
sleep 8
TOKEN=$(adb logcat -d | grep -o 'fcm token: [A-Za-z0-9_:.-]*' | tail -1 | sed 's/fcm token: //')
[ -z "$TOKEN" ] && TOKEN=$(python3 proof/tokencheck.py 2>/dev/null | tail -1)
echo "FCM_TOKEN=$TOKEN" | tee "$OUT/p2-token.txt"
echo "last6=$(echo -n "$TOKEN" | tail -c 6)" | tee -a "$OUT/p2-token.txt"
sleep 4
timeout 40 node proof/cdp.mjs status | tee "$OUT/p3-status.txt"
# closed on Android = task gone and process killed (not force-stop: that puts the package in the
# stopped state where FCM is not delivered by platform rule)
adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am kill com.dracula.chat 2>/dev/null || true
sleep 4
adb exec-out screencap -p > "$OUT/p4-closed.png" || true
python3 proof/sendpush2.py ch9oTozLlsjw3 "اختبار إشعار حقيقي" > "$OUT/p5-send.log" 2>&1 || true
cat "$OUT/p5-send.log"
sleep 20
adb exec-out screencap -p > "$OUT/p6-heads-up.png" || true
adb shell cmd statusbar expand-notifications || true
sleep 3
adb exec-out screencap -p > "$OUT/p7-shade.png" || true
adb shell dumpsys notification --noredact > "$OUT/p8-notifications.txt" 2>&1 || true
adb shell cmd statusbar collapse || true
grep -i 'com.dracula.chat' "$OUT/p8-notifications.txt" | head -10 || true
ls -la "$OUT"
