#!/usr/bin/env bash
# 0.4.4 app-lock proof on a real Android emulator: the auto-lock delay must be honoured on a
# cold start, and "immediately" (0) must always ask. Uses the DEBUG apk so `run-as` can seed the
# stored unlock time; the lock code is identical in both builds.
set -x
OUT="${GITHUB_WORKSPACE:-$PWD}/proof-out"; mkdir -p "$OUT"; export OUT
timeout 420 adb wait-for-device || { echo "NO DEVICE"; exit 1; }
adb install -r app/build/outputs/apk/debug/app-debug.apk || { echo "INSTALL FAILED"; exit 1; }
adb shell svc power stayon true || true

python3 - <<'PY' 2>&1 | tee "$OUT/lockfix.out"
import subprocess, time, re, os
OUT=os.environ.get('OUT','proof-out')
PKG='com.dracula.chat'
def adb(*a, stdin=None):
    return subprocess.run(['adb']+list(a), capture_output=True, text=True, timeout=180, input=stdin)
def dump():
    adb('shell','uiautomator','dump','/sdcard/ui.xml')
    return adb('shell','cat','/sdcard/ui.xml').stdout or ''
def seed(lock_ms, last_unlock_ms, last_active_ms):
    xml = ('<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n'
           '<map>\n'
           '    <long name="lock_ms" value="%d" />\n'
           '    <long name="lastUnlockAt" value="%d" />\n'
           '    <long name="lastActiveAt" value="%d" />\n'
           '    <string name="salt">deadbeef</string>\n'
           '    <string name="hash">0000</string>\n'
           '</map>\n') % (lock_ms, last_unlock_ms, last_active_ms)
    adb('shell','am','force-stop',PKG); time.sleep(1)
    open('/tmp/lockprefs.xml','w').write(xml)
    adb('push','/tmp/lockprefs.xml','/data/local/tmp/lockprefs.xml')
    adb('shell','chmod','644','/data/local/tmp/lockprefs.xml')
    out = adb('shell','run-as %s sh -c "mkdir -p shared_prefs && cp /data/local/tmp/lockprefs.xml shared_prefs/dchat_lock.xml && chmod 600 shared_prefs/dchat_lock.xml"' % PKG)
    adb('shell','restorecon','-R','/data/data/%s/shared_prefs' % PKG)
    print('seed out:', (out.stdout or '') + (out.stderr or ''), flush=True)
    back = adb('shell','run-as %s cat shared_prefs/dchat_lock.xml' % PKG).stdout or ''
    print('seed read back:', back.replace(chr(10),' ')[:160], flush=True)
    return ('lock_ms' in back) and (str(lock_ms) in back)
def coldstart():
    adb('shell','am','force-stop',PKG); time.sleep(1)
    adb('shell','am','start','-n',PKG+'/.MainActivity'); time.sleep(9)
def locked():
    x=dump()
    on = ('قفل التطبيق' in x) or ('اكتب كلمة القفل' in x) or ('فتح' in x and 'EditText' in x)
    return on
now=lambda: int(time.time()*1000)
cases=[]
def case(name, lock_ms, last_unlock_ago_ms, expect_locked):
    ok_seed = seed(lock_ms, now()-last_unlock_ago_ms, now()-last_unlock_ago_ms)
    coldstart()
    on = locked()
    shot='%s/%s.png'%(OUT,name)
    subprocess.run('adb exec-out screencap -p > %s'%shot, shell=True)
    ok = (on == expect_locked) and ok_seed
    cases.append((name, lock_ms, last_unlock_ago_ms, expect_locked, on, ok_seed, ok))
    print('CASE %s lock_ms=%d away=%dms expected_locked=%s observed_locked=%s seed=%s => %s'
          % (name, lock_ms, last_unlock_ago_ms, expect_locked, on, ok_seed, 'PASS' if ok else 'FAIL'), flush=True)

# 1) 15-minute delay, unlocked 30 seconds ago -> must open straight in
case('1-within-15min', 900000, 30000, False)
# 2) 15-minute delay, last unlock 20 minutes ago -> must ask
case('2-past-15min', 900000, 1200000, True)
# 3) 1-minute delay, unlocked 20 seconds ago -> no prompt
case('3-within-1min', 60000, 20000, False)
# 4) 1-minute delay, last unlock 2 minutes ago -> prompt
case('4-past-1min', 60000, 120000, True)
# 5) "immediately" (0) -> always asks, even 1 second later
case('5-immediately', 0, 1000, True)
# 6) "never" (-1) -> never asks
case('6-never', -1, 86400000, False)

print('SUMMARY')
for c in cases: print(('PASS ' if c[6] else 'FAIL ')+c[0])
print('ALL_PASS' if all(c[6] for c in cases) else 'SOME_FAIL')
PY
adb logcat -d > "$OUT/logcat.txt" || true
ls -la "$OUT"
