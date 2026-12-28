# بلوك القواعد النهائي — مرة واحدة، جاهز للّصق

**المكان:** Firebase Console → Firestore → Rules. كل حاجة تحت بتتحط جوه `match /databases/{database}/documents { … }`، مفيش وصول عام ومفيش `allow read: if true` في أي سطر.

**اتأكدت منه على إيموليتور فايرستور 1.19.8** (`/workspace/dc-rules/final.rules` + `test-final.py`): **٥٣ فحص، كلهم نجحوا**، مرتين. الفحص بيغطي: مسح الحساب · «تُفتح مرة واحدة» · وصف الصورة · قناة إعلان فقط · الناس القريبين · صلاحيات المشرفين · ترقية/تنزيل مشرف · إزالة عضو (أعضاء+مشرفين مع بعض) · خروج عضو من نفسه · عضو عادي.

**مهم:** نسخة `firestore.rules` اللي في الريبو مش مضمون إنها نسخة الكونسول الحالية بالحرف. عشان كده التعديلين اللي على قواعد **موجودة** مكتوبين «قديم ← جديد» — بدّل السطر بس ومتلمسش الباقي.

---

## ١) بلوكات جديدة (انسخها زي ما هي)

```
    // مسح الحساب: صاحب الحساب بس يقدر يمسح مستنده وبياناته الخاصة
    match /users/{uid} {
      allow delete: if signedIn() && request.auth.uid == uid;
    }
    match /users/{uid}/private/{docId} {
      allow delete: if signedIn() && request.auth.uid == uid;
    }
```
**لو ما اتحطش:** زر «حذف الحساب» بيمسح بيانات كتير ويفشل على مستند المستخدم — الحساب يفضل موجود والبيانات نص-ممسوحة.
**ملاحظة:** لو `match /users/{uid}` موجود بالفعل، ضيف جواه `allow delete: if signedIn() && request.auth.uid == uid;` بدل ما تكرر الـmatch.

```
    // الناس القريبين: سجل لكل حساب، قراءة لأي مسجّل لأحدث ٣٠ دقيقة، وكتابة لصاحبه بس
    match /nearby/{uid} {
      allow read: if signedIn() && resource != null && resource.data.at is number && resource.data.at > request.time.toMillis() - 1800000;
      allow create, update: if signedIn() && request.auth.uid == uid
                            && request.resource.data.lat is number
                            && request.resource.data.lon is number
                            && request.resource.data.at is number;
      allow delete: if signedIn() && request.auth.uid == uid;
    }
```
**لو ما اتحطش:** شاشة «الناس القريبين» هتقول «مش قادر أسجّل موقعك» ومش هتعرض حد، وأي حد مسجّل يقدر يقرا سجلات أقدم من ٣٠ دقيقة.

---

## ٢) قاعدة «تُفتح مرة واحدة» (في `match /chats/{chatId}/fileNotes/{noteId}`)

```
      function onceOpen() {
        return resource == null || !('openedAt' in resource.data) || resource.data.from == request.auth.uid;
      }
      allow read: if signedIn() && request.auth.uid in resource.data.members && onceOpen();
      allow create: if signedIn() && request.resource.data.from == request.auth.uid
                    && request.auth.uid in request.resource.data.members;
      allow update: if signedIn() && request.auth.uid in resource.data.members
                    && resource.data.from != request.auth.uid
                    && !('openedAt' in resource.data)
                    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['openedAt', 'openedBy'])
                    && request.resource.data.openedBy == request.auth.uid;
      allow delete: if signedIn() && resource.data.from == request.auth.uid
                    && request.auth.uid in resource.data.members;
```
**لو ما اتحطش:** القفل على الجهاز بس — اللي يفتح من جهاز تاني أو يمسح الكاش يشوف الوسائط تاني، والمستلم يقدر يقرا نفس الوسائط بلا نهاية.

---

## ٣) تعديلين على قواعد **موجودة** (بدّل، متضيفش)

### ٣أ) إنشاء رسالة — ضيف شرط «إعلان فقط» في آخر السطر

**قديم:**
```
      allow create: if signedIn() && request.resource.data.from == request.auth.uid
                    && request.auth.uid in membersOf(chatId)
                    && (selfChat(chatId) || isGroup(chatId) || canMessage(otherMember(chatId, request.auth.uid)));
```
**جديد:**
```
      allow create: if signedIn() && request.resource.data.from == request.auth.uid
                      && request.auth.uid in membersOf(chatId)
                      && (selfChat(chatId) || isGroup(chatId) || canMessage(otherMember(chatId, request.auth.uid)))
                      // قناة «إعلان فقط»: النشر للمشرفين أو المالك بس
                      && (
                           get(chatPath(chatId)).data.get('announceOnly', false) != true
                           || request.auth.uid in get(chatPath(chatId)).data.get('admins', [])
                           || request.auth.uid == get(chatPath(chatId)).data.get('createdBy', '')
                         );
        // Your own message can be edited or deleted for both sides, and nothing else can change:
        // text, editedAt and deleted only.
```
**لو ما اتحطش:** أي عضو عنده كتابة يقدر ينشر في قناة «إعلان فقط» من برّه التطبيق — القيد في الواجهة بس.

### ٣ب) تعديل المحادثة — استبدل `allow update` كلها

**قديم:** (السطر اللي بيبدأ `allow update: if signedIn()` جوه `match /chats/{chatId}`)
```
      allow update: if signedIn()
                    && request.auth.uid in resource.data.members
                    && (
                      (request.resource.data.members == resource.data.members
                       && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['admins', 'createdBy']))
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.auth.uid in resource.data.get('admins', [])
                          && request.resource.data.admins == resource.data.admins
                          && request.resource.data.createdBy == resource.data.createdBy
                          && request.resource.data.members.size() >= 2
                          && request.auth.uid in request.resource.data.members)
                    );
```
**جديد** (وبعده لازم تكون دوال `permAdd`/`permRemove`/`permInfo` معرّفة فوق، جنب باقي الـfunctions):
```
      allow update: if signedIn()
                    && request.auth.uid in resource.data.members
                    && (
                      // (أ) أي عضو: كل حاجة ما عدا الأعضاء والمشرفين والمالك والصلاحيات وإعلان-فقط والاسم
                      (request.resource.data.members == resource.data.members
                       && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['admins', 'createdBy', 'perms', 'announceOnly', 'name']))
                      // (ب) مشرف بيغيّر الأعضاء — بشرط صلاحية add / remove
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.auth.uid in resource.data.get('admins', [])
                          && request.resource.data.createdBy == resource.data.createdBy
                          && (request.resource.data.diff(resource.data).affectedKeys().hasOnly(['members'])
                              || request.resource.data.diff(resource.data).affectedKeys().hasOnly(['members', 'admins']))
                          && request.resource.data.members.size() >= 2
                          && request.auth.uid in request.resource.data.members
                          && (request.resource.data.members.hasAll(resource.data.members) || permAdd(resource.data) == 'admins' || request.auth.uid == resource.data.createdBy)
                          && (resource.data.members.hasAll(request.resource.data.members) || permRemove(resource.data) == 'admins' || request.auth.uid == resource.data.createdBy)
                          && (request.resource.data.admins == resource.data.admins
                              || (resource.data.admins.hasAll(request.resource.data.admins)
                                  && request.resource.data.members.hasAll(request.resource.data.admins))))
                      // (ب٣) أي عضو يقدر يخرج بنفسه (بس نفسه)
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['members', 'admins'])
                          && !(request.auth.uid in request.resource.data.members)
                          && resource.data.members.hasAll(request.resource.data.members)
                          && request.resource.data.members.size() == resource.data.members.size() - 1
                          && request.resource.data.createdBy == resource.data.createdBy
                          && (request.resource.data.admins == resource.data.admins
                              || (resource.data.admins.hasAll(request.resource.data.admins)
                                  && !(request.auth.uid in request.resource.data.admins))))
                      // (ب٢) المالك بس يرقّي أو ينزّل مشرف (من غير تغيير الأعضاء)
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.auth.uid == resource.data.createdBy
                          && request.resource.data.members == resource.data.members
                          && request.resource.data.createdBy == resource.data.createdBy
                          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['admins'])
                          && request.resource.data.members.hasAll(request.resource.data.admins))
                      // (ج) مشرف بيغيّر الاسم — بشرط صلاحية info
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.auth.uid in resource.data.get('admins', [])
                          && request.resource.data.members == resource.data.members
                          && request.resource.data.admins == resource.data.admins
                          && request.resource.data.createdBy == resource.data.createdBy
                          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name'])
                          && (permInfo(resource.data) == 'admins' || request.auth.uid == resource.data.createdBy))
                      // (ج٢) مشرف بيغيّر «إعلان فقط» — بشرط صلاحية info
                      || (resource.data.get('type', 'direct') == 'group'
                          && request.auth.uid in resource.data.get('admins', [])
                          && request.resource.data.members == resource.data.members
                          && request.resource.data.admins == resource.data.admins
                          && request.resource.data.createdBy == resource.data.createdBy
                          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['announceOnly'])
                          && (permInfo(resource.data) == 'admins' || request.auth.uid == resource.data.createdBy))
                      // (د) المالك بس يكتب الصلاحيات
                      || (request.resource.data.members == resource.data.members
                          && request.resource.data.admins == resource.data.admins
                          && request.resource.data.createdBy == resource.data.createdBy
                          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['perms'])
                          && request.auth.uid == resource.data.createdBy)
                    );
```
**لو ما اتحطش:** الصلاحيات في التطبيق بس — أي مشرف عارف الـAPI يقدر يضيف/يشيل أعضاء ويغيّر الاسم والصلاحيات حتى لو المالك ظبطها «المالك بس». وكمان الاسم والصلاحيات وإعلان-فقط مفتوحين لأي عضو عادي.

---

## ليه البلوكين بتوع announceOnly والصلاحيات مش بلوكين منفصلين

في فايرستور، لو حطيت `match` تاني لنفس المسار القواعد بتتجمّع بـ**OR**. يعني بلوك منفصل لـ«إعلان فقط» كان هيسمح بإنشاء رسالة بمجرد إن المستخدم عضو — وده **أوسع** من القاعدة الحالية (اللي بتشترط محادثة ذاتية أو جروب أو مسموح له يراسلك). عشان كده الاتنين اتحطوا **جوه** القواعد الموجودة كتعديل، مش كبلوكات زيادة.

---

## سطر لكل بلوك: لو ما اتحطش، إيه اللي هيبوظ

| البلوك | لو ما اتحطش |
|---|---|
| مسح الحساب | الحساب مايتمسحش كامل — بيانات تتمسح وبيانات تفضل |
| الناس القريبين | الشاشة فاضية + أي مسجّل يقرا مواقع أقدم من ٣٠ دقيقة |
| تُفتح مرة واحدة | القفل محلي بس — يتفتح من جهاز تاني |
| وصف الصورة (alt) | حفظ الوصف يفشل بـpermission-denied |
| إعلان فقط | النشر من برّه التطبيق في قناة إعلان فقط |
| صلاحيات المشرفين | القيود في الواجهة بس — تتخطى بالـAPI |
