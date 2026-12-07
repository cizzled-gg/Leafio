/* Leafio crypto — pure WebCrypto, no DOM. Runs in browsers and Node >= 20.
   Wire formats are specified in docs/PROTOCOL.md and pinned by
   docs/interop-vectors.json (checked by tests/crypto.test.mjs).

   Summary
   - Identity:  ECDH P-256. Public JWK is canonical {kty,crv,x,y}; it never contains "d".
   - Wrap:      PBKDF2-HMAC-SHA256 -> AES-256-GCM. v2 carries `iters` and binds the uid as AAD.
                v1 (legacy) = 310000 iterations, no AAD. Still readable.
   - DM keys:   v1 (legacy) AES key = raw ECDH secret.
                v2 AES key = HKDF-SHA256(ECDH secret, salt=thread, info=both uids).
   - DM msgs:   v2 = AES-256-GCM, 96-bit random IV, AAD = thread | message id | sender uid.
   - Fingerprint: SHA-256 over a fixed string built from the public JWK (key pinning / TOFU). */

const te = new TextEncoder();
const td = new TextDecoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

export const WRAP_ITERS_DEFAULT = 310000;
export const WRAP_ITERS_MIN = 100000;
export const WRAP_ITERS_MAX = 5000000;      // refuse absurd values (CPU-exhaustion guard)
export const DM_V2 = 2;
export const DM_V3 = 3;          // an EDITED message: same key as v2, AAD additionally binds the revision number

const subtle = () => {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new Error('Web Crypto unavailable');
  return s;
};
const rnd = n => globalThis.crypto.getRandomValues(new Uint8Array(n));

/* ---------- encoding ---------- */
export function b64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s) {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const fromHex = h => Uint8Array.from(h.match(/../g) || [], x => parseInt(x, 16));

/* ---------- public key helpers ---------- */
export function canonPub(jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string')
    throw new Error('bad public key');
  if ('d' in jwk) throw new Error('public key contains a private component');
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}
export async function fingerprintJwk(pubJwk) {
  const c = canonPub(pubJwk);
  const h = await subtle().digest('SHA-256', te.encode(`leafio-key-v1|P-256|${c.x}|${c.y}`));
  return toHex(h);
}
/** "A1B2 C3D4 …" — first 32 hex chars (128 bits) in 8 groups, or all 64 when full=true */
export function formatFingerprint(hex, full = false) {
  const h = (full ? hex : hex.slice(0, 32)).toUpperCase();
  return (h.match(/.{1,4}/g) || []).join(' ');
}

/* ---------- password wrapping of the private key ---------- */
async function wrapKeyFrom(password, salt, iters) {
  const base = await subtle().importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', salt, iterations: iters, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const wrapAad = uid => te.encode('leafio-wrap-v2|' + uid);

export async function wrapPrivateJwk(privJwk, password, uid, opt = {}) {
  const iters = opt.iters || WRAP_ITERS_DEFAULT;
  if (iters < WRAP_ITERS_MIN || iters > WRAP_ITERS_MAX) throw new Error('bad iteration count');
  const salt = opt.salt || rnd(16);
  const iv = opt.iv || rnd(12);
  const key = await wrapKeyFrom(password, salt, iters);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: wrapAad(uid) }, key, te.encode(JSON.stringify(privJwk)));
  return { ct: b64(ct), iv: b64(iv), salt: b64(salt), iters, v: 2 };
}

/** Returns the private JWK (object). Throws on wrong password / tampering. */
export async function unwrapPrivateJwk(wrapped, password, uid) {
  if (!wrapped || typeof wrapped.ct !== 'string' || typeof wrapped.iv !== 'string' || typeof wrapped.salt !== 'string')
    throw new Error('bad wrapped key');
  const v = wrapped.v || 1;
  let iters = WRAP_ITERS_DEFAULT, aad;
  if (v >= 2) {
    iters = wrapped.iters;
    if (!Number.isInteger(iters) || iters < WRAP_ITERS_MIN || iters > WRAP_ITERS_MAX) throw new Error('bad iteration count');
    aad = wrapAad(uid);
  }
  const key = await wrapKeyFrom(password, unb64(wrapped.salt), iters);
  const alg = aad ? { name: 'AES-GCM', iv: unb64(wrapped.iv), additionalData: aad } : { name: 'AES-GCM', iv: unb64(wrapped.iv) };
  const plain = await subtle().decrypt(alg, key, unb64(wrapped.ct));
  return JSON.parse(td.decode(plain));
}

/** Non-extractable in-memory / IndexedDB-storable private key. */
export const importPrivate = jwk =>
  subtle().importKey('jwk', jwk, ECDH, false, ['deriveKey', 'deriveBits']);

export async function generateIdentity(password, uid, opt = {}) {
  const kp = await subtle().generateKey(ECDH, true, ['deriveKey', 'deriveBits']);
  const pubJwk = canonPub(await subtle().exportKey('jwk', kp.publicKey));
  const privJwk = await subtle().exportKey('jwk', kp.privateKey);
  const wrapped = await wrapPrivateJwk(privJwk, password, uid, opt);
  const priv = await importPrivate(privJwk);
  return { pubJwk, wrapped, priv };
}

/* ---------- pairwise DM keys ---------- */
export const dmThreadId = (a, b) => [a, b].sort().join('_');

/** Returns { v1, v2 } AES-GCM CryptoKeys. With exportRaw:true also { raw:{ ecdh, v1, v2 } } hex (tests only). */
export async function deriveDmKeys(peerPubJwk, myPriv, threadId, uidA, uidB, opt = {}) {
  const exportRaw = !!opt.exportRaw;
  const pub = await subtle().importKey('jwk', canonPub(peerPubJwk), ECDH, false, []);
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, myPriv, 256);

  // v1 (legacy): the raw ECDH secret IS the AES key (what deriveKey(ECDH -> AES-GCM) produced)
  const v1 = await subtle().importKey('raw', bits, { name: 'AES-GCM' }, exportRaw, ['encrypt', 'decrypt']);

  // v2: HKDF-SHA256, salt bound to the thread, info bound to both uids (order-independent)
  const [lo, hi] = [uidA, uidB].sort();
  const hk = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const v2 = await subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: te.encode('leafio-dm-v2/salt|' + threadId), info: te.encode(`leafio-dm-v2/key|${lo}|${hi}`) },
    hk, { name: 'AES-GCM', length: 256 }, exportRaw, ['encrypt', 'decrypt']);

  const out = { v1, v2 };
  if (exportRaw) out.raw = {
    ecdh: toHex(bits),
    v1: toHex(await subtle().exportKey('raw', v1)),
    v2: toHex(await subtle().exportKey('raw', v2))
  };
  return out;
}

export const dmAad = (threadId, msgId, senderUid) =>
  te.encode(`leafio-dm-v2|${threadId}|${msgId}|${senderUid}`);

/** plaintext: string (JSON of the {b,r,f} envelope). iv is injectable for known-answer tests only. */
export async function encryptDmV2(keys, plaintext, ctx, iv) {
  iv = iv || rnd(12);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: dmAad(ctx.threadId, ctx.msgId, ctx.senderUid) },
    keys.v2, te.encode(plaintext));
  return { ct: b64(ct), iv: b64(iv), v: DM_V2 };
}

export const dmAadV3 = (threadId, msgId, senderUid, rev) =>
  te.encode(`leafio-dm-v3|${threadId}|${msgId}|${senderUid}|${rev}`);

/** An edit: re-encrypts under the v2 key with a revision number bound into the AAD. The revision must be an integer >= 1
    and the database requires it to be exactly old + 1, so an older ciphertext cannot be passed off as the newer revision. */
export async function encryptDmV3(keys, plaintext, ctx, iv) {
  if (!Number.isInteger(ctx.rev) || ctx.rev < 1) throw new Error('bad revision');
  iv = iv || rnd(12);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: dmAadV3(ctx.threadId, ctx.msgId, ctx.senderUid, ctx.rev) },
    keys.v2, te.encode(plaintext));
  return { ct: b64(ct), iv: b64(iv), v: DM_V3, rev: ctx.rev };
}

/** Handles v1 (no `v`), v2 and v3 (edited) rows. Throws if the ciphertext was altered, moved, or re-attributed (v2). */
export async function decryptDm(keys, row, ctx) {
  const v = row.v || 1;
  if (typeof row.ct !== 'string' || typeof row.iv !== 'string') throw new Error('bad message');
  const iv = unb64(row.iv);
  if (iv.length !== 12) throw new Error('bad iv');
  let alg, key;
  if (v === 1) { key = keys.v1; alg = { name: 'AES-GCM', iv }; }
  else if (v === 2) { key = keys.v2; alg = { name: 'AES-GCM', iv, additionalData: dmAad(ctx.threadId, ctx.msgId, ctx.senderUid) }; }
  else if (v === 3) {
    if (!Number.isInteger(ctx.rev) || ctx.rev < 1) throw new Error('missing revision');
    key = keys.v2; alg = { name: 'AES-GCM', iv, additionalData: dmAadV3(ctx.threadId, ctx.msgId, ctx.senderUid, ctx.rev) };
  }
  else throw new Error('unsupported version');
  const pt = await subtle().decrypt(alg, key, unb64(row.ct));
  return td.decode(pt);
}

/* ---------- owner-sealed diagnostics (v1.7.0) ----------
   An error report is encrypted IN THE USER'S BROWSER to the owner's public key, so nothing readable is ever stored and nobody but the owner's private key can open it.
   Sealed box: ephemeral ECDH P-256 -> HKDF-SHA256 (salt = key id, info = "leafio-diag-v1") -> AES-256-GCM, AAD = "leafio-diag-v1|<key id>".
   The owner's private key is ONE string kept in a password manager: "LFOK1.<kid>.<d>.<x>.<y>" (base64url parts). It is never stored by the page.
   A one-time key is just a fresh pair: `create-user.js diag-keygen` publishes a new public key (config/diagKey); reports sealed to an old key stay
   readable only to whoever still holds that old private string, so forgetting it makes them permanently unreadable. */
export const b64u = buf => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => { s = String(s); return unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); };
const B64U43 = /^[A-Za-z0-9_-]{43}$/, KID = /^[0-9a-f]{8}$/;
const diagAad = kid => te.encode('leafio-diag-v1|' + kid);
const diagHkdf = async (bits, kid) => {
  const hk = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode(kid), info: te.encode('leafio-diag-v1') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};
export function validOwnerPub(p) { return !!p && typeof p === 'object' && KID.test(p.kid) && B64U43.test(p.x) && B64U43.test(p.y); }

export async function generateOwnerKey() {
  const kp = await subtle().generateKey(ECDH, true, ['deriveBits']);
  const j = await subtle().exportKey('jwk', kp.privateKey);
  const kid = toHex(await subtle().digest('SHA-256', te.encode(j.x + '.' + j.y))).slice(0, 8);
  return { kid, pub: { kid, x: j.x, y: j.y }, secret: ['LFOK1', kid, j.d, j.x, j.y].join('.') };
}
export function parseOwnerSecret(s) {
  const p = String(s || '').trim().split('.');
  if (p.length !== 5 || p[0] !== 'LFOK1' || !KID.test(p[1]) || !p.slice(2).every(x => B64U43.test(x))) return null;
  return { kid: p[1], d: p[2], x: p[3], y: p[4] };
}

/* seal: plaintext string -> { k, epk:{x,y}, iv, ct } (all strings; this is the whole stored document apart from the server time and format number) */
export async function sealToOwner(pub, plaintext) {
  if (!validOwnerPub(pub)) throw new Error('bad owner public key');
  const eph = await subtle().generateKey(ECDH, true, ['deriveBits']);
  const ej = await subtle().exportKey('jwk', eph.publicKey);
  const op = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y, ext: true }, ECDH, false, []);
  const key = await diagHkdf(await subtle().deriveBits({ name: 'ECDH', public: op }, eph.privateKey, 256), pub.kid);
  const iv = rnd(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: diagAad(pub.kid) }, key, te.encode(String(plaintext)));
  return { k: pub.kid, epk: { x: ej.x, y: ej.y }, iv: b64(iv), ct: b64(ct) };
}
/* open: owner's secret string + stored document -> plaintext, or null when it is not for this key or was tampered with */
export async function openSealed(secret, env) {
  try {
    const o = typeof secret === 'string' ? parseOwnerSecret(secret) : secret;
    if (!o || !env || env.k !== o.kid || !env.epk || !B64U43.test(env.epk.x) || !B64U43.test(env.epk.y)) return null;
    const priv = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x: o.x, y: o.y, d: o.d, ext: true }, ECDH, false, ['deriveBits']);
    const ep = await subtle().importKey('jwk', { kty: 'EC', crv: 'P-256', x: env.epk.x, y: env.epk.y, ext: true }, ECDH, false, []);
    const key = await diagHkdf(await subtle().deriveBits({ name: 'ECDH', public: ep }, priv, 256), o.kid);
    return td.decode(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: diagAad(o.kid) }, key, unb64(env.ct)));
  } catch (_) { return null; }
}
