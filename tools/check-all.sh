#!/usr/bin/env bash
# Everything that can be checked without Firebase tooling or network (step 5 needs Playwright + Chromium).
# Locally a missing type checker / browser is reported as SKIPPED; with CI=true (GitHub Actions sets it) a skip is a FAILURE,
# because a check that silently does not run is worse than none (that is how the Mk 2.3 load-time crash got through).
# Run in full on 2026-11-29: it found the module-load crash fixed in Mk 2.3.1 (see docs/CHANGES.md). Run it first in a fresh checkout.
#   TSC=/path/to/typescript/bin/tsc  (default: `tsc` on PATH, else the sandbox location /opt/npm-tools/...)
set -u
cd "$(dirname "$0")/.."
fail=0
echo "== 1. syntax of every module, script and test"
for f in public/*.js create-user.js tools/*.mjs tools/smoke/*.mjs tests/*.mjs; do
  cp "$f" /tmp/_chk.mjs && node --check /tmp/_chk.mjs || { echo "SYNTAX FAIL $f"; fail=1; }
done
bash -n tools/setup-preview.sh || { echo "SYNTAX FAIL tools/setup-preview.sh"; fail=1; }
echo "== 2. unit + end-to-end tests (no network)"
node --test tests/crypto.test.mjs tests/safe.test.mjs tests/idle.test.mjs tests/theme.test.mjs tests/rules-shape.test.mjs tests/probe.test.mjs tests/setup-preview.test.mjs tests/migrate-avatars.test.mjs tests/emoji.test.mjs tests/create-user-warn.test.mjs tests/render-plan.test.mjs tests/usage-core.test.mjs tests/usage-safe.test.mjs tests/diag.test.mjs tests/incognito.test.mjs tests/lag-guard.test.mjs || fail=1
echo "== 3. undefined names + use-before-declaration (TypeScript checker; ONLY 'clipboardData' on window is expected)"
TSC="${TSC:-$(command -v tsc || true)}"
[ -z "$TSC" ] && [ -f node_modules/typescript/bin/tsc ] && TSC=node_modules/typescript/bin/tsc
[ -z "$TSC" ] && [ -f /opt/npm-tools/node_modules/typescript/bin/tsc ] && TSC=/opt/npm-tools/node_modules/typescript/bin/tsc
[ -n "$TSC" ] && TSC="$(cd "$(dirname "$TSC")" && pwd)/$(basename "$TSC")"   # absolute: the checker is run from inside public/ (a relative path used to break there: found by the owner's first Codespace run)
if [ -z "$TSC" ]; then
  echo "SKIPPED: typescript not found (npm i -D typescript)"; [ "${CI:-}" = "true" ] && fail=1
else
  tsout=$( cd public && node "$(cd "$(dirname "$TSC")" && pwd)/$(basename "$TSC")" --allowJs --checkJs --noEmit --target es2022 --module esnext --moduleResolution bundler \
      --lib es2022,dom,dom.iterable --skipLibCheck app.js leafio-crypto.js leafio-safe.js leafio-idle.js leafio-theme.js leafio-diag.js 2>&1 )
  # TS2307 for the https://www.gstatic.com/... imports is expected; only a crash of the checker itself counts here
  if echo "$tsout" | grep -qE "^node:|Error: Cannot find module|ENOENT|command not found" || ! echo "$tsout" | grep -q "error TS"; then echo "TYPE CHECKER DID NOT RUN:"; echo "$tsout" | head -5; fail=1; fi
  if echo "$tsout" | grep -E "TS2304|TS2552|TS2305|TS2724|TS2448|TS2454" | grep -v clipboardData; then echo "UNDEFINED NAMES or USE-BEFORE-DECLARATION ABOVE"; fail=1; fi
fi
echo "== 4. load-time smoke (stubbed Firebase + fake DOM)"
node tools/smoke/run.mjs || fail=1
SMOKE_USER=1 node tools/smoke/run.mjs || fail=1
echo "== 5. real browser (Chromium via Playwright), shipped _headers sent with the CSP ENFORCING, in-memory Firebase stand-in; 11 scenarios + the page-vs-firestore.rules cross-check (tools/rules-shape.mjs)"
if node -e "import('./tools/browser/harness.mjs').then(async m=>{const h=await m.open();await h.close()}).catch(()=>process.exit(1))" 2>/dev/null; then
  node tools/browser/e2e.mjs || fail=1
else echo "SKIPPED: no Playwright/Chromium (npm i -D playwright && npx playwright install chromium)"; [ "${CI:-}" = "true" ] && fail=1; fi
echo "== NOT covered here: Firestore rules (npm run test:rules), Firefox/Safari and the rest of the docs/CHANGES.md manual checklist (Chromium only is automated), tools/probe.mjs against a live project"
exit $fail
