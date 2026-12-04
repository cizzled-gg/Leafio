// Writes public/leafio-emoji.js. Run:  node tools/gen-emoji.mjs   (Node 20+; needs ICU emoji data, which Node ships)
// Why generated: the picker list must be (a) valid emoji (b) short enough for the rules cap (emoji <= 16 characters)
// (c) old enough that a low-end phone can draw it. Rules for (c): nothing newer than Emoji 11.0 (2018). Newer ones show as an empty box on
// older Android / Windows 10. The data is committed as plain text so the browser does no generation work.
// Hand edits to leafio-emoji.js are lost on the next run: change the ranges below instead.
import { writeFileSync } from 'node:fs';

const SKIN = [0x1F3FB, 0x1F3FF];
// blocks of emoji newer than 11.0, never used (the unit test checks the shipped file against the same list)
export const TOO_NEW = [[0x1FA70, 0x1FAFF], [0x1F7E0, 0x1F7EB], [0x1F90C, 0x1F90F], [0x1F93F, 0x1F93F], [0x1F971, 0x1F971], [0x1F977, 0x1F979],
  [0x1F97B, 0x1F97B], [0x1F9A5, 0x1F9B4], [0x1F9BA, 0x1F9BF], [0x1F9C3, 0x1F9CF], [0x1F9D1, 0x1F9D1], [0x1F6D5, 0x1F6D7], [0x1F6FA, 0x1F6FC]];
const tooNew = cp => TOO_NEW.some(([a, b]) => cp >= a && cp <= b);

const R = (a, b = a) => [a, b];
const GROUPS = [
  ['smileys', 'Smileys', '😀', [R(0x1F600, 0x1F637), R(0x1F641, 0x1F644), R(0x1F910, 0x1F915), R(0x1F917), R(0x1F920, 0x1F92F), R(0x1F970), R(0x1F973, 0x1F976), R(0x1F97A),
    R(0x1F9D0), R(0x1F608), R(0x1F47F), R(0x1F480), R(0x1F47B), R(0x1F47D), R(0x1F47E), R(0x1F916), R(0x1F4A9), R(0x1F63A, 0x1F640)]],
  ['people', 'People and hands', '🙌', [R(0x1F446, 0x1F450), R(0x270A, 0x270D), R(0x261D), R(0x1F64B, 0x1F64F), R(0x1F918, 0x1F91F), R(0x1F932, 0x1F933), R(0x1F485), R(0x1F4AA),
    R(0x1F440, 0x1F445), R(0x1F9E0), R(0x1F9B5, 0x1F9B7), R(0x1F464, 0x1F478), R(0x1F481, 0x1F483), R(0x1F486, 0x1F487), R(0x1F6B6), R(0x1F3C3), R(0x1F9D2, 0x1F9DF),
    R(0x1F9B8, 0x1F9B9), R(0x1F647), R(0x1F926), R(0x1F937)]],
  ['hearts', 'Hearts and symbols', '❤️', [R(0x2764), R(0x1F493, 0x1F49F), R(0x1F48B, 0x1F48C), R(0x1F4A2), R(0x1F4A4, 0x1F4A8), R(0x1F4AB, 0x1F4AF), R(0x2728), R(0x2B50), R(0x1F31F, 0x1F320),
    R(0x2705), R(0x274C), R(0x274E), R(0x2753, 0x2757), R(0x203C), R(0x2049), R(0x26A0), R(0x1F6AB), R(0x26D4), R(0x2B55), R(0x1F51E), R(0x2795, 0x2797), R(0x2714), R(0x2716),
    R(0x2648, 0x2653), R(0x1F52F), R(0x1F534, 0x1F53D), R(0x2B1B, 0x2B1C), R(0x1F4A0), R(0x1F194), R(0x1F195, 0x1F19A), R(0x1F170, 0x1F171), R(0x1F17E, 0x1F17F), R(0x1F18E),
    R(0x2733, 0x2734), R(0x2747), R(0x267B), R(0x269C), R(0x1F530, 0x1F531), R(0x1F4DB), R(0x1F500, 0x1F50A)]],
  ['nature', 'Animals and nature', '🐻', [R(0x1F400, 0x1F43F), R(0x1F980, 0x1F991), R(0x1F992, 0x1F997), R(0x1F998, 0x1F9A2), R(0x1F577, 0x1F578), R(0x1F54A), R(0x1F330, 0x1F335),
    R(0x1F337, 0x1F344), R(0x1F490), R(0x1F300, 0x1F31E), R(0x2600, 0x2604), R(0x26C4, 0x26C5), R(0x26C8), R(0x2614), R(0x2744), R(0x1F525), R(0x1F4A7), R(0x26A1)]],
  ['food', 'Food and drink', '🍕', [R(0x1F345, 0x1F37F), R(0x1F950, 0x1F96B), R(0x1F336), R(0x1F32D, 0x1F32F), R(0x1F9C0, 0x1F9C2), R(0x2615), R(0x1F95B, 0x1F95F)]],
  ['activity', 'Activities', '⚽', [R(0x26BD, 0x26BE), R(0x1F3A0, 0x1F3CA), R(0x1F3CB, 0x1F3CE), R(0x1F3CF, 0x1F3D3), R(0x1F3F8, 0x1F3F9), R(0x1F94A, 0x1F94B), R(0x1F93A), R(0x1F93C, 0x1F93E),
    R(0x1F945), R(0x1F947, 0x1F949), R(0x1F0CF), R(0x1F004), R(0x1F3B4), R(0x1F9E9), R(0x265F), R(0x1F94D, 0x1F94F)]],
  ['travel', 'Travel and places', '🚀', [R(0x1F680, 0x1F6C5), R(0x1F6D0, 0x1F6D2), R(0x1F6E0, 0x1F6E5), R(0x1F6E9), R(0x1F6EB, 0x1F6EC), R(0x1F6F0), R(0x1F6F3, 0x1F6F9), R(0x2708), R(0x1F3E0, 0x1F3F0),
    R(0x1F3D4, 0x1F3DF), R(0x26F0, 0x26FA), R(0x1F5FA, 0x1F5FF), R(0x1F30B, 0x1F30F), R(0x1F3A0)]],
  ['objects', 'Objects', '💡', [R(0x1F4A1), R(0x1F4B0, 0x1F4B8), R(0x1F4BA, 0x1F4FC), R(0x1F4FF), R(0x1F50B, 0x1F52E), R(0x1F5A5), R(0x1F5A8), R(0x1F5B1), R(0x231A, 0x231B), R(0x2328), R(0x23F0, 0x23F3),
    R(0x260E), R(0x2692, 0x2699), R(0x26CF), R(0x2709), R(0x270F), R(0x2712), R(0x2702), R(0x1F9EA, 0x1F9EC), R(0x1F9E2, 0x1F9E8), R(0x1F9EF), R(0x1F9F0, 0x1F9F8), R(0x1F9FA, 0x1F9FF),
    R(0x1F451, 0x1F462), R(0x1F576), R(0x1F97C, 0x1F97F), R(0x1F3BA, 0x1F3BC)]]
];

const isRGI = s => /^\p{RGI_Emoji}$/v.test(s);
function expand(ranges, seen) {
  const out = [];
  for (const [a, b] of ranges) for (let cp = a; cp <= b; cp++) {
    if (cp >= SKIN[0] && cp <= SKIN[1]) continue;
    if (tooNew(cp)) continue;
    let s = String.fromCodePoint(cp);
    if (!/\p{Emoji}/u.test(s)) continue;
    if (!/\p{Emoji_Presentation}/u.test(s)) s += '\uFE0F';   // text-style by default: ask for the picture form
    if (!isRGI(s) || s.length > 8 || seen.has(s)) continue;
    seen.add(s); out.push(s);
  }
  return out;
}

const seen = new Set();
// the old 12 quick reactions first (their order is kept); 🤌 🫶 🥲 of the old list are gone: newer than 11.0
const QUICK = ['👍', '👎', '❤️', '🔥', '😂', '😮', '😢', '🎉', '👀', '🙏', '💯', '✅'];
for (const q of QUICK) { if (!isRGI(q)) throw new Error('bad quick emoji ' + q); }
const cats = GROUPS.map(([id, label, icon, ranges]) => ({ id, label, icon, list: expand(ranges, new Set()) }));
// across categories keep the first appearance only
for (const c of cats) c.list = c.list.filter(e => !seen.has(e) && (seen.add(e), true));

const lines = [];
lines.push(`/* Emoji for the picker and for reactions. GENERATED by tools/gen-emoji.mjs: do not edit by hand (change the ranges there).
   Every entry is a valid RGI emoji, at most ${8} UTF-16 units (the rules cap an emoji at 16 characters), and not newer than Emoji 11.0 so that low-end phones can draw it.
   Flags and skin-tone variants are left out on purpose (flags draw as two letters on Windows; variants would triple the list). */`);
lines.push(`export const EMOJI_CAP = 16;      // firestore.rules: reaction "emoji" is at most 16 characters`);
lines.push(`export const RECENT_MAX = 24;`);
lines.push(`const S = t => t.split(' ');`);
lines.push(`export const QUICK = S(${JSON.stringify(QUICK.join(' '))});`);
lines.push(`export const CATEGORIES = [`);
for (const c of cats) lines.push(`  { id: ${JSON.stringify(c.id)}, label: ${JSON.stringify(c.label)}, icon: ${JSON.stringify(c.icon)}, list: S(${JSON.stringify(c.list.join(' '))}) },`);
lines.push(`];`);
lines.push(`/* usable as a reaction or in a message: a non-empty string within the rules cap */`);
lines.push(`export const isReactable = e => typeof e === 'string' && e.length > 0 && e.length <= EMOJI_CAP;`);
lines.push(`/* most-recent-first list without duplicates, capped */`);
lines.push(`export const addRecent = (list, e, max = RECENT_MAX) => isReactable(e) ? [e, ...list.filter(x => x !== e)].slice(0, max) : list.slice(0, max);`);
lines.push(`export const countAll = () => new Set([...QUICK, ...CATEGORIES.flatMap(c => c.list)]).size;`);
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) writeFileSync(new URL('../public/leafio-emoji.js', import.meta.url), lines.join('\n') + '\n');
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) console.log(cats.map(c => c.id + ':' + c.list.length).join('  '), ' total', cats.reduce((n, c) => n + c.list.length, 0));
