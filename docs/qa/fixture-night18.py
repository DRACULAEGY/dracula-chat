"""دفعة ليل ١٨ — منشن للكل من الواجهة: الجروب بيتعمل بالزرار، مش بالبذر في Firestore."""
import importlib.util, json, sys, time
sys.path.insert(0, '/workspace/dchat-profile-qa'); sys.path.insert(0, '/home/sandbox')
import dcprobe as D
spec = importlib.util.spec_from_file_location('fx5', '/workspace/dchat-profile-qa/fixture-fix5.py')
F = importlib.util.module_from_spec(spec); spec.loader.exec_module(F)
UID = F.UID
NAME = 'جروب منشن واجهة'


def run(profile):
    chk = {}
    F.seed(UID)
    p, c = F.boot(profile, 'n18')
    try:
        c.pump(6)
        # ١) الجروب بيتعمل من الزرار زي المستخدم
        c.ev("(()=>{const b=document.getElementById('new-group-row');if(b)b.click();return 1})()")
        c.until("!!document.getElementById('group-name')", 10)
        c.ev("(()=>{const i=document.getElementById('group-name');i.value=%s;i.dispatchEvent(new Event('input',{bubbles:true}));return i.value})()" % json.dumps(NAME, ensure_ascii=False))
        picks = c.ev("(()=>{const r=[...document.querySelectorAll('.pick-row input')];if(!r.length)return 'NOPICK';r[0].checked=true;return String(r.length)})()")
        chk['فيه أعضاء للاختيار'] = (picks != 'NOPICK')
        c.ev("document.getElementById('modal-ok').click();1")
        c.until("document.body.dataset.screen==='#screen-chat'", 20)
        c.pump(2)
        t_create = c.ev("(document.getElementById('toast')||{}).textContent||''")
        chk['الجروب اتعمل من الواجهة'] = ('اتعمل' in str(t_create))
        # ٢) منشن للكل من منيو المحادثة
        r = F.menu_act(c, 'mention-all')
        c.pump(.8)
        toast = c.ev("(()=>{const t=document.getElementById('toast');return t?t.textContent:'NOTOAST'})()")
        chk['منشن للكل'] = (r == 'OK' and 'منشن' in str(toast))
        chk['_picks'] = picks
        chk['_toast'] = str(toast)[:80]
    finally:
        p.kill()
    return chk


if __name__ == '__main__':
    prof = 'qa-n18-%d' % int(time.time())
    t0 = time.time()
    chk = run(prof)
    ok = sum(1 for k, v in chk.items() if not k.startswith('_') and v is True)
    tot = sum(1 for k in chk if not k.startswith('_'))
    print(json.dumps({'fixture': 'night18', 'checks': chk, 'passed': ok, 'total': tot,
                      'seconds': round(time.time() - t0, 1)}, ensure_ascii=False))
