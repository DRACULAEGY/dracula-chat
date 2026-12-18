#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell svc power stayon true || true
adb shell wm size 390x844
adb shell wm density 160
sleep 3
adb shell wm size > "$OUT/wm-size.txt" 2>&1
adb shell wm density >> "$OUT/wm-size.txt" 2>&1
cat "$OUT/wm-size.txt"
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 15
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward --remove-all || true
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
timeout 90 node proof/cdp.mjs signin > "$OUT/cdp-signin.log" 2>&1 || true; tail -c 200 "$OUT/cdp-signin.log"
timeout 90 node proof/ring.mjs > "$OUT/ring.log" 2>&1 || true; tail -c 200 "$OUT/ring.log"
sleep 14
adb exec-out screencap -p > "$OUT/cs-wide390.png" || true
timeout 40 node proof/cdp.mjs callui > "$OUT/cdp-callui.log" 2>&1 || true; cat "$OUT/cdp-callui.log"
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-wide390.xml" || true
adb shell wm size reset || true
adb shell wm density reset || true
ls -la "$OUT"
