#!/usr/bin/env bash
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell pm grant com.dracula.chat android.permission.CAMERA || true
adb shell pm grant com.dracula.chat android.permission.RECORD_AUDIO || true
adb shell svc power stayon true || true

forward() {
  PID=$(adb shell pidof com.dracula.chat | tr -d '\r')
  adb forward --remove-all || true
  adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
  for i in 1 2 3 4 5; do curl -s --max-time 5 http://127.0.0.1:9222/json/version >/dev/null && break; sleep 2; done
}

shoot() {
  local tag="$1"
  adb shell am start -n com.dracula.chat/.MainActivity --es url "https://dracula-chat.web.app/"; sleep 14
  forward
  timeout 90 node proof/cdp.mjs signin > "$OUT/cdp-signin-$tag.log" 2>&1 || true
  tail -c 200 "$OUT/cdp-signin-$tag.log"
  timeout 90 node proof/ring.mjs > "$OUT/ring-$tag.log" 2>&1 || true
  tail -c 200 "$OUT/ring-$tag.log"
  sleep 14
  timeout 40 node proof/cdp.mjs callui > "$OUT/cdp-callui-$tag.log" 2>&1 || true
  cat "$OUT/cdp-callui-$tag.log"
  adb exec-out screencap -p > "$OUT/cs-$tag.png" || true
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > "$OUT/ui-$tag.xml" || true
  adb shell am force-stop com.dracula.chat; sleep 3
}

shoot narrow
adb shell wm size 1170x2532 || true
adb shell wm density 480 || true
sleep 4
shoot wide

adb shell wm size reset || true
adb shell wm density reset || true
python3 - <<'PY'
import re, os, json
OUT=os.environ['OUT']
def labels(name):
    p=os.path.join(OUT,name)
    if not os.path.exists(p): return ''
    t=open(p,encoding='utf-8',errors='ignore').read()
    return ' | '.join(x for x in re.findall(r'(?:text|content-desc)="([^"]*)"', t) if x.strip())
res={
 'narrow_incoming_visible': 'واردة' in labels('ui-narrow.xml'),
 'narrow_labels': labels('ui-narrow.xml')[:200],
 'wide_incoming_visible': 'واردة' in labels('ui-wide.xml'),
 'wide_labels': labels('ui-wide.xml')[:200],
 'narrow_geom': open(os.path.join(OUT,'cdp-callui-narrow.log'),encoding='utf-8',errors='ignore').read()[-400:] if os.path.exists(os.path.join(OUT,'cdp-callui-narrow.log')) else '',
 'wide_geom': open(os.path.join(OUT,'cdp-callui-wide.log'),encoding='utf-8',errors='ignore').read()[-400:] if os.path.exists(os.path.join(OUT,'cdp-callui-wide.log')) else '',
}
json.dump(res, open(os.path.join(OUT,'callshot-result.json'),'w'), ensure_ascii=False, indent=1)
print('RESULT', json.dumps(res, ensure_ascii=False))
PY
ls -la "$OUT"
