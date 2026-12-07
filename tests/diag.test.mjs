// node --test tests/diag.test.mjs   (error codes, what a report may contain, sealing to the owner, and the reporter's rules)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SITES, CAUSES, AREAS, classify, safeDetail, scrubHost, parseBrowser, buildReport, readReport, groupReports, describe, createDiag, flagString, FLAG_ORDER, LIMITS, REPORT_MAX_JSON, APP_VERSION } from '../public/leafio-diag.js';
import { generateOwnerKey, parseOwnerSecret, sealToOwner, openSealed, validOwnerPub } from '../public/leafio-crypto.js';

const CODE_RE = /^LF-([A-Z]{2,4})-(\d{3})$/;
const FF_ANDROID = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0';

test('catalogue: every code is well formed, belongs to a known area, and is unique across causes and sites', () => {
  const seen = new Map();
  for (const [code] of Object.entries(CAUSES)) { assert.match(code, CODE_RE); assert.ok(CODE_RE.exec(code)[1] in AREAS, code); assert.ok(+CODE_RE.exec(code)[2] < 100, 'causes are 001-099: ' + code); assert.ok(!seen.has(code), 'duplicate ' + code); seen.set(code, 'cause'); }
  for (const [id, [code, title, hint]] of Object.entries(SITES)) {
    assert.match(code, CODE_RE, id); assert.ok(CODE_RE.exec(code)[1] in AREAS, id); assert.ok(+CODE_RE.exec(code)[2] >= 100, 'sites are 101+: ' + code);
    assert.ok(!seen.has(code), 'duplicate ' + code + ' (' + id + ')'); seen.set(code, 'site');
    assert.ok(title.length > 5 && hint.length > 5, id + ' needs a title and a hint');
  }
});

test('catalogue: every site id used in the page exists, and the sites left unused are exactly the known ones', () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const used = new Set([...src.matchAll(/D\.(?:err|p)\('([a-z.A-Z]+)'/g)].map(m => m[1]));
  for (const u of used) assert.ok(u in SITES, 'app.js uses an unknown site id: ' + u);
  const unused = Object.keys(SITES).filter(s => !used.has(s)).sort();
  assert.deepEqual(unused, ['key.unlock', 'msg.openRoom', 'sys.unknown'], 'a new unused code appeared: either use it or add it here on purpose');
  assert.ok(used.size >= 35, 'only ' + used.size + ' sites are instrumented');
});

test('catalogue: docs/ERROR_CODES.md is the generated list (run: node tools/gen-error-codes.mjs)', async () => {
  const { render } = await import('../tools/gen-error-codes.mjs');
  assert.equal(readFileSync(new URL('../docs/ERROR_CODES.md', import.meta.url), 'utf8'), render());
});

test('classify: Firebase and browser errors map to one cause code; the message is never kept', () => {
  const c = o => classify(o);
  assert.equal(c({ code: 'permission-denied' }), 'LF-DB-001'); assert.equal(c({ code: 'firestore/permission-denied' }), 'LF-DB-001');
  assert.equal(c({ code: 'resource-exhausted' }), 'LF-DB-004'); assert.equal(c({ code: 'unavailable' }), 'LF-NET-001');
  assert.equal(c({ code: 'auth/network-request-failed' }), 'LF-NET-002'); assert.equal(c({ code: 'auth/too-many-requests' }), 'LF-AUTH-002');
  assert.equal(c({ code: 'auth/invalid-credential' }), 'LF-AUTH-001'); assert.equal(c({ name: 'QuotaExceededError' }), 'LF-STO-002');
  assert.equal(c({ name: 'SecurityError' }), 'LF-STO-003'); assert.equal(c({ name: 'OperationError' }), 'LF-KEY-002');
  assert.equal(c(new TypeError('Failed to fetch')), 'LF-NET-003'); assert.equal(c(new Error('Web Crypto unavailable')), 'LF-KEY-001');
  assert.equal(c(new Error('something odd')), 'LF-SYS-001'); assert.equal(c(null), null);
  for (const v of Object.values({ ...CAUSES })) assert.ok(v[0]);
  for (const code of ['LF-DB-001', 'LF-NET-001', 'LF-KEY-002', 'LF-STO-001', 'LF-SYS-001']) assert.ok(code in CAUSES, code);
});

test('scrubbing: details come only from codes and error names; hosts lose paths, queries and extension ids', () => {
  assert.equal(safeDetail({ code: 'permission-denied' }), 'permission-denied');
  assert.equal(safeDetail({ name: 'QuotaExceededError' }), 'QuotaExceededError');
  assert.equal(safeDetail({ message: 'user alice@example.com sent "hello"' }), null);          // a message is never a detail
  assert.equal(safeDetail({ code: 'not ok: alice@example.com' }), null);
  assert.equal(safeDetail({ code: 'a'.repeat(60) }), null);
  assert.equal(scrubHost('moz-extension://3f2a-uuid-fingerprint/content.js'), 'extension');
  assert.equal(scrubHost('chrome-extension://abcdefghijklmnop/x.js'), 'extension');
  assert.equal(scrubHost('https://www.googleapis.com/identitytoolkit/v3?key=SECRET&user=alice'), 'www.googleapis.com');
  assert.equal(scrubHost('https://firestore.googleapis.com:443/google.firestore.v1.Firestore/Listen/channel?gsessionid=abc'), 'firestore.googleapis.com');
  assert.equal(scrubHost('inline'), 'inline'); assert.equal(scrubHost('eval'), 'eval'); assert.equal(scrubHost('data'), 'data');
  assert.equal(scrubHost('weird thing with spaces'), 'other'); assert.equal(scrubHost(''), null); assert.equal(scrubHost(undefined), null);
  assert.deepEqual(parseBrowser(FF_ANDROID), { b: 'firefox/133', o: 'android' });
  assert.deepEqual(parseBrowser('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0.0 Safari/537.36'), { b: 'chrome/130', o: 'windows' });
  assert.deepEqual(parseBrowser(''), { b: 'other', o: 'other' });
});

test('a report holds only the allowed fields, whatever the caller passes, and stays small', () => {
  const env = { b: 'firefox/133', o: 'android', f: '1110110' };
  const r = buildReport({ s: 'LF-MSG-102', e: 'LF-DB-001', d: 'permission-denied', n: 3, p: 0, text: 'my secret message', uid: 'uidAAAA', handle: 'alice', email: 'a@b.c', url: 'https://x/y' }, env);
  assert.deepEqual(Object.keys(r).sort(), ['b', 'd', 'e', 'f', 'n', 'o', 'p', 's', 'v']);
  assert.ok(!JSON.stringify(r).includes('secret') && !JSON.stringify(r).includes('alice') && !JSON.stringify(r).includes('uidAAAA'));
  assert.equal(r.v, APP_VERSION);
  const bad = buildReport({ s: 'not a code', e: 'also bad', d: 'has spaces and @', h: 'Bad Host!', n: 99999 }, env);
  assert.equal(bad.s, 'LF-SYS-199'); assert.ok(!('e' in bad) && !('d' in bad) && !('h' in bad)); assert.equal(bad.n, 999);
  assert.ok(JSON.stringify(buildReport({ s: 'LF-NET-101', d: 'script-src-elem', h: 'x'.repeat(80), n: 1 }, env)).length < REPORT_MAX_JSON);
  assert.equal(flagString({ idb: 1, subtle: 1, ls: 0 }), '1100000'); assert.equal(FLAG_ORDER.length, 7);
});

test('sealing: only the matching owner key opens a report; tampering and other keys fail; nothing readable is stored', async () => {
  const k = await generateOwnerKey();
  assert.match(k.secret, /^LFOK1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/); assert.ok(validOwnerPub(k.pub));
  const report = JSON.stringify({ s: 'LF-MSG-102', n: 1 });
  const env = await sealToOwner(k.pub, report);
  assert.deepEqual(Object.keys(env).sort(), ['ct', 'epk', 'iv', 'k']); assert.deepEqual(Object.keys(env.epk).sort(), ['x', 'y']);
  assert.ok(!JSON.stringify(env).includes('LF-MSG'));
  assert.equal(await openSealed(k.secret, env), report);
  assert.equal(await openSealed(parseOwnerSecret(k.secret), env), report);
  const other = await generateOwnerKey();
  assert.equal(await openSealed(other.secret, env), null);                                    // somebody else's key
  assert.equal(await openSealed(k.secret, { ...env, ct: env.ct.slice(0, -4) + 'AAAA' }), null);   // flipped ciphertext
  assert.equal(await openSealed(k.secret, { ...env, iv: 'AAAAAAAAAAAAAAAA' }), null);
  const e2 = await sealToOwner(k.pub, report); assert.notEqual(e2.ct, env.ct); assert.notEqual(e2.epk.x, env.epk.x);   // fresh key and nonce each time
  assert.equal(await openSealed(k.secret, { ...env, epk: e2.epk }), null);                    // another report's ephemeral key
  assert.equal(await openSealed('LFOK1.garbage', env), null); assert.equal(await openSealed(k.secret, null), null);
  await assert.rejects(() => sealToOwner({ kid: 'zz', x: 'a', y: 'b' }, 'x'));
  assert.equal(parseOwnerSecret(k.secret.replace('LFOK1', 'LFOK2')), null);
  assert.equal(parseOwnerSecret(k.secret + '.extra'), null);
});

test('the owner reader re-validates every field: a hostile member cannot put text or markup on the screen', () => {
  assert.equal(readReport(null), null); assert.equal(readReport([]), null); assert.equal(readReport({ s: '<img onerror=1>' }), null);
  const r = readReport({ s: 'LF-MSG-102', e: '<script>', d: 'x y', h: 'a b', n: -5, p: 7, v: '<b>', b: '<i>', o: 'x'.repeat(40), f: '2222222', extra: 'z' });
  assert.deepEqual(r, { s: 'LF-MSG-102', e: null, d: null, h: null, n: 1, p: 0, v: '?', b: 'other', o: 'other', f: null });
  const ok = readReport({ s: 'LF-NET-101', e: null, d: 'script-src-elem', h: 'extension', n: 2, p: 1, v: '1.7.0', b: 'firefox/133', o: 'android', f: '1110110' });
  assert.equal(ok.h, 'extension'); assert.equal(ok.b, 'firefox/133');
});

test('groupReports: same site and cause are grouped, most frequent first, with who was hit and which settings were missing', () => {
  const mk = (s, e, n, b, f, p = 0) => ({ at: 1000, r: readReport({ s, e, n, p, v: '1.7.0', b, o: 'android', f }) });
  const g = groupReports([mk('LF-MSG-102', 'LF-DB-001', 2, 'firefox/133', '1110110'), mk('LF-MSG-102', 'LF-DB-001', 1, 'firefox/132', '1010110', 1), mk('LF-STO-101', 'LF-STO-001', 9, 'firefox/133', '0110110')]);
  assert.equal(g.length, 2); assert.equal(g[0].s, 'LF-STO-101'); assert.equal(g[1].count, 3); assert.equal(g[1].reports, 2); assert.equal(g[1].pre, 1);
  assert.equal(g[1].who.size, 2); assert.equal(g[1].missing.get('subtle'), 1); assert.equal(g[0].missing.get('idb'), 1);
  assert.equal(describe('LF-DB-001').kind, 'cause'); assert.equal(describe('LF-MSG-102').kind, 'site'); assert.equal(describe('LF-ZZ-999').kind, 'unknown');
});

// ---- the reporter ----
async function rig(opts = {}) {
  const k = await generateOwnerKey(); const docs = []; let t = 1_000_000; const timers = [];
  const D = createDiag({
    ua: FF_ANDROID, now: () => t, setTimer: f => { timers.push(f); return timers.length; }, clearTimer: () => {}, flags: () => ({ idb: 1, subtle: 1, ls: 1, ss: 1, cookie: 1, secure: 1, framed: 0 }),
    seal: sealToOwner, send: async env => { if (opts.failSend) throw new Error('offline'); docs.push(env); }
  });
  return { D, k, docs, tick: ms => { t += ms; }, open: async () => Promise.all(docs.map(async d => JSON.parse(await openSealed(k.secret, d)))) };
}

test('reporter: nothing is sent until the person is signed in, the owner key is known, and reporting is known to be on', async () => {
  const { D, k, docs, open } = await rig();
  D.err('msg.send', { code: 'permission-denied' });
  assert.equal(await D.flush(), 0); D.setSignedIn(true); assert.equal(await D.flush(), 0); D.setKey(k.pub); assert.equal(await D.flush(), 0);   // the on/off setting is still unknown
  D.setEnabled(true); assert.equal(await D.flush(), 1); assert.equal(docs.length, 1);
  const [r] = await open(); assert.equal(r.s, 'LF-MSG-102'); assert.equal(r.e, 'LF-DB-001'); assert.equal(r.d, 'permission-denied'); assert.equal(r.p, 1);   // it happened before sign-in
});

test('reporter: switching reports off forgets everything that was waiting and sends nothing, ever, this session', async () => {
  const { D, k, docs } = await rig();
  D.setSignedIn(true); D.setKey(k.pub); D.err('msg.send', { code: 'unavailable' }); D.setEnabled(false);
  assert.equal(D.queued, 0); D.err('msg.send', { code: 'unavailable' }); assert.equal(await D.flush(), 0); assert.equal(docs.length, 0); assert.equal(D.sent.length, 0);
});

test('reporter: the same problem is counted, not repeated; after ten minutes it is sent again', async () => {
  const { D, k, docs, tick, open } = await rig();
  D.setSignedIn(true); D.setKey(k.pub); D.setEnabled(true);
  for (let i = 0; i < 5; i++) D.err('msg.react', { code: 'unavailable' });
  assert.equal(await D.flush(), 1); assert.equal((await open())[0].n, 5);
  D.err('msg.react', { code: 'unavailable' }); assert.equal(await D.flush(), 0); assert.equal(docs.length, 1);          // too soon
  tick(LIMITS.REPEAT_MS + 1); assert.equal(await D.flush(), 1); assert.equal(docs.length, 2);
});

test('reporter: the page cannot flood the database (distinct problems are capped) and a failing send is dropped, not retried or reported', async () => {
  const a = await rig(); a.D.setSignedIn(true); a.D.setKey(a.k.pub); a.D.setEnabled(true);
  for (let i = 0; i < 500; i++) a.D.err('msg.send', { code: 'x' + i });
  assert.ok(a.D.queued <= LIMITS.QUEUE); await a.D.flush(); assert.ok(a.docs.length <= LIMITS.KEYS);
  const b = await rig({ failSend: true }); b.D.setSignedIn(true); b.D.setKey(b.k.pub); b.D.setEnabled(true); b.D.err('msg.send', { code: 'unavailable' });
  assert.equal(await b.D.flush(), 0); assert.equal(b.D.queued, 0); assert.equal(b.D.dropped, 1);
});

test('reporter: before sign-in the codes are shown for the person to read out; signing out wipes everything in memory', async () => {
  const { D, k } = await rig();
  const shown = D.err('login.fail', { code: 'auth/network-request-failed' }); assert.equal(shown, 'LF-AUTH-101 / LF-NET-002'); assert.deepEqual(D.pending, ['LF-AUTH-101 / LF-NET-002']);
  D.err('login.fail', { code: 'auth/network-request-failed' }); assert.equal(D.pending.length, 1);
  D.setSignedIn(true); D.setKey(k.pub); D.wipe(); assert.equal(D.queued, 0); assert.deepEqual(D.pending, []); assert.equal(D.enabled, null);
});

test('reporter: no message text, handle, account id or e-mail can reach a report, even inside error messages', async () => {
  const { D, k, docs } = await rig();
  D.setSignedIn(true); D.setKey(k.pub); D.setEnabled(true);
  const e = new Error('failed for alice@example.com uid=uidSECRET123 sending "my private words"'); e.code = 'unavailable';
  D.err('msg.send', e); D.err('sys.error', e, { h: scrubHost('moz-extension://abc/x.js') }); await D.flush();
  assert.equal(docs.length, 2);
  const plain = JSON.stringify(D.sent.map(s => s.report)); for (const bad of ['alice', 'example', 'uidSECRET', 'private', 'words', 'abc']) assert.ok(!plain.includes(bad), bad);
  assert.ok(!JSON.stringify(docs).includes('LF-'));
});

test('reporter: the page never writes a report to the device (no browser storage in the diagnostics module)', () => {
  const src = readFileSync(new URL('../public/leafio-diag.js', import.meta.url), 'utf8');
  assert.ok(!/localStorage|sessionStorage|indexedDB\.open|document\.cookie|sendBeacon/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
});
