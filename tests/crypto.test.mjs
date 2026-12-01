// node --test tests/crypto.test.mjs      (Node >= 20, no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  b64, unb64, toHex, fromHex, canonPub, fingerprintJwk, formatFingerprint,
  wrapPrivateJwk, unwrapPrivateJwk, importPrivate, generateIdentity,
  deriveDmKeys, encryptDmV2, encryptDmV3, decryptDm, dmThreadId, WRAP_ITERS_DEFAULT
} from '../public/leafio-crypto.js';

const V = JSON.parse(readFileSync(new URL('../docs/interop-vectors.json', import.meta.url)));
const subtle = globalThis.crypto.subtle;
const ctx = { threadId: V.threadId, msgId: V.dm.v2Message.msgId, senderUid: V.uidA };

test('base64 helpers round-trip large buffers (L-16)', () => {
  const big = new Uint8Array(300000).map((_, i) => i % 251);
  assert.deepEqual(unb64(b64(big)), big);
});

test('canonPub rejects private material and wrong curves', () => {
  assert.throws(() => canonPub({ ...V.keyA.pub, d: 'x' }));
  assert.throws(() => canonPub({ ...V.keyA.pub, crv: 'P-384' }));
  assert.throws(() => canonPub(null));
  assert.deepEqual(Object.keys(canonPub({ ...V.keyA.pub, key_ops: [], ext: true })).sort(), ['crv', 'kty', 'x', 'y']);
});

test('fingerprints match vectors and differ between keys', async () => {
  assert.equal(await fingerprintJwk(V.keyA.pub), V.keyA.fingerprint);
  assert.equal(await fingerprintJwk(V.keyB.pub), V.keyB.fingerprint);
  assert.notEqual(V.keyA.fingerprint, V.keyB.fingerprint);
  assert.match(formatFingerprint(V.keyA.fingerprint), /^([0-9A-F]{4} ){7}[0-9A-F]{4}$/);
});

test('wrap v2: known answer, then unwrap', async () => {
  const w = V.wrapV2_A;
  const again = await wrapPrivateJwk(V.keyA.priv, V.password, w.uid, { iters: w.iters, salt: fromHex(w.saltHex), iv: fromHex(w.ivHex) });
  assert.deepEqual(again, w.wrapped);
  assert.deepEqual(await unwrapPrivateJwk(w.wrapped, V.password, w.uid), V.keyA.priv);
});

test('wrap v2 is bound to the uid and to the password', async () => {
  const w = V.wrapV2_A;
  await assert.rejects(unwrapPrivateJwk(w.wrapped, V.password, V.uidB));
  await assert.rejects(unwrapPrivateJwk(w.wrapped, V.password + 'x', w.uid));
});

test('wrap v1 (legacy) still unwraps', async () => {
  assert.deepEqual(await unwrapPrivateJwk(V.wrapV1_B.wrapped, V.password, V.uidB), V.keyB.priv);
});

test('wrap iteration count is bounded (CPU-exhaustion guard)', async () => {
  const bad = { ...V.wrapV2_A.wrapped, iters: 2_000_000_000 };
  await assert.rejects(unwrapPrivateJwk(bad, V.password, V.uidA), /iteration/);
  await assert.rejects(unwrapPrivateJwk({ ...bad, iters: 10 }, V.password, V.uidA), /iteration/);
  await assert.rejects(unwrapPrivateJwk({ ...bad, iters: '310000' }, V.password, V.uidA), /iteration/);
});

test('ECDH + HKDF keys match vectors from both sides', async () => {
  const privA = await importPrivate(V.keyA.priv), privB = await importPrivate(V.keyB.priv);
  const a = await deriveDmKeys(V.keyB.pub, privA, V.threadId, V.uidA, V.uidB, { exportRaw: true });
  const b = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA, { exportRaw: true });
  assert.equal(a.raw.ecdh, V.dm.ecdhSecretHex);
  assert.equal(a.raw.v1, V.dm.v1KeyHex);
  assert.equal(a.raw.v2, V.dm.v2KeyHex);
  assert.deepEqual(a.raw, b.raw);
  assert.notEqual(a.raw.v1, a.raw.v2);          // v2 really is a different, derived key
});

test('legacy v1 key equals the old deriveKey(ECDH -> AES-GCM) result', async () => {
  const privA = await importPrivate(V.keyA.priv);
  const pub = await subtle.importKey('jwk', canonPub(V.keyB.pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const legacy = await subtle.deriveKey({ name: 'ECDH', public: pub }, privA, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const keys = await deriveDmKeys(V.keyB.pub, privA, V.threadId, V.uidA, V.uidB);
  const iv = fromHex('000102030405060708090a0b');
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, legacy, new TextEncoder().encode('x'));
  assert.equal(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv }, keys.v1, ct)), 'x');
});

test('v1 message vector decrypts', async () => {
  const privB = await importPrivate(V.keyB.priv);
  const keys = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  assert.equal(await decryptDm(keys, V.dm.v1Message.row, ctx), V.dm.v1Message.plaintext);
});

test('v2 message: known answer, decrypt on the other side', async () => {
  const privA = await importPrivate(V.keyA.priv), privB = await importPrivate(V.keyB.priv);
  const ka = await deriveDmKeys(V.keyB.pub, privA, V.threadId, V.uidA, V.uidB);
  const kb = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  const m = V.dm.v2Message;
  const again = await encryptDmV2(ka, m.plaintext, ctx, fromHex(m.ivHex));
  assert.deepEqual(again, m.row);
  assert.equal(await decryptDm(kb, m.row, ctx), m.plaintext);
});

test('v2 detects replay into another thread, another message id, and re-attribution', async () => {
  const privB = await importPrivate(V.keyB.priv);
  const kb = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  const row = V.dm.v2Message.row;
  await assert.rejects(decryptDm(kb, row, { ...ctx, threadId: 'other_thread' }));
  await assert.rejects(decryptDm(kb, row, { ...ctx, msgId: 'msg-other' }));
  await assert.rejects(decryptDm(kb, row, { ...ctx, senderUid: V.uidB }));     // operator flips uid
});

test('tampering and malformed rows fail closed', async () => {
  const privB = await importPrivate(V.keyB.priv);
  const kb = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  const row = V.dm.v2Message.row;
  const ct = unb64(row.ct); ct[0] ^= 1;
  await assert.rejects(decryptDm(kb, { ...row, ct: b64(ct) }, ctx));
  await assert.rejects(decryptDm(kb, { ...row, iv: b64(new Uint8Array(8)) }, ctx));
  await assert.rejects(decryptDm(kb, { ...row, v: 3 }, ctx));
  await assert.rejects(decryptDm(kb, { ct: 5, iv: 6 }, ctx));
  // a v2 row cannot be downgraded into the AAD-less v1 path
  await assert.rejects(decryptDm(kb, { ct: row.ct, iv: row.iv }, ctx));
});

test('a different thread id yields a different v2 key', async () => {
  const privA = await importPrivate(V.keyA.priv);
  const a = await deriveDmKeys(V.keyB.pub, privA, V.threadId, V.uidA, V.uidB, { exportRaw: true });
  const b = await deriveDmKeys(V.keyB.pub, privA, 'someOtherThread', V.uidA, V.uidB, { exportRaw: true });
  assert.notEqual(a.raw.v2, b.raw.v2);
});

test('generateIdentity: public key is canonical, wrapped key opens, uid binding holds', async () => {
  const id = await generateIdentity('a different long passphrase', 'uid1', { iters: 100000 });
  assert.deepEqual(Object.keys(id.pubJwk).sort(), ['crv', 'kty', 'x', 'y']);
  const jwk = await unwrapPrivateJwk(id.wrapped, 'a different long passphrase', 'uid1');
  assert.ok(jwk.d);
  await assert.rejects(unwrapPrivateJwk(id.wrapped, 'a different long passphrase', 'uid2'));
  assert.equal(id.wrapped.v, 2);
  assert.equal(id.wrapped.iters, 100000);
});

test('thread ids are order independent', () => {
  assert.equal(dmThreadId('b', 'a'), dmThreadId('a', 'b'));
});

test('v3 (edited message): known answer, decrypt, and the revision is authenticated', async () => {
  const privA = await importPrivate(V.keyA.priv), privB = await importPrivate(V.keyB.priv);
  const ka = await deriveDmKeys(V.keyB.pub, privA, V.threadId, V.uidA, V.uidB);
  const kb = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  const m = V.dm.v3Message, c3 = { threadId: V.threadId, msgId: m.msgId, senderUid: V.uidA, rev: m.rev };
  assert.deepEqual(await encryptDmV3(ka, m.plaintext, c3, fromHex(m.ivHex)), m.row);
  assert.equal(await decryptDm(kb, m.row, c3), m.plaintext);
  await assert.rejects(decryptDm(kb, m.row, { ...c3, rev: 1 }));              // an older revision number does not verify
  await assert.rejects(decryptDm(kb, m.row, { ...c3, rev: 3 }));
  await assert.rejects(decryptDm(kb, m.row, { ...c3, rev: undefined }));
  await assert.rejects(decryptDm(kb, m.row, { ...c3, senderUid: V.uidB }));
  await assert.rejects(decryptDm(kb, m.row, { ...c3, msgId: 'other' }));
  await assert.rejects(decryptDm(kb, { ...m.row, v: 2 }, c3));                 // cannot be passed off as an unedited v2 message
  await assert.rejects(encryptDmV3(ka, 'x', { ...c3, rev: 0 }));
  await assert.rejects(encryptDmV3(ka, 'x', { ...c3, rev: 1.5 }));
});

test('the original v2 ciphertext still verifies as revision 0, an edit cannot replace it silently', async () => {
  const privB = await importPrivate(V.keyB.priv);
  const kb = await deriveDmKeys(V.keyA.pub, privB, V.threadId, V.uidB, V.uidA);
  const orig = V.dm.v2Message, ed = V.dm.v3Message;
  assert.equal(await decryptDm(kb, orig.row, { threadId: V.threadId, msgId: orig.msgId, senderUid: V.uidA }), orig.plaintext);
  assert.notEqual(orig.row.ct, ed.row.ct);
});
