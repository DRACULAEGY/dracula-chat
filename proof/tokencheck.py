#!/usr/bin/env python3
"""Read users/<uid>/private/me.pushToken with the deploy service account, print the token."""
import base64, json, subprocess, time, urllib.request, urllib.parse, os

SA = json.load(open(os.path.expanduser('~/.dc_sa.json')))
UID = os.environ.get('DEVICE_UID', 'Llsjw3nQjcTFUY61hELdQHkWuNv1')  # 01000000032


def sa_token():
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b'=')
    now = int(time.time())
    hdr = b64(json.dumps({'alg': 'RS256', 'typ': 'JWT'}).encode())
    clm = b64(json.dumps({'iss': SA['client_email'],
                          'scope': 'https://www.googleapis.com/auth/datastore',
                          'aud': 'https://oauth2.googleapis.com/token',
                          'iat': now - 120, 'exp': now + 3000}).encode())
    si = hdr + b'.' + clm
    open('/tmp/k.pem', 'w').write(SA['private_key'])
    sig = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', '/tmp/k.pem'], input=si, capture_output=True).stdout
    jwt = (si + b'.' + b64(sig)).decode()
    body = urllib.parse.urlencode({'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                                   'assertion': jwt}).encode()
    return json.loads(urllib.request.urlopen('https://oauth2.googleapis.com/token', data=body).read())['access_token']


tok = sa_token()
url = 'https://firestore.googleapis.com/v1/projects/dracula-chat/databases/(default)/documents/users/%s/private/me' % UID
req = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + tok})
doc = json.loads(urllib.request.urlopen(req).read() or b'{}')
val = (doc.get('fields', {}).get('pushToken') or {}).get('stringValue', '')
print(val)
