// Cross-check: what the PAGE actually writes and reads (logged by the Firebase stand-in during the browser suite)
// against what firestore.rules says it will ACCEPT.
//
// WHY: the browser suite runs against a stand-in with no rules, so a page that writes a field the rules do not list, forgets a field
// the rules require, sends the client clock where the rules demand server time, or touches a collection the rules deny, passes every
// browser check and then fails only on real Firebase. This tool finds that class of bug without the emulator.
//
// WHAT IT IS NOT: it does not evaluate rules. It reads firestore.rules as text and checks NECESSARY conditions only:
//   1. a rule exists for the path and operation, and is not `if false`;
//   2. written/changed top-level keys appear in a `keys().hasOnly([...])` / `changed().hasOnly([...])` list of that statement;
//   3. keys in `keys().hasAll([...])` are present on a create;
//   4. fields the rules compare with `== request.time` are written with serverTimestamp();
//   5. top-level `field.matches('re')` and `field in ['a','b']` constraints hold for the written value.
// Passing this does NOT mean Firebase accepts the write (membership claims, follow edges, field values, sizes are not checked).
// `npm run test:rules` in the emulator remains the real test. Usage: node tools/rules-shape.mjs writes.json [reads.json]
import { readFileSync } from 'node:fs';

/* ---------------- 1. read firestore.rules: just enough of the language ---------------- */
function stripComments(src) {                                   // string-aware: 'https://...' must survive
  let out = '', q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { out += c; if (c === '\\') out += src[++i] ?? ''; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; out += c; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    out += c;
  }
  return out;
}
function closeIdx(s, open) {                                    // index of the } matching the { at `open`, ignoring braces inside strings
  let d = 0, q = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '{') d++; else if (c === '}' && --d === 0) return i;
  }
  throw new Error('firestore.rules: unbalanced braces');
}
function endStmt(s, from) {                                     // index of the ; that ends a statement, ignoring ; inside strings
  let q = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === ';') return i;
  }
  throw new Error('firestore.rules: statement without ;');
}
function parseBlock(src, node, fns) {
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (i >= src.length) break;
    const rest = src.slice(i); let m;
    if ((m = rest.match(/^rules_version\s*=\s*'[^']*'\s*;/))) i += m[0].length;
    else if ((m = rest.match(/^service\s+[\w.]+\s*\{/))) { const open = i + m[0].length - 1, close = closeIdx(src, open); parseBlock(src.slice(open + 1, close), node, fns); i = close + 1; }
    else if ((m = rest.match(/^match\s+(\S+)\s*\{/))) {
      const open = i + m[0].length - 1, close = closeIdx(src, open);
      const kid = { path: m[1], allows: [], kids: [] }; parseBlock(src.slice(open + 1, close), kid, fns); node.kids.push(kid); i = close + 1;
    } else if ((m = rest.match(/^function\s+(\w+)\s*\(([^)]*)\)\s*\{/))) {
      const open = i + m[0].length - 1, close = closeIdx(src, open);
      fns[m[1]] = src.slice(open + 1, close).replace(/^\s*return\s+/, '').replace(/;\s*$/, ''); i = close + 1;
    } else if ((m = rest.match(/^allow\s+([a-z,\s]+?)\s*:\s*if\s+/))) {
      const from = i + m[0].length, end = endStmt(src, from);
      node.allows.push({ ops: m[1].split(',').map(x => x.trim()), expr: src.slice(from, end).trim() }); i = end + 1;
    } else throw new Error('firestore.rules: unrecognised syntax near: ' + rest.slice(0, 50).replace(/\s+/g, ' '));
  }
}
const expand = (expr, fns, seen = new Set()) => {              // append the bodies of user functions the expression calls
  let out = expr;
  for (const m of expr.matchAll(/\b(\w+)\s*\(/g)) if (fns[m[1]] !== undefined && !seen.has(m[1])) { seen.add(m[1]); out += ' ' + expand(fns[m[1]], fns, seen); }
  return out;
};
export function parseRules(text) {
  const root = { path: '', allows: [], kids: [] }, fns = {};
  parseBlock(stripComments(text), root, fns);
  const nodes = [];
  (function walk(n, prefix) {
    for (const k of n.kids) {
      const full = (prefix + k.path).replace(/^\/databases\/\{database\}\/documents/, '');
      if (k.allows.length) nodes.push({ full, re: pathRe(full), allows: k.allows });
      walk(k, prefix + k.path);
    }
  })(root, '');
  return { nodes, fns };
}
const pathRe = p => new RegExp('^' + p.split('/').filter(Boolean).map(seg => /^\{.*=\*\*\}$/.test(seg) ? '.+' : /^\{.*\}$/.test(seg) ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '$');

/* ---------------- 2. facts about one `allow` statement ---------------- */
const strs = t => [...t.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(x => x[1]);
const unesc = s => s.replace(/\\(.)/g, '$1');
function facts(expr, fns) {
  const t = expand(expr, fns);
  const all = (re, f) => [...t.matchAll(re)].map(f);
  return {
    isFalse: expr.trim() === 'false',
    full: all(/request\.resource\.data\.keys\(\)\.hasOnly\(\[([^\]]*)\]\)/g, m => strs(m[1])).flat(),
    chg: all(/changed\(\)\.hasOnly\(\[([^\]]*)\]\)/g, m => strs(m[1])).flat(),
    req: all(/request\.resource\.data\.keys\(\)\.hasAll\(\[([^\]]*)\]\)/g, m => strs(m[1])).flat(),
    time: [...new Set(all(/request\.resource\.data\.(\w+)\s*==\s*request\.time/g, m => m[1]))],
    matches: all(/request\.resource\.data\.(\w+)\.matches\('((?:[^'\\]|\\.)*)'\)/g, m => [m[1], unesc(m[2])]),
    inList: all(/request\.resource\.data\.(\w+)\s+in\s+\[([^\]]*)\]/g, m => [m[1], strs(m[2])]),
  };
}
const grants = (a, op) => a.ops.includes(op) || (a.ops.includes('read') && (op === 'get' || op === 'list')) || (a.ops.includes('write') && ['create', 'update', 'delete'].includes(op));

/* ---------------- 3. check one logged operation ---------------- */
const isSrv = v => v && typeof v === 'object' && v.__sentinel === 'ts';
const isDel = v => v && typeof v === 'object' && v.__sentinel === 'del';
function problemsFor(f, op, w) {
  if (f.isFalse) return [`rules say \`if false\` for ${op}`];
  const data = w.data || {}, out = [];
  const present = Object.keys(data).filter(k => !isDel(data[k]));
  const touched = op === 'update' ? [...new Set(Object.keys(data).map(k => k.split('.')[0]))] : present;   // update: deleteField() keys count as changed
  const allowed = new Set(op === 'create' ? f.full : [...f.full, ...f.chg]);
  if (allowed.size) for (const k of touched) if (!allowed.has(k)) out.push(`writes key "${k}" which the rule's key list does not include`);
  if (op === 'create' && !w.merge) for (const k of f.req) if (!present.includes(k)) out.push(`creates without required key "${k}"`);
  for (const k of f.time) if (k in data && !isSrv(data[k]) && !isDel(data[k])) out.push(`"${k}" must be serverTimestamp() (rule requires == request.time)`);
  for (const [k, re] of f.matches) if (typeof data[k] === 'string' && !new RegExp('^(?:' + re + ')$').test(data[k])) out.push(`"${k}" does not match the rule's pattern ${re}`);
  for (const [k, list] of f.inList) if (k in data && data[k] !== null && !isDel(data[k]) && typeof data[k] !== 'object' && !list.includes(String(data[k]))) out.push(`"${k}" = ${JSON.stringify(data[k])} is not in the rule's allowed list`);
  return out;
}
function check(model, op, path, w) {                            // -> { problems, unkeyed? }; passes if ANY matching allow statement passes (rules OR them)
  const hits = model.nodes.filter(n => n.re.test(path));
  if (!hits.length) return { problems: [`no rule matches ${path} (default deny)`] };
  let best = null;
  for (const n of hits) for (const a of n.allows) {
    if (!grants(a, op)) continue;
    const f = facts(a.expr, model.fns), p = problemsFor(f, op, w || {});
    if (!p.length) return { problems: [], unkeyed: !f.isFalse && !f.full.length && !f.chg.length ? n.full : null };   // no key list to check against
    if (!best || p.length < best.length) best = p;
  }
  return { problems: best || [`rules grant no \`${op}\` on ${path}`] };
}

/** writes: [{op:'set'|'add'|'update'|'delete', path, data, merge}], reads: [{kind:'get'|'list', path}] */
export function checkRules(rulesText, writes, reads = []) {
  const model = parseRules(rulesText), found = new Map(), unkeyed = new Set();
  const note = (msg, where) => found.set(msg + ' @ ' + where, (found.get(msg + ' @ ' + where) || 0) + 1);
  for (const w of writes) {
    const ops = w.op === 'add' ? ['create'] : w.op === 'update' ? ['update'] : w.op === 'delete' ? ['delete'] : ['create', 'update'];   // set: the page cannot know whether the doc exists
    let best = null;
    const score = ps => ps.length + (ps.some(p => /if false|grant no|no rule matches/.test(p)) ? 100 : 0);   // report a real constraint failure in preference to "that operation is denied"
    for (const op of ops) { const r = check(model, op, w.path, w); if (r.unkeyed) unkeyed.add(`${op} ${r.unkeyed}`); if (!r.problems.length) { best = null; break; } if (!best || score(r.problems) < score(best)) best = r.problems; }
    if (best) for (const p of best) note(p, `${w.op} ${w.path.replace(/\/auto[a-z0-9]+/g, '/<auto>')}`);
  }
  for (const r of reads) {
    const p = r.kind === 'list' ? r.path + '/_' : r.path;
    const res = check(model, r.kind, p, null);
    if (res.problems.length) note(res.problems[0], `${r.kind} ${r.path}`);
  }
  const problems = [...found].map(([k, n]) => k + (n > 1 ? ` (x${n})` : ''));
  return { problems, stats: { writes: writes.length, reads: reads.length, rulePaths: model.nodes.length }, unkeyed: [...unkeyed] };
}

if (process.argv[1] && process.argv[1].endsWith('rules-shape.mjs') && process.argv[2]) {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  const w = JSON.parse(readFileSync(process.argv[2], 'utf8')), r = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : [];
  const rep = checkRules(rules, w, r);
  console.log(`${rep.stats.writes} writes, ${rep.stats.reads} reads checked against ${rep.stats.rulePaths} rule paths`);
  for (const p of rep.problems) console.log('PROBLEM ' + p);
  process.exit(rep.problems.length ? 1 : 0);
}
