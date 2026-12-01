// Tests the LOGIC of tools/setup-preview.sh against a fake Firebase CLI (a shell script that logs its calls and fakes the answers).
// What this proves: it refuses the live project and main/master, patches only the firebaseConfig block, is safe to run twice, stops
// instead of claiming success when a step fails, and never mentions the live project id to the CLI.
// What it does NOT prove: that the real Firebase CLI accepts these commands and flags (never run against real Firebase).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, cpSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const FAKE = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
S="$FAKE_STATE"
case "$1" in
  login:list) [ "\${FAKE_LOGGED_IN:-1}" = 1 ] && echo "Logged in as test@example.com" || echo "No authorized accounts"; exit 0;;
  login) touch "$S/loggedin"; exit 0;;
  projects:list) if [ "\${FAKE_HAS_PROJECT:-1}" = 1 ] || [ -f "$S/project" ]; then printf '│ Test │ %s │ 123 │\\n' "$FAKE_PID"; fi; exit 0;;
  projects:create) [ "\${FAKE_CREATE_FAILS:-0}" = 1 ] && exit 1; touch "$S/project"; exit 0;;
  apps:list) if [ "\${FAKE_HAS_APP:-0}" = 1 ] || [ -f "$S/app" ]; then echo "│ Leafio preview │ 1:123456789:web:abcdef0123 │ WEB │"; fi; exit 0;;
  apps:create) touch "$S/app"; exit 0;;
  apps:sdkconfig) cat <<CFG
// Copy and paste this into your JavaScript code to initialize the Firebase SDK.
firebase.initializeApp({
  "projectId": "\${FAKE_CFG_PID:-$FAKE_PID}",
  "appId": "1:123456789:web:abcdef0123",
  "storageBucket": "\${FAKE_PID}.firebasestorage.app",
  "apiKey": "AIzaFAKEKEYFAKEKEYFAKEKEYFAKEKEYFAKEKEY",
  "authDomain": "\${FAKE_PID}.firebaseapp.com",
  "messagingSenderId": "123456789"
});
CFG
    exit 0;;
  firestore:databases:list) if [ -f "$S/db" ]; then echo "projects/x/databases/(default)"; fi; exit 0;;
  firestore:databases:create) touch "$S/db"; exit 0;;
  deploy) [ "\${FAKE_RULES_FAIL:-0}" = 1 ] && case "$*" in *"--only firestore"*) exit 1;; esac; exit 0;;
esac
exit 0
`;
function sandbox(branch = 'experiment') {
  const dir = mkdtempSync(path.join(tmpdir(), 'leafio-setup-'));
  cpSync(path.join(root, 'public'), path.join(dir, 'public'), { recursive: true });
  for (const f of ['firebase.preview.json', 'firestore.rules', 'firestore.indexes.json']) cpSync(path.join(root, f), path.join(dir, f));
  mkdirSync(path.join(dir, 'tools')); cpSync(path.join(root, 'tools/setup-preview.sh'), path.join(dir, 'tools/setup-preview.sh'));
  writeFileSync(path.join(dir, 'fake-fb.sh'), FAKE); chmodSync(path.join(dir, 'fake-fb.sh'), 0o755); mkdirSync(path.join(dir, 'state'));
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir });
  git('init', '-q', '-b', branch); git('add', '-A'); git('commit', '-q', '-m', 'start');
  return dir;
}
function run(dir, pid, env = {}) {
  const log = path.join(dir, 'calls.log');
  const r = spawnSync('bash', ['tools/setup-preview.sh', ...(pid === undefined ? [] : [pid])], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, FIREBASE_CMD: 'bash ' + path.join(dir, 'fake-fb.sh'), FAKE_LOG: log, FAKE_STATE: path.join(dir, 'state'), FAKE_PID: pid || '', TMPDIR: dir, ...env } });
  return { ...r, calls: existsSync(log) ? readFileSync(log, 'utf8') : '', app: readFileSync(path.join(dir, 'public/app.js'), 'utf8') };
}
const CONFIG_BLOCK = /const firebaseConfig = \{[\s\S]*?\n\};/;
const original = readFileSync(path.join(root, 'public/app.js'), 'utf8');

test('happy path: points the page at the new project, creates what is missing, deploys rules + auth, lists the manual steps', () => {
  const d = sandbox(); const r = run(d, 'my-test-123', { FAKE_HAS_PROJECT: '0' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.app, /projectId: "my-test-123"/); assert.match(r.app, /apiKey: "AIzaFAKEKEY/); assert.match(r.app, /appId: "1:123456789:web:abcdef0123"/);
  assert.equal(r.app.replace(CONFIG_BLOCK, ''), original.replace(CONFIG_BLOCK, ''), 'only the firebaseConfig block may change');
  for (const c of ['projects:create my-test-123', 'apps:create WEB', 'firestore:databases:create (default) --location=eur3 --project my-test-123',
    'deploy --only firestore --config firebase.preview.json --project my-test-123', 'deploy --only auth --config firebase.preview.json --project my-test-123'])
    assert.ok(r.calls.includes(c), 'missing call: ' + c + '\n' + r.calls);
  assert.ok(!r.calls.includes('free-chat-interface'), 'the live project id must never reach the CLI');
  assert.match(r.stdout, /STILL TO DO BY HAND/); assert.match(r.stdout, /UNTICK "Enable create \(sign-up\)"/);
});

test('refuses the LIVE project id, a malformed id, and a missing id, and changes nothing', () => {
  for (const pid of ['free-chat-interface', 'ab', 'Has_Caps', undefined]) {
    const d = sandbox(); const r = run(d, pid);
    assert.notEqual(r.status, 0, String(pid)); assert.equal(r.app, original); assert.equal(r.calls, '', 'no CLI call may happen: ' + pid);
  }
});

test('refuses to run on main or master (it edits public/app.js)', () => {
  for (const b of ['main', 'master']) { const d = sandbox(b); const r = run(d, 'my-test-123'); assert.notEqual(r.status, 0); assert.match(r.stderr, /experiment branch/); assert.equal(r.app, original); assert.equal(r.calls, ''); }
});

test('running it twice is safe: the second run creates nothing and leaves app.js identical', () => {
  const d = sandbox(); const first = run(d, 'my-test-123', { FAKE_HAS_PROJECT: '0' }); assert.equal(first.status, 0);
  writeFileSync(path.join(d, 'calls.log'), '');
  const second = run(d, 'my-test-123', { FAKE_HAS_PROJECT: '0' });
  assert.equal(second.status, 0, second.stdout + second.stderr); assert.equal(second.app, first.app);
  for (const c of ['projects:create', 'apps:create', 'firestore:databases:create']) assert.ok(!second.calls.includes(c), c + ' must not run twice');
});

test('if the project cannot be created it stops with the console instructions and edits nothing', () => {
  const d = sandbox(); const r = run(d, 'my-test-123', { FAKE_HAS_PROJECT: '0', FAKE_CREATE_FAILS: '1' });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /console\.firebase\.google\.com/); assert.equal(r.app, original); assert.ok(!r.calls.includes('deploy'));
});

test('if publishing the rules fails it does NOT claim success', () => {
  const d = sandbox(); const r = run(d, 'my-test-123', { FAKE_RULES_FAIL: '1' });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /Publishing the rules failed/); assert.ok(!/DONE by the script/.test(r.stdout));
});

test('a CLI config that belongs to another project is refused and app.js stays as it was', () => {
  const d = sandbox(); const r = run(d, 'my-test-123', { FAKE_CFG_PID: 'some-other-project' });
  assert.notEqual(r.status, 0); assert.equal(r.app, original); assert.ok(!r.calls.includes('deploy'));
});

test('if Email/Password cannot be switched on by the CLI it says so and still lists everything else', () => {
  const d = sandbox();
  writeFileSync(path.join(d, 'fake-fb.sh'), readFileSync(path.join(d, 'fake-fb.sh'), 'utf8').replace('deploy) [', 'deploy) case "$*" in *"--only auth"*) exit 1;; esac; ['));
  const r = run(d, 'my-test-123'); assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /NOT done: Email\/Password sign-in/); assert.match(r.stdout, /STILL TO DO BY HAND/);
});
