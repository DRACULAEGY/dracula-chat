import sys, re
src = open(sys.argv[1]).read()
out = src
changes = []

old_users = """    match /users/{uid} {
      allow read: if signedIn();
      allow create, update: if signedIn() && request.auth.uid == uid;
      allow delete: if false;
    }"""
new_users = """    match /users/{uid} {
      allow read: if signedIn();
      allow create, update: if signedIn() && request.auth.uid == uid;
      // مسح الحساب نهائي: صاحبه بس يقدر يمسح مستنده.
      allow delete: if signedIn() && request.auth.uid == uid;
    }"""
if old_users in out:
    out = out.replace(old_users, new_users, 1); changes.append('users.delete')

old_alt = "&& request.resource.data.diff(resource.data).affectedKeys().hasOnly(['text', 'editedAt', 'deleted']))"
new_alt = "&& request.resource.data.diff(resource.data).affectedKeys().hasOnly(['text', 'editedAt', 'deleted', 'alt']))"
if old_alt in out:
    out = out.replace(old_alt, new_alt, 1); changes.append('messages.alt')

old_fn = """    match /fileNotes/{noteId} {
      allow read: if signedIn() && request.auth.uid in resource.data.members;
      allow create: if signedIn() && request.resource.data.from == request.auth.uid
                    && request.auth.uid in request.resource.data.members;
      allow update: if false;"""
new_fn = """    match /fileNotes/{noteId} {
      // «تُفتح مرة واحدة»: المستلم يقرا مرة، وبعد ما يكتب openedAt القراءة تتقفل عليه.
      // أي مستند مالوش openedAt (صوت، ملف، ملصق) بيفضل مقروء عادي للطرفين.
      function onceOpen() { return resource == null || !('openedAt' in resource.data) || resource.data.from == request.auth.uid; }
      allow read: if signedIn() && request.auth.uid in resource.data.members && onceOpen();
      allow create: if signedIn() && request.resource.data.from == request.auth.uid
                    && request.auth.uid in request.resource.data.members;
      // المستلم بس، ومرة واحدة، وبحقلين بس: openedAt و openedBy.
      allow update: if signedIn() && request.auth.uid in resource.data.members
                    && resource.data.from != request.auth.uid
                    && !('openedAt' in resource.data)
                    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['openedAt', 'openedBy'])
                    && request.resource.data.openedBy == request.auth.uid;"""
if old_fn in out:
    out = out.replace(old_fn, new_fn, 1); changes.append('fileNotes.once')
open(sys.argv[2],'w').write(out)
print('applied:', changes)
print('len', len(src), '->', len(out))
