#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
adb wait-for-device
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
python3 proof/bio.py 2>&1 | tee "$OUT/bio.out" || true
adb exec-out screencap -p > "$OUT/b99-final.png" || true
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
