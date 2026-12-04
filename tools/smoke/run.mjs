// Load-time smoke test of public/app.js under a stubbed Firebase SDK and a fake DOM. NOT a browser test.
// It proves the module evaluates and boot() runs without a ReferenceError/TypeError against inert stubs.
//   node tools/smoke/run.mjs                 # logged-out path
//   SMOKE_USER=1 node tools/smoke/run.mjs    # a signed-in member: runs boot()
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
const appUrl = new URL('../../public/app.js', import.meta.url);
const tmpUrl = new URL('../../public/.app_smoke.mjs', import.meta.url);
let appSrc = readFileSync(appUrl, 'utf8').replace(/import \{([^}]*)\} from "https:\/\/www\.gstatic\.com\/firebasejs\/[^"]*";\n/g,
  (m, names) => 'const {' + names.replace(/\s+/g, ' ').split(',').map(x => x.trim()).filter(Boolean).join(',') + '} = globalThis.__fb;\n');
writeFileSync(tmpUrl, appSrc);
const fake = (name='x') => new Proxy(function(){}, {
  get:(t,k)=> k===Symbol.toPrimitive ? ()=>'' : k==='length' ? 0 : k===Symbol.iterator ? function*(){} : k==='then' ? undefined : fake(String(k)),
  set:()=>true, apply:()=>fake(name+'()'), construct:()=>fake(name+'new'), has:()=>true });
const calls=[];
// the SDK's async calls return real promises (the page chains .then on getDoc), so the stand-ins must too
const ASYNC = new Set(['getDoc','getDocs','setDoc','updateDoc','addDoc','deleteDoc']);
const fn = n => (...a)=>{ calls.push(n); return ASYNC.has(n) ? Promise.resolve(fake(n)) : fake(n); };
const names = new Proxy({}, { get:(t,k)=> k==='initializeApp'? ()=>fake('app') : k==='onAuthStateChanged' ? (a,cb)=>{ setTimeout(()=>cb(process.env.SMOKE_USER ? {uid:'uidA', email:'a@wire.local', getIdTokenResult: async()=>({claims:{member:true}})} : null),0); return ()=>{}; } : k==='initializeAuth' ? ()=>({currentUser:null}) : k==='getFirestore' ? ()=>fake('db') : k==='serverTimestamp' ? ()=>'TS' : k==='Timestamp' ? {now:()=>({toMillis:()=>Date.now()}), fromMillis:m=>({toMillis:()=>m})} : fn(String(k)) });
globalThis.__fb = names;
const el = () => fake('el');
globalThis.document = new Proxy({}, { get:(t,k)=> k==='querySelector'||k==='getElementById' ? ()=>el() : k==='querySelectorAll' ? ()=>[] : k==='createElement'||k==='createTextNode' ? ()=>el() : k==='body'||k==='documentElement'||k==='head' ? el() : k==='addEventListener' ? ()=>{} : fake('doc') });
globalThis.window = globalThis;
globalThis.addEventListener = ()=>{};
globalThis.matchMedia = ()=>({matches:false, addEventListener(){}});
try{ Object.defineProperty(globalThis,'navigator',{value:{clipboard:{}, userAgent:'smoke'}, configurable:true}); }catch(_){}
try{ Object.defineProperty(globalThis,'location',{value:{href:'https://x/', protocol:'https:', hostname:'x', origin:'https://x', hash:'', reload(){}}, configurable:true}); }catch(_){}
globalThis.indexedDB = { open(){ const r={}; setTimeout(()=>{ r.result={ objectStoreNames:{contains:()=>true}, createObjectStore(){}, transaction:()=>({objectStore:()=>({get:()=>{const q={};setTimeout(()=>q.onsuccess&&q.onsuccess(),0);return q}, put:()=>{const q={};setTimeout(()=>q.onsuccess&&q.onsuccess(),0);return q}, delete:()=>{const q={};setTimeout(()=>q.onsuccess&&q.onsuccess(),0);return q}}), set oncomplete(f){setTimeout(f,0)} }) }; r.onsuccess&&r.onsuccess({target:r}); },0); return r; } };
globalThis.requestAnimationFrame = f=>setTimeout(f,0);
globalThis.getComputedStyle = ()=>({});
globalThis.Image = class{};
globalThis.FileReader = class{};
globalThis.setInterval = ()=>0;
process.on('unhandledRejection', e=>{ console.log('UNHANDLED REJECTION:', e && e.stack || e); process.exitCode=2; });
process.on('uncaughtException', e=>{ console.log('UNCAUGHT:', e && e.stack || e); process.exitCode=2; });
try { await import(tmpUrl.href); } finally { try { unlinkSync(tmpUrl); } catch (_) {} }
await new Promise(r=>setTimeout(r,300));
console.log('SMOKE OK (' + (process.env.SMOKE_USER ? 'signed-in member' : 'logged out') + '); firebase calls seen:', [...new Set(calls)].slice(0,12).join(','));
process.exit(process.exitCode||0);
