// node --test tests/usage-core.test.mjs   (the estimating code behind `create-user.js usage`, run against a fake database)
import test from 'node:test';
import assert from 'node:assert/strict';
import { measureUsage, docBytes, DOC_OVERHEAD, SAMPLE, MAX_PEOPLE } from '../tools/usage-core.mjs';
import { USAGE_AREAS } from '../public/leafio-safe.js';

// A tiny in-memory database: { 'path': [docs...] } where each doc may carry a uid for the where-query.
function fake(cols, { uids = [], single = {}, failOn = [] } = {}) {
  const calls = { count: 0, sample: 0, sampled: 0, get: 0 };
  return {
    calls,
    count: async (p, w) => { calls.count++; if (failOn.includes(p)) throw new Error('denied'); const l = cols[p] || []; return w ? l.filter(d => d[w[0]] === w[2]).length : l.length; },
    sample: async (p, n) => { calls.sample++; const l = (cols[p] || []).slice(0, n); calls.sampled += l.length; return l; },
    get: async p => { calls.get++; return single[p] ?? null; },
    list: async p => [...new Set(Object.keys(cols).filter(k => k.startsWith(p + '/')).map(k => k.split('/')[1]))],
    uids: async () => uids
  };
}
const msg = (uid, text) => ({ uid, text, createdAt: 1 });

test('every area the estimator reports has a fixed label the sheet knows', async () => {
  const r = await measureUsage(fake({}), {});
  for (const a of r.totals.areas) assert.ok(a.id in USAGE_AREAS, a.id);
  assert.deepEqual(r.totals.areas.map(a => a.id).sort(), Object.keys(USAGE_AREAS).sort());
});

test('an empty database measures zero and reports nothing as skipped', async () => {
  const r = await measureUsage(fake({}), { limitBytes: 1000 });
  assert.equal(r.totals.usedBytes, 0); assert.equal(r.totals.docs, 0); assert.deepEqual(r.totals.skipped, []); assert.equal(r.totals.limitBytes, 1000);
});

test('size = how many documents x the average size of a sample', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => msg('uidA', 'x'.repeat(100)));
  const db = fake({ 'rooms/everyone/messages': rows });
  const r = await measureUsage(db, {});
  const pub = r.totals.areas.find(a => a.id === 'public');
  assert.equal(pub.docs, 40);
  assert.equal(pub.bytes, 40 * docBytes(rows[0]));
  assert.ok(db.calls.sampled <= 2 * SAMPLE * 10, 'only a sample is read, never the whole collection');
});

test('per person: counts only their own public and direct messages, and their own picture and profile', async () => {
  const cols = {
    'rooms/everyone/messages': [msg('uidA', 'a'), msg('uidA', 'b'), msg('uidB', 'c')],
    'dms/uidA_uidB/messages': [msg('uidA', 'x'), msg('uidB', 'y'), msg('uidB', 'z')],
    'dms/uidB_uidC/messages': [msg('uidC', 'q')]
  };
  const single = { 'avatars/uidA': { photo: 'p'.repeat(500) }, 'users/uidA': { displayName: 'Alice' } };
  const r = await measureUsage(fake(cols, { uids: ['uidA', 'uidB', 'uidC'], single }), {});
  assert.equal(r.perUser.uidA.messages, 2); assert.equal(r.perUser.uidB.messages, 1); assert.equal(r.perUser.uidC.messages, 0);
  assert.equal(r.perUser.uidA.dmMessages, 1); assert.equal(r.perUser.uidB.dmMessages, 2); assert.equal(r.perUser.uidC.dmMessages, 1);
  assert.ok(r.perUser.uidA.pictureBytes > 500 && r.perUser.uidB.pictureBytes === 0);
  assert.ok(r.perUser.uidA.profileBytes > DOC_OVERHEAD);
  const p = r.perUser.uidA; assert.equal(p.totalBytes, p.messageBytes + p.dmBytes + p.pictureBytes + p.profileBytes);
});

test('a person is never charged for a thread they are not part of', async () => {
  const cols = { 'dms/uidB_uidC/messages': [msg('uidA', 'forged: uid says A but the thread is B and C')] };
  const r = await measureUsage(fake(cols, { uids: ['uidA'] }), {});
  assert.equal(r.perUser.uidA.dmMessages, 0);
});

test('a collection that cannot be read is reported as skipped, and the rest is still measured', async () => {
  const cols = { 'rooms/everyone/messages': [msg('uidA', 'a')], 'users': [{ displayName: 'x' }] };
  const r = await measureUsage(fake(cols, { failOn: ['users'] }), {});
  assert.ok(r.totals.skipped.includes('users'));
  assert.equal(r.totals.areas.find(a => a.id === 'public').docs, 1);
  assert.equal(r.totals.areas.find(a => a.id === 'profiles').docs, 0);
});

test('only numbers and fixed ids leave the estimator: no message text', async () => {
  const secret = 'TOP-SECRET-MESSAGE-TEXT';
  const r = await measureUsage(fake({ 'rooms/everyone/messages': [msg('uidA', secret)], 'dms/uidA_uidB/messages': [msg('uidA', secret)] }, { uids: ['uidA'], single: { 'users/uidA': { displayName: secret } } }), {});
  assert.ok(!JSON.stringify(r).includes(secret));
});

test('people beyond the cap are not written', async () => {
  const uids = Array.from({ length: MAX_PEOPLE + 20 }, (_, i) => 'u' + i);
  const r = await measureUsage(fake({}, { uids }), {});
  assert.equal(Object.keys(r.perUser).length, MAX_PEOPLE);
});
