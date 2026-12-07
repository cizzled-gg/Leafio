// node tools/gen-error-codes.mjs   -> writes docs/ERROR_CODES.md from public/leafio-diag.js (the single source of truth). tests/diag.test.mjs fails if the file is stale.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITES, CAUSES, AREAS, APP_VERSION } from '../public/leafio-diag.js';

export function render() {
  const rows = (entries) => entries.map(([code, title, hint, id]) => `| \`${code}\` | ${title}${id ? ` <br><sub>\`${id}\`</sub>` : ''} | ${hint} |`).join('\n');
  const out = [];
  out.push('# Leafio error codes', '',
    `Generated from \`public/leafio-diag.js\` for app version ${APP_VERSION}. **Do not edit by hand** (\`node tools/gen-error-codes.mjs\`). Codes are forever: new ones are added at the end of an area, none is renumbered or reused.`, '',
    'A problem has up to two codes: the **place** it happened (a "site", numbered 101 and up) and the **reason** (a "cause", numbered 001 to 099). Example: `LF-MSG-102 / LF-DB-001` means "sending a message failed because the database refused it".', '',
    'Before sign-in nothing can be reported, so the login page shows the codes for the person to read out. After sign-in, reports are sealed to the owner key and appear under Settings > Diagnostics (owner only). See `docs/CHANGES.md` (v1.7.0) for what a report may contain.', '');
  for (const [area, name] of Object.entries(AREAS)) {
    const causes = Object.entries(CAUSES).filter(([c]) => c.startsWith('LF-' + area + '-')).map(([c, v]) => [c, v[0], v[1]]);
    const sites = Object.entries(SITES).filter(([, v]) => v[0].startsWith('LF-' + area + '-')).map(([id, v]) => [v[0], v[1], v[2], id]).sort((a, b) => a[0].localeCompare(b[0]));
    if (!causes.length && !sites.length) continue;
    out.push(`## ${area}: ${name}`, '', '| Code | What | What it usually means |', '|---|---|---|');
    if (causes.length) out.push(rows(causes.sort((a, b) => a[0].localeCompare(b[0]))));
    if (sites.length) out.push(rows(sites));
    out.push('');
  }
  return out.join('\n');
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { writeFileSync(new URL('../docs/ERROR_CODES.md', import.meta.url), render()); console.log('docs/ERROR_CODES.md written'); }
