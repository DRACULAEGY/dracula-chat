#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell svc power stayon true || true
adb logcat -c || true
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 16
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward --remove-all || true
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
timeout 90 node proof/cdp.mjs signin > "$OUT/call-signin.log" 2>&1 || true; tail -c 150 "$OUT/call-signin.log"
# wait until the page has saved its push token on the profile before ringing
sleep 20
timeout 40 node proof/cdp.mjs eval-js "JSON.stringify({fcm: (window.__fcmToken||'').slice(0,20), bridge: (window.NativePush && window.NativePush.getToken ? window.NativePush.getToken() : '').slice(0,20), saved: window.__pushTokenSaved ? String(window.__pushTokenSaved).slice(0,20) : ''})" > "$OUT/token-a.log" 2>&1 || true
cat "$OUT/token-a.log"
timeout 40 node proof/cdp.mjs eval-js "(async () => { const m = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js'); const am = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js'); const au = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js'); const app = am.getApps()[0]; const db = m.getFirestore(app); const uid = au.getAuth(app).currentUser.uid; const d = await m.getDoc(m.doc(db,'users',uid)); return (d.data() && d.data().pushToken || '').slice(0,20); })()" > "$OUT/token-b.log" 2>&1 || true
cat "$OUT/token-b.log"
sleep 15
timeout 40 node proof/cdp.mjs status > "$OUT/call-status.log" 2>&1 || true; cat "$OUT/call-status.log"
adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am kill com.dracula.chat 2>/dev/null || true
sleep 3
adb exec-out screencap -p > "$OUT/call-before.png" || true
# the other side rings now
( node proof/callpush.mjs > "$OUT/callpush.log" 2>&1 & ) || true
sleep 35
adb exec-out screencap -p > "$OUT/call-push-heads.png" || true
adb shell dumpsys notification --noredact > "$OUT/call-notif.txt" 2>&1 || true
grep -i "دي شات\|مكالمة" "$OUT/call-notif.txt" | head -10 || true
sleep 5; adb logcat -d | grep -iE "DChatPush|FirebaseMessaging" | tail -15 > "$OUT/call-logcat.txt" || true; cat "$OUT/call-logcat.txt"
adb shell cmd statusbar expand-notifications || true
sleep 3
adb exec-out screencap -p > "$OUT/call-push-shade.png" || true
adb shell cmd statusbar collapse || true
# tap the notification: find it and click
adb shell input tap 160 200 || true
sleep 12
adb exec-out screencap -p > "$OUT/call-after-tap.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-after-tap.xml" || true
grep -o 'text="[^"]*"' "$OUT/ui-after-tap.xml" | head -20 || true
ls -la "$OUT"
