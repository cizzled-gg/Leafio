// Self-test of tools/probe.mjs against tools/smoke/mock-probe-server.mjs. The probe is only worth running against a real project
// if it is known to (a) stay quiet on a secure server, (b) FAIL on a leaky one, (c) refuse to trust its own denials when its
// positive control fails. The mock stands in for Firestore's REST API; it is NOT Firebase and says nothing about the real rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';

const root = new URL('..', import.meta.url).pathname;
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
async function withMock(mode, fn) {
  const port = await freePort();
  const srv = spawn(process.execPath, ['tools/smoke/mock-probe-server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), MODE: mode }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 50)); } }
    return await fn(port);
  } finally { srv.kill(); }
}
async function probe(port, extra = []) {
  const base = `http://127.0.0.1:${port}`;
  const args = ['tools/probe.mjs', '--i-own-this-project', '--project', 'demo-leafio', '--key', 'AIzaFAKE', '--identity-base', base, '--securetoken-base', base, '--firestore-base', base,
    '--user', 'alice', '--password', 'pw', '--writes', '--no-key-scope', '--json', ...extra];
  let out, code = 0;
  try { out = (await promisify(execFile)(process.execPath, args, { cwd: root })).stdout; } catch (e) { out = e.stdout; code = e.code; }
  const rows = JSON.parse(out); const by = Object.fromEntries(rows.map(r => [r.id, r]));
  return { rows, by, code };
}
const D_CHECKS = ['D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13', 'D14', 'D15', 'D16', 'D17', 'D18', 'D19', 'D20', 'D21', 'D22', 'D23', 'D24', 'D26', 'D27', 'D28'];

test('secure server: every hostile-member check is refused, every positive control is accepted, exit 0', async () => {
  const r = await withMock('secure', p => probe(p));
  assert.equal(r.code, 0, JSON.stringify(r.rows.filter(x => x.verdict === 'FAIL')));
  for (const id of ['D0d', 'D20a', 'D23c', 'D23a', 'D26a', ...D_CHECKS]) assert.equal(r.by[id] && r.by[id].verdict, 'PASS', id + ': ' + JSON.stringify(r.by[id]));
  assert.equal(r.by.D25.verdict, 'INFO');
});

test('leaky server: the probe FAILS on the new surface (pins, profilePrivate, theme, edits, avatars) and on the old', async () => {
  const r = await withMock('leaky', p => probe(p));
  assert.equal(r.code, 1);
  for (const id of ['D3', 'D4', 'D5', 'D7', 'D11', 'D12', 'D15', 'D17', 'D19', 'D20', 'D21', 'D22', 'D23', 'D24', 'D26', 'D27', 'D28']) assert.equal(r.by[id] && r.by[id].verdict, 'FAIL', id + ': ' + JSON.stringify(r.by[id]));
});

test('if the positive control is refused the probe does NOT report passes: it stops with INCONCLUSIVE', async () => {
  const r = await withMock('nocommit', p => probe(p));
  assert.equal(r.by.D0d.verdict, 'INCONCLUSIVE');
  assert.ok(!r.rows.some(x => ['D4', 'D19', 'D23', 'D24', 'D26', 'D27'].includes(x.id)), 'attack checks must not run (and cannot pass) without a working positive control');
  assert.equal(r.code, 0);
});

test('a test account that is not authorised to run it is refused: --i-own-this-project is required', async () => {
  let code = 0; try { await promisify(execFile)(process.execPath, ['tools/probe.mjs', '--project', 'x', '--key', 'y'], { cwd: root }); } catch (e) { code = e.code; }
  assert.equal(code, 2);
});
