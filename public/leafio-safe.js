/* Leafio safe rendering + input validation. Pure functions, no DOM.
   Everything that comes out of the database or out of a decrypted envelope is
   untrusted: any signed-in member can write arbitrary JSON with the SDK, so the
   viewer must validate on READ, not only on send. Fixes L-04, L-05, L-08. */

export const FONTS = [
  ['Inter','Inter'],['Fraunces','Fraunces'],['JetBrains Mono','JetBrains Mono'],
  ['Playfair Display','Playfair Display'],['Space Grotesk','Space Grotesk'],
  ['Cinzel','Cinzel'],['Lobster','Lobster'],['Bebas Neue','Bebas Neue'],
  ['Caveat','Caveat'],['Orbitron','Orbitron'],['Righteous','Righteous'],
  ['Pacifico','Pacifico'],['VT323','VT323'],['Cormorant Garamond','Cormorant Garamond'],
  ['Oswald','Oswald'],['Raleway','Raleway'],['Merriweather','Merriweather'],
  ['Comfortaa','Comfortaa'],['Abril Fatface','Abril Fatface'],['Sora','Sora'],
  ['Silkscreen','Silkscreen'],['Georgia','Georgia, serif'],['Courier New','Courier New, monospace']
];
// FONTS entries are fixed data: 'Family' or 'Family, generic'. Quote ONLY the family; a generic keyword must stay unquoted.
export const fontStack = n => {
  const f = FONTS.find(x => x[0] === n); if (!f) return `'Inter', sans-serif`;
  const [fam, generic] = f[1].split(',').map(x => x.trim());
  return `'${fam}', ${generic || 'sans-serif'}`;
};

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const LIMITS = { MAX_RUNS: 400, MAX_RUN_TEXT: 8000, MAX_BODY: 5000, MAX_PHOTO: 70000 };
const SIZES = { 1: '12px', 2: '14.5px', 3: '19.5px' };

/** Returns a clean array of runs, or null if there is nothing usable. Never throws. */
export function cleanRuns(rich) {
  if (!Array.isArray(rich)) return null;
  const out = [];
  for (const r of rich.slice(0, LIMITS.MAX_RUNS)) {
    if (!r || typeof r !== 'object') continue;
    if (typeof r.t !== 'string' || !r.t) continue;
    out.push({
      t: r.t.slice(0, LIMITS.MAX_RUN_TEXT),
      b: !!r.b, i: !!r.i, u: !!r.u, st: !!r.st,
      f: (typeof r.f === 'string' && FONTS.some(f => f[0] === r.f)) ? r.f : null,
      sz: (r.sz === 1 || r.sz === 2 || r.sz === 3 || r.sz === '1' || r.sz === '2' || r.sz === '3') ? +r.sz : null,
      c: (typeof r.c === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.c)) ? r.c : null
    });
  }
  return out.length ? out : null;
}

/** Turns http(s) URLs in ALREADY-ESCAPED html into links. Trailing sentence punctuation stays text after the link
    (it used to be dropped from the message); a closing ")" is kept in the link only when the URL itself opens one. */
export function linkify(html) {
  return html.replace(/(https?:\/\/[^\s<]+)/g, u => {
    let end = u.length;
    for (;;) {
      const ch = u[end - 1], head = u.slice(0, end);
      if (ch && '.,!?:]'.includes(ch)) end--;
      else if (ch === ')' && head.split(')').length > head.split('(').length) end--;
      else break;
    }
    const clean = u.slice(0, end), tail = u.slice(end);
    if (!/^https?:\/\/./.test(clean)) return u;                    // nothing left but the scheme: leave as plain text
    return '<a href="' + clean + '" target="_blank" rel="noopener noreferrer nofollow">' + clean + '</a>' + tail;
  });
}

/** body: string (coerced); rich: untrusted. Returns an HTML string that is safe to assign to innerHTML. */
export function renderRich(body, rich) {
  const runs = cleanRuns(rich);
  if (!runs) return linkify(esc(typeof body === 'string' ? body : '').replace(/\n/g, '<br>'));
  let out = '';
  for (const r of runs) {
    const st = [];
    if (r.b) st.push('font-weight:700');
    if (r.i) st.push('font-style:italic');
    const dec = []; if (r.u) dec.push('underline'); if (r.st) dec.push('line-through');
    if (dec.length) st.push('text-decoration:' + dec.join(' '));
    if (r.f) st.push('font-family:' + fontStack(r.f));
    if (r.sz && SIZES[r.sz]) st.push('font-size:' + SIZES[r.sz]);
    if (r.c) st.push('color:' + r.c);
    const inner = esc(r.t).replace(/\n/g, '<br>');
    out += st.length ? '<span style="' + st.join(';') + '">' + inner + '</span>' : inner;
  }
  return linkify(out);
}

/* ---------- attachments ---------- */
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

/** Only https://wormhole.app (or a subdomain) is ever linked. Returns the normalised URL or null. */
export function safeFileUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!/(^|\.)wormhole\.app$/i.test(u.hostname)) return null;
  return u.toString();
}
/** null = no attachment; {invalid:true} = attachment present but unsafe; otherwise a clean object. */
export function cleanFile(f) {
  if (f === undefined || f === null) return null;
  if (typeof f !== 'object' || Array.isArray(f)) return { invalid: true };
  const url = safeFileUrl(f.url);
  if (!url) return { invalid: true };
  const exp = Number(f.expiresAt), uses = Number(f.uses);
  return {
    url,
    name: str(f.name, 120) || 'file',
    size: str(f.size, 32),
    expiresAt: Number.isFinite(exp) ? exp : 0,
    uses: (Number.isInteger(uses) && uses >= 0 && uses <= 1000) ? uses : 0
  };
}

/* ---------- avatars ---------- */
/** Only inline JPEG data URIs of bounded size. External URLs are an IP-tracking vector (L-08). */
export function safePhoto(s) {
  if (typeof s !== 'string' || s.length > LIMITS.MAX_PHOTO) return null;
  return /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s) ? s : null;
}

/** One member's pictures, as stored in avatars/{uid} ({photo, photo2}). `data` is the document's data, or null when the document
    is missing. Every value goes through safePhoto, so a hostile document can never put a URL or script into an <img>. */
export function cleanAvatarDoc(data) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  return { photo: d ? safePhoto(d.photo) : null, photo2: d ? safePhoto(d.photo2) : null, has: !!d };
}

/** What to draw for a member. `entry` is cleanAvatarDoc()'s result, or undefined while the document is still being fetched;
    `legacy` is the old users.photo. Until a member has an avatars document, their old profile photo keeps showing, so nothing
    changes for anyone before the migration has run. Once the document exists it is the only source (a removed picture stays removed). */
export function resolveAvatar(entry, legacy) {
  if (entry && entry.has) return { photo: safePhoto(entry.photo), photo2: safePhoto(entry.photo2) };
  return { photo: safePhoto(legacy), photo2: null };
}

/* ---------- reply reference ---------- */
/** A reply carries only the id and author of the quoted message, never its text, so deleting the original
    really removes it. The preview is looked up at render time. */
export function cleanQuote(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  if (typeof q.id !== 'string' || !q.id || q.id.length > 40) return null;
  if (typeof q.uid !== 'string' || !q.uid || q.uid.length > 40) return null;
  return { id: q.id, uid: q.uid };
}

/* ---------- decrypted envelope {b, r, f, q} ---------- */
export function cleanEnvelope(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { b: '', r: null, f: null, q: null };
  return {
    b: typeof o.b === 'string' ? o.b.slice(0, 20000) : '',
    r: cleanRuns(o.r),
    f: cleanFile(o.f),
    q: cleanQuote(o.q)
  };
}

/* ---------- composer -> runs ---------- */
/** Flattens a contenteditable (or any node-like tree: nodeType, nodeValue, tagName, style, dataset, childNodes)
    into styled runs. Kept free of DOM globals so it can be tested with plain objects. */
export function extractRuns(root) {
  const runs = [];
  const walk = (node, inh) => {
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) {
        if (ch.nodeValue) runs.push({ t: ch.nodeValue, ...inh });
      } else if (ch.nodeType === 1) {
        if (ch.tagName === 'BR') { runs.push({ t: '\n', ...inh }); continue; }
        const cs = ch.style || {};
        const next = { ...inh };
        const tag = ch.tagName;
        if (tag === 'B' || tag === 'STRONG' || (cs.fontWeight && +cs.fontWeight >= 600) || cs.fontWeight === 'bold') next.b = 1;
        if (tag === 'I' || tag === 'EM' || cs.fontStyle === 'italic') next.i = 1;
        if (tag === 'U') next.u = 1;
        if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') next.st = 1;
        const td = cs.textDecoration || cs.textDecorationLine || '';
        if (td.includes('underline')) next.u = 1;
        if (td.includes('line-through')) next.st = 1;
        const ds = ch.dataset || {};
        if (ds.font) next.f = ds.font;
        if (ds.size) next.sz = +ds.size;
        if (ds.color) next.c = ds.color;
        if (tag === 'DIV' || tag === 'P') { if (runs.length) runs.push({ t: '\n', ...inh }); }
        walk(ch, next);
      }
    }
  };
  walk(root, {});
  const out = [];
  for (const r of runs) {
    if (!r.t) continue;
    const p = out[out.length - 1];
    const same = p && p.b === r.b && p.i === r.i && p.u === r.u && p.st === r.st && p.f === r.f && p.sz === r.sz && p.c === r.c;
    if (same) p.t += r.t; else out.push({ ...r });
  }
  const styled = out.some(r => r.b || r.i || r.u || r.st || r.f || (r.sz && +r.sz !== 2) || r.c);
  const text = out.map(r => r.t).join('');
  return { text, rich: styled ? out : null };
}

/* ---------- private profile (profilePrivate/{uid}: only the owner and mutual followers can read it) ---------- */
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function cleanLinks(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const l of list) {
    if (!l || typeof l !== 'object') continue;
    const game = typeof l.game === 'string' ? l.game.trim().slice(0, 28) : '';
    const handle = typeof l.handle === 'string' ? l.handle.trim().slice(0, 40) : '';
    if (!game || !handle) continue;
    const k = (game + '|' + handle).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push({ game, handle });
    if (out.length >= 12) break;
  }
  return out;
}
/** {day:'YYYY-MM-DD', from:'HH:MM', to:'HH:MM', tz: minutes east of UTC} or null */
export function cleanAvail(a) {
  if (!a || typeof a !== 'object') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.day) || !HHMM.test(a.from) || !HHMM.test(a.to)) return null;
  if (!Number.isInteger(a.tz) || a.tz < -840 || a.tz > 840) return null;
  return { day: a.day, from: a.from, to: a.to, tz: a.tz };
}
/** "09:00 – 11:30" in the VIEWER's time zone, only on the day it was set (in the author's time zone); otherwise null */
export function availabilityText(a, nowMs, viewerTzMin) {
  a = cleanAvail(a);
  if (!a) return null;
  if (new Date(nowMs + a.tz * 60000).toISOString().slice(0, 10) !== a.day) return null;
  const [Y, Mo, D] = a.day.split('-').map(Number);
  const conv = hhmm => {
    const [h, m] = hhmm.split(':').map(Number);
    const v = new Date(Date.UTC(Y, Mo - 1, D, h, m) - a.tz * 60000 + viewerTzMin * 60000);
    return String(v.getUTCHours()).padStart(2, '0') + ':' + String(v.getUTCMinutes()).padStart(2, '0');
  };
  return conv(a.from) + ' – ' + conv(a.to);
}

/* ---------- polls (#everyone only) ----------
   A poll is a normal #everyone message whose `poll` field holds the options and an optional close time; votes are one
   document per voter at rooms/everyone/messages/{id}/votes/{voterUid} (the rules force the id to be the caller's uid). */
export const POLL = { MAX_Q: 200, MAX_OPT: 80, MIN_OPTS: 2, MAX_OPTS: 6, MAX_DAYS: 30 };
/** {opts, closesAt|null} or null. Everything read from the database is untrusted, so a malformed poll is simply not a poll. */
export function cleanPoll(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.opts)) return null;
  if (p.opts.length < POLL.MIN_OPTS || p.opts.length > POLL.MAX_OPTS) return null;
  if (!p.opts.every(o => typeof o === 'string' && o.trim() && o.length <= POLL.MAX_OPT)) return null;
  const c = p.closesAt;
  return { opts: p.opts.slice(), closesAt: (typeof c === 'number' && Number.isFinite(c) && c > 0) ? c : null };
}
export const pollIsOpen = (poll, nowMs) => !poll.closesAt || poll.closesAt > nowMs;
/** votes: Map or object of voterUid -> option index. Ignores anything that is not a valid index of this poll. */
export function tallyVotes(poll, votes, myUid) {
  const counts = poll.opts.map(() => 0); let total = 0, mine = null;
  const entries = votes instanceof Map ? [...votes] : Object.entries(votes || {});
  for (const [uid, opt] of entries) {
    if (!Number.isInteger(opt) || opt < 0 || opt >= counts.length) continue;
    counts[opt]++; total++; if (uid === myUid) mine = opt;
  }
  return { counts, total, mine };
}

/* ---------- login-screen rating (config/rating, written only by the admin script, readable without signing in) ---------- */
/** {value 0..5 (one decimal), count|null, label} or null */
export function cleanRating(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (typeof r.value !== 'number' || !Number.isFinite(r.value) || r.value < 0 || r.value > 5) return null;
  const count = Number.isInteger(r.count) && r.count >= 0 && r.count <= 1e9 ? r.count : null;
  const label = typeof r.label === 'string' ? r.label.slice(0, 40) : '';
  return { value: Math.round(r.value * 10) / 10, count, label };
}

/* ---- incremental message rendering (v1.7.0, Tier 2) ----
   Drawing 300 messages from scratch costs about half a second per incoming message on a normal CPU and several seconds on a slow phone.
   msgSig() is a fingerprint of everything a message row contains; planRender() compares the previous render's fingerprints with the new
   rows and decides whether only the END of the list needs redrawing. It answers null ("draw everything, as before") unless that is safe:
     - identical rows  -> null (a caller that asks again with the same rows wants a refresh, e.g. after the key unlocked)
     - the first different row is more than `tail` rows from the end -> null
     - the window slid by more than `maxSlide` rows, or nothing lines up -> null
   otherwise { drop, cut }: the first `drop` previous rows left the window (the new first row is redrawn, it loses its "grouped" look),
   the next rows are kept, and everything from new-row index `cut` on is redrawn. */
export const msgSig = m => { try { return JSON.stringify(m); } catch (e) { return 'x' + Math.random(); } };
export function planRender(prev, next, { tail = 3, maxSlide = 5 } = {}) {
  if (!Array.isArray(prev) || !Array.isArray(next) || !prev.length || !next.length) return null;
  let drop = -1;
  for (let d = 0; d <= Math.min(maxSlide, prev.length - 1); d++) if (prev[d] === next[0]) { drop = d; break; }
  if (drop < 0) return null;
  let m = 0;
  while (m < next.length && drop + m < prev.length && prev[drop + m] === next[m]) m++;
  if (drop === 0 && m === prev.length && m === next.length) return null;     // nothing changed: caller wants a full refresh
  if (prev.length - (drop + m) > tail) return null;                           // an older row changed
  return { drop, cut: m };
}

/* ===== Statistics sheet (v1.7.0) =====
   The numbers are written by the owner's `create-user.js usage` command and are ESTIMATES, not live. Whatever the documents hold, the sheet only ever
   draws numbers and the fixed labels below (an unknown area id is dropped), so a bad or hostile document cannot put text or markup on the page. */
export const USAGE_AREAS = {
  profiles: 'Profiles', pictures: 'Pictures', keys: 'Encryption keys', follows: 'Follows and requests',
  public: 'Public chat (#everyone)', dms: 'Direct messages', private: 'Read markers and notifications', logs: 'Logs and records'
};
const USAGE_MAX = 1e13;                                   // 10 TB: anything above is nonsense
const unum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? Math.min(Math.floor(v), USAGE_MAX) : 0;
export function formatBytes(n) {
  n = unum(n);
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB']; let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? Math.round(v) : v >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100) + ' ' + u[i];
}
export function cleanUsage(d, asOfMs) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const limitBytes = unum(d.limitBytes) || 1073741824;
  const areas = (Array.isArray(d.areas) ? d.areas : []).filter(a => a && typeof a === 'object' && Object.prototype.hasOwnProperty.call(USAGE_AREAS, a.id))
    .map(a => ({ id: a.id, label: USAGE_AREAS[a.id], bytes: unum(a.bytes), docs: unum(a.docs) })).sort((x, y) => y.bytes - x.bytes);
  return { usedBytes: unum(d.usedBytes), limitBytes, docs: unum(d.docs), areas, partial: Array.isArray(d.skipped) && d.skipped.length > 0, asOfMs: unum(asOfMs) };
}
export function cleanMyUsage(d, asOfMs) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const o = {}; for (const k of ['messages', 'messageBytes', 'dmMessages', 'dmBytes', 'pictureBytes', 'profileBytes', 'totalBytes']) o[k] = unum(d[k]);
  o.asOfMs = unum(asOfMs); return o;
}
export function usageState(t, nowMs) {
  const pct = t.limitBytes ? Math.round(t.usedBytes / t.limitBytes * 1000) / 10 : 0;
  const ageDays = t.asOfMs ? Math.max(0, Math.floor((nowMs - t.asOfMs) / 86400000)) : 9999;
  return { pct, freeBytes: Math.max(0, t.limitBytes - t.usedBytes), warn: pct >= 70, full: pct >= 95, ageDays, stale: ageDays > 7 };
}

/* ===== Incognito (v1.8.0) =====
   A message in an incognito thread carries `expireAt` (about an hour ahead). The page hides it one hour after its SERVER time (createdAt), not by the
   phone's guess of the expiry; the database copy is removed later by `create-user.js purge-expired` (or a Firestore TTL policy on `expireAt`). */
export const INCOG_MS = 3600000;
const _ms = t => (t && typeof t.toMillis === 'function') ? t.toMillis() : (typeof t === 'number' ? t : 0);
export function isExpired(m, nowMs) {
  if (!m || !m.expireAt) return false;
  const c = _ms(m.createdAt);
  return c > 0 && nowMs >= c + INCOG_MS;           // a message whose server time has not arrived yet (our own, just sent) is never hidden
}
/* the soonest moment any visible message of `rows` expires, in ms from now (null when none will) */
export function nextExpiryIn(rows, nowMs) {
  let best = null;
  for (const m of rows) {
    if (!m || !m.expireAt || m.deleted) continue;
    const c = _ms(m.createdAt); if (!c) continue;
    const left = c + INCOG_MS - nowMs; if (left > 0 && (best === null || left < best)) best = left;
  }
  return best;
}
