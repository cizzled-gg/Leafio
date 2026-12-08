// In-memory stand-in for the three Firebase SDK modules the page imports from gstatic.com.
// NOT Firebase: no rules, no indexes, no server time semantics. It lets the REAL index.html + style.css + app.js run in a real
// browser so UI/JS bugs (load-time errors, broken handlers, rendering) can be found without a project. Rules are NOT exercised.
// Served to the page by tools/browser/run.mjs through request interception.

export const APP = `export const initializeApp = () => ({ __app: true });`;

export const AUTH = `
const S = globalThis.__FB = globalThis.__FB || {};
const listeners = new Set();
const auth = { currentUser: null };
const fire = () => listeners.forEach(cb => { try { cb(auth.currentUser); } catch (e) { console.error('auth listener', e); } });
const mkUser = (uid, email, claims) => ({ uid, email, getIdTokenResult: async () => ({ claims }), getIdToken: async () => 'tok-' + uid });
S.setUser = (u) => { auth.currentUser = u ? mkUser(u.uid, u.email, u.claims || { member: true }) : null; fire(); };
export const initializeAuth = () => auth;
export const indexedDBLocalPersistence = {}; export const browserLocalPersistence = {};
export const onAuthStateChanged = (a, cb) => { listeners.add(cb); setTimeout(() => { try { cb(auth.currentUser); } catch (e) { console.error('auth listener', e); } }, 0); return () => listeners.delete(cb); };
export const signInWithEmailAndPassword = async (a, email, pw) => {
  const acct = (S.accounts || {})[email];
  if (!acct || acct.pw !== pw) { const e = new Error('bad credentials'); e.code = 'auth/invalid-credential'; throw e; }
  S.setUser({ uid: acct.uid, email, claims: acct.claims || { member: true } }); return { user: auth.currentUser };
};
export const signOut = async () => { S.setUser(null); };
export const updatePassword = async () => {};
export const EmailAuthProvider = { credential: (e, p) => ({ e, p }) };
export const reauthenticateWithCredential = async () => {};
`;

export const FIRESTORE = `
const S = globalThis.__FB = globalThis.__FB || {};
const store = S.store = S.store || new Map();            // path -> data
const watchers = new Set();                              // {target, cb}
const clone = v => v === undefined ? v : structuredClone(v);
export class Timestamp { constructor(ms){ this._ms = ms; } toMillis(){ return this._ms; } toDate(){ return new Date(this._ms); } get seconds(){ return Math.floor(this._ms/1000); } static now(){ return new Timestamp(Date.now()); } static fromMillis(m){ return new Timestamp(m); } }
const SERVER = { __sentinel: 'ts' }, DEL = { __sentinel: 'del' };
export const serverTimestamp = () => SERVER; export const deleteField = () => DEL;
export const arrayUnion = (...v) => ({ __sentinel: 'au', v }); export const arrayRemove = (...v) => ({ __sentinel: 'ar', v });
export const getFirestore = () => ({ __db: true });
const join = segs => segs.join('/');
export const doc = (db, ...segs) => { if (db && db.__col) { segs = [db.path, ...(segs.length ? segs : ['auto' + Math.random().toString(36).slice(2, 12)])]; } return { __doc: true, path: join(segs.flatMap(s => String(s).split('/'))), id: String(segs[segs.length-1]).split('/').pop() }; };
export const collection = (db, ...segs) => ({ __col: true, path: join(segs.flatMap(s => String(s).split('/'))) });
export const where = (f, op, v) => ({ k: 'where', f, op, v }); export const orderBy = (f, d='asc') => ({ k: 'order', f, d });
export const limit = n => ({ k: 'limit', n }); export const limitToLast = n => ({ k: 'limitLast', n });
export const query = (col, ...cs) => ({ __q: true, col, cs });
const apply = (data, cur) => {
  const out = clone(cur) || {};
  for (const [k, v] of Object.entries(data)) {
    if (v && v.__sentinel === 'ts') out[k] = Date.now();
    else if (v && v.__sentinel === 'del') delete out[k];
    else if (v && v.__sentinel === 'au') out[k] = [...new Set([...(out[k]||[]), ...v.v])];
    else if (v && v.__sentinel === 'ar') out[k] = (out[k]||[]).filter(x => !v.v.includes(x));
    else if (v instanceof Timestamp) out[k] = v._ms;
    else out[k] = clone(v);
  }
  return out;
};
const wrapOut = (d) => { if (!d) return d; const o = {}; for (const [k, v] of Object.entries(d)) o[k] = (typeof v === 'number' && /(^|[a-z])(at|At|ts|Ts|Seen|seen|expires|Expires|asOf)$/.test(k) && v > 1e12) ? new Timestamp(v) : clone(v); return o; };
const snapOf = (path) => { const d = store.get(path); return { id: path.split('/').pop(), ref: { path }, exists: () => d !== undefined, data: () => wrapOut(d) }; };
const parentOf = p => p.split('/').slice(0, -1).join('/');
const runQuery = (qq) => {
  const col = qq.__q ? qq.col : qq; const cs = qq.__q ? qq.cs : [];
  let rows = [...store.keys()].filter(p => parentOf(p) === col.path).map(p => ({ p, d: store.get(p) }));
  for (const c of cs) if (c.k === 'where') rows = rows.filter(({ d }) => c.op === '==' ? d[c.f] === c.v : c.op === 'array-contains' ? (d[c.f]||[]).includes(c.v) : c.op === 'in' ? c.v.includes(d[c.f]) : true);
  const o = cs.find(c => c.k === 'order'); if (o) rows.sort((a, b) => (a.d[o.f] > b.d[o.f] ? 1 : a.d[o.f] < b.d[o.f] ? -1 : 0) * (o.d === 'desc' ? -1 : 1));
  const ll = cs.find(c => c.k === 'limitLast'); if (ll) rows = rows.slice(-ll.n);
  const l = cs.find(c => c.k === 'limit'); if (l) rows = rows.slice(0, l.n);
  const docs = rows.map(({ p }) => snapOf(p));
  return { docs, size: docs.length, empty: docs.length === 0, forEach: f => docs.forEach(f), docChanges: () => docs.map(d => ({ type: 'added', doc: d })) };
};
const S_reads = S.reads = S.reads || [];
const logRead = (kind, path) => { if (!S_reads.some(r => r.kind === kind && r.path === path)) S_reads.push({ kind, path }); };
export const getDoc = async (ref) => { logRead('get', ref.path); return snapOf(ref.path); };
export const getDocs = async (q) => { logRead('list', q.__q ? q.col.path : q.path); return runQuery(q); };
const notify = (path) => watchers.forEach(w => {
  const t = w.target;
  if (t.__doc && t.path === path) w.cb(snapOf(path));
  else if (!t.__doc && (t.__q ? t.col.path : t.path) === parentOf(path)) w.cb(runQuery(t));
});
// Every write the page attempts is logged in S.writes ({op, path, data, ok}); tools/rules-shape.mjs compares that log with firestore.rules.
// S.deny = path => boolean lets a test make the stand-in refuse a write the way Firestore rules would (error code permission-denied).
// A batch is ATOMIC like the real one: if any operation is refused, nothing in the batch is applied.
const S_writes = S.writes = S.writes || [];
const refuse = (path) => { const e = new Error('permission-denied: ' + path); e.code = 'permission-denied'; return e; };
const preflight = (op, path) => { if (S.deny && S.deny(path)) throw refuse(path); if (op === 'update' && !store.has(path)) { const e = new Error('not-found'); e.code = 'not-found'; throw e; } };
const log = (op, path, data, opts) => S_writes.push({ op, path, data: data === undefined ? undefined : clone(data), merge: !!(opts && opts.merge) });
const doSet = (ref, data, opts) => { store.set(ref.path, opts && opts.merge ? apply(data, store.get(ref.path)) : apply(data, {})); notify(ref.path); };
const doUpdate = (ref, data) => { store.set(ref.path, apply(data, store.get(ref.path))); notify(ref.path); };
const doDelete = (ref) => { store.delete(ref.path); notify(ref.path); };
export const setDoc = async (ref, data, opts) => { preflight('set', ref.path); log('set', ref.path, data, opts); doSet(ref, data, opts); };
export const updateDoc = async (ref, data) => { preflight('update', ref.path); log('update', ref.path, data); doUpdate(ref, data); };
export const addDoc = async (col, data) => { const id = 'auto' + Math.random().toString(36).slice(2, 10); const p = col.path + '/' + id; preflight('set', p); log('add', p, data); doSet({ path: p }, data); return { id, path: p }; };
export const deleteDoc = async (ref) => { preflight('delete', ref.path); log('delete', ref.path); doDelete(ref); };
export const writeBatch = () => {
  const ops = [];
  const b = {
    set: (r, d, o) => (ops.push({ op: 'set', r, d, o }), b),
    update: (r, d) => (ops.push({ op: 'update', r, d }), b),
    delete: r => (ops.push({ op: 'delete', r }), b),
    commit: async () => {
      for (const o of ops) preflight(o.op, o.r.path);                      // all-or-nothing: refuse before applying anything
      for (const o of ops) {
        if (o.op === 'set') { log('set', o.r.path, o.d, o.o); doSet(o.r, o.d, o.o); }
        else if (o.op === 'update') { log('update', o.r.path, o.d); doUpdate(o.r, o.d); }
        else { log('delete', o.r.path); doDelete(o.r); }
      }
    } };
  return b;
};
S.put = (path, data) => { store.set(path, structuredClone(data)); notify(path); };   // test hook: write as 'someone else' and notify listeners
export const onSnapshot = (target, cb, errCb) => {
  logRead(target.__doc ? 'get' : 'list', target.__doc ? target.path : (target.__q ? target.col.path : target.path));
  const w = { target, cb: typeof cb === 'function' ? cb : (cb && cb.next) || (() => {}) };
  watchers.add(w);
  const lagMs = (globalThis.__FB_LAG && globalThis.__FB_LAG[target.__doc ? target.path : (target.__q ? target.col.path : target.path)]) || 0;   // test hook: slow first snapshot of one path
  setTimeout(() => { try { w.cb(target.__doc ? snapOf(target.path) : runQuery(target)); } catch (e) { console.error('snapshot cb', e); if (errCb) errCb(e); } }, lagMs);
  return () => watchers.delete(w);
};
`;
