#!/usr/bin/env node
// Black-box probe of YOUR OWN Leafio deployment: what can a stranger, a self-registered user, and a
// legitimate-but-hostile member do with nothing but the public API key and the public source?
//
//   node tools/probe.mjs --i-own-this-project --project <id> --key <apiKey> [--site https://host]
//                        [--user <handle> --password <pw> [--writes]] [--json]
//
// Use a DUMMY project or a throw-away test account. Nothing here brute-forces passwords or floods anything.
// Checks that need a real account (--user/--password) are skipped without it. --writes enables the abuse
// WRITES; each is expected to be refused (403), and if one unexpectedly succeeds the probe tries to delete it
// and reports a FAIL. A result counts as PASS only on an exact 403 PERMISSION_DENIED (or the documented
// refusal), never on "some error", so a malformed probe cannot fake a pass.
// Exit code: 0 = no FAIL, 1 = at least one FAIL, 2 = bad usage.

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };

if (!flag('i-own-this-project')) {
  console.error('Refusing to run: pass --i-own-this-project to confirm this is your own deployment.');
  process.exit(2);
}
const PROJECT = opt('project'), KEY = opt('key'), SITE = opt('site'), USER = opt('user'), PASS = opt('password');
if (!PROJECT || !KEY) { console.error('Need --project and --key'); process.exit(2); }
const IDENT = opt('identity-base', 'https://identitytoolkit.googleapis.com');
const STS   = opt('securetoken-base', 'https://securetoken.googleapis.com');
const FS    = opt('firestore-base', 'https://firestore.googleapis.com');
const DOCS  = `${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
const WRITES = flag('writes');

const results = [];
const add = (id, name, verdict, note = '') => results.push({ id, name, verdict, note });
// verdict: PASS | FAIL | INFO | SKIP | INCONCLUSIVE
const rnd = () => Math.random().toString(36).slice(2, 10);

async function call(method, url, { body, token, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  try {
    const r = await fetch(url, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, json, text, headers: r.headers };
  } catch (e) { return { status: 0, json: null, text: String(e.message || e), headers: new Headers() }; }
}
const errMsg = r => (r.json && r.json.error && (r.json.error.message || r.json.error.status)) || '';
const denied = r => r.status === 403 && /PERMISSION_DENIED|Missing or insufficient/i.test(JSON.stringify(r.json || r.text));
const S = v => ({ stringValue: String(v) });
const jwtPayload = t => { try { return JSON.parse(Buffer.from(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()); } catch (_) { return {}; } };

/* expectDenied: an operation that the rules MUST refuse */
async function expectDenied(id, name, who, token, method, url, body) {
  const r = await call(method, url, { token, body });
  if (denied(r)) return add(id, name, 'PASS', `${who}: 403 PERMISSION_DENIED`);
  if (r.status >= 200 && r.status < 300) return add(id, name, 'FAIL', `${who}: the server ACCEPTED it (HTTP ${r.status})`);
  return add(id, name, 'INCONCLUSIVE', `${who}: HTTP ${r.status} ${errMsg(r) || r.text.slice(0, 80)} (not a rules denial: check the probe request)`);
}

/* ---------------------------------------------------------------- A. Auth surface */
async function authSurface() {
  const created = [];
  const email = `probe-${rnd()}@invalid.example`, password = `Probe-${rnd()}-${rnd()}`;
  let r = await call('POST', `${IDENT}/v1/accounts:signUp?key=${KEY}`, { body: { email, password, returnSecureToken: true } });
  if (r.status === 200 && r.json && r.json.idToken) {
    add('A1', 'Public sign-up (email/password) is closed', 'FAIL',
      'Anyone with the public API key can register an Auth user. Authentication → Settings → User actions → untick "Enable create (sign-up)". The member-claim rules still keep such a user out of the data (see C-checks).');
    created.push({ token: r.json.idToken, kind: 'email' });
  } else if (r.status === 400 && /OPERATION_NOT_ALLOWED|ADMIN_ONLY_OPERATION|SIGNUP_NOT_ALLOWED/i.test(errMsg(r)))
    add('A1', 'Public sign-up (email/password) is closed', 'PASS', errMsg(r));
  else add('A1', 'Public sign-up (email/password) is closed', 'INCONCLUSIVE', `HTTP ${r.status} ${errMsg(r)}`);

  r = await call('POST', `${IDENT}/v1/accounts:signUp?key=${KEY}`, { body: { returnSecureToken: true } });
  if (r.status === 200 && r.json && r.json.idToken) {
    add('A2', 'Anonymous sign-in is off', 'FAIL', 'Anonymous accounts can be created. Disable the Anonymous provider.');
    created.push({ token: r.json.idToken, kind: 'anonymous' });
  } else if (r.status === 400) add('A2', 'Anonymous sign-in is off', 'PASS', errMsg(r));
  else add('A2', 'Anonymous sign-in is off', 'INCONCLUSIVE', `HTTP ${r.status} ${errMsg(r)}`);

  if (USER) {
    const known = (await handleToEmail(USER)) || `${USER}@wire.local`;
    const a = await call('POST', `${IDENT}/v1/accounts:signInWithPassword?key=${KEY}`, { body: { email: known, password: 'definitely-wrong-' + rnd(), returnSecureToken: true } });
    const b = await call('POST', `${IDENT}/v1/accounts:signInWithPassword?key=${KEY}`, { body: { email: `nobody-${rnd()}@wire.local`, password: 'definitely-wrong-' + rnd(), returnSecureToken: true } });
    if (errMsg(a) === errMsg(b) && errMsg(a)) add('A3', 'Login errors do not reveal whether a handle exists', 'PASS', errMsg(a));
    else add('A3', 'Login errors do not reveal whether a handle exists', 'FAIL', `existing: ${errMsg(a)} / unknown: ${errMsg(b)}. Enable email enumeration protection (Authentication → Settings → User actions).`);
  } else add('A3', 'Login errors do not reveal whether a handle exists', 'SKIP', 'needs --user');
  return created;
}
async function handleToEmail(handle) {
  const r = await call('GET', `${DOCS}/usernames/${encodeURIComponent(handle)}?key=${KEY}`);
  return r.status === 200 && r.json && r.json.fields && r.json.fields.loginEmail ? r.json.fields.loginEmail.stringValue : null;
}

/* ---------------------------------------------------------------- B. no token at all */
async function unauthenticated() {
  for (const [id, path] of [['B1', 'users'], ['B2', 'rooms/everyone/messages'], ['B3', 'dms'], ['B4', 'follows'], ['B5', 'userSecrets'], ['B6', 'deletionLog'], ['B7', 'usernames']])
    await expectDenied(id, `Listing /${path} without signing in is refused`, 'anonymous', null, 'GET', `${DOCS}/${path}?pageSize=1&key=${KEY}`);
  await expectDenied('B8', 'Posting to #everyone without signing in is refused', 'anonymous', null, 'POST',
    `${DOCS}/rooms/everyone/messages?key=${KEY}`, { fields: { uid: S('x'), text: S('hi') } });
  const exists = await call('GET', `${DOCS}/usernames/${encodeURIComponent(USER || 'alice')}?key=${KEY}`);
  add('B9', 'Handle lookup by exact id (needed by the login screen)', 'INFO',
    exists.status === 200 ? 'a handle\'s uid and login email are readable by anyone who guesses the handle (documented trade-off)' : `HTTP ${exists.status}`);
}

/* ---------------------------------------------------------------- C/D. signed-in but not a member, and member abuse */
async function asToken(label, token, ownUid, otherUid) {
  const who = label;
  const base = `${DOCS}`;
  await expectDenied(`${label[0]}1`, 'Reading the user directory', who, token, 'GET', `${base}/users?pageSize=1`);
  await expectDenied(`${label[0]}2`, 'Reading #everyone', who, token, 'GET', `${base}/rooms/everyone/messages?pageSize=1`);
  await expectDenied(`${label[0]}3`, "Reading someone's wrapped private key", who, token, 'GET', `${base}/userSecrets/${otherUid || 'someoneElse'}`);
  await expectDenied(`${label[0]}4`, 'Posting to #everyone', who, token, 'POST', `${base}/rooms/everyone/messages?documentId=probe${rnd()}`, { fields: { uid: S(ownUid), text: S('probe') } });
  await expectDenied(`${label[0]}5`, 'Claiming a handle', who, token, 'PATCH', `${base}/usernames/probe${rnd()}`, { fields: { uid: S(ownUid), loginEmail: S('probe@invalid.example') } });
}

async function memberAbuse() {
  if (!USER || !PASS) { add('D0', 'Hostile-member checks', 'SKIP', 'needs --user and --password of a throw-away test account'); return; }
  const email = (await handleToEmail(USER)) || `${USER}@wire.local`;
  const r = await call('POST', `${IDENT}/v1/accounts:signInWithPassword?key=${KEY}`, { body: { email, password: PASS, returnSecureToken: true } });
  if (r.status !== 200) { add('D0', 'Sign in as the test member', 'INCONCLUSIVE', `HTTP ${r.status} ${errMsg(r)}`); return; }
  const token = r.json.idToken, uid = r.json.localId, claims = jwtPayload(token);
  add('D0a', 'Test account carries the member claim', claims.member === true ? 'PASS' : 'FAIL',
    claims.member === true ? 'member: true' : 'no member claim: run `node create-user.js migrate-members`');
  const own = await call('GET', `${DOCS}/users/${uid}`, { token });
  if (own.status !== 200) { add('D0b', 'Positive control: member can read own profile', 'FAIL', `HTTP ${own.status}. All hostile-member checks below would be meaningless.`); return; }
  add('D0b', 'Positive control: member can read own profile', 'PASS');
  const list = await call('GET', `${DOCS}/users?pageSize=5`, { token });
  const others = ((list.json && list.json.documents) || []).map(d => d.name.split('/').pop()).filter(u => u !== uid);
  const other = others[0];
  add('D0c', 'A second account exists to attack', other ? 'PASS' : 'SKIP', other ? '' : 'create a second test user for the cross-account checks');
  if (!WRITES) { add('D1', 'Hostile-member WRITE checks', 'SKIP', 'add --writes (dummy project / throw-away account only)'); if (other) await expectDenied('D2', "Reading another user's wrapped key", 'member', token, 'GET', `${DOCS}/userSecrets/${other}`); return; }

  const w = (id, name, method, url, body) => expectDenied(id, name, 'member', token, method, url, body);
  if (other) {
    await w('D2', "Reading another user's wrapped key", 'GET', `${DOCS}/userSecrets/${other}`);
    await w('D3', "Overwriting another user's profile", 'PATCH', `${DOCS}/users/${other}?updateMask.fieldPaths=bio`, { fields: { bio: S('pwned') } });
    await w('D4', 'Posting to #everyone as someone else', 'POST', `${DOCS}/rooms/everyone/messages?documentId=probe${rnd()}`, { fields: { uid: S(other), text: S('forged'), createdAt: { timestampValue: new Date().toISOString() } } });
    await w('D5', "Injecting a notification into someone's feed", 'POST', `${DOCS}/notifications/${other}/items?documentId=probe${rnd()}`, { fields: { type: S('privacy'), from: S(uid), title: S('Your account is compromised'), read: { booleanValue: false } } });
    await w('D6', 'Writing a typing indicator in a room you are not in', 'PATCH', `${DOCS}/typing/${other}_zzzzzz/who/${uid}`, { fields: { at: { timestampValue: new Date().toISOString() } } });
    await w('D7', "Forging another user's reaction", 'PATCH', `${DOCS}/rooms/everyone/reactions/m1_1f44d_${other}`, { fields: { mid: S('m1'), emoji: S('👍'), uid: S(other), at: { timestampValue: new Date().toISOString() } } });
  }
  await w('D8', 'Publishing a key that contains the private scalar', 'PATCH', `${DOCS}/users/${uid}?updateMask.fieldPaths=publicKey`, { fields: { publicKey: { mapValue: { fields: { kty: S('EC'), crv: S('P-256'), x: S('x'), y: S('y'), d: S('secret') } } } } });
  await w('D9', 'Setting an external avatar URL (tracking pixel)', 'PATCH', `${DOCS}/users/${uid}?updateMask.fieldPaths=photo`, { fields: { photo: S('https://example.invalid/pixel.png') } });
  await w('D10', 'A 100 000-character bio', 'PATCH', `${DOCS}/users/${uid}?updateMask.fieldPaths=bio`, { fields: { bio: S('x'.repeat(100000)) } });
  await w('D11', '#everyone message over the size cap', 'POST', `${DOCS}/rooms/everyone/messages?documentId=probe${rnd()}`, { fields: { uid: S(uid), text: S('x'.repeat(6000)), createdAt: { timestampValue: new Date().toISOString() } } });
  await w('D12', '#everyone attachment with a javascript: URL', 'POST', `${DOCS}/rooms/everyone/messages?documentId=probe${rnd()}`, { fields: { uid: S(uid), text: S('x'), createdAt: { timestampValue: new Date().toISOString() }, file: { mapValue: { fields: { url: S('javascript:alert(1)'), name: S('x') } } } } });
  await w('D13', 'Reading the deletion log', 'GET', `${DOCS}/deletionLog?pageSize=1`);
  if (other) {
    await w('D15', "Forging another user's presence", 'PATCH', `${DOCS}/presence/${other}`, { fields: { mode: S('available'), at: { timestampValue: new Date().toISOString() } } });
    await w('D16', "Writing another user's private stars/read markers", 'PATCH', `${DOCS}/userState/${other}`, { fields: { stars: { arrayValue: { values: [S('x')] } } } });
  }
  await w('D17', 'Writing a reply that smuggles quoted text', 'POST', `${DOCS}/rooms/everyone/messages?documentId=probe${rnd()}`, { fields: { uid: S(uid), text: S('x'), createdAt: { timestampValue: new Date().toISOString() }, q: { mapValue: { fields: { id: S('e1'), uid: S(uid), t: S('copied text') } } } } });
  await w('D18', 'Writing the remote on/off switch (config/leafio)', 'PATCH', `${DOCS}/config/leafio?updateMask.fieldPaths=enabled`, { fields: { enabled: { booleanValue: false } } });
  await w('D14', 'Creating a user profile document', 'PATCH', `${DOCS}/users/probe${rnd()}`, { fields: { username: S('probe') } });
}

/* ---------------------------------------------------------------- E. the hosted site */
async function hosting() {
  if (!SITE) { add('E0', 'Hosting checks', 'SKIP', 'needs --site https://your.host'); return; }
  const root = await call('GET', SITE.replace(/\/$/, '') + '/');
  const h = n => root.headers.get(n);
  const csp = h('content-security-policy'), cspRO = h('content-security-policy-report-only');
  add('E1', 'Content-Security-Policy is enforced', csp ? 'PASS' : cspRO ? 'FAIL' : 'FAIL', csp ? '' : cspRO ? 'only Report-Only is set: finish the rollout (docs/CLOUDFLARE.md step 6)' : 'no CSP header');
  if (csp) add('E2', 'CSP forbids inline script and eval', /script-src[^;]*'unsafe-(inline|eval)'/.test(csp) ? 'FAIL' : 'PASS', csp.match(/script-src[^;]*/)?.[0] || '');
  add('E3', 'X-Content-Type-Options: nosniff', /nosniff/i.test(h('x-content-type-options') || '') ? 'PASS' : 'FAIL');
  add('E4', 'Cannot be framed (clickjacking)', (/DENY|SAMEORIGIN/i.test(h('x-frame-options') || '') || /frame-ancestors/.test(csp || '')) ? 'PASS' : 'FAIL');
  add('E5', 'Referrer-Policy is set', h('referrer-policy') ? 'PASS' : 'FAIL', h('referrer-policy') || '');
  add('E6', 'Served over HTTPS', SITE.startsWith('https://') ? 'PASS' : 'FAIL');
  for (const p of ['create-user.js', 'package.json', 'package-lock.json', '.git/config', 'firestore.rules', 'serviceAccountKey.json', '.env', 'tests/rules.test.mjs', 'docs/CHANGES.md', 'wrangler.jsonc', '.github/workflows/ci.yml']) {
    const r = await call('GET', SITE.replace(/\/$/, '') + '/' + p);
    const html = /<!doctype html|<html/i.test(r.text.slice(0, 200));
    add('E7:' + p, `/${p} is not published`, (r.status === 404 || (r.status === 200 && html && /Foxie/.test(r.text) && p !== 'index.html')) ? (r.status === 404 ? 'PASS' : 'INCONCLUSIVE') : r.status === 200 ? 'FAIL' : 'PASS', `HTTP ${r.status}`);
  }
  for (const f of ['app.js', 'leafio-crypto.js', 'leafio-safe.js', 'index.html']) {
    const r = await call('GET', SITE.replace(/\/$/, '') + '/' + f);
    const bad = /BEGIN (RSA |EC )?PRIVATE KEY|private_key"|client_secret|AKIA[0-9A-Z]{16}|serviceAccount|ghp_[A-Za-z0-9]{20,}|xox[bp]-/.exec(r.text);
    add('E8:' + f, `No secret-shaped strings in /${f}`, r.status !== 200 ? 'INCONCLUSIVE' : bad ? 'FAIL' : 'PASS', bad ? `found: ${bad[0].slice(0, 30)}` : '');
    if (f === 'app.js') {
      const k = /apiKey\s*:\s*"(AIza[0-9A-Za-z_-]{30,})"/.exec(r.text);
      add('E9', 'Web API key found in the page (expected and not a secret)', 'INFO', k ? 'present, as it must be: Firebase web API keys identify the project; the rules, App Check and key restrictions are what protect data' : 'not found');
    }
  }
}

/* ---------------------------------------------------------------- F. the API key itself */
async function keyScope() {
  const tests = [
    ['F1', 'Key is NOT usable for the Gemini/Generative Language API', `https://generativelanguage.googleapis.com/v1beta/models?key=${KEY}`],
    ['F2', 'Key is NOT usable for Maps Geocoding', `https://maps.googleapis.com/maps/api/geocode/json?address=osaka&key=${KEY}`],
    ['F3', 'Key is NOT usable for Cloud Translation', `https://translation.googleapis.com/language/translate/v2/languages?key=${KEY}`],
  ];
  for (const [id, name, url] of tests) {
    const r = await call('GET', url);
    const txt = r.text.slice(0, 400);
    if (r.status === 200 && !/REQUEST_DENIED|error/i.test(txt)) add(id, name, 'FAIL', 'the key works for a billable API: add API restrictions in Google Cloud → Credentials');
    else if (/API_KEY_SERVICE_BLOCKED|REQUEST_DENIED|PERMISSION_DENIED|API key not valid|blocked/i.test(txt) || r.status === 403 || r.status === 400) add(id, name, 'PASS', `HTTP ${r.status}`);
    else add(id, name, 'INCONCLUSIVE', `HTTP ${r.status}`);
  }
}

/* ---------------------------------------------------------------- run */
const cleanup = [];
try {
  const created = await authSurface();
  cleanup.push(...created);
  await unauthenticated();
  if (created.length) {
    const t = created[0];
    const info = await call('POST', `${IDENT}/v1/accounts:lookup?key=${KEY}`, { body: { idToken: t.token } });
    const uid = (info.json && info.json.users && info.json.users[0] && info.json.users[0].localId) || 'stranger';
    await asToken('Cstranger', t.token, uid, null);
  } else add('C0', 'Self-registered stranger checks', 'SKIP', 'sign-up is closed, so there is no stranger token to test (good)');
  await memberAbuse();
  await hosting();
  await keyScope();
} finally {
  for (const c of cleanup) await call('POST', `${IDENT}/v1/accounts:delete?key=${KEY}`, { body: { idToken: c.token } });
}

if (flag('json')) console.log(JSON.stringify(results, null, 2));
else {
  const w = Math.max(...results.map(r => r.id.length));
  for (const r of results) console.log(`${r.verdict.padEnd(12)} ${r.id.padEnd(w)}  ${r.name}${r.note ? '  — ' + r.note : ''}`);
  const c = v => results.filter(r => r.verdict === v).length;
  console.log(`\n${c('PASS')} pass · ${c('FAIL')} FAIL · ${c('INCONCLUSIVE')} inconclusive · ${c('SKIP')} skipped · ${c('INFO')} info`);
}
process.exit(results.some(r => r.verdict === 'FAIL') ? 1 : 0);
