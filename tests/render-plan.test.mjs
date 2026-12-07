import test from 'node:test';
import assert from 'node:assert/strict';
import { planRender, msgSig } from '../public/leafio-safe.js';

const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => 'm' + (from + i));

test('append: one new row at the end redraws only that row', () => {
  assert.deepEqual(planRender(ids(10), ids(11)), { drop: 0, cut: 10 });
  assert.deepEqual(planRender(ids(10), ids(13)), { drop: 0, cut: 10 });
});
test('identical rows: null, so a refresh (key unlocked, etc.) still redraws everything', () => {
  assert.equal(planRender(ids(10), ids(10)), null);
});
test('a change in one of the last 3 rows redraws from there (own message: pending time then real time)', () => {
  const a = ids(10), b = [...ids(9), 'm9*'];
  assert.deepEqual(planRender(a, b), { drop: 0, cut: 9 });
  const c = [...ids(7), 'm7*', 'm8', 'm9'];
  assert.deepEqual(planRender(a, c), { drop: 0, cut: 7 });
});
test('a change in an older row: null (draw everything)', () => {
  const a = ids(10), b = [...a]; b[5] = 'm5*';
  assert.equal(planRender(a, b), null);
  const c = [...a]; c[6] = 'm6*';          // 4 from the end: still outside the tail
  assert.equal(planRender(a, c), null);
});
test('a deleted (tombstoned) newest row is a tail change', () => {
  const a = ids(10), b = [...a]; b[9] = 'm9-deleted';
  assert.deepEqual(planRender(a, b), { drop: 0, cut: 9 });
});
test('window slide: the oldest row left and a new one arrived', () => {
  assert.deepEqual(planRender(ids(300), ids(300, 1)), { drop: 1, cut: 299 });
  assert.deepEqual(planRender(ids(300), ids(300, 3)), { drop: 3, cut: 297 });
});
test('window slide combined with a tail change still works; too big a slide does not', () => {
  const next = [...ids(299, 1).slice(0, 298), 'm298*', 'm299']; // m298 changed
  assert.deepEqual(planRender(ids(300), ids(300, 1).map((x, i) => i === 298 ? 'm298*' : x)), { drop: 1, cut: 298 });
  assert.equal(planRender(ids(300), ids(300, 6)), null);
  assert.ok(next.length);
});
test('unrelated rows, empty lists, non-arrays: null', () => {
  assert.equal(planRender(ids(5), ids(5, 100)), null);
  assert.equal(planRender([], ids(3)), null);
  assert.equal(planRender(ids(3), []), null);
  assert.equal(planRender(null, ids(3)), null);
  assert.equal(planRender(ids(3), undefined), null);
});
test('rows removed from the end (a row vanished): the kept prefix stays, the rest is redrawn', () => {
  assert.deepEqual(planRender(ids(10), ids(9)), { drop: 0, cut: 9 });
  assert.equal(planRender(ids(10), ids(5)), null);                 // 5 gone: more than the tail
});
test('the plan never lets kept rows differ: every kept index matches', () => {
  const a = ids(50), b = [...ids(49, 1), 'x'];
  const p = planRender(a, b);
  assert.ok(p);
  for (let i = 0; i < p.cut; i++) assert.equal(a[p.drop + i], b[i]);
});
test('msgSig changes when any field changes and is stable otherwise', () => {
  const m = { id: 'a', uid: 'u', text: 'hi', createdAt: 5 };
  assert.equal(msgSig(m), msgSig({ ...m }));
  assert.notEqual(msgSig(m), msgSig({ ...m, text: 'hi!' }));
  assert.notEqual(msgSig(m), msgSig({ ...m, rev: 1 }));
  assert.notEqual(msgSig(m), msgSig({ ...m, deleted: true }));
  const c = {}; c.self = c;   // cannot be serialised: must not throw, must never look equal
  assert.notEqual(msgSig(c), msgSig(c));
});
