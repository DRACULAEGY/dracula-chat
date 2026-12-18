#!/usr/bin/env python3
"""Call the push Worker the same way the app does: sign in as TesterA, ask it to push to TesterB."""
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
         {'email': 'p201000000011@phone.dracula.chat', 'password': 'test1234', 'returnSecureToken': True})
out = post(WORKER, {'idToken': a.get('idToken'), 'toUid': 'BIdviGrKVhSXxYV9nq6OgwZypwp2',
                    'title': 'دي شات', 'body': 'رسالة وصلت والتطبيق مقفول'})
print(json.dumps(out, ensure_ascii=False)[:500])
