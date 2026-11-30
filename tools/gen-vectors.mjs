// Generates docs/interop-vectors.json — deterministic known-answer vectors for ports (e.g. C#).
// The private keys below are TEST KEYS. They are public by design. Never use them for anything real.
//   node tools/gen-vectors.mjs
import { writeFileSync } from 'node:fs';
import {
  b64, unb64, toHex, fromHex, canonPub, fingerprintJwk, wrapPrivateJwk, importPrivate,
  deriveDmKeys, encryptDmV2, encryptDmV3, dmThreadId, WRAP_ITERS_DEFAULT
} from '../public/leafio-crypto.js';

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const PASSWORD = 'correct horse battery staple 12';
const uidA = 'testUidAlice00000000000000001';
const uidB = 'testUidBob0000000000000000002';

async function newKey() {
  const kp = await subtle.generateKey(ECDH, true, ['deriveKey', 'deriveBits']);
  const priv = await subtle.exportKey('jwk', kp.privateKey);
  delete priv.key_ops; delete priv.ext;
  const pub = canonPub(await subtle.exportKey('jwk', kp.publicKey));
  return { priv, pub };
}
const A = await newKey(), B = await newKey();

// legacy v1 wrap, reproduced independently of the library (310000 iters, no AAD)
async function wrapV1(privJwk, password, salt, iv) {
  const base = await subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(privJwk)));
  return { ct: b64(ct), iv: b64(iv), salt: b64(salt), v: 1 };
}

const saltA = fromHex('000102030405060708090a0b0c0d0e0f'), ivA = fromHex('a0a1a2a3a4a5a6a7a8a9aaab');
const saltB = fromHex('101112131415161718191a1b1c1d1e1f'), ivB = fromHex('b0b1b2b3b4b5b6b7b8b9babb');
const wrappedA_v2 = await wrapPrivateJwk(A.priv, PASSWORD, uidA, { iters: WRAP_ITERS_DEFAULT, salt: saltA, iv: ivA });
const wrappedB_v1 = await wrapV1(B.priv, PASSWORD, saltB, ivB);

const threadId = dmThreadId(uidA, uidB);
const privA = await importPrivate(A.priv);
const keys = await deriveDmKeys(B.pub, privA, threadId, uidA, uidB, { exportRaw: true });

const iv1 = fromHex('c0c1c2c3c4c5c6c7c8c9cacb'), iv2 = fromHex('d0d1d2d3d4d5d6d7d8d9dadb');
const v1Plain = JSON.stringify({ b: 'hello from v1', r: null });
const v1ct = await subtle.encrypt({ name: 'AES-GCM', iv: iv1 }, keys.v1, te.encode(v1Plain));

const v2Plain = JSON.stringify({ b: 'héllo 🌿 v2 — “quotes”', r: [{ t: 'héllo ', b: 1 }, { t: '🌿', c: '#22aa66' }], f: { url: 'https://wormhole.app/abc#key', name: 'x.zip', size: '1 MB', expiresAt: 1800000000000, uses: 1 } });
const msgId = 'msg00000000000000001';
const v2 = await encryptDmV2(keys, v2Plain, { threadId, msgId, senderUid: uidA }, iv2);

const iv3 = fromHex('e0e1e2e3e4e5e6e7e8e9eaeb');
const v3Plain = JSON.stringify({ b: 'edited ✎ text', r: null, f: null });
const v3 = await encryptDmV3(keys, v3Plain, { threadId, msgId, senderUid: uidA, rev: 2 }, iv3);

const out = {
  _warning: 'TEST VECTORS. The private keys are public. Never use them for real accounts.',
  _format: 'See docs/PROTOCOL.md. base64 = standard (with padding); JWK coordinates are base64url; hex is lowercase.',
  password: PASSWORD, uidA, uidB, threadId,
  keyA: { priv: A.priv, pub: A.pub, fingerprint: await fingerprintJwk(A.pub) },
  keyB: { priv: B.priv, pub: B.pub, fingerprint: await fingerprintJwk(B.pub) },
  wrapV2_A: { uid: uidA, saltHex: toHex(saltA), ivHex: toHex(ivA), iters: WRAP_ITERS_DEFAULT, wrapped: wrappedA_v2 },
  wrapV1_B: { uid: uidB, saltHex: toHex(saltB), ivHex: toHex(ivB), wrapped: wrappedB_v1 },
  dm: {
    ecdhSecretHex: keys.raw.ecdh, v1KeyHex: keys.raw.v1, v2KeyHex: keys.raw.v2,
    hkdf: { hash: 'SHA-256', saltUtf8: 'leafio-dm-v2/salt|' + threadId, infoUtf8: `leafio-dm-v2/key|${[uidA, uidB].sort().join('|')}` },
    v1Message: { ivHex: toHex(iv1), plaintext: v1Plain, row: { ct: b64(v1ct), iv: b64(iv1) } },
    v3Message: { ivHex: toHex(iv3), msgId, senderUid: uidA, rev: 2, aadUtf8: `leafio-dm-v3|${threadId}|${msgId}|${uidA}|2`, plaintext: v3Plain, row: { ct: v3.ct, iv: v3.iv, v: 3, rev: 2 } },
    v2Message: { ivHex: toHex(iv2), msgId, senderUid: uidA, aadUtf8: `leafio-dm-v2|${threadId}|${msgId}|${uidA}`, plaintext: v2Plain, row: { ct: v2.ct, iv: v2.iv, v: 2 } }
  }
};
writeFileSync(new URL('../docs/interop-vectors.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log('wrote docs/interop-vectors.json');
