// Measure how heavy the page is, BEFORE anyone optimises or restyles it (Tier 2). Chromium only, Firebase replaced by the in-memory stand-in.
//   node tools/perf.mjs                       # 300 messages, CPU at 1x / 4x / 6x slower
//   PERF_MESSAGES=300 PERF_RATES=1,4 node tools/perf.mjs
// READ THE NUMBERS HONESTLY: they come from a desktop/server CPU with no network. "4x" and "6x" slow the CPU down (Chromium DevTools throttling),
// which is a rough stand-in for a low-end phone, NOT a phone. Compare a number only with another number from the SAME machine type
// (sandbox vs sandbox, Codespace vs Codespace). The point is "did this change make it worse?", not "is it fast in absolute terms".
// Nothing here fails the build yet: there is no baseline to hold anyone to. Tier 3 will turn the baseline into limits.
import { open } from './browser/harness.mjs';
import { RED, BLUE, GREEN } from './browser/jpegs.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const N = Number(process.env.PERF_MESSAGES || 300);
const RATES = (process.env.PERF_RATES || '1,4,6').split(',').map(Number).filter(r => r >= 1);
const accounts = { 'alice@wire.local': { uid: 'uidA', pw: 'pw-alice' } };
const people = ['uidA', 'uidB', 'uidC', 'uidD', 'uidE'];
const NAMES = ['Alice', 'Bob', 'Cleo', 'Dev', 'Eli'];

function perfStore(n) {
  const st = {};
  people.forEach((u, i) => { st['users/' + u] = { displayName: NAMES[i], username: NAMES[i].toLowerCase(), status: 'around', bio: 'hello', mood: '🙂' }; });
  st['avatars/uidB'] = { photo: RED }; st['avatars/uidC'] = { photo: BLUE, photo2: GREEN }; st['avatars/uidD'] = { photo: GREEN };
  st['follows/f1'] = { from: 'uidA', to: 'uidB' }; st['follows/f2'] = { from: 'uidB', to: 'uidA' };
  st['dms/uidA_uidB'] = { participants: ['uidA', 'uidB'], lastMessageAt: Date.now() - 1000, lastSender: 'uidB' };
  const now = Date.now(), short = ['ok', 'lol same', 'on my way', 'did you see that?', 'nice one 👍', 'brb', 'meeting at 5', 'thanks!'];
  const medium = 'This is a medium sized message that talks about plans for the weekend, what to bring, and who is driving, with a couple of details so it wraps onto more than one line on a phone. ';
  const long = ('A long one. '.repeat(40) + '\nSecond paragraph with a link https://example.com/some/long/path?x=1 and more words.\n').repeat(2);
  for (let i = 0; i < n; i++) {
    const k = i % 20; const text = k < 12 ? short[i % short.length] + ' #' + i : k < 17 ? medium + '#' + i : k < 19 ? long + '#' + i : 'link https://example.com/' + i;
    st['rooms/everyone/messages/m' + String(i).padStart(4, '0')] = { uid: people[1 + (i % 4)], createdAt: now - (n - i) * 60000, text: i === n - 1 ? 'PERF-LAST message' : text };
  }
  const hex = e => [...e].map(c => c.codePointAt(0).toString(16)).join('-'), ems = ['👍', '❤️', '😂', '🔥'];
  for (let i = 0; i < n; i += 3) for (let j = 0; j < 2; j++) { const u = people[1 + ((i + j) % 4)], e = ems[(i + j) % 4]; const mid = 'm' + String(i).padStart(4, '0'); st[`rooms/everyone/reactions/${mid}_${hex(e)}_${u}`] = { mid, emoji: e, uid: u, at: now - 1000 }; }
  return st;
}

const INIT = `(() => { window.__perf = { long: [], frames: [] };
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__perf.long.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch (e) {} })();`;

const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const r1 = x => x == null ? null : Math.round(x * 10) / 10;

async function oneRun(rate) {
  const h = await open({ accounts, store: perfStore(N), viewport: { width: 1280, height: 800 } });
  const out = { rate };
  try {
    await h.page.addInitScript(INIT);
    const cdp = await h.page.context().newCDPSession(h.page);
    await cdp.send('Performance.enable');
    // sign in UNTHROTTLED (creating the DM key is a slow password hash that would drown the measurement), then throttle
    await h.page.goto(h.url, { waitUntil: 'load' });
    await h.page.fill('#lgUser', 'alice'); await h.page.fill('#lgPass', 'pw-alice');
    const t0 = Date.now(); await h.page.click('#lgBtn');
    await h.page.waitForSelector('#app.on', { timeout: 20000 });
    await h.page.waitForFunction(() => document.querySelector('#msgs')?.innerText.includes('PERF-LAST'), null, { timeout: 20000 });
    out.signInToLastMessageMs = Date.now() - t0;            // includes the one-off key creation; informational only
    await h.page.waitForTimeout(1500);
    if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await h.page.evaluate(() => { window.__perf.long.length = 0; });

    // A. room switch: open the DM, then come back to #everyone and time until the newest message is on screen again
    await h.page.click('#dmList .row'); await h.page.waitForTimeout(600 * Math.min(rate, 3));
    const back = await h.page.evaluate(async () => {
      const t = performance.now(); document.querySelector('#rowEveryone').click();
      await new Promise(res => { const ok = () => document.querySelector('#msgs')?.innerText.includes('PERF-LAST'); if (ok()) return res(); const mo = new MutationObserver(() => { if (ok()) { mo.disconnect(); res(); } }); mo.observe(document.querySelector('#msgs'), { childList: true, subtree: true, characterData: true }); setTimeout(res, 20000); });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t;
    });
    out.roomSwitchToEveryoneMs = r1(back);
    await h.page.waitForTimeout(500);

    // B. size of the page after the 300 messages are drawn
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
    out.domNodes = m.Nodes; out.jsHeapMB = r1(m.JSHeapUsedSize / 1048576);
    out.scriptS = r1(m.ScriptDuration); out.layoutS = r1(m.LayoutDuration); out.styleS = r1(m.RecalcStyleDuration); out.layoutCount = m.LayoutCount; out.styleRecalcs = m.RecalcStyleCount;
    out.messagesDrawn = await h.page.$$eval('#msgs .m', n => n.length).catch(() => null);

    // C. scroll the whole list from the bottom to the top and look at frame gaps
    const sc = await h.page.evaluate(async () => {
      const el = document.querySelector('#msgs'); el.scrollTop = el.scrollHeight; await new Promise(r => requestAnimationFrame(r));
      const gaps = []; let last = performance.now(); const step = 500;
      while (el.scrollTop > 0) { el.scrollTop = Math.max(0, el.scrollTop - step); await new Promise(r => requestAnimationFrame(r)); const n = performance.now(); gaps.push(n - last); last = n; }
      return { gaps, height: el.scrollHeight };
    });
    out.scrollFrames = sc.gaps.length; out.scrollP95FrameMs = r1(pct(sc.gaps, 0.95)); out.scrollWorstFrameMs = r1(Math.max(...sc.gaps, 0)); out.framesOver50ms = sc.gaps.filter(g => g > 50).length; out.listHeightPx = sc.height;

    // D. a new message arrives from someone else (20 times, 150 ms apart): time until it is on screen
    const arr = await h.page.evaluate(async () => {
      const el = document.querySelector('#msgs'); el.scrollTop = el.scrollHeight; await new Promise(r => setTimeout(r, 200)); const times = [];
      for (let i = 0; i < 20; i++) {
        const tag = 'LIVE-' + i + '-' + Math.random().toString(36).slice(2, 6); const t = performance.now();
        const done = new Promise(res => { const ok = () => el.innerText.includes(tag); const mo = new MutationObserver(() => { if (ok()) { mo.disconnect(); res(performance.now() - t); } }); mo.observe(el, { childList: true, subtree: true, characterData: true }); setTimeout(() => res(null), 10000); });
        globalThis.__FB.put('rooms/everyone/messages/live' + i, { uid: 'uidB', createdAt: Date.now() + i, text: 'live ' + tag });
        times.push(await done); await new Promise(r => setTimeout(r, 150));
      }
      return times;
    });
    const ok = arr.filter(x => x != null); out.liveMsgMedianMs = r1(median(ok)); out.liveMsgWorstMs = r1(Math.max(...ok, 0)); out.liveMsgMissed = arr.length - ok.length;

    // E. the emoji picker: open it and switch to the Objects tab (about 180 buttons)
    const em = await h.page.evaluate(async () => {
      const t = performance.now(); document.querySelector('#btnEmoji').click(); document.querySelector('#emoji .etabs button[data-tab="objects"]').click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return { ms: performance.now() - t, n: document.querySelectorAll('#emoji .eg button').length };
    });
    out.emojiOpenAndTabMs = r1(em.ms); out.emojiButtons = em.n;

    // F. main-thread blocking during all of the above (long tasks = anything over 50 ms)
    const lt = await h.page.evaluate(() => window.__perf.long);
    out.longTasks = lt.length; out.longTaskWorstMs = r1(Math.max(...lt, 0)); out.totalBlockingMs = r1(lt.reduce((s, d) => s + Math.max(0, d - 50), 0));
    out.pageProblems = h.problems.length;
  } catch (e) { out.error = String(e.message).split('\n')[0]; }
  await h.close();
  return out;
}

const all = [];
for (const r of RATES) { process.stderr.write(`perf: CPU ${r}x ...\n`); all.push(await oneRun(r)); }
const rows = [['signInToLastMessageMs', 'sign-in to newest message drawn, ms (incl. one-off key creation; at 1x only is meaningful)'], ['roomSwitchToEveryoneMs', 'switch DM -> #everyone until newest message drawn, ms'],
  ['messagesDrawn', 'messages in the DOM'], ['domNodes', 'DOM nodes'], ['jsHeapMB', 'JS heap, MB'], ['scriptS', 'script time so far, s'], ['layoutS', 'layout time so far, s'], ['styleS', 'style recalculation so far, s'],
  ['scrollP95FrameMs', 'scroll bottom->top: 95th percentile frame, ms'], ['scrollWorstFrameMs', 'scroll: worst frame, ms'], ['framesOver50ms', 'scroll: frames over 50 ms'],
  ['liveMsgMedianMs', 'a new message arrives: median ms until drawn'], ['liveMsgWorstMs', 'a new message arrives: worst ms'], ['liveMsgMissed', 'new messages never drawn (must be 0)'],
  ['emojiOpenAndTabMs', 'emoji picker open + Objects tab, ms'], ['emojiButtons', 'emoji buttons drawn'], ['longTasks', 'long tasks (>50 ms) while throttled'], ['longTaskWorstMs', 'worst long task, ms'], ['totalBlockingMs', 'total blocking time, ms'], ['pageProblems', 'page errors / console errors (must be 0)']];
console.log(`PERF BASELINE  messages=${N}  node=${process.version}  cpu=${process.env.PERF_CPU_NOTE || 'unspecified'}`);
console.log('metric'.padEnd(70) + RATES.map(r => (r + 'x').padStart(10)).join(''));
for (const [k, label] of rows) console.log(label.slice(0, 69).padEnd(70) + all.map(o => String(o[k] ?? (o.error ? 'ERR' : '-')).padStart(10)).join(''));
for (const o of all) if (o.error) console.log(`ERROR at ${o.rate}x: ${o.error}`);
console.log('PERF_JSON ' + JSON.stringify(all));
if (process.env.PERF_OUT) { mkdirSync(new URL('.', 'file://' + process.cwd() + '/' + process.env.PERF_OUT).pathname, { recursive: true }); writeFileSync(process.env.PERF_OUT, JSON.stringify(all, null, 1)); }
process.exit(all.some(o => o.error || o.liveMsgMissed > 0 || o.pageProblems > 0) ? 1 : 0);
