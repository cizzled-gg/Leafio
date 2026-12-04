// The emoji module: every shipped entry is a real, short, old-enough emoji, and the helpers behave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { QUICK, CATEGORIES, EMOJI_CAP, RECENT_MAX, isReactable, addRecent, countAll } from '../public/leafio-emoji.js';
import { TOO_NEW } from '../tools/gen-emoji.mjs';

const all = [...QUICK, ...CATEGORIES.flatMap(c => c.list)];

test('the list is large (the owner asked for "many many more"): 900+ distinct emoji, 8 categories + 12 quick', () => {
  assert.ok(countAll() >= 900, 'only ' + countAll());
  assert.equal(CATEGORIES.length, 8);
  assert.equal(QUICK.length, 12);
  for (const c of CATEGORIES) assert.ok(c.list.length >= 70, c.id + ' has ' + c.list.length);
});
test('every entry is a valid RGI emoji (a real picture, not stray text)', () => {
  for (const e of all) assert.ok(/^\p{RGI_Emoji}$/v.test(e), 'not RGI: ' + e + ' ' + [...e].map(c => c.codePointAt(0).toString(16)).join('-'));
});
test('every entry fits the rules cap (16 characters) with room to spare (<= 8 UTF-16 units)', () => {
  for (const e of all) { assert.ok(isReactable(e), e); assert.ok(e.length <= 8, e); }
  assert.equal(EMOJI_CAP, 16);
});
test('nothing newer than Emoji 11.0 (low-end phones would show an empty box)', () => {
  for (const e of all) for (const ch of e) { const cp = ch.codePointAt(0); for (const [a, b] of TOO_NEW) assert.ok(cp < a || cp > b, 'too new: ' + e + ' U+' + cp.toString(16)); }
});
test('no duplicates inside the categories, no skin-tone modifiers, no flags', () => {
  const cat = CATEGORIES.flatMap(c => c.list); assert.equal(new Set(cat).size, cat.length);
  for (const e of all) for (const ch of e) { const cp = ch.codePointAt(0); assert.ok(!(cp >= 0x1F3FB && cp <= 0x1F3FF), 'skin tone in ' + e); assert.ok(!(cp >= 0x1F1E6 && cp <= 0x1F1FF), 'flag in ' + e); }
});
test('the original quick reactions are kept, in order', () => {
  assert.deepEqual(QUICK, ['👍', '👎', '❤️', '🔥', '😂', '😮', '😢', '🎉', '👀', '🙏', '💯', '✅']);
});
test('every entry survives the reaction document id scheme (hex code points joined by "-"), ids are unique', () => {
  const hex = e => [...e].map(c => c.codePointAt(0).toString(16)).join('-');
  const ids = all.map(hex); assert.equal(new Set(ids).size, new Set(all).size);
  for (const id of ids) assert.match(id, /^[0-9a-f]+(-[0-9a-f]+)*$/);
});
test('isReactable refuses empty, non-strings and over-long strings', () => {
  assert.equal(isReactable(''), false); assert.equal(isReactable(null), false); assert.equal(isReactable(5), false);
  assert.equal(isReactable('x'.repeat(17)), false); assert.equal(isReactable('👍'), true);
});
test('addRecent: newest first, no duplicates, capped, ignores junk', () => {
  let r = []; for (const e of ['👍', '🔥', '👍']) r = addRecent(r, e);
  assert.deepEqual(r, ['👍', '🔥']);
  for (const e of CATEGORIES[0].list) r = addRecent(r, e);
  assert.equal(r.length, RECENT_MAX);
  assert.deepEqual(addRecent(['👍'], ''), ['👍']);
  assert.deepEqual(addRecent(['👍'], 'x'.repeat(30)), ['👍']);
});
