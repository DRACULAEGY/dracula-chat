"""اختبار بلوك القواعد النهائي على إيموليتور: مسح الحساب · فتح مرة واحدة · alt · إعلان فقط · nearby · صلاحيات المشرفين."""
exec(open('/workspace/dc-rules/head.py',encoding='utf-8').read())

A='a'*32; B='b'*32; C='c'*32; D='d'*32
ok=True
def T(res, exp, case):
    global ok
    good = res[0]==exp
    ok = ok and good
    print(('PASS' if good else 'FAIL'), case, '' if good else res, flush=True)

# ١) مسح الحساب
T(patch('TEST_SEED', f'users/{A}', dict(name='A')), 200, 'seed A')
T(patch('TEST_SEED', f'users/{B}', dict(name='B')), 200, 'seed B')
T(delete(B, f'users/{A}'), 403, '١ مسح الحساب: غيرك مايمسحش حسابك')
T(delete(A, f'users/{A}'), 200, '١ مسح الحساب: صاحبه يمسحه')

# ٢) «تُفتح مرة واحدة»
T(patch('TEST_SEED','fileNotes/n1', dict(**{'from':A,'members':[A,B],'data':'QUJD','name':'p.png','mime':'image/png'})), 200, 'seed n1')
T(read(B,'fileNotes/n1'), 200, '٢ المستلم يقرا قبل الفتح')
T(upd(B,'fileNotes/n1', {'openedAt':now,'openedBy':B}, ['openedAt','openedBy']), 200, '٢ المستلم يعلّم الفتح مرة')
T(read(B,'fileNotes/n1'), 403, '٢ بعد الفتح القراءة اتقفلت')
T(upd(B,'fileNotes/n1', {'openedAt':now,'openedBy':B}, ['openedAt','openedBy']), 403, '٢ فتحة تانية مرفوضة')
T(read(A,'fileNotes/n1'), 200, '٢ المرسل لسه يقرا')

# ٣) وصف الصورة alt
T(patch('TEST_SEED', f'chats/{A}_{B}', dict(members=[A,B], type='direct')), 200, 'seed direct')
T(patch('TEST_SEED', f'chats/{A}_{B}/messages/m1', dict(**{'from':A,'text':'hi'})), 200, 'seed msg')
T(upd(A, f'chats/{A}_{B}/messages/m1', {'alt':'وصف'}, ['alt']), 200, '٣ المرسل يكتب alt')
T(upd(B, f'chats/{A}_{B}/messages/m1', {'alt':'x'}, ['alt']), 403, '٣ الطرف التاني مايكتبش alt')

# ٤) قناة إعلان فقط
T(patch('TEST_SEED','chats/ch1', dict(**{'type':'group','members':[A,B],'admins':[A],'createdBy':A,'name':'قناة','announceOnly':True})), 200, 'seed قناة إعلان')
T(patch(B,'chats/ch1/messages/b1', dict(**{'from':B,'text':'عضو بيحاول'})), 403, '٤ عضو ماينشرش في إعلان فقط')
T(patch(A,'chats/ch1/messages/a1', dict(**{'from':A,'text':'مشرف بينشر'})), 200, '٤ المشرف بينشر')
T(upd(A,'chats/ch1', {'announceOnly':False}, ['announceOnly']), 200, '٤ المالك يفتح القناة')
T(patch(B,'chats/ch1/messages/b2', dict(**{'from':B,'text':'عضو بينشر'})), 200, '٤ بعد الفتح العضو بينشر')

# ٥) الناس القريبين
T(patch(A,'nearby/'+A, {'lat':30.0,'lon':31.0,'at':int(now.timestamp()*1000)}), 200, '٥ صاحب السجل يكتب')
T(patch(B,'nearby/'+A, {'lat':1.0,'lon':1.0,'at':now}), 403, '٥ غيرك مايكتبش سجلك')
T(read(B,'nearby/'+A), 200, '٥ مسجّل يقرا سجل حديث')
import datetime as dt
stale = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=31)
T(patch(A,'nearby/'+A, {'lat':30.0,'lon':31.0,'at':int(stale.timestamp()*1000)}), 200, '٥ صاحب السجل يكتب سجل قديم')
T(read(B,'nearby/'+A), 403, '٥ السجل القديم مش مقروء')

# ٦) صلاحيات المشرفين
g='chats/g1'
T(patch('TEST_SEED', g, dict(**{'type':'group','members':[A,B,C],'admins':[A,B],'createdBy':A,'name':'جروب',
   'perms':{'add':'owner','remove':'owner','info':'owner'}})), 200, 'seed جروب بصلاحيات المالك')
T(upd(B,g, {'members':[A,B,C,D]}, ['members']), 403, '٦ مشرف مش مالك: إضافة ممنوعة')
T(upd(A,g, {'members':[A,B,C,D]}, ['members']), 200, '٦ المالك يضيف')
T(upd(B,g, {'members':[A,B,D]}, ['members']), 403, '٦ مشرف مش مالك: إزالة ممنوعة')
T(upd(A,g, {'members':[A,B,D]}, ['members']), 200, '٦ المالك يشيل')
T(upd(B,g, {'name':'اسم تاني'}, ['name']), 403, '٦ مشرف مش مالك: تغيير الاسم ممنوع')
T(upd(A,g, {'name':'اسم تاني'}, ['name']), 200, '٦ المالك يغيّر الاسم')
T(upd(B,g, {'perms':{'add':'admins'}}, ['perms']), 403, '٦ مشرف مايغيّرش الصلاحيات')
T(upd(A,g, {'perms':{'add':'admins','remove':'admins','info':'admins'}}, ['perms']), 200, '٦ المالك يغيّر الصلاحيات')
T(upd(B,g, {'members':[A,B,C,D]}, ['members']), 200, '٦ بعد فتح الصلاحية المشرف يضيف')
T(upd(B,g, {'name':'اسم تالت'}, ['name']), 200, '٦ بعد فتح الصلاحية المشرف يغيّر الاسم')
T(upd(C,g, {'name':'اسم عضو'}, ['name']), 403, '٦ عضو عادي مايغيّرش الاسم')
T(upd(C,g, {'lastMessage':'آخر رسالة','unread':{'a':1}}, ['lastMessage','unread']), 200, '٦ عضو عادي يحدّث آخر رسالة وغير مقروء')
E='e'*32
T(upd(C,g, {'members':[A,B,C,D,E]}, ['members']), 403, '٦ عضو عادي مايغيّرش الأعضاء (زيادة عضو)')


# ٧) مسارات التطبيق الحقيقية: ترقية/تنزيل مشرف، وإزالة عضو (أعضاء+مشرفين مع بعض)
E='e'*32
T(patch('TEST_SEED','chats/g2', dict(**{'type':'group','members':[A,B,C],'admins':[A],'createdBy':A,'name':'ج٢'})), 200, 'seed جروب ٢')
T(upd(A,'chats/g2', {'admins':[A,C]}, ['admins']), 200, '٧ المالك يرقّي مشرف')
T(upd(B,'chats/g2', {'admins':[A,B,C]}, ['admins']), 403, '٧ مشرف مايرقّيش مشرف')
T(upd(A,'chats/g2', {'admins':[A]}, ['admins']), 200, '٧ المالك ينزّل مشرف')
T(upd(C,'chats/g2', {'members':[A,C]}, ['members']), 403, '٧ عضو عادي مايشيلش عضو تاني')
T(upd(A,'chats/g2', {'members':[A,B],'admins':[A]}, ['members','admins']), 200, '٧ المالك يشيل عضو (أعضاء+مشرفين)')
T(patch('TEST_SEED','chats/g3', dict(**{'type':'group','members':[A,B,C],'admins':[A,B],'createdBy':A,'name':'ج٣'})), 200, 'seed جروب ٣')
T(upd(B,'chats/g3', {'members':[A,B],'admins':[A]}, ['members','admins']), 200, '٧ مشرف يشيل عضو (الافتراضي: المشرفين)')
T(upd(B,'chats/g3', {'members':[A,B,C],'admins':[A,B]}, ['members','admins']), 403, '٧ مشرف مايضيفش مشرف في نفس الكتابة')


# ٨) الخروج من الجروب: أي عضو يخرج نفسه، ومايشيلش غيره
T(patch('TEST_SEED','chats/g4', dict(**{'type':'group','members':[A,B,C],'admins':[A],'createdBy':A,'name':'ج٤'})), 200, 'seed جروب ٤')
T(upd(C,'chats/g4', {'members':[A,B],'admins':[A]}, ['members','admins']), 200, '٨ عضو عادي يخرج نفسه')
T(patch('TEST_SEED','chats/g5', dict(**{'type':'group','members':[A,B,C],'admins':[A],'createdBy':A,'name':'ج٥'})), 200, 'seed جروب ٥')
T(upd(C,'chats/g5', {'members':[A,C],'admins':[A]}, ['members','admins']), 403, '٨ عضو عادي مايشيلش عضو تاني')
T(upd(C,'chats/g5', {'members':[A,C]}, ['members']), 403, '٨ عضو عادي مايشيلش عضو تاني (من غير مشرفين)')

print('RESULT:', 'ALL PASS' if ok else 'FAILED', flush=True)
