#!/usr/bin/env bash
# Runs inside the android-emulator-runner script step, cwd = repo root.
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"
mkdir -p "$OUT"

adb wait-for-device
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/?demo=1"
sleep 20
adb exec-out screencap -p > "$OUT/shot-launch.png" || true

PID=$(adb shell pidof com.dracula.chat | tr -d '\r')
echo "app pid $PID"
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID || echo "FORWARD FAILED"

( cd proof && OUT_DIR="$OUT" node peer.mjs > "$OUT/peer.log" 2>&1 ) &
PEER=$!
sleep 8

OUT_DIR="$OUT" node proof/phone.mjs > "$OUT/phone.log" 2>&1 || true
adb exec-out screencap -p > "$OUT/shot-call.png" || true
adb logcat -d > "$OUT/logcat.txt" || true
wait $PEER || true

echo "===== phone.log"; cat "$OUT/phone.log" 2>/dev/null || true
echo "===== peer.log"; cat "$OUT/peer.log" 2>/dev/null || true
echo "===== phone-stats"; cat "$OUT/phone-stats.json" 2>/dev/null || true
echo "===== peer-stats"; cat "$OUT/peer-stats.json" 2>/dev/null || true
ls -la "$OUT"
