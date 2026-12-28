# سطور قواعد فايرستور الناقصة — للّصق في الكونسول

**كل البلوكات دي تتحط جوه `match /databases/{database}/documents { ... }`** (يعني جوّه الـrules_version = '2' block، جنب أي match موجود). مفيش بلوك هنا بيلمس `users` كلها ولا بيفتح أي حاجة للعامة.

```
    // ١) مسح الحساب: صاحب الحساب بس يقدر يمسح مستنده وبياناته الخاصة
    match /users/{uid} {
      allow delete: if request.auth != null && request.auth.uid == uid;
    }
    match /users/{uid}/private/{docId} {
      allow delete: if request.auth != null && request.auth.uid == uid;
    }
    match /nearby/{uid} {
      // ٥) الناس القريبين: قراءة لأي مسجّل دخول لسجلات أقل من ٣٠ دقيقة، وكتابة لصاحبها بس
      allow read: if request.auth != null
                  && resource.data.at is number
                  && resource.data.at > request.time.toMillis() - 1800000;
      allow create, update: if request.auth != null && request.auth.uid == uid
                            && request.resource.data.lat is number
                            && request.resource.data.lon is number
                            && request.resource.data.at is number;
      allow delete: if request.auth != null && request.auth.uid == uid;
    }
    // ٢) «تُفتح مرة واحدة»: علامة فتح واحدة لكل مستلم، ومحدش يقدر يكتبها مرتين
    match /onceOpens/{msgId} {
      allow read: if request.auth != null;
      allow create: if request.auth != null
                    && request.resource.data.by == request.auth.uid;
      allow update, delete: if false;
    }
    // ٣) وصف الصور: المرسل بس يقدر يكتب alt على رسالته، ومفيش تغيير لغيره
    match /chats/{chatId}/messages/{msgId} {
      allow update: if request.auth != null
                    && request.auth.uid == resource.data.from
                    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['alt']);
    }
    // ٤) قنوات الإعلان فقط: النشر لأدمن/مالك القناة بس لما announceOnly مفعّل
    match /chats/{chatId}/messages/{msgId} {
      allow create: if request.auth != null
                    && request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.members
                    && (
                         get(/databases/$(database)/documents/chats/$(chatId)).data.announceOnly != true
                         || request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.admins
                         || request.auth.uid == get(/databases/$(database)/documents/chats/$(chatId)).data.createdBy
                       );
    }
```

## لو البلوك ما اتحطش، إيه اللي هيبوظ

- **١) مسح الحساب:** زر «حذف الحساب» هيمسح بيانات كتير ويفشل على مستند المستخدم نفسه — الحساب يفضل موجود والبيانات نص-ممسوحة.
- **٢) «تُفتح مرة واحدة»:** القفل دلوقتي على الجهاز بس (`localStorage`) — اللي يفتح من جهاز تاني أو يمسح الكاش يشوف الوسائط تاني. البلوك ده هو اللي بيخليها مرة واحدة فعلًا.
- **٣) وصف الصور:** الوصف بيتحفظ على الرسالة، فلو القواعد مابتسمحش بتعديل `alt` من المرسل، الحفظ هيفشل ويرجع «الوصف ماحفظش».
- **٤) قنوات الإعلان فقط:** من غير البلوك ده، أي عضو عنده كتابة على مجموعة الرسايل يقدر ينشر في قناة إعلان فقط من برّه التطبيق — القيد الحالي في الواجهة بس.
- **٥) الناس القريبين:** من غير البلوك ده، الشاشة هتقول «مش قادر أسجّل موقعك — القواعد مابتسمحش بالكتابة» ومش هتعرض حد. البلوك ده كمان هو اللي بيمنع قراءة أي سجل أقدم من ٣٠ دقيقة.

## مقترح (مش منشور): فرض `perms` على السيرفر
داخل `match /chats/{chatId}` — في فرع «مشرف بيغيّر الأعضاء» نضيف شرط الصلاحية:
```
function chatPerm(c, k) { return c.get('perms', {}).get(k, 'admins'); }
// في allow update، الفرع التاني (group admin):
&& (
     request.resource.data.members == resource.data.members
     || chatPerm(resource.data, 'add') == 'admins'
   )
&& (
     resource.data.members.hasAll(request.resource.data.members)
     || chatPerm(resource.data, 'remove') == 'admins'
   )
```
**اللي بيتكسر من غيره:** من غيره أي عضو عارف الـAPI يقدر يضيف/يشيل أعضاء لو كان مشرف، حتى لو المالك ظبط «المالك بس». التطبيق بيمنعها من الواجهة بس.
**ملاحظة:** الحفظ (`perms`) نفسه لازم يفضل للمالك — الشرط ده محتاج سطر كمان في نفس الفرع.
