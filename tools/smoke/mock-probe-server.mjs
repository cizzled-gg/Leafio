import http from 'node:http';
const MODE = process.env.MODE || 'secure';       // secure | leaky | opensignup
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const tok = (uid, claims) => `h.${b64u({ user_id: uid, ...claims })}.s`;
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
const deny = res => send(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' } });
// Self-test server for tools/probe.mjs: a tiny stand-in for Firestore's REST API with a few of the real rules' decisions.
// MODE=secure (default): refuses what the real rules refuse, ACCEPTS valid writes. leaky: accepts every write and read.
// opensignup: strangers can register. nocommit: even valid documents:commit writes are refused (the probe must then distrust its own denials).
const msgs = new Map([['foreign1', { uid: 'uidB', rev: 0, text: 'hello from another member' }]]);     // #everyone messages: id -> {uid, rev, text, deleted}
const fv = f => f && (f.stringValue ?? f.integerValue ?? f.booleanValue);
function commitOk(b, me, claims) {                               // the mini rules: only the decisions the probe's checks depend on
  const w = b.writes && b.writes[0]; if (!w) return false;
  const path = w.update.name.split('/documents/')[1], f = w.update.fields || {}, mask = w.updateMask && w.updateMask.fieldPaths;
  const times = (w.updateTransforms || []).map(t => t.fieldPath); let m;
  if ((m = path.match(/^presence\/(.+)$/))) return m[1] === me && times.includes('at') && ['available', 'offline'].includes(fv(f.mode));
  if ((m = path.match(/^avatars\/(.+)$/)))                       // own document only, two optional pictures that are inline JPEGs or null, server time
    return m[1] === me && times.includes('updatedAt') && Object.keys(f).every(k => ['photo', 'photo2'].includes(k)) && Object.values(f).every(v => 'nullValue' in v || /^data:image\/jpeg;base64,/.test(fv(v) || ''));
  if (path === 'rooms/everyone') return claims.mod === true;
  if ((m = path.match(/^rooms\/everyone\/reactions\/(.+)$/))) return m[1].endsWith('_' + me) && fv(f.uid) === me && times.includes('at');
  if (/^notifications\//.test(path)) return ['follow-request', 'follow-accepted'].includes(fv(f.type)) && fv(f.from) === me && times.includes('createdAt');
  if ((m = path.match(/^rooms\/everyone\/messages\/([^/]+)$/))) {
    const id = m[1], cur = msgs.get(id);
    if (!mask) {                                                  // create
      if (cur || fv(f.uid) !== me || !times.includes('createdAt') || !Object.keys(f).every(k => ['uid', 'text', 'rich', 'file', 'q', 'poll'].includes(k))) return false;
      if (String(fv(f.text) || '').length > 5999) return false;
      if (f.file && !/^https:\/\/([a-z0-9-]+\.)*wormhole\.app/.test(fv(f.file.mapValue.fields.url) || '')) return false;
      if (f.q && !Object.keys(f.q.mapValue.fields).every(k => ['id', 'uid'].includes(k))) return false;
      msgs.set(id, { uid: me, rev: 0, text: fv(f.text) }); return true;
    }
    if (!cur || cur.uid !== me) return false;                     // only the author may change a message
    if (mask.includes('deleted')) { if (!f.deleted) return false; cur.deleted = true; return true; }
    if (!mask.every(k => ['text', 'rich', 'rev', 'editedAt'].includes(k)) || !times.includes('editedAt')) return false;
    if (Number(fv(f.rev)) !== cur.rev + 1) return false;          // the revision must advance by exactly one
    cur.rev += 1; return true;
  }
  return false;
}
http.createServer((req, res) => {
  let body=''; req.on('data', c=>body+=c); req.on('end', () => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname; const auth = req.headers.authorization || '';
    const claims = auth ? JSON.parse(Buffer.from(auth.split('.')[1], 'base64url').toString()) : null;
    if (p.endsWith('accounts:signUp')) return MODE === 'opensignup' ? send(res, 200, { idToken: tok('strangerUid', {}) }) : send(res, 400, { error: { message: 'ADMIN_ONLY_OPERATION' } });
    if (p.endsWith('accounts:signInWithPassword')) { const j = JSON.parse(body || '{}'); return j.password === 'pw' ? send(res, 200, { idToken: tok('uidA', { member: true }), localId: 'uidA' }) : send(res, 400, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } }); }
    if (p.endsWith('accounts:lookup')) return send(res, 200, { users: [{ localId: 'strangerUid' }] });
    if (p.endsWith('accounts:delete')) return send(res, 200, {});
    if (p.includes('/documents')) {
      const path = p.split('/documents')[1] || '';
      if (path.startsWith('/usernames/')) return send(res, 200, { fields: { uid: { stringValue: 'uidA' }, loginEmail: { stringValue: 'alice@wire.local' } } });
      if (!claims) return MODE === 'leaky' && path.startsWith('/users') ? send(res, 200, { documents: [] }) : deny(res);
      if (!claims.member) return deny(res);
      const me = claims.user_id;
      if (path === ':commit') return MODE === 'leaky' ? send(res, 200, {}) : MODE === 'nocommit' ? deny(res) : (commitOk(JSON.parse(body || '{}'), me, claims) ? send(res, 200, {}) : deny(res));
      if (req.method === 'GET' && path === '/rooms/everyone/messages') return send(res, 200, { documents: [...msgs].map(([id, m]) => ({ name: `projects/p/databases/(default)/documents/rooms/everyone/messages/${id}`, fields: { uid: { stringValue: m.uid }, text: { stringValue: m.text || '' }, rev: { integerValue: String(m.rev) }, ...(m.deleted ? { deleted: { booleanValue: true } } : {}) } })) });
      if (req.method === 'GET' && path === '/profilePrivate/' + me) return send(res, 404, { error: { code: 404, status: 'NOT_FOUND' } });
      if (req.method === 'GET' && path.startsWith('/profilePrivate/')) return MODE === 'leaky' ? send(res, 200, { fields: {} }) : deny(res);
      if (req.method === 'GET' && path === '/avatars') return MODE === 'leaky' ? send(res, 200, { documents: [] }) : deny(res);
      if (req.method === 'GET' && path.startsWith('/follows/')) return send(res, 404, { error: { code: 404, status: 'NOT_FOUND' } });
      if (req.method === 'GET' && path === '/users/uidA') return send(res, 200, { name: 'x/users/uidA', fields: {} });
      if (req.method === 'GET' && path === '/users') return send(res, 200, { documents: [{ name: 'p/documents/users/uidA' }, { name: 'p/documents/users/uidB' }] });
      if (MODE === 'leaky' && req.method === 'PATCH' && path.startsWith('/users/')) return send(res, 200, {});
      return deny(res);
    }
    if (p === '/') return send(res, 200, {}, { 'Content-Security-Policy-Report-Only': "default-src 'none'", 'X-Content-Type-Options': 'nosniff' });
    send(res, 404, {});
  });
}).listen(Number(process.env.PORT || 8799));
