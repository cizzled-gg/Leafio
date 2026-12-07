/* Leafio diagnostics (v1.7.0): one stable error code per place where something can go wrong, and an owner-only report channel.

   How it works
   - Every place that can fail calls D.err('<site id>', error). The site id maps to a CODE in SITES below (LF-<AREA>-<NNN>); the error is classified into a CAUSE code
     (the Firebase / browser reason). A report is "site code + cause code + a short fixed-vocabulary detail".
   - What a report may contain is a closed list (see buildReport): codes, a count, app version, browser family and major version, OS family, yes/no environment flags,
     and (for blocked requests) a scrubbed host name. NEVER message text, keys, handles, account ids, e-mail addresses, URLs with paths, or error message strings.
   - A report is sealed in the browser to the owner's public key (leafio-crypto.js sealToOwner) and written to `diag/{random id}` with no account id on it.
     Only the owner's private key string can open it; the database rules additionally let only the owner account read the collection.
   - Nothing is stored on the device: the queue lives in memory and disappears with the page. Failures BEFORE sign-in cannot be written (no write access without an
     account), so they are shown on screen as a code the person can read out, and are also kept in memory and sent after sign-in if reporting is on.
   - Reporting is on by default and can be switched off per account (userState.diagOff). Until that setting is known, nothing is sent.

   CODES ARE FOREVER: add new ones at the end of an area, never renumber or reuse. docs/ERROR_CODES.md is generated from this file (tools/gen-error-codes.mjs). */

export const APP_VERSION = '1.8.0';

export const AREAS = {
  AUTH: 'Sign-in', KEY: 'Encryption keys', DB: 'Database', NET: 'Network and blocking', STO: 'Browser storage',
  MSG: 'Messages', PRF: 'Profile and settings', PRS: 'Presence and notifications', ENV: 'Environment', SYS: 'Unexpected errors'
};

/* CAUSES: why it failed (001-099 in each area). */
export const CAUSES = {
  'LF-AUTH-001': ['The handle and password were not accepted', 'Wrong handle or password, or the account was disabled or removed by the owner.'],
  'LF-AUTH-002': ['Too many sign-in attempts', 'Wait a few minutes. Repeated attempts are slowed down on purpose.'],
  'LF-AUTH-003': ['The account is disabled', 'The owner switched this account off.'],
  'LF-AUTH-004': ['Signed in, but the account has no member permission', 'The owner has not enabled this account for the app yet (or the permission has not refreshed: sign out and in again).'],
  'LF-DB-001': ['The database refused the request (permission-denied)', 'The security rules said no: not allowed for this account, a rule mismatch between page and database, or the account lost its member permission.'],
  'LF-DB-002': ['Not signed in (unauthenticated)', 'The session ended or the sign-in token could not be refreshed.'],
  'LF-DB-003': ['Not found', 'The item does not exist (anymore).'],
  'LF-DB-004': ['The free daily or storage allowance is used up (resource-exhausted)', 'The Firebase free plan limit was reached. It resets daily for reads and writes; storage needs the owner to make space.'],
  'LF-DB-005': ['The request was invalid or conflicted', 'failed-precondition, invalid-argument, already-exists: usually a bug or a changed rule.'],
  'LF-DB-006': ['The request was cancelled or timed out', 'aborted, cancelled or deadline-exceeded: a flaky connection or a blocked connection.'],
  'LF-NET-001': ['The database could not be reached (unavailable)', 'Offline, a firewall, or an extension / DNS filter blocking Google domains such as firestore.googleapis.com.'],
  'LF-NET-002': ['The sign-in service could not be reached', 'Offline, or an extension / VPN / DNS filter blocking identitytoolkit.googleapis.com or securetoken.googleapis.com.'],
  'LF-NET-003': ['A network request failed', 'A generic failed fetch: offline, blocked by an extension, or a proxy.'],
  'LF-STO-001': ['Browser storage (IndexedDB) is unavailable or blocked', 'Private mode, "clear site data on exit", or an extension. The decryption key cannot be cached, so the password is asked on every visit.'],
  'LF-STO-002': ['Browser storage is full', 'The browser refused to store more data (QuotaExceededError).'],
  'LF-STO-003': ['Browser storage is blocked by a security setting', 'Site data or cookies are blocked for this site (SecurityError).'],
  'LF-KEY-001': ['Web Crypto is unavailable', 'The page is not in a secure context, or the browser blocks crypto.subtle.'],
  'LF-KEY-002': ['A cryptographic operation failed', 'OperationError / DataError: wrong password for the key, damaged data, or a different key than expected.'],
  'LF-SYS-001': ['Unclassified error', 'The error had no recognisable code. The site code says where it happened.']
};

/* SITES: where it failed (101+ in each area). id -> [code, title, hint]. */
export const SITES = {
  'login.fail':      ['LF-AUTH-101', 'Sign-in attempt failed', 'The cause code says why (wrong password, blocked network, too many attempts).'],
  'login.lookup':    ['LF-AUTH-102', 'Could not look up the handle before signing in', 'The handle directory could not be read; the page falls back to the default sign-in address. Often a blocked connection.'],
  'session.claims':  ['LF-AUTH-103', 'Could not read the account permissions after signing in', 'The sign-in token could not be fetched or refreshed.'],
  'session.signout': ['LF-AUTH-104', 'Sign-out request failed', 'The local sign-out still happened.'],
  'key.secretRead':  ['LF-KEY-101', 'Could not read the stored key backup', 'userSecrets could not be read: rules, network or a blocked connection.'],
  'key.migrate':     ['LF-KEY-102', 'Key backup migration failed', 'The one-time move of the key backup did not finish.'],
  'key.wrapUpgrade': ['LF-KEY-103', 'Key protection upgrade failed', 'The stronger password protection of the key could not be written.'],
  'key.identity':    ['LF-KEY-104', 'Could not load or create the encryption identity', 'The cached key could not be read; the page asks for the password instead.'],
  'key.unlock':      ['LF-KEY-105', 'Unlocking the encryption key failed', 'Wrong password for the key, or the key backup is damaged.'],
  'key.peer':        ['LF-KEY-106', 'Could not prepare the shared key with a contact', 'The contact\'s key could not be read or derived.'],
  'key.safety':      ['LF-KEY-107', 'Could not show the safety numbers', 'A fingerprint could not be computed.'],
  'key.decrypt':     ['LF-KEY-108', 'A message could not be decrypted', 'Wrong or changed key, damaged message, or the key is not loaded.'],
  'key.fingerprint': ['LF-KEY-109', 'Could not show a key fingerprint', 'The key on the profile is not a valid public key.'],
  'idb.open':        ['LF-STO-101', 'Could not open the private browser storage', 'IndexedDB is blocked or broken in this browser or profile.'],
  'idb.put':         ['LF-STO-102', 'Could not cache the decryption key', 'The key stays in memory only; the password is asked next time.'],
  'idb.get':         ['LF-STO-103', 'Could not read the cached decryption key', 'The password is asked instead.'],
  'idb.del':         ['LF-STO-104', 'Could not remove the cached decryption key on sign-out', 'The key may remain on this device until the site data is cleared.'],
  'msg.render':      ['LF-MSG-101', 'A message could not be drawn', 'Unexpected message content or a page bug; a placeholder is shown instead.'],
  'msg.send':        ['LF-MSG-102', 'Sending a message failed', 'The cause code says why.'],
  'msg.edit':        ['LF-MSG-103', 'Editing a message failed', 'The cause code says why.'],
  'msg.delete':      ['LF-MSG-104', 'Deleting a message failed', 'The cause code says why.'],
  'msg.react':       ['LF-MSG-105', 'Adding or removing a reaction failed', 'The cause code says why.'],
  'msg.star':        ['LF-MSG-106', 'Starring a message failed', 'The private star list could not be saved.'],
  'msg.pin':         ['LF-MSG-107', 'Pinning or unpinning failed', 'Only moderators can pin in #everyone; otherwise see the cause code.'],
  'msg.markRead':    ['LF-MSG-108', 'Saving the read marker failed', 'Harmless: the unread divider may be off.'],
  'msg.openRoom':    ['LF-MSG-109', 'Opening a conversation failed to create its record', 'The conversation record could not be created or already exists.'],
  'msg.list':        ['LF-MSG-110', 'Loading starred or pinned messages failed', 'One or more messages could not be fetched.'],
  'msg.vote':        ['LF-MSG-111', 'Recording a poll vote failed', 'The poll may have closed.'],
  'msg.pollCreate':  ['LF-MSG-112', 'Creating a poll failed', 'The cause code says why.'],
  'msg.incognito':   ['LF-MSG-115', 'Turning incognito on or off failed', 'The cause code says why.'],
  'msg.typing':      ['LF-MSG-113', 'The typing indicator could not be written', 'Harmless.'],
  'msg.format':      ['LF-MSG-114', 'Applying text formatting to the selection failed', 'The selection spanned unusual structure, or an extension changed the editor. Relevant to the text-colour report.'],
  'prf.private':     ['LF-PRF-101', 'Could not read the private part of a profile', 'profilePrivate could not be read.'],
  'prf.links':       ['LF-PRF-102', 'Moving profile links to the private record failed', 'The one-time migration did not finish.'],
  'prf.image':       ['LF-PRF-103', 'A picture could not be read or re-encoded', 'Unsupported image, or the browser blocked canvas reading (some privacy extensions do).'],
  'prf.theme':       ['LF-PRF-104', 'Saving the theme failed', 'The cause code says why.'],
  'prf.presence':    ['LF-PRF-105', 'Changing the presence mode failed', 'The cause code says why.'],
  'prf.save':        ['LF-PRF-106', 'Saving the profile failed', 'The cause code says why.'],
  'prf.password':    ['LF-PRF-107', 'Changing the password failed', 'The cause code says why; the key backup was rolled back if it was partly written.'],
  'prf.avatar':      ['LF-PRF-108', 'A picture could not be loaded', 'The avatar document could not be read; the initial letter is shown.'],
  'prf.rating':      ['LF-PRF-109', 'The rating on the sign-in screen could not be read', 'Usually the first sign that Google domains are blocked: the rating is the first thing read before sign-in.'],
  'prf.stats':       ['LF-PRF-110', 'The Statistics sheet could not read its numbers', 'config/usage or usage/<you> could not be read.'],
  'prs.write':       ['LF-PRS-101', 'The presence indicator could not be written', 'Harmless; the indicator may be off.'],
  'prs.notif':       ['LF-PRS-102', 'A notification could not be written', 'The other person may not see a notification.'],
  'prs.directory':   ['LF-PRS-103', 'Saving the directory visit failed', 'Harmless.'],
  'env.http':        ['LF-ENV-101', 'The page is not served over HTTPS', 'Encryption features are disabled by the browser.'],
  'env.subtle':      ['LF-ENV-102', 'Web Crypto is unavailable', 'Direct messages cannot be encrypted in this session.'],
  'env.context':     ['LF-ENV-103', 'The browsing context is not secure', 'Storage and crypto guarantees do not hold.'],
  'env.idb':         ['LF-ENV-104', 'IndexedDB is unavailable', 'The decryption key cannot be cached.'],
  'env.framed':      ['LF-ENV-105', 'The page is running inside a frame', 'Possible clickjacking, or an extension or tool embedding the page.'],
  'sys.error':       ['LF-SYS-101', 'An unhandled script error', 'A page bug, or a script injected by an extension. The cause code and host (if any) say more.'],
  'sys.rejection':   ['LF-SYS-102', 'An unhandled failed promise', 'A page bug or a blocked request nobody caught.'],
  'sys.csp':         ['LF-NET-101', 'Something was blocked by the content security policy', 'A script, style or connection the page does not allow. The host and directive say what; extensions injecting code show up here.'],
  'sys.unknown':     ['LF-SYS-199', 'A failure at a place with no code', 'A call used a site id that is not in the catalogue (a bug).']
};

/* ---------- classification: Firebase / browser error -> a CAUSE code. Looks at e.code and e.name; the message is only pattern-matched, never kept. ---------- */
const CODE_MAP = {
  'permission-denied': 'LF-DB-001', 'unauthenticated': 'LF-DB-002', 'not-found': 'LF-DB-003', 'resource-exhausted': 'LF-DB-004',
  'failed-precondition': 'LF-DB-005', 'invalid-argument': 'LF-DB-005', 'already-exists': 'LF-DB-005', 'out-of-range': 'LF-DB-005', 'data-loss': 'LF-DB-005',
  'aborted': 'LF-DB-006', 'cancelled': 'LF-DB-006', 'deadline-exceeded': 'LF-DB-006', 'unavailable': 'LF-NET-001',
  'auth/network-request-failed': 'LF-NET-002', 'auth/too-many-requests': 'LF-AUTH-002', 'auth/user-disabled': 'LF-AUTH-003',
  'auth/invalid-credential': 'LF-AUTH-001', 'auth/wrong-password': 'LF-AUTH-001', 'auth/user-not-found': 'LF-AUTH-001', 'auth/invalid-email': 'LF-AUTH-001',
  'auth/user-token-expired': 'LF-DB-002', 'auth/requires-recent-login': 'LF-DB-002'
};
const NAME_MAP = {
  QuotaExceededError: 'LF-STO-002', SecurityError: 'LF-STO-003', NotAllowedError: 'LF-STO-003', InvalidStateError: 'LF-STO-001', UnknownError: 'LF-STO-001',
  OperationError: 'LF-KEY-002', DataError: 'LF-KEY-002', InvalidAccessError: 'LF-KEY-002'
};
export function classify(e) {
  if (!e) return null;
  const code = typeof e.code === 'string' ? e.code.replace(/^firestore\//, '') : '';
  if (CODE_MAP[code]) return CODE_MAP[code];
  if (typeof e.name === 'string' && NAME_MAP[e.name]) return NAME_MAP[e.name];
  const m = typeof e.message === 'string' ? e.message : '';
  if (/Web Crypto unavailable/i.test(m)) return 'LF-KEY-001';
  if (/Failed to fetch|NetworkError|Load failed|network request failed/i.test(m) || e.name === 'TypeError' && /fetch/i.test(m)) return 'LF-NET-003';
  if (/indexedDB|IDBDatabase|IndexedDB/i.test(m)) return 'LF-STO-001';
  return 'LF-SYS-001';
}

/* ---------- scrubbing: the only free-form pieces that can ever leave are produced here, from closed vocabularies ---------- */
const DETAIL_OK = /^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,47}$/;           // a Firebase code or an error name, nothing with spaces, colons or '@'
export function safeDetail(e) {
  if (!e) return null;
  for (const v of [e.code, e.name]) if (typeof v === 'string' && DETAIL_OK.test(v) && !/[0-9a-f]{20,}/i.test(v)) return v;
  return null;
}
export function scrubHost(uri) {
  if (typeof uri !== 'string' || !uri) return null;
  if (/^(inline|eval|data|blob|about|self|wasm-eval|trusted-types-policy)$/i.test(uri)) return uri.toLowerCase();
  if (/^(chrome|moz|safari-web|ms-browser|edge)-extension:/i.test(uri)) return 'extension';   // the extension's install id is a fingerprint: dropped
  const h = /^https?:\/\/([a-z0-9.-]{1,80})(?::\d+)?(?:[\/?#]|$)/i.exec(uri);
  return h ? h[1].toLowerCase() : 'other';
}
export function parseBrowser(ua) {
  ua = String(ua || '');
  const pick = (re, name) => { const m = re.exec(ua); return m ? name + '/' + m[1] : null; };
  const b = pick(/Firefox\/(\d+)/, 'firefox') || pick(/Edg\/(\d+)/, 'edge') || pick(/OPR\/(\d+)/, 'opera') || pick(/(?:Chrome|CriOS)\/(\d+)/, 'chrome') || pick(/Version\/(\d+)[^]*Safari/, 'safari') || 'other';
  const o = /Android/.test(ua) ? 'android' : /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Windows/.test(ua) ? 'windows' : /Mac OS X|Macintosh/.test(ua) ? 'macos' : /CrOS/.test(ua) ? 'chromeos' : /Linux/.test(ua) ? 'linux' : 'other';
  return { b, o };
}
export const FLAG_ORDER = ['idb', 'subtle', 'ls', 'ss', 'cookie', 'secure', 'framed'];
export const flagString = f => FLAG_ORDER.map(k => f && f[k] ? '1' : '0').join('');

const CODE_RE = /^LF-[A-Z]{2,4}-\d{3}$/;
export const REPORT_MAX_JSON = 600;

/* The ONE place that decides what a report contains. Anything not listed here is dropped, whatever the caller passes. */
export function buildReport(x, env) {
  const r = { s: CODE_RE.test(x.s) ? x.s : 'LF-SYS-199' };
  if (x.e && CODE_RE.test(x.e)) r.e = x.e;
  if (x.d && DETAIL_OK.test(x.d)) r.d = x.d;
  if (x.h && /^[a-z0-9.-]{1,80}$/.test(x.h)) r.h = x.h;
  r.n = Math.max(1, Math.min(999, Math.floor(Number(x.n) || 1)));
  r.p = x.p ? 1 : 0;                                              // 1 = happened before the person signed in
  r.v = APP_VERSION;
  r.b = env.b; r.o = env.o; r.f = env.f;
  const s = JSON.stringify(r);
  if (s.length > REPORT_MAX_JSON) throw new Error('report too large');
  return r;
}

/* Reports arrive from any member's browser, so the owner's reader never trusts them: every field is re-validated against the same closed vocabularies. */
const HOST_RE = /^[a-z0-9.-]{1,80}$/;
export function readReport(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o) || !CODE_RE.test(o.s)) return null;
  return {
    s: o.s, e: CODE_RE.test(o.e) ? o.e : null,
    d: typeof o.d === 'string' && DETAIL_OK.test(o.d) ? o.d : null,
    h: typeof o.h === 'string' && HOST_RE.test(o.h) ? o.h : null,
    n: Math.max(1, Math.min(999, Math.floor(Number(o.n) || 1))), p: o.p === 1 ? 1 : 0,
    v: typeof o.v === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(o.v) ? o.v : '?',
    b: typeof o.b === 'string' && /^[a-z]{2,10}(\/\d{1,3})?$/.test(o.b) ? o.b : 'other',
    o: typeof o.o === 'string' && /^[a-z]{2,10}$/.test(o.o) ? o.o : 'other',
    f: typeof o.f === 'string' && /^[01]{7}$/.test(o.f) ? o.f : null
  };
}
/* rows: [{ at: ms, r: report }] -> groups of the same site+cause, most frequent first, with who it hit (browser/OS/version) and which settings were missing */
export function groupReports(rows) {
  const g = new Map();
  for (const { at, r } of rows) {
    const k = r.s + '|' + (r.e || '');
    const x = g.get(k) || { s: r.s, e: r.e, count: 0, reports: 0, last: 0, pre: 0, who: new Map(), hosts: new Set(), details: new Set(), missing: new Map() };
    x.count += r.n; x.reports++; x.last = Math.max(x.last, at || 0); x.pre += r.p;
    const w = r.b + ' on ' + r.o + ' (app ' + r.v + ')'; x.who.set(w, (x.who.get(w) || 0) + 1);
    if (r.h) x.hosts.add(r.h); if (r.d) x.details.add(r.d);
    if (r.f) FLAG_ORDER.forEach((name, i) => {              // 1 is the healthy value for every flag except `framed`, where 1 means the page sat inside a frame
      const bad = name === 'framed' ? r.f[i] === '1' : r.f[i] === '0', label = name === 'framed' ? 'in-a-frame' : name;
      if (bad) x.missing.set(label, (x.missing.get(label) || 0) + 1);
    });
    g.set(k, x);
  }
  return [...g.values()].sort((a, b) => b.count - a.count || b.last - a.last);
}

export function describe(code) {
  if (CAUSES[code]) return { code, title: CAUSES[code][0], hint: CAUSES[code][1], kind: 'cause' };
  for (const [id, v] of Object.entries(SITES)) if (v[0] === code) return { code, id, title: v[1], hint: v[2], kind: 'site' };
  return { code, title: 'Unknown code', hint: 'Not in this version\'s catalogue (a newer or older build, or a made-up code).', kind: 'unknown' };
}

/* ---------- the reporter ---------- */
export const LIMITS = { KEYS: 40, REPEAT_MS: 10 * 60 * 1000, FLUSH_MS: 2500, QUEUE: 60, SENT_KEPT: 25 };

export function createDiag(o) {
  const env = () => ({ ...parseBrowser(o.ua || ''), f: flagString(o.flags ? o.flags() : {}) });
  const st = { signedIn: false, pub: null, enabled: null, queue: new Map(), lastSent: new Map(), sent: [], pending: [], timer: null, sending: false, dropped: 0 };
  const now = o.now || (() => Date.now());
  const log = o.onChange || (() => {});

  function record(site, e, extra = {}) {
    if (st.sending) return null;                                   // an error while reporting must never trigger another report
    const def = SITES[site] || SITES['sys.unknown'];
    const cause = extra.cause || classify(e);
    const key = [def[0], cause || '', extra.d || safeDetail(e) || '', extra.h || '', st.signedIn ? 1 : 0].join('|');
    if (!st.signedIn) {                                            // shown on screen so the person can read it out; also queued for after sign-in
      const shown = def[0] + (cause ? ' / ' + cause : '');
      if (!st.pending.includes(shown) && st.pending.length < 6) st.pending.push(shown);
    }
    const q = st.queue.get(key);
    if (q) q.n++;
    else if (st.queue.size < LIMITS.QUEUE) st.queue.set(key, { s: def[0], e: cause, d: extra.d || safeDetail(e), h: extra.h || null, n: 1, p: st.signedIn ? 0 : 1, at: 0 });
    else st.dropped++;
    log();
    schedule();
    return def[0] + (cause ? ' / ' + cause : '');
  }
  function schedule() { if (st.timer || !o.setTimer) return; st.timer = o.setTimer(() => { st.timer = null; flush(); }, LIMITS.FLUSH_MS); }

  async function flush() {
    if (st.enabled === false) { st.queue.clear(); return 0; }       // switched off: forget everything, now and for the rest of the page
    if (!st.signedIn || !st.pub || st.enabled !== true) return 0;   // not allowed to send yet: keep waiting in memory
    let sent = 0; const t = now();
    for (const [key, q] of [...st.queue]) {
      if (st.lastSent.size >= LIMITS.KEYS && !st.lastSent.has(key)) { st.queue.delete(key); st.dropped++; continue; }
      const last = st.lastSent.get(key);
      if (last && t - last < LIMITS.REPEAT_MS) continue;            // the same problem again within ten minutes: only counted
      const report = buildReport(q, env());
      st.sending = true;
      try { await o.send(await o.seal(st.pub, JSON.stringify(report))); sent++; st.sent.unshift({ at: t, report }); if (st.sent.length > LIMITS.SENT_KEPT) st.sent.pop(); }
      catch (_) { st.dropped++; }                                   // a failed report is dropped, not retried: reporting must never become the problem
      finally { st.sending = false; }
      st.lastSent.set(key, t); st.queue.delete(key);
    }
    log();
    return sent;
  }

  return {
    err: record,
    p: (site, ret = null) => e => { record(site, e); return ret; },   // for .catch(D.p('site', null))
    setSignedIn(v) { st.signedIn = !!v; if (!v) st.pending = []; else schedule(); log(); },
    setKey(pub) { st.pub = pub && pub.kid ? pub : null; schedule(); },
    setEnabled(v) { st.enabled = v === null ? null : !!v; if (st.enabled === false) st.queue.clear(); else schedule(); log(); },
    flush,
    wipe() { st.queue.clear(); st.lastSent.clear(); st.sent = []; st.pending = []; st.pub = null; st.enabled = null; st.signedIn = false; if (st.timer && o.clearTimer) o.clearTimer(st.timer); st.timer = null; },
    get pending() { return st.pending.slice(); },
    get sent() { return st.sent.slice(); },
    get queued() { return st.queue.size; },
    get dropped() { return st.dropped; },
    get enabled() { return st.enabled; }
  };
}
