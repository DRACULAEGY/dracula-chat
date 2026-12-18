#!/usr/bin/env python3
"""Call the push Worker the way the app does: signed in as TesterB, asking it to push to TesterA (the device)."""
import json, sys, urllib.request
KEY = 'AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY'
WORKER = 'https://dchat-push.drakwlaalhakmalazm.workers.dev/'
UA = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36'
def post(u, b):
    r = urllib.request.Request(u, data=json.dumps(b).encode(), method='POST')
    r.add_header('Content-Type', 'application/json'); r.add_header('User-Agent', UA)
    try:
        return json.loads(urllib.request.urlopen(r, timeout=30).read())
    except urllib.error.HTTPError as e:
        return {'err': e.code, 'body': e.read().decode()[:300]}
a = post(f'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={KEY}',
         {'email': 'p201000000012@phone.dracula.chat', 'password': 'test1234', 'returnSecureToken': True})
out = post(WORKER, {'idToken': a.get('idToken'), 'toUid': 'FPO4SyK31mZpZoy9C1KhIB2poc72',
                    'title': 'دي شات', 'body': 'رسالة وصلت والتطبيق مقفول'})
print(json.dumps(out, ensure_ascii=False)[:500])
