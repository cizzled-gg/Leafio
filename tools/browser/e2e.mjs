// Real-browser scenarios against the in-memory Firebase stub. Rules are NOT exercised here (see tests/rules.test.mjs).
//   node tools/browser/e2e.mjs            # run all; exits 1 on any failure; screenshots in $SHOTS (default /tmp/leafio-shots)
import { open, allWrites, allReads } from './harness.mjs'; import { checkRules } from '../rules-shape.mjs'; import { readFileSync, writeFileSync } from 'node:fs'; import { mkdirSync } from 'node:fs';
import { APP_VERSION } from '../../public/leafio-diag.js';
import { generateIdentity, deriveDmKeys, encryptDmV2, decryptDm, fingerprintJwk, generateOwnerKey, sealToOwner, openSealed } from '../../public/leafio-crypto.js';
import { RED, BLUE, GREEN } from './jpegs.mjs';
const SHOTS = process.env.SHOTS || '/tmp/leafio-shots'; mkdirSync(SHOTS, { recursive: true });
const results = []; const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  ' + extra)); };
const accounts = { 'alice@wire.local': { uid: 'uidA', pw: 'pw-alice' }, 'bob@wire.local': { uid: 'uidB', pw: 'pw-bob' } };
const seed = () => ({ 'users/uidA': { displayName: 'Alice', username: 'alice', status: '', bio: '' }, 'users/uidB': { displayName: 'Bob', username: 'bob', status: '', bio: '' } });

async function login(h, handle, pw) {
  await h.page.goto(h.url, { waitUntil: 'load' });
  await h.page.fill('#lgUser', handle); await h.page.fill('#lgPass', pw); await h.page.click('#lgBtn');
  await h.page.waitForSelector('#app.on', { timeout: 8000 });
  await h.page.waitForTimeout(1200);                          // identity creation (PBKDF2) + first snapshots
}
const msgTexts = h => h.page.$$eval('#msgs .msg, #msgs [class*="msg"]', ns => ns.map(n => n.innerText));

// ---------- scenario 1: member signs in, sends, edits, cancels with Esc ----------
{
  const h = await open({ accounts, store: seed() });
  try {
    await login(h, 'alice', 'pw-alice');
    check('S1 member sign-in shows the app and hides login', await h.page.$eval('#login', n => getComputedStyle(n).display === 'none'));
    const store = () => h.page.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    const st0 = await store();
    check('S1 first sign-in created userSecrets + publicKey', !!st0['userSecrets/uidA'] && !!(st0['users/uidA'] || {}).publicKey, JSON.stringify(Object.keys(st0)));
    await h.page.click('#editor'); await h.page.keyboard.type('hello world');
    await h.page.click('#send'); await h.page.waitForTimeout(500);
    const msgsKeys = Object.keys(await store()).filter(k => k.startsWith('rooms/everyone/messages/'));
    check('S1 send wrote one #everyone message', msgsKeys.length === 1, msgsKeys.join());
    check('S1 message is rendered', (await h.page.innerText('#msgs')).includes('hello world'));
    check('S1 composer cleared after send', (await h.page.innerText('#editor')).trim() === '');
    await h.page.screenshot({ path: SHOTS + '/s1-sent.png' });
    // edit -> Esc
    await h.page.hover('#msgs >> text=hello world'); await h.page.click('#msgs button[title="Edit"]');
    check('S1 edit loads plain text into composer', (await h.page.innerText('#editor')).trim() === 'hello world');
    check('S1 reply/edit bar is visible while editing', await h.page.$eval('#replybar', n => getComputedStyle(n).display !== 'none'));
    await h.page.keyboard.press('Escape');
    check('S1 Esc cancels edit: composer empty', (await h.page.innerText('#editor')).trim() === '');
    check('S1 Esc cancels edit: bar hidden', await h.page.$eval('#replybar', n => getComputedStyle(n).display === 'none'));
    // edit -> change -> send
    await h.page.hover('#msgs >> text=hello world'); await h.page.click('#msgs button[title="Edit"]');
    await h.page.click('#editor'); await h.page.keyboard.press('End'); await h.page.keyboard.type(' again');
    await h.page.click('#send'); await h.page.waitForTimeout(500);
    const m = (await store())[msgsKeys[0]];
    check('S1 edit stored new text and rev=1', m.text === 'hello world again' && m.rev === 1, JSON.stringify(m));
    check('S1 edited text rendered', (await h.page.innerText('#msgs')).includes('hello world again'));
    await h.page.screenshot({ path: SHOTS + '/s1-edited.png' });
  } catch (e) { check('S1 scenario completed', false, e.message.split('\n')[0]); await h.page.screenshot({ path: SHOTS + '/s1-error.png' }).catch(() => {}); }
  check('S1 no page errors / console errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}


// ---------- scenario 2: DM round trip browser <-> Node, edit (v3), key-change block ----------
{
  // Bob lives in Node (real leafio-crypto.js); Alice is the real page.
  const alice = await generateIdentity('pw-alice', 'uidA'), bob = await generateIdentity('pw-bob', 'uidB');
  const tid = 'uidA_uidB', bobKeys = await deriveDmKeys(alice.pubJwk, bob.priv, tid, 'uidA', 'uidB');
  const first = await encryptDmV2(bobKeys, JSON.stringify({ b: 'hi alice from bob', r: null, f: null }), { threadId: tid, msgId: 'm1', senderUid: 'uidB' });
  const store = { ...seed(),
    'users/uidA': { displayName: 'Alice', username: 'alice', publicKey: alice.pubJwk }, 'userSecrets/uidA': { wrapped: alice.wrapped },
    'users/uidB': { displayName: 'Bob', username: 'bob', publicKey: bob.pubJwk },
    'follows/f1': { from: 'uidA', to: 'uidB' }, 'follows/f2': { from: 'uidB', to: 'uidA' },
    'dms/uidA_uidB': { participants: ['uidA', 'uidB'], lastMessageAt: Date.now() - 60000, lastSender: 'uidB' },
    'dms/uidA_uidB/messages/m1': { uid: 'uidB', createdAt: Date.now() - 60000, ct: first.ct, iv: first.iv, v: 2 } };
  const h = await open({ accounts, store });
  try {
    await login(h, 'alice', 'pw-alice');
    const get = () => h.page.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    check('S2 existing wrapped identity was unwrapped (no new key generated)', JSON.stringify((await get())['users/uidA'].publicKey) === JSON.stringify(alice.pubJwk));
    await h.page.click('#dmList .row'); await h.page.waitForTimeout(1200);
    const txt = await h.page.innerText('#msgs');
    check('S2 Bob\'s Node-encrypted v2 message decrypts and renders in the browser', txt.includes('hi alice from bob'), txt.slice(0, 200));
    await h.page.screenshot({ path: SHOTS + '/s2-dm.png' });
    await h.page.click('#editor'); await h.page.keyboard.type('reply from alice'); await h.page.click('#send'); await h.page.waitForTimeout(900);
    const rows = Object.entries(await get()).filter(([k, v]) => k.startsWith('dms/uidA_uidB/messages/') && v.uid === 'uidA');
    check('S2 Alice\'s reply stored as ciphertext only (v2, no plaintext fields)', rows.length === 1 && rows[0][1].v === 2 && !('text' in rows[0][1]) && !JSON.stringify(rows[0][1]).includes('reply from alice'), JSON.stringify(rows));
    if (rows.length === 1) {
      const [path, row] = rows[0], id = path.split('/').pop();
      const plain = JSON.parse(await decryptDm(bobKeys, row, { threadId: tid, msgId: id, senderUid: 'uidA' }));
      check('S2 Node (Bob) decrypts Alice\'s browser-encrypted message', plain.b === 'reply from alice', JSON.stringify(plain));
      // edit -> v3
      await h.page.hover('#msgs >> text=reply from alice'); await h.page.click('#msgs button[title="Edit"]');
      check('S2 DM edit loads decrypted plain text', (await h.page.innerText('#editor')).trim() === 'reply from alice');
      await h.page.click('#editor'); await h.page.keyboard.press('End'); await h.page.keyboard.type(' (edited)');
      await h.page.click('#send'); await h.page.waitForTimeout(900);
      const row3 = (await get())[path];
      check('S2 edited DM is v3 with rev 1', row3.v === 3 && row3.rev === 1, JSON.stringify({ v: row3.v, rev: row3.rev }));
      let plain3 = null; try { plain3 = JSON.parse(await decryptDm(bobKeys, row3, { threadId: tid, msgId: id, senderUid: 'uidA', rev: 1 })); } catch (e) { plain3 = String(e.message); }
      check('S2 Node decrypts the v3 edit with AAD bound to rev', plain3 && plain3.b === 'reply from alice (edited)', JSON.stringify(plain3));
      let wrongRev = 'decrypted'; try { await decryptDm(bobKeys, row3, { threadId: tid, msgId: id, senderUid: 'uidA', rev: 2 }); } catch { wrongRev = 'rejected'; }
      check('S2 a different revision number fails authentication', wrongRev === 'rejected');
    }
    // key change: Bob's published key is replaced -> lock chip warns, sending is blocked until the user trusts the new key
    const evil = await generateIdentity('x', 'uidB');
    const before = Object.keys(await get()).filter(k => k.startsWith('dms/uidA_uidB/messages/')).length;
    await h.page.evaluate(k => { const s = globalThis.__FB; s.put('users/uidB', { ...s.store.get('users/uidB'), publicKey: k }); }, evil.pubJwk);
    await h.page.waitForTimeout(900);
    check('S2 key change: lock chip shows the warning', (await h.page.innerText('#lockChip')).includes('Key changed'), await h.page.innerText('#lockChip'));
    check('S2 key change: review sheet opened automatically', (await h.page.innerText('#sheetHost')).includes('Encryption key changed'));
    check('S2 key change: the sheet warns not to believe "my account was lost" without checking', /account was lost, do not take their word/.test(await h.page.innerText('#sheetHost')));
    await h.page.screenshot({ path: SHOTS + '/s2-keychange.png' });
    await h.page.click('#sheetHost >> text=Keep blocked'); await h.page.waitForTimeout(300);
    await h.page.click('#editor'); await h.page.keyboard.type('should not go out'); await h.page.click('#send'); await h.page.waitForTimeout(700);
    const after = Object.keys(await get()).filter(k => k.startsWith('dms/uidA_uidB/messages/')).length;
    check('S2 key change: send is blocked (no new message written)', after === before, `${before} -> ${after}`);
    // trust new key -> send works and is encrypted to the NEW key only
    check('S2 key change: a blocked send re-opens the review sheet', await h.page.isVisible('#sheetHost >> text=I verified'));
    await h.page.click('#sheetHost >> text=I verified');
    await h.page.waitForTimeout(1200);
    await h.page.click('#editor'); await h.page.keyboard.type('after trust'); await h.page.click('#send'); await h.page.waitForTimeout(900);
    const rows2 = Object.entries(await get()).filter(([k, v]) => k.startsWith('dms/uidA_uidB/messages/') && v.uid === 'uidA' && v.v === 2 && k !== rows[0]?.[0]);
    check('S2 after trusting: new message sent', rows2.length >= 1, String(rows2.length));
    if (rows2.length) {
      const [pth, rw] = rows2[rows2.length - 1]; const evilKeys = await deriveDmKeys(alice.pubJwk, evil.priv, tid, 'uidA', 'uidB');
      let ok = false, oldWorks = false;
      try { ok = JSON.parse(await decryptDm(evilKeys, rw, { threadId: tid, msgId: pth.split('/').pop(), senderUid: 'uidA' })).b.includes('after trust'); } catch {}
      try { await decryptDm(bobKeys, rw, { threadId: tid, msgId: pth.split('/').pop(), senderUid: 'uidA' }); oldWorks = true; } catch {}
      check('S2 after trusting: message decrypts with the NEW key and not the old one', ok && !oldWorks, `new:${ok} old:${oldWorks}`);
    }
  } catch (e) { check('S2 scenario completed', false, e.message.split('\n')[0]); await h.page.screenshot({ path: SHOTS + '/s2-error.png' }).catch(() => {}); }
  check('S2 no page errors / console errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}


// ---------- scenario 3: moderator in #everyone: formatting toolbar, reply, pin, theme, every top-bar sheet ----------
{
  const acc = { 'alice@wire.local': { uid: 'uidA', pw: 'pw-alice', claims: { member: true, mod: true } } };
  const h = await open({ accounts: acc, store: { ...seed(), 'rooms/everyone/messages/m1': { uid: 'uidB', createdAt: Date.now() - 5000, text: 'first post' } } });
  const P = h.page, S = () => P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
  const mine = async () => { const e = Object.entries(await S()).filter(([k, v]) => k.startsWith('rooms/everyone/messages/') && v.uid === 'uidA'); return e.length ? e[e.length - 1][1] : null; };
  try {
    await login(h, 'alice', 'pw-alice');
    // formatting: the toolbar must keep the selection when its select/colour controls take focus (handoff risk 5)
    await P.click('#editor'); await P.keyboard.type('abc'); await P.keyboard.press('Control+A'); await P.click('#fmtbar button[title="Bold"]'); await P.click('#send'); await P.waitForTimeout(400);
    check('S3 bold on a selection is stored as a bold run', JSON.stringify((await mine()).rich) === '[{"t":"abc","b":1}]', JSON.stringify(await mine()));
    await P.click('#editor'); await P.keyboard.type('def'); await P.keyboard.press('Control+A'); await P.selectOption('#fmtFont', { label: 'Georgia' });
    check('S3 font select keeps the selection and styles it', (await P.innerHTML('#editor')).includes('data-font="Georgia"'));
    check('S3 Georgia gets a real CSS family (not a quoted "Georgia, serif")', await P.$eval('#editor span[data-font]', n => !/"Georgia, serif"/.test(n.getAttribute('style')) && /Georgia/.test(n.style.fontFamily)), await P.innerHTML('#editor'));
    await P.click('#send'); await P.waitForTimeout(400);
    check('S3 font run stored', JSON.stringify((await mine()).rich) === '[{"t":"def","f":"Georgia"}]', JSON.stringify(await mine()));
    await P.click('#editor'); await P.keyboard.type('ghi'); await P.keyboard.press('Control+A');
    await P.$eval('#fmtColor', n => { n.value = '#ff0000'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); });
    await P.click('#send'); await P.waitForTimeout(400);
    check('S3 colour run stored', JSON.stringify((await mine()).rich) === '[{"t":"ghi","c":"#ff0000"}]', JSON.stringify(await mine()));
    // reply
    await P.hover('#msgs >> text=first post'); await P.click('#msgs button[title="Reply"]');
    check('S3 reply bar opens', await P.isVisible('#replybar'));
    await P.click('#editor'); await P.keyboard.type('replying'); await P.click('#send'); await P.waitForTimeout(400);
    const rp = await mine(); check('S3 reply stores only id + author of the quoted message', rp.q && rp.q.id === 'm1' && rp.q.uid === 'uidB' && Object.keys(rp.q).length === 2, JSON.stringify(rp));
    // pin (moderator)
    await P.hover('#msgs >> text=first post'); await P.click('#msgs button.pin'); await P.waitForTimeout(400);
    check('S3 moderator can pin in #everyone (doc + pin bar)', JSON.stringify((await S())['rooms/everyone']) === '{"pins":["m1"]}' && await P.isVisible('#pinbar'));
    // theme
    const bg0 = await P.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await P.click('#btnSettings'); await P.waitForTimeout(250); await P.selectOption('#stTheme', 'forest'); await P.waitForTimeout(300);
    check('S3 theme preset changes the page and is saved', (await P.evaluate(() => getComputedStyle(document.body).backgroundColor)) !== bg0 && (await S())['users/uidA'].theme.preset === 'forest');
    await P.$eval('#stAccent', n => { n.value = '#3366cc'; n.dispatchEvent(new Event('change', { bubbles: true })); }); await P.waitForTimeout(250);
    check('S3 readable accent is saved lower-case #rrggbb', (await S())['users/uidA'].theme.accent === '#3366cc');
    await P.keyboard.press('Escape'); await P.waitForTimeout(150);
    for (const id of ['btnLogs', 'btnPrivacy', 'btnNotif', 'btnReq', 'btnFind', 'btnStars']) {
      const n0 = h.problems.length; await P.click('#' + id); await P.waitForTimeout(250);
      check('S3 sheet opens without errors: #' + id, (await P.innerText('#sheetHost')).trim().length > 10 && h.problems.length === n0);
      await P.keyboard.press('Escape'); await P.waitForTimeout(120);
    }
  } catch (e) { check('S3 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s3-error.png' }).catch(() => {}); }
  check('S3 no page errors / console errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 4: ordinary member sees no moderator controls; edit/delete only on own messages ----------
{
  const h = await open({ accounts, store: { ...seed(), 'rooms/everyone/messages/m1': { uid: 'uidB', createdAt: Date.now() - 5000, text: 'first post' } } });
  try {
    await login(h, 'alice', 'pw-alice'); await h.page.hover('#msgs >> text=first post');
    check('S4 non-moderator gets no pin button in #everyone', !(await h.page.isVisible('#msgs button.pin')));
    check('S4 no edit/delete buttons on someone else\'s message', !(await h.page.isVisible('#msgs button[title="Edit"]')) && !(await h.page.isVisible('#msgs button[title="Delete for everyone"]')));
  } catch (e) { check('S4 scenario completed', false, e.message.split('\n')[0]); }
  check('S4 no page errors / console errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 5: accessibility (names for every control, dialog semantics, keyboard focus) ----------
{
  const h = await open({ accounts, store: { ...seed(), 'rooms/everyone/messages/m1': { uid: 'uidA', createdAt: Date.now() - 6000, text: 'mine' }, 'rooms/everyone/messages/m2': { uid: 'uidB', createdAt: Date.now() - 5000, text: 'theirs' } } });
  const P = h.page;
  // a control is "named" when it has an aria-label, an associated <label>, or visible letters/digits (a bare emoji or glyph is not a name)
  const unnamed = scope => P.evaluate(sc => [...document.querySelectorAll(sc)].filter(n => n.type !== 'hidden' && !n.closest('[hidden]'))
    .filter(n => { const nm = (n.getAttribute('aria-label') || (n.labels && n.labels[0] && n.labels[0].innerText) || n.innerText || n.value || '').trim(); return !/[A-Za-z0-9]/.test(nm); })
    .map(n => (n.id ? '#' + n.id : '') + (n.className ? '.' + String(n.className).split(' ')[0] : '') + ' <' + n.tagName.toLowerCase() + '> ' + (n.innerText || '').slice(0, 6)), scope);
  try {
    await P.goto(h.url, { waitUntil: 'load' });
    const u0 = await unnamed('#login button, #login input, #login select');
    check('S5 login screen: every control has an accessible name', u0.length === 0, u0.join(' | '));
    await login(h, 'alice', 'pw-alice');
    const u1 = await unnamed('#app button, #app select, #app input:not([type=file]), #app [role=textbox]');
    check('S5 app shell: every button/select/input has an accessible name', u1.length === 0, u1.join(' | '));
    await P.hover('#msgs >> text=mine');
    const u2 = await unnamed('#msgs button');
    check('S5 message action buttons (react/reply/star/edit/delete) have accessible names', u2.length === 0, u2.join(' | '));
    check('S5 editor is a labelled multiline textbox', await P.$eval('#editor', n => n.getAttribute('role') === 'textbox' && n.getAttribute('aria-multiline') === 'true' && !!n.getAttribute('aria-label')));
    check('S5 toasts and typing indicator are polite live regions', await P.evaluate(() => document.querySelector('#toasts').getAttribute('aria-live') === 'polite' && document.querySelector('#typing').getAttribute('aria-live') === 'polite'));
    // dialog semantics + focus
    await P.click('#btnSettings'); await P.waitForTimeout(250);
    check('S5 sheet is a modal dialog with a name', await P.$eval('#sheetHost .sheet', n => n.getAttribute('role') === 'dialog' && n.getAttribute('aria-modal') === 'true' && n.getAttribute('aria-label').length > 2));
    check('S5 focus moves into the dialog when it opens', await P.evaluate(() => !!document.activeElement.closest('#sheetHost .sheet')));
    const u3 = await unnamed('#sheetHost button, #sheetHost select, #sheetHost input');
    check('S5 settings dialog: every control has an accessible name', u3.length === 0, u3.join(' | '));
    let escaped = 0; for (let i = 0; i < 40; i++) { await P.keyboard.press('Tab'); if (!(await P.evaluate(() => !!document.activeElement.closest('#sheetHost .sheet')))) escaped++; }
    for (let i = 0; i < 6; i++) { await P.keyboard.press('Shift+Tab'); if (!(await P.evaluate(() => !!document.activeElement.closest('#sheetHost .sheet')))) escaped++; }
    check('S5 Tab / Shift+Tab never leave the open dialog (46 key presses)', escaped === 0, 'escaped ' + escaped + ' times');
    await P.keyboard.press('Escape'); await P.waitForTimeout(150);
    check('S5 Esc closes the dialog and returns focus to the button that opened it', await P.evaluate(() => document.activeElement && document.activeElement.id === 'btnSettings'), await P.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName)));
  } catch (e) { check('S5 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s5-error.png' }).catch(() => {}); }
  check('S5 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 6: hostile data. Any member can write arbitrary JSON with the SDK; the page must render it as inert text ----------
{
  const X = 'window.__pwn=';
  const evilUser = {
    displayName: `<img src=x onerror="${X}1">`, username: 'mallory', status: `<svg onload=${X}2>`, bio: `"><script>${X}3</script>`,
    skill: `<b onmouseover=${X}4>skill</b>`, hobby: `<iframe srcdoc="<script>parent.${X}5</script>"></iframe>`, mood: `<img src=x onerror=${X}6>`,
    nameFont: `x" onmouseover="${X}7`, nameColor: `red;background:url(https://evil.example/c.png)`, photo: 'javascript:window.__pwn=8',
    gameLinks: [{ game: `<i onclick=${X}9>g</i>`, handle: `"><img src=x onerror=${X}10>`, visibility: 'everyone' }],
    theme: { preset: '"><img src=x onerror=1>', accent: 'url(https://evil.example/a.png)' }, publicKey: { kty: 'EC', crv: 'P-256', x: '<img src=x>', y: '"' } };
  const store = { ...seed(), 'users/uidM': evilUser,
    'rooms/everyone/messages/h1': { uid: 'uidM', createdAt: Date.now() - 9000, text: `<img src=x onerror=${X}11> https://evil.example/"onmouseover="${X}12`,
      rich: [{ t: `<img src=x onerror=${X}13>`, b: 1, f: 'x" onmouseover="' + X + '14', c: 'red;background:url(https://evil.example/r.png)', sz: '3;position:fixed' }, null, 5, { t: ['<b>'] }],
      file: { url: 'javascript:window.__pwn=15', name: `<img src=x onerror=${X}16>`, size: '1', expiresAt: 1, uses: 1 }, q: { id: '"><img src=x onerror=1>', uid: 'uidM' } },
    'rooms/everyone/messages/h2': { uid: 'uidM', createdAt: Date.now() - 8000, text: 'wormhole', file: { url: 'https://evil.example/wormhole.app', name: 'f', size: '1', expiresAt: 1, uses: 1 } } };
  const h = await open({ accounts, store }); const P = h.page;
  const inert = () => P.evaluate(() => ({
    pwn: globalThis.__pwn === undefined,
    handlers: [...document.querySelectorAll('*')].filter(n => [...n.attributes].some(a => /^on/i.test(a.name))).length,
    foreign: document.querySelectorAll('#app img[src="x"], #app iframe, #app script, #sheetHost script, #sheetHost iframe, #sheetHost img[src="x"]').length,
    jsLinks: document.querySelectorAll('a[href^="javascript:" i], a[href^="data:" i]').length,
    evilHost: [...document.querySelectorAll('[href],[src],[style]')].filter(n => /evil\.example/.test((n.getAttribute('href') || '') + (n.getAttribute('src') || '') + (n.getAttribute('style') || ''))).length }));
  try {
    await login(h, 'alice', 'pw-alice'); await P.waitForTimeout(500);
    const m = await P.innerText('#msgs');
    check('S6 hostile #everyone messages render without errors and show the payload as literal text', m.includes('<img src=x onerror=') , m.slice(0, 200));
    let r = await inert(); check('S6 messages: no handler attributes, injected elements, javascript: links or evil hosts', r.pwn && r.handlers === 0 && r.foreign === 0 && r.jsLinks === 0 && r.evilHost === 0, JSON.stringify(r));
    check('S6 messages: an unsafe attachment is shown as blocked, never linked', !(await P.$('#msgs a[href*="evil.example"], #msgs a[href^="javascript:"]')));
    await P.click('#btnFind'); await P.waitForTimeout(300);
    check('S6 Find people: hostile display name is literal text', (await P.innerText('#sheetHost')).includes('<img src=x onerror='), (await P.innerText('#sheetHost')).slice(0, 200));
    r = await inert(); check('S6 Find people: inert', r.pwn && r.handlers === 0 && r.foreign === 0 && r.evilHost === 0, JSON.stringify(r));
    await P.click('#sheetHost button:has-text("Profile")'); await P.waitForTimeout(500);
    const prof = await P.innerText('#sheetHost');
    check('S6 profile card: bio / status / skill shown as literal text', prof.includes('<script>') && prof.includes('<svg onload='), prof.slice(0, 300));
    r = await inert(); check('S6 profile card: inert (no handlers, no injected elements, no external requests via style/src)', r.pwn && r.handlers === 0 && r.foreign === 0 && r.jsLinks === 0 && r.evilHost === 0, JSON.stringify(r));
    await P.keyboard.press('Escape'); await P.waitForTimeout(100);
    await P.click('#btnPrivacy'); await P.waitForTimeout(300); await P.keyboard.press('Escape');
    await P.mouse.move(300, 300); await P.waitForTimeout(300);
    r = await inert(); check('S6 after opening more sheets and moving the mouse: still inert', r.pwn && r.handlers === 0 && r.foreign === 0, JSON.stringify(r));
    const ext = h.problems.filter(p => /evil\.example/.test(p)); check('S6 the page made no request to the attacker host', ext.length === 0, ext.join(' | '));
  } catch (e) { check('S6 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s6-error.png' }).catch(() => {}); }
  check('S6 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 7: avatar upload (FileReader -> canvas -> JPEG data URL) under the enforcing CSP ----------
{
  const h = await open({ accounts, store: seed() }); const P = h.page;
  try {
    await login(h, 'alice', 'pw-alice');
    await P.click('#btnSettings'); await P.waitForTimeout(250);
    await P.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 400; const x = c.getContext('2d');
      x.fillStyle = '#33aa77'; x.fillRect(0, 0, 640, 400); x.fillStyle = '#ffcc00'; x.fillRect(220, 100, 200, 200);
      const f = new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'a.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f); const i = document.querySelector('#stFile'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await P.waitForTimeout(500);
    await P.click('#sheetHost button:has-text("Save profile")'); await P.waitForTimeout(900);
    const av = await P.evaluate(() => globalThis.__FB.store.get('avatars/uidA')), photo = (av || {}).photo;
    check('S7 avatar upload stores an inline JPEG data URL within the rules size cap, in avatars/{uid} (not on the profile)', typeof photo === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo) && photo.length <= 70000 && !(await P.evaluate(() => globalThis.__FB.store.get('users/uidA'))).photo, String(photo).slice(0, 60) + ' len=' + (photo || '').length);
    check('S7 the avatar is drawn in the page', await P.evaluate(() => !!document.querySelector('#app .av img[src^="data:image/jpeg"]')));
  } catch (e) { check('S7 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s7-error.png' }).catch(() => {}); }
  check('S7 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 8: polls in #everyone ----------
{
  const X = 'window.__pwn=';
  const now = Date.now();
  const store = { ...seed(),
    'rooms/everyone/messages/p1': { uid: 'uidB', createdAt: now - 9000, text: 'Pizza or tacos?', poll: { opts: ['pizza', 'tacos'] } },
    'rooms/everyone/messages/p2': { uid: 'uidB', createdAt: now - 8000, text: 'Old poll', poll: { opts: ['yes', 'no'], closesAt: now - 1000 } },
    'rooms/everyone/messages/p3': { uid: 'uidB', createdAt: now - 7000, text: `<img src=x onerror=${X}1>`, poll: { opts: [`<img src=x onerror=${X}2>`, `"><svg onload=${X}3>`] } },
    'rooms/everyone/messages/p4': { uid: 'uidB', createdAt: now - 6000, text: 'Broken poll', poll: { opts: ['just one'] } },
    'rooms/everyone/messages/p5': { uid: 'uidB', createdAt: now - 5000, text: 'Weird poll', poll: { opts: ['a', { x: 1 }], closesAt: 'soon' } },
    'rooms/everyone/messages/p2/votes/uidB': { opt: 1 } };
  const h = await open({ accounts, store }); const P = h.page;
  const S = () => P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
  const opt = (mid, i) => `.poll[data-mid="${mid}"] .poll-opt >> nth=${i}`;
  try {
    await login(h, 'alice', 'pw-alice'); await P.waitForTimeout(400);
    check('S8 a valid poll renders its options as buttons', (await P.$$(`.poll[data-mid="p1"] .poll-opt`)).length === 2);
    check('S8 malformed polls render as plain messages (no poll card)', !(await P.$('.poll[data-mid="p4"]')) && !(await P.$('.poll[data-mid="p5"]')));
    check('S8 hostile option text is literal text and inert', (await P.innerText('.poll[data-mid="p3"]')).includes('<img src=x onerror=') && await P.evaluate(() => globalThis.__pwn === undefined && ![...document.querySelectorAll('*')].some(n => [...n.attributes].some(a => /^on/i.test(a.name)))));
    check('S8 a closed poll is disabled and says so', await P.$eval('.poll[data-mid="p2"]', n => [...n.querySelectorAll('button')].every(b => b.disabled) && /closed/.test(n.innerText)));
    check('S8 the closed poll shows the existing vote count', (await P.innerText('.poll[data-mid="p2"]')).includes('1 vote'));
    // vote
    await P.click(opt('p1', 0)); await P.waitForTimeout(300);
    check('S8 voting writes one document at votes/<my uid> with the option index', JSON.stringify(Object.entries(await S()).filter(([k]) => k.startsWith('rooms/everyone/messages/p1/votes/')).map(([k, v]) => [k, v.opt])) === JSON.stringify([['rooms/everyone/messages/p1/votes/uidA', 0]]));
    check('S8 my choice is marked and the count updates', await P.$eval(opt('p1', 0), n => n.classList.contains('on') && n.getAttribute('aria-pressed') === 'true' && /1 · 100%/.test(n.innerText)));
    await P.evaluate(() => globalThis.__FB.put('rooms/everyone/messages/p1/votes/uidB', { opt: 1 })); await P.waitForTimeout(300);
    check('S8 another member\'s vote appears live', (await P.innerText('.poll[data-mid="p1"]')).includes('2 votes') && /1 · 50%/.test(await P.innerText(opt('p1', 1))));
    // change, then withdraw
    await P.click(opt('p1', 1)); await P.waitForTimeout(300);
    check('S8 changing my vote replaces it (still one document)', (await S())['rooms/everyone/messages/p1/votes/uidA'].opt === 1 && /2 · 100%/.test(await P.innerText(opt('p1', 1))));
    await P.click(opt('p1', 1)); await P.waitForTimeout(300);
    check('S8 tapping my choice again withdraws it', !(await S())['rooms/everyone/messages/p1/votes/uidA'] && !(await P.$eval(opt('p1', 1), n => n.classList.contains('on'))));
    // create
    await P.click('#btnPoll'); await P.waitForTimeout(250);
    check('S8 poll composer is an accessible dialog with named fields', await P.evaluate(() => { const d = document.querySelector('#sheetHost [role=dialog]'); return !!d && [...d.querySelectorAll('input,select')].every(n => (n.getAttribute('aria-label') || (n.labels && n.labels[0] && n.labels[0].innerText) || '').trim().length > 1); }));
    const before = Object.keys(await S()).filter(k => /^rooms\/everyone\/messages\/auto[^/]*$/.test(k)).length;
    await P.fill('#plQ', 'Best colour?'); await P.fill('#plO0', 'only one');
    await P.click('#sheetHost button:has-text("Create poll")'); await P.waitForTimeout(300);
    check('S8 one option is refused (nothing written, dialog stays open)', Object.keys(await S()).filter(k => /^rooms\/everyone\/messages\/auto[^/]*$/.test(k)).length === before && !!(await P.$('#sheetHost .sheet')));
    await P.fill('#plO1', 'Only ONE'); await P.click('#sheetHost button:has-text("Create poll")'); await P.waitForTimeout(300);
    check('S8 duplicate options are refused', Object.keys(await S()).filter(k => /^rooms\/everyone\/messages\/auto[^/]*$/.test(k)).length === before);
    await P.fill('#plO1', 'two'); await P.selectOption('#plClose', '3600000'); await P.click('#sheetHost button:has-text("Create poll")'); await P.waitForTimeout(600);
    const made = Object.entries(await S()).find(([k, v]) => /^rooms\/everyone\/messages\/auto[^/]*$/.test(k) && v.poll);
    check('S8 a valid poll is written with the question as text, options and a close time about an hour ahead', !!made && made[1].uid === 'uidA' && made[1].text === 'Best colour?' && JSON.stringify(made[1].poll.opts) === JSON.stringify(['only one', 'two']) && Math.abs(made[1].poll.closesAt - (Date.now() + 3600000)) < 120000, JSON.stringify(made));
    check('S8 the dialog closes and the new poll is shown', !(await P.$('#sheetHost .sheet')) && !!(await P.$('.poll .poll-opt >> text=two')));
    // a11y of the rendered cards
    const unnamed = await P.evaluate(() => [...document.querySelectorAll('#msgs .poll button')].filter(n => !/[A-Za-z0-9]/.test(n.innerText)).length);
    check('S8 every poll button has a readable name', unnamed === 0);
  } catch (e) { check('S8 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s8-error.png' }).catch(() => {}); }
  check('S8 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 9: login-screen rating and the owner's thread background ----------
{
  const h = await open({ accounts, store: { ...seed(), 'config/rating': { value: 4.66, count: 23, label: '<b>testers</b>' }, 'config/theme': { bg: 'aurora' } } }); const P = h.page;
  try {
    await P.goto(h.url, { waitUntil: 'load' }); await P.waitForTimeout(500);
    const r = await P.$eval('#lgRating', n => ({ hidden: n.hidden, text: n.innerText, html: n.innerHTML }));
    check('S9 the rating is shown on the login screen before signing in', !r.hidden && /★★★★★/.test(r.text) && r.text.includes('4.7 / 5') && r.text.includes('23 ratings'), JSON.stringify(r));
    check('S9 the rating label is literal text, not markup', r.text.includes('<b>testers</b>') && !r.html.includes('<b>'));
    await login(h, 'alice', 'pw-alice');
    const bg = await P.evaluate(() => ({ v: document.documentElement.style.getPropertyValue('--thread-bg'), img: getComputedStyle(document.querySelector('#msgs')).backgroundImage }));
    check('S9 the owner\'s thread background is applied to the message area', /radial-gradient/.test(bg.v) && /gradient/.test(bg.img), JSON.stringify(bg));
    await P.evaluate(() => globalThis.__FB.put('config/theme', { bg: 'url(https://evil.example/x.png)' })); await P.waitForTimeout(300);
    check('S9 an unknown background id (or a url) is ignored', await P.evaluate(() => document.documentElement.style.getPropertyValue('--thread-bg') === ''));
    await P.evaluate(() => globalThis.__FB.put('config/theme', { bg: 'grid', preset: 'forest', forced: true })); await P.waitForTimeout(300);
    check('S9 background and colour theme work together', await P.evaluate(() => /gradient/.test(document.documentElement.style.getPropertyValue('--thread-bg')) && document.documentElement.style.getPropertyValue('--amber') === '#6FCF97'));
  } catch (e) { check('S9 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s9-error.png' }).catch(() => {}); }
  check('S9 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}
const h10 = await open({ accounts, store: seed() });                    // no rating document: the login screen shows nothing
{
  await h10.page.goto(h10.url, { waitUntil: 'load' }); await h10.page.waitForTimeout(400);
  check('S9 without a rating document the login screen shows no rating', await h10.page.$eval('#lgRating', n => n.hidden));
  check('S9 no page errors', h10.problems.length === 0, h10.problems.join(' || '));
  await h10.close();
}

// ---------- scenario 10: delete is atomic (tombstone + audit entry, or neither); a future typing stamp cannot pin "is typing" ----------
{
  const now = Date.now();
  const h = await open({ accounts, store: { ...seed(),
    'rooms/everyone/messages/m1': { uid: 'uidA', createdAt: now - 9000, text: 'delete me' },
    'rooms/everyone/messages/m2': { uid: 'uidA', createdAt: now - 8000, text: 'refused delete' },
    'typing/everyone/who/uidB': { at: now + 6 * 3600 * 1000 } } }); const P = h.page;      // a hostile member stamps "typing" six hours ahead
  const S = () => P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
  const logs = st => Object.entries(st).filter(([k]) => k.startsWith('deletionLog/'));
  try {
    await login(h, 'alice', 'pw-alice');
    check('S10 a typing stamp hours in the future does not show "is typing"', !(await P.innerText('#typing')).includes('typing'), await P.innerText('#typing'));
    await P.evaluate(t => globalThis.__FB.put('typing/everyone/who/uidB', { at: t }), Date.now()); await P.waitForTimeout(300);
    check('S10 a current typing stamp does show it (control)', (await P.innerText('#typing')).includes('typing'), await P.innerText('#typing'));
    P.on('dialog', d => d.accept());
    await P.hover('#msgs >> text=delete me'); await P.click('#msgs button[title="Delete for everyone"]'); await P.waitForTimeout(500);
    let st = await S(); const m1 = st['rooms/everyone/messages/m1'] || {};
    check('S10 delete turns the message into a tombstone (no text, no uid)', m1.deleted === true && !('text' in m1) && !('uid' in m1), JSON.stringify(m1));
    const l1 = logs(st);
    check('S10 delete wrote exactly one audit entry (by, room, msgId, at)', l1.length === 1 && l1[0][1].by === 'uidA' && l1[0][1].room === 'everyone' && l1[0][1].msgId === 'm1' && typeof l1[0][1].at === 'number', JSON.stringify(l1));
    check('S10 a deleted message leaves nothing on screen (no row, no "was deleted" text)', !(await P.innerText('#msgs')).includes('This message was deleted') && !(await P.innerText('#msgs')).includes('delete me'));
    await P.evaluate(() => { globalThis.__FB.deny = p => p === 'rooms/everyone/messages/m2'; });      // the rules refuse this tombstone
    await P.hover('#msgs >> text=refused delete'); await P.click('#msgs button[title="Delete for everyone"]'); await P.waitForTimeout(500);
    st = await S(); const m2 = st['rooms/everyone/messages/m2'] || {};
    check('S10 a refused delete leaves the message intact', m2.text === 'refused delete' && m2.uid === 'uidA' && !m2.deleted, JSON.stringify(m2));
    check('S10 a refused delete leaves NO audit entry (log and tombstone are one atomic batch)', logs(st).length === 1, JSON.stringify(logs(st)));
    check('S10 the user is told the delete failed', (await P.innerText('#toasts')).includes('Delete failed'), await P.innerText('#toasts'));
  } catch (e) { check('S10 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s10-error.png' }).catch(() => {}); }
  check('S10 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 11: the flows the other scenarios never write (follow, accept, unfollow, reactions, stars, appear-offline, rename + availability) ----------
// Mostly here so that tools/rules-shape.mjs sees these writes; the checks assert what the page wrote, not what Firebase would accept.
{
  const now = Date.now();
  const h = await open({ accounts, store: { ...seed(),
    'users/uidC': { displayName: 'Cara', username: 'cara' }, 'users/uidD': { displayName: 'Dan', username: 'dan' },
    'followRequests/uidB_uidA': { from: 'uidB', to: 'uidA', createdAt: now - 5000 },
    'follows/uidA_uidC': { from: 'uidA', to: 'uidC', createdAt: now - 9000 },
    'rooms/everyone/messages/m1': { uid: 'uidD', createdAt: now - 9000, text: 'first message' },
    'rooms/everyone/messages/m2': { uid: 'uidC', createdAt: now - 8000, text: 'second message' } } }); const P = h.page;
  const S = () => P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
  const keys = (st, re) => Object.keys(st).filter(k => re.test(k));
  try {
    await login(h, 'alice', 'pw-alice'); P.on('dialog', d => d.accept());
    // reaction on, reaction off
    for (const expectOn of [true, false]) {
      await P.hover('#msgs >> text=first message'); await P.click('#msgs .m:has-text("first message") button[title="React"]');
      await P.click('#emoji .eg button >> nth=0'); await P.waitForTimeout(400);
      check('S11 reaction toggled ' + (expectOn ? 'on' : 'off') + ' (document id ends with my uid)', keys(await S(), /^rooms\/everyone\/reactions\/m1_[0-9a-f-]+_uidA$/).length === (expectOn ? 1 : 0));
    }
    // emoji picker (v1.6.0): tabs, one category drawn at a time, recents, a rare emoji works as a reaction and in the composer
    await P.hover('#msgs >> text=first message'); await P.click('#msgs .m:has-text("first message") button[title="React"]');
    const tabInfo = await P.evaluate(() => [...document.querySelectorAll('#emoji .etabs button')].map(b => ({ t: b.dataset.tab, n: b.getAttribute('aria-label') })));
    check('S11b emoji picker has 10 named tabs (recent, quick + 8 categories)', tabInfo.length === 10 && tabInfo.every(x => x.t && x.n), JSON.stringify(tabInfo.map(x => x.t)));
    check('S11b picker opens on Recently used after a reaction was picked', await P.evaluate(() => document.querySelector('#emoji .etabs button.on')?.dataset.tab) === 'recent');
    await P.click('#emoji .etabs button[data-tab="objects"]');
    const objN = await P.evaluate(() => document.querySelectorAll('#emoji .eg button').length);
    check('S11b one category is drawn at a time (objects: 100-250 buttons, not the whole list)', objN >= 100 && objN <= 250, String(objN));
    const rare = await P.evaluate(() => document.querySelectorAll('#emoji .eg button')[60].textContent);   // same index that is clicked next
    await P.click('#emoji .eg button >> nth=60'); await P.waitForTimeout(400);
    const hex = [...rare].map(c => c.codePointAt(0).toString(16)).join('-');
    const rk = keys(await S(), new RegExp('^rooms/everyone/reactions/m1_' + hex + '_uidA$'));
    check('S11b a reaction picked from the Objects tab is written with its own hex id and emoji field', rk.length === 1 && (await S())[rk[0]].emoji === rare, rare + ' ' + hex);
    await P.hover('#msgs >> text=first message'); await P.click('#msgs .m:has-text("first message") button[title="React"]');
    check('S11b the emoji just used is first under Recently used', await P.evaluate(() => document.querySelector('#emoji .eg button')?.textContent) === rare);
    await P.click('#emoji .eg button >> nth=0'); await P.waitForTimeout(400);   // toggle it off again so later checks see the original state
    check('S11b reaction removed again', keys(await S(), new RegExp('^rooms/everyone/reactions/m1_' + hex + '_uidA$')).length === 0);
    await P.click('#btnEmoji'); await P.click('#emoji .etabs button[data-tab="smileys"]'); await P.click('#emoji .eg button >> nth=1'); await P.waitForTimeout(200);
    check('S11b the composer button inserts the chosen emoji into the editor', (await P.evaluate(() => document.querySelector('#editor')?.textContent || '')).length > 0);
    // star
    await P.hover('#msgs >> text=first message'); await P.click('#msgs .m:has-text("first message") button[title^="Star"]'); await P.waitForTimeout(400);
    check('S11 star is kept in my private userState', ((await S())['userState/uidA'] || {}).stars?.includes('everyone|m1'), JSON.stringify((await S())['userState/uidA']));
    // follow request from a profile
    await P.click('#msgs .who:text-is("Dan")'); await P.waitForSelector('#sheetHost .sheet', { timeout: 4000 });
    await P.click('#sheetHost button:text-is("Follow")'); await P.waitForTimeout(500);
    let st = await S();
    check('S11 follow request written with id "<me>_<them>"', !!st['followRequests/uidA_uidD'] && st['followRequests/uidA_uidD'].from === 'uidA' && st['followRequests/uidA_uidD'].to === 'uidD');
    const nD = keys(st, /^notifications\/uidD\/items\//).map(k => st[k]);
    check('S11 the request notified the target with a kind and the sender only', nD.length === 1 && nD[0].type === 'follow-request' && nD[0].from === 'uidA' && nD[0].read === false && Object.keys(nD[0]).sort().join() === 'createdAt,from,read,type', JSON.stringify(nD));
    await P.keyboard.press('Escape'); await P.waitForTimeout(300);
    // accept an incoming request
    await P.click('#btnReq'); await P.click('#sheetHost button:text-is("Accept")'); await P.waitForTimeout(600);
    st = await S();
    check('S11 accept creates the follow edge and removes the request', !!st['follows/uidB_uidA'] && st['follows/uidB_uidA'].to === 'uidA' && !st['followRequests/uidB_uidA']);
    check('S11 accept notifies the requester ("follow-accepted")', keys(st, /^notifications\/uidB\/items\//).some(k => st[k].type === 'follow-accepted'));
    // unfollow
    await P.keyboard.press('Escape'); await P.waitForTimeout(300);
    await P.click('#msgs .who:text-is("Cara")'); await P.waitForSelector('#sheetHost .sheet', { timeout: 4000 });
    await P.click('#sheetHost button:has-text("unfollow")'); await P.waitForTimeout(500);
    check('S11 unfollow deletes my edge', !(await S())['follows/uidA_uidC']);
    await P.keyboard.press('Escape'); await P.waitForTimeout(300);
    // settings: appear offline, then rename + availability + profile fields in one save
    await P.click('#btnSettings'); await P.waitForSelector('#stInvisible', { timeout: 4000 });
    await P.check('#stInvisible'); await P.waitForTimeout(400);
    check('S11 "Appear offline" is stored in my private userState', ((await S())['userState/uidA'] || {}).invisible === true);
    await P.fill('#stHandle', 'alice2'); await P.fill('#stSkill', 'chess'); await P.fill('#stAvFrom', '18:00'); await P.fill('#stAvTo', '20:30');
    await P.click('#sheetHost button:text-is("Save profile")'); await P.waitForTimeout(900);
    st = await S();
    check('S11 rename claims the new handle and releases the old one in one batch', !!st['usernames/alice2'] && st['usernames/alice2'].uid === 'uidA' && !st['usernames/alice'] && st['users/uidA'].username === 'alice2', JSON.stringify(st['usernames/alice2']) + ' ' + (st['users/uidA'] || {}).username);
    check('S11 availability is written to the private record, not the public profile', !!(st['profilePrivate/uidA'] || {}).avail && st['profilePrivate/uidA'].avail.from === '18:00' && !('avail' in (st['users/uidA'] || {})), JSON.stringify(st['profilePrivate/uidA']));
  } catch (e) { check('S11 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s11-error.png' }).catch(() => {}); }
  check('S11 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 12: avatars are read one document at a time; legacy photos still show; second picture; hostile avatar documents ----------
{
  const now = Date.now();
  const store = { ...seed(),
    'users/uidB': { displayName: 'Bob', username: 'bob', status: '', bio: '' },
    'users/uidC': { displayName: 'Cara', username: 'cara', status: '', bio: '', photo: GREEN },              // not migrated yet: only the old field
    'users/uidD': { displayName: 'Dan', username: 'dan', status: '', bio: '' },
    'avatars/uidB': { photo: RED, photo2: BLUE },
    'avatars/uidD': { photo: 'https://evil.example/p.png', photo2: 'javascript:window.__pwn=12' },
    'rooms/everyone/messages/a1': { uid: 'uidB', createdAt: now - 9000, text: 'from bob' },
    'rooms/everyone/messages/a2': { uid: 'uidC', createdAt: now - 8000, text: 'from cara' },
    'rooms/everyone/messages/a3': { uid: 'uidD', createdAt: now - 7000, text: 'from dan' } };
  const h = await open({ accounts, store }); const P = h.page;
  const S = () => P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
  const srcs = sel => P.$$eval(sel, ns => ns.map(n => n.getAttribute('src')));
  try {
    await login(h, 'alice', 'pw-alice'); await P.waitForTimeout(600);
    const reads = await P.evaluate(() => globalThis.__FB.reads);
    check('S12 avatars are fetched one document at a time and the collection is never listed', reads.some(r => r.kind === 'get' && r.path === 'avatars/uidB') && !reads.some(r => r.path === 'avatars' || r.path.startsWith('avatars') && r.kind === 'list'), JSON.stringify(reads.filter(r => /avatars/.test(r.path))));
    check('S12 a member with an avatars document is drawn from it (main picture in the message gutter)', (await srcs('#msgs .av img')).includes(RED));
    check('S12 a member with only the old users.photo still shows it (nothing changes before the migration)', (await srcs('#msgs .av img')).includes(GREEN));
    check('S12 hostile avatar document: no URL / javascript: image is drawn, initial letter instead', !(await srcs('#app img')).some(x => /evil\.example|javascript:/.test(x || '')) && (await P.$$eval('#msgs .av', ns => ns.map(n => n.textContent.trim())))[2].startsWith('D'));
    // profile card: second picture sits behind the main one
    await P.click('#msgs .who >> text=Bob'); await P.waitForSelector('#pfAv', { timeout: 4000 }); await P.waitForTimeout(400);
    check('S12 profile card: main picture, and the second picture behind it', (await srcs('#pfAv > img')).includes(RED) && (await srcs('#pfAv .av2 img')).includes(BLUE) && await P.$eval('#pfAv', n => n.classList.contains('has2')));
    await P.screenshot({ path: SHOTS + '/s12-profile-two-pictures.png' });
    const z = await P.evaluate(() => { const a = document.querySelector('#pfAv .av2'), m = document.querySelector('#pfAv > img'); const ra = a.getBoundingClientRect(), rm = m.getBoundingClientRect(); const mid = document.elementFromPoint(rm.left + rm.width / 2, rm.top + rm.height / 2); return { behind: parseInt(getComputedStyle(a).zIndex, 10) < 0, mainOnTop: mid === m, peeks: ra.right > rm.right }; });
    check('S12 the second picture is painted behind the main one and peeks out beyond it', z.behind && z.mainOnTop && z.peeks, JSON.stringify(z));
    await P.keyboard.press('Escape'); await P.waitForTimeout(200);
    await P.click('#msgs .who >> text=Cara'); await P.waitForSelector('#pfAv', { timeout: 4000 }); await P.waitForTimeout(300);
    check('S12 profile card of a legacy-photo member: main picture, no second one', (await srcs('#pfAv > img')).includes(GREEN) && !(await P.$('#pfAv .av2')));
    await P.keyboard.press('Escape'); await P.waitForTimeout(200);

    // Settings: choose both pictures, save -> one avatars document, public profile carries no picture
    const pick = async (inputId, color) => P.evaluate(async ({ inputId, color }) => {
      const c = document.createElement('canvas'); c.width = 200; c.height = 200; const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 200, 200);
      const f = new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'a.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f); const i = document.querySelector(inputId); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true }));
    }, { inputId, color });
    await P.click('#btnSettings'); await P.waitForSelector('#stFile2', { state: 'attached', timeout: 4000 });
    await pick('#stFile', '#cc3333'); await P.waitForTimeout(400); await pick('#stFile2', '#3333cc'); await P.waitForTimeout(400);
    check('S12 settings preview shows both pictures before saving', (await P.$$('#stAv > img')).length === 1 && (await P.$$('#stAv .av2 img')).length === 1);
    check('S12 nothing is written before "Save profile"', !(await S())['avatars/uidA']);
    await P.screenshot({ path: SHOTS + '/s12-settings-preview.png' });
    await P.click('#sheetHost button:text-is("Save profile")'); await P.waitForTimeout(900);
    let st = await S(); const a = st['avatars/uidA'] || {};
    const okJpeg = v => typeof v === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= 70000;
    check('S12 save wrote avatars/uidA with both pictures as inline JPEGs and a server timestamp', okJpeg(a.photo) && okJpeg(a.photo2) && typeof a.updatedAt === 'number', JSON.stringify(Object.keys(a)));
    check('S12 save left no picture on the public profile', !(st['users/uidA'] || {}).photo);
    const w = await P.evaluate(() => globalThis.__FB.writes.filter(x => x.path === 'avatars/uidA'));
    check('S12 the avatars write has exactly the keys photo, photo2, updatedAt', w.length === 1 && Object.keys(w[0].data).sort().join() === 'photo,photo2,updatedAt', JSON.stringify(w.map(x => Object.keys(x.data))));

    // remove only the second picture: the main one must be kept
    await P.click('#btnSettings'); await P.waitForSelector('#stClear2', { timeout: 4000 }); await P.waitForTimeout(300);
    await P.click('#stClear2'); await P.click('#sheetHost button:text-is("Save profile")'); await P.waitForTimeout(900);
    st = await S();
    check('S12 removing only the second picture keeps the main one', okJpeg((st['avatars/uidA'] || {}).photo) && (st['avatars/uidA'] || {}).photo2 === null, JSON.stringify(Object.keys(st['avatars/uidA'] || {})) + ' ' + String((st['avatars/uidA'] || {}).photo2).slice(0, 20));
    // remove the main picture: stays removed (no legacy photo reappears)
    await P.click('#btnSettings'); await P.waitForSelector('#stClear', { timeout: 4000 }); await P.waitForTimeout(300);
    await P.click('#stClear'); await P.click('#sheetHost button:text-is("Save profile")'); await P.waitForTimeout(900);
    st = await S();
    check('S12 removing the main picture leaves the member with no picture', (st['avatars/uidA'] || {}).photo === null);
  } catch (e) { check('S12 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s12-error.png' }).catch(() => {}); }
  check('S12 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 13: the old photo on the public profile is cleared when the member saves a new picture ----------
{
  const store = { ...seed(), 'users/uidA': { displayName: 'Alice', username: 'alice', status: '', bio: '', photo: GREEN } };
  const h = await open({ accounts, store }); const P = h.page;
  try {
    await login(h, 'alice', 'pw-alice');
    check('S13 before the migration the old users.photo is what the member sees (own avatar in the sidebar)', (await P.$$eval('#meAv img', ns => ns.map(n => n.getAttribute('src')))).includes(GREEN));
    await P.click('#btnSettings'); await P.waitForSelector('#stFile2', { state: 'attached', timeout: 4000 }); await P.waitForTimeout(300);
    await P.evaluate(async () => {   // only a SECOND picture: the legacy main picture must be carried over, not lost
      const c = document.createElement('canvas'); c.width = 100; c.height = 100; c.getContext('2d').fillRect(0, 0, 100, 100);
      const f = new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'b.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f); const i = document.querySelector('#stFile2'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await P.waitForTimeout(400); await P.click('#sheetHost button:text-is("Save profile")'); await P.waitForTimeout(900);
    const st = await P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    check('S13 the legacy main picture is carried into avatars/{uid} when only a second picture is added', (st['avatars/uidA'] || {}).photo === GREEN && typeof (st['avatars/uidA'] || {}).photo2 === 'string', JSON.stringify(Object.keys(st['avatars/uidA'] || {})));
    check('S13 the same save clears the old users.photo', st['users/uidA'].photo === null, String(st['users/uidA'].photo).slice(0, 30));
  } catch (e) { check('S13 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s13-error.png' }).catch(() => {}); }
  check('S13 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 14: incremental message rendering (v1.7.0). Only the END of the list is redrawn, and the result is the same as a full redraw ----------
{
  const mkStore = n => { const st = { ...seed(), 'follows/f1': { from: 'uidA', to: 'uidB' }, 'follows/f2': { from: 'uidB', to: 'uidA' }, 'dms/uidA_uidB': { participants: ['uidA', 'uidB'], lastMessageAt: Date.now() - 1000, lastSender: 'uidB' } };
    const now = Date.now(); for (let i = 0; i < n; i++) st['rooms/everyone/messages/m' + String(i).padStart(4, '0')] = { uid: ['uidB', 'uidB', 'uidC', 'uidB', 'uidC', 'uidC'][i % 6], createdAt: now - (n - i) * 20000, text: 'row ' + i + ' ' + ('word '.repeat(i % 7)) }; return st; };
  const run = async (n, label, body) => {
    const h = await open({ accounts, store: mkStore(n) });
    try {
      await login(h, 'alice', 'pw-alice'); const P = h.page;
      const mark = () => P.evaluate(() => document.querySelectorAll('#msgs .m').forEach((el, i) => { el.__mark = i; }));
      const marks = () => P.evaluate(() => [...document.querySelectorAll('#msgs .m')].map(el => el.__mark));
      const html = () => P.evaluate(() => document.querySelector('#msgs').innerHTML);
      const fullRedraw = async () => { await P.click('#dmList .row'); await P.waitForTimeout(350); await P.click('#rowEveryone'); await P.waitForFunction(() => document.querySelectorAll('#msgs .m').length > 5, null, { timeout: 8000 }); await P.waitForTimeout(500); return html(); };
      const put = (path, doc) => P.evaluate(([p2, d]) => globalThis.__FB.put(p2, d), [path, doc]);
      const settle = () => P.waitForTimeout(450);
      await body({ P, mark, marks, html, fullRedraw, put, settle, check: (name, ok, extra) => check(`S14 ${label}: ${name}`, ok, extra) });
    } catch (e) { check(`S14 ${label} completed`, false, e.message.split('\n')[0]); }
    check(`S14 ${label}: no page errors / console errors / CSP violations`, h.problems.length === 0, h.problems.join(' || '));
    await h.close();
  };
  await run(40, 'append and tail changes', async ({ P, mark, marks, html, fullRedraw, put, settle, check: c }) => {
    await mark(); const m0 = await marks();
    await put('rooms/everyone/messages/zz01', { uid: 'uidC', createdAt: Date.now() + 1000, text: 'LIVE ONE' }); await settle();
    let mk = await marks();
    c('a new message is drawn', (await P.innerText('#msgs')).includes('LIVE ONE'));
    c('append: the 40 existing message nodes were kept (not rebuilt), one node added', mk.length === 41 && mk.slice(0, 40).every((x, i) => x === i) && mk[40] === undefined, JSON.stringify(mk.slice(-3)));
    const live = await html(); const full = await fullRedraw();
    c('append: the incrementally updated list is identical to a full redraw', live === full);
    await mark();
    await put('rooms/everyone/messages/zz01', { uid: 'uidC', createdAt: Date.now() + 1000, text: 'LIVE ONE edited', rev: 1 }); await settle();
    mk = await marks();
    c('an edit of the newest message is drawn', (await P.innerText('#msgs')).includes('LIVE ONE edited'));
    c('tail edit: the older 40 nodes were kept', mk.length === 41 && mk.slice(0, 40).every((x, i) => x === i), JSON.stringify(mk.slice(-4)));
    const live2 = await html(); const full2 = await fullRedraw();
    c('tail edit: identical to a full redraw', live2 === full2);
    await mark();
    await put('rooms/everyone/messages/zz02', { uid: 'uidC', createdAt: Date.now() + 2000, text: 'tomb', deleted: true }); await settle();
    await put('rooms/everyone/messages/zz01', { uid: 'uidC', createdAt: Date.now() + 1000, deleted: true }); await settle();
    c('deleting the second-newest message removes it from the screen without a placeholder', !(await P.innerText('#msgs')).includes('This message was deleted') && !(await P.innerText('#msgs')).includes('LIVE ONE edited'));
    const live3 = await html(); const full3 = await fullRedraw();
    c('tombstones: identical to a full redraw', live3 === full3);
    await mark();
    await put('rooms/everyone/messages/m0003', { uid: 'uidB', createdAt: Date.now() - 40 * 20000 + 3 * 20000, text: 'OLD ROW CHANGED', rev: 1 }); await settle();
    mk = await marks();
    c('an edit far from the end is drawn', (await P.innerText('#msgs')).includes('OLD ROW CHANGED'));
    c('an older change takes the full path (all nodes rebuilt)', mk.every(x => x === undefined), JSON.stringify(mk.slice(0, 6)));
    const live4 = await html(); const full4 = await fullRedraw();
    c('older change: identical to a full redraw', live4 === full4);
  });
  await run(300, 'a full 300-message window slides', async ({ P, mark, marks, html, fullRedraw, put, settle, check: c }) => {
    await mark();
    const firstText = await P.evaluate(() => document.querySelector('#msgs .m .text').innerText);
    await put('rooms/everyone/messages/zz01', { uid: 'uidB', createdAt: Date.now() + 1000, text: 'SLID IN' }); await settle();
    const mk = await marks();
    c('the newest message is drawn', (await P.innerText('#msgs')).includes('SLID IN'));
    c('the oldest message left the window', !(await P.innerText('#msgs')).includes(firstText.trim()) || firstText.trim() === '');
    c('the list still holds 300 messages', mk.length === 300, String(mk.length));
    c('sliding: the 298 middle nodes were kept, only the first row and the new row were rebuilt', mk.filter(x => x !== undefined).length === 298 && mk[1] === 2 && mk[298] === 299, JSON.stringify([mk.slice(0, 3), mk.slice(-3)]));
    c('the new first message is drawn with its header (it is no longer "grouped")', await P.evaluate(() => { const f = document.querySelector('#msgs .m'); return !f.classList.contains('grouped') && !!f.querySelector('.head'); }));
    const live = await html(); const full = await fullRedraw();
    c('sliding: identical to a full redraw', live === full);
  });
}

// ---------- scenario 15: the follow-requests sheet carries the "account was lost" warning ----------
{
  const h = await open({ accounts, store: { ...seed(), 'followRequests/uidB_uidA': { from: 'uidB', to: 'uidA', createdAt: Date.now() - 5000 } } });
  try {
    await login(h, 'alice', 'pw-alice');
    await h.page.click('#btnReq'); await h.page.waitForTimeout(400);
    const t = await h.page.innerText('#sheetHost');
    check('S15 follow requests: warns not to take "my account was lost" on trust, and says accepting allows direct messages', /whose account was lost/.test(t) && /Do not take their word/.test(t) && /Accepting lets them send you direct messages/.test(t));
    check('S15 follow requests: the request itself and its Accept button are still there', /Accept/.test(t) && (await h.page.$$('#sheetHost .reqrow')).length >= 1);
  } catch (e) { check('S15 scenario completed', false, e.message.split('\n')[0]); }
  check('S15 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 16: Settings -> Statistics (v1.7.0) shows the owner's snapshot as literal text, only my own numbers, and says it is not live ----------
{
  const day = 86400000, MB = 1048576;
  const store = { ...seed(),
    'config/usage': { asOf: Date.now() - 2 * day, limitBytes: 1024 * MB, usedBytes: 800 * MB, docs: 1234, skipped: ['users'],
      areas: [{ id: 'dms', bytes: 500 * MB, docs: 900 }, { id: 'public', bytes: 200 * MB, docs: 300 }, { id: '<img src=x onerror=window.__pwn=1>', bytes: 5, docs: 1 }] },
    'usage/uidA': { asOf: Date.now() - 2 * day, messages: 12, messageBytes: 4096, dmMessages: 3, dmBytes: 2048, pictureBytes: 51200, profileBytes: 1024, totalBytes: 58368 },
    'usage/uidB': { asOf: Date.now() - 2 * day, messages: 777, messageBytes: 999999, dmMessages: 0, dmBytes: 0, pictureBytes: 0, profileBytes: 0, totalBytes: 999999 } };
  const h = await open({ accounts, store }); const P = h.page;
  try {
    await login(h, 'alice', 'pw-alice');
    await P.click('#btnSettings'); await P.waitForSelector('.tab[data-p="stats"]', { timeout: 4000 });
    await P.click('.tab[data-p="stats"]'); await P.waitForSelector('#usBox .meter', { timeout: 4000 });
    const t = await P.innerText('#usBox');
    check('S16 statistics: my own part is shown (12 public, 3 direct, about 57 KB)', /About 57 KB of the database is yours/.test(t) && /12 public messages \(4 KB\)/.test(t) && /3 direct messages \(2 KB\)/.test(t), t.slice(0, 200));
    check('S16 statistics: the whole database line, percentage and free space', /About 800 MB of 1 GB used \(78\.1 %\)\. Free: about 224 MB/.test(t), t.slice(0, 300));
    check('S16 statistics: areas use the fixed labels; the hostile area id is dropped', /Direct messages: 500 MB \(900 items\)/.test(t) && /Public chat \(#everyone\): 200 MB/.test(t) && !/onerror|<img/.test(t));
    check('S16 statistics: says it is not live, how old it is, partly measured, and warns over 70 %', /2 days ago/.test(t) && /not live/.test(t) && /partly missing/.test(t) && /Getting full \(over 70 %\)/.test(t));
    check('S16 statistics: nothing from the page became markup (no img, nothing executed)', (await P.$$('#usBox img')).length === 0 && !(await P.evaluate(() => window.__pwn)));
    check('S16 statistics: another person\'s numbers are never shown', !/777|999999|976 KB/.test(t));
  } catch (e) { check('S16 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s16-error.png' }).catch(() => {}); }
  check('S16 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}
{
  const h = await open({ accounts, store: seed() }); const P = h.page;
  try {
    await login(h, 'alice', 'pw-alice');
    await P.click('#btnSettings'); await P.waitForSelector('.tab[data-p="stats"]', { timeout: 4000 }); await P.click('.tab[data-p="stats"]'); await P.waitForTimeout(500);
    check('S16 statistics: before the first measurement it says so and shows no numbers', /Not measured yet/.test(await P.innerText('#usBox')) && (await P.$$('#usBox .meter')).length === 0);
  } catch (e) { check('S16 empty scenario completed', false, e.message.split('\n')[0]); }
  check('S16 empty: no page errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 17: diagnostics (v1.7.0): codes, sealed owner-only reports, opt-out, the owner's reader ----------
{
  const OK = await generateOwnerKey(), OTHER = await generateOwnerKey();
  const accts = { ...accounts, 'owen@wire.local': { uid: 'uidO', pw: 'pw-owen', claims: { member: true, owner: true } } };
  const base = () => ({ ...seed(), 'users/uidO': { displayName: 'Owen', username: 'owen', status: '', bio: '' }, 'config/diagKey': { kid: OK.pub.kid, x: OK.pub.x, y: OK.pub.y },
    'rooms/everyone/messages/m1': { uid: 'uidA', createdAt: Date.now() - 5000, text: 'refused delete' } });
  const diagDocs = st => Object.entries(st).filter(([k]) => k.startsWith('diag/'));

  // (a) a member hits a refused write: one sealed report, no account id, readable only with the owner key, shown in "what was sent"
  {
    const h = await open({ accounts: accts, store: base() }); const P = h.page; P.on('dialog', d => d.accept());
    try {
      await login(h, 'alice', 'pw-alice');
      await P.evaluate(() => { globalThis.__FB.deny = p => p === 'rooms/everyone/messages/m1'; });
      await P.hover('#msgs >> text=refused delete'); await P.click('#msgs button[title="Delete for everyone"]');
      await P.waitForFunction(() => [...globalThis.__FB.store.keys()].some(k => k.startsWith('diag/')), null, { timeout: 8000 });
      const st = await P.evaluate(() => Object.fromEntries(globalThis.__FB.store)); const dd = diagDocs(st);
      check('S17 a failed action writes exactly one sealed report', dd.length === 1, JSON.stringify(dd.map(d => d[0])));
      const doc1 = dd[0][1];
      check('S17 the report has only the sealed fields: no account id, no handle', JSON.stringify(Object.keys(doc1).sort()) === JSON.stringify(['at', 'ct', 'epk', 'iv', 'k', 'v']) && !/uidA|alice|Alice/.test(JSON.stringify(doc1)), JSON.stringify(Object.keys(doc1)));
      check('S17 the stored report contains no readable code or text', !/LF-|refused|delete/.test(JSON.stringify(doc1)));
      const plain = JSON.parse(await openSealed(OK.secret, doc1));
      check('S17 the owner key opens it: site LF-MSG-104, cause LF-DB-001, firefox-or-chromium family, flags present', plain.s === 'LF-MSG-104' && plain.e === 'LF-DB-001' && plain.d === 'permission-denied' && /^[a-z]+\/\d+$/.test(plain.b) && /^[01]{7}$/.test(plain.f) && plain.v === APP_VERSION, JSON.stringify(plain));
      check('S17 no message text or ids inside the report', !/refused|uid|alice/i.test(JSON.stringify(plain)));
      check('S17 another key cannot open it', (await openSealed(OTHER.secret, doc1)) === null);
      await P.click('#btnSettings'); await P.waitForSelector('.tab[data-p="security"]', { timeout: 4000 });
      check('S17 a member has no Diagnostics tab', (await P.$$('.tab[data-p="diag"]')).length === 0);
      await P.click('.tab[data-p="security"]'); await P.click('#diagSeen'); await P.waitForTimeout(200);
      const seen = await P.innerText('#diagSeenOut');
      check('S17 "what was sent" shows this session\'s report in plain text', /LF-MSG-104/.test(seen) && /LF-DB-001/.test(seen), seen.slice(0, 200));
      check('S17 reporting is on by default (switch checked)', await P.$eval('#diagOn', n => n.checked));
    } catch (e) { check('S17a scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s17a-error.png' }).catch(() => {}); }
    check('S17a no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
    await h.close();
  }

  // (b) the account switched reporting off: the same failure sends nothing
  {
    const h = await open({ accounts: accts, store: { ...base(), 'userState/uidA': { diagOff: true } } }); const P = h.page; P.on('dialog', d => d.accept());
    try {
      await login(h, 'alice', 'pw-alice');
      await P.evaluate(() => { globalThis.__FB.deny = p => p === 'rooms/everyone/messages/m1'; });
      await P.hover('#msgs >> text=refused delete'); await P.click('#msgs button[title="Delete for everyone"]'); await P.waitForTimeout(4200);
      check('S17 with reporting switched off nothing is written', diagDocs(await P.evaluate(() => Object.fromEntries(globalThis.__FB.store))).length === 0);
      await P.click('#btnSettings'); await P.waitForSelector('.tab[data-p="security"]'); await P.click('.tab[data-p="security"]');
      check('S17 the switch shows off', !(await P.$eval('#diagOn', n => n.checked)));
      await P.check('#diagOn'); await P.waitForTimeout(400);
      check('S17 turning it back on is stored on the account (userState.diagOff = false)', (await P.evaluate(() => globalThis.__FB.store.get('userState/uidA'))).diagOff === false);
    } catch (e) { check('S17b scenario completed', false, e.message.split('\n')[0]); }
    check('S17b no page errors', h.problems.length === 0, h.problems.join(' || '));
    await h.close();
  }

  // (c) before sign-in: the code is shown on screen for the person to read out (nothing can be written without an account)
  {
    const h = await open({ accounts: accts, store: base() }); const P = h.page;
    try {
      await P.goto(h.url, { waitUntil: 'load' }); await P.fill('#lgUser', 'alice'); await P.fill('#lgPass', 'wrong-password'); await P.click('#lgBtn'); await P.waitForTimeout(700);
      const note = await P.innerText('#lgNote');
      check('S17 a failed sign-in shows its code (place / cause)', /\(LF-AUTH-101 \/ LF-AUTH-001\)/.test(note), note);
      const codes = await P.$eval('#lgCodes', n => ({ hidden: n.hidden, t: n.textContent }));
      check('S17 the login page lists the code to tell the owner', !codes.hidden && /LF-AUTH-101 \/ LF-AUTH-001/.test(codes.t), JSON.stringify(codes));
      check('S17 nothing was written to the database before sign-in', diagDocs(await P.evaluate(() => Object.fromEntries(globalThis.__FB.store))).length === 0);
    } catch (e) { check('S17c scenario completed', false, e.message.split('\n')[0]); }
    check('S17c no page errors', h.problems.length === 0, h.problems.join(' || '));
    await h.close();
  }

  // (d) the owner's reader: only the owner account has the tab; the key opens the reports; hostile or foreign reports are not shown; delete removes what was shown
  {
    const mk = async (o, pub = OK.pub) => ({ ...(await sealToOwner(pub, JSON.stringify(o))), v: 1, at: Date.now() - 1000 });
    const good = { s: 'LF-STO-101', e: 'LF-STO-001', n: 2, p: 0, v: '1.7.0', b: 'firefox/133', o: 'android', f: '0110110' };
    const store = { ...base(), 'diag/d1': await mk(good), 'diag/d2': await mk({ ...good, n: 3 }), 'diag/d3': await mk({ s: '<img src=x onerror=window.__pwn=1>', n: 1 }),
      'diag/d4': await mk(good, OTHER.pub) };
    const h = await open({ accounts: accts, store }); const P = h.page;
    P.on('dialog', d => d.accept());
    try {
      await login(h, 'owen', 'pw-owen');
      await P.click('#btnSettings'); await P.waitForSelector('.tab[data-p="diag"]', { timeout: 4000 }); await P.click('.tab[data-p="diag"]');
      await P.fill('#dgKey', 'not a key'); await P.click('#dgOpen');
      check('S17 a malformed key is refused with a clear message', /not an owner key/.test(await P.innerText('#dgOut')));
      await P.fill('#dgKey', OK.secret); await P.click('#dgOpen'); await P.waitForFunction(() => /opened/.test(document.querySelector('#dgOut').innerText), null, { timeout: 5000 });
      const t = await P.innerText('#dgOut');
      check('S17 the owner key opens the reports, grouped by code', /2 reports opened/.test(t) && /LF-STO-101/.test(t) && /5× in 2 reports/.test(t), t.slice(0, 300));
      check('S17 it explains the code and the cause, who was hit, and what the browser lacked', /could not open the private browser storage/i.test(t) && /LF-STO-001/.test(t) && /firefox\/133 on android/.test(t) && /Missing in the browser: idb/.test(t), t.replace(/\n/g, ' | ').slice(0, 900));
      check('S17 reports sealed to another key, or hostile content, are counted but never shown', /2 could not be opened/.test(t) && !/onerror|<img/.test(t) && !(await P.evaluate(() => window.__pwn)) && (await P.$$('#dgOut img')).length === 0);
      check('S17 the key was removed from the box as soon as it was read', (await P.$eval('#dgKey', n => n.value)) === '');
      await P.click('#dgClear'); await P.waitForTimeout(500);
      const left = diagDocs(await P.evaluate(() => Object.fromEntries(globalThis.__FB.store))).map(d => d[0]).sort();
      check('S17 delete removes exactly the reports that were opened', JSON.stringify(left) === JSON.stringify(['diag/d3', 'diag/d4']), JSON.stringify(left));
    } catch (e) { check('S17d scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s17d-error.png' }).catch(() => {}); }
    check('S17d no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
    await h.close();
  }
}

// ---------- scenario 18: incognito (v1.8.0): expired messages are hidden, new ones carry an expiry, either person can switch it off ----------
{
  const alice = await generateIdentity('pw-alice', 'uidA'), bob = await generateIdentity('pw-bob', 'uidB');
  const tid = 'uidA_uidB', bobKeys = await deriveDmKeys(alice.pubJwk, bob.priv, tid, 'uidA', 'uidB');
  const enc = async (id, word) => encryptDmV2(bobKeys, JSON.stringify({ b: word, r: null, f: null }), { threadId: tid, msgId: id, senderUid: 'uidB' });
  const HOUR = 3600000, now = Date.now();
  const row = async (id, word, createdAt, expireAt) => { const e = await enc(id, word); return { uid: 'uidB', createdAt, ct: e.ct, iv: e.iv, v: 2, ...(expireAt ? { expireAt } : {}) }; };
  const store = { ...seed(),
    'users/uidA': { displayName: 'Alice', username: 'alice', publicKey: alice.pubJwk }, 'userSecrets/uidA': { wrapped: alice.wrapped },
    'users/uidB': { displayName: 'Bob', username: 'bob', publicKey: bob.pubJwk },
    'follows/f1': { from: 'uidA', to: 'uidB' }, 'follows/f2': { from: 'uidB', to: 'uidA' },
    'dms/uidA_uidB': { participants: ['uidA', 'uidB'], lastMessageAt: now - 60000, lastSender: 'uidB', incognito: true },
    'dms/uidA_uidB/messages/mfresh': await row('mfresh', 'FRESHWORD', now - 60000, now + HOUR - 60000),
    'dms/uidA_uidB/messages/mold': await row('mold', 'EXPIREDWORD', now - 2 * HOUR, now - HOUR),
    'dms/uidA_uidB/messages/mplain': await row('mplain', 'PLAINWORD', now - 2 * HOUR, null),
    'dms/uidA_uidB/messages/msoon': await row('msoon', 'SOONWORD', now - HOUR + 9000, now + 9000) };
  const h = await open({ accounts, store }); const P = h.page; P.on('dialog', d => d.accept());
  try {
    await login(h, 'alice', 'pw-alice');
    await P.click('#dmList .row'); await P.waitForTimeout(1200);
    let t = await P.innerText('#msgs');
    check('S18 an expired incognito message is not shown; fresh and ordinary ones are', t.includes('FRESHWORD') && t.includes('PLAINWORD') && !t.includes('EXPIREDWORD'), t.slice(0, 300));
    check('S18 the incognito bar and the pressed button show it is on', !(await P.$eval('#incogBar', n => n.hidden)) && /Incognito: on/.test(await P.innerText('#btnIncog')) && (await P.$eval('#btnIncog', n => n.getAttribute('aria-pressed'))) === 'true');
    check('S18 a message about to expire is still there, then disappears by itself (no reload)', t.includes('SOONWORD'), t.slice(0, 300));
    await P.click('#editor'); await P.keyboard.type('incognito hello'); await P.click('#send'); await P.waitForTimeout(700);
    const st = await P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    const mine = Object.entries(st).filter(([k, v]) => k.startsWith('dms/uidA_uidB/messages/') && v.uid === 'uidA');
    const ex = mine.length ? mine[0][1].expireAt : null;
    check('S18 a message sent in incognito carries an expiry about an hour ahead', mine.length === 1 && typeof ex === 'number' && ex > Date.now() + 55 * 60000 && ex < Date.now() + 65 * 60000, JSON.stringify(mine.map(m => m[1].expireAt)));
    check('S18 the expiry is outside the ciphertext only: the stored message still has just the allowed fields', mine.length === 1 && JSON.stringify(Object.keys(mine[0][1]).sort()) === JSON.stringify(['createdAt', 'ct', 'expireAt', 'iv', 'uid', 'v']), JSON.stringify(Object.keys((mine[0] || [0, {}])[1])));
    await P.waitForFunction(() => !document.querySelector('#msgs').innerText.includes('SOONWORD'), null, { timeout: 12000 });
    check('S18 an incognito message disappears from the screen when its hour is up', !(await P.innerText('#msgs')).includes('SOONWORD'));
    await P.click('#btnIncog'); await P.waitForTimeout(500);
    const st2 = await P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    check('S18 either person can switch it off (stored on the thread); the bar goes away', st2['dms/uidA_uidB'].incognito === false && (await P.$eval('#incogBar', n => n.hidden)) && /^🕶 Incognito$/.test((await P.innerText('#btnIncog')).trim()), JSON.stringify(st2['dms/uidA_uidB']));
    await P.click('#editor'); await P.keyboard.type('ordinary hello'); await P.click('#send'); await P.waitForTimeout(700);
    const st3 = await P.evaluate(() => Object.fromEntries(globalThis.__FB.store));
    const mine3 = Object.entries(st3).filter(([k, v]) => k.startsWith('dms/uidA_uidB/messages/') && v.uid === 'uidA');
    check('S18 after switching off, new messages carry no expiry', mine3.length === 2 && mine3.filter(([, v]) => !('expireAt' in v)).length === 1, JSON.stringify(mine3.map(m => Object.keys(m[1]))));
  } catch (e) { check('S18 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s18-error.png' }).catch(() => {}); }
  check('S18 no page errors / console errors / CSP violations', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}
{
  const h = await open({ accounts, store: seed() });
  try {
    await login(h, 'alice', 'pw-alice');
    check('S18 in #everyone there is no incognito button', await h.page.$eval('#btnIncog', n => getComputedStyle(n).display === 'none') && await h.page.$eval('#incogBar', n => n.hidden));
  } catch (e) { check('S18 everyone scenario completed', false, e.message.split('\n')[0]); }
  check('S18 everyone: no page errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}

// ---------- scenario 19: while the DM list is still arriving a spinner says so (v1.8.1); no spinner once it is here ----------
{
  const st = { ...seed(), 'follows/f1': { from: 'uidA', to: 'uidB' }, 'follows/f2': { from: 'uidB', to: 'uidA' }, 'dms/uidA_uidB': { participants: ['uidA', 'uidB'], lastMessageAt: Date.now() - 1000 } };
  const h = await open({ accounts, store: st }); const P = h.page;
  try {
    await P.addInitScript(() => { globalThis.__FB_LAG = { dms: 2500 }; });
    await P.goto(h.url, { waitUntil: 'load' });
    await P.fill('#lgUser', 'alice'); await P.fill('#lgPass', 'pw-alice'); await P.click('#lgBtn');
    await P.waitForSelector('#app.on', { timeout: 8000 }); await P.waitForTimeout(900);
    check('S19 before the conversation list arrives a loading spinner is visible, and the "no conversations" hint is not', await P.$eval('#dmLoad', n => getComputedStyle(n).display !== 'none' && !!n.querySelector('.spin')) && await P.$eval('#dmHint', n => getComputedStyle(n).display === 'none'));
    check('S19 the spinner is announced politely to screen readers', await P.$eval('#dmLoad', n => n.getAttribute('role') === 'status' && n.getAttribute('aria-live') === 'polite'));
    await P.waitForFunction(() => getComputedStyle(document.querySelector('#dmLoad')).display === 'none', null, { timeout: 8000 });
    check('S19 when it arrives the spinner goes and the conversation row shows', (await P.innerText('#dmList')).includes('Bob'));
  } catch (e) { check('S19 scenario completed', false, e.message.split('\n')[0]); await P.screenshot({ path: SHOTS + '/s19-error.png' }).catch(() => {}); }
  check('S19 no page errors', h.problems.length === 0, h.problems.join(' || '));
  await h.close();
}
{
  const h = await open({ accounts, store: seed() });
  try { await login(h, 'alice', 'pw-alice');
    check('S19 with no conversations at all: spinner gone, hint shown', await h.page.$eval('#dmLoad', n => getComputedStyle(n).display === 'none') && await h.page.$eval('#dmHint', n => getComputedStyle(n).display !== 'none'));
  } catch (e) { check('S19 empty scenario completed', false, e.message.split('\n')[0]); }
  await h.close();
}

// ---------- rules cross-check: everything the pages wrote or read above, against firestore.rules (necessary conditions only, see tools/rules-shape.mjs) ----------
{
  if (process.env.WRITES_OUT) writeFileSync(process.env.WRITES_OUT, JSON.stringify({ writes: allWrites, reads: allReads }));   // inspect: node tools/rules-shape.mjs <file>
  const rep = checkRules(readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), allWrites, allReads);
  console.log(`rules cross-check: ${rep.stats.writes} writes and ${rep.stats.reads} distinct reads checked against ${rep.stats.rulePaths} rule paths; write targets whose rule has no key list: ${rep.unkeyed.join(', ') || 'none'}`);
  check('RULES-SHAPE the page only writes and reads what firestore.rules has a matching, non-denied rule for', rep.problems.length === 0, rep.problems.join(' || '));
  check('RULES-SHAPE the cross-check saw a meaningful number of writes (not an empty log)', rep.stats.writes >= 30, String(rep.stats.writes));
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
