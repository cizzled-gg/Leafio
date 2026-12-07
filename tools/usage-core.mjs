// Estimates how much of the free database the app uses (A1, v1.7.0). Pure logic over a small "source" interface so it can be tested
// without Firebase. The owner's `node create-user.js usage` supplies a real source; tests/usage-core.test.mjs supplies a fake.
//
// source = {
//   count(path, where?)  -> number of documents (where = [field, op, value]); path may be 'group:<id>' for a collection group
//   sample(path, n)      -> up to n documents' data (plain objects)
//   get(path)            -> one document's data or null
//   list(path)           -> document ids under a collection, including ids that exist only as parents of subcollections
//   uids()               -> every account id
// }
// Everything returned is an ESTIMATE: document size is the JSON length plus a fixed overhead per document; Firestore also stores index
// entries, so the real figure is higher. The sheet says so. No document text is ever copied into the result: numbers and fixed ids only.
import { USAGE_AREAS } from '../public/leafio-safe.js';

export const DOC_OVERHEAD = 100;      // bytes added per document (name + bookkeeping, rounded); see the sheet's wording "estimates"
export const SAMPLE = 25;             // documents read per collection to learn the average size
export const MAX_PEOPLE = 500;        // per-person numbers are written for at most this many accounts
export const DM_SAMPLE_THREADS = 4;   // threads sampled to learn the average direct-message size

export const docBytes = d => { try { return JSON.stringify(d ?? {}).length + DOC_OVERHEAD; } catch (_) { return DOC_OVERHEAD; } };
const avg = list => list.length ? list.reduce((s, d) => s + docBytes(d), 0) / list.length : 0;

// Public areas: each is a list of collection paths measured the same way (count x sampled average).
const PLAIN = {
  profiles: ['users', 'usernames', 'profilePrivate', 'presence'],
  pictures: ['avatars'],
  keys: ['userSecrets'],
  follows: ['follows', 'followRequests'],
  public: ['rooms/everyone/messages', 'rooms/everyone/reactions', 'group:votes'],
  private: ['userState', 'group:items'],
  logs: ['deletionLog', 'diag']
};

export async function measureUsage(src, { limitBytes = 1073741824 } = {}) {
  const skipped = [];
  const safe = async (label, fn, fallback) => { try { return await fn(); } catch (e) { skipped.push(label); return fallback; } };
  const areas = [];

  // one collection: count x average of a sample
  const part = async path => safe(path, async () => {
    const c = await src.count(path);
    if (!c) return { docs: 0, bytes: 0, avg: 0 };
    const s = await src.sample(path, Math.min(c, SAMPLE));
    const a = avg(s);
    return { docs: c, bytes: Math.round(a * c), avg: a };
  }, { docs: 0, bytes: 0, avg: 0 });

  for (const id of Object.keys(PLAIN)) {
    let docs = 0, bytes = 0;
    for (const p of PLAIN[id]) { const r = await part(p); docs += r.docs; bytes += r.bytes; }
    areas.push({ id, docs, bytes });
  }

  // direct messages live in one sub-collection per pair of people: count them all, learn the average size from a few threads
  const threads = await safe('dms', () => src.list('dms'), []);
  let msgCount = 0, reactCount = 0;
  const sizes = [];
  for (const [i, t] of threads.entries()) {
    const m = await safe('dms/' + t + '/messages', () => src.count('dms/' + t + '/messages'), 0);
    const r = await safe('dms/' + t + '/reactions', () => src.count('dms/' + t + '/reactions'), 0);
    msgCount += m; reactCount += r;
    if (m && i < DM_SAMPLE_THREADS) sizes.push(...await safe('dms/' + t + '/messages', () => src.sample('dms/' + t + '/messages', Math.min(m, SAMPLE)), []));
  }
  const dmAvg = avg(sizes);
  // reactions and the thread documents themselves are tiny: a flat 250 bytes each
  areas.push({ id: 'dms', docs: msgCount + reactCount + threads.length, bytes: Math.round(dmAvg * msgCount + (reactCount + threads.length) * 250) });

  const usedBytes = areas.reduce((s, a) => s + a.bytes, 0);
  const docs = areas.reduce((s, a) => s + a.docs, 0);
  const totals = { limitBytes, usedBytes, docs, areas, skipped: [...new Set(skipped)] };

  // ---- per person: only their own counts times the averages, never anyone else's content ----
  const pubAvg = (await part('rooms/everyone/messages')).avg;
  const perUser = {};
  const uids = (await safe('accounts', () => src.uids(), [])).slice(0, MAX_PEOPLE);
  for (const u of uids) {
    const messages = await safe('rooms/everyone/messages by person', () => src.count('rooms/everyone/messages', ['uid', '==', u]), 0);
    let dmMessages = 0;
    for (const t of threads) {
      if (!t.split('_').includes(u)) continue;
      dmMessages += await safe('dms by person', () => src.count('dms/' + t + '/messages', ['uid', '==', u]), 0);
    }
    const one = async p => { const d = await safe(p.split('/')[0], () => src.get(p), null); return d ? docBytes(d) : 0; };
    const pictureBytes = await one('avatars/' + u);
    const profileBytes = (await one('users/' + u)) + (await one('profilePrivate/' + u)) + (await one('userSecrets/' + u));
    const messageBytes = Math.round(messages * pubAvg), dmB = Math.round(dmMessages * dmAvg);
    perUser[u] = { messages, messageBytes, dmMessages, dmBytes: dmB, pictureBytes, profileBytes, totalBytes: messageBytes + dmB + pictureBytes + profileBytes };
  }
  totals.skipped = [...new Set(skipped)];
  for (const a of areas) if (!(a.id in USAGE_AREAS)) throw new Error('usage area without a label: ' + a.id);   // keeps the sheet and this file in step
  return { totals, perUser };
}
