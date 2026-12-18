// Rings the phone under test: signs in as TesterB and drops a ringing call doc for TesterA.
const KEY = 'AIzaSyBVT-3RqOOR7jGlxk4Zbblz387Sn25whUY';
const PROJECT = 'dracula-chat';
const CALLER = { phone: '01000000012', pass: 'test1234' };
const CALLEE_UID = 'FPO4SyK31mZpZoy9C1KhIB2poc72';   // TesterA = 01000000001
const normPhone = (p) => { let d = String(p).replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0')) d = '20' + d.slice(1); return d; };
const email = (p) => `p${normPhone(p)}@phone.dracula.chat`;

const j = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  return { ok: r.ok, status: r.status, data: t ? JSON.parse(t) : {} };
};

const auth = await j(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${KEY}`,
  { email: email(CALLER.phone), password: CALLER.pass, returnSecureToken: true });
if (!auth.ok) { console.log('signin failed', auth.status, JSON.stringify(auth.data).slice(0, 200)); process.exit(1); }
const token = auth.data.idToken, uid = auth.data.localId;
console.log('caller', uid);

const callId = 'ring' + Date.now();
const doc = {
  fields: {
    from: { stringValue: uid },
    to: { stringValue: CALLEE_UID },
    kind: { stringValue: 'audio' },
    status: { stringValue: 'ringing' },
    callerName: { stringValue: 'TesterB' },
    members: { arrayValue: { values: [{ stringValue: uid }, { stringValue: CALLEE_UID }] } },
    createdAt: { timestampValue: new Date().toISOString() },
    offer: { mapValue: { fields: { type: { stringValue: 'offer' }, sdp: { stringValue: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' } } } },
  },
};
const w = await j(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/calls?documentId=${callId}`, doc,
  { Authorization: 'Bearer ' + token });
console.log('ring doc', w.status, JSON.stringify(w.data).slice(0, 300));
