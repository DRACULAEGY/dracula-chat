import json, sys, glob
sys.path.insert(0,'/workspace/dchat-profile-qa'); import dcprobe as D
for name in ['dup','retry','states']:
    runs=[]
    for i in (1,2):
        try: runs.append(json.load(open('/workspace/dchat-profile-qa/runs/%s-%d.json'%(name,i))))
        except Exception: runs.append(None)
    if any(r is None for r in runs):
        print(name, '→ متختبرش | رن مكتملش'); continue
    if any(r.get('skipped') for r in runs):
        print(name, '→ متختبرش | اتلغى:', runs[0].get('skipped') or runs[1].get('skipped')); continue
    v,d = D.classify(runs[0]['checks'], runs[1]['checks'])
    row = D.record(name, v, d, runs[0].get('ctx'), extra={'runs':[r['checks'] for r in runs], 'seconds':[r['seconds'] for r in runs]})
    print(name, '→', v, '|', d)
    print('   run1', json.dumps(runs[0]['checks'], ensure_ascii=False))
    print('   run2', json.dumps(runs[1]['checks'], ensure_ascii=False))
