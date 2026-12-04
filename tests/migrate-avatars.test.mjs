// node --test tests/migrate-avatars.test.mjs
// create-user.js needs real credentials at import time, so this test pulls the migrateAvatars() function out of the source text and
// runs it against a tiny fake Firestore. It proves the LOGIC (copy never overwrites, strip never removes a picture that has no copy,
// both are repeatable). It does not prove the Admin SDK calls against a real project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safePhoto } from '../public/leafio-safe.js';

const src = readFileSync(new URL('../create-user.js', import.meta.url), 'utf8');
const start = src.indexOf('async function migrateAvatars'), end = src.indexOf('\n}\n', start) + 2;
assert.ok(start > 0 && end > start, 'migrateAvatars not found in create-user.js');
const fnText = src.slice(start, end);

const J = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', J2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRh==';
const DEL = { __del: true };

function fake(users, avatars = {}) {
  const store = { users: structuredClone(users), avatars: structuredClone(avatars) };
  const ref = (col, id) => ({
    id, get: async () => ({ exists: id in store[col], data: () => store[col][id] }),
    set: async (d) => { store[col][id] = structuredClone(d); },
    update: async (d) => { for (const [k, v] of Object.entries(d)) { if (v === DEL) delete store[col][id][k]; else store[col][id][k] = v; } }
  });
  const db = { collection: (col) => ({ doc: (id) => ref(col, id), get: async () => ({ docs: Object.keys(store[col]).map(id => ({ id, data: () => store[col][id], ref: ref(col, id) })) }) }) };
  const logs = [];
  const run = new Function('db', 'FieldValue', 'safePhoto', 'console', 'process', fnText + '\nreturn migrateAvatars;')(db, { delete: () => DEL }, safePhoto, { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push('ERR ' + a.join(' ')) }, { exit: (c) => { throw new Error('exit ' + c); } });
  return { store, run, logs };
}

test('copy: puts each old picture in avatars/{uid}, leaves the profile alone, never overwrites an existing document', async () => {
  const f = fake({ a: { username: 'a', photo: J }, b: { username: 'b', photo: J }, c: { username: 'c', photo: null }, d: { username: 'd' } },
                 { b: { photo: J2, photo2: null } });
  await f.run(undefined);
  assert.equal(f.store.avatars.a.photo, J);
  assert.equal(f.store.avatars.a.photo2, null);
  assert.equal(f.store.avatars.b.photo, J2, 'an avatars document that already exists is never overwritten');
  assert.ok(!('c' in f.store.avatars) && !('d' in f.store.avatars), 'no photo, no document');
  assert.equal(f.store.users.a.photo, J, 'the copy step removes nothing');
});

test('copy: an old value that is not an inline JPEG is skipped and reported, never copied', async () => {
  const f = fake({ a: { username: 'a', photo: 'https://evil.example/p.png' }, b: { username: 'b', photo: 'x'.repeat(10) } });
  await f.run(undefined);
  assert.deepEqual(Object.keys(f.store.avatars), []);
  assert.equal(f.logs.filter(l => /skipped/.test(l)).length, 2);
});

test('copy is repeatable: a second run changes nothing', async () => {
  const f = fake({ a: { username: 'a', photo: J } });
  await f.run(undefined); const once = JSON.stringify(f.store);
  await f.run(undefined);
  assert.equal(JSON.stringify(f.store).replace(/"updatedAt":[^,}]*/g, ''), once.replace(/"updatedAt":[^,}]*/g, ''));
});

test('strip: removes users.photo only where avatars/{uid} exists; a picture without a copy is kept', async () => {
  const f = fake({ a: { username: 'a', photo: J }, b: { username: 'b', photo: J } }, { a: { photo: J, photo2: null } });
  await f.run('strip');
  assert.ok(!('photo' in f.store.users.a), 'copied picture: old field removed');
  assert.equal(f.store.users.b.photo, J, 'no avatars document: the only copy of the picture must stay');
  assert.ok(f.logs.some(l => /kept @b/.test(l)));
  assert.equal(f.store.avatars.a.photo, J, 'strip never touches avatars');
});

test('an unknown argument is refused before anything is read or written', async () => {
  const f = fake({ a: { username: 'a', photo: J } });
  await assert.rejects(() => f.run('delete-everything'), /exit 1/);
  assert.equal(f.store.users.a.photo, J);
  assert.deepEqual(Object.keys(f.store.avatars), []);
});
