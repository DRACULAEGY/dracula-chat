#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell svc power stayon true || true
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 16
adb exec-out screencap -p > "$OUT/f1-auth.png" || true
PID=$(adb shell pidof com.dracula.chat | tr -d '\r'); echo "pid $PID"
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
curl -s --max-time 10 http://127.0.0.1:9222/json/version | head -c 120; echo
timeout 40 node proof/cdp.mjs status > "$OUT/f2-status.log" 2>&1 || true
cat "$OUT/f2-status.log"
timeout 40 node proof/cdp.mjs callui > "$OUT/f3-callui.log" 2>&1 || true
cat "$OUT/f3-callui.log"
sleep 2
adb exec-out screencap -p > "$OUT/f4-callui.png" || true
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
