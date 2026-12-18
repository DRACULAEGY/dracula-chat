#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/release/app-release.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell svc power stayon true || true
adb shell am start -n com.dracula.chat/.MainActivity; sleep 14
adb exec-out screencap -p > "$OUT/k1-first-launch.png" || true
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/k1-first-launch.xml" || true
python3 - <<'PY'
import re, os, json
OUT=os.environ['OUT']
x=open(os.path.join(OUT,'k1-first-launch.xml'),encoding='utf-8',errors='ignore').read()
labels=[t for t in re.findall(r'(?:text|content-desc)="([^"]*)"', x) if t.strip()]
perm = any('Allow' in t or 'permission' in t.lower() or 'السماح' in t for t in labels)
lock = any('قفل' in t for t in labels)
boxes = re.findall(r'<node[^>]*text="(كلمة القفل|حفظ|فتح)"[^>]*bounds="(\[[^"]+\])"', x)
print(json.dumps({'permission_dialog_on_first_launch': perm, 'lock_visible': lock, 'lock_boxes': boxes}, ensure_ascii=False))
open(os.path.join(OUT,'k1-result.json'),'w').write(json.dumps({'permission_dialog_on_first_launch': perm, 'lock_visible': lock, 'lock_boxes': boxes}, ensure_ascii=False))
PY
ls -la "$OUT"
