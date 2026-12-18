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
timeout 90 node proof/cdp.mjs signin > "$OUT/push-signin.log" 2>&1 || true; tail -c 200 "$OUT/push-signin.log"
sleep 6
TOKEN=$(adb logcat -d | grep -o 'fcm token: [A-Za-z0-9_:.-]*' | tail -1 | sed 's/fcm token: //')
echo "FCM_TOKEN=$TOKEN" | tee "$OUT/push-token.txt"
# let the page save the token on the profile
sleep 4
timeout 40 node proof/cdp.mjs status > "$OUT/push-status.log" 2>&1 || true; cat "$OUT/push-status.log"
adb shell am force-stop com.dracula.chat; sleep 4
adb exec-out screencap -p > "$OUT/push-before.png" || true
# the caller sends the push through the Worker, exactly as the app does
if [ -n "$TOKEN" ]; then
  python3 proof/sendpush.py "$TOKEN" "$OUT" > "$OUT/push-send.log" 2>&1 || true
  cat "$OUT/push-send.log"
fi
sleep 12
adb exec-out screencap -p > "$OUT/push-after.png" || true
adb shell dumpsys notification --noredact > "$OUT/push-notifications.txt" 2>&1 || true
grep -i "dichat\|دي شات" "$OUT/push-notifications.txt" | head -20 || true
adb logcat -d | grep -i "DChatPush" | tail -10
ls -la "$OUT"
