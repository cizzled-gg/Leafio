// Minimal static server for public/ (module scripts need correct MIME types).
import { createServer } from 'node:http'; import { readFile } from 'node:fs/promises'; import { extname, join, normalize } from 'node:path'; import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../../public/', import.meta.url));
// Apply the real hosting headers from public/_headers so tests see what Cloudflare will send.
// enforceCsp: the shipped CSP is Report-Only; for tests it is sent as ENFORCING so any violation is a hard failure.
// "upgrade-insecure-requests" is dropped in tests only: it would rewrite http://127.0.0.1 subresources to https.
import { readFileSync } from 'node:fs';
export function parseHeaders(text) {
  const rules = []; let cur = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { path: line.trim(), h: {} }; rules.push(cur); }
    else if (cur) { const i = line.indexOf(':'); cur.h[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  }
  return rules;
}
export function headersFor(rules, pathname, { enforceCsp = true } = {}) {
  const p = pathname === '/' ? '/index.html' : pathname, out = {};
  for (const r of rules) if (r.path === '/*' || r.path === p) Object.assign(out, r.h);
  if (enforceCsp && out['Content-Security-Policy-Report-Only']) {
    out['Content-Security-Policy'] = out['Content-Security-Policy-Report-Only'].replace(/;?\s*upgrade-insecure-requests/, '');
    delete out['Content-Security-Policy-Report-Only'];
  }
  return out;
}
const HEADER_RULES = parseHeaders(readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain' };
export function serve(port = 0) {
  const srv = createServer(async (req, res) => {
    try { const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); const f = join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
      if (!f.startsWith(ROOT)) throw new Error('outside'); const b = await readFile(f); res.writeHead(200, { ...headersFor(HEADER_RULES, p, { enforceCsp: process.env.CSP !== 'report-only' }), 'content-type': MIME[extname(f)] || 'application/octet-stream' }); res.end(b);
    } catch { res.writeHead(404); res.end('nf'); } });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r({ srv, port: srv.address().port })));
}
