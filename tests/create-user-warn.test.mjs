// create-user.js needs credentials at import time, so confirmLoss() is cut out of the source text (same method as migrate-avatars.test.mjs).
// Proves the gate logic only; the Admin SDK calls were never run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../create-user.js', import.meta.url), 'utf8');
const start = src.indexOf('function confirmLoss'), end = src.indexOf('\n}\n', start) + 2;
assert.ok(start > 0 && end > start, 'confirmLoss not found');
const make = argv => { const out = { err: [], exit: null };
  const fn = new Function('process', 'console', src.slice(start, end) + '\nreturn confirmLoss;')({ argv, exit: c => { out.exit = c; throw new Error('exit'); } }, { error: m => out.err.push(m) });
  return { fn, out }; };

test('without --yes: stops with exit 1, says the DMs are lost, names the person, tells how to confirm', () => {
  const { fn, out } = make(['node', 'create-user.js', 'reset-key', 'alice']);
  assert.throws(() => fn('Resetting the DM key', 'alice'), /exit/);
  assert.equal(out.exit, 1);
  const t = out.err.join('\n'); assert.match(t, /@alice/); assert.match(t, /permanently unreadable/); assert.match(t, /--yes/); assert.match(t, /Nothing was changed/);
});
test('with --yes: returns true and does not exit', () => {
  const { fn, out } = make(['node', 'create-user.js', 'passwd', 'alice', 'a long passphrase here', '--yes']);
  assert.equal(fn('Resetting the password', 'alice'), true); assert.equal(out.exit, null); assert.equal(out.err.length, 0);
});
test('both destructive commands call the gate BEFORE touching anything', () => {
  for (const [name, firstWrite] of [['async function setPassword', 'auth.updateUser'], ['async function resetKey', 'resetIdentity(']]) {
    const a = src.indexOf(name), body = src.slice(a, src.indexOf('\n}\n', a));
    assert.ok(body.indexOf('confirmLoss(') > 0 && body.indexOf('confirmLoss(') < body.indexOf(firstWrite), name + ': gate must come first');
  }
});
