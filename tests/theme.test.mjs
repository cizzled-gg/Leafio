// node --test tests/theme.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, PRESET_IDS, ALL_VARS, cleanTheme, effectiveTheme, themeVars, contrast, shade, accentOk } from '../public/leafio-theme.js';

test('presets are fixed data: only known custom properties with colour values', () => {
  for (const [id, p] of Object.entries(PRESETS)) for (const [k, v] of Object.entries(p.vars)) {
    assert.match(k, /^--[a-z0-9-]+$/, id); assert.match(v, /^(#[0-9A-Fa-f]{6}|rgba\(255,255,255,0\.\d+\))$/, id + k);
  }
  assert.ok(ALL_VARS.includes('--amber') && ALL_VARS.includes('--bg-0'));
});
test('every preset keeps text readable on its background (WCAG AA 4.5:1)', () => {
  for (const [id, p] of Object.entries(PRESETS)) {
    const bg = p.vars['--bg-0'] || '#07080C', text = p.vars['--text'] || '#E8E6E1', text2 = p.vars['--text-2'] || '#A5A9B6';
    assert.ok(contrast(text, bg) >= 4.5, id + ' text'); assert.ok(contrast(text2, bg) >= 4.5, id + ' text-2');
    assert.ok(contrast(p.vars['--amber'] || '#E0A85C', bg) >= 3, id + ' accent');
  }
});
test('cleanTheme drops everything that is not a known preset or a #rrggbb accent', () => {
  assert.equal(cleanTheme(null), null); assert.equal(cleanTheme('x'), null); assert.equal(cleanTheme([]), null);
  assert.equal(cleanTheme({ preset: 'default', accent: null }), null);
  assert.equal(cleanTheme({ preset: 'evil; background:url(//x)', accent: 'red' }), null);
  assert.equal(cleanTheme({ preset: '__proto__' }), null);
  assert.deepEqual(cleanTheme({ preset: 'forest', accent: '#AABBCC' }), { preset: 'forest', accent: '#aabbcc' });
  assert.deepEqual(cleanTheme({ accent: '#112233' }), { preset: 'default', accent: '#112233' });
  assert.deepEqual(cleanTheme({ preset: 'plum', forced: true }), { preset: 'plum', accent: null, forced: true });
  assert.equal(accentOk('#12345'), false); assert.equal(accentOk('#12345g'), false);
});
test('precedence: a forced owner theme wins, otherwise yours, otherwise the owner default', () => {
  const g = { preset: 'midnight', forced: true }, gd = { preset: 'midnight' }, me = { preset: 'plum', accent: '#ffffff' };
  assert.equal(effectiveTheme(g, me).preset, 'midnight');
  assert.equal(effectiveTheme(gd, me).preset, 'plum');
  assert.equal(effectiveTheme(gd, null).preset, 'midnight');
  assert.deepEqual(effectiveTheme(null, null), { preset: 'default', accent: null });
  assert.deepEqual(effectiveTheme({ preset: 'bogus' }, { preset: 'bogus' }), { preset: 'default', accent: null });
});
test('an unreadable accent is ignored; a readable one also darkens the secondary accent', () => {
  assert.equal(themeVars({ preset: 'default', accent: '#0a0a0a' })['--amber'], undefined);          // near-black on a near-black page
  const v = themeVars({ preset: 'forest', accent: '#ff8800' });
  assert.equal(v['--amber'], '#ff8800'); assert.equal(v['--amber-2'], shade('#ff8800', -0.15)); assert.equal(v['--bg-0'], '#060B08');
  assert.deepEqual(themeVars({ preset: 'default', accent: null }), {});
});
test('shade stays a valid colour at the extremes', () => {
  assert.match(shade('#ffffff', 1), /^#[0-9a-f]{6}$/); assert.equal(shade('#000000', -1), '#000000'); assert.equal(shade('#808080', 0), '#808080');
});

// ---------- global thread background ----------
import { BACKGROUNDS, BACKGROUND_IDS, cleanBg } from '../public/leafio-theme.js';
test('thread backgrounds are constants: gradients only, no url(), no script-ish content', () => {
  assert.ok(BACKGROUND_IDS.length >= 3);
  for (const [id, b] of Object.entries(BACKGROUNDS)) {
    assert.match(id, /^[a-z]+$/);
    assert.match(b.css, /^(linear|radial)-gradient\(/, id);
    assert.ok(!/url\(|expression|javascript|@import|[;{}<>]/i.test(b.css), id);
  }
});
test('cleanBg only returns a known id from the owner document', () => {
  assert.equal(cleanBg({ bg: 'dusk' }), 'dusk');
  for (const bad of [null, undefined, {}, { bg: 'nope' }, { bg: 'url(https://evil)' }, { bg: 5 }, { bg: ['dusk'] }, { bg: '__proto__' }, { bg: 'constructor' }, { bg: 'toString' }, 'dusk'])
    assert.equal(cleanBg(bad), null, JSON.stringify(bad));
});
test('a global document with only a background does not change the colour theme', () => {
  assert.equal(cleanTheme({ bg: 'dusk' }), null);
  assert.deepEqual(effectiveTheme({ bg: 'dusk' }, null), { preset: 'default', accent: null });
});
