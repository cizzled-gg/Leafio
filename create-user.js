// Run on YOUR machine or in a GitHub Codespace — never on GitHub Pages.
// Creates the handle/password pairs you hand out. Nobody can self-register.
//
// CREDENTIAL SETUP — pick ONE.
//
// Option A (recommended in Codespaces): encrypted secret, no file on disk
//   1. Firebase Console -> Project settings -> Service accounts ->
//      "Generate new private key" -> a .json downloads.
//   2. GitHub -> avatar -> Settings -> Codespaces -> Secrets -> New secret.
//      Name:  FIREBASE_SERVICE_ACCOUNT_JSON
//      Value: the ENTIRE contents of that .json
//      Repository access: select this repo.
//   3. Stop and restart the Codespace so it is injected as an env var.
//      Nothing is written to disk, so there is no file to leak or clean up.
//
// Option B (local machine): save the key as serviceAccountKey.json here.
//   It is already in .gitignore. Never commit it.
//
// Usage:
//   npm install
//   node create-user.js add alice "a long passphrase"
//   node create-user.js list
//   node create-user.js passwd alice "a new passphrase" --yes   (also resets their DM key: old DMs are lost; --yes is required)
//   node create-user.js reset-key alice --yes                   (new DM key, password unchanged; old DMs are lost; --yes is required)
//   node create-user.js usage [--limit-mb 1024]            (v1.7: measure the database for the Statistics sheet; estimates; run about weekly)
//   node create-user.js owner add alice | diag-keygen | diag-purge [--days N]   (v1.7: sealed error reports; see docs/ERROR_CODES.md)
//   node create-user.js purge-expired                      (v1.8: delete incognito messages whose hour is over)
//   node create-user.js disable alice / enable alice      (revocation switch, signs them out everywhere)
//   node create-user.js remove alice
//   node create-user.js migrate        <- run ONCE if you had accounts from the old script
//   node create-user.js migrate-keys   <- run ONCE after deploying the hardened rules (see docs/CHANGES.md)
//   node create-user.js migrate-members <- run ONCE: gives every existing account the `member` claim the rules now require
//   node create-user.js migrate-avatars [strip]   <- Mk 2.5: copy users/{uid}.photo into avatars/{uid}; `strip` then removes the old copy
//   node create-user.js flag leafio off "Maintenance until 18:00"   (remote switch read by the game; `on` re-enables)
//   node create-user.js link alice bob / unlink alice bob            (mutual follow without the request dance: for test accounts)

import { readFileSync, existsSync } from 'fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { PRESET_IDS, accentOk, BACKGROUND_IDS } from './public/leafio-theme.js';
import { safePhoto } from './public/leafio-safe.js';
import { measureUsage } from './tools/usage-core.mjs';
import { generateOwnerKey } from './public/leafio-crypto.js';

function loadCredential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON_V2) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON_V2);
  }
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  }
  const filePath = new URL('./serviceAccountKey.json', import.meta.url);
  if (existsSync(filePath)) return JSON.parse(readFileSync(filePath));
  console.error(
    'No credential found. Set the FIREBASE_SERVICE_ACCOUNT_JSON_V2 Codespaces secret ' +
    '(recommended) or place serviceAccountKey.json next to this script. ' +
    'See the comment block at the top of this file.'
  );
  process.exit(1);
}

initializeApp({ credential: cert(loadCredential()) });
const auth = getAuth();
const db = getFirestore();

// Must match EMAIL_SUFFIX in public/app.js. Do not change it once accounts exist —
// it is baked into every account's login email.
const EMAIL_SUFFIX = '@wire.local';

const [, , cmd, a, b] = process.argv;
const clean = s => String(s || '').trim().toLowerCase();
const MIN_PASSWORD = 12;     // it also locks the DM key; must match MIN_PASSWORD in public/app.js

// custom claims are replaced as a whole by the Admin SDK, so always merge into what is there (member + mod)
async function patchClaims(uid, patch) {
  const u = await auth.getUser(uid);
  await auth.setCustomUserClaims(uid, { ...(u.customClaims || {}), ...patch });
}

// Forget the account's DM identity (public key + password-locked private key). The next login on the
// website generates a fresh one, and everyone who talked to them sees a visible "key changed" warning.
async function resetIdentity(uid) {
  await db.collection('userSecrets').doc(uid).delete().catch(() => {});
  await db.collection('users').doc(uid).update({
    publicKey: FieldValue.delete(),
    wrappedPrivateKey: FieldValue.delete(),
    keyCreatedAt: FieldValue.delete()
  }).catch(() => {});
}
async function uidOf(handle) {
  const h = clean(handle);
  const snap = await db.collection('usernames').doc(h).get();
  const email = snap.exists ? snap.data().loginEmail : h + EMAIL_SUFFIX;
  return (await auth.getUserByEmail(email)).uid;
}

async function addUser(handle, password) {
  const h = clean(handle);
  if (!/^[a-z0-9._-]{2,24}$/.test(h)) {
    console.error('Handle must be 2-24 chars: lowercase letters, numbers, dot, underscore, hyphen.');
    process.exit(1);
  }
  if (!password || password.length < MIN_PASSWORD) {
    console.error(`Password must be at least ${MIN_PASSWORD} characters. It also locks their DM key, so longer is genuinely better.`);
    process.exit(1);
  }
  const email = h + EMAIL_SUFFIX;
  const user = await auth.createUser({ email, password, displayName: h });
  await patchClaims(user.uid, { member: true });                // the rules only admit accounts that carry this claim

  await db.collection('users').doc(user.uid).set({
    username: h,
    displayName: null,
    bio: '',
    status: '',
    nameFont: 'Inter',
    nameColor: '#E8E6E1',
    gameLinks: [],
    photo: null,
    online: false,
    createdAt: new Date()
  });
  // handle -> login email map, so they can change their handle later without
  // breaking login (the login email itself never changes)
  await db.collection('usernames').doc(h).set({ uid: user.uid, loginEmail: email });

  console.log(`Created @${h}.`);
  console.log('Give them the handle and password directly — not through this repo.');
  console.log('They should change the password in Settings -> Security on first login;');
  console.log('after that you will no longer know it, which is the point.');
}

// v1.6.0 (R2): two commands make a person's old DMs permanently unreadable. They now stop first and say so; --yes at the end confirms.
function confirmLoss(what, handle) {
  if (process.argv.includes('--yes')) return true;
  console.error(`STOP: ${what} for @${handle} makes their existing encrypted DMs permanently unreadable (no recovery exists),`);
  console.error('and their contacts will see a "key changed" warning. The #everyone channel is unaffected. Nothing was changed.');
  console.error('To go ahead, run the same command again with  --yes  at the end.');
  process.exit(1);
}

async function setPassword(handle, password) {
  const h = clean(handle);
  if (!password || password.length < MIN_PASSWORD) { console.error(`Password must be at least ${MIN_PASSWORD} characters.`); process.exit(1); }
  confirmLoss('Resetting the password', h);
  const uid = await uidOf(h);
  await auth.updateUser(uid, { password });
  await auth.revokeRefreshTokens(uid);          // signs the old password out of every device
  await resetIdentity(uid);                     // the old key is locked by the old password: without this they could never get a usable key again
  console.log(`Password reset for @${h}; all their sessions were signed out.`);
  console.warn('WARNING: their DM key was reset. Existing encrypted DMs are now permanently unreadable,');
  console.warn('and their contacts will see a "key changed" warning. A new key is created at their next login.');
  console.warn('The #everyone channel is unaffected. This is inherent to end-to-end encryption.');
}

async function resetKey(handle) {
  const h = clean(handle);
  confirmLoss('Resetting the DM key', h);
  await resetIdentity(await uidOf(h));
  console.log(`DM key reset for @${h}. A new one is created at their next login; contacts see a "key changed" warning.`);
}

async function setDisabled(handle, disabled) {
  const h = clean(handle);
  const uid = await uidOf(h);
  await auth.updateUser(uid, { disabled });
  await patchClaims(uid, { member: !disabled });
  if (disabled) await auth.revokeRefreshTokens(uid);
  console.log(`@${h} is now ${disabled ? 'DISABLED and signed out everywhere' : 'enabled'}.`);
  if (disabled) console.log('A token already issued stays valid for up to one hour; after that every request is refused.');
}

async function removeUser(handle) {
  const h = clean(handle);
  const snap = await db.collection('usernames').doc(h).get();
  const email = snap.exists ? snap.data().loginEmail : h + EMAIL_SUFFIX;
  const user = await auth.getUserByEmail(email);
  await auth.deleteUser(user.uid);
  await db.collection('users').doc(user.uid).delete();
  await db.collection('userSecrets').doc(user.uid).delete().catch(() => {});
  await db.collection('usernames').doc(h).delete().catch(() => {});
  console.log(`Removed @${h}. Their past messages remain in the database.`);
}

// v1.7.0: measure the database (counts + small samples, a few hundred reads at most) and write the snapshot the Statistics sheet shows.
// config/usage = totals for everyone; usage/{uid} = one person's own numbers (only that person can read it). Sizes are estimates (see tools/usage-core.mjs).
async function usageSnapshot() {
  const mb = (() => { const i = process.argv.indexOf('--limit-mb'); const v = i > 0 ? Number(process.argv[i + 1]) : 1024; return Number.isFinite(v) && v > 0 ? v : 1024; })();
  const col = p => p.startsWith('group:') ? db.collectionGroup(p.slice(6)) : db.collection(p);
  const src = {
    count: async (p, w) => (await (w ? col(p).where(w[0], w[1], w[2]) : col(p)).count().get()).data().count,
    sample: async (p, n) => (await col(p).limit(n).get()).docs.map(d => d.data()),
    get: async p => { const d = await db.doc(p).get(); return d.exists ? d.data() : null; },
    list: async p => (await db.collection(p).listDocuments()).map(r => r.id),     // includes thread ids that exist only as parents of messages
    uids: async () => (await auth.listUsers(1000)).users.map(u => u.uid)
  };
  const r = await measureUsage(src, { limitBytes: Math.round(mb * 1048576) });
  const t = r.totals;
  await db.doc('config/usage').set({ asOf: FieldValue.serverTimestamp(), limitBytes: t.limitBytes, usedBytes: t.usedBytes, docs: t.docs, areas: t.areas, skipped: t.skipped });
  for (const [uid, u] of Object.entries(r.perUser)) await db.doc('usage/' + uid).set({ asOf: FieldValue.serverTimestamp(), ...u });
  const pct = Math.round(t.usedBytes / t.limitBytes * 1000) / 10;
  console.log(`Estimated use: ${(t.usedBytes / 1048576).toFixed(1)} MB of ${mb} MB (${pct} %), ${t.docs} documents, ${Object.keys(r.perUser).length} people.`);
  console.log('Written: config/usage and usage/<uid> for every account. These are ESTIMATES (index entries are not counted, so the real figure is higher).');
  if (t.skipped.length) console.log('Could not measure (skipped, the sheet will say "partly measured"): ' + t.skipped.join(', '));
  if (pct >= 70) console.log('WARNING: more than 70 % of the free space is estimated to be used.');
}

// v1.7.0 diagnostics. `owner add <handle>` gives one account the right to read the sealed reports (it signs in again to pick it up).
async function setOwner(handle, on) {
  const h = clean(handle);
  await patchClaims(await uidOf(h), { owner: on });
  console.log(`@${h} ${on ? 'can now read the error reports' : 'can no longer read the error reports'} (takes effect at their next sign-in).`);
}
// `diag-keygen` makes a NEW owner key pair, publishes only the public half (config/diagKey) and prints the private string ONCE. Put it in your password manager.
// Reports made from now on are sealed to the new key; reports sealed to an older key can only be opened with that older string, so forgetting it makes them unreadable.
async function diagKeygen() {
  const k = await generateOwnerKey();
  await db.doc('config/diagKey').set({ kid: k.kid, x: k.pub.x, y: k.pub.y, at: FieldValue.serverTimestamp() });
  console.log('New owner key published (id ' + k.kid + '). Reports from now on are sealed to it.');
  console.log('\nYOUR OWNER KEY (shown once, not stored anywhere; save it in your password manager now):\n\n' + k.secret + '\n');
  console.log('Open the reports in the app: Settings > Diagnostics > paste the key. Older reports need the key that was current when they were written.');
}
// `diag-purge [--days N]` deletes reports older than N days (default: all of them). Reports are small, but the free plan has no room to waste.
async function diagPurge() {
  const i = process.argv.indexOf('--days'); const days = i > 0 ? Number(process.argv[i + 1]) : 0;
  if (!Number.isFinite(days) || days < 0) { console.error('Use: diag-purge [--days N]'); process.exit(1); }
  const cutoff = new Date(Date.now() - days * 86400000);
  let n = 0;
  for (;;) {
    const snap = await db.collection('diag').where('at', '<', cutoff).limit(400).get();
    if (snap.empty) break;
    const b = db.batch(); snap.docs.forEach(d => b.delete(d.ref)); await b.commit(); n += snap.size;
  }
  console.log(`Deleted ${n} report${n === 1 ? '' : 's'}${days ? ' older than ' + days + ' days' : ''}.`);
}

// v1.8.0: remove incognito messages whose expiry has passed (and tombstoned ones are left alone). Messages are hidden by the page after an hour already;
// this frees the space. Run it now and then, or set a Firestore TTL policy on the collection group `messages`, field `expireAt` in the console (then this is not needed).
async function purgeExpired() {
  const now = new Date(); let n = 0;
  for (const t of await db.collection('dms').listDocuments()) {
    for (;;) {
      const snap = await t.collection('messages').where('expireAt', '<', now).limit(400).get();
      if (snap.empty) break;
      const b = db.batch(); snap.docs.forEach(d => b.delete(d.ref)); await b.commit(); n += snap.size;
    }
  }
  console.log(`Deleted ${n} expired incognito message${n === 1 ? '' : 's'}.`);
}

async function listUsers() {
  const list = await auth.listUsers(1000);
  for (const u of list.users) {
    const uid = u.uid;
    const d = await db.collection('users').doc(uid).get();
    const p = d.exists ? d.data() : {};
    const sec = await db.collection('userSecrets').doc(uid).get();
    const keyState = !p.publicKey ? 'key:no     ' : sec.exists ? 'key:yes    ' : p.wrappedPrivateKey ? 'key:LEGACY ' : 'key:NO-BACKUP';
    console.log(
      (p.username || u.email.replace(EMAIL_SUFFIX, '')).padEnd(20),
      (p.displayName || '-').padEnd(20),
      keyState, u.disabled ? 'DISABLED' : '        ',
      uid
    );
  }
}

// Backfills the usernames map for accounts made by the earlier script.
async function migrate() {
  const list = await auth.listUsers(1000);
  let n = 0;
  for (const u of list.users) {
    const d = await db.collection('users').doc(u.uid).get();
    const handle = (d.exists && d.data().username) || u.email.replace(EMAIL_SUFFIX, '');
    await db.collection('usernames').doc(handle).set({ uid: u.uid, loginEmail: u.email });
    if (d.exists) {
      const p = d.data();
      await db.collection('users').doc(u.uid).set({
        username: p.username || handle,
        displayName: p.displayName ?? null,
        bio: p.bio ?? '',
        status: p.status ?? '',
        nameFont: p.nameFont ?? 'Inter',
        nameColor: p.nameColor ?? '#E8E6E1',
        gameLinks: p.gameLinks ?? [],
        photo: p.photo ?? null
      }, { merge: true });
    }
    n++;
  }
  console.log(`Migrated ${n} account(s). Existing passwords are unchanged.`);
}

// Moves password-wrapped private keys off the world-readable profile into userSecrets/{uid}
// (owner-only). Accounts also migrate themselves at their next login; this closes the window for everyone now.
async function migrateKeys() {
  const snap = await db.collection('users').get();
  let n = 0;
  for (const d of snap.docs) {
    const w = d.data().wrappedPrivateKey;
    if (!w) continue;
    const secret = db.collection('userSecrets').doc(d.id);
    if (!(await secret.get()).exists) await secret.set({ wrapped: w, updatedAt: new Date() });
    await d.ref.update({ wrappedPrivateKey: FieldValue.delete() });
    n++;
  }
  console.log(`Moved ${n} wrapped key(s) into userSecrets.`);
  console.log('NOTE: until now every signed-in member could read these. Anyone whose password is short or guessable');
  console.log('should change it (Settings -> Security) so the DM key is re-locked.');
}

// Every account that has a profile document becomes a member. Run once when deploying the rules that require the claim.
async function migrateMembers() {
  const list = await auth.listUsers(1000);
  let n = 0;
  for (const u of list.users) {
    const d = await db.collection('users').doc(u.uid).get();
    if (!d.exists || u.disabled) continue;
    await patchClaims(u.uid, { member: true });
    n++;
  }
  console.log(`Enabled ${n} account(s). People already signed in pick the claim up automatically within a minute of their next page load.`);
}

// Remote on/off switch. Clients read config/<name> when the private chat opens (contract 1.3).
async function setFlag(name, state, message) {
  if (name !== 'leafio') { console.error('The only flag is "leafio".'); process.exit(1); }
  if (state !== 'on' && state !== 'off') { console.error('Use: flag leafio on|off ["message shown to users"]'); process.exit(1); }
  await db.collection('config').doc(name).set({ enabled: state === 'on', message: String(message || '').slice(0, 200), updatedAt: new Date() });
  console.log(`config/${name}: ${state.toUpperCase()}${message ? ' — "' + message + '"' : ''}`);
}

// Mutual follow for test setups. Real users go through request + accept on the website.
async function link(h1, h2, on) {
  const u1 = await uidOf(h1), u2 = await uidOf(h2);
  for (const [f, t] of [[u1, u2], [u2, u1]]) {
    const ref = db.collection('follows').doc(`${f}_${t}`);
    if (on) { await ref.set({ from: f, to: t, createdAt: new Date() }); await db.collection('followRequests').doc(`${f}_${t}`).delete().catch(() => {}); }
    else await ref.delete();
  }
  console.log(`@${clean(h1)} and @${clean(h2)} are ${on ? 'now mutual followers' : 'no longer following each other'}.`);
}

// Moderators can pin messages in #everyone. The claim is read from the sign-in token: it takes effect at the person's next sign-in
// (or within an hour), and the rules re-check it on every write.
async function setMod(handle, on) {
  const h = clean(handle);
  await patchClaims(await uidOf(h), { mod: on });
  console.log(`@${h} is ${on ? 'now a moderator' : 'no longer a moderator'} (takes effect at their next sign-in).`);
}

// Moves every account's "mutuals only" game links off the world-readable profile into profilePrivate (mutual followers only).
// Accounts also do this themselves at their next sign-in; this closes the exposure for everyone now.
async function migratePrivateLinks() {
  const snap = await db.collection('users').get();
  let n = 0;
  for (const d of snap.docs) {
    const links = Array.isArray(d.data().gameLinks) ? d.data().gameLinks : [];
    const mutual = links.filter(l => l && l.visibility === 'mutuals' && l.game && l.handle);
    if (!mutual.length) continue;
    const ref = db.collection('profilePrivate').doc(d.id);
    const old = await ref.get();
    const have = old.exists && Array.isArray(old.data().links) ? old.data().links : [];
    const seen = new Set(have.map(l => (l.game + '|' + l.handle).toLowerCase()));
    const merged = [...have, ...mutual.filter(l => !seen.has((l.game + '|' + l.handle).toLowerCase())).map(l => ({ game: String(l.game).slice(0, 28), handle: String(l.handle).slice(0, 40) }))].slice(0, 12);
    await ref.set({ links: merged, avail: old.exists ? (old.data().avail || null) : null, updatedAt: new Date() });
    await d.ref.update({ gameLinks: links.filter(l => l && l.visibility === 'everyone') });
    n++;
  }
  console.log(`Moved the mutuals-only links of ${n} account(s) into profilePrivate.`);
  console.log('Until now every signed-in member could read those links, whatever the setting said.');
}

// Pictures moved out of the world-readable profile (Mk 2.5): users/{uid}.photo -> avatars/{uid}.photo. Two steps, both safe to repeat.
//   migrate-avatars          copies each old picture into avatars/{uid}. Never overwrites an avatars document that already exists.
//   migrate-avatars strip    removes users/{uid}.photo, but ONLY where avatars/{uid} exists (that document is what the page shows
//                            once it exists, so nothing is lost). Run it after everybody has loaded the new page.
async function migrateAvatars(mode) {
  if (mode && mode !== 'strip') { console.error('Use: migrate-avatars   or   migrate-avatars strip'); process.exit(1); }
  const snap = await db.collection('users').get();
  let copied = 0, kept = 0, skipped = 0, stripped = 0, notYet = 0;
  for (const d of snap.docs) {
    const old = d.data().photo;
    if (old === undefined || old === null) continue;
    const who = '@' + (d.data().username || d.id);
    const ref = db.collection('avatars').doc(d.id);
    const cur = await ref.get();
    if (!mode) {
      if (cur.exists) { kept++; continue; }
      if (safePhoto(old) === null) { console.log(`  skipped ${who}: the old picture is not an inline JPEG of the allowed size`); skipped++; continue; }
      await ref.set({ photo: old, photo2: null, updatedAt: new Date() });
      copied++;
    } else {
      if (!cur.exists) { console.log(`  kept ${who}: no avatars document yet (run migrate-avatars first)`); notYet++; continue; }
      await d.ref.update({ photo: FieldValue.delete() });
      stripped++;
    }
  }
  if (!mode) {
    console.log(`Copied ${copied} picture(s) into avatars/. Left ${kept} alone (already there). Skipped ${skipped} invalid.`);
    console.log('Nothing was removed. When every member has loaded the new page, run: node create-user.js migrate-avatars strip');
  } else {
    console.log(`Removed the old picture from ${stripped} profile(s); ${notYet} kept because they have no avatars document yet.`);
  }
}

// Owner-wide theme: `theme global <preset> [#accent] [forced]` (forced overrides everybody's own choice), `theme clear`.
async function setGlobalTheme(sub, preset, accent, forced) {
  const ref = db.collection('config').doc('theme');
  if (sub === 'clear') { await ref.delete(); console.log('Global theme (and background) removed.'); return; }
  if (sub === 'bg') {                                        // `theme bg <id|none>`: thread background for everyone
    if (preset === 'none') { await ref.set({ bg: FieldValue.delete(), updatedAt: new Date() }, { merge: true }); console.log('Global thread background removed.'); return; }
    if (!BACKGROUND_IDS.includes(preset)) { console.error('Use: theme bg <' + BACKGROUND_IDS.join('|') + '|none>'); process.exit(1); }
    await ref.set({ bg: preset, updatedAt: new Date() }, { merge: true }); console.log('Global thread background: ' + preset); return;
  }
  if (sub !== 'global' || !PRESET_IDS.includes(preset)) { console.error('Use: theme global <' + PRESET_IDS.join('|') + '> [#rrggbb] [forced]   |   theme clear'); process.exit(1); }
  if (accent && accent !== 'forced' && !accentOk(accent)) { console.error('The accent must look like #rrggbb.'); process.exit(1); }
  const acc = accent && accent !== 'forced' ? accent.toLowerCase() : null;
  const f = forced === 'forced' || accent === 'forced';
  await ref.set({ preset, accent: acc, forced: f, updatedAt: new Date() }, { merge: true });   // merge keeps a background set with `theme bg`
  console.log(`Global theme: ${preset}${acc ? ' ' + acc : ''}${f ? ' (FORCED for everyone)' : ' (default; people may choose their own)'}`);
}

// Login-screen rating: `rating set <0-5> [count] [label...]`, `rating clear`. The document is public (shown before sign-in).
async function setRating(sub, value, count, ...label) {
  const ref = db.collection('config').doc('rating');
  if (sub === 'clear') { await ref.delete(); console.log('Rating removed.'); return; }
  const v = Number(value);
  if (sub !== 'set' || !Number.isFinite(v) || v < 0 || v > 5) { console.error('Use: rating set <0-5> [count] [label]   |   rating clear'); process.exit(1); }
  const c = count !== undefined && /^\d+$/.test(count) ? Number(count) : null;
  const l = (c === null && count !== undefined ? [count, ...label] : label).join(' ').slice(0, 40);
  await ref.set({ value: Math.round(v * 10) / 10, count: c, label: l, updatedAt: new Date() });
  console.log(`Rating shown on the login screen: ${Math.round(v * 10) / 10}/5${c !== null ? ' (' + c + ')' : ''}${l ? ' "' + l + '"' : ''}`);
}

const run = {
  theme:        () => setGlobalTheme(clean(a), clean(b), process.argv[5], process.argv[6]),
  rating:       () => setRating(clean(a), clean(b), process.argv[5], ...process.argv.slice(6)),
  'migrate-private-links': () => migratePrivateLinks(),
  mod:          () => setMod(b, clean(a) === 'add' ? true : clean(a) === 'remove' ? false : (console.error('Use: mod add|remove <handle>'), process.exit(1))),
  flag:         () => setFlag(clean(a), clean(b), process.argv[5]),
  link:         () => link(a, b, true),
  unlink:       () => link(a, b, false),
  add:          () => addUser(a, b),
  'migrate-members': () => migrateMembers(),
  'migrate-avatars': () => migrateAvatars(a),
  passwd:       () => setPassword(a, b),
  'reset-key':  () => resetKey(a),
  disable:      () => setDisabled(a, true),
  enable:       () => setDisabled(a, false),
  remove:       () => removeUser(a),
  list:         () => listUsers(),
  usage:        () => usageSnapshot(),
  'purge-expired': () => purgeExpired(),
  owner:        () => setOwner(b, clean(a) === 'add' ? true : clean(a) === 'remove' ? false : (console.error('Use: owner add|remove <handle>'), process.exit(1))),
  'diag-keygen': () => diagKeygen(),
  'diag-purge': () => diagPurge(),
  migrate:      () => migrate(),
  'migrate-keys': () => migrateKeys()
}[cmd];

if (!run) {
  console.log([
    'Usage:',
    '  node create-user.js add <handle> <password>',
    '  node create-user.js passwd <handle> <newpassword> --yes   (also resets their DM key: history is lost; --yes is required)',
    '  node create-user.js reset-key <handle> --yes         (new DM key, password unchanged; history is lost; --yes is required)',
    '  node create-user.js disable <handle> | enable <handle>',
    '  node create-user.js remove <handle>',
    '  node create-user.js list',
    '  node create-user.js purge-expired                    (v1.8: delete incognito messages whose hour is over)',
    '  node create-user.js owner add|remove <handle>        (v1.7: who may read the sealed error reports)',
    '  node create-user.js diag-keygen                      (v1.7: new owner key for the error reports; prints the private key ONCE)',
    '  node create-user.js diag-purge [--days N]            (v1.7: delete error reports older than N days; default all)',
    '  node create-user.js usage [--limit-mb 1024]          (v1.7: measure the database; fills the Statistics sheet; run it once a week or so)',
    '  node create-user.js migrate                          (run once, for old accounts)',
    '  node create-user.js migrate-keys                     (run once after deploying the hardened rules)',
    '  node create-user.js migrate-members                  (run once: gives existing accounts the member claim)',
    '  node create-user.js flag leafio on|off ["message"]   (remote switch for the game)',
    '  node create-user.js mod add|remove <handle>          (moderators can pin in #everyone)',
    '  node create-user.js theme global <preset> [#rrggbb] [forced] | theme bg <dusk|aurora|ember|grid|none> | theme clear   (owner-wide theme / thread background)',
    '  node create-user.js rating set <0-5> [count] [label] | rating clear   (rating shown on the login screen; public)',
    '  node create-user.js migrate-avatars [strip]          (v1.5: copy profile pictures into avatars/; "strip" then removes the old copies)',
    '  node create-user.js migrate-private-links            (run once: moves "mutuals only" game links to the private record)',
    '  node create-user.js link <handle> <handle> | unlink <handle> <handle>   (mutual follow for test accounts)'
  ].join('\n'));
  process.exit(0);
}

run()
  .then(() => process.exit(0))
  .catch(e => { console.error(e.message || e); process.exit(1); });
