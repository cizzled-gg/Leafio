import http from 'node:http';
const MODE = process.env.MODE || 'secure';       // secure | leaky | opensignup
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const tok = (uid, claims) => `h.${b64u({ user_id: uid, ...claims })}.s`;
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
const deny = res => send(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' } });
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
      if (req.method === 'GET' && path === '/users/uidA') return send(res, 200, { name: 'x/users/uidA', fields: {} });
      if (req.method === 'GET' && path === '/users') return send(res, 200, { documents: [{ name: 'p/documents/users/uidA' }, { name: 'p/documents/users/uidB' }] });
      if (MODE === 'leaky' && req.method === 'PATCH' && path.startsWith('/users/uidB')) return send(res, 200, {});
      return deny(res);
    }
    if (p === '/') return send(res, 200, {}, { 'Content-Security-Policy-Report-Only': "default-src 'none'", 'X-Content-Type-Options': 'nosniff' });
    send(res, 404, {});
  });
}).listen(Number(process.env.PORT || 8799));
