// Proves tools/rules-shape.mjs actually FAILS on the mismatches it claims to catch (a check that cannot fail is worse than none).
// Runs against the real firestore.rules. No emulator: this is the static cross-check, not a rules evaluation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRules, parseRules } from '../tools/rules-shape.mjs';

const RULES = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const SRV = { __sentinel: 'ts' }, DEL = { __sentinel: 'del' };
const w = (op, path, data, merge = false) => ({ op, path, data, merge });
const run = (writes, reads = []) => checkRules(RULES, writes, reads);
const bad = (writes, re, reads) => { const r = run(writes, reads); assert.ok(r.problems.some(p => re.test(p)), 'expected a problem matching ' + re + ', got: ' + JSON.stringify(r.problems)); };
const good = (writes, reads) => { const r = run(writes, reads); assert.deepEqual(r.problems, []); };

test('the real rules file parses into every collection the page uses', () => {
  const { nodes } = parseRules(RULES);
  const paths = nodes.map(n => n.full);
  for (const p of ['/users/{u}', '/dms/{threadId}/messages/{m}', '/rooms/everyone/messages/{m}', '/rooms/everyone/messages/{m}/votes/{voter}', '/config/rating', '/deletionLog/{id}', '/typing/{roomId}/who/{w}', '/profilePrivate/{u}'])
    assert.ok(paths.includes(p), 'missing ' + p + ' in ' + paths.join(' '));
});

test('well-formed writes pass', () => {
  good([
    w('add', 'rooms/everyone/messages/autoX', { uid: 'u1', createdAt: SRV, text: 'hi' }),
    w('add', 'rooms/everyone/messages/autoY', { uid: 'u1', createdAt: SRV, text: 'q?', poll: { opts: ['a', 'b'], closesAt: 1 } }),
    w('set', 'rooms/everyone/messages/m1/votes/u1', { opt: 0, at: SRV }),
    w('update', 'rooms/everyone/messages/m1', { text: 'edited', rich: [], rev: 1, editedAt: SRV }),
    w('update', 'rooms/everyone/messages/m1', { deleted: true, text: DEL, uid: DEL, rich: DEL, file: DEL, ct: DEL, iv: DEL, v: DEL, rev: DEL, editedAt: DEL }),
    w('set', 'deletionLog/autoZ', { by: 'u1', room: 'everyone', msgId: 'm1', at: SRV }),
    w('set', 'presence/u1', { mode: 'available', at: SRV }),
    w('set', 'users/u1', { mood: '😄', nameColor: '#A1b2C3' }, true),
  ], [{ kind: 'get', path: 'usernames/alice' }, { kind: 'get', path: 'config/rating' }, { kind: 'list', path: 'rooms/everyone/messages' }]);
});

test('PLANTED: a key the rules do not list is flagged', () => {
  bad([w('add', 'rooms/everyone/messages/autoX', { uid: 'u1', createdAt: SRV, text: 'hi', sticker: 'x' })], /key "sticker"/);
  bad([w('set', 'deletionLog/autoZ', { by: 'u1', room: 'everyone', msgId: 'm1', at: SRV, reason: 'spam' })], /key "reason"/);
  bad([w('update', 'rooms/everyone/messages/m1', { text: 'x', rev: 1, editedAt: SRV, poll: { opts: ['a', 'b'] } })], /key "poll"/);
});

test('PLANTED: a required key missing on create is flagged', () => {
  bad([w('add', 'rooms/everyone/messages/autoX', { uid: 'u1', createdAt: SRV })], /required key "text"/);
  bad([w('add', 'dms/a_b/messages/autoX', { uid: 'u1', createdAt: SRV, ct: 'c', iv: 'i' })], /required key "v"/);
});

test('PLANTED: client clock where the rules demand server time is flagged', () => {
  bad([w('add', 'rooms/everyone/messages/autoX', { uid: 'u1', createdAt: Date.now(), text: 'hi' })], /"createdAt" must be serverTimestamp/);
  bad([w('set', 'deletionLog/autoZ', { by: 'u1', room: 'r', msgId: 'm', at: Date.now() })], /"at" must be serverTimestamp/);
  bad([w('set', 'presence/u1', { mode: 'available', at: new Date().toISOString() })], /"at" must be serverTimestamp/);
});

test('PLANTED: a value that violates a literal pattern or list in the rules is flagged', () => {
  bad([w('set', 'users/u1', { nameColor: 'red' }, true)], /"nameColor" does not match/);
  bad([w('set', 'users/u1', { mood: '👍' }, true)], /"mood" = .* not in the rule's allowed list/);
  bad([w('set', 'presence/u1', { mode: 'busy', at: SRV })], /"mode" = "busy" is not in/);
});

test('PLANTED: writing where the rules say `if false`, or where no rule exists, is flagged', () => {
  bad([w('set', 'config/leafio', { x: 1 })], /if false|grant no/);
  bad([w('add', 'users/autoU', { displayName: 'x' })], /if false/);
  bad([w('delete', 'dms/a_b', undefined)], /if false/);
  bad([w('set', 'secretStuff/abc', { a: 1 })], /no rule matches/);
});

test('PLANTED: reading what the rules never allow is flagged', () => {
  bad([], /if false/, [{ kind: 'list', path: 'usernames' }]);
  bad([], /if false/, [{ kind: 'list', path: 'deletionLog' }]);
  bad([], /no rule matches/, [{ kind: 'get', path: 'adminOnly/x' }]);
});

test('an unparseable rules file is an error, not a silent pass', () => {
  assert.throws(() => checkRules("rules_version = '2';\nservice cloud.firestore { match /x/{y} { allow banana; } }", [], []), /unrecognised syntax/);
  assert.throws(() => checkRules("service cloud.firestore { match /x/{y} { allow read: if true; }", [], []), /unbalanced/);
});

test('comments and `;` or `//` inside strings do not confuse the parser', () => {
  const t = `rules_version = '2';
service cloud.firestore { match /databases/{database}/documents {
  // a comment with { braces } and allow read: if true;
  match /a/{x} { allow create: if request.resource.data.keys().hasOnly(['k', 'u']) && request.resource.data.u.matches('^https://[a-z;]+$'); } } }`;
  const ok = checkRules(t, [{ op: 'add', path: 'a/auto1', data: { k: 1, u: 'https://ab;c' } }]);
  assert.deepEqual(ok.problems, []);
  const no = checkRules(t, [{ op: 'add', path: 'a/auto1', data: { k: 1, u: 'http://x' } }]);
  assert.equal(no.problems.length, 1);
});
