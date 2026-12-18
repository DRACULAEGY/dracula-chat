#!/usr/bin/env bash
# Runs inside the android-emulator-runner script step, cwd = repo root.
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"
mkdir -p "$OUT"
export OUT

adb wait-for-device
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell pm grant com.dracula.chat android.permission.POST_NOTIFICATIONS || true

python3 proof/lockui.py 2>&1 | tee "$OUT/lockui.out" || true

adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb exec-out screencap -p > "$OUT/9-final.png" || true
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
