// Firestore rules tests.   npm install && npm run test:rules      (needs Java + firebase-tools)
// Every case is paired: the shape that must work, and the abuse that must not.
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, deleteField, Timestamp, writeBatch
} from 'firebase/firestore';

let env;
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const A = 'uidA', B = 'uidB', C = 'uidC', M = 'uidM';
const ctxOf = (uid) => env.authenticatedContext(uid, { email: uid.replace('uid', '').toLowerCase() + '@wire.local', member: true }).firestore();
// a stranger who registered through the public sign-up API: valid uid, NO member claim
const stranger = () => env.authenticatedContext('uidX', { email: 'x@evil.test' }).firestore();
const asA = () => ctxOf(A), asB = () => ctxOf(B), asM = () => ctxOf(M);
const asMod = () => env.authenticatedContext(B, { email: 'b@wire.local', member: true, mod: true }).firestore();
const pub = { kty: 'EC', crv: 'P-256', x: 'xxxxxxxx', y: 'yyyyyyyy' };
const ct = n => 'A'.repeat(n);
const msg = (o = {}) => ({ uid: A, createdAt: serverTimestamp(), ct: 'QUJD', iv: 'AAAAAAAAAAAAAAAA', v: 2, ...o });
const wrapped = { ct: 'QUJD', iv: 'AAAAAAAAAAAAAAAA', salt: 'AAAAAAAAAAAAAAAAAAAAAA==', iters: 310000, v: 2 };

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-leafio', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host, port: Number(port) } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for (const [uid, h] of [[A, 'alice'], [B, 'bob'], [C, 'carol'], [M, 'mallory']]) {
      await setDoc(doc(db, 'users', uid), { username: h, displayName: null, bio: '', status: '', photo: null, nameFont: 'Inter', nameColor: '#E8E6E1', gameLinks: [], publicKey: pub });
      await setDoc(doc(db, 'usernames', h), { uid, loginEmail: h + '@wire.local' });
    }
    for (const [x, y] of [[A, B], [B, A], [A, C], [C, A]]) await setDoc(doc(db, 'follows', x + '_' + y), { from: x, to: y });
    await setDoc(doc(db, 'followRequests', A + '_' + B), { from: A, to: B });
    await setDoc(doc(db, 'dms', A + '_' + B), { participants: [A, B] });
    await setDoc(doc(db, 'dms', A + '_' + B, 'messages', 'm1'), { uid: A, createdAt: Timestamp.now(), ct: 'QUJD', iv: 'AAAAAAAAAAAAAAAA', v: 2 });
    await setDoc(doc(db, 'rooms', 'everyone', 'messages', 'e1'), { uid: A, createdAt: Timestamp.now(), text: 'hi' });
    await setDoc(doc(db, 'userSecrets', A), { wrapped, updatedAt: Timestamp.now() });
  });
});

test('usernames: exact get is public, listing is not, claims are bound to the caller', async () => {
  const anon = env.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(anon, 'usernames', 'alice')));
  await assertFails(getDocs(collection(anon, 'usernames')));
  await assertSucceeds(setDoc(doc(asA(), 'usernames', 'alice2'), { uid: A, loginEmail: 'a@wire.local' }));
  await assertFails(setDoc(doc(asA(), 'usernames', 'alice3'), { uid: A, loginEmail: 'someone-else@evil.test' }));  // arbitrary login email
  await assertFails(setDoc(doc(asM(), 'usernames', 'alice4'), { uid: A, loginEmail: 'm@wire.local' }));            // someone else's uid
  await assertFails(setDoc(doc(asA(), 'usernames', 'Bad Handle!'), { uid: A, loginEmail: 'a@wire.local' }));
  await assertFails(setDoc(doc(asA(), 'usernames', 'x'), { uid: A, loginEmail: 'a@wire.local' }));
  await assertFails(setDoc(doc(asA(), 'usernames', 'bob'), { uid: A, loginEmail: 'a@wire.local' }));               // already claimed by bob (update by non-owner)
});

test('users: own profile only, validated fields', async () => {
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { bio: 'hello', status: 'busy', nameColor: '#aabbcc' }));
  await assertFails(updateDoc(doc(asM(), 'users', A), { bio: 'pwned' }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { nameColor: 'red;background:url(//x)' }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { bio: 'x'.repeat(601) }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { photo: 'https://evil.example/pixel.png' }));              // tracking pixel
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { publicKey: { ...pub, d: 'secret' } }));                   // private scalar must never be published
  await assertFails(updateDoc(doc(asA(), 'users', A), { publicKey: { ...pub, crv: 'P-384' } }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { publicKey: pub, keyCreatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { wrappedPrivateKey: wrapped }));                           // may only ever be removed
  await assertFails(updateDoc(doc(asA(), 'users', A), { lastSeen: serverTimestamp(), online: true }));          // presence moved to /presence
  await assertFails(updateDoc(doc(asA(), 'users', A), { admin: true }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { mood: '😄', skill: 'chess', hobby: 'pottery' }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { mood: null }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { mood: '💀' }));                                           // five moods only
  await assertFails(updateDoc(doc(asA(), 'users', A), { skill: 'x'.repeat(41) }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { hobby: 'y'.repeat(41) }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'forest', accent: '#aabbcc' } }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'plum', accent: null } }));
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { theme: null }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'evil', accent: null } }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'forest', accent: 'red;background:url(//x)' } }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'forest', accent: '#AABBCC' } }));        // lower-case hex only (the page lower-cases it)
  await assertFails(updateDoc(doc(asA(), 'users', A), { theme: { preset: 'forest', accent: null, css: 'x' } }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { theme: 'forest' }));
});

test('users: handle changes must be backed by a usernames claim in the same batch', async () => {
  await assertFails(updateDoc(doc(asA(), 'users', A), { username: 'newhandle' }));
  const db = asA(); const b = writeBatch(db);
  b.set(doc(db, 'usernames', 'newhandle'), { uid: A, loginEmail: 'a@wire.local' });
  b.delete(doc(db, 'usernames', 'alice'));
  b.update(doc(db, 'users', A), { username: 'newhandle' });
  await assertSucceeds(b.commit());
});

test('users: the legacy wrapped key can be removed from the profile by its owner', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await updateDoc(doc(ctx.firestore(), 'users', B), { wrappedPrivateKey: wrapped }); });
  await assertSucceeds(updateDoc(doc(asB(), 'users', B), { wrappedPrivateKey: deleteField() }));
});

test('userSecrets: owner only, shaped', async () => {
  await assertSucceeds(getDoc(doc(asA(), 'userSecrets', A)));
  await assertFails(getDoc(doc(asM(), 'userSecrets', A)));
  await assertFails(getDoc(doc(asB(), 'userSecrets', A)));
  await assertSucceeds(setDoc(doc(asB(), 'userSecrets', B), { wrapped, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(asB(), 'userSecrets', B), { wrapped, updatedAt: serverTimestamp(), extra: 1 }));
  await assertFails(setDoc(doc(asB(), 'userSecrets', B), { wrapped: { ...wrapped, d: 'x' }, updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(asA(), 'userSecrets', A)));
});

test('follows: only the two people see an edge; only the target creates it, and only after a request', async () => {
  await assertSucceeds(getDoc(doc(asB(), 'follows', A + '_' + B)));
  await assertFails(getDoc(doc(asM(), 'follows', A + '_' + B)));
  await assertSucceeds(setDoc(doc(asA(), 'followRequests', A + '_' + M), { from: A, to: M, createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(asA(), 'follows', A + '_' + M), { from: A, to: M, createdAt: serverTimestamp() }));  // cannot force a follow
  await assertSucceeds(setDoc(doc(asM(), 'follows', A + '_' + M), { from: A, to: M, createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(asM(), 'follows', C + '_' + M), { from: C, to: M, createdAt: serverTimestamp() }));  // no request exists
});

test('dms: thread creation needs mutual follows and canonical order', async () => {
  await assertSucceeds(setDoc(doc(asA(), 'dms', A + '_' + C), { participants: [A, C] }));
  await assertFails(setDoc(doc(asC(), 'dms', C + '_' + A), { participants: [C, A] }));                           // not canonical
  await assertFails(setDoc(doc(asA(), 'dms', A + '_' + M), { participants: [A, M] }));                           // not mutual
  await assertFails(setDoc(doc(asM(), 'dms', A + '_' + B), { participants: [A, B] }));                           // not a participant (and exists)
  await assertFails(getDoc(doc(asM(), 'dms', A + '_' + B)));
});
const asC = () => ctxOf(C);

test('dms: thread metadata cannot be spoofed', async () => {
  await assertFails(updateDoc(doc(asA(), 'dms', A + '_' + B), { lastSender: B }));
  await assertFails(updateDoc(doc(asA(), 'dms', A + '_' + B), { lastMessageAt: Timestamp.now() }));
  await assertFails(updateDoc(doc(asA(), 'dms', A + '_' + B), { participants: [A, M] }));
  await assertSucceeds(updateDoc(doc(asA(), 'dms', A + '_' + B), { lastSender: A, lastMessageAt: serverTimestamp() }));
});

test('dm messages: ciphertext only, bounded, authored by the caller, mutual follow re-checked', async () => {
  const col = db => collection(db, 'dms', A + '_' + B, 'messages');
  await assertSucceeds(setDoc(doc(col(asA()), 'new1'), msg()));
  await assertSucceeds(setDoc(doc(col(asB()), 'new2'), msg({ uid: B })));
  await assertFails(setDoc(doc(col(asA()), 'p1'), { uid: A, createdAt: serverTimestamp(), text: 'plaintext!' }));         // plaintext
  await assertFails(setDoc(doc(col(asA()), 'p2'), msg({ text: 'also plaintext' })));
  await assertFails(setDoc(doc(col(asA()), 'p3'), msg({ v: 1 })));                                                       // only v2 may be written
  const noV = msg(); delete noV.v;
  await assertFails(setDoc(doc(col(asA()), 'p4'), noV));
  await assertFails(setDoc(doc(col(asA()), 'p5'), msg({ file: { url: 'https://wormhole.app/x' } })));                     // attachment must be inside the ciphertext
  await assertFails(setDoc(doc(col(asA()), 'p6'), msg({ ct: ct(24001) })));
  await assertSucceeds(setDoc(doc(col(asA()), 'p7'), msg({ ct: ct(24000) })));
  await assertFails(setDoc(doc(col(asA()), 'p8'), msg({ iv: 'AAAA' })));
  await assertFails(setDoc(doc(col(asA()), 'p9'), msg({ uid: B })));                                                     // forged sender
  await assertFails(setDoc(doc(col(asA()), 'p10'), msg({ createdAt: Timestamp.now() })));                                // client clock
  await assertFails(setDoc(doc(col(asM()), 'p11'), msg({ uid: M })));                                                    // not a participant
  await assertFails(getDocs(col(asM())));
  await assertSucceeds(getDocs(col(asB())));
});

test('dm messages: unfollowing closes the conversation immediately', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await deleteDoc(doc(ctx.firestore(), 'follows', B + '_' + A)); });
  await assertFails(setDoc(doc(collection(asA(), 'dms', A + '_' + B, 'messages'), 'late'), msg()));
});

test('dm messages: only the author can tombstone, and must remove uid + content', async () => {
  const ref = db => doc(db, 'dms', A + '_' + B, 'messages', 'm1');
  const wipe = { deleted: true, uid: deleteField(), ct: deleteField(), iv: deleteField(), v: deleteField() };
  await assertFails(updateDoc(ref(asB()), wipe));
  await assertFails(updateDoc(ref(asA()), { deleted: true, ct: deleteField() }));                                         // would leave the uid behind
  await assertFails(updateDoc(ref(asA()), { ct: 'QkJC' }));                                                              // immutable
  await assertSucceeds(updateDoc(ref(asA()), wipe));
});

test('edits: author only, revision advances by exactly one, v3 for DMs, server time', async () => {
  const dm = db => doc(db, 'dms', A + '_' + B, 'messages', 'm1');
  const e = (rev, o = {}) => ({ ct: 'QkJC', iv: 'AAAAAAAAAAAAAAAA', v: 3, rev, editedAt: serverTimestamp(), ...o });
  await assertFails(updateDoc(dm(asB()), e(1)));                                           // not the author
  await assertFails(updateDoc(dm(asA()), e(2)));                                           // skipped a revision
  await assertFails(updateDoc(dm(asA()), e(0)));
  await assertFails(updateDoc(dm(asA()), e(1, { v: 2 })));                                 // must be v3
  await assertFails(updateDoc(dm(asA()), e(1, { editedAt: Timestamp.now() })));            // client clock
  await assertFails(updateDoc(dm(asA()), e(1, { uid: B })));                               // cannot re-attribute
  await assertFails(updateDoc(dm(asA()), e(1, { iv: 'AAAA' })));                           // iv must be exactly 16 characters (v1.6.0; NEW, never run in the emulator)
  await assertFails(updateDoc(dm(asA()), e(1, { ct: ct(24001) })));
  await assertFails(updateDoc(dm(asA()), e(1, { text: 'plaintext sneaked in' })));
  await assertSucceeds(updateDoc(dm(asA()), e(1)));
  await assertFails(updateDoc(dm(asA()), e(1)));                                           // replaying revision 1 again
  await assertSucceeds(updateDoc(dm(asA()), e(2)));
  await assertSucceeds(updateDoc(dm(asA()), { deleted: true, uid: deleteField(), ct: deleteField(), iv: deleteField(), v: deleteField(), rev: deleteField(), editedAt: deleteField() }));
  await assertFails(updateDoc(dm(asA()), e(3)));                                           // a deleted message cannot be edited
  // #everyone
  const ev = db => doc(db, 'rooms', 'everyone', 'messages', 'e1');
  await assertFails(updateDoc(ev(asB()), { text: 'hijack', rev: 1, editedAt: serverTimestamp() }));
  await assertFails(updateDoc(ev(asA()), { text: 'no rev', editedAt: serverTimestamp() }));
  await assertFails(updateDoc(ev(asA()), { text: 'x'.repeat(6000), rev: 1, editedAt: serverTimestamp() }));
  await assertFails(updateDoc(ev(asA()), { text: 'ok', rev: 1, editedAt: serverTimestamp(), file: { url: 'https://wormhole.app/x' } }));
  await assertSucceeds(updateDoc(ev(asA()), { text: 'edited text', rev: 1, editedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ev(asA()), { text: 'edited again', rich: [{ t: 'x' }], rev: 2, editedAt: serverTimestamp() }));
});

test('pins: DM participants pin up to 5 ids; only moderators pin in #everyone', async () => {
  const th = db => doc(db, 'dms', A + '_' + B);
  await assertSucceeds(updateDoc(th(asA()), { pins: ['m1'] }));
  await assertSucceeds(updateDoc(th(asB()), { pins: ['m1', 'm2', 'm3', 'm4', 'm5'] }));
  await assertFails(updateDoc(th(asA()), { pins: ['1', '2', '3', '4', '5', '6'] }));
  await assertFails(updateDoc(th(asA()), { pins: 'm1' }));
  await assertFails(updateDoc(th(asM()), { pins: ['m1'] }));                                // not a participant
  const ev = db => doc(db, 'rooms', 'everyone');
  await assertFails(setDoc(ev(asA()), { pins: ['e1'] }, { merge: true }));                   // member, not moderator
  await assertSucceeds(setDoc(ev(asMod()), { pins: ['e1'] }, { merge: true }));
  await assertFails(setDoc(ev(asMod()), { pins: Array.from({ length: 11 }, (_, i) => 'p' + i) }, { merge: true }));
  await assertFails(setDoc(ev(asMod()), { pins: ['e1'], title: 'x' }, { merge: true }));
  await assertSucceeds(getDoc(ev(asA())));
  await assertFails(getDoc(ev(stranger())));
  await assertFails(deleteDoc(ev(asMod())));
});

test('reactions: the document id must end in the caller uid; only the owner removes it', async () => {
  const r = (db, id, o = {}) => setDoc(doc(db, 'dms', A + '_' + B, 'reactions', id), { mid: 'm1', emoji: '👍', uid: A, at: serverTimestamp(), ...o });
  await assertSucceeds(r(asA(), 'm1_1f44d_' + A));
  await assertFails(r(asA(), 'm1_1f44d_' + B));                       // forging B's reaction
  await assertFails(r(asA(), 'm1_1f44d_' + A, { uid: B }));
  await assertFails(r(asA(), 'm1_zzzz_' + A));
  await assertFails(r(asM(), 'm1_1f44d_' + M, { uid: M }));            // not a participant
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'dms', A + '_' + B, 'reactions', 'm1_2764-fe0f_' + B), { mid: 'm1', emoji: '❤️', uid: B, at: Timestamp.now() }); });
  await assertFails(deleteDoc(doc(asA(), 'dms', A + '_' + B, 'reactions', 'm1_2764-fe0f_' + B)));
  await assertSucceeds(deleteDoc(doc(asB(), 'dms', A + '_' + B, 'reactions', 'm1_2764-fe0f_' + B)));
  await assertSucceeds(setDoc(doc(asM(), 'rooms', 'everyone', 'reactions', 'e1_1f44d_' + M), { mid: 'e1', emoji: '👍', uid: M, at: serverTimestamp() }));
});

test('#everyone: shaped writes, safe attachments, author-only tombstone', async () => {
  const col = db => collection(db, 'rooms', 'everyone', 'messages');
  const m = (o = {}) => ({ uid: A, createdAt: serverTimestamp(), text: 'hello', ...o });
  await assertSucceeds(setDoc(doc(col(asA()), 'n1'), m()));
  await assertSucceeds(setDoc(doc(col(asA()), 'n2'), m({ rich: [{ t: 'x' }, null] })));                                   // poison shape is allowed in; the client must cope (tested in safe.test.mjs)
  await assertFails(setDoc(doc(col(asA()), 'n3'), m({ rich: 'not a list' })));
  await assertFails(setDoc(doc(col(asA()), 'n4'), m({ text: 'x'.repeat(6000) })));
  await assertSucceeds(setDoc(doc(col(asA()), 'n5'), m({ text: 'x'.repeat(5999) })));
  await assertFails(setDoc(doc(col(asA()), 'n6'), m({ file: { url: 'javascript:alert(1)', name: 'x' } })));
  await assertFails(setDoc(doc(col(asA()), 'n7'), m({ file: { url: 'https://wormhole.app.evil.com/x', name: 'x' } })));
  await assertFails(setDoc(doc(col(asA()), 'n8'), m({ file: { url: 'http://wormhole.app/x', name: 'x' } })));
  await assertSucceeds(setDoc(doc(col(asA()), 'n9'), m({ file: { url: 'https://wormhole.app/abc#key', name: 'x.zip', size: '1 MB', expiresAt: 1, uses: 1 } })));
  await assertFails(setDoc(doc(col(asA()), 'n10'), m({ extra: 1 })));
  await assertFails(setDoc(doc(col(asA()), 'n11'), m({ uid: B })));
  await assertFails(updateDoc(doc(col(asB()), 'e1'), { reactions: { '👍': [B] } }));                                       // legacy reaction map is closed
  await assertFails(updateDoc(doc(col(asB()), 'e1'), { deleted: true, uid: deleteField(), text: deleteField() }));         // not the author
  await assertSucceeds(updateDoc(doc(col(asA()), 'e1'), { deleted: true, uid: deleteField(), text: deleteField() }));
});

test('typing: members of the room only, own document only', async () => {
  const t = (db, room, who) => doc(db, 'typing', room, 'who', who);
  await assertSucceeds(setDoc(t(asA(), A + '_' + B, A), { at: Timestamp.now() }));
  await assertFails(setDoc(t(asA(), A + '_' + B, B), { at: Timestamp.now() }));
  await assertFails(setDoc(t(asM(), A + '_' + B, M), { at: Timestamp.now() }));
  await assertFails(getDocs(collection(asM(), 'typing', A + '_' + B, 'who')));
  await assertSucceeds(setDoc(t(asM(), 'everyone', M), { at: Timestamp.now() }));
  await assertFails(setDoc(t(asA(), 'everyone', A), { at: 'now' }));
});

test('notifications: kind + sender uid only, and only when a real request/edge exists', async () => {
  const n = (db, to, o = {}) => setDoc(doc(collection(db, 'notifications', to, 'items')), { type: 'follow-request', from: A, createdAt: serverTimestamp(), read: false, ...o });
  await assertSucceeds(n(asA(), B));                                                                                      // request A_B exists
  await assertFails(n(asA(), M));                                                                                         // no request: cannot spam strangers
  await assertFails(n(asA(), B, { type: 'privacy' }));
  await assertFails(n(asA(), B, { title: 'Your account is compromised, click here' }));
  await assertFails(n(asA(), B, { from: C }));
  await assertSucceeds(n(asB(), A, { type: 'follow-accepted', from: B }));                                                // edge A_B exists
  await assertFails(n(asA(), A));
  const id = 'n-seed';
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'notifications', B, 'items', id), { type: 'follow-request', from: A, createdAt: Timestamp.now(), read: false }); });
  await assertSucceeds(getDoc(doc(asB(), 'notifications', B, 'items', id)));
  await assertFails(getDoc(doc(asM(), 'notifications', B, 'items', id)));
  await assertSucceeds(updateDoc(doc(asB(), 'notifications', B, 'items', id), { read: true }));
  await assertFails(updateDoc(doc(asB(), 'notifications', B, 'items', id), { type: 'privacy' }));
});

test('deletionLog is write-only and well-formed; userState is private', async () => {
  const log = (db, o = {}) => setDoc(doc(collection(db, 'deletionLog')), { by: A, room: 'everyone', msgId: 'e1', at: serverTimestamp(), ...o });
  await assertSucceeds(log(asA()));
  await assertFails(log(asA(), { by: B }));
  await assertFails(log(asA(), { extra: 1 }));
  await assertFails(getDocs(collection(asA(), 'deletionLog')));
  await assertSucceeds(setDoc(doc(asA(), 'userState', A), { reads: { everyone: Timestamp.now() } }, { merge: true }));
  await assertFails(setDoc(doc(asM(), 'userState', A), { reads: {} }));
  await assertFails(getDoc(doc(asM(), 'userState', A)));
});

test('a self-registered stranger (no member claim) can read and do nothing', async () => {
  const s = stranger();
  await assertFails(getDoc(doc(s, 'users', A)));
  await assertFails(getDocs(collection(s, 'users')));
  await assertFails(getDoc(doc(s, 'rooms', 'everyone', 'messages', 'e1')));
  await assertFails(setDoc(doc(s, 'rooms', 'everyone', 'messages', 'spam'), { uid: 'uidX', createdAt: serverTimestamp(), text: 'hello from outside' }));
  await assertFails(setDoc(doc(s, 'usernames', 'squatter'), { uid: 'uidX', loginEmail: 'x@evil.test' }));
  await assertFails(getDoc(doc(s, 'userSecrets', A)));
  await assertFails(getDoc(doc(s, 'dms', A + '_' + B)));
  await assertFails(setDoc(doc(s, 'followRequests', 'uidX_' + A), { from: 'uidX', to: A, createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(s, 'deletionLog', 'z'), { by: 'uidX', room: 'everyone', msgId: 'e1', at: serverTimestamp() }));
  await assertFails(setDoc(doc(s, 'typing', 'everyone', 'who', 'uidX'), { at: Timestamp.now() }));
  // the login screen still works for everyone: the handle lookup is by exact id and public
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'usernames', 'alice')));
});

test('a member whose claim was removed (disabled) is shut out', async () => {
  const ex = env.authenticatedContext(A, { email: 'a@wire.local', member: false }).firestore();
  await assertFails(getDoc(doc(ex, 'users', A)));
});

test('profilePrivate: readable by the owner and MUTUAL followers only; shaped; owner writes', async () => {
  const pp = (db, u) => doc(db, 'profilePrivate', u);
  const body = (o = {}) => ({ links: [{ game: 'Chess', handle: 'alice' }], avail: { day: '2026-11-24', from: '18:00', to: '20:00', tz: 540 }, updatedAt: serverTimestamp(), ...o });
  await assertSucceeds(setDoc(pp(asA(), A), body()));
  await assertSucceeds(getDoc(pp(asA(), A)));
  await assertSucceeds(getDoc(pp(asB(), A)));                                                 // mutual
  await assertSucceeds(getDoc(pp(asC(), A)));                                                 // mutual
  await assertFails(getDoc(pp(asM(), A)));                                                    // not mutual
  await assertFails(getDoc(pp(stranger(), A)));
  await assertFails(setDoc(pp(asB(), A), body()));                                            // not the owner
  await assertFails(setDoc(pp(asA(), A), body({ extra: 1 })));
  await assertFails(setDoc(pp(asA(), A), body({ updatedAt: Timestamp.now() })));
  await assertFails(setDoc(pp(asA(), A), body({ links: Array.from({ length: 13 }, (_, i) => ({ game: 'g' + i, handle: 'h' })) })));
  await assertFails(setDoc(pp(asA(), A), body({ avail: { day: 'tomorrow', from: '18:00', to: '20:00', tz: 0 } })));
  await assertFails(setDoc(pp(asA(), A), body({ avail: { day: '2026-11-24', from: '7pm', to: '20:00', tz: 0 } })));
  await assertFails(setDoc(pp(asA(), A), body({ avail: { day: '2026-11-24', from: '18:00', to: '20:00', tz: 9999 } })));
  await assertSucceeds(setDoc(pp(asA(), A), body({ avail: null })));
  await assertFails(deleteDoc(pp(asA(), A)));
});

test('presence: own document, two modes, server time', async () => {
  await assertSucceeds(setDoc(doc(asA(), 'presence', A), { mode: 'available', at: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(asA(), 'presence', A), { mode: 'offline', at: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(asB(), 'presence', A)));
  await assertFails(setDoc(doc(asA(), 'presence', B), { mode: 'available', at: serverTimestamp() }));              // someone else's
  await assertFails(setDoc(doc(asA(), 'presence', A), { mode: 'busy', at: serverTimestamp() }));
  await assertFails(setDoc(doc(asA(), 'presence', A), { mode: 'available', at: Timestamp.now() }));                // client clock
  await assertFails(setDoc(doc(asA(), 'presence', A), { mode: 'available', at: serverTimestamp(), extra: 1 }));
  await assertFails(deleteDoc(doc(asA(), 'presence', A)));
  await assertFails(getDoc(doc(stranger(), 'presence', A)));
});

test('userState: reads, stars (capped list) and the invisible flag only', async () => {
  const st = (o, opt) => setDoc(doc(asA(), 'userState', A), o, opt);
  await assertSucceeds(st({ stars: ['everyone|m1'] }, { merge: true }));
  await assertSucceeds(st({ invisible: true }, { merge: true }));
  await assertFails(st({ invisible: 'yes' }, { merge: true }));
  await assertFails(st({ stars: 'everyone|m1' }, { merge: true }));
  await assertFails(st({ stars: Array.from({ length: 201 }, (_, i) => 'k' + i) }, { merge: true }));
  await assertSucceeds(st({ stars: Array.from({ length: 200 }, (_, i) => 'k' + i) }, { merge: true }));
  await assertFails(st({ somethingElse: 1 }, { merge: true }));
  await assertFails(setDoc(doc(asM(), 'userState', A), { stars: [] }));
});

test('#everyone replies carry only an id and an author', async () => {
  const col = db => collection(db, 'rooms', 'everyone', 'messages');
  const m = (o = {}) => ({ uid: A, createdAt: serverTimestamp(), text: 'hello', ...o });
  await assertSucceeds(setDoc(doc(col(asA()), 'r1'), m({ q: { id: 'e1', uid: A } })));
  await assertFails(setDoc(doc(col(asA()), 'r2'), m({ q: { id: 'e1', uid: A, t: 'copied text' } })));            // no quoted text
  await assertFails(setDoc(doc(col(asA()), 'r3'), m({ q: 'e1' })));
  await assertFails(setDoc(doc(col(asA()), 'r4'), m({ q: { id: 'x'.repeat(41), uid: A } })));
});

test('config: members read the remote switch, nobody writes it from the app', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'config', 'leafio'), { enabled: true, message: '' }); });
  await assertSucceeds(getDoc(doc(asA(), 'config', 'leafio')));
  await assertFails(setDoc(doc(asA(), 'config', 'leafio'), { enabled: false, message: 'gotcha' }));
  await assertFails(updateDoc(doc(asA(), 'config', 'leafio'), { enabled: false }));
  await assertFails(getDoc(doc(stranger(), 'config', 'leafio')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'config', 'leafio')));
});

test('polls (#everyone): shaped creation, immutable once created, one vote per member, only while open', async () => {
  const col = db => collection(db, 'rooms', 'everyone', 'messages');
  const P = (o = {}) => ({ uid: A, createdAt: serverTimestamp(), text: 'Pizza or tacos?', poll: { opts: ['pizza', 'tacos'] }, ...o });
  const inHour = Date.now() + 3600000;
  // valid polls: two options, six options, with a close time
  await assertSucceeds(setDoc(doc(col(asA()), 'p1'), P()));
  await assertSucceeds(setDoc(doc(col(asA()), 'p2'), P({ poll: { opts: ['a', 'b', 'c', 'd', 'e', 'f'] } })));
  await assertSucceeds(setDoc(doc(col(asA()), 'p3'), P({ poll: { opts: ['a', 'b'], closesAt: inHour } })));
  // malformed polls
  const bad = (id, o) => assertFails(setDoc(doc(col(asA()), id), P(o)));
  await bad('b1', { poll: { opts: ['only one'] } });
  await bad('b2', { poll: { opts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } });
  await bad('b3', { poll: { opts: ['a', ''] } });
  await bad('b4', { poll: { opts: ['a', 'x'.repeat(81)] } });
  await bad('b5', { poll: { opts: ['a', 5] } });
  await bad('b6', { poll: { opts: ['a', 'b', 'c', 'd', 'e', 7] } });
  await bad('b7', { poll: { opts: 'ab' } });
  await bad('b8', { poll: 'yes' });
  await bad('b9', { poll: { opts: ['a', 'b'], extra: 1 } });
  await bad('b10', { poll: { opts: ['a', 'b'], closesAt: Date.now() - 1000 } });
  await bad('b11', { poll: { opts: ['a', 'b'], closesAt: Date.now() + 40 * 86400000 } });
  await bad('b12', { poll: { opts: ['a', 'b'], closesAt: 'tomorrow' } });
  await bad('b13', { text: 'q'.repeat(201) });
  await bad('b14', { text: '' });
  await bad('b15', { rich: [{ t: 'x' }] });
  await bad('b16', { file: { url: 'https://wormhole.app/x', name: 'f', size: '1', expiresAt: 1, uses: 1 } });
  await assertFails(setDoc(doc(col(asB()), 'b17'), P()));                                   // as someone else: uid must be the caller
  // a poll message cannot be edited (a normal message can, see the #everyone test)
  await assertFails(updateDoc(doc(col(asA()), 'p1'), { text: 'Cats?', rev: 1, editedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(col(asA()), 'p1'), { poll: { opts: ['x', 'y'] } }));

  // votes
  const vote = (db, mid, uid, o = {}) => setDoc(doc(db, 'rooms', 'everyone', 'messages', mid, 'votes', uid), { opt: 0, at: serverTimestamp(), ...o });
  await assertSucceeds(vote(asA(), 'p1', A));
  await assertSucceeds(vote(asB(), 'p1', B, { opt: 1 }));
  await assertSucceeds(vote(asA(), 'p1', A, { opt: 1 }));                                   // change vote
  await assertSucceeds(getDoc(doc(asM(), 'rooms', 'everyone', 'messages', 'p1', 'votes', A)));
  await assertFails(vote(asM(), 'p1', A));                                                  // voting as someone else
  await assertFails(vote(asA(), 'p1', A, { opt: 2 }));                                      // index outside the options
  await assertFails(vote(asA(), 'p1', A, { opt: -1 }));
  await assertFails(vote(asA(), 'p1', A, { opt: 0.5 }));
  await assertFails(vote(asA(), 'p1', A, { opt: '0' }));
  await assertFails(vote(asA(), 'p1', A, { extra: 1 }));
  await assertFails(vote(asA(), 'p1', A, { at: Timestamp.now() }));                          // forged time
  await assertFails(vote(stranger(), 'p1', 'uidX'));                                        // no member claim
  await assertFails(vote(asA(), 'e1', A));                                                  // e1 is not a poll
  await assertFails(vote(asA(), 'nope', A));                                                // no such message
  await assertSucceeds(deleteDoc(doc(asA(), 'rooms', 'everyone', 'messages', 'p1', 'votes', A)));   // withdraw
  await assertFails(deleteDoc(doc(asM(), 'rooms', 'everyone', 'messages', 'p1', 'votes', B)));      // not mine
  // closed and deleted polls take no changes
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'rooms', 'everyone', 'messages', 'closed'), { uid: A, createdAt: Timestamp.now(), text: 'old', poll: { opts: ['a', 'b'], closesAt: Date.now() - 5000 } });
    await setDoc(doc(db, 'rooms', 'everyone', 'messages', 'closed', 'votes', B), { opt: 0, at: Timestamp.now() });
    await setDoc(doc(db, 'rooms', 'everyone', 'messages', 'gone'), { uid: A, createdAt: Timestamp.now(), text: 'x', poll: { opts: ['a', 'b'] }, deleted: true });
  });
  await assertFails(vote(asA(), 'closed', A));
  await assertFails(vote(asB(), 'closed', B, { opt: 1 }));
  await assertFails(deleteDoc(doc(asB(), 'rooms', 'everyone', 'messages', 'closed', 'votes', B)));
  await assertFails(vote(asA(), 'gone', A));
});

test('config/rating is the one document readable without signing in; nobody writes it from the app', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'config', 'rating'), { value: 4.5, count: 3, label: 'x' }); });
  const anon = env.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(anon, 'config', 'rating')));
  await assertSucceeds(getDoc(doc(stranger(), 'config', 'rating')));
  await assertFails(getDocs(collection(anon, 'config')));
  await assertFails(setDoc(doc(asA(), 'config', 'rating'), { value: 5 }));
  await assertFails(setDoc(doc(anon, 'config', 'rating'), { value: 5 }));
  await assertFails(deleteDoc(doc(asA(), 'config', 'rating')));
  await assertFails(getDoc(doc(anon, 'config', 'theme')));                                  // the rest of config stays members-only
});

test('avatars: members read ONE document by id, nobody lists them; only the owner writes; inline JPEG or null, never a URL', async () => {
  const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  const mine = (d = {}) => ({ photo: jpg, photo2: null, updatedAt: serverTimestamp(), ...d });
  await assertSucceeds(setDoc(doc(asA(), 'avatars', A), mine()));                                       // create
  await assertSucceeds(setDoc(doc(asA(), 'avatars', A), mine({ photo2: jpg })));                         // replace: two pictures
  await assertSucceeds(setDoc(doc(asA(), 'avatars', A), mine({ photo: null, photo2: null })));           // remove both
  await assertSucceeds(setDoc(doc(asA(), 'avatars', A), { photo: jpg, updatedAt: serverTimestamp() }));  // photo2 may be absent
  // reading: any member, by id; the collection cannot be listed (that would stream every picture to anyone again)
  await assertSucceeds(getDoc(doc(asB(), 'avatars', A)));
  await assertSucceeds(getDoc(doc(asB(), 'avatars', C)));                                               // a member with no document yet: allowed, just empty
  await assertFails(getDocs(collection(asB(), 'avatars')));
  await assertFails(getDoc(doc(stranger(), 'avatars', A)));                                             // no member claim
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'avatars', A)));
  // writing someone else's, or shaping it wrongly
  await assertFails(setDoc(doc(asM(), 'avatars', A), mine()));                                          // another member
  await assertFails(setDoc(doc(stranger(), 'avatars', 'uidX'), mine()));                                // no member claim
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo: 'https://evil.example/pixel.png' })));   // tracking pixel
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo2: 'https://evil.example/pixel.png' })));
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo: 'javascript:alert(1)' })));
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo: 'data:image/svg+xml;base64,PHN2Zz4=' }))); // not a JPEG
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo: 'data:image/jpeg;base64,' + 'A'.repeat(70000) })));  // over the cap
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo2: 'data:image/jpeg;base64,' + 'A'.repeat(70000) })));
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo: 5 })));
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ photo3: jpg })));                            // unknown key
  await assertFails(setDoc(doc(asA(), 'avatars', A), mine({ updatedAt: Timestamp.now() })));             // client clock
  await assertFails(setDoc(doc(asA(), 'avatars', A), { photo: jpg }));                                  // no timestamp
  await assertFails(deleteDoc(doc(asA(), 'avatars', A)));                                               // clearing = writing nulls, never delete
  // a member's other documents are unaffected: the profile may still be cleared of its legacy photo, and still refuses a URL
  await assertSucceeds(updateDoc(doc(asA(), 'users', A), { photo: null }));
  await assertFails(updateDoc(doc(asA(), 'users', A), { photo2: jpg }));                                // the second picture lives only in avatars/
  // both writes in ONE batch (what the page does on "Save profile")
  const dbA = asA(), b = writeBatch(dbA); b.set(doc(dbA, 'avatars', A), mine({ photo2: jpg })); b.update(doc(dbA, 'users', A), { photo: null, bio: 'new' });
  await assertSucceeds(b.commit());
});

test('usage: a member reads ONLY their own numbers; nobody lists or writes; the totals in config/usage are readable by members', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'usage', A), { messages: 3, totalBytes: 100 });
    await setDoc(doc(ctx.firestore(), 'config', 'usage'), { limitBytes: 1073741824, usedBytes: 1000 });
  });
  await assertSucceeds(getDoc(doc(asA(), 'usage', A)));                       // my own
  await assertFails(getDoc(doc(asB(), 'usage', A)));                          // somebody else's
  await assertFails(getDocs(collection(asA(), 'usage')));                     // no listing
  await assertFails(setDoc(doc(asA(), 'usage', A), { messages: 0, totalBytes: 0 }));   // nobody writes from the app
  await assertFails(updateDoc(doc(asA(), 'usage', A), { totalBytes: 0 }));
  await assertFails(deleteDoc(doc(asA(), 'usage', A)));
  await assertFails(getDoc(doc(stranger(), 'usage', A)));                     // no member claim
  await assertSucceeds(getDoc(doc(asB(), 'config', 'usage')));                // the totals
  await assertFails(setDoc(doc(asA(), 'config', 'usage'), { usedBytes: 0 }));
});

const asOwner = () => env.authenticatedContext('uidO', { email: 'o@wire.local', member: true, owner: true }).firestore();
const diagDoc = (o = {}) => ({ k: 'f4ba8774', epk: { x: 'x'.repeat(43), y: 'y'.repeat(43) }, iv: 'AAAAAAAAAAAAAAAA', ct: ct(800), v: 1, at: serverTimestamp(), ...o });
test('diag: a member can add a well-formed sealed report and nothing else; only the owner reads or deletes; nobody updates', async () => {
  await assertSucceeds(setDoc(doc(asA(), 'diag', 'r1'), diagDoc()));
  await assertFails(setDoc(doc(stranger(), 'diag', 'r2'), diagDoc()));                     // no member claim
  await assertFails(setDoc(doc(asA(), 'diag', 'r3'), diagDoc({ uid: A })));                  // an account id must never be attached
  await assertFails(setDoc(doc(asA(), 'diag', 'r4'), diagDoc({ handle: 'alice' })));         // nor a handle, nor any other field
  await assertFails(setDoc(doc(asA(), 'diag', 'r5'), diagDoc({ v: 2 })));
  await assertFails(setDoc(doc(asA(), 'diag', 'r6'), diagDoc({ ct: ct(1401) })));            // size cap
  await assertFails(setDoc(doc(asA(), 'diag', 'r7'), diagDoc({ k: 'short' })));
  await assertFails(setDoc(doc(asA(), 'diag', 'r8'), diagDoc({ at: Timestamp.fromMillis(1) })));   // the server stamps the time
  await assertFails(setDoc(doc(asA(), 'diag', 'r9'), diagDoc({ epk: { x: 'x', y: 'y', d: 'secret' } })));
  await assertFails(getDoc(doc(asA(), 'diag', 'r1')));                                        // a member cannot read, not even their own
  await assertFails(getDocs(collection(asB(), 'diag')));
  await assertFails(getDoc(doc(asMod(), 'diag', 'r1')));                                      // a moderator is not the owner
  await assertSucceeds(getDoc(doc(asOwner(), 'diag', 'r1')));
  await assertSucceeds(getDocs(collection(asOwner(), 'diag')));
  await assertFails(updateDoc(doc(asOwner(), 'diag', 'r1'), { ct: 'x' }));
  await assertFails(deleteDoc(doc(asA(), 'diag', 'r1')));
  await assertSucceeds(deleteDoc(doc(asOwner(), 'diag', 'r1')));
});
test('userState accepts the diagOff switch as a boolean only', async () => {
  await assertSucceeds(setDoc(doc(asA(), 'userState', A), { diagOff: true }, { merge: true }));
  await assertFails(setDoc(doc(asA(), 'userState', A), { diagOff: 'yes' }, { merge: true }));
});

test('incognito: either person toggles it; while on, every message must carry an expiry about an hour away; nobody else can toggle', async () => {
  const T = 'uidA_uidB';
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'follows', 'uidA_uidB'), { from: A, to: B }); await setDoc(doc(db, 'follows', 'uidB_uidA'), { from: B, to: A });
    await setDoc(doc(db, 'dms', T), { participants: [A, B], lastMessageAt: Timestamp.now(), lastSender: A });
  });
  const inH = (m) => Timestamp.fromMillis(Date.now() + m * 60000);
  const dm = (o = {}) => ({ uid: A, createdAt: serverTimestamp(), ct: 'QUJD', iv: 'AAAAAAAAAAAAAAAA', v: 2, ...o });
  await assertSucceeds(setDoc(doc(asA(), 'dms', T, 'messages', 'n1'), dm()));                           // normal thread: no expiry needed
  await assertSucceeds(setDoc(doc(asB(), 'dms', T), { participants: [A, B], incognito: true }, { merge: true }));   // the other person can switch it on
  await assertFails(setDoc(doc(asM(), 'dms', T), { participants: [A, B], incognito: false }, { merge: true }));   // a third account cannot touch it
  await assertFails(setDoc(doc(asA(), 'dms', T), { participants: [A, B], incognito: 'yes' }, { merge: true }));
  await assertFails(setDoc(doc(asA(), 'dms', T, 'messages', 'n2'), dm()));                              // incognito: a message without an expiry is refused
  await assertSucceeds(setDoc(doc(asA(), 'dms', T, 'messages', 'n3'), dm({ expireAt: inH(60) })));
  await assertSucceeds(setDoc(doc(asA(), 'dms', T, 'messages', 'n4'), dm({ expireAt: inH(45) })));       // a phone clock 15 minutes slow is tolerated
  await assertFails(setDoc(doc(asA(), 'dms', T, 'messages', 'n5'), dm({ expireAt: inH(10) })));          // too short: would hide messages at once
  await assertFails(setDoc(doc(asA(), 'dms', T, 'messages', 'n6'), dm({ expireAt: inH(600) })));         // too far: not incognito any more
  await assertFails(setDoc(doc(asA(), 'dms', T, 'messages', 'n7'), dm({ expireAt: 'soon' })));
  await assertSucceeds(setDoc(doc(asA(), 'dms', T), { participants: [A, B], incognito: false }, { merge: true }));
  await assertSucceeds(setDoc(doc(asA(), 'dms', T, 'messages', 'n8'), dm()));                           // off again
});

test('everything not listed is denied', async () => {
  await assertFails(setDoc(doc(asA(), 'whatever', 'x'), { a: 1 }));
  await assertFails(getDoc(doc(asA(), 'whatever', 'x')));
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'rooms', 'everyone', 'messages', 'z'), { uid: A, createdAt: serverTimestamp(), text: 'x' }));
});
