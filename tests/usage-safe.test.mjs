// node --test tests/usage-safe.test.mjs   (what the Statistics sheet is willing to draw)
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanUsage, cleanMyUsage, usageState, formatBytes, USAGE_AREAS } from '../public/leafio-safe.js';

test('formatBytes: plain units, sensible rounding, never NaN', () => {
  assert.equal(formatBytes(0), '0 B'); assert.equal(formatBytes(1023), '1023 B'); assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB'); assert.equal(formatBytes(5 * 1048576), '5 MB'); assert.equal(formatBytes(1073741824), '1 GB');
  for (const bad of [NaN, -5, Infinity, 'x', null, undefined, {}]) assert.equal(formatBytes(bad), '0 B');
});
test('cleanUsage keeps numbers and known areas only; labels come from the fixed table, never the document', () => {
  const u = cleanUsage({ usedBytes: 5e6, limitBytes: 1e9, docs: 10, areas: [
    { id: 'dms', bytes: 3e6, docs: 4, label: '<img src=x onerror=alert(1)>' }, { id: 'public', bytes: 1e6, docs: 2 },
    { id: '__proto__', bytes: 9 }, { id: '<b>', bytes: 9 }, null, 7, { id: 'constructor', bytes: 1 }], skipped: [] }, 1700000000000);
  assert.deepEqual(u.areas.map(a => a.id), ['dms', 'public']);
  assert.equal(u.areas[0].label, USAGE_AREAS.dms); assert.ok(!JSON.stringify(u).includes('onerror'));
  assert.equal(u.partial, false); assert.equal(u.asOfMs, 1700000000000);
});
test('cleanUsage: hostile or missing values become 0; a missing limit falls back to 1 GB; non-objects are refused', () => {
  assert.equal(cleanUsage(null), null); assert.equal(cleanUsage('x'), null); assert.equal(cleanUsage([]), null);
  const u = cleanUsage({ usedBytes: '5', limitBytes: -1, docs: NaN, areas: 'no', skipped: ['users'] }, undefined);
  assert.equal(u.usedBytes, 0); assert.equal(u.limitBytes, 1073741824); assert.equal(u.docs, 0); assert.deepEqual(u.areas, []); assert.equal(u.partial, true); assert.equal(u.asOfMs, 0);
  assert.equal(cleanUsage({ usedBytes: 1e30 }).usedBytes, 1e13);
});
test('cleanMyUsage keeps exactly seven numbers', () => {
  const m = cleanMyUsage({ messages: 3, messageBytes: 10, dmMessages: 2, dmBytes: 20, pictureBytes: 5, profileBytes: 6, totalBytes: 41, secret: 'x', handle: 'alice' }, 5);
  assert.deepEqual(Object.keys(m).sort(), ['asOfMs', 'dmBytes', 'dmMessages', 'messageBytes', 'messages', 'pictureBytes', 'profileBytes', 'totalBytes']);
  assert.equal(cleanMyUsage('x'), null);
});
test('usageState: percentage, free space, the 70 % warning, the 95 % full line, and stale after a week', () => {
  const day = 86400000, now = 100 * day;
  const t = o => ({ usedBytes: 0, limitBytes: 1000, asOfMs: now, ...o });
  assert.deepEqual(usageState(t({ usedBytes: 500 }), now), { pct: 50, freeBytes: 500, warn: false, full: false, ageDays: 0, stale: false });
  assert.equal(usageState(t({ usedBytes: 700 }), now).warn, true);
  assert.equal(usageState(t({ usedBytes: 950 }), now).full, true);
  assert.equal(usageState(t({ usedBytes: 2000 }), now).freeBytes, 0);
  assert.equal(usageState(t({ asOfMs: now - 8 * day }), now).stale, true);
  assert.equal(usageState(t({ asOfMs: now - 7 * day }), now).stale, false);
  assert.equal(usageState(t({ asOfMs: 0 }), now).stale, true);
});
