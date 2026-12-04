// node --test tests/safe.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderRich, cleanRuns, safeFileUrl, cleanFile, safePhoto, cleanEnvelope, cleanQuote, extractRuns, esc, cleanAvatarDoc, resolveAvatar } from '../public/leafio-safe.js';

test('plain text is escaped', () => {
  assert.equal(renderRich('<img src=x onerror=alert(1)>', null), '&lt;img src=x onerror=alert(1)&gt;');
});

test('quotes inside URLs cannot break out of the href attribute', () => {
  const h = renderRich('http://x.com/"onmouseover="alert(1)', null);
  assert.ok(!/href="[^"]*"[^>]*onmouseover/.test(h));
  assert.ok(h.includes('&quot;'));
});

test('linkify keeps sentence punctuation as text after the link (it used to be deleted)', () => {
  const a = u => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`;
  assert.equal(renderRich('See https://example.com/page.', null), 'See ' + a('https://example.com/page') + '.');
  assert.equal(renderRich('a https://x.org, b https://y.org!', null), 'a ' + a('https://x.org') + ', b ' + a('https://y.org') + '!');
  assert.equal(renderRich('(see https://example.com/x)', null), '(see ' + a('https://example.com/x') + ')');
  assert.equal(renderRich('https://en.wikipedia.org/wiki/Foo_(bar)', null), a('https://en.wikipedia.org/wiki/Foo_(bar)'));
  assert.equal(renderRich('(https://en.wikipedia.org/wiki/Foo_(bar))', null), '(' + a('https://en.wikipedia.org/wiki/Foo_(bar)') + ')');
  assert.equal(renderRich('really?? https://example.com/q?', null), 'really?? ' + a('https://example.com/q') + '?');
  assert.equal(renderRich('see https://.', null), 'see https://.');          // only a scheme left: stays plain text
});

test('linkify never links non-http schemes and never breaks out of the attribute', () => {
  assert.ok(!renderRich('javascript:alert(1) data:text/html,<b>x</b> ftp://x.org', null).includes('<a '));
  const h = renderRich('https://x.com/"><img src=x onerror=alert(1)>', null);
  assert.ok(!h.includes('<img'), h);                                       // the tag is escaped text, not an element
});

test('poison pills no longer throw (L-05)', () => {
  for (const bad of [[null], [5], ['x'], 'abc', {}, [{ t: { toString: 1 } }], [{ t: ['<b>'] }], [undefined, { t: 'ok' }], [[]]]) {
    assert.doesNotThrow(() => renderRich('body', bad));
  }
  assert.equal(renderRich('body', [null]), 'body');                       // falls back to the plain body
  assert.equal(renderRich('', [null, { t: 'ok' }]), 'ok');
});

test('run count and run length are capped', () => {
  const many = Array.from({ length: 5000 }, () => ({ t: 'a' }));
  assert.equal(cleanRuns(many).length, 400);
  assert.equal(cleanRuns([{ t: 'x'.repeat(100000) }])[0].t.length, 8000);
});

test('style values are whitelisted', () => {
  const h = renderRich('', [{ t: 'x', c: 'red;background:url(//evil)', f: 'Evil', sz: 99, b: 1 }]);
  assert.equal(h, '<span style="font-weight:700">x</span>');
  assert.equal(renderRich('', [{ t: 'x', c: '#12abEF' }]), '<span style="color:#12abEF">x</span>');
});

test('attachment links: only https wormhole.app (L-04)', () => {
  assert.ok(safeFileUrl('https://wormhole.app/abc#key'));
  assert.ok(safeFileUrl('https://eu.wormhole.app/abc'));
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://wormhole.app/x', 'https://evil.com/wormhole.app',
                     'https://wormhole.app.evil.com/x', 'https://user:pw@wormhole.app/x', 'https://evilwormhole.app/x', 5, null, 'x'.repeat(3000)])
    assert.equal(safeFileUrl(bad), null, String(bad).slice(0, 40));
});

test('cleanFile marks bad attachments invalid instead of linking them', () => {
  assert.equal(cleanFile(undefined), null);
  assert.deepEqual(cleanFile({ url: 'javascript:alert(1)' }), { invalid: true });
  assert.deepEqual(cleanFile([1]), { invalid: true });
  const f = cleanFile({ url: 'https://wormhole.app/a', name: 5, size: { a: 1 }, expiresAt: 'x', uses: -3 });
  assert.deepEqual(f, { url: 'https://wormhole.app/a', name: 'file', size: '', expiresAt: 0, uses: 0 });
});

test('avatars: inline JPEG data only, bounded (L-08)', () => {
  assert.ok(safePhoto('data:image/jpeg;base64,/9j/4AAQSkZJRg=='));
  for (const bad of ['https://evil.example/x.png', 'data:image/svg+xml;base64,AAAA', 'javascript:alert(1)', '', null, 5,
                     'data:image/jpeg;base64,' + 'A'.repeat(80000)])
    assert.equal(safePhoto(bad), null);
});

test('envelope cleaning', () => {
  assert.deepEqual(cleanEnvelope(null), { b: '', r: null, f: null, q: null });
  assert.deepEqual(cleanEnvelope([1]), { b: '', r: null, f: null, q: null });
  const e = cleanEnvelope({ b: 'hi', r: [null], f: { url: 'javascript:1' } });
  assert.deepEqual(e, { b: 'hi', r: null, f: { invalid: true }, q: null });
});

test('esc handles non-strings', () => { assert.equal(esc(null), ''); assert.equal(esc(5), '5'); });

test('reply references carry only an id and an author', () => {
  assert.deepEqual(cleanQuote({ id: 'abc', uid: 'u1', t: 'secret text that must not be kept' }), { id: 'abc', uid: 'u1' });
  for (const bad of [null, 5, 'x', [], {}, { id: '', uid: 'u' }, { id: 'a' }, { id: 5, uid: 'u' }, { id: 'a'.repeat(41), uid: 'u' }])
    assert.equal(cleanQuote(bad), null);
  assert.deepEqual(cleanEnvelope({ b: 'x', q: { id: 'm1', uid: 'u2' } }).q, { id: 'm1', uid: 'u2' });
});

// ---- extractRuns on node-like trees (what the composer produces) ----
const T = v => ({ nodeType: 3, nodeValue: v });
const E = (tagName, children = [], extra = {}) => ({ nodeType: 1, tagName, childNodes: children, style: {}, dataset: {}, ...extra });
const root = children => ({ childNodes: children });

test('composer: plain text is not "rich"', () => {
  assert.deepEqual(extractRuns(root([T('hello')])), { text: 'hello', rich: null });
});
test('composer: bold/italic/underline/strike via tags and via inline styles', () => {
  const r = extractRuns(root([T('a '), E('B', [T('b')]), T(' '), E('I', [T('i')]), E('U', [T('u')]), E('STRIKE', [T('s')]),
    E('SPAN', [T('x')], { style: { fontWeight: '700' } }), E('SPAN', [T('y')], { style: { textDecoration: 'underline line-through' } })]));
  assert.equal(r.text, 'a b iusxy');
  assert.deepEqual(r.rich.map(x => [x.t, !!x.b, !!x.i, !!x.u, !!x.st]),
    [['a ', false, false, false, false], ['b', true, false, false, false], [' ', false, false, false, false], ['i', false, true, false, false],
     ['u', false, false, true, false], ['s', false, false, false, true], ['x', true, false, false, false], ['y', false, false, true, true]]);
});
test('composer: font, size and colour from the data attributes the toolbar sets', () => {
  const r = extractRuns(root([E('SPAN', [T('big')], { dataset: { size: '3', color: '#aabbcc', font: 'Lobster' } }), T(' plain')]));
  assert.deepEqual(r.rich[0], { t: 'big', sz: 3, c: '#aabbcc', f: 'Lobster' });
  assert.equal(renderRich(r.text, r.rich), '<span style="font-family:\'Lobster\', sans-serif;font-size:19.5px;color:#aabbcc">big</span> plain');
});
test('composer: nested spans (re-styling a styled selection) resolve to the innermost value', () => {
  const inner = E('SPAN', [T('x')], { dataset: { color: '#112233' } });
  const outer = E('SPAN', [inner], { dataset: { color: '#445566', size: '1' } });
  assert.deepEqual(extractRuns(root([outer])).rich, [{ t: 'x', c: '#112233', sz: 1 }]);
});
test('composer: line breaks and block elements become newlines; size M alone is not styling', () => {
  const r = extractRuns(root([T('one'), E('BR'), T('two'), E('DIV', [T('three')])]));
  assert.equal(r.text, 'one\ntwo\nthree');
  assert.equal(r.rich, null);
  assert.equal(extractRuns(root([E('SPAN', [T('m')], { dataset: { size: '2' } })])).rich, null);
});
test('composer: runs survive the full send -> render round trip', () => {
  const r = extractRuns(root([E('B', [T('bold')]), T(' and '), E('SPAN', [T('red')], { dataset: { color: '#ff0000' } })]));
  assert.equal(renderRich(r.text, cleanRuns(r.rich)), '<span style="font-weight:700">bold</span> and <span style="color:#ff0000">red</span>');
});

import { cleanLinks, cleanAvail, availabilityText } from '../public/leafio-safe.js';
test('private links are cleaned, deduplicated and capped', () => {
  assert.deepEqual(cleanLinks([{ game: ' Chess ', handle: 'bob', visibility: 'mutuals' }, { game: 'chess', handle: 'BOB' }, null, 5, { game: 'x' }, { handle: 'y' }]), [{ game: 'Chess', handle: 'bob' }]);
  assert.equal(cleanLinks(Array.from({ length: 30 }, (_, i) => ({ game: 'g' + i, handle: 'h' }))).length, 12);
  assert.deepEqual(cleanLinks('nope'), []);
  assert.equal(cleanLinks([{ game: 'g'.repeat(100), handle: 'h'.repeat(100) }])[0].game.length, 28);
});
test('availability: validated, expires with the day, shown in the VIEWER time zone', () => {
  const a = { day: '2026-11-24', from: '18:00', to: '20:30', tz: 540 };                        // author in Tokyo (UTC+9)
  const noonTokyo = Date.UTC(2026, 10, 24, 3, 0);                                               // 12:00 on the 24th in Tokyo
  assert.equal(availabilityText(a, noonTokyo, 0), '09:00 – 11:30');                             // viewer in UTC
  assert.equal(availabilityText(a, noonTokyo, -300), '04:00 – 06:30');                          // viewer in New York (UTC-5)
  assert.equal(availabilityText(a, noonTokyo, 540), '18:00 – 20:30');                           // same zone
  assert.equal(availabilityText(a, Date.UTC(2026, 10, 25, 3, 0), 0), null);                     // next day in the author's zone: gone
  assert.equal(availabilityText(a, Date.UTC(2026, 10, 23, 3, 0), 0), null);                     // not yet
  for (const bad of [null, 5, { day: 'x', from: '18:00', to: '19:00', tz: 0 }, { ...a, from: '25:00' }, { ...a, to: '7pm' }, { ...a, tz: 99999 }, { ...a, tz: 1.5 }])
    assert.equal(cleanAvail(bad), null);
});

import { fontStack, FONTS } from '../public/leafio-safe.js';
test('fontStack quotes only the family, never the generic keyword (Georgia / Courier New used to fall back to sans-serif)', () => {
  assert.equal(fontStack('Inter'), "'Inter', sans-serif");
  assert.equal(fontStack('Georgia'), "'Georgia', serif");
  assert.equal(fontStack('Courier New'), "'Courier New', monospace");
  assert.equal(fontStack('not-a-font'), "'Inter', sans-serif");           // unknown names never reach CSS
  for (const [name] of FONTS) assert.doesNotMatch(fontStack(name), /'[^']*,[^']*'/, name);   // no quoted "a, b" pseudo-family
});

// ---------- polls and the login rating ----------
import { cleanPoll, pollIsOpen, tallyVotes, cleanRating, POLL } from '../public/leafio-safe.js';

test('cleanPoll accepts 2-6 short text options and an optional numeric close time, nothing else', () => {
  assert.deepEqual(cleanPoll({ opts: ['a', 'b'] }), { opts: ['a', 'b'], closesAt: null });
  assert.deepEqual(cleanPoll({ opts: ['a', 'b', 'c', 'd', 'e', 'f'], closesAt: 5 }), { opts: ['a', 'b', 'c', 'd', 'e', 'f'], closesAt: 5 });
  for (const bad of [null, undefined, 'x', 5, [], {}, { opts: 'ab' }, { opts: ['a'] }, { opts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
    { opts: ['a', ''] }, { opts: ['a', '   '] }, { opts: ['a', 5] }, { opts: ['a', null] }, { opts: ['a', ['b']] }, { opts: ['a', 'x'.repeat(POLL.MAX_OPT + 1)] }])
    assert.equal(cleanPoll(bad), null, JSON.stringify(bad));
  assert.equal(cleanPoll({ opts: ['a', 'b'], closesAt: 'soon' }).closesAt, null);
  assert.equal(cleanPoll({ opts: ['a', 'b'], closesAt: Infinity }).closesAt, null);
  assert.equal(cleanPoll({ opts: ['a', 'b'], closesAt: -1 }).closesAt, null);
});
test('pollIsOpen: no close time = open; closed once the time has passed', () => {
  assert.equal(pollIsOpen({ closesAt: null }, 10), true);
  assert.equal(pollIsOpen({ closesAt: 11 }, 10), true);
  assert.equal(pollIsOpen({ closesAt: 10 }, 10), false);
  assert.equal(pollIsOpen({ closesAt: 9 }, 10), false);
});
test('tallyVotes counts one vote per voter, ignores invalid indexes, finds my vote', () => {
  const poll = { opts: ['a', 'b', 'c'] };
  const t = tallyVotes(poll, new Map([['u1', 0], ['u2', 0], ['u3', 2], ['me', 1], ['x', 3], ['y', -1], ['z', 1.5], ['w', '1'], ['v', null]]), 'me');
  assert.deepEqual(t, { counts: [2, 1, 1], total: 4, mine: 1 });
  assert.deepEqual(tallyVotes(poll, {}, 'me'), { counts: [0, 0, 0], total: 0, mine: null });
  assert.deepEqual(tallyVotes(poll, { u1: 2 }, 'u1'), { counts: [0, 0, 1], total: 1, mine: 2 });
  assert.deepEqual(tallyVotes(poll, null, 'me'), { counts: [0, 0, 0], total: 0, mine: null });
});
test('cleanRating keeps 0-5, one decimal, a count and a short label; drops everything else', () => {
  assert.deepEqual(cleanRating({ value: 4.66, count: 23, label: 'from our testers' }), { value: 4.7, count: 23, label: 'from our testers' });
  assert.deepEqual(cleanRating({ value: 0 }), { value: 0, count: null, label: '' });
  assert.equal(cleanRating({ value: 5, label: 'x'.repeat(100) }).label.length, 40);
  assert.equal(cleanRating({ value: 3, count: -1 }).count, null);
  assert.equal(cleanRating({ value: 3, count: 1.5 }).count, null);
  for (const bad of [null, 4, 'x', [], {}, { value: '4' }, { value: 5.1 }, { value: -0.1 }, { value: NaN }, { value: Infinity }]) assert.equal(cleanRating(bad), null, JSON.stringify(bad));
});

/* ---------- avatars/{uid}: cleanAvatarDoc + resolveAvatar ---------- */
const J1 = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', J2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRh==';

test('cleanAvatarDoc keeps two inline JPEGs and nothing else', () => {
  assert.deepEqual(cleanAvatarDoc({ photo: J1, photo2: J2, updatedAt: 1, extra: 'x' }), { photo: J1, photo2: J2, has: true });
  assert.deepEqual(cleanAvatarDoc({ photo: J1 }), { photo: J1, photo2: null, has: true });
});

test('cleanAvatarDoc refuses URLs, scripts, other image types and oversized values', () => {
  const bad = ['https://evil.example/p.png', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PGI+', J1 + '"onerror="x', 'data:image/jpeg;base64,' + 'A'.repeat(70000), 5, {}, []];
  for (const b of bad) assert.deepEqual(cleanAvatarDoc({ photo: b, photo2: b }), { photo: null, photo2: null, has: true }, String(b).slice(0, 40));
});

test('cleanAvatarDoc: a missing document is "has: false", a non-object is treated as missing', () => {
  for (const d of [null, undefined, 'str', 7, []]) assert.deepEqual(cleanAvatarDoc(d), { photo: null, photo2: null, has: false });
  assert.equal(cleanAvatarDoc({}).has, true);                    // an existing but empty document still counts as the member's choice
});

test('resolveAvatar: while loading, or without an avatars document, the legacy users.photo is shown (no second picture)', () => {
  assert.deepEqual(resolveAvatar(undefined, J1), { photo: J1, photo2: null });
  assert.deepEqual(resolveAvatar(cleanAvatarDoc(null), J1), { photo: J1, photo2: null });
  assert.deepEqual(resolveAvatar({ photo: null, photo2: null, has: false, failed: true }, J1), { photo: J1, photo2: null });
  assert.deepEqual(resolveAvatar(undefined, 'https://evil.example/p.png'), { photo: null, photo2: null });
});

test('resolveAvatar: once the avatars document exists it is the only source, so a removed picture stays removed', () => {
  assert.deepEqual(resolveAvatar(cleanAvatarDoc({ photo: J2, photo2: J1 }), J1), { photo: J2, photo2: J1 });
  assert.deepEqual(resolveAvatar(cleanAvatarDoc({ photo: null, photo2: null }), J1), { photo: null, photo2: null });
  assert.deepEqual(resolveAvatar(cleanAvatarDoc({ photo2: J2 }), J1), { photo: null, photo2: J2 });
});
