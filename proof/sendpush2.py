#!/usr/bin/env python3
"""Post a real message as account A and ask the Apps Script sender to notify the other member.
Usage: sendpush2.py <chatId> <text> [msgId]  -> prints the sender's JSON answer."""
import json, sys, time, urllib.request

KEY = 'AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY'
SENDER = 'https://script.google.com/macros/s/AKfycbykSKaRwGpYgDUqmJHikznDbV0RefLJoH6T_uQi4UoAM7b6jzLJPAvcpi-GXnzAfwOZ/exec'
A_PHONE = '01000000031'


def post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=40).read() or b'{}')
    except urllib.error.HTTPError as e:
        return {'http': e.code, 'body': e.read().decode()[:300]}


def main():
    chat_id = sys.argv[1]
    text = sys.argv[2] if len(sys.argv) > 2 else 'اختبار إشعار حقيقي'
    auth = post('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY,
                {'email': 'p%s@phone.dracula.chat' % A_PHONE, 'password': 'test1234',
                 'returnSecureToken': True})
    if 'idToken' not in auth:
        print('signin failed', json.dumps(auth)[:200]); return 1
    uid = auth['localId']
    msg = {'fields': {'from': {'stringValue': uid}, 'text': {'stringValue': text},
                      'type': {'stringValue': 'text'},
                      'ts': {'integerValue': str(int(time.time() * 1000))}}}
    req = urllib.request.Request(
        'https://firestore.googleapis.com/v1/projects/dracula-chat/databases/(default)/documents/chats/%s/messages' % chat_id,
        data=json.dumps(msg).encode(),
        headers={'Authorization': 'Bearer ' + auth['idToken'], 'Content-Type': 'application/json'})
    try:
        doc = json.loads(urllib.request.urlopen(req, timeout=30).read())
    except urllib.error.HTTPError as e:
        print('message write failed', e.code, e.read().decode()[:200]); return 1
    msg_id = doc['name'].split('/')[-1]
    print('msg', msg_id)
    answer = post(SENDER, {'idToken': auth['idToken'], 'chatId': chat_id, 'msgId': msg_id})
    print('send1', json.dumps(answer, ensure_ascii=False)[:300])
    time.sleep(2)
    again = post(SENDER, {'idToken': auth['idToken'], 'chatId': chat_id, 'msgId': msg_id})
    print('send2(replay)', json.dumps(again, ensure_ascii=False)[:300])
    return 0


sys.exit(main())
