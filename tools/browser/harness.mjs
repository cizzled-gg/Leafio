// Shared helpers: start the static server, launch Chromium, intercept Firebase SDK imports with the in-memory stub.
import { createRequire } from 'node:module'; import { execSync } from 'node:child_process';
import { serve } from './serve.mjs'; import { APP, AUTH, FIRESTORE } from './fb-stub.mjs';
function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const c of ['playwright', process.env.PLAYWRIGHT_PATH, (() => { try { return execSync('npm root -g').toString().trim() + '/playwright'; } catch { return null; } })()].filter(Boolean)) {
    try { return req(c); } catch {} }
  throw new Error('playwright not found: npm i -D playwright (or set PLAYWRIGHT_PATH)');
}
// Everything the pages wrote/read through the stand-in, collected as each page closes (tools/rules-shape.mjs checks it against firestore.rules).
export const allWrites = [], allReads = [];
export async function open({ accounts = {}, store = {}, user = null, viewport = { width: 1280, height: 800 } } = {}) {
  const { chromium } = loadPlaywright();
  const { srv, port } = await serve();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', e => problems.push('PAGEERROR: ' + (e.stack || e.message).split('\n').slice(0, 3).join(' | ')));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push('CONSOLE.ERROR: ' + m.text().slice(0, 300)); });
  page.on('requestfailed', r => { if (!/fonts\.(googleapis|gstatic)\.com/.test(r.url())) problems.push('REQUESTFAILED: ' + r.url().slice(0, 120)); });
  // CSP violations (the server sends the shipped policy in enforcing mode, see serve.mjs) fail the run like any page error.
  await page.exposeFunction('__cspReport', m => problems.push('CSP VIOLATION: ' + m));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e =>
    globalThis.__cspReport(e.violatedDirective + ' blocked ' + (e.blockedURI || 'inline') + ' at ' + (e.sourceFile || '').split('/').pop() + ':' + e.lineNumber)));
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1:' + port)) return route.continue();
    const js = b => route.fulfill({ status: 200, contentType: 'text/javascript', body: b });
    if (/gstatic\.com\/firebasejs\/[^/]+\/firebase-app\.js/.test(u)) return js(APP);
    if (/gstatic\.com\/firebasejs\/[^/]+\/firebase-auth\.js/.test(u)) return js(AUTH);
    if (/gstatic\.com\/firebasejs\/[^/]+\/firebase-firestore\.js/.test(u)) return js(FIRESTORE);
    return route.abort();                                  // fonts etc.: offline
  });
  await page.addInitScript(({ accounts, store, user }) => {
    const S = globalThis.__FB = globalThis.__FB || {}; S.accounts = accounts; S.store = new Map(Object.entries(store));
    if (user) S.__bootUser = user;
  }, { accounts, store, user });
  return { page, ctx, browser, problems, url: `http://127.0.0.1:${port}/`, close: async () => {
    try { const w = await page.evaluate(() => ({ w: (globalThis.__FB && globalThis.__FB.writes) || [], r: (globalThis.__FB && globalThis.__FB.reads) || [] })); allWrites.push(...w.w); allReads.push(...w.r); } catch {}
    await browser.close(); srv.close(); } };
}
