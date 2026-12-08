// Frame-time benchmark for the "lag" report: how long does the browser take per frame while the page is idle and while scrolling?
//   node tools/frames.mjs            # compares the shipped CSS with variants that switch single effects off
// Headless Chromium paints in software, so the absolute numbers are WORSE than a real GPU; only compare variants with each other.
import { open } from './browser/harness.mjs';
const accounts = { 'alice@wire.local': { uid: 'uidA', pw: 'pw-alice' } };
const st = { 'users/uidA': { displayName: 'Alice', username: 'alice' }, 'users/uidB': { displayName: 'Bob', username: 'bob' } };
for (let i = 0; i < 120; i++) st['rooms/everyone/messages/m' + String(i).padStart(4, '0')] = { uid: i % 2 ? 'uidA' : 'uidB', createdAt: Date.now() - (120 - i) * 60000, text: 'message number ' + i + ' with some words in it' };
const VARIANTS = {
  shipped: '',
  'app-hidden': '#app{visibility:hidden !important;}',
  'no-aurora-blur': '#aurora span{filter:none !important;}',
  'no-aurora-anim': '#aurora span{animation:none !important;}',
  'no-aurora': '#aurora{display:none !important;}',
  'no-backdrop': '*{backdrop-filter:none !important;-webkit-backdrop-filter:none !important;}',
  'no-grain': '#grain{display:none !important;}',
  'none-of-them': '#aurora{display:none !important;}#grain{display:none !important;}*{backdrop-filter:none !important;-webkit-backdrop-filter:none !important;}',
};
const only = (process.env.VARIANTS || '').split(',').filter(Boolean);
const h = await open({ accounts, store: st, viewport: { width: 1600, height: 900 } });
await h.page.goto(h.url, { waitUntil: 'load' });
await h.page.fill('#lgUser', 'alice'); await h.page.fill('#lgPass', 'pw-alice'); await h.page.click('#lgBtn');
await h.page.waitForSelector('#app.on'); await h.page.waitForTimeout(2500);
const measure = () => h.page.evaluate(() => new Promise(res => {
  const box = document.querySelector('#msgs'); const t = []; let last = performance.now(), n = 0, dir = 1;
  const step = now => { t.push(now - last); last = now; n++; box.scrollTop += dir * 40; if (box.scrollTop <= 0 || box.scrollTop + box.clientHeight >= box.scrollHeight) dir = -dir; if (n < 40) requestAnimationFrame(step); else { t.shift(); t.sort((a, b) => a - b); res({ median: +t[t.length >> 1].toFixed(1), p95: +t[Math.floor(t.length * .95)].toFixed(1), frames: t.length }); } };
  requestAnimationFrame(step);
}));
const cdp = await h.page.context().newCDPSession(h.page); await cdp.send('Performance.enable');
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
for (const [name, css] of Object.entries(VARIANTS)) {
  if (only.length && !only.includes(name)) continue;
  await h.page.evaluate(c => { document.getElementById('__v')?.remove(); const s = document.createElement('style'); s.id = '__v'; s.textContent = c; document.head.append(s); }, css);
  await h.page.waitForTimeout(400);
  const a = await metrics(); const r = await measure(); const b = await metrics(); const d = k => Math.round((b[k] - a[k]) * 1000 / r.frames * 10) / 10;
  console.log(name.padEnd(16), 'ms/frame median', r.median, ' p95', r.p95, ' | per frame: script', d('ScriptDuration'), 'layout', d('LayoutDuration'), 'style', d('RecalcStyleDuration'), 'task', d('TaskDuration'));
}
await h.close();
