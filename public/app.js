import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
  signInWithEmailAndPassword, onAuthStateChanged, signOut, updatePassword,
  EmailAuthProvider, reauthenticateWithCredential
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, setDoc,
  addDoc, getDocs, updateDoc, deleteDoc, query, where, orderBy, limitToLast, limit,
  onSnapshot, serverTimestamp, deleteField, writeBatch, Timestamp, arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import {
  fingerprintJwk, formatFingerprint, wrapPrivateJwk, unwrapPrivateJwk, importPrivate,
  generateIdentity, deriveDmKeys, encryptDmV2, encryptDmV3, decryptDm,
  sealToOwner, openSealed, parseOwnerSecret, validOwnerPub
} from "./leafio-crypto.js";
import { createDiag, scrubHost, describe as describeCode, readReport, groupReports, FLAG_ORDER } from "./leafio-diag.js";
import {
  FONTS, fontStack, esc, renderRich, cleanFile, safePhoto, cleanEnvelope, cleanQuote, LIMITS,
  isExpired, nextExpiryIn, INCOG_MS, cleanLinks, cleanAvail, availabilityText, cleanPoll, pollIsOpen, tallyVotes, cleanRating, POLL, cleanAvatarDoc, resolveAvatar, cleanUsage, cleanMyUsage, usageState, formatBytes,
  extractRuns as extractRunsFrom
} from "./leafio-safe.js";
import { QUICK, CATEGORIES, addRecent, isReactable } from "./leafio-emoji.js";
import { msgSig, planRender } from "./leafio-safe.js";
import { createIdleMonitor } from "./leafio-idle.js";
import { PRESETS, ALL_VARS, BACKGROUNDS, cleanBg, cleanTheme, effectiveTheme, themeVars } from "./leafio-theme.js";

/* ===================================================================
   FIREBASE CONFIG — paste yours from
   Firebase Console → Project settings → General → Your apps → Web.
   These are NOT secrets. Access is enforced by Auth + Firestore rules.
   =================================================================== */
const firebaseConfig = {
  apiKey: "AIzaSyC9_J46M9vXiG6L2XgYn31ja2D-2lLvF9Y",
  authDomain: "leafio-v2.firebaseapp.com",
  projectId: "leafio-v2",
  storageBucket: "leafio-v2.firebasestorage.app",
  messagingSenderId: "176591320120",
  appId: "1:176591320120:web:e5d73b459cf0664cb9e2cd"
};

const EMAIL_SUFFIX = "@wire.local";  // keep as-is if you already created accounts with the old script
const HEARTBEAT_MS   = 5*60000; // presence ping. Every ping is delivered to every client, so reads grow ~N^2/period: 5 min, not 1 (docs/ROBUSTNESS_TEST_PLAN.md F1)
const ONLINE_WINDOW  = 7*60000; // treat as online if seen within this (heartbeat + slack)
const IDLE_MS        = 10*60*1000; // automatic sign-out after this long without input
const MOODS          = ['😄','😌','😐','😔','😤'];
const MOOD_NAMES     = {'😄':'Happy','😌':'Calm','😐':'Neutral','😔':'Sad','😤':'Frustrated'};
const TYPING_THROTTLE= 4000;
const TYPING_TTL     = 7000;
const TYPING_SKEW    = 10000;   // tolerated clock difference; a typing stamp further in the future is ignored (a hostile member could otherwise pin "is typing…" for hours)
const MSG_WINDOW     = 300;     // messages loaded per room
const AVATAR_PX      = 96;

const app  = initializeApp(firebaseConfig);
// initializeAuth with explicit persistence (not getAuth): getAuth also wires up the popup/redirect resolver,
// which loads apis.google.com and an auth iframe at start-up. Email+password needs neither, and omitting them
// lets the Content-Security-Policy stay tight.
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
const db   = getFirestore(app);

/* ===================== tiny helpers ===================== */
const $  = (s, r=document) => r.querySelector(s);
const editor = $('#editor');   // used at module top level before the COMPOSER section: must be declared first (was a TDZ crash)
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
const el = (tag, cls, txt) => { const n=document.createElement(tag); if(cls)n.className=cls; if(txt!=null)n.textContent=txt; return n; };
const nowMs = () => Date.now();
const tsMs = t => (t && typeof t.toMillis === 'function') ? t.toMillis() : 0;
const sleep = ms => new Promise(r=>setTimeout(r,ms));

function toast(msg, kind='', ms=4200){
  const t = el('div','toast '+kind, msg);
  $('#toasts').appendChild(t);
  setTimeout(()=>{ t.style.transition='opacity .3s'; t.style.opacity='0'; setTimeout(()=>t.remove(),320); }, ms);
}
function fmtTime(ms){
  if(!ms) return '';
  return new Date(ms).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
}
function fmtDay(ms){
  const d=new Date(ms), t=new Date();
  const same=(a,b)=>a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate();
  if(same(d,t)) return 'Today';
  const y=new Date(t.getTime()-864e5);
  if(same(d,y)) return 'Yesterday';
  return d.toLocaleDateString([], {weekday:'short', day:'numeric', month:'short', year: d.getFullYear()===t.getFullYear()?undefined:'numeric'});
}
function fmtLeft(ms){
  if(ms<=0) return 'expired';
  const m=Math.floor(ms/60000), h=Math.floor(m/60), d=Math.floor(h/24);
  if(d>0) return d+'d '+(h%24)+'h left';
  if(h>0) return h+'h '+(m%60)+'m left';
  return Math.max(1,m)+'m left';
}

/* the emoji list lives in leafio-emoji.js (generated; see tools/gen-emoji.mjs) */

/* ===================== IndexedDB (private key at rest) ===================== */
/* The storage name keeps its old spelling ON PURPOSE: this database holds the cached DM key AND the pinned peer keys (trust-on-first-use).
   A new name would silently forget every pin. A copy-over migration is planned (.nocommit/PLAN.md, Tier 3). */
const IDB_NAME='foxie-keys', IDB_STORE='k';
function idbOpen(){
  return new Promise((res,rej)=>{
    let rq;
    try{ rq = indexedDB.open(IDB_NAME,1); }catch(e){ D.err('idb.open', e); return rej(e); }
    rq.onupgradeneeded = () => { try{ rq.result.createObjectStore(IDB_STORE); }catch(e){} };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function idbPut(key,val){
  try{
    const d=await idbOpen();
    await new Promise((res,rej)=>{ const tx=d.transaction(IDB_STORE,'readwrite'); tx.objectStore(IDB_STORE).put(val,key); tx.oncomplete=res; tx.onerror=()=>rej(tx.error); });
    d.close();
  }catch(e){ D.err('idb.put', e); /* non-fatal: we simply re-prompt for the password */ }
}
async function idbGet(key){
  try{
    const d=await idbOpen();
    const v=await new Promise((res,rej)=>{ const tx=d.transaction(IDB_STORE,'readonly'); const r=tx.objectStore(IDB_STORE).get(key); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
    d.close(); return v;
  }catch(e){ D.err('idb.get', e); return undefined; }
}
async function idbDel(key){
  try{
    const d=await idbOpen();
    await new Promise((res)=>{ const tx=d.transaction(IDB_STORE,'readwrite'); tx.objectStore(IDB_STORE).delete(key); tx.oncomplete=res; tx.onerror=res; });
    d.close();
  }catch(e){ D.err('idb.del', e);}
}

/* ===================== E2EE (DMs only) =====================
   The primitives live in ./leafio-crypto.js (unit-tested in Node, see tests/
   and docs/PROTOCOL.md). Summary:
   - ECDH P-256 identity per user; the public key is published in users/{uid}.
   - The private key is wrapped under the account password (PBKDF2 -> AES-GCM)
     and stored in userSecrets/{uid}, readable only by its owner.
   - The unwrapped key is cached on this device as a NON-EXTRACTABLE CryptoKey.
   - New DMs use envelope v2 (HKDF key, AAD = thread|message|sender).
     v1 messages stay readable.
   - Peer keys are pinned on first use (TOFU); a change blocks sending until
     the user reviews the new fingerprint.
   ========================================================== */
const SUBTLE = (globalThis.crypto && globalThis.crypto.subtle) ? globalThis.crypto.subtle : null;

/* Diagnostics (v1.7.0, see leafio-diag.js): D.err('<site>', error) gives the problem a stable code. Reports are sealed to the owner's key and
   never stored on this device. Before sign-in the codes are shown on the login screen instead (nothing can be written without an account). */
const probe = f => { try{ return !!f(); }catch(_){ return false; } };
const D = createDiag({
  ua: navigator.userAgent, now: ()=>Date.now(), setTimer: (f,ms)=>setTimeout(f,ms), clearTimer: id=>clearTimeout(id),
  flags: ()=>({ idb:probe(()=>window.indexedDB), subtle:!!SUBTLE, ls:probe(()=>localStorage.length>=0), ss:probe(()=>sessionStorage.length>=0),
                cookie:probe(()=>navigator.cookieEnabled), secure:probe(()=>window.isSecureContext), framed:probe(()=>window.self!==window.top) }),
  seal: sealToOwner,
  send: env => addDoc(collection(db,'diag'), { ...env, v:1, at:serverTimestamp() }),
  onChange: ()=>paintDiagCodes()
});
function paintDiagCodes(){
  const n=document.getElementById('lgCodes'); if(!n) return;
  const c=D.pending; n.hidden=!c.length;
  n.textContent = c.length ? 'If this keeps happening, tell the owner: '+c.join(', ') : '';
}
window.addEventListener('error', ev=>{
  if(/ResizeObserver/.test(String(ev.message||''))) return;
  D.err('sys.error', ev.error, { h: ev.filename ? scrubHost(ev.filename) : null });
});
window.addEventListener('unhandledrejection', ev=>D.err('sys.rejection', ev.reason));
document.addEventListener('securitypolicyviolation', ev=>D.err('sys.csp', null, { d: ev.effectiveDirective || ev.violatedDirective || null, h: scrubHost(ev.blockedURI) }));
const MIN_PASSWORD = 12;

/* ===================== app state ===================== */
const S = {
  uid:null, me:null, sessionPassword:null,
  priv:null, secret:null, shared:new Map(), keyAlerts:new Map(), renderTok:0,
  rxE:new Map(), rxD:new Map(), legacyRx:new Map(),
  presence:new Map(), stars:new Set(), replyTo:null, invisible:false, stateLoaded:false,
  editing:null, sheetOpener:null, pollVotes:new Map(), pollSubs:new Map(), revSeen:new Map(), isMod:false, isOwner:false, everyonePins:[], myPrivate:{links:[],avail:null}, themeGlobal:null,
  profiles:new Map(), avatars:new Map(),
  following:new Set(), followers:new Set(),
  reqIn:[], reqOut:[],
  threads:new Map(), dmLoaded:{threads:false, fw1:false, fw2:false},
  reads:{}, room:{type:'everyone', id:'everyone'},
  unsub:{}, unreadCounts:{}, roomReadMark:0,
  notifs:[], privacyFlags:new Map(), typingTimers:new Map(), lastTypingWrite:0,
  logs:[], msgCache:[], everyoneCache:[], booted:false
};
function logLocal(kind, detail){
  S.logs.unshift({kind, detail, at:nowMs()});
  if(S.logs.length>200) S.logs.pop();
}

/* ===================== AUTH ===================== */

$('#loginForm').addEventListener('submit', async e=>{
  e.preventDefault();
  const note=$('#lgNote'); note.className='note err'; note.textContent='';
  const btn=$('#lgBtn'); btn.disabled=true;
  const handle=$('#lgUser').value.trim().toLowerCase();
  const pass=$('#lgPass').value;
  try{
    // handle -> login email (handles are changeable; the login email is not)
    let loginEmail = handle + EMAIL_SUFFIX;
    try{
      const hs = await getDoc(doc(db,'usernames',handle));
      if(hs.exists() && hs.data().loginEmail) loginEmail = hs.data().loginEmail;
    }catch(_){ D.err('login.lookup', _); /* fall back to direct suffix */ }
    S.sessionPassword = pass;
    await signInWithEmailAndPassword(auth, loginEmail, pass);
    $('#lgPass').value='';
  }catch(err){
    S.sessionPassword=null;
    const dcode = D.err('login.fail', err);
    const blocked = err && err.code==='auth/network-request-failed';
    note.textContent = (err && err.code==='auth/too-many-requests')
      ? 'Too many attempts. Wait a few minutes and try again.'
      : blocked ? 'Could not reach the sign-in service. Check your connection, or whether an extension, VPN or DNS filter blocks Google domains.'
      : 'That handle and password combination was not accepted.';
    note.textContent += ' ('+dcode+')';
  }finally{ btn.disabled=false; }
});

$('#btnLogout').addEventListener('click', async ()=>{
  if(!confirm('Log out of Leafio on this device?\n\nThe cached decryption key is removed from this device; you will enter your password again next time.')) return;
  await performLogout();
});

/* One path for every sign-out (button and idle timer): go offline, forget the cached key, drop derived keys. */
async function performLogout(){
  try{ D.wipe(); }catch(_){}                      // reports waiting in memory are dropped on sign-out
  try{ await setPresence('offline'); }catch(_){}
  try{ await idbDel('priv:'+S.uid); }catch(_){}
  S.priv=null; S.shared.clear(); try{ _decCache.clear(); }catch(_){}
  try{ await signOut(auth); }catch(_){ D.err('session.signout', _);}
  location.reload();
}
function startIdleGuard(){
  const mon=createIdleMonitor({
    idleMs:IDLE_MS, warnMs:30000,
    onWarn:(on,secs)=>{ if(on) toast('Signing you out in '+secs+' s because you have been inactive. Move the mouse or press a key to stay.','warn',30000); },
    onTimeout:()=>{ toast('Signed out after 10 minutes of inactivity.','warn',4000); performLogout(); }
  });
  for(const ev of ['pointerdown','pointermove','keydown','wheel','touchstart','focus']) window.addEventListener(ev, ()=>mon.touch(), {passive:true});
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) mon.tick(); });
  setInterval(()=>mon.tick(), 5000);
}

onAuthStateChanged(auth, async user=>{
  if(!user){ D.wipe(); $('#login').style.display='flex'; $('#app').classList.remove('on'); S.isOwner=false; paintRating(); paintDiagCodes(); return; }
  // Only accounts the admin enabled carry the `member` claim. Unless "Enable create (sign-up)" is switched off in
  // Firebase Auth, ANYONE can register a user with the public API key; such an account must see and do nothing.
  // (The rules enforce the same claim; this is the friendly version of that refusal.)
  let tr = await user.getIdTokenResult().catch(D.p('session.claims',null));
  if(!tr || tr.claims.member!==true) tr = await user.getIdTokenResult(true).catch(D.p('session.claims',null));   // claim may have been added after this token was issued
  if(!tr || tr.claims.member!==true){
    S.sessionPassword = null;
    await signOut(auth).catch(D.p('session.signout'));
    const n=$('#lgNote'); n.className='note err'; n.textContent='This account is not enabled for Leafio. ('+D.err('session.claims', null, {cause:'LF-AUTH-004'})+')';
    $('#login').style.display='flex'; $('#app').classList.remove('on');
    return;
  }
  S.isMod = tr.claims.mod===true;                 // moderators are set by the admin script (claim `mod`)
  S.isOwner = tr.claims.owner===true;             // the owner account (claim `owner`, set by the admin script) may read the diagnostic reports
  D.setSignedIn(true);
  getDoc(doc(db,'config','diagKey')).then(sn=>{ if(sn.exists() && validOwnerPub(sn.data())) D.setKey(sn.data()); }).catch(D.p('prf.stats'));
  S.uid = user.uid;
  $('#login').style.display='none';
  $('#app').classList.add('on');
  if(!S.booted){ S.booted=true; await boot(); }
});

/* ===================== BOOT ===================== */
async function boot(){
  runEnvironmentPrivacyChecks();

  // my profile doc (created by the admin script)
  const meRef = doc(db,'users',S.uid);
  let meSnap = await getDoc(meRef);
  if(!meSnap.exists()){
    toast('Your profile record is missing. Ask the owner to re-run the admin script.','bad',9000);
    return;
  }
  S.me = { uid:S.uid, ...meSnap.data() };

  // establish / restore the E2EE identity
  await ensureIdentity(meRef);
  await loadMyPrivate();
  S.sessionPassword = null;          // never keep the password in memory longer than needed

  paintMe();
  watchProfiles();
  watchFollows();
  watchRequests();
  watchThreads();
  watchEveryone();
  watchReactionsEveryone();
  watchEveryoneDoc();
  watchTheme();
  watchNotifications();
  watchUserState();
  watchPresence();
  startPresence();
  startIdleGuard();
  buildFontPickers();
  buildEmojiPicker();
  openRoom({type:'everyone', id:'everyone'});
  scanProfilePrivacy();
}

async function loadSecret(meRef){
  // The wrapped key lives in userSecrets/{uid} (owner-only). Accounts created before
  // this change still carry it on users/{uid}, where every member could read it:
  // move it on first sign-in.
  let wrapped=null;
  try{
    const sn=await getDoc(doc(db,'userSecrets',S.uid));
    if(sn.exists() && sn.data().wrapped) wrapped=sn.data().wrapped;
  }catch(e){ D.err('key.secretRead', e); console.warn('userSecrets read', e.code); }
  if(!wrapped && S.me.wrappedPrivateKey){
    wrapped=S.me.wrappedPrivateKey;
    try{
      const b=writeBatch(db);
      b.set(doc(db,'userSecrets',S.uid), {wrapped, updatedAt:serverTimestamp()});
      b.update(meRef, {wrappedPrivateKey:deleteField()});
      await b.commit();
      delete S.me.wrappedPrivateKey;
      logLocal('crypto','Moved your wrapped key to a private record');
    }catch(e){ D.err('key.migrate', e); console.warn('key migration', e.code); }
  }
  S.secret=wrapped;
  return wrapped;
}

async function createIdentity(meRef, password){
  const id = await generateIdentity(password, S.uid);
  const b=writeBatch(db);
  b.set(doc(db,'userSecrets',S.uid), {wrapped:id.wrapped, updatedAt:serverTimestamp()});
  b.update(meRef, {publicKey:id.pubJwk, keyCreatedAt:serverTimestamp()});
  await b.commit();
  S.me.publicKey=id.pubJwk; S.secret=id.wrapped; S.priv=id.priv;
  S.shared.clear(); _decCache.clear();
  await idbPut('priv:'+S.uid, id.priv);
  logLocal('crypto','Generated a new encryption identity');
}

/* old v1 wrap blobs are re-wrapped as v2 (uid-bound) the first time the password is at hand */
async function upgradeWrapIfNeeded(jwk, password){
  if(S.secret && (S.secret.v||1)>=2) return;
  try{
    const w=await wrapPrivateJwk(jwk, password, S.uid);
    await setDoc(doc(db,'userSecrets',S.uid), {wrapped:w, updatedAt:serverTimestamp()});
    S.secret=w;
    logLocal('crypto','Upgraded your key wrapping to v2');
  }catch(e){ D.err('key.wrapUpgrade', e); console.warn('wrap upgrade', e.code||e.message); }
}

async function ensureIdentity(meRef){
  if(!SUBTLE){
    flagPrivacy('no-subtle','high','Encryption unavailable',
      'This browser did not expose Web Crypto, which almost always means the page is being served over plain HTTP instead of HTTPS. Direct messages cannot be encrypted here.');
    return;
  }
  const wrapped = await loadSecret(meRef);
  // 1. cached non-extractable key from earlier in this login on this device
  const cached = await idbGet('priv:'+S.uid);
  if(cached){ S.priv = cached; return; }
  // 2. nothing published yet -> create an identity (needs the password we just used)
  if(!S.me.publicKey && !wrapped){
    if(!S.sessionPassword){ promptUnlock('Set up encryption','setup'); return; }
    await createIdentity(meRef, S.sessionPassword);
    return;
  }
  // 2b. a public key exists but the wrapped copy is gone: only a reset can fix it
  if(!wrapped){
    flagPrivacy('nosecret','high','Your key backup is missing',
      'A public key is published for your account but the encrypted private key is not. Reset your encryption key in Settings → Security (old DMs will be unreadable).');
    return;
  }
  // 3. identity exists -> unwrap with the password
  if(S.sessionPassword){
    try{
      const jwk = await unwrapPrivateJwk(wrapped, S.sessionPassword, S.uid);
      S.priv = await importPrivate(jwk);
      await idbPut('priv:'+S.uid, S.priv);
      await upgradeWrapIfNeeded(jwk, S.sessionPassword);
      return;
    }catch(e){ D.err('key.identity', e); /* fall through to prompt */ }
  }
  promptUnlock('Unlock your messages','unlock');
}

/* mode: 'unlock' (open the existing key) | 'setup' (first key) | 'reset' (replace the key; old DMs are lost) */
function promptUnlock(title, mode='unlock'){
  const intro = mode==='reset'
    ? '<p class="help warn">This replaces your encryption key. Messages encrypted to the old key can never be read again, and everyone you talk to will see a “key changed” warning. Enter your account password to continue.</p>'
    : mode==='setup'
    ? '<p class="help">Your direct messages are encrypted with a key that only your password can open. Enter your account password once to create it.</p>'
    : '<p class="help">Your direct messages are encrypted with a key that only your password can open. This device does not have that key cached, so enter your password once to unlock them.</p>';
  openSheet(title, intro+`
    <div class="field" style="margin-top:14px">
      <label>Password</label>
      <input class="inp" type="password" id="ulPass" autocomplete="current-password" />
    </div>
    <div class="note err" id="ulNote"></div>
  `, [
    {label:'Skip for now', cls:'btn-ghost', act:close=>{ close(); toast('DMs will stay locked until you unlock them from Settings.','warn',6000); }},
    {label: mode==='reset'?'Reset key':mode==='setup'?'Create key':'Unlock', cls: mode==='reset'?'btn-danger':'btn-primary', keep:true, act:async (close, host, btn)=>{
      const p = $('#ulPass', host).value; const n=$('#ulNote', host);
      btn.disabled=true; n.className='note'; n.textContent='Working…';
      try{
        if(mode==='unlock'){
          const jwk = await unwrapPrivateJwk(S.secret, p, S.uid);
          S.priv = await importPrivate(jwk);
          await idbPut('priv:'+S.uid, S.priv);
          await upgradeWrapIfNeeded(jwk, p);
        }else{
          // setup / reset: prove it is the account password first, so the key can never be locked under a typo
          await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, p));
          await createIdentity(doc(db,'users',S.uid), p);
        }
        n.className='note ok'; n.textContent = mode==='unlock' ? 'Unlocked.' : 'Done.';
        S.shared.clear(); _decCache.clear();
        setTimeout(()=>{ close(); renderChatbar(); if(S.room.type==='dm') openRoom(S.room); }, 500);
      }catch(e){
        n.className='note err';
        n.textContent = mode==='unlock' ? 'Wrong password — the key would not open.'
                      : (e.code==='auth/wrong-password'||e.code==='auth/invalid-credential') ? 'That is not your account password.'
                      : 'Could not finish: '+(e.code||e.message);
      }finally{ btn.disabled=false; }
    }}
  ]);
}

/* ===================== PROFILES + PRESENCE ===================== */
function watchProfiles(){
  S.unsub.profiles = onSnapshot(collection(db,'users'), snap=>{
    const keyChanged=[];
    snap.forEach(d=>{
      const p = { uid:d.id, ...d.data() };
      const old = S.profiles.get(d.id);
      if(old && old.publicKey && p.publicKey && (old.publicKey.x!==p.publicKey.x || old.publicKey.y!==p.publicKey.y)) keyChanged.push(d.id);
      S.profiles.set(d.id, p);
      if(d.id===S.uid){ S.me = {...S.me, ...p}; paintMe(); applyTheme(); }
    });
    // a peer's published key changed while we hold a derived key for them: drop it and re-check the pin
    for(const u of keyChanged){
      S.shared.delete(u); _decCache.clear();
      if(S.room.type==='dm' && S.room.otherUid===u)
        prepareSharedKey(u).then(()=>{ renderChatbar(); renderMessages(S.msgCache); });
    }
    renderDmList(); renderChatbar(); refreshOpenProfile();
  }, err=>toast('Profile sync error: '+err.code,'bad'));
}
const prof = uid => S.profiles.get(uid) || {uid, username:'unknown', displayName:null};
const shownName = uid => { const p=prof(uid); return (p.displayName && p.displayName.trim()) ? p.displayName : ('@'+(p.username||'unknown')); };
const isOnline = uid => { const pr=S.presence.get(uid); return !!(pr && pr.mode==='available' && (nowMs() - tsMs(pr.at)) < ONLINE_WINDOW); };
function presenceText(uid){
  const pr=S.presence.get(uid);
  if(isOnline(uid)) return '🟢 Online now';
  return '⚫ Offline'+(pr && pr.at ? ' · last seen '+fmtDay(tsMs(pr.at))+' '+fmtTime(tsMs(pr.at)) : '');
}

/* Avatars: one document per member (avatars/{uid}), read when an avatar is first drawn and kept for the session, so the
   `users` stream every client holds no longer carries pictures. Until a member has such a document the old users.photo
   is shown (resolveAvatar), so nothing changes for anyone before the migration has run. */
const _avBusy = new Map();
function loadAvatar(uid, force=false){
  if(!uid) return Promise.resolve();
  if(_avBusy.has(uid)) return _avBusy.get(uid);
  if(S.avatars.has(uid) && !force) return Promise.resolve();          // a failed read is remembered too: no retry loop on every redraw
  const p=getDoc(doc(db,'avatars',uid))
    .then(s=>{ S.avatars.set(uid, cleanAvatarDoc(s.exists() ? s.data() : null)); })
    .catch(e=>{ D.err('prf.avatar', e); if(!S.avatars.has(uid)) S.avatars.set(uid, {photo:null, photo2:null, has:false, failed:true}); })
    .finally(()=>{
      _avBusy.delete(uid); repaintAvatars(uid);
      if(uid===S.uid){ try{ scanProfilePrivacy(); }catch(_){} }
    });
  _avBusy.set(uid,p); return p;
}
const initialOf = uid => (shownName(uid).replace(/^@/,'')[0]||'?').toUpperCase();
/* Draws the pictures into an avatar node and keeps its presence dot. The second picture is shown only at the large sizes,
   and only behind a main picture (without one it would sit under a bare letter). */
function fillAvatar(n, letter, a, big){
  const dot=n.querySelector(':scope > .dot');
  [...n.childNodes].forEach(c=>{ if(c!==dot) c.remove(); });
  const two = !!(big && a.photo && a.photo2);
  n.classList.toggle('has2', two);
  if(two){ const b=el('div','av2'); const i=el('img'); i.src=a.photo2; i.alt=''; b.appendChild(i); n.appendChild(b); }
  if(a.photo){ const i=el('img'); i.src=a.photo; i.alt=''; n.appendChild(i); }
  else n.appendChild(document.createTextNode(letter));
  if(dot) n.appendChild(dot);
}
function repaintAvatars(uid){
  const a=resolveAvatar(S.avatars.get(uid), prof(uid).photo), L=initialOf(uid);
  [...document.querySelectorAll('.av[data-uid]')].filter(n=>n.dataset.uid===uid).forEach(n=>{
    if(n.dataset.lock) return;                                         // a picture being chosen in Settings is not overwritten
    fillAvatar(n, L, a, n.classList.contains('lg')||n.classList.contains('xl'));
  });
}
function avatarNode(uid, size=''){
  const n = el('div','av '+size); n.dataset.uid = uid;
  const big = size==='lg'||size==='xl', had = S.avatars.has(uid);
  n.appendChild(el('div','dot'+(isOnline(uid)?' on':'')));
  fillAvatar(n, initialOf(uid), resolveAvatar(S.avatars.get(uid), prof(uid).photo), big);
  // nodes are built before they are attached, so repaintAvatars() (which searches the document) can miss this one: it refreshes itself
  if(!had) loadAvatar(uid).then(()=>{ if(!n.dataset.lock) fillAvatar(n, initialOf(uid), resolveAvatar(S.avatars.get(uid), prof(uid).photo), big); });
  return n;
}
function nameNode(uid, tag='span'){
  const p = prof(uid);
  const n = el(tag,'who', shownName(uid));
  n.style.fontFamily = fontStack(p.nameFont||'Inter');
  n.style.color = p.nameColor || 'var(--text)';
  n.addEventListener('click', e=>{ e.stopPropagation(); openProfile(uid); });
  return n;
}
function paintMe(){
  const fresh=avatarNode(S.uid); fresh.id='meAv';
  $('#meAv').replaceWith(fresh);
  $('#meName').textContent = shownName(S.uid);
  $('#meName').style.fontFamily = fontStack(S.me.nameFont||'Inter');
  $('#meName').style.color = S.me.nameColor||'var(--text)';
  $('#meHandle').textContent = '@'+(S.me.username||'');
}
/* Presence lives in its own document (presence/{uid}), not on the profile, so a heartbeat no longer re-sends
   the whole profile (with its avatar) to every client. */
async function setPresence(mode){
  try{ await setDoc(doc(db,'presence',S.uid), {mode, at:serverTimestamp()}); }catch(_){ D.err('prs.write', _);}
}
let _prT=null;
function watchPresence(){
  S.unsub.presence = onSnapshot(collection(db,'presence'), snap=>{
    const m=new Map();
    snap.forEach(d=>{ const x=d.data(); if(x && (x.mode==='available'||x.mode==='offline')) m.set(d.id,x); });
    S.presence=m;
    clearTimeout(_prT);
    _prT=setTimeout(()=>{ renderDmList(); renderChatbar(); refreshOpenProfile(); paintMe(); }, 250);
  }, ()=>{});
}
function startPresence(){
  // "Appear offline" stops the heartbeat entirely, so last-seen does not betray activity
  const ping = ()=>{ if(document.hidden || S.invisible || !S.stateLoaded) return; setPresence('available'); };
  setInterval(ping, HEARTBEAT_MS);
  setInterval(()=>{ renderDmList(); renderChatbar(); }, 20000);     // let the dots age without a new snapshot
  window.addEventListener('beforeunload', ()=>{ try{ setPresence('offline'); }catch(_){} });
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) ping(); });
}

/* ===================== FOLLOWS + REQUESTS ===================== */
function watchFollows(){
  S.unsub.fw1 = onSnapshot(query(collection(db,'follows'), where('from','==',S.uid)), snap=>{
    S.following = new Set(snap.docs.map(d=>d.data().to)); S.dmLoaded.fw1=true;
    renderDmList(); refreshOpenProfile();
  }, ()=>{ S.dmLoaded.fw1=true; renderDmList(); });
  S.unsub.fw2 = onSnapshot(query(collection(db,'follows'), where('to','==',S.uid)), snap=>{
    S.followers = new Set(snap.docs.map(d=>d.data().from)); S.dmLoaded.fw2=true;
    renderDmList(); refreshOpenProfile();
  }, ()=>{ S.dmLoaded.fw2=true; renderDmList(); });
}
const isMutual = uid => S.following.has(uid) && S.followers.has(uid);

function watchRequests(){
  S.unsub.rq1 = onSnapshot(query(collection(db,'followRequests'), where('to','==',S.uid)), snap=>{
    S.reqIn = snap.docs.map(d=>({id:d.id, ...d.data()}));
    const b=$('#bReq'); b.style.display = S.reqIn.length?'grid':'none'; b.textContent=S.reqIn.length;
    refreshOpenProfile();
  });
  S.unsub.rq2 = onSnapshot(query(collection(db,'followRequests'), where('from','==',S.uid)), snap=>{
    S.reqOut = snap.docs.map(d=>({id:d.id, ...d.data()}));
    refreshOpenProfile();
  });
}
async function sendFollowRequest(uid){
  if(uid===S.uid) return;
  await setDoc(doc(db,'followRequests', S.uid+'_'+uid), {from:S.uid, to:uid, createdAt:serverTimestamp()});
  await pushNotif(uid,'follow-request');
  toast('Request sent.','good');
  logLocal('social','Follow request sent to @'+prof(uid).username);
}
async function cancelFollowRequest(uid){
  await deleteDoc(doc(db,'followRequests', S.uid+'_'+uid));
  toast('Request withdrawn.');
}
async function acceptFollowRequest(fromUid){
  await setDoc(doc(db,'follows', fromUid+'_'+S.uid), {from:fromUid, to:S.uid, createdAt:serverTimestamp()});
  await deleteDoc(doc(db,'followRequests', fromUid+'_'+S.uid));
  await pushNotif(fromUid,'follow-accepted');
  toast('Accepted.','good');
  logLocal('social','Accepted follow request from @'+prof(fromUid).username);
}
async function declineFollowRequest(fromUid){
  await deleteDoc(doc(db,'followRequests', fromUid+'_'+S.uid));
  toast('Declined.');
}
async function unfollow(uid){
  await deleteDoc(doc(db,'follows', S.uid+'_'+uid));
  toast('Unfollowed.');
  logLocal('social','Unfollowed @'+prof(uid).username);
}

/* ===================== THREADS / UNREAD ===================== */
const threadIdFor = uid => [S.uid, uid].sort().join('_');

function watchThreads(){
  S.unsub.threads = onSnapshot(
    query(collection(db,'dms'), where('participants','array-contains',S.uid)),
    snap=>{
      S.threads.clear();
      snap.forEach(d=>S.threads.set(d.id, {id:d.id, ...d.data()}));
      S.dmLoaded.threads=true;
      renderDmList(); repaintPins(); paintIncognito();
    },
    err=>{ S.dmLoaded.threads=true; renderDmList(); if(err.code!=='permission-denied') toast('Thread sync: '+err.code,'bad'); }
  );
}
function watchEveryone(){
  S.unsub.everyone = onSnapshot(
    query(collection(db,'rooms','everyone','messages'), orderBy('createdAt','asc'), limitToLast(MSG_WINDOW)),
    async snap=>{
      const rows=[]; snap.forEach(d=>rows.push({id:d.id, ...d.data()}));
      S.everyoneCache=rows;
      if(S.room.type==='everyone'){ await renderMessages(rows); markRead('everyone'); }
      paintEveryonePill();
    }, err=>{ if(err.code) console.warn('everyone listener', err.code); });
}
function watchUserState(){
  S.unsub.state = onSnapshot(doc(db,'userState',S.uid), sn=>{
    const d = sn.exists() ? sn.data() : {};
    S.reads = (d.reads && typeof d.reads==='object') ? d.reads : {};
    S.stars = new Set(Array.isArray(d.stars) ? d.stars.filter(x=>typeof x==='string') : []);
    D.setEnabled(d.diagOff!==true);               // reports are on unless this account switched them off; nothing is sent before this is known
    const inv = d.invisible===true;
    if(!S.stateLoaded || inv!==S.invisible){ S.stateLoaded=true; S.invisible=inv; setPresence(inv?'offline':'available'); }
    renderDmList(); paintEveryonePill(); repaintStars();
  });
}
let _lastMark={};
async function markRead(roomId){
  // throttled: a naive call-per-snapshot burns the daily write quota fast
  const t=nowMs();
  if(_lastMark[roomId] && t-_lastMark[roomId] < 8000) return;
  _lastMark[roomId]=t;
  try{ await setDoc(doc(db,'userState',S.uid), {reads:{[roomId]:Timestamp.fromMillis(t)}}, {merge:true}); }
  catch(e){ D.err('msg.markRead', e); /* non-fatal */ }
}
const readMs = roomId => tsMs(S.reads[roomId]);

function unreadForThread(t){
  const other = t.participants.find(u=>u!==S.uid);
  const last = tsMs(t.lastMessageAt);
  if(!last) return false;
  if(t.lastSender===S.uid) return false;
  return last > readMs(t.id);
}
function paintEveryonePill(){
  const mark = readMs('everyone');
  const n = S.everyoneCache.filter(m=>m.uid!==S.uid && tsMs(m.createdAt)>mark).length;
  const pill=$('#pillEveryone');
  pill.style.display = n>0 ? 'grid' : 'none';
  pill.textContent = n>99?'99+':n;
  $('#rowEveryone').classList.toggle('unread', n>0 && S.room.id!=='everyone');
}

/* ===================== SIDEBAR ===================== */
function renderDmList(){
  const host=$('#dmList'); if(!host) return;
  const items=[];
  const seen=new Set();
  for(const t of S.threads.values()){
    const other=t.participants.find(u=>u!==S.uid);
    if(!other) continue;
    seen.add(other);
    items.push({uid:other, last:tsMs(t.lastMessageAt), unread:unreadForThread(t), tid:t.id});
  }
  // mutuals with no thread yet
  for(const uid of S.following){
    if(S.followers.has(uid) && !seen.has(uid)) items.push({uid, last:0, unread:false, tid:threadIdFor(uid)});
  }
  // 10: unread first, then most recent
  items.sort((a,b)=> (b.unread-a.unread) || (b.last-a.last) || shownName(a.uid).localeCompare(shownName(b.uid)));

  host.innerHTML='';
  for(const it of items){
    const r=el('div','row'+(it.unread?' unread':'')+(S.room.type==='dm'&&S.room.otherUid===it.uid?' active':''));
    r.appendChild(avatarNode(it.uid));
    const lab=el('div','label', shownName(it.uid));
    const p=prof(it.uid);
    lab.style.fontFamily=fontStack(p.nameFont||'Inter');
    if(p.nameColor) lab.style.color=p.nameColor;
    r.appendChild(lab);
    if(it.unread) r.appendChild(el('div','pill','●'));
    r.addEventListener('click', ()=>openRoom({type:'dm', id:it.tid, otherUid:it.uid}));
    host.appendChild(r);
  }
  // until the three lists the rows are built from have all arrived, say so: an empty list must not look like lost conversations
  const loading = !(S.dmLoaded.threads && S.dmLoaded.fw1 && S.dmLoaded.fw2);
  $('#dmLoad').style.display = loading ? 'flex' : 'none';
  $('#dmHint').style.display = (!loading && !items.length) ? 'block' : 'none';
}

$('#rowEveryone').addEventListener('click', ()=>openRoom({type:'everyone', id:'everyone'}));
$('#sideToggle').addEventListener('click', ()=>$('#side').classList.toggle('open'));
$('#btnFind').addEventListener('click', openDirectory);

/* ===================== ROOMS ===================== */
async function openRoom(room){
  S.room=room;
  cancelEdit();
  clearReply();
  $('#side').classList.remove('open');
  S.roomReadMark = readMs(room.id);
  _decCache.clear();
  stopPolls();
  $('#btnPoll').style.display = room.type==='everyone' ? '' : 'none';
  if(S.unsub.msgs){ S.unsub.msgs(); S.unsub.msgs=null; }
  if(S.unsub.typing){ S.unsub.typing(); S.unsub.typing=null; }
  if(S.unsub.rxD){ S.unsub.rxD(); S.unsub.rxD=null; }
  S.rxD = new Map();
  renderChatbar(); renderDmList(); repaintPins();
  $('#msgs').innerHTML='<div class="stub">Loading…</div>';

  if(room.type==='dm'){
    const other=room.otherUid;
    if(!isMutual(other)){
      $('#msgs').innerHTML='<div class="stub">You and '+esc(shownName(other))+' are not mutual follows yet.<br><br>Direct messages only open once you follow each other.</div>';
      $('#editor').setAttribute('contenteditable','false'); $('#send').disabled=true;
      return;
    }
    // create the thread document only if it does not exist yet (this used to write on every open)
    if(!S.threads.has(room.id)){
      try{ await setDoc(doc(db,'dms',room.id), {participants:[S.uid,other].sort()}, {merge:true}); }
      catch(e){ /* may already exist */ }
    }
    await prepareSharedKey(other);
    if(S.room.id!==room.id) return;          // user switched rooms while the key was being prepared
    renderChatbar();
  }
  $('#editor').setAttribute('contenteditable','true'); $('#send').disabled=false;

  if(room.type==='everyone'){
    // served by the always-on listener below, so opening the channel
    // costs no extra reads and the unread count stays live while away
    await renderMessages(S.everyoneCache, room);
    markRead('everyone');
  }else{
    watchReactionsDm(room.id);
    S.unsub.msgs = onSnapshot(
      query(collection(db,'dms',room.id,'messages'), orderBy('createdAt','asc'), limitToLast(MSG_WINDOW)),
      async snap=>{
        const rows=[]; snap.forEach(d=>rows.push({id:d.id, ...d.data()}));
        S.msgCache=rows;
        await renderMessages(rows, room);
        markRead(room.id);
      }, err=>{
        $('#msgs').innerHTML='<div class="stub">Could not load messages.<br>'+esc(err.code||'')+'</div>';
      });
  }
  watchTyping(room.id);
}

/* ---------- peer key: derive + pin (trust on first use) ---------- */
const pinKey = other => 'pin:'+S.uid+':'+other;

async function prepareSharedKey(other){
  if(!SUBTLE || !S.priv) return null;
  if(S.shared.has(other)) return S.shared.get(other);
  const p=prof(other);
  if(!p.publicKey){
    flagPrivacy('nokey-'+other,'med','Peer has no encryption key',
      shownName(other)+' has not published an encryption key yet, so messages to them cannot be end-to-end encrypted. Ask them to sign in once.');
    return null;
  }
  let fp;
  try{ fp = await fingerprintJwk(p.publicKey); }
  catch(e){
    D.err('key.peer', e);
    flagPrivacy('badkey-'+other,'high','Invalid encryption key from '+shownName(other),
      'The key published for this person is not a valid P-256 public key. Nothing will be sent to them.');
    return null;
  }
  const pin = await idbGet(pinKey(other));
  if(pin && pin.fp!==fp){
    const first=!S.keyAlerts.has(other);
    S.keyAlerts.set(other,{oldFp:pin.fp, newFp:fp});
    flagPrivacy('keychg-'+other+'-'+fp.slice(0,8),'high','Encryption key changed for '+shownName(other),
      'The key they publish is different from the one this device first saw. This happens if they reset their key — or if someone is intercepting. Sending is blocked until you review it (tap the lock above the chat).');
    if(first && S.room.type==='dm' && S.room.otherUid===other) openSafety(other);
    return null;
  }
  try{
    const keys = await deriveDmKeys(p.publicKey, S.priv, [S.uid,other].sort().join('_'), S.uid, other);
    keys.fp = fp;
    if(!pin){
      await idbPut(pinKey(other), {fp, at:nowMs()});
      logLocal('crypto','Pinned the encryption key of '+shownName(other)+' ('+formatFingerprint(fp).slice(0,9)+')');
    }
    S.shared.set(other, keys); S.keyAlerts.delete(other);
    return keys;
  }catch(e){ return null; }
}

/* safety numbers / key-change review */
async function openSafety(other){
  const p=prof(other), alert=S.keyAlerts.get(other);
  let mine='', theirs='';
  try{ if(S.me.publicKey) mine=await fingerprintJwk(S.me.publicKey); if(p.publicKey) theirs=await fingerprintJwk(p.publicKey); }catch(_){ D.err('key.safety', _); }
  const fmt=h=>h?formatFingerprint(h,true):'—';
  const nm=esc(shownName(other));
  const body=openSheet(alert?'⚠ Encryption key changed':'Safety numbers', `
    ${alert?`<p class="help bad">The key ${nm} publishes is different from the one this device first saw. That is normal if they reset their key, and it is exactly what an interception looks like. <b>Sending to them is blocked</b> until you decide.</p>`:''}
    ${alert?`<p class="help bad">If ${nm} (or anyone else) told you their account was lost, do not take their word for it. A stranger can say the same. Trust the new key only after you have checked it is really them in a way that cannot be faked, such as the numbers below read out over a call or in person.</p>`:''}
    <p class="help">Compare these numbers with ${nm} over a different channel (in person, or a call). If they match, nobody is in the middle. This device remembers the key it first saw.</p>
    <div class="grp"><h4>Your key</h4><div class="mono-fp" id="fpMine"></div></div>
    <div class="grp"><h4>${nm} (current)</h4><div class="mono-fp" id="fpTheirs"></div></div>
    ${alert?`<div class="grp"><h4>${nm} (previously trusted)</h4><div class="mono-fp" id="fpOld"></div></div>`:''}`,
    alert ? [
      {label:'Keep blocked', cls:'btn-ghost', act:c=>c()},
      {label:'I verified — trust the new key', cls:'btn-danger', act:async c=>{
        await idbPut(pinKey(other), {fp:alert.newFp, at:nowMs()});
        S.keyAlerts.delete(other); S.shared.delete(other); _decCache.clear();
        logLocal('crypto','Trusted a new key for '+shownName(other));
        c(); if(S.room.type==='dm' && S.room.otherUid===other) openRoom(S.room);
      }}
    ] : []);
  $('#fpMine',body).textContent=fmt(mine);
  $('#fpTheirs',body).textContent=fmt(theirs);
  if(alert) $('#fpOld',body).textContent=fmt(alert.oldFp);
}
$('#lockChip').addEventListener('click', ()=>{ if(S.room.type==='dm') openSafety(S.room.otherUid); });

const isIncognito = id => !!(S.threads.get(id) && S.threads.get(id).incognito===true);
function paintIncognito(){
  const on = S.room.type==='dm' && isIncognito(S.room.id);
  const b=$('#btnIncog'), bar=$('#incogBar'); if(!b||!bar) return;
  b.style.display = S.room.type==='dm' ? '' : 'none';
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', on?'true':'false'); b.textContent = on ? '🕶 Incognito: on' : '🕶 Incognito';
  bar.hidden = !on;
}
async function toggleIncognito(){
  if(S.room.type!=='dm') return;
  const room=S.room, on=!isIncognito(room.id);
  if(!confirm(on
    ? 'Turn on incognito for this conversation?\n\nNew messages disappear for both of you one hour after they are sent. It applies to both of you, and either of you can turn it off.\n\nIt cannot stop screenshots or copies, and the encrypted leftovers stay in the database until the owner clears them.'
    : 'Turn off incognito? New messages will stay. Messages already sent still disappear on their own schedule.')) return;
  try{ await setDoc(doc(db,'dms',room.id), {participants:[S.uid,room.otherUid].sort(), incognito:on}, {merge:true}); }
  catch(e){ D.err('msg.incognito', e); toast('Could not change incognito: '+(e.code||e.message),'bad'); }
}
function renderChatbar(){
  const r=S.room;
  paintIncognito();
  const host=$('#chatAv');
  if(r.type==='everyone'){
    const h=el('div','hash','#'); h.id='chatAv'; host.replaceWith(h);
    $('#chat-title').textContent='everyone';
    $('#chat-title').style.fontFamily='Inter'; $('#chat-title').style.color='var(--text)';
    $('#chat-sub').textContent='Open channel · everyone signed in can read this';
    const c=$('#lockChip'); c.className='lock-chip open'; c.textContent='⚠ Not encrypted';
  }else{
    const a=avatarNode(r.otherUid); a.id='chatAv'; host.replaceWith(a);
    const p=prof(r.otherUid);
    $('#chat-title').textContent=shownName(r.otherUid);
    $('#chat-title').style.fontFamily=fontStack(p.nameFont||'Inter');
    $('#chat-title').style.color=p.nameColor||'var(--text)';
    const st = p.status ? ' · '+p.status : '';
    $('#chat-sub').textContent=(isOnline(r.otherUid)?'Online':'Offline')+st;
    const c=$('#lockChip'), k=S.shared.get(r.otherUid);
    if(S.keyAlerts.has(r.otherUid)){ c.className='lock-chip open'; c.textContent='⚠ Key changed — tap to review'; }
    else if(k){ c.className='lock-chip'; c.textContent='🔒 End-to-end encrypted · '+formatFingerprint(k.fp).slice(0,9); }
    else { c.className='lock-chip open'; c.textContent='⚠ Encryption unavailable'; }
  }
}
$('#chatIdent').addEventListener('click', ()=>{
  if(S.room.type==='dm') openProfile(S.room.otherUid); else openChannelInfo();
});

/* ===================== themes =====================
   A theme is a preset id plus an optional accent, validated by leafio-theme.js and applied as CSS custom properties.
   The owner's `forced` theme (config/theme, set with create-user.js) wins; otherwise your own choice. */
function applyTheme(){
  const eff=effectiveTheme(S.themeGlobal, S.me && S.me.theme);
  const root=document.documentElement;
  for(const k of ALL_VARS) root.style.removeProperty(k);
  for(const [k,v] of Object.entries(themeVars(eff))) root.style.setProperty(k,v);
  const bg=cleanBg(S.themeGlobal);                                     // the owner's thread background: an id from a fixed list
  if(bg) root.style.setProperty('--thread-bg', BACKGROUNDS[bg].css); else root.style.removeProperty('--thread-bg');
}
function watchTheme(){
  S.unsub.theme = onSnapshot(doc(db,'config','theme'), sn=>{ S.themeGlobal = sn.exists() ? sn.data() : null; applyTheme(); }, ()=>{});
}

/* ===================== private profile =====================
   profilePrivate/{uid} can be read only by its owner and by people who follow each other with them; the database enforces
   that. A "mutuals only" field on the profile document could never be enforced: every member can read that document. */
const localDay = () => new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
async function loadMyPrivate(){
  try{
    const sn=await getDoc(doc(db,'profilePrivate',S.uid));
    if(sn.exists()){ const d=sn.data(); S.myPrivate={links:cleanLinks(d.links), avail:cleanAvail(d.avail)}; }
  }catch(e){ D.err('prf.private', e); console.warn('profilePrivate', e.code); }
  // links an older version stored as "mutuals only" on the world-readable profile move to the private record now
  const legacy=(S.me.gameLinks||[]).filter(l=>l && l.visibility==='mutuals');
  if(legacy.length){
    const merged=cleanLinks([...S.myPrivate.links, ...legacy]);
    const keep=(S.me.gameLinks||[]).filter(l=>l && l.visibility==='everyone');
    try{
      const b=writeBatch(db);
      b.set(doc(db,'profilePrivate',S.uid), {links:merged, avail:S.myPrivate.avail, updatedAt:serverTimestamp()});
      b.update(doc(db,'users',S.uid), {gameLinks:keep});
      await b.commit();
      S.myPrivate.links=merged; S.me.gameLinks=keep;
      logLocal('privacy','Moved your mutuals-only game links to a record only mutual followers can read');
    }catch(e){ D.err('prf.links', e); console.warn('links migration', e.code); }
  }
}
function allMyLinks(){
  const pub=(S.me.gameLinks||[]).filter(l=>l && typeof l==='object').map(l=>({game:String(l.game||''), handle:String(l.handle||''), visibility:l.visibility==='everyone'?'everyone':'mutuals'}));
  const priv=(S.myPrivate.links||[]).map(l=>({...l, visibility:'mutuals'}));
  const seen=new Set();
  return [...pub,...priv].filter(l=>{ const k=(l.game+'|'+l.handle).toLowerCase(); if(!l.game||!l.handle||seen.has(k)) return false; seen.add(k); return true; });
}
async function fillPrivateSection(uid, body){
  let d=null;
  if(uid===S.uid) d=S.myPrivate;
  else if(isMutual(uid)){ try{ const sn=await getDoc(doc(db,'profilePrivate',uid)); d=sn.exists()?sn.data():null; }catch(_){ d=null; } }
  if(!d || S.openProfileUid!==uid) return;
  const links=cleanLinks(d.links), avail=availabilityText(d.avail, nowMs(), -new Date().getTimezoneOffset());
  if(!links.length && !avail) return;
  const sec=el('div','prof-sec');
  sec.appendChild(el('h5',null, uid===S.uid ? 'Only mutual followers see this' : 'Shared with you as a mutual follower'));
  if(avail) sec.appendChild(el('div','prof-bio','🕒 Available today '+avail+' (your time)'));
  for(const l of links) sec.appendChild(el('div','prof-bio', l.game+': '+l.handle));
  const wrap=$('.prof-top',body); (wrap && wrap.parentElement ? wrap.parentElement : body).appendChild(sec);
}

/* ===================== stars (private) ===================== */
const starKey = (roomId, mid) => roomId+'|'+mid;
async function toggleStar(roomId, mid){
  const k=starKey(roomId,mid), has=S.stars.has(k);
  if(!has && S.stars.size>=200){ toast('You can star up to 200 messages. Remove some first.','warn',5000); return; }
  try{ await setDoc(doc(db,'userState',S.uid), {stars: has?arrayRemove(k):arrayUnion(k)}, {merge:true}); }
  catch(e){ D.err('msg.star', e); toast('Could not update stars: '+(e.code||e.message),'bad'); }
}
function repaintStars(){
  $$('#msgs .m').forEach(w=>{
    const on=S.stars.has(starKey(S.room.id, w.dataset.id));
    w.classList.toggle('starred', on);
    const b=w.querySelector('.m-actions .star'); if(b) b.textContent=on?'★':'☆';
  });
}
/* a list of messages by id (stars, pins): loads each one, decrypts DMs, skips deleted, offers Jump and one action */
async function showMessageList(title, ids, opt={}){
  const room=S.room;
  const body=openSheet(title,'<div id="mlList"><p class="help">Loading…</p></div>'+(opt.footer?`<p class="help">${esc(opt.footer)}</p>`:''));
  const host=$('#mlList',body);
  const col = room.type==='everyone' ? ['rooms','everyone','messages'] : ['dms',room.id,'messages'];
  const snaps = await Promise.all(ids.map(id=>getDoc(doc(db,...col,id)).catch(D.p('msg.list',null))));
  host.innerHTML='';
  let n=0;
  for(let i=0;i<ids.length;i++){
    const sn=snaps[i]; if(!sn || !sn.exists()) continue;
    const m={id:sn.id, ...sn.data()}; if(m.deleted || isExpired(m, nowMs())) continue;
    let html;
    if(m.ct){ const env=await decryptRow2(m, room); html = env ? renderRich(env.b, env.r) : '<i>🔒 can’t read this message</i>'; }
    else html = renderRich(m.text, m.rich);
    const row=el('div','starrow');
    const head=el('div','sh'); head.append(el('b',null,shownName(m.uid)), el('span','when',' · '+fmtDay(tsMs(m.createdAt))+' '+fmtTime(tsMs(m.createdAt))));
    const txt=el('div','st'); txt.innerHTML=html;                      // renderRich output is escaped/validated
    const jump=el('button','btn btn-ghost mini','Jump'); jump.style.marginRight='6px';
    jump.addEventListener('click',()=>{
      const node=$$('#msgs .m').find(x=>x.dataset.id===m.id);
      if(!node){ toast('That message is older than the loaded history.','warn',4000); return; }
      closeSheet(); node.scrollIntoView({block:'center'}); node.classList.add('flash'); setTimeout(()=>node.classList.remove('flash'),1200);
    });
    row.append(head, txt, jump);
    if(opt.actionLabel){ const act=el('button','btn btn-ghost mini',opt.actionLabel); act.addEventListener('click',()=>{ opt.onAction(m.id); row.remove(); }); row.appendChild(act); }
    host.appendChild(row); n++;
  }
  if(!n) host.appendChild(el('p','help',opt.emptyText||'Nothing here.'));
}
async function openStarred(){
  const room=S.room;
  const ids=[...S.stars].filter(k=>k.startsWith(room.id+'|')).slice(-50).reverse().map(k=>k.slice(room.id.length+1));
  await showMessageList('Starred messages', ids, {actionLabel:'Unstar', onAction:id=>toggleStar(room.id,id),
    emptyText:'Nothing starred in this conversation yet. Hover a message and press ☆.', footer:'Only you can see your stars. Deleted messages drop out of this list.'});
}

/* ===================== pins =====================
   DMs: either participant pins (max 5), stored on the thread document: message ids only, no content.
   #everyone: moderators only (claim `mod`, set with create-user.js), max 10, stored on rooms/everyone. */
const currentPins = () => S.room.type==='everyone' ? S.everyonePins : (((S.threads.get(S.room.id)||{}).pins)||[]).filter(x=>typeof x==='string');
const canPin = () => S.room.type==='dm' || S.isMod;
function watchEveryoneDoc(){
  S.unsub.everyoneDoc = onSnapshot(doc(db,'rooms','everyone'), sn=>{
    S.everyonePins = (sn.exists() && Array.isArray(sn.data().pins)) ? sn.data().pins.filter(x=>typeof x==='string') : [];
    repaintPins();
  }, ()=>{});
}
async function togglePin(mid){
  if(!canPin()){ toast('Only moderators can pin in #everyone.','warn',4000); return; }
  const pins=currentPins(), has=pins.includes(mid), cap=S.room.type==='everyone'?10:5;
  if(!has && pins.length>=cap){ toast('You can pin up to '+cap+' messages here. Unpin one first.','warn',5000); return; }
  const upd={pins: has?arrayRemove(mid):arrayUnion(mid)};
  try{
    if(S.room.type==='everyone') await setDoc(doc(db,'rooms','everyone'), upd, {merge:true});
    else await updateDoc(doc(db,'dms',S.room.id), upd);
  }catch(e){ D.err('msg.pin', e); toast('Could not change pins: '+(e.code||e.message),'bad'); }
}
function repaintPins(){
  const pins=currentPins(), bar=$('#pinbar');
  bar.style.display = pins.length ? 'flex' : 'none';
  $('#btnPins').textContent='📌 '+pins.length+' pinned';
  $$('#msgs .m').forEach(w=>{
    const on=pins.includes(w.dataset.id); w.classList.toggle('pinned', on);
    const b=w.querySelector('.m-actions .pin'); if(b) b.textContent=on?'📍':'📌';
  });
}
async function openPinned(){
  await showMessageList('Pinned messages', currentPins().slice().reverse(),
    {actionLabel: canPin()?'Unpin':null, onAction:id=>togglePin(id), emptyText:'Nothing is pinned.'});
}
$('#btnPins').addEventListener('click', openPinned);
$('#btnIncog').addEventListener('click', toggleIncognito);
$('#btnStars').addEventListener('click', openStarred);

/* ===================== reply ===================== */
/* A reply stores only the id and author of the quoted message; the preview is looked up when rendering,
   so deleting the original really removes its text from every reply. In DMs the reference is inside the ciphertext. */
async function previewOf(m, room){
  if(m.deleted) return '';
  let t='';
  if(m.ct){ const env=await decryptRow2(m, room); t = env ? env.b : ''; }
  else t = typeof m.text==='string' ? m.text : '';
  t=t.replace(/\s+/g,' ').trim();
  return t.length>110 ? t.slice(0,110)+'…' : t;
}
async function setReply(m){
  if(m.deleted || !m.uid) return;
  S.replyTo={id:m.id, uid:m.uid};
  const bar=$('#replybar'); bar.style.display='flex';
  $('.rb-text',bar).textContent='Replying to '+shownName(m.uid);
  const p=await previewOf(m, S.room);
  if(S.replyTo && S.replyTo.id===m.id) $('.rb-text',bar).textContent='Replying to '+shownName(m.uid)+(p?': '+p:'');
  editor.focus();
}
function clearReply(){ S.replyTo=null; const b=$('#replybar'); if(b) b.style.display='none'; }
$('#replyX').addEventListener('click', ()=>{ if(S.editing) cancelEdit(); else clearReply(); });
async function quoteNode(q, room){
  const rows = room.type==='everyone' ? S.everyoneCache : S.msgCache;
  const orig = rows.find(r=>r.id===q.id);
  const box=el('div','quote');
  box.appendChild(el('span','qn','↩ '+shownName(q.uid)));
  const t = (orig && !orig.deleted && !isExpired(orig, nowMs())) ? await previewOf(orig, room) : '';
  box.appendChild(el('span','qt', t || ((orig && (orig.deleted || isExpired(orig, nowMs()))) ? 'message deleted' : 'earlier message')));
  box.addEventListener('click', ()=>{
    const n=$$('#msgs .m').find(x=>x.dataset.id===q.id);
    if(n){ n.scrollIntoView({block:'center'}); n.classList.add('flash'); setTimeout(()=>n.classList.remove('flash'),1200); }
  });
  return box;
}

/* ===================== edit own message =====================
   A DM edit is re-encrypted as envelope v3: same key as v2, and the revision number is part of the authenticated data.
   The database only accepts rev = old + 1, so an operator cannot swap an older ciphertext in as the newer revision;
   this page also warns if it is shown an older revision than one it has already seen this session. */
function noteRev(m){
  const r=Number.isInteger(m.rev)?m.rev:0, seen=S.revSeen.get(m.id)||0;
  if(r<seen) return true;
  S.revSeen.set(m.id,r); return false;
}
function showBar(text){ const bar=$('#replybar'); bar.style.display='flex'; $('.rb-text',bar).textContent=text; }
async function startEdit(m){
  if(m.deleted || m.uid!==S.uid) return;
  const room=S.room;
  let text='', env=null;
  if(m.ct){ env=await decryptRow2(m, room); if(!env){ toast('This message cannot be read, so it cannot be edited.','bad'); return; } text=env.b; }
  else text = typeof m.text==='string' ? m.text : '';
  clearReply(); clearPendingFile();
  S.editing={id:m.id, rev:Number.isInteger(m.rev)?m.rev:0, roomId:room.id, env};
  editor.textContent=text;                                   // plain text: earlier formatting is dropped on edit
  showBar('Editing your message — press Esc to cancel');
  editor.focus();
  const r=document.createRange(); r.selectNodeContents(editor); r.collapse(false);
  const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  syncFmtState();
}
function cancelEdit(){
  if(!S.editing) return;
  S.editing=null; editor.innerHTML='';
  if(!S.replyTo) $('#replybar').style.display='none';
  syncFmtState();
}
async function submitEdit(body, rich){
  const ed=S.editing, room=S.room;
  if(!ed || ed.roomId!==room.id){ cancelEdit(); return; }
  if(!body.trim()){ toast('A message cannot be empty. Delete it instead.','bad',4000); return; }
  if(pendingFile){ toast('Attachments cannot be added while editing.','bad',4000); return; }
  $('#send').disabled=true;
  try{
    const rev=ed.rev+1;
    if(room.type==='dm'){
      const keys=S.shared.get(room.otherUid) || await prepareSharedKey(room.otherUid);
      if(!keys){ toast('Cannot encrypt for this person right now — edit not saved.','bad',6000); return; }
      const env={b:body, r:rich, f:ed.env?ed.env.f:null};
      if(ed.env && ed.env.q) env.q=ed.env.q;
      const packed=await encryptDmV3(keys, JSON.stringify(env), {threadId:room.id, msgId:ed.id, senderUid:S.uid, rev});
      await updateDoc(doc(db,'dms',room.id,'messages',ed.id), {ct:packed.ct, iv:packed.iv, v:3, rev, editedAt:serverTimestamp()});
    }else{
      await updateDoc(doc(db,'rooms','everyone','messages',ed.id), {text:body, rich:rich?rich:deleteField(), rev, editedAt:serverTimestamp()});
    }
    S.revSeen.set(ed.id, rev);
    S.editing=null; editor.innerHTML=''; if(!S.replyTo) $('#replybar').style.display='none'; syncFmtState();
    logLocal('message','Edited a message');
  }catch(e){ D.err('msg.edit', e); toast('Edit failed: '+(e.code||e.message),'bad',6000); }
  finally{ $('#send').disabled=false; }
}
editor.addEventListener('keydown', e=>{ if(e.key==='Escape' && S.editing){ e.preventDefault(); cancelEdit(); } });

/* ===================== MESSAGES ===================== */
const _decCache = new Map();

/* returns the plaintext string, or null when it cannot be (or must not be) read */
async function decryptRow(m, room){
  if(!m.ct) return m.text || '';
  const other=room.otherUid;
  const keys=S.shared.get(other) || await prepareSharedKey(other);
  if(!keys) return null;
  try{
    return await decryptDm(keys, {ct:m.ct, iv:m.iv, v:m.v}, {threadId:room.id, msgId:m.id, senderUid:m.uid, rev:m.rev});
  }catch(e){ D.err('key.decrypt', e); return null; }
}
/* decrypt -> parse -> VALIDATE the {b,r,f} envelope (a peer controls its contents) */
async function decryptRow2(m, room){
  const ck=room.id+':'+m.id+':'+(Number.isInteger(m.rev)?m.rev:0);
  if(_decCache.has(ck)) return _decCache.get(ck);
  const raw = await decryptRow(m, room);
  if(raw===null) return null;
  let env;
  try{ const o=JSON.parse(raw); env = (o && typeof o==='object' && 'b' in o) ? cleanEnvelope(o) : {b:raw, r:null, f:null}; }
  catch(e){ env = {b:raw, r:null, f:null}; }
  _decCache.set(ck, env);
  return env;
}

/* Incremental rendering (v1.7.0): the list used to be rebuilt from scratch on EVERY change (about 0.5 s per incoming message at 300 messages
   on a normal CPU, seconds on a slow phone; measured with tools/perf.mjs). Now, when only the end of the list changed (a new message, an edit or
   delete of one of the last 3, or the 300-message window sliding by a few), only that part is redrawn. Anything else, a different room, a DOM that
   is no longer the one we drew, or identical rows (a caller asking for a refresh), takes the old full path. planRender() decides; see leafio-safe.js. */
async function renderMessages(rows, room=S.room){
  const allRows=rows;
  clearTimeout(S.expTimer); S.expTimer=null;
  const soon=nextExpiryIn(rows, nowMs());          // incognito: draw again the moment the next message expires
  if(soon!==null) S.expTimer=setTimeout(()=>{ if(S.room.id===room.id) renderMessages(room.type==='everyone' ? S.everyoneCache : S.msgCache, room); }, Math.min(soon+300, 2147000000));
  rows=allRows.filter(m=>!m.deleted && !isExpired(m, nowMs()));               // v1.7.1: a deleted message leaves no trace on screen (the database keeps an empty tombstone, which the rules require)
  const tok=++S.renderTok;                       // a newer render or a room switch supersedes this one
  const box=$('#msgs');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  if(!rows.length){
    if(room.id!==S.room.id) return;
    S.rm=null;
    box.innerHTML='<div class="stub">Nothing here yet.<br>Start the conversation.</div>';
    $('#typing').textContent=''; return;
  }
  const sigs=rows.map(msgSig);
  let plan=null, dropNode=null, tailStart=null;
  const rm=S.rm;
  if(rm && rm.roomId===room.id && box.firstChild===rm.first && box.lastChild===rm.last && box.childElementCount===rm.count){
    plan=planRender(rm.sigs, sigs);
    if(plan && plan.drop>0 && box.querySelector('.divider')) plan=null;      // an unread divider might have to move: do it the long way
    if(plan){
      const byId=new Map(); for(const k of box.children) if(k.dataset && k.dataset.id) byId.set(k.dataset.id,k);
      if(plan.drop>0){ dropNode=byId.get(rm.ids[plan.drop]); if(!dropNode) plan=null; }
      if(plan && rm.ids.length-(plan.drop+plan.cut)>0){ tailStart=byId.get(rm.ids[plan.drop+plan.cut]); if(!tailStart) plan=null; }
    }
  }
  const cut=plan?plan.cut:0, head=!!(plan && plan.drop>0);
  const nodes=[], headNodes=[];
  let lastUid=null, lastAt=0, lastDay='', dividerDone=false;
  for(let idx=0; idx<rows.length; idx++){
    const m=rows[idx];
    const at=tsMs(m.createdAt);
    const day=fmtDay(at||nowMs());
    const kept = !!plan && idx<cut && !(head && idx===0);        // not redrawn: only its effect on the grouping state is replayed
    const out = (head && idx===0) ? headNodes : nodes;
    if(day!==lastDay){
      if(!kept){ const d=el('div','daysep'); d.append(el('div','ln'), el('div','tag',day), el('div','ln')); out.push(d); }
      lastDay=day; lastUid=null;
    }
    // 1. per-user unread divider
    if(!dividerDone && S.roomReadMark && at>S.roomReadMark && m.uid!==S.uid){
      if(!kept){ const d=el('div','divider'); d.append(el('div','ln'), el('div','tag','Unread'), el('div','ln r')); out.push(d); }
      dividerDone=true; lastUid=null;
    }
    const grouped = m.uid && m.uid===lastUid && (at-lastAt)<5*60000 && !m.deleted;
    S.legacyRx.set(m.id, m.reactions);
    if(kept){ lastUid=m.deleted?null:m.uid; lastAt=at; continue; }
    let node;
    try{ node = await messageNode(m, grouped, at, room); }
    catch(e){ D.err('msg.render', e); console.warn('could not render a message', m.id, e); node = el('div','stub','⚠ This message could not be displayed.'); }
    if(tok!==S.renderTok || room.id!==S.room.id) return;
    out.push(node);
    lastUid=m.deleted?null:m.uid; lastAt=at;
  }
  if(plan){
    if(head){ let n=box.firstChild; while(n && n!==dropNode){ const nx=n.nextSibling; n.remove(); n=nx; } dropNode.remove(); box.prepend(...headNodes); }
    if(tailStart){ let n=tailStart; while(n.previousElementSibling && /\b(daysep|divider)\b/.test(n.previousElementSibling.className)) n=n.previousElementSibling;
      while(n){ const nx=n.nextSibling; n.remove(); n=nx; } }
    box.append(...nodes);
  }else box.replaceChildren(...nodes);
  S.rm={ roomId:room.id, sigs, ids:rows.map(r=>r.id), first:box.firstChild, last:box.lastChild, count:box.childElementCount };
  if(nearBottom) box.scrollTop=box.scrollHeight;
}

async function messageNode(m, grouped, at, room){
  const wrap=el('div','m'+(grouped?' grouped':'')+(m.deleted?' tomb':''));
  wrap.dataset.id=m.id;
  if(S.stars.has(room.id+'|'+m.id) && !m.deleted) wrap.classList.add('starred');
  if(!m.deleted && currentPins().includes(m.id)) wrap.classList.add('pinned');

  const gutter=el('div','gutter');
  if(m.deleted){ gutter.appendChild(el('div','av sm','🗑')); }
  else if(grouped){ gutter.appendChild(el('div','stamp', fmtTime(at))); }
  else { gutter.appendChild(avatarNode(m.uid)); }
  wrap.appendChild(gutter);

  const content=el('div','content');
  if(!grouped && !m.deleted && m.uid){
    const head=el('div','head');
    head.appendChild(nameNode(m.uid));
    head.appendChild(el('div','when', fmtTime(at)));
    content.appendChild(head);
  }

  const text=el('div','text');
  let file=null, quote=null;
  if(m.deleted){
    text.textContent='🚫 This message was deleted';
  }else if(m.ct){
    const env = await decryptRow2(m, room);      // validated {b, r, f}, or null
    if(env===null){
      text.textContent='🔒 Can’t read this message — your key is locked, their key changed, or it was altered.';
      text.style.color='var(--warn)';
    }else{
      text.innerHTML = renderRich(env.b, env.r);
      file = env.f; quote = env.q;                               // v2: the attachment travels INSIDE the ciphertext
    }
  }else{
    text.innerHTML = renderRich(m.text, m.rich);
    file = cleanFile(m.file); quote = cleanQuote(m.q);                     // #everyone (and v1 DMs, whose link was stored in the clear)
  }
  if(quote && !m.deleted) content.appendChild(await quoteNode(quote, room));
  const poll = (room.type==='everyone' && !m.deleted) ? cleanPoll(m.poll) : null;
  if(!m.deleted && Number.isInteger(m.rev) && m.rev>0){
    const older = noteRev(m);
    const tag=el('span','edited', older ? ' ⚠ older version than one already seen' : ' (edited)');
    if(older) tag.style.color='var(--warn)';
    text.appendChild(tag);
  }else if(!m.deleted){ noteRev(m); }
  content.appendChild(text);
  if(poll) content.appendChild(pollNode(m, poll));

  if(file && !m.deleted) content.appendChild(fileCardNode(file));
  if(!m.deleted) content.appendChild(reactionsNode(m));
  wrap.appendChild(content);

  if(!m.deleted){
    const acts=el('div','m-actions');
    const rb=el('button',null,'😊'); rb.title='React'; rb.setAttribute('aria-label','React');
    rb.addEventListener('click', e=>{ e.stopPropagation(); openEmojiFor(e.currentTarget, emo=>toggleReaction(m, emo)); });
    acts.appendChild(rb);
    const rp=el('button',null,'↩'); rp.title='Reply'; rp.setAttribute('aria-label','Reply');
    rp.addEventListener('click', e=>{ e.stopPropagation(); setReply(m); });
    acts.appendChild(rp);
    const sb=el('button','star', S.stars.has(room.id+'|'+m.id)?'★':'☆'); sb.title='Star (only you see this)'; sb.setAttribute('aria-label','Star (only you see this)'); sb.setAttribute('aria-pressed', S.stars.has(room.id+'|'+m.id)?'true':'false');
    sb.addEventListener('click', e=>{ e.stopPropagation(); toggleStar(room.id, m.id); });
    acts.appendChild(sb);
    if(canPin()){
      const pb=el('button','pin', currentPins().includes(m.id)?'📍':'📌'); pb.title=room.type==='everyone'?'Pin for everyone (moderators)':'Pin for both of you'; pb.setAttribute('aria-label',pb.title);
      pb.addEventListener('click', e=>{ e.stopPropagation(); togglePin(m.id); });
      acts.appendChild(pb);
    }
    if(m.uid===S.uid){
      const eb=el('button',null,'✎'); eb.title='Edit'; eb.setAttribute('aria-label','Edit message');
      eb.addEventListener('click', e=>{ e.stopPropagation(); startEdit(m); });
      acts.appendChild(eb);
      const db_=el('button',null,'🗑'); db_.title='Delete for everyone'; db_.setAttribute('aria-label','Delete for everyone');
      db_.addEventListener('click', e=>{ e.stopPropagation(); deleteMessage(m); });
      acts.appendChild(db_);
    }
    wrap.appendChild(acts);
  }
  return wrap;
}

/* ===================== polls (#everyone) =====================
   A poll is an #everyone message with a `poll` field; each member's vote is one document at
   rooms/everyone/messages/{id}/votes/{uid}. Everything is rendered with textContent, never as HTML. */
function stopPolls(){ for(const u of S.pollSubs.values()) try{ u(); }catch(_){} S.pollSubs.clear(); S.pollVotes.clear(); }
function repaintPoll(mid){ document.querySelectorAll('.poll').forEach(b=>{ if(b.dataset.mid===mid && b._paint) b._paint(); }); }
function ensurePollSub(mid){
  if(S.pollSubs.has(mid)) return;
  S.pollSubs.set(mid, onSnapshot(collection(db,'rooms','everyone','messages',mid,'votes'), snap=>{
    const votes=new Map(); snap.forEach(d=>{ const v=d.data(); if(v && Number.isInteger(v.opt)) votes.set(d.id, v.opt); });
    S.pollVotes.set(mid, votes); repaintPoll(mid);
  }, ()=>{}));
}
function pollNode(m, poll){
  const box=el('div','poll'); box.dataset.mid=m.id; box.setAttribute('role','group'); box.setAttribute('aria-label','Poll');
  box._paint=()=>{
    const t=tallyVotes(poll, S.pollVotes.get(m.id)||new Map(), S.uid), open=pollIsOpen(poll, nowMs());
    box.replaceChildren();
    poll.opts.forEach((label,i)=>{
      const pct=t.total ? Math.round(100*t.counts[i]/t.total) : 0;
      const b=el('button','poll-opt'+(t.mine===i?' on':'')); b.type='button'; b.disabled=!open;
      b.setAttribute('aria-pressed', t.mine===i?'true':'false');
      const bar=el('span','bar'); bar.style.width=pct+'%';
      b.append(bar, el('span','lab',label), el('span','num',t.counts[i]+' · '+pct+'%'));
      b.addEventListener('click', ()=>castVote(m.id, i, t.mine));
      box.appendChild(b);
    });
    const when = !poll.closesAt ? 'open until deleted' : (open ? 'closes '+fmtDay(poll.closesAt)+' '+fmtTime(poll.closesAt) : 'closed');
    box.appendChild(el('div','poll-foot',(t.total===1?'1 vote':t.total+' votes')+' · '+when+(t.mine===null||!open?'':' · tap your choice again to withdraw')));
  };
  box._paint(); ensurePollSub(m.id);
  const left = poll.closesAt ? poll.closesAt-nowMs() : 0;
  if(left>0 && left<2147000000) setTimeout(()=>{ if(box._paint) box._paint(); }, left+250);      // flip to "closed" when the time passes
  return box;
}
async function castVote(mid, opt, mine){
  const ref=doc(db,'rooms','everyone','messages',mid,'votes',S.uid);
  try{ if(mine===opt) await deleteDoc(ref); else await setDoc(ref,{opt, at:serverTimestamp()}); }
  catch(e){ D.err('msg.vote', e); toast('Could not record your vote: '+(e.code||e.message),'bad',5000); }
}
function openPollComposer(){
  if(S.room.type!=='everyone'){ toast('Polls can be created in #everyone.','warn'); return; }
  const rows=Array.from({length:POLL.MAX_OPTS},(_,i)=>`<input class="inp" id="plO${i}" maxlength="${POLL.MAX_OPT}" placeholder="Option ${i+1}${i<POLL.MIN_OPTS?'':' (optional)'}" aria-label="Option ${i+1}" style="margin-top:6px" />`).join('');
  openSheet('📊 New poll', `
    <p class="help">Everyone in #everyone can vote once and can change or withdraw their vote. Votes are visible to members. The question and options cannot be edited afterwards.</p>
    <div class="field"><label for="plQ">Question</label><input class="inp" id="plQ" maxlength="${POLL.MAX_Q}" /></div>
    <div class="field"><label>Options (2–${POLL.MAX_OPTS})</label>${rows}</div>
    <div class="field"><label for="plClose">Closes</label>
      <select class="inp" id="plClose"><option value="0">Never (open until deleted)</option><option value="3600000">In 1 hour</option><option value="86400000">In 1 day</option><option value="259200000">In 3 days</option><option value="604800000">In 7 days</option></select></div>`,
    [{label:'Cancel'},{label:'Create poll',cls:'btn-primary',act:async(close,body,btn)=>{
      const q=$('#plQ',body).value.trim();
      const opts=Array.from({length:POLL.MAX_OPTS},(_,i)=>$('#plO'+i,body).value.trim()).filter(Boolean);
      if(!q){ toast('Write a question.','bad'); return; }
      if(opts.length<POLL.MIN_OPTS){ toast('A poll needs at least '+POLL.MIN_OPTS+' options.','bad'); return; }
      if(new Set(opts.map(o=>o.toLowerCase())).size!==opts.length){ toast('Two options are the same.','bad'); return; }
      const ms=Number($('#plClose',body).value)||0, poll={opts};
      if(ms>0) poll.closesAt=nowMs()+ms;
      btn.disabled=true;
      try{ await addDoc(collection(db,'rooms','everyone','messages'), {uid:S.uid, createdAt:serverTimestamp(), text:q, poll}); close(); logLocal('message','Created a poll in #everyone'); }
      catch(e){ D.err('msg.pollCreate', e); btn.disabled=false; toast('Could not create the poll: '+(e.code||e.message),'bad',6000); }
    }}].map(b=>b.act?b:{...b,act:close=>close()}));
}
$('#btnPoll').addEventListener('click', openPollComposer);

/* ===================== login-screen rating (config/rating: public, written only by the admin script) ===================== */
async function paintRating(){
  const box=$('#lgRating'); if(!box) return;
  try{
    const sn=await getDoc(doc(db,'config','rating')); const r=sn.exists()?cleanRating(sn.data()):null;
    if(!r){ box.hidden=true; return; }
    const full=Math.round(r.value);
    box.replaceChildren(el('span','stars','★'.repeat(full)+'☆'.repeat(5-full)), document.createTextNode(' '+r.value.toFixed(1)+' / 5'
      +(r.count!==null?' · '+r.count+(r.count===1?' rating':' ratings'):'')+(r.label?' · '+r.label:'')));
    box.setAttribute('aria-label','Rating '+r.value.toFixed(1)+' out of 5'); box.hidden=false;
  }catch(_){ D.err('prf.rating', _); box.hidden=true; }
}

/* ===================== reactions (7) =====================
   One document per (message, emoji, user): rooms/everyone/reactions and
   dms/{thread}/reactions. The rules force the document id to end in the
   caller's uid, so nobody can add, remove or forge anybody else's reaction.
   Reactions stored the old way (a map on the message) are shown read-only. */
const rxHex = emo => [...emo].map(c=>c.codePointAt(0).toString(16)).join('-');
const rxMap = () => S.room.type==='everyone' ? S.rxE : S.rxD;
function buildRxMap(snap){
  const rx=new Map();
  snap.forEach(d=>{
    const x=d.data();
    if(typeof x.mid!=='string' || typeof x.emoji!=='string' || typeof x.uid!=='string') return;
    let byEmo=rx.get(x.mid); if(!byEmo){ byEmo=new Map(); rx.set(x.mid,byEmo); }
    let set=byEmo.get(x.emoji); if(!set){ set=new Set(); byEmo.set(x.emoji,set); }
    set.add(x.uid);
  });
  return rx;
}
const rxQuery = base => query(collection(db,...base), orderBy('at','asc'), limitToLast(600));
function watchReactionsEveryone(){
  S.unsub.rxE = onSnapshot(rxQuery(['rooms','everyone','reactions']),
    snap=>{ S.rxE=buildRxMap(snap); if(S.room.type==='everyone') repaintReactions(); }, ()=>{});
}
function watchReactionsDm(threadId){
  S.unsub.rxD = onSnapshot(rxQuery(['dms',threadId,'reactions']),
    snap=>{ S.rxD=buildRxMap(snap); if(S.room.type==='dm' && S.room.id===threadId) repaintReactions(); }, ()=>{});
}
function repaintReactions(){
  $$('#msgs .m').forEach(w=>{
    const old=w.querySelector('.reacts');
    if(old) old.replaceWith(reactionsNode({id:w.dataset.id, reactions:S.legacyRx.get(w.dataset.id)}));
  });
}
function reactionsNode(m){
  const box=el('div','reacts');
  const merged=new Map();                                  // emoji -> Set(uid)
  const legacy=(m.reactions && typeof m.reactions==='object' && !Array.isArray(m.reactions)) ? m.reactions : {};
  for(const [emo,uids] of Object.entries(legacy)){
    if(!Array.isArray(uids)) continue;
    merged.set(emo, new Set(uids.filter(u=>typeof u==='string')));
  }
  const cur=rxMap().get(m.id);
  if(cur) for(const [emo,set] of cur){ const t=merged.get(emo)||new Set(); set.forEach(u=>t.add(u)); merged.set(emo,t); }
  for(const [emo,set] of merged){
    if(!set.size) continue;
    const mine=set.has(S.uid);
    const b=el('button','react'+(mine?' mine':''));
    b.append(document.createTextNode(String(emo).slice(0,16)), el('span','n', String(set.size)));
    b.title=[...set].map(u=>shownName(u)).join(', '); b.setAttribute('aria-label',String(emo).slice(0,16)+' reaction, '+set.size+(set.size===1?' person: ':' people: ')+b.title);
    b.addEventListener('click', ()=>toggleReaction(m, emo));
    box.appendChild(b);
  }
  return box;
}
async function toggleReaction(m, emo){
  const base = S.room.type==='everyone' ? ['rooms','everyone','reactions'] : ['dms',S.room.id,'reactions'];
  const ref = doc(db,...base, m.id+'_'+rxHex(emo)+'_'+S.uid);
  const mine = !!(rxMap().get(m.id) && rxMap().get(m.id).get(emo) && rxMap().get(m.id).get(emo).has(S.uid));
  try{
    if(mine) await deleteDoc(ref);
    else await setDoc(ref, {mid:m.id, emoji:emo, uid:S.uid, at:serverTimestamp()});
  }catch(e){ D.err('msg.react', e); toast('Could not react: '+e.code,'bad'); }
}

/* ===================== delete (2) ===================== */
async function deleteMessage(m){
  if(m.uid!==S.uid){ toast('You can only delete your own messages.','bad'); return; }
  if(!confirm('Delete this message for everyone?\n\nIt will disappear for everyone, and nobody will see that it was you.')) return;
  const base = S.room.type==='everyone' ? ['rooms','everyone','messages'] : ['dms',S.room.id,'messages'];
  try{
    // write-only audit entry (readable by the project owner in the console, by nobody in the app) AND the tombstone,
    // in ONE batch: both are applied or neither is, so a refused tombstone can never leave a log line for a delete that did not happen
    const b=writeBatch(db);
    b.set(doc(collection(db,'deletionLog')), {
      by:S.uid, room:S.room.id, msgId:m.id, at:serverTimestamp()
    });
    b.update(doc(db,...base,m.id), {
      deleted:true, text:deleteField(), ct:deleteField(), iv:deleteField(),
      rich:deleteField(), file:deleteField(), uid:deleteField(), v:deleteField(),
      rev:deleteField(), editedAt:deleteField()
    });
    await b.commit();
    logLocal('message','Deleted a message in '+(S.room.type==='everyone'?'#everyone':'a DM'));
  }catch(e){ D.err('msg.delete', e); toast('Delete failed: '+e.code,'bad'); }
}

/* ===================== typing (18) ===================== */
let _typingData={};
function watchTyping(roomId){
  _typingData={}; paintTyping();
  S.unsub.typing = onSnapshot(collection(db,'typing',roomId,'who'), snap=>{
    const d={}; snap.forEach(x=>{ d[x.id]=x.data().at; });
    _typingData=d;
    paintTyping();
  }, ()=>{});
}
function paintTyping(){
  // must run on a timer too: when someone STOPS typing no new snapshot
  // arrives, so a snapshot-only repaint would leave "is typing…" stuck.
  const live = Object.entries(_typingData)
    .filter(([u,t])=>{ const age=nowMs()-tsMs(t); return u!==S.uid && age>-TYPING_SKEW && age<TYPING_TTL; })
    .map(([u])=>shownName(u));
  const host=$('#typing');
  host.innerHTML='';
  if(live.length){
    const d=el('span','tdots'); d.append(el('i'),el('i'),el('i'));
    host.append(d, document.createTextNode(
      live.length===1 ? live[0]+' is typing…'
      : live.length===2 ? live.join(' and ')+' are typing…'
      : 'Several people are typing…'));
  }
}
setInterval(paintTyping, 2500);   // ONE global timer, not one per room
async function pingTyping(){
  const t=nowMs();
  if(t - S.lastTypingWrite < TYPING_THROTTLE) return;
  S.lastTypingWrite=t;
  try{
    await setDoc(doc(db,'typing',S.room.id,'who',S.uid), {at:Timestamp.fromMillis(t)});
  }catch(_){ D.err('msg.typing', _); }
}

/* ===================== COMPOSER (14) ===================== */
/* `editor` is declared near the top (next to $): listeners on it are attached earlier in the file (edit/Escape handler). */

function buildFontPickers(){
  const sel=$('#fmtFont');
  sel.innerHTML='';
  for(const [name] of FONTS){
    const o=el('option',null,name); o.value=name; o.style.fontFamily=fontStack(name);
    sel.appendChild(o);
  }
}
/* The font / size / colour controls are a <select> and an <input type=color>. Using them moves focus out of the
   editor, and some browsers collapse or drop the selection when that happens, so the styling had nothing to apply to.
   We remember the last non-collapsed selection made inside the editor and restore it before styling. */
let _savedRange=null;
document.addEventListener('selectionchange', ()=>{
  const sel=window.getSelection();
  if(sel && sel.rangeCount && editor.contains(sel.anchorNode) && editor.contains(sel.focusNode)){
    const r=sel.getRangeAt(0);
    if(!r.collapsed) _savedRange=r.cloneRange();
  }
  if(document.activeElement===editor) syncFmtState();
});
function usableRange(){
  const sel=window.getSelection();
  if(sel && sel.rangeCount){ const r=sel.getRangeAt(0); if(!r.collapsed && editor.contains(r.commonAncestorContainer)) return r; }
  if(_savedRange && !_savedRange.collapsed && editor.contains(_savedRange.commonAncestorContainer)) return _savedRange;
  return null;
}
function selectRange(r){ const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(r); _savedRange=r.cloneRange(); }

$$('#fmtbar .fbtn[data-cmd]').forEach(b=>{
  b.addEventListener('mousedown', e=>e.preventDefault());              // keep the selection and focus in the editor
  b.addEventListener('click', ()=>{
    if(document.activeElement!==editor){ editor.focus(); const r=usableRange(); if(r) selectRange(r); }
    document.execCommand(b.dataset.cmd); syncFmtState();
  });
});
$('#fmtFont').addEventListener('change', e=>{
  applyStyleToSelection({fontFamily:fontStack(e.target.value), _font:e.target.value}, true);
});
$('#fmtSize').addEventListener('change', e=>{
  const px={1:'12px',2:'14.5px',3:'19.5px'}[e.target.value];
  applyStyleToSelection({fontSize:px, _size:e.target.value}, true);
});
$('#fmtColor').addEventListener('input', e=>{
  applyStyleToSelection({color:e.target.value, _color:e.target.value}, false);   // do not steal focus from the colour popup
});
$('#fmtClear').addEventListener('click', ()=>{
  const r=usableRange(); if(!r) return;
  editor.focus(); selectRange(r);
  document.execCommand('removeFormat');
  const sel=window.getSelection(), r2=sel.rangeCount?sel.getRangeAt(0):null;
  if(r2 && !r2.collapsed){
    // strip the toolbar's inline font/size/colour spans inside the selection
    const plain=document.createTextNode(r2.cloneContents().textContent);
    r2.deleteContents(); r2.insertNode(plain);
    const r3=document.createRange(); r3.selectNodeContents(plain); selectRange(r3);
  }
  syncFmtState();
});
function applyStyleToSelection(styles, focusEditor){
  const range=usableRange();
  if(!range){ toast('Select some text in the message box first, then pick a style.','warn',2800); return; }
  if(focusEditor) editor.focus();
  // text this toolbar already wrapped: update that span instead of nesting another one inside it
  let span=null;
  const root=range.commonAncestorContainer;
  for(let n=(root.nodeType===1?root:root.parentElement); n && n!==editor; n=n.parentElement){
    if(n.dataset && n.dataset.fmt==='1' && range.toString()===n.textContent){ span=n; break; }
  }
  if(!span){
    span=document.createElement('span'); span.dataset.fmt='1';
    try{ span.appendChild(range.extractContents()); range.insertNode(span); }
    catch(e){ D.err('msg.format', e); return; }                          // a selection spanning odd structure: do nothing
  }
  if(styles.fontFamily){ span.style.fontFamily=styles.fontFamily; span.dataset.font=styles._font; }
  if(styles.fontSize){   span.style.fontSize=styles.fontSize;     span.dataset.size=styles._size; }
  if(styles.color){      span.style.color=styles.color;           span.dataset.color=styles._color; }
  const r=document.createRange(); r.selectNodeContents(span); selectRange(r);   // keep the words selected for the next style
}
function syncFmtState(){
  const q=c=>{ try{ return document.queryCommandState(c); }catch(e){ return false; } };
  $$('#fmtbar .fbtn[data-cmd]').forEach(b=>b.classList.toggle('on', q(b.dataset.cmd)));
}

/* extract flat runs from the contenteditable */
function extractRuns(){ return extractRunsFrom(editor); }

editor.addEventListener('keydown', e=>{
  if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); send(); }
});
editor.addEventListener('input', ()=>{ pingTyping(); });
editor.addEventListener('paste', e=>{
  e.preventDefault();
  const t=(e.clipboardData||window.clipboardData).getData('text/plain');
  document.execCommand('insertText', false, t);
  const found = scanTextPrivacy(t, 'pasted text');
  if(found.length) toast('Privacy check flagged this paste — see the 🛡 panel.','warn',5200);
});
$('#send').addEventListener('click', send);

async function send(){
  let {text, rich} = extractRuns();
  const body=text.replace(/\n+$/,'');
  if(!body.trim() && !pendingFile) return;
  if(body.length>LIMITS.MAX_BODY){ toast('That message is too long (limit '+LIMITS.MAX_BODY+' characters).','bad',5000); return; }
  if(rich && rich.length>LIMITS.MAX_RUNS) rich=null;          // absurd formatting: send it plain rather than fail

  const found = scanTextPrivacy(body, S.room.type==='everyone'?'#everyone':'a direct message');
  if(found.some(f=>f.sev==='high')){
    const ok = confirm('Privacy check\n\nThis message looks like it contains: '
      + found.filter(f=>f.sev==='high').map(f=>f.what).join(', ')
      + '\n\nSend it anyway?');
    if(!ok) return;
  }

  if(S.editing){ await submitEdit(body, rich); return; }
  $('#send').disabled=true;
  const room=S.room;                                           // the room may change while we await
  try{
    if(room.type==='dm'){
      const keys = S.shared.get(room.otherUid) || await prepareSharedKey(room.otherUid);
      if(!keys){
        if(S.keyAlerts.has(room.otherUid)){ toast('Their encryption key changed — review it before sending.','bad',6000); openSafety(room.otherUid); }
        else toast('Cannot encrypt for this person yet — message not sent.','bad',6000);
        return;
      }
      const ref = doc(collection(db,'dms',room.id,'messages'));          // id first: it is part of the authenticated data
      const env = {b:body, r:rich, f:pendingFile||null};
      if(S.replyTo) env.q = {id:S.replyTo.id, uid:S.replyTo.uid};                  // the attachment is INSIDE the ciphertext
      const packed = await encryptDmV2(keys, JSON.stringify(env), {threadId:room.id, msgId:ref.id, senderUid:S.uid});
      const row = {uid:S.uid, createdAt:serverTimestamp(), ct:packed.ct, iv:packed.iv, v:packed.v};
      if(isIncognito(room.id)) row.expireAt = Timestamp.fromMillis(nowMs()+INCOG_MS);   // incognito: the rules require it, the page hides it after an hour
      await setDoc(ref, row);
      await setDoc(doc(db,'dms',room.id), {
        participants:[S.uid,room.otherUid].sort(),
        lastMessageAt:serverTimestamp(), lastSender:S.uid
      }, {merge:true});
    }else{
      const payload = {uid:S.uid, createdAt:serverTimestamp(), text:body};
      if(rich) payload.rich=rich;
      if(pendingFile) payload.file=pendingFile;
      if(S.replyTo) payload.q = {id:S.replyTo.id, uid:S.replyTo.uid};
      await addDoc(collection(db,'rooms','everyone','messages'), payload);
    }
    editor.innerHTML=''; clearPendingFile(); clearReply(); syncFmtState();
    logLocal('message','Sent a message in '+(room.type==='everyone'?'#everyone':'a DM'));
  }catch(e){
    D.err('msg.send', e);
    toast('Send failed: '+(e.code||e.message),'bad',6000);
  }finally{ $('#send').disabled=false; }
}

/* ===================== emoji picker ===================== */
let emojiTarget=null;
const EMOJI_TABS = [{id:'recent',label:'Recently used',icon:'🕘'}, {id:'quick',label:'Quick reactions',icon:'👍'}, ...CATEGORIES.map(c=>({id:c.id,label:c.label,icon:c.icon}))];
let emojiTab='quick', emojiRecent=[];
try{ emojiRecent=(JSON.parse(sessionStorage.getItem('leafio.recentEmoji')||'[]')||[]).filter(isReactable).slice(0,24); }catch(e){}   // this tab only: gone when the tab closes
function emojiListFor(id){ return id==='recent' ? emojiRecent : id==='quick' ? QUICK : (CATEGORIES.find(c=>c.id===id)||{list:[]}).list; }
/* Only the open category is drawn (about 100-180 buttons), and one click listener serves them all: a long list costs nothing on a slow phone. */
function showEmojiTab(id){
  emojiTab=id;
  const host=$('#emoji');
  host.querySelectorAll('.etabs button').forEach(b=>{ const on=b.dataset.tab===id; b.classList.toggle('on',on); b.setAttribute('aria-selected',String(on)); });
  const body=host.querySelector('.ebody'); body.textContent='';
  const list=emojiListFor(id);
  const t=EMOJI_TABS.find(x=>x.id===id); body.appendChild(el('div','eh',t?t.label:''));
  if(!list.length){ body.appendChild(el('div','eh','Nothing here yet: emoji you use show up here.')); body.scrollTop=0; return; }
  const g=el('div','eg'); const frag=document.createDocumentFragment();
  for(const e of list){ const b=el('button',null,e); b.type='button'; frag.appendChild(b); }
  g.appendChild(frag); body.appendChild(g); body.scrollTop=0;
}
function buildEmojiPicker(){
  const host=$('#emoji'); host.innerHTML='';
  const tabs=el('div','etabs'); tabs.setAttribute('role','tablist');
  for(const t of EMOJI_TABS){ const b=el('button',null,t.icon); b.type='button'; b.dataset.tab=t.id; b.setAttribute('role','tab'); b.setAttribute('aria-label',t.label); b.title=t.label; tabs.appendChild(b); }
  const body=el('div','ebody');
  host.append(tabs, body);
  tabs.addEventListener('click', e=>{ const b=e.target.closest('button'); if(b) showEmojiTab(b.dataset.tab); });
  body.addEventListener('click', e=>{
    const b=e.target.closest('.eg button'); if(!b) return;
    const em=b.textContent; if(!isReactable(em)) return;
    emojiRecent=addRecent(emojiRecent,em);
    try{ sessionStorage.setItem('leafio.recentEmoji', JSON.stringify(emojiRecent)); }catch(x){}
    const cb=emojiTarget; closeEmoji(); if(cb) cb(em);
  });
  showEmojiTab(emojiTab);
}
function openEmojiFor(anchor, cb){
  emojiTarget=cb;
  showEmojiTab(emojiRecent.length ? 'recent' : (emojiTab==='recent' ? 'quick' : emojiTab));
  const host=$('#emoji'); host.classList.add('on');
  const r=anchor.getBoundingClientRect();
  const w=294, h=Math.min(262, window.innerHeight-40);
  let left=Math.min(Math.max(8, r.left-w+r.width), window.innerWidth-w-8);
  let top=r.top-h-8; if(top<8) top=Math.min(r.bottom+8, window.innerHeight-h-8);
  host.style.left=left+'px'; host.style.top=top+'px';
}
function closeEmoji(){ $('#emoji').classList.remove('on'); emojiTarget=null; }
$('#btnEmoji').addEventListener('click', e=>{
  e.stopPropagation();
  openEmojiFor(e.currentTarget, emo=>{ editor.focus(); document.execCommand('insertText', false, emo); });
});
document.addEventListener('click', e=>{
  if(!$('#emoji').contains(e.target)) closeEmoji();
});

/* ===================== WORMHOLE FILE FLOW (5) ===================== */
let pendingFile=null;
function clearPendingFile(){ pendingFile=null; $('#btnFile').classList.remove('on'); }

$('#btnFile').addEventListener('click', openWormholeFlow);

function openWormholeFlow(){
  openSheet('Send a file', `
    <div class="grp">
      <p class="help" style="font-size:12.5px;line-height:1.65">
        Leafio never stores your file. Files go through
        <b>Wormhole</b> (wormhole.app), which encrypts them in your browser before upload
        and expires the link automatically. Leafio only carries the link.
      </p>
    </div>
    <div class="grp">
      <h4>Step 1 — upload</h4>
      <button class="btn btn-ghost" id="whOpen" style="width:100%">Open Wormhole in a new tab ↗</button>
      <p class="help">Drag your file in there, wait for the link, then press <b>Copy link</b>.</p>
    </div>
    <div class="grp">
      <h4>Step 2 — paste the link back</h4>
      <input class="inp" id="whUrl" placeholder="https://wormhole.app/…" spellcheck="false" />
      <p class="help" id="whErr"></p>
    </div>
    <div class="grp">
      <h4>Step 3 — describe it</h4>
      <div class="two">
        <div><label>File name</label><input class="inp" id="whName" placeholder="holiday-photos.zip" /></div>
        <div><label>Size (optional)</label><input class="inp" id="whSize" placeholder="240 MB" /></div>
      </div>
      <div class="two" style="margin-top:10px">
        <div><label>Expires in</label>
          <select class="inp" id="whExp">
            <option value="1">1 hour</option>
            <option value="24" selected>24 hours</option>
            <option value="72">3 days</option>
            <option value="168">7 days</option>
          </select>
        </div>
        <div><label>Download limit</label>
          <select class="inp" id="whUses">
            <option value="1">1 download</option>
            <option value="3">3 downloads</option>
            <option value="10">10 downloads</option>
            <option value="0" selected>No limit set</option>
          </select>
        </div>
      </div>
      <p class="help warn">Leafio cannot read Wormhole's servers, so this countdown reflects what <b>you</b> select here. If Wormhole expires the file sooner, the link simply stops working.</p>
    </div>
  `, [
    {label:'Cancel', cls:'btn-ghost', act:c=>c()},
    {label:'Attach to message', cls:'btn-primary', keep:true, act:(close, host)=>{
      const url=$('#whUrl',host).value.trim();
      const errEl=$('#whErr',host);
      let u;
      try{ u=new URL(url); }catch(e){ errEl.className='help bad'; errEl.textContent='That is not a valid URL.'; return; }
      if(u.protocol!=='https:'){ errEl.className='help bad'; errEl.textContent='Only https links are accepted.'; return; }
      if(!/(^|\.)wormhole\.app$/i.test(u.hostname)){
        errEl.className='help bad';
        errEl.textContent='That is not a wormhole.app link. Leafio only carries Wormhole links, so files stay end-to-end encrypted.';
        return;
      }
      const hours=+$('#whExp',host).value;
      pendingFile={
        url:u.toString(),
        name:$('#whName',host).value.trim()||'file',
        size:$('#whSize',host).value.trim()||'',
        expiresAt:nowMs()+hours*3600000,
        uses:+$('#whUses',host).value
      };
      $('#btnFile').classList.add('on');
      close();
      toast('File link attached — write a note and hit Send.','good');
    }}
  ]);
  $('#whOpen').addEventListener('click', ()=>window.open('https://wormhole.app/','_blank','noopener,noreferrer'));
}

function fileCardNode(f){
  const card=el('div','filecard');
  if(f.invalid){
    const top=el('div','fc-top');
    top.appendChild(el('div','fc-ic','⚠'));
    const t=el('div'); t.style.minWidth='0';
    t.appendChild(el('div','fc-n','Attachment blocked'));
    t.appendChild(el('div','fc-s','It does not point to a Wormhole https link, so Leafio will not link it.'));
    top.appendChild(t); card.appendChild(top);
    return card;
  }
  const top=el('div','fc-top');
  top.appendChild(el('div','fc-ic','📦'));
  const t=el('div'); t.style.minWidth='0';
  t.appendChild(el('div','fc-n', f.name||'file'));
  t.appendChild(el('div','fc-s', (f.size? f.size+' · ':'')+'via Wormhole · encrypted by Wormhole'));
  top.appendChild(t); card.appendChild(top);

  const meta=el('div','fc-meta');
  const left=(f.expiresAt||0)-nowMs();
  const alive=left>0;
  const c1=el('span','chip '+(alive?(left<3600000?'warn':'live'):'dead'), alive?('⏳ '+fmtLeft(left)):'⏳ likely expired');
  meta.appendChild(c1);
  meta.appendChild(el('span','chip', f.uses? ('⬇ '+f.uses+' download'+(f.uses>1?'s':'')+' allowed') : '⬇ no limit set'));
  meta.appendChild(el('span','chip', alive?'◉ probably still there':'◌ probably gone'));
  card.appendChild(meta);

  const a=el('a','fc-go', alive? 'Open in Wormhole ↗' : 'Try the link anyway ↗');
  a.href=f.url; a.target='_blank'; a.rel='noopener noreferrer';       // f.url was validated by cleanFile()
  card.appendChild(a);
  return card;
}

/* ===================== PRIVACY ENGINE (9) =====================
   Every finding lands in the 🛡 Privacy centre — a different place
   from Settings, from Notifications and from the Activity log.
   ============================================================= */
const PRIV_RULES = [
  { id:'card', sev:'high', what:'a payment card number',
    test:t=>{ const m=t.match(/\b(?:\d[ -]*?){13,19}\b/g)||[];
      return m.some(s=>{ const d=s.replace(/\D/g,''); if(d.length<13||d.length>19) return false; return luhn(d); }); },
    msg:'A number in this text passes the Luhn checksum used by payment cards.' },
  { id:'pk', sev:'high', what:'a private key block',
    test:t=>/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t),
    msg:'This looks like a cryptographic private key. Anyone who reads it can impersonate you.' },
  { id:'token', sev:'high', what:'an API key or access token',
    test:t=>/\b(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_\-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.)/.test(t),
    msg:'This matches the shape of an API key, bearer token or JWT.' },
  { id:'pwd', sev:'high', what:'a password being typed out',
    test:t=>/\b(?:password|passwd|pwd|passphrase|pin)\s*(?:is|=|:)\s*\S{4,}/i.test(t),
    msg:'Sharing a password in chat means it lives in the database permanently.' },
  { id:'gov', sev:'high', what:'a government ID number',
    test:t=>/\b\d{3}-\d{2}-\d{4}\b/.test(t) || /\b\d{4}\s?\d{4}\s?\d{4}\b/.test(t) || /\b[A-Z]{5}\d{4}[A-Z]\b/.test(t),
    msg:'This resembles a national ID, SSN, Aadhaar or PAN-style identifier.' },
  { id:'email', sev:'med', what:'an email address',
    test:t=>/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t),
    msg:'Email addresses are durable identifiers that link this account to your real identity.' },
  { id:'phone', sev:'med', what:'a phone number',
    test:t=>/(?:\+\d{1,3}[\s-]?)?(?:\(\d{2,4}\)[\s-]?)?\d{3,5}[\s-]?\d{3,5}[\s-]?\d{0,5}/.test(t) && (t.replace(/\D/g,'').length>=9),
    msg:'Phone numbers are reversible to a real identity in most countries.' },
  { id:'geo', sev:'med', what:'precise coordinates',
    test:t=>/-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/.test(t),
    msg:'These look like GPS coordinates accurate to a few metres.' },
  { id:'addr', sev:'med', what:'a street address',
    test:t=>/\b\d{1,5}\s+[A-Za-z][A-Za-z.\- ]{2,30}\s+(street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|nagar|marg|colony)\b/i.test(t),
    msg:'This looks like a postal address.' },
  { id:'track', sev:'low', what:'a link carrying tracking parameters',
    test:t=>/[?&](utm_[a-z]+|fbclid|gclid|mc_eid|igshid|si)=/i.test(t),
    msg:'The link contains campaign or click identifiers that tell the destination who sent you.' },
  { id:'short', sev:'med', what:'a shortened link',
    test:t=>/https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|ow\.ly|buff\.ly|rb\.gy|cutt\.ly)\//i.test(t),
    msg:'A shortener hides the real destination and logs everyone who clicks.' },
  { id:'ip', sev:'med', what:'an IP address',
    test:t=>/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/.test(t) && !/\b(?:0\.0\.0\.0|127\.0\.0\.1|255\.255\.255\.\d+)\b/.test(t),
    msg:'A public IP address can reveal an approximate location and an internet provider.' },
  { id:'invite', sev:'low', what:'an invite or join link',
    test:t=>/https?:\/\/(?:discord\.gg|t\.me|chat\.whatsapp\.com|signal\.group)\//i.test(t),
    msg:'Invite links let anyone who sees them join, including people you did not intend.' },
  { id:'realname', sev:'low', what:'wording that reveals a full legal name',
    test:t=>/\b(?:my (?:full|real|legal) name is|i am legally|born as)\b/i.test(t),
    msg:'This ties your handle to a legal identity permanently.' },
  { id:'dob', sev:'med', what:'a date of birth',
    test:t=>/\b(?:dob|date of birth|born on)\b\s*[:\-]?\s*\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4}/i.test(t),
    msg:'Date of birth plus a name is enough for most identity checks.' }
];
function luhn(d){
  let s=0, alt=false;
  for(let i=d.length-1;i>=0;i--){ let n=+d[i]; if(alt){ n*=2; if(n>9)n-=9; } s+=n; alt=!alt; }
  return s%10===0;
}
function scanTextPrivacy(text, where){
  if(!text) return [];
  const hits=[];
  for(const r of PRIV_RULES){
    let ok=false;
    try{ ok=r.test(text); }catch(e){ ok=false; }
    if(ok){
      hits.push(r);
      flagPrivacy('txt-'+r.id+'-'+where, r.sev, 'Possible '+r.what+' in '+where, r.msg);
    }
  }
  return hits.map(h=>({what:h.what, sev:h.sev}));
}
function runEnvironmentPrivacyChecks(){
  const https = location.protocol==='https:' || location.hostname==='localhost' || location.hostname==='127.0.0.1';
  if(!https) D.err('env.http'), flagPrivacy('http','high','This page is not using HTTPS',
    'Everything you type can be read and altered in transit, and encryption features are disabled by the browser. Open the site over https://.');
  if(!SUBTLE) D.err('env.subtle'), flagPrivacy('subtle','high','Web Crypto is unavailable',
    'Your browser did not expose crypto.subtle, so direct messages cannot be end-to-end encrypted in this session.');
  if(!window.isSecureContext) D.err('env.context'), flagPrivacy('ctx','high','Insecure browsing context',
    'The browser has marked this page as not secure. Storage and crypto guarantees do not hold here.');
  if(navigator.doNotTrack==='1' || navigator.globalPrivacyControl)
    flagPrivacy('dnt','low','Do Not Track is on','Leafio has no trackers to disable, but your signal is noted. Nothing here is shared with advertisers.');
  try{
    if(!window.indexedDB) D.err('env.idb'), flagPrivacy('idb','med','Private storage unavailable',
      'IndexedDB is blocked, so your decryption key cannot be cached. You will be asked for your password on every visit.');
  }catch(e){}
  if(navigator.storage && navigator.storage.persisted){
    navigator.storage.persisted().then(p=>{
      if(!p) flagPrivacy('persist','low','Storage is evictable',
        'The browser may clear your cached decryption key under storage pressure. You would then need your password again — which is recoverable, unlike the key itself.');
    }).catch(()=>{});
  }
  if(window.self!==window.top) D.err('env.framed'), flagPrivacy('frame','high','Leafio is running inside a frame',
    'Another site has embedded Leafio, which is a classic clickjacking setup. Open it directly from its own address.');
  flagPrivacy('group','low','The #everyone channel is not encrypted',
    'Group messages are stored so that every signed-in member can read them, and the project owner can read them in the Firebase console. Only direct messages are end-to-end encrypted.');
  flagPrivacy('meta','low','Metadata is always visible to the owner',
    'Even for encrypted DMs, the fact that you messaged someone, and when, is stored in plain form. Contents are hidden; patterns are not.');
}
function scanProfilePrivacy(){
  const me=S.me||{};
  if(me.bio) scanTextPrivacy(me.bio, 'your bio');
  if(me.status) scanTextPrivacy(me.status, 'your status');
  if(me.displayName) scanTextPrivacy(me.displayName, 'your display name');
  const open=(me.gameLinks||[]).filter(l=>l.visibility==='everyone');
  if(open.length) flagPrivacy('links','med','Game handles are visible to everyone',
    open.map(l=>l.game+': '+l.handle).join(' · ')+' — anyone with a Leafio account can see these and search for you on those platforms. Set them to "mutuals only" in Settings → Links if that is not what you want.');
  const mine=resolveAvatar(S.avatars.get(S.uid), me.photo);
  if(mine.photo||mine.photo2) flagPrivacy('photo','low','Your picture was re-encoded',
    'Leafio redraws avatars through a canvas at '+AVATAR_PX+'px, which discards EXIF metadata such as GPS coordinates and camera serial numbers before anything is uploaded.');
}
function flagPrivacy(id, sev, title, body){
  if(S.privacyFlags.has(id)) return;
  S.privacyFlags.set(id, {id, sev, title, body, at:nowMs(), seen:false});
  paintPrivacyBadge();
}
function paintPrivacyBadge(){
  const unseen=[...S.privacyFlags.values()].filter(f=>!f.seen && f.sev!=='low').length;
  const b=$('#bPriv');
  b.style.display=unseen?'grid':'none'; b.textContent=unseen;
}

/* ===================== NOTIFICATIONS ===================== */
/* A notification carries only a kind and the sender's uid. The text is composed HERE from the
   sender's profile, so nobody can put their own words (or a fake security warning) in your feed. */
const NOTIF_KINDS = new Set(['follow-request','follow-accepted']);
async function pushNotif(uid, type){
  try{ await addDoc(collection(db,'notifications',uid,'items'), {type, from:S.uid, createdAt:serverTimestamp(), read:false}); }
  catch(e){ D.err('prs.notif', e); }
}
function notifInfo(n){
  if(n.type==='follow-request' && typeof n.from==='string') return {ic:'👤', t:'New follow request', b:shownName(n.from)+' asked to follow you.'};
  if(n.type==='follow-accepted' && typeof n.from==='string') return {ic:'👤', t:'Request accepted', b:shownName(n.from)+' accepted your follow request.'};
  if(n.type==='follow') return {ic:'👤', t:String(n.title||'').slice(0,80), b:String(n.body||'').slice(0,200)};   // created before this change
  return null;                                                                                               // anything else is ignored
}
function watchNotifications(){
  S.unsub.notifs = onSnapshot(
    query(collection(db,'notifications',S.uid,'items'), orderBy('createdAt','desc'), limit(60)),
    snap=>{
      S.notifs = snap.docs.map(d=>({id:d.id, ...d.data()}));
      const n = S.notifs.filter(x=>!x.read && (NOTIF_KINDS.has(x.type)||x.type==='follow')).length;
      const b=$('#bNotif'); b.style.display=n?'grid':'none'; b.textContent=n>99?'99+':n;
    }, ()=>{});
}

/* ===================== SHEETS ===================== */
/* Give every control inside a sheet an accessible name when the markup did not: an explicit aria-label wins, then an
   associated <label>, then visible text, then the sibling <label>, placeholder, or the heading of its group. */
function nameControls(root){
  root.querySelectorAll('input,select,textarea,button').forEach(n=>{
    if(n.type==='hidden' || n.getAttribute('aria-label') || n.getAttribute('aria-labelledby')) return;
    if(n.labels && n.labels.length) return;
    if(n.tagName==='BUTTON' && /[A-Za-z0-9]/.test(n.textContent||'')) return;
    let name=n.title || n.getAttribute('placeholder') || '';
    if(!name){
      const prev=n.previousElementSibling, lab=(prev && prev.tagName==='LABEL') ? prev : (n.parentElement && n.parentElement.querySelector(':scope > label'));
      if(lab) name=lab.textContent.trim();
    }
    if(!name){ const grp=n.closest('.grp'), hd=grp && grp.querySelector('h4,h5'); if(hd) name=hd.textContent.trim(); }
    if(name) n.setAttribute('aria-label', name);
  });
}
function openSheet(title, html, buttons=[], opts={}){
  const host=$('#sheetHost');
  host.innerHTML='';
  const sheet=el('div','sheet'+(opts.wide?' wide':''));
  sheet.setAttribute('role','dialog'); sheet.setAttribute('aria-modal','true'); sheet.setAttribute('aria-label',String(title).replace(/^[^\w]+/,'').trim()||'Dialog'); sheet.tabIndex=-1;
  if(!$('#scrim').classList.contains('on')) S.sheetOpener=document.activeElement;       // restore focus here on close
  const head=el('div','sheet-head');
  head.appendChild(el('div','t',title));
  const x=el('button','x','✕'); x.setAttribute('aria-label','Close'); x.title='Close'; x.addEventListener('click', closeSheet); head.appendChild(x);
  sheet.appendChild(head);
  const bodyEl=el('div','sheet-body'); bodyEl.innerHTML=html; nameControls(bodyEl); sheet.appendChild(bodyEl);
  if(buttons.length){
    const foot=el('div','sheet-foot');
    for(const b of buttons){
      const btn=el('button','btn '+(b.cls||'btn-ghost'), b.label);
      btn.style.width='auto';
      btn.addEventListener('click', ()=>b.act(closeSheet, bodyEl, btn));
      foot.appendChild(btn);
    }
    sheet.appendChild(foot);
  }
  host.appendChild(sheet);
  $('#scrim').classList.add('on');
  try{ sheet.focus({preventScroll:true}); }catch(_){}
  return bodyEl;
}
function closeSheet(){
  const wasOpen=$('#scrim').classList.contains('on');
  $('#scrim').classList.remove('on'); $('#sheetHost').innerHTML=''; S.openProfileUid=null;
  const back=S.sheetOpener; S.sheetOpener=null;
  if(wasOpen && back && back.isConnected && typeof back.focus==='function'){ try{ back.focus({preventScroll:true}); }catch(_){} }
}
$('#scrim').addEventListener('click', e=>{ if(e.target===$('#scrim')) closeSheet(); });
document.addEventListener('keydown', e=>{
  if(e.key==='Escape'){ closeSheet(); closeEmoji(); return; }
  if(e.key==='Tab' && $('#scrim').classList.contains('on')){                  // keep keyboard focus inside the open dialog
    const sheet=$('#sheetHost .sheet'); if(!sheet) return;
    const f=[...sheet.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(n=>!n.disabled && n.offsetParent!==null);
    if(!f.length){ e.preventDefault(); sheet.focus(); return; }
    const first=f[0], last=f[f.length-1], cur=document.activeElement;
    if(e.shiftKey && (cur===first || cur===sheet || !sheet.contains(cur))){ e.preventDefault(); last.focus(); }
    else if(!e.shiftKey && (cur===last || !sheet.contains(cur))){ e.preventDefault(); first.focus(); }
  }
});

/* ===================== PROFILE CARD (17) ===================== */
function openProfile(uid){
  S.openProfileUid=uid;
  const p=prof(uid), mine=uid===S.uid;
  const mutual=isMutual(uid);
  const canSee = l => l.visibility==='everyone' || (l.visibility==='mutuals' && (mutual||mine)) || mine;
  const links=(p.gameLinks||[]).filter(canSee);

  const html = `
    <div style="margin:-18px -20px 0">
      <div class="prof-banner"></div>
      <div class="prof-top">
        <div id="pfAv"></div>
        <div class="prof-name" id="pfName"></div>
        <div class="prof-handle">@${esc(p.username||'unknown')} ${mine?'· you':''}</div>
        ${p.status?`<div class="prof-status">💭 ${esc(p.status)}</div>`:''}
        ${MOODS.includes(p.mood)?`<div class="prof-status">${p.mood} feeling this today</div>`:''}
        <div class="rel-actions" id="pfRel"></div>
        ${p.bio?`<div class="prof-sec"><h5>About</h5><div class="prof-bio">${esc(p.bio)}</div></div>`:''}
        ${(p.skill||p.hobby)?`<div class="prof-sec"><h5>Right now</h5><div class="prof-bio">I am exponential at <b>${esc(String(p.skill||'…').slice(0,40))}</b> and my hobby is <b>${esc(String(p.hobby||'…').slice(0,40))}</b>.</div></div>`:''}
        ${links.length?`<div class="prof-sec"><h5>Elsewhere</h5><div id="pfLinks"></div></div>`:''}
        <div class="prof-sec">
          <h5>Presence</h5>
          <div class="prof-bio">${presenceText(uid)}</div>
        </div>
        <div class="prof-sec" style="padding-bottom:6px">
          <h5>Encryption</h5>
          <div class="prof-bio">${p.publicKey?'🔒 Has published a key — direct messages with them are end-to-end encrypted.':'⚠ No key published yet. They need to sign in once before encrypted DMs work.'}</div>
          <div class="mono-fp" id="pfFp" style="margin-top:8px"></div>
        </div>
      </div>
    </div>`;
  const body = openSheet(mine?'Your profile':'Profile', html, mine?[{label:'Edit profile', cls:'btn-primary', act:c=>{c(); openSettings('identity');}}]:[]);

  const av=avatarNode(uid,'xl'); $('#pfAv',body).replaceWith(av); av.id='pfAv';
  loadAvatar(uid,true);                                   // someone's picture may have changed since it was cached
  const nm=$('#pfName',body);
  nm.textContent=shownName(uid);
  nm.style.fontFamily=fontStack(p.nameFont||'Inter');
  if(p.nameColor) nm.style.color=p.nameColor;

  const lh=$('#pfLinks',body);
  if(lh) for(const l of links){
    const r=el('div','linkrow');
    r.appendChild(el('div','g', l.game));
    const t=el('div'); t.style.flex='1';
    t.appendChild(el('div','h', l.handle));
    t.appendChild(el('div','vis', l.visibility==='everyone'?'visible to everyone':'visible to mutuals only'));
    r.appendChild(t); lh.appendChild(r);
  }
  paintRelActions(uid, $('#pfRel',body));
  fillProfileFp(uid, body);
  fillPrivateSection(uid, body);
}
async function fillProfileFp(uid, body){
  const p=prof(uid), host=$('#pfFp',body);
  if(!host || !p.publicKey) return;
  try{
    const fp=await fingerprintJwk(p.publicKey);
    if(S.openProfileUid!==uid) return;
    host.textContent='Key fingerprint: '+formatFingerprint(fp);
    if(uid!==S.uid){
      const b=el('button','btn mini btn-ghost','Safety numbers'); b.style.marginTop='8px';
      b.addEventListener('click', ()=>openSafety(uid));
      host.after(b);
    }
  }catch(_){ D.err('key.fingerprint', _); host.textContent='This key is not valid.'; }
}
function refreshOpenProfile(){
  if(S.openProfileUid && $('#pfRel')) paintRelActions(S.openProfileUid, $('#pfRel'));
}
function paintRelActions(uid, host){
  if(!host) return;
  host.innerHTML='';
  if(uid===S.uid) return;
  const iFollow=S.following.has(uid), followsMe=S.followers.has(uid);
  const pending=S.reqOut.some(r=>r.to===uid);
  const incoming=S.reqIn.some(r=>r.from===uid);

  const mk=(label,cls,fn)=>{ const b=el('button','btn mini '+cls,label); b.addEventListener('click',fn); host.appendChild(b); };

  if(incoming){
    mk('Accept request','btn-primary', ()=>acceptFollowRequest(uid));
    mk('Decline','btn-ghost', ()=>declineFollowRequest(uid));
  }
  if(iFollow) mk('Following ✓ — unfollow','btn-ghost', ()=>{ if(confirm('Unfollow '+shownName(uid)+'? Your DM will close until you follow each other again.')) unfollow(uid); });
  else if(pending) mk('Requested — withdraw','btn-ghost', ()=>cancelFollowRequest(uid));
  else mk('Follow','btn-primary', ()=>sendFollowRequest(uid));

  if(isMutual(uid)) mk('Open DM','btn-ghost', ()=>{ closeSheet(); openRoom({type:'dm', id:threadIdFor(uid), otherUid:uid}); });
  else host.appendChild(el('div','help', followsMe? 'They follow you. Follow back to unlock DMs.' : 'You both need to follow each other before a DM opens.'));
}
function openChannelInfo(){
  openSheet('#everyone', `
    <p class="help" style="font-size:13px;line-height:1.7">
      The open channel. Everyone with a Leafio account can read and write here.
    </p>
    <div class="grp" style="margin-top:16px">
      <h4>What is protected</h4>
      <p class="help">Transport is encrypted (HTTPS/TLS) and the database is encrypted at rest by Google.</p>
    </div>
    <div class="grp">
      <h4>What is not</h4>
      <p class="help warn">This channel is <b>not</b> end-to-end encrypted, and cannot be — a shared room has no single pair of keys. Every member reads it, and the project owner can read it in the Firebase console. Use a direct message for anything private.</p>
    </div>
    <div class="grp">
      <h4>Members</h4>
      <div id="chMembers"></div>
    </div>`);
  const h=$('#chMembers');
  for(const p of S.profiles.values()){
    const r=el('div','reqrow');
    r.appendChild(avatarNode(p.uid));
    const t=el('div','txt');
    const n=el('div','n', shownName(p.uid));
    n.style.fontFamily=fontStack(p.nameFont||'Inter'); if(p.nameColor) n.style.color=p.nameColor;
    t.append(n, el('div','u','@'+(p.username||'')+(isOnline(p.uid)?' · online':'')));
    r.appendChild(t);
    const b=el('button','btn mini btn-ghost','View'); b.addEventListener('click',()=>openProfile(p.uid));
    r.appendChild(b); h.appendChild(r);
  }
}

/* ===================== DIRECTORY (13) ===================== */
function openDirectory(){
  openSheet('Find people', `
    <input class="inp" id="dirQ" placeholder="Search by name or @handle…" />
    <p class="help">To open a DM you both have to follow each other. Sending a request notifies them; they choose whether to accept.</p>
    <div id="dirList" style="margin-top:14px"></div>`);
  const paint=()=>{
    const q=($('#dirQ').value||'').toLowerCase().trim();
    const h=$('#dirList'); h.innerHTML='';
    const list=[...S.profiles.values()].filter(p=>p.uid!==S.uid)
      .filter(p=> !q || (p.username||'').toLowerCase().includes(q) || (p.displayName||'').toLowerCase().includes(q))
      .sort((a,b)=>shownName(a.uid).localeCompare(shownName(b.uid)));
    if(!list.length){ h.appendChild(el('div','help','Nobody matches that.')); return; }
    for(const p of list){
      const r=el('div','reqrow');
      r.appendChild(avatarNode(p.uid));
      const t=el('div','txt');
      const n=el('div','n', shownName(p.uid));
      n.style.fontFamily=fontStack(p.nameFont||'Inter'); if(p.nameColor) n.style.color=p.nameColor;
      t.append(n, el('div','u','@'+(p.username||'')));
      r.appendChild(t);
      const act=el('div','inline');
      const mk=(l,c,f)=>{ const b=el('button','btn mini '+c,l); b.addEventListener('click',f); act.appendChild(b); };
      if(isMutual(p.uid)) mk('Message','btn-primary',()=>{ closeSheet(); openRoom({type:'dm', id:threadIdFor(p.uid), otherUid:p.uid}); });
      else if(S.reqIn.some(x=>x.from===p.uid)) mk('Accept','btn-primary',()=>acceptFollowRequest(p.uid));
      else if(S.reqOut.some(x=>x.to===p.uid)) mk('Requested','btn-ghost',()=>cancelFollowRequest(p.uid));
      else if(S.following.has(p.uid)) mk('Following','btn-ghost',()=>unfollow(p.uid));
      else mk('Follow','btn-primary',()=>sendFollowRequest(p.uid));
      mk('Profile','btn-ghost',()=>openProfile(p.uid));
      r.appendChild(act); h.appendChild(r);
    }
  };
  $('#dirQ').addEventListener('input', paint);
  paint();
}

/* ===================== TOP-BAR PANELS ===================== */
$('#btnReq').addEventListener('click', ()=>{
  openSheet('Follow requests', '<p class="help">Someone says they are a friend whose account was lost, or that this is their new account? Do not take their word for it, even if the name looks right. You may accept, but only after you have checked it is really them in another way (a call, or in person). Accepting lets them send you direct messages.</p><div id="rqIn"></div><div class="grp" style="margin-top:18px"><h4>Sent by you</h4><div id="rqOut"></div></div>');
  const hi=$('#rqIn'), ho=$('#rqOut');
  if(!S.reqIn.length) hi.appendChild(el('div','help','No incoming requests.'));
  for(const r of S.reqIn){
    const row=el('div','reqrow');
    row.appendChild(avatarNode(r.from));
    const t=el('div','txt'); t.append(el('div','n',shownName(r.from)), el('div','u','@'+(prof(r.from).username||'')));
    row.appendChild(t);
    const a=el('button','btn mini btn-primary','Accept'); a.addEventListener('click',()=>{acceptFollowRequest(r.from); closeSheet();});
    const d=el('button','btn mini btn-ghost','Decline'); d.addEventListener('click',()=>{declineFollowRequest(r.from); closeSheet();});
    row.append(a,d); hi.appendChild(row);
  }
  if(!S.reqOut.length) ho.appendChild(el('div','help','None pending.'));
  for(const r of S.reqOut){
    const row=el('div','reqrow');
    row.appendChild(avatarNode(r.to));
    const t=el('div','txt'); t.append(el('div','n',shownName(r.to)), el('div','u','waiting for them to accept'));
    row.appendChild(t);
    const c=el('button','btn mini btn-ghost','Withdraw'); c.addEventListener('click',()=>{cancelFollowRequest(r.to); closeSheet();});
    row.appendChild(c); ho.appendChild(row);
  }
});

$('#btnNotif').addEventListener('click', async ()=>{
  openSheet('Notifications','<div id="ntList"></div>');
  const h=$('#ntList');
  const shown=S.notifs.map(n=>({n, i:notifInfo(n)})).filter(x=>x.i);
  if(!shown.length) h.appendChild(el('div','help','Nothing yet.'));
  for(const {n,i} of shown){
    const r=el('div','nrow sev-low'+(n.read?'':' unseen'));
    r.appendChild(el('div','nic', i.ic));
    const t=el('div'); t.style.flex='1';
    t.append(el('div','nt',i.t), el('div','nb',i.b), el('div','nw', fmtDay(tsMs(n.createdAt))+' '+fmtTime(tsMs(n.createdAt))));
    r.appendChild(t); h.appendChild(r);
  }
  const batch=writeBatch(db); let k=0;
  for(const n of S.notifs) if(!n.read){ batch.update(doc(db,'notifications',S.uid,'items',n.id), {read:true}); k++; }
  if(k) batch.commit().catch(D.p('prs.directory'));
});

$('#btnPrivacy').addEventListener('click', ()=>{
  const flags=[...S.privacyFlags.values()].sort((a,b)=>({high:0,med:1,low:2}[a.sev]-{high:0,med:1,low:2}[b.sev]));
  openSheet('Privacy centre', `
    <p class="help" style="margin-bottom:14px">${flags.length} finding${flags.length===1?'':'s'} from ${PRIV_RULES.length+9} independent checks. These are warnings, not blocks — Leafio never silently rewrites or refuses your message.</p>
    <div id="pvList"></div>`, [], {wide:true});
  const h=$('#pvList');
  if(!flags.length) h.appendChild(el('div','help','Nothing flagged so far.'));
  for(const f of flags){
    const r=el('div','nrow sev-'+f.sev);
    r.appendChild(el('div','nic', f.sev==='high'?'⛔':f.sev==='med'?'⚠':'ℹ'));
    const t=el('div'); t.style.flex='1';
    t.append(el('div','nt',f.title), el('div','nb',f.body),
             el('div','nw',(f.sev==='high'?'High':f.sev==='med'?'Medium':'Informational')+' · '+fmtTime(f.at)));
    r.appendChild(t); h.appendChild(r);
    f.seen=true;
  }
  paintPrivacyBadge();
});

$('#btnLogs').addEventListener('click', ()=>{
  openSheet('Activity log', `
    <p class="help" style="margin-bottom:12px">Kept in memory on this device only — never uploaded, cleared when you close the tab.</p>
    <div id="lgList"></div>`);
  const h=$('#lgList');
  if(!S.logs.length) h.appendChild(el('div','help','Nothing recorded this session.'));
  for(const l of S.logs){
    const r=el('div','nrow');
    r.appendChild(el('div','nic', l.kind==='crypto'?'🔑':l.kind==='social'?'👤':l.kind==='message'?'✉':'•'));
    const t=el('div'); t.style.flex='1';
    t.append(el('div','nb',l.detail), el('div','nw', fmtTime(l.at)));
    r.appendChild(t); h.appendChild(r);
  }
});

/* ===================== SETTINGS ===================== */
$('#btnSettings').addEventListener('click', ()=>openSettings('identity'));

/* Statistics tab (v1.7.0). The numbers are written by the owner's `create-user.js usage` command, NOT live, and are estimates. Read only when the tab is opened.
   Everything is drawn with textContent (never markup) from values that cleanUsage/cleanMyUsage have already reduced to numbers and fixed labels. */
async function loadUsageSheet(body){
  const box=$('#usBox',body); if(!box || box.dataset.loaded==='1') return; box.dataset.loaded='1';
  let tot=null, mine=null;
  try{
    const [a,b]=await Promise.all([getDoc(doc(db,'config','usage')), getDoc(doc(db,'usage',S.uid))]);
    if(a.exists()) tot=cleanUsage(a.data(), tsMs(a.data().asOf));
    if(b.exists()) mine=cleanMyUsage(b.data(), tsMs(b.data().asOf));
  }catch(e){
    D.err('prf.stats', e); box.dataset.loaded='';
    box.replaceChildren(el('p','help warn','Could not read the statistics just now. Close this and try again later.')); return;
  }
  const out=[];
  if(!tot){
    out.push(el('p','help','Not measured yet. These numbers come from a command the owner runs now and then; they are not live.'));
  }else{
    const st=usageState(tot, nowMs());
    out.push(el('h4',null,'Your part'));
    if(mine){
      out.push(el('p',null,'About '+formatBytes(mine.totalBytes)+' of the database is yours.'));
      for(const line of [mine.messages+' public messages ('+formatBytes(mine.messageBytes)+')', mine.dmMessages+' direct messages ('+formatBytes(mine.dmBytes)+')', 'Pictures: '+formatBytes(mine.pictureBytes), 'Profile: '+formatBytes(mine.profileBytes)]) out.push(el('div','help',line));
    }else out.push(el('p','help','No personal numbers for you yet. They appear after the next measurement.'));
    out.push(el('h4',null,'The whole database'));
    out.push(el('p',null,'About '+formatBytes(tot.usedBytes)+' of '+formatBytes(tot.limitBytes)+' used ('+st.pct+' %). Free: about '+formatBytes(st.freeBytes)+'.'));
    const bar=el('div','meter'); const fill=el('i'); fill.style.width=Math.max(1,Math.min(100,st.pct))+'%'; fill.style.background=st.warn?'var(--danger)':'var(--amber)'; bar.append(fill); out.push(bar);
    for(const a of tot.areas) out.push(el('div','help',a.label+': '+formatBytes(a.bytes)+' ('+a.docs+' items)'));
    if(st.full) out.push(el('p','help warn','Almost full: the owner needs to make space before more can be added.'));
    else if(st.warn) out.push(el('p','help warn','Getting full (over 70 %). Tell the owner if you notice problems saving.'));
    out.push(el('p','help','Measured '+(st.ageDays===0?'today':st.ageDays+' day'+(st.ageDays===1?'':'s')+' ago')+' ('+new Date(tot.asOfMs).toLocaleString()+') by the owner, not live. '+(st.stale?'This is more than a week old and may be out of date. ':'')+(tot.partial?'Some parts could not be measured, so the total is partly missing. ':'')+'The sizes are estimates from the content of each item; the real figure is higher because the database also stores search indexes.'));
  }
  box.replaceChildren(...out);
}

/* Owner only (the rules refuse everyone else): open the sealed reports with the owner key. The key string is read from the box, the box is emptied at once,
   and the parsed key lives only in this function; nothing is kept after it returns. Every opened report is re-validated (any member can write a report). */
let _dgOpened=[];
async function openDiagReports(body){
  const out=$('#dgOut',body), ta=$('#dgKey',body), btn=$('#dgOpen',body);
  const secret=parseOwnerSecret(ta.value);
  if(!secret){ out.replaceChildren(el('p','help warn','That is not an owner key. It starts with LFOK1. and has five parts.')); return; }
  ta.value=''; btn.disabled=true; out.replaceChildren(el('p','help','Opening…'));
  try{
    const snap=await getDocs(query(collection(db,'diag'), orderBy('at','desc'), limit(300)));
    const rows=[]; let unreadable=0;
    for(const d of snap.docs){
      const x=d.data(); const txt=await openSealed(secret, x);
      let r=null; if(txt!==null){ try{ r=readReport(JSON.parse(txt)); }catch(_){ r=null; } }
      if(!r){ unreadable++; continue; }
      rows.push({id:d.id, at:tsMs(x.at), r});
    }
    _dgOpened=rows.map(x=>x.id);
    const nodes=[el('p',null, rows.length+' report'+(rows.length===1?'':'s')+' opened'+(unreadable ? ', '+unreadable+' could not be opened with this key (sealed to another key, or damaged)' : '')+'.')];
    for(const g of groupReports(rows)){
      const box=el('div','grp');
      const site=describeCode(g.s), cause=g.e ? describeCode(g.e) : null;
      box.append(el('h4',null, g.s+'  '+site.title));
      if(cause) box.append(el('div',null, 'Cause '+g.e+': '+cause.title));
      box.append(el('div','help', g.count+'× in '+g.reports+' report'+(g.reports===1?'':'s')+' · last '+new Date(g.last).toLocaleString()+(g.pre ? ' · '+g.pre+' before sign-in' : '')));
      box.append(el('div','help', 'Who: '+[...g.who].map(([w,n])=>w+(n>1?' ×'+n:'')).join('; ')));
      if(g.hosts.size) box.append(el('div','help', 'Blocked or involved hosts: '+[...g.hosts].join(', ')));
      if(g.details.size) box.append(el('div','help', 'Detail: '+[...g.details].join(', ')));
      if(g.missing.size) box.append(el('div','help', 'Missing in the browser: '+[...g.missing].map(([k,n])=>k+(n>1?' ×'+n:'')).join(', ')));
      box.append(el('div','help', site.hint)); if(cause) box.append(el('div','help', cause.hint));
      nodes.push(box);
    }
    out.replaceChildren(...nodes);
    $('#dgClear',body).disabled = !rows.length;
  }catch(e){
    out.replaceChildren(el('p','help warn','Could not read the reports: '+(e.code||'error')+'. Sign out and in again if the owner permission was added recently.'));
  }finally{ btn.disabled=false; }
}
async function clearDiagReports(body){
  if(!_dgOpened.length || !confirm('Delete the '+_dgOpened.length+' reports shown here? This cannot be undone.')) return;
  try{
    for(let i=0;i<_dgOpened.length;i+=400){ const b=writeBatch(db); for(const id of _dgOpened.slice(i,i+400)) b.delete(doc(db,'diag',id)); await b.commit(); }
    _dgOpened=[]; $('#dgClear',body).disabled=true; $('#dgOut',body).replaceChildren(el('p','help','Deleted.'));
  }catch(e){ toast('Could not delete: '+(e.code||e.message),'bad'); }
}

function openSettings(startTab='identity'){
  const me=S.me||{};
  const body = openSheet('Settings', `
    <div class="tabs">
      <button class="tab" data-p="identity">Identity</button>
      <button class="tab" data-p="look">Name style</button>
      <button class="tab" data-p="links">Links</button>
      <button class="tab" data-p="security">Security</button>
      <button class="tab" data-p="stats">Statistics</button>
      ${S.isOwner?'<button class="tab" data-p="diag">Diagnostics</button>':''}
    </div>

    <div class="pane" data-p="identity">
      <div class="grp">
        <h4>Picture</h4>
        <div class="inline">
          <div id="stAv"></div>
          <div class="stack" style="flex:1">
            <input type="file" id="stFile" accept="image/*" style="display:none" aria-label="Choose a profile picture" />
            <button class="btn btn-ghost mini" id="stPick">Choose an image…</button>
            <button class="btn btn-ghost mini" id="stClear">Remove picture</button>
          </div>
        </div>
        <h4 style="margin-top:16px">Second picture</h4>
        <div class="inline">
          <div class="stack" style="flex:1">
            <input type="file" id="stFile2" accept="image/*" style="display:none" aria-label="Choose a second profile picture" />
            <button class="btn btn-ghost mini" id="stPick2">Choose a second image…</button>
            <button class="btn btn-ghost mini" id="stClear2">Remove second picture</button>
          </div>
        </div>
        <p class="help">The second picture peeks out from behind your main one on your profile card, and only shows when you have a main picture. Both are redrawn to ${AVATAR_PX}×${AVATAR_PX} in your browser before upload, which strips EXIF data including GPS.</p>
      </div>
      <div class="grp">
        <h4>Display name</h4>
        <input class="inp" id="stName" maxlength="40" value="${esc(me.displayName||'')}" placeholder="Leave empty to show @handle" />
      </div>
      <div class="grp">
        <h4>Handle</h4>
        <div class="inline"><span style="color:var(--text-3)">@</span>
          <input class="inp" id="stHandle" style="flex:1" maxlength="24" value="${esc(me.username||'')}" spellcheck="false" /></div>
        <p class="help">Changing this changes what you type to log in. Lowercase letters, numbers, dots, underscores and hyphens.</p>
      </div>
      <div class="grp">
        <h4>Status</h4>
        <input class="inp" id="stStatus" maxlength="80" value="${esc(me.status||'')}" placeholder="What you're feeling right now" />
      </div>
      <div class="grp">
        <h4>Mood</h4>
        <div class="inline" id="stMoods" style="gap:6px;flex-wrap:wrap">${MOODS.map(m=>`<button type="button" class="btn btn-ghost mini mood-btn${me.mood===m?' on':''}" data-m="${m}" aria-label="${MOOD_NAMES[m]||'Mood'}" style="font-size:18px">${m}</button>`).join('')}<button type="button" class="btn btn-ghost mini" id="stMoodClear">Clear</button></div>
      </div>
      <div class="grp">
        <h4>I am exponential at …</h4>
        <input class="inp" id="stSkill" maxlength="40" value="${esc(me.skill||'')}" />
        <h4 style="margin-top:10px">… and my hobby is</h4>
        <input class="inp" id="stHobby" maxlength="40" value="${esc(me.hobby||'')}" />
      </div>
      <div class="grp">
        <h4>Theme</h4>
        <div class="inline" style="gap:8px;flex-wrap:wrap;align-items:center">
          <select class="inp" id="stTheme" style="max-width:200px">${Object.entries(PRESETS).map(([k,v])=>`<option value="${k}"${(me.theme&&me.theme.preset===k)?' selected':''}>${esc(v.label)}</option>`).join('')}</select>
          <input type="color" id="stAccent" value="${(me.theme&&/^#[0-9a-fA-F]{6}$/.test(me.theme.accent||''))?me.theme.accent:'#e0a85c'}" title="Accent colour" />
          <button type="button" class="btn btn-ghost mini" id="stThemeReset">Reset</button>
        </div>
        <p class="help" id="stThemeNote">${(S.themeGlobal&&S.themeGlobal.forced===true)?'The owner has set one theme for everyone, so your choice is saved but not shown.':'Changes apply and save immediately. An accent colour that would be hard to read is ignored.'}</p>
      </div>
      <div class="grp">
        <h4>Available today</h4>
        <div class="inline" style="gap:8px;align-items:center"><input class="inp" type="time" id="stAvFrom" aria-label="Available from" value="${S.myPrivate.avail&&S.myPrivate.avail.day===localDay()?S.myPrivate.avail.from:''}" style="max-width:130px" /> <span>to</span> <input class="inp" type="time" id="stAvTo" aria-label="Available until" value="${S.myPrivate.avail&&S.myPrivate.avail.day===localDay()?S.myPrivate.avail.to:''}" style="max-width:130px" /></div>
        <p class="help">Shown only to people you follow mutually, and only for today (it disappears by itself). Leave both empty to show nothing.</p>
      </div>
      <div class="grp">
        <h4>Presence</h4>
        <label class="inline" style="gap:8px"><input type="checkbox" id="stInvisible" ${S.invisible?'checked':''} /> Appear offline</label>
        <p class="help">Others see you as offline and your last-seen time stops updating. You still see everyone. You are shown offline when you sign out.</p>
      </div>
      <div class="grp">
        <h4>Bio</h4>
        <textarea class="inp" id="stBio" maxlength="600" placeholder="A few lines about you">${esc(me.bio||'')}</textarea>
      </div>
    </div>

    <div class="pane" data-p="look">
      <div class="grp">
        <h4>Preview</h4>
        <div class="name-preview" id="stPrev">${esc(me.displayName||('@'+(me.username||'')))}</div>
      </div>
      <div class="grp">
        <h4>Font</h4>
        <select class="inp" id="stFont"></select>
      </div>
      <div class="grp">
        <h4>Colour</h4>
        <div class="inline">
          <input type="color" class="swatch" style="width:42px;height:32px" id="stColor" value="${esc(me.nameColor||'#E8E6E1')}" />
          <button class="btn btn-ghost mini" id="stColorReset">Use default</button>
        </div>
      </div>
    </div>

    <div class="pane" data-p="links">
      <div class="grp">
        <h4>Game and platform handles</h4>
        <p class="help">No URLs — just the platform and your name on it. You choose who can see each one.</p>
        <div id="stLinks" style="margin-top:11px"></div>
        <div class="two" style="margin-top:10px">
          <input class="inp" id="lkGame" placeholder="Minecraft, Among Us, Leafio…" maxlength="28" />
          <input class="inp" id="lkHandle" placeholder="your handle there" maxlength="40" />
        </div>
        <div class="inline" style="margin-top:9px">
          <select class="inp" id="lkVis" style="flex:1">
            <option value="mutuals">Visible to mutuals only</option>
            <option value="everyone">Visible to everyone here</option>
          </select>
          <button class="btn btn-ghost mini" id="lkAdd">Add</button>
        </div>
      </div>
    </div>

    <div class="pane" data-p="security">
      <div class="grp">
        <h4>Change your password</h4>
        <p class="help">You set this yourself. Nobody — not the person who created your account, not Leafio — can read it back. Firebase stores only a scrypt hash.</p>
        <div class="stack" style="margin-top:11px">
          <div><label>Current password</label><input class="inp" type="password" id="pwOld" autocomplete="current-password" /></div>
          <div><label>New password</label><input class="inp" type="password" id="pwNew" autocomplete="new-password" />
            <div class="meter"><i id="pwMeter"></i></div>
            <p class="help" id="pwHint">At least 12 characters.</p></div>
          <div><label>Repeat new password</label><input class="inp" type="password" id="pwNew2" autocomplete="new-password" /></div>
          <button class="btn btn-primary" id="pwGo">Update password</button>
          <div class="note" id="pwNote"></div>
        </div>
        <p class="help warn" style="margin-top:12px">Your DM key is re-locked with the new password automatically. If you forget your password there is no reset — the owner can issue a new one, but your existing encrypted DMs become permanently unreadable. That is what end-to-end means.</p>
      </div>
      <div class="grp">
        <h4>Error reports</h4>
        <p class="help">When something goes wrong, Leafio can send the owner a short anonymous note, encrypted so that only the owner can open it: an error code, the app version, your browser name and version, and yes/no facts about your browser settings. It never contains messages, keys, your handle or your account. Nothing is kept on this device.</p>
        <label class="inline" style="gap:8px"><input type="checkbox" id="diagOn" ${D.enabled===false?'':'checked'} /> Send anonymous error reports</label>
        <div class="inline" style="margin-top:8px"><button class="btn btn-ghost mini" id="diagSeen">What was sent this session</button></div>
        <div class="help" id="diagSeenOut" style="margin-top:6px"></div>
      </div>

      <div class="grp">
        <h4>Encryption key</h4>
        <div class="stack">
          <div class="help" id="keyState"></div>
          <button class="btn btn-ghost mini" id="keyForget">Forget key on this device</button>
          <button class="btn btn-danger mini" id="keyReset">Reset encryption key…</button>
        </div>
      </div>
    </div>

    <div class="pane" data-p="stats">
      <div class="grp" id="usBox"><p class="help">Loading…</p></div>
    </div>

    ${S.isOwner?`<div class="pane" data-p="diag">
      <div class="grp">
        <h4>Error reports</h4>
        <p class="help">Paste your owner key to open the reports. It is used once, held only in memory, and removed from the box as soon as it is read. Reports carry codes, versions and yes/no facts only; see docs/ERROR_CODES.md.</p>
        <textarea class="inp" id="dgKey" rows="2" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="LFOK1.…"></textarea>
        <div class="inline" style="margin-top:8px;gap:8px"><button class="btn btn-primary mini" id="dgOpen">Open reports</button><button class="btn btn-danger mini" id="dgClear" disabled>Delete the reports shown</button></div>
        <div id="dgOut" class="stack" style="margin-top:10px"></div>
      </div>
    </div>`:''}
  `, [{label:'Save profile', cls:'btn-primary', keep:true, act:(close,host,btn)=>saveProfile(close,host,btn)}], {wide:true});

  // tabs
  $$('.tab', body).forEach(t=>t.addEventListener('click', ()=>{
    $$('.tab',body).forEach(x=>x.classList.remove('on'));
    $$('.pane',body).forEach(x=>x.classList.remove('on'));
    t.classList.add('on');
    $('.pane[data-p="'+t.dataset.p+'"]', body).classList.add('on');
    if(t.dataset.p==='stats') loadUsageSheet(body);
  }));
  $('.tab[data-p="'+startTab+'"]', body).click();

  // avatar: nothing is written until "Save profile"; `pend` holds what was chosen (undefined = unchanged, null = removed)
  const av=avatarNode(S.uid,'lg'); $('#stAv',body).replaceWith(av); av.id='stAv';
  const pend={photo:undefined, photo2:undefined};
  const showPend=()=>{
    const base=resolveAvatar(S.avatars.get(S.uid), S.me.photo);
    const host=$('#stAv',body); host.dataset.lock='1';                 // a late avatar read must not overwrite the preview
    fillAvatar(host, initialOf(S.uid), {photo:pend.photo!==undefined?pend.photo:base.photo, photo2:pend.photo2!==undefined?pend.photo2:base.photo2}, true);
  };
  const pickInto=key=>async e=>{
    const f=e.target.files[0]; if(!f) return;
    if(!f.type.startsWith('image/')){ toast('That is not an image.','bad'); return; }
    try{ pend[key]=await shrinkImage(f, AVATAR_PX); showPend(); toast('Picture ready — press Save profile.','good'); }
    catch(err){ D.err('prf.image', err); toast('Could not read that image.','bad'); }
  };
  $('#stPick',body).addEventListener('click', ()=>$('#stFile',body).click());
  $('#stFile',body).addEventListener('change', pickInto('photo'));
  $('#stClear',body).addEventListener('click', ()=>{ pend.photo=null; showPend(); });
  $('#stPick2',body).addEventListener('click', ()=>$('#stFile2',body).click());
  $('#stFile2',body).addEventListener('change', pickInto('photo2'));
  $('#stClear2',body).addEventListener('click', ()=>{ pend.photo2=null; showPend(); });

  // name style
  const fsel=$('#stFont',body);
  for(const [n] of FONTS){ const o=el('option',null,n); o.value=n; o.style.fontFamily=fontStack(n); fsel.appendChild(o); }
  fsel.value = me.nameFont||'Inter';
  const prev=$('#stPrev',body);
  const paintPrev=()=>{ prev.style.fontFamily=fontStack(fsel.value); prev.style.color=$('#stColor',body).value;
    prev.textContent = $('#stName',body).value.trim() || ('@'+$('#stHandle',body).value.trim()); };
  fsel.addEventListener('change',paintPrev);
  $('#stColor',body).addEventListener('input',paintPrev);
  $('#stName',body).addEventListener('input',paintPrev);
  $('#stColorReset',body).addEventListener('click',()=>{ $('#stColor',body).value='#E8E6E1'; paintPrev(); });
  const syncMoods=()=>$$('#stMoods .mood-btn',body).forEach(x=>x.setAttribute('aria-pressed', x.classList.contains('on')?'true':'false'));
  $$('#stMoods .mood-btn',body).forEach(b=>b.addEventListener('click',()=>{
    const was=b.classList.contains('on');
    $$('#stMoods .mood-btn',body).forEach(x=>x.classList.remove('on'));
    if(!was) b.classList.add('on');
    syncMoods();
  }));
  $('#stMoodClear',body).addEventListener('click',()=>{ $$('#stMoods .mood-btn',body).forEach(x=>x.classList.remove('on')); syncMoods(); });
  syncMoods();
  let accentTouched=!!(me.theme && me.theme.accent);
  const saveTheme=async ()=>{
    const t=cleanTheme({preset:$('#stTheme',body).value, accent: accentTouched ? $('#stAccent',body).value : null});
    S.me={...S.me, theme:t}; applyTheme();
    try{ await updateDoc(doc(db,'users',S.uid), {theme: t ? {preset:t.preset, accent:t.accent} : null}); }
    catch(e){ D.err('prf.theme', e); toast('Could not save the theme: '+(e.code||e.message),'bad'); }
  };
  $('#stTheme',body).addEventListener('change', saveTheme);
  $('#stAccent',body).addEventListener('change', ()=>{ accentTouched=true; saveTheme(); });
  $('#stThemeReset',body).addEventListener('click', ()=>{ accentTouched=false; $('#stTheme',body).value='default'; $('#stAccent',body).value='#e0a85c'; saveTheme(); });
  // error reports: the switch lives on the account (not on this device); "what was sent" shows this session's reports in plain text; the owner gets a reader
  $('#diagOn',body).addEventListener('change', async e=>{
    const on=e.target.checked;
    try{ await setDoc(doc(db,'userState',S.uid), {diagOff:!on}, {merge:true}); D.setEnabled(on); }
    catch(err){ e.target.checked=!on; toast('Could not change that setting: '+(err.code||err.message),'bad'); }
  });
  $('#diagSeen',body).addEventListener('click', ()=>{
    const sent=D.sent;
    $('#diagSeenOut',body).replaceChildren(...(sent.length
      ? sent.map(x=>el('div','help', new Date(x.at).toLocaleTimeString()+'  '+JSON.stringify(x.report)))
      : [el('div','help', D.enabled===false ? 'Reporting is off: nothing is sent.' : 'Nothing has been sent this session.'+(D.queued ? ' '+D.queued+' waiting.' : ''))]));
  });
  if(S.isOwner){ $('#dgOpen',body).addEventListener('click', ()=>openDiagReports(body)); $('#dgClear',body).addEventListener('click', ()=>clearDiagReports(body)); }

  $('#stInvisible',body).addEventListener('change', async e=>{
    try{ await setDoc(doc(db,'userState',S.uid), {invisible:e.target.checked}, {merge:true}); }
    catch(err){ D.err('prf.presence', err); toast('Could not change presence: '+(err.code||err.message),'bad'); e.target.checked=!e.target.checked; }
  });
  paintPrev();

  // links
  let links=allMyLinks();
  const paintLinks=()=>{
    const h=$('#stLinks',body); h.innerHTML='';
    if(!links.length){ h.appendChild(el('div','help','Nothing added yet.')); return; }
    links.forEach((l,i)=>{
      const r=el('div','linkrow');
      r.appendChild(el('div','g', l.game));
      const t=el('div'); t.style.flex='1';
      t.append(el('div','h',l.handle), el('div','vis', l.visibility==='everyone'?'everyone':'mutuals only'));
      r.appendChild(t);
      const tg=el('button','btn mini btn-ghost', l.visibility==='everyone'?'Make private':'Make public');
      tg.addEventListener('click',()=>{ links[i].visibility = l.visibility==='everyone'?'mutuals':'everyone'; paintLinks(); });
      const rm=el('button','btn mini btn-danger','✕');
      rm.addEventListener('click',()=>{ links.splice(i,1); paintLinks(); });
      r.append(tg,rm); h.appendChild(r);
    });
  };
  $('#lkAdd',body).addEventListener('click',()=>{
    const g=$('#lkGame',body).value.trim(), hh=$('#lkHandle',body).value.trim();
    if(!g||!hh){ toast('Fill both fields.','bad'); return; }
    if(links.length>=12){ toast('Twelve links is the cap.','bad'); return; }
    links.push({game:g, handle:hh, visibility:$('#lkVis',body).value});
    $('#lkGame',body).value=''; $('#lkHandle',body).value='';
    paintLinks();
  });
  paintLinks();

  // security
  const ks=$('#keyState',body);
  ks.textContent = S.priv ? '🔒 Unlocked on this device. Encrypted DMs are readable.'
                          : '🔓 Locked. DMs will show as unreadable until you enter your password.';
  if(!S.priv){
    const b=el('button','btn mini btn-primary','Unlock now'); b.style.marginTop='8px';
    b.addEventListener('click',()=>{ closeSheet(); promptUnlock('Unlock your messages'); });
    ks.appendChild(document.createElement('br')); ks.appendChild(b);
  }
  $('#keyForget',body).addEventListener('click', async ()=>{
    if(!confirm('Remove the cached key from this device?\n\nYou will need your password to read DMs again here.')) return;
    await idbDel('priv:'+S.uid); S.priv=null; S.shared.clear();
    toast('Key removed from this device.','good'); closeSheet();
  });
  $('#keyReset',body).addEventListener('click', ()=>{ closeSheet(); promptUnlock('Reset your encryption key','reset'); });
  const meter=$('#pwMeter',body), hint=$('#pwHint',body);
  $('#pwNew',body).addEventListener('input', e=>{
    const s=pwStrength(e.target.value);
    meter.style.width=s.pct+'%'; meter.style.background=s.colour;
    hint.textContent=s.label; hint.className='help'+(s.pct<50?' warn':'');
  });
  $('#pwGo',body).addEventListener('click', ()=>changePassword(body));

  // expose for save
  body._getPhotos = ()=>pend;
  body._getLinks = ()=>links;
}

function pwStrength(p){
  if(!p) return {pct:0, colour:'var(--danger)', label:'At least '+MIN_PASSWORD+' characters.'};
  let score=0;
  if(p.length>=8) score+=1; if(p.length>=12) score+=1; if(p.length>=16) score+=1;
  if(/[a-z]/.test(p)&&/[A-Z]/.test(p)) score+=1;
  if(/\d/.test(p)) score+=1;
  if(/[^A-Za-z0-9]/.test(p)) score+=1;
  if(/^(?:\d+|[a-z]+)$/i.test(p)) score=Math.max(0,score-2);
  const pct=Math.min(100, score*17);
  const colour = pct<40?'var(--danger)':pct<70?'var(--warn)':'var(--green)';
  const label = pct<40?'Weak — this also protects your DM key, so it matters more than usual.'
              : pct<70?'Reasonable. Longer beats more symbols.'
              : 'Strong.';
  return {pct, colour, label};
}

async function changePassword(body){
  const note=$('#pwNote',body); note.className='note err';
  const oldP=$('#pwOld',body).value, a=$('#pwNew',body).value, b=$('#pwNew2',body).value;
  if(a.length<MIN_PASSWORD){ note.textContent='New password must be at least '+MIN_PASSWORD+' characters.'; return; }
  if(a!==b){ note.textContent='The two new passwords do not match.'; return; }
  if(a===oldP){ note.textContent='That is the same password.'; return; }
  const btn=$('#pwGo',body); btn.disabled=true;
  try{
    const cred = EmailAuthProvider.credential(auth.currentUser.email, oldP);
    await reauthenticateWithCredential(auth.currentUser, cred);

    if(SUBTLE && S.secret){
      let jwk;
      try{ jwk = await unwrapPrivateJwk(S.secret, oldP, S.uid); }
      catch(e){
        note.textContent='Your encryption key cannot be opened with this password (it was locked by an earlier one). Use Reset encryption key first, then change the password.';
        return;
      }
      const rewrapped = await wrapPrivateJwk(jwk, a, S.uid);
      const previous = S.secret;
      // 1. store the key re-locked under the NEW password, 2. change the password,
      // 3. if (2) fails put the old wrapping back, so the two can never end up out of step
      await setDoc(doc(db,'userSecrets',S.uid), {wrapped:rewrapped, updatedAt:serverTimestamp()});
      try{ await updatePassword(auth.currentUser, a); }
      catch(e){
        await setDoc(doc(db,'userSecrets',S.uid), {wrapped:previous, updatedAt:serverTimestamp()}).catch(()=>{});
        throw e;
      }
      S.secret = rewrapped;
    }else{
      await updatePassword(auth.currentUser, a);
    }
    note.className='note ok';
    note.textContent='Password updated. Your DM key was re-locked with it.';
    $('#pwOld',body).value=$('#pwNew',body).value=$('#pwNew2',body).value='';
    logLocal('crypto','Changed password and re-wrapped the DM key');
    const st=pwStrength(a);
    if(st.pct<40) flagPrivacy('weakpw-'+nowMs(),'high','Your new password is weak',
      'Your password is what locks your direct-message key. A weak one is the shortest path into your encrypted messages.');
  }catch(e){
    if(!(e.code==='auth/wrong-password'||e.code==='auth/invalid-credential')) D.err('prf.password', e);   // a mistyped current password is not a fault
    note.className='note err';
    note.textContent = e.code==='auth/wrong-password' || e.code==='auth/invalid-credential'
      ? 'Current password is not correct.'
      : e.code==='auth/weak-password' ? 'Firebase rejected that as too weak.'
      : 'Could not update: '+(e.code||e.message);
  }finally{ btn.disabled=false; }
}

async function saveProfile(close, body, btn){
  btn.disabled=true;
  try{
    const displayName=$('#stName',body).value.trim().slice(0,40);
    const status=$('#stStatus',body).value.trim().slice(0,80);
    const bio=$('#stBio',body).value.trim().slice(0,600);
    const moodSel=$('#stMoods .mood-btn.on',body);
    const mood = (moodSel && MOODS.includes(moodSel.dataset.m)) ? moodSel.dataset.m : null;
    const skill=$('#stSkill',body).value.trim().slice(0,40);
    const hobby=$('#stHobby',body).value.trim().slice(0,40);
    const nameFont=$('#stFont',body).value;
    const nameColor=$('#stColor',body).value;
    const links=body._getLinks();
    const pics=body._getPhotos();
    const newHandle=$('#stHandle',body).value.trim().toLowerCase();

    const patch = {displayName:displayName||null, status, bio, nameFont, nameColor, mood, skill, hobby,
      gameLinks:links.filter(l=>l.visibility==='everyone').slice(0,12).map(l=>({game:String(l.game).slice(0,28), handle:String(l.handle).slice(0,40), visibility:'everyone'}))};

    // handle change: claim the new handle, release the old one and update the profile in ONE batch,
    // so a half-finished rename can never leave a handle pointing at the wrong place
    const batch=writeBatch(db);
    if(newHandle && newHandle!==S.me.username){
      if(!/^[a-z0-9._-]{2,24}$/.test(newHandle)){
        toast('Handles use 2–24 lowercase letters, numbers, dot, underscore or hyphen.','bad',6000);
        btn.disabled=false; return;
      }
      const taken = await getDoc(doc(db,'usernames',newHandle));
      if(taken.exists() && taken.data().uid!==S.uid){
        toast('That handle is already taken.','bad'); btn.disabled=false; return;
      }
      batch.set(doc(db,'usernames',newHandle), {uid:S.uid, loginEmail:auth.currentUser.email});
      if(S.me.username) batch.delete(doc(db,'usernames',S.me.username));
      patch.username = newHandle;
    }
    // pictures go to avatars/{uid}. Both fields are always written, so the current values are read first (never overwrite
    // a picture the page could not load); the old copy on the public profile is cleared in the same commit.
    let outPics=null;
    if(pics.photo!==undefined || pics.photo2!==undefined){
      await loadAvatar(S.uid, true);
      const cur=S.avatars.get(S.uid);
      if(!cur || cur.failed){ toast('Could not read your current pictures, so they were not changed. Try again.','bad',6000); btn.disabled=false; return; }
      const base=resolveAvatar(cur, S.me.photo);
      outPics={ photo:pics.photo!==undefined?pics.photo:base.photo, photo2:pics.photo2!==undefined?pics.photo2:base.photo2 };
      batch.set(doc(db,'avatars',S.uid), {photo:outPics.photo, photo2:outPics.photo2, updatedAt:serverTimestamp()});
      if(S.me.photo) patch.photo=null;
    }
    // mutuals-only links and the availability window go to the private record (readable by mutual followers only)
    const privLinks=cleanLinks(links.filter(l=>l.visibility!=='everyone'));
    const avFrom=$('#stAvFrom',body).value, avTo=$('#stAvTo',body).value;
    const avail=(avFrom && avTo) ? cleanAvail({day:localDay(), from:avFrom, to:avTo, tz:-new Date().getTimezoneOffset()}) : null;
    batch.set(doc(db,'profilePrivate',S.uid), {links:privLinks, avail, updatedAt:serverTimestamp()});
    batch.update(doc(db,'users',S.uid), patch);
    await batch.commit();
    S.myPrivate={links:privLinks, avail};
    if(patch.username){
      toast('Handle changed — log in with @'+newHandle+' from now on.','good',7000);
      logLocal('social','Changed handle to @'+newHandle);
    }
    if(outPics){ S.avatars.set(S.uid, {...outPics, has:true}); repaintAvatars(S.uid); }
    S.me={...S.me, ...patch};
    paintMe(); renderDmList(); renderChatbar();
    S.privacyFlags.delete('links'); S.privacyFlags.delete('photo');
    scanProfilePrivacy();
    toast('Saved.','good');
    close();
  }catch(e){
    D.err('prf.save', e);
    toast('Save failed: '+(e.code||e.message),'bad',6000);
  }finally{ btn.disabled=false; }
}

/* client-side downscale + EXIF strip (12) */
function shrinkImage(file, px){
  return new Promise((res,rej)=>{
    const fr=new FileReader();
    fr.onerror=()=>rej(new Error('read'));
    fr.onload=()=>{
      const img=new Image();
      img.onerror=()=>rej(new Error('decode'));
      img.onload=()=>{
        const c=document.createElement('canvas'); c.width=px; c.height=px;
        const ctx=c.getContext('2d');
        const side=Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width-side)/2, (img.height-side)/2, side, side, 0, 0, px, px);
        let q=0.8, out=c.toDataURL('image/jpeg', q);
        while(out.length>60000 && q>0.35){ q-=0.1; out=c.toDataURL('image/jpeg', q); }
        res(out);
      };
      img.src=fr.result;
    };
    fr.readAsDataURL(file);
  });
}
