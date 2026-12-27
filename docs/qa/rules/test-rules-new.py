"""اختبار التعديل التلاتي على إيموليتور فايرستور: مسح الحساب، قفل «تُفتح مرة واحدة»، حقل وصف الصورة."""
import base64, datetime as dt, json, time, urllib.request as u, urllib.error as err

project = 'demo-dchat-join'
resource = f'projects/{project}/databases/(default)/documents'
base = 'http://127.0.0.1:8872/v1/' + resource
now = dt.datetime.now(dt.timezone.utc)


def dec(v):
    if isinstance(v, bool): return {'booleanValue': v}
    if isinstance(v, int): return {'integerValue': str(v)}
    if isinstance(v, dt.datetime): return {'timestampValue': v.isoformat()}
    if isinstance(v, list): return {'arrayValue': {'values': [dec(x) for x in v]}}
    return {'stringValue': v}


def fields(m): return {k: dec(v) for k, v in m.items()}


def auth(uid):
    def enc(x): return base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip('=')
    t = int(time.time())
    return enc({'alg': 'none', 'typ': 'JWT'}) + '.' + enc({'iss': f'https://securetoken.google.com/{project}', 'sub': uid,
        'user_id': uid, 'aud': project, 'auth_time': t, 'iat': t, 'exp': t + 3600,
        'firebase': {'sign_in_provider': 'custom', 'identities': {}}}) + '.'


def call(uid, path='', body=None, method=None):
    headers = {'Content-Type': 'application/json'}
    if uid: headers['Authorization'] = 'Bearer ' + ('owner' if uid == 'TEST_SEED' else auth(uid))
    try:
        r = u.urlopen(u.Request(base + path, None if body is None else json.dumps(body).encode(), headers=headers, method=method), timeout=10)
        return r.status, json.load(r)
    except err.HTTPError as e:
        return e.code, e.read().decode()


def commit(actor, *writes): return call(actor, ':commit', {'writes': writes})


def ck(res, expected, case):
    ok = res[0] == expected
    print(('PASS' if ok else 'FAIL'), case, '' if ok else res, flush=True)
    return ok


def w(path, m, mask=None):
    d = {'update': {'name': resource + '/' + path, 'fields': fields(m)}}
    if mask is not None: d['updateMask'] = {'fieldPaths': mask}
    return d


def patch(actor, path, m, mask=None):
    return call(actor, '/' + path, {'fields': fields(m)}, 'PATCH')


def upd(actor, path, m, mask):
    """تعديل بحقول محددة بس (مش استبدال المستند كله)."""
    return commit(actor, w(path, m, mask))


def read(actor, path): return call(actor, '/' + path)
def delete(actor, path): return call(actor, '/' + path, None, 'DELETE')


A = 'a' * 32
B = 'b' * 32
ok = True

# ---------- ١) مسح الحساب ----------
ok &= ck(patch('TEST_SEED', f'users/{A}', dict(name='A')), 200, 'seed user A')
ok &= ck(patch('TEST_SEED', f'users/{B}', dict(name='B')), 200, 'seed user B')
ok &= ck(delete(B, f'users/{A}'), 403, 'مستخدم تاني مايقدرش يمسح حسابك')
ok &= ck(delete(A, f'users/{A}'), 200, 'صاحب الحساب يمسح حسابه')

# ---------- ٢) «تُفتح مرة واحدة» ----------
seed_fn = dict(**{'from': A, 'members': [A, B], 'data': 'QUJD', 'name': 'p.png', 'mime': 'image/png', 'size': 3})
ok &= ck(patch('TEST_SEED', 'fileNotes/n1', seed_fn), 200, 'seed مستند وسائط مرة واحدة')
ok &= ck(read(B, 'fileNotes/n1'), 200, 'المستلم يقرا الوسائط قبل الفتح')
ok &= ck(upd(B, 'fileNotes/n1', {'openedAt': now, 'openedBy': B}, ['openedAt', 'openedBy']), 200, 'المستلم يكتب openedAt (فتحة واحدة)')
ok &= ck(read(B, 'fileNotes/n1'), 403, 'بعد الفتح المستلم مايقدرش يقرا تاني')
ok &= ck(read(A, 'fileNotes/n1'), 200, 'المرسل لسه يقدر يقرا')
ok &= ck(upd(B, 'fileNotes/n1', {'openedAt': now, 'openedBy': B}, ['openedAt', 'openedBy']), 403, 'فتحة تانية مرفوضة')
ok &= ck(upd(A, 'fileNotes/n1', {'openedAt': now, 'openedBy': A}, ['openedAt', 'openedBy']), 403, 'المرسل مايعلّمش الفتح بنفسه')

ok &= ck(patch('TEST_SEED', 'fileNotes/n2', dict(**{'from': A, 'members': [A, B], 'data': 'QUJD', 'name': 'v.m4a', 'mime': 'audio/mp4'})), 200, 'seed صوت عادي (مش مرة واحدة)')
ok &= ck(read(B, 'fileNotes/n2'), 200, 'الصوت العادي مقروء للمستلم')
ok &= ck(read(B, 'fileNotes/n2'), 200, 'الصوت العادي مقروء تاني (مفيش قفل)')
ok &= ck(upd(B, 'fileNotes/n2', {'data': 'WFla'}, ['data']), 403, 'المستلم مايغيّرش البايتات')

ok &= ck(patch('TEST_SEED', 'fileNotes/n3', seed_fn), 200, 'seed تالت')
ok &= ck(upd(B, 'fileNotes/n3', {'openedAt': now, 'openedBy': A}, ['openedAt', 'openedBy']), 403, 'openedBy لازم يكون هو نفسه')

# ---------- ٣) وصف الصورة (alt) ----------
ok &= ck(patch('TEST_SEED', f'chats/{A}_{B}', dict(members=[A, B], type='direct')), 200, 'seed محادثة')
ok &= ck(patch('TEST_SEED', f'chats/{A}_{B}/messages/m1', dict(**{'from': A, 'text': 'hi'})), 200, 'seed رسالة')
ok &= ck(upd(A, f'chats/{A}_{B}/messages/m1', {'alt': 'وصف الصورة'}, ['alt']), 200, 'المرسل يحفظ وصف الصورة')
ok &= ck(upd(A, f'chats/{A}_{B}/messages/m1', {'from': B}, ['from']), 403, 'المرسل مايغيّرش صاحب الرسالة')
ok &= ck(upd(B, f'chats/{A}_{B}/messages/m1', {'alt': 'x'}, ['alt']), 403, 'الطرف التاني مايكتبش الوصف')

print('RESULT:', 'ALL PASS' if ok else 'FAILED', flush=True)
