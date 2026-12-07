#!/usr/bin/env bash
# One command: run every automatic check this repo has, and write EVERYTHING to ONE log file you can send back.
#
#   bash tools/run-all-and-log.sh
#
# Optional (all via environment variables; none is required):
#   LEAFIO_PROBE_PROJECT=<test project id>  LEAFIO_PROBE_KEY=<its web apiKey>   -> also runs tools/probe.mjs against that project
#   LEAFIO_PROBE_SITE=https://<your preview site>                                  (adds the "is the site leaking files" checks)
#   LEAFIO_PROBE_USER=<test handle> LEAFIO_PROBE_PASSWORD=<its password>           (checks that need a signed-in test account)
#   LEAFIO_PROBE_WRITES=1                                                          (also try the abuse WRITES; leaves one deleted-message stub)
#   LEAFIO_PERF=1           also run tools/perf.mjs (page weight at 1x / 4x / 6x slower CPU, about 4 minutes)
#   LEAFIO_SKIP_CHECKALL=1  skip the 2-minute check-all (for quick reruns of the other sections)
#   LEAFIO_AUTO_INSTALL=1   run `npm install` first if node_modules is missing (default: on inside a Codespace, off elsewhere)
#
# USE A DUMMY / TEST PROJECT FOR THE PROBE, never the live one.
# The log goes to logs/leafio-run-<date>-<time>.txt (the logs/ folder is git-ignored). Web API keys and private-key blocks are blanked out of it.
# Exit code: 0 = nothing that ran failed (a SKIPPED section is not a failure, but it is named in the summary), 1 = something failed.
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p logs
STAMP="$(date +%Y%m%d-%H%M%S)"
LOG="logs/leafio-run-$STAMP.txt"
export LEAFIO_RUN_LOG="$LOG"

redact() { sed -u -E 's/AIza[0-9A-Za-z_-]{30,}/AIza***REDACTED***/g; s/"private_key" *: *"[^"]*"/"private_key":"***REDACTED***"/g; s/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/***REDACTED PRIVATE KEY***/g'; }

NAMES=(); RESULTS=()
note() { NAMES+=("$1"); RESULTS+=("$2"); }

section() {   # section "<name>" <command...>   runs it, records PASS/FAIL, prints the interesting counts
  local name="$1"; shift
  echo; echo "################ $name ################"; echo "\$ $*" | sed -E 's/(--password|--key) [^ ]+/\1 ***/g'
  local t0 out rc; t0=$(date +%s); out="$(mktemp)"
  "$@" >"$out" 2>&1; rc=$?
  cat "$out"
  echo "---- $name: exit code $rc, $(( $(date +%s) - t0 )) s"
  grep -E "^(# |ℹ )(tests|pass|fail|skipped)|[0-9]+/[0-9]+ passed|rules cross-check:|^SKIPPED|^SYNTAX FAIL|^UNDEFINED" "$out" | sed 's/^/     key line: /' | cut -c1-200
  if [ "$rc" = 0 ] && grep -q '^SKIPPED' "$out"; then note "$name" "PARTIAL: exit 0 but a step was SKIPPED (see the key lines above); not a full pass"
  elif [ "$rc" = 0 ]; then note "$name" "PASS ($(( $(date +%s) - t0 )) s)"; else note "$name" "FAIL (exit $rc)"; fi
  rm -f "$out"
  return 0
}
skip() { echo; echo "################ $1 ################"; echo "SKIPPED: $2"; note "$1" "SKIPPED: $2"; }

main() {
  echo "LEAFIO RUN LOG  $STAMP"
  echo "== environment"
  echo "version      : $(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
  echo "tree finger  : $(find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './logs/*' -not -path './.nocommit/*' | LC_ALL=C sort | xargs sha256sum 2>/dev/null | sha256sum | cut -c1-16)   (same tree = same fingerprint)"
  if command -v git >/dev/null && git rev-parse --git-dir >/dev/null 2>&1; then echo "git          : $(git rev-parse --short HEAD 2>/dev/null) on $(git rev-parse --abbrev-ref HEAD 2>/dev/null); uncommitted files: $(git status --short | wc -l)"; else echo "git          : (not a git checkout)"; fi
  echo "os           : $(uname -srm)   codespace=${CODESPACES:-no}"
  echo "node / npm   : $(node -v 2>&1) / $(npm -v 2>&1)"
  echo "java         : $( (java -version 2>&1 | head -1) || echo none)"
  echo "firebase CLI : $( (node_modules/.bin/firebase --version 2>/dev/null || firebase --version 2>/dev/null) | tail -1 || true)"
  echo "node_modules : $([ -d node_modules ] && echo present || echo MISSING)   firebase-admin: $([ -d node_modules/firebase-admin ] && echo installed || echo not-installed)"
  CHR="$(timeout 60 node -e "import('./tools/browser/harness.mjs').then(async m=>{const h=await m.open();await h.close();console.log('launches');process.exit(0)}).catch(e=>{console.log('does NOT launch: '+String(e.message).split('\\n')[0]);process.exit(0)})" 2>&1 | tail -1)"
  [ -n "$CHR" ] || CHR="does NOT launch: the check timed out after 60 s"
  echo "chromium     : $CHR"

  AUTO="${LEAFIO_AUTO_INSTALL:-$([ "${CODESPACES:-}" = true ] && echo 1 || echo 0)}"
  if [ ! -d node_modules ] && [ "$AUTO" = 1 ]; then section "npm install (first time only)" npm install --no-audit --no-fund; fi

  if ! echo "$CHR" | grep -q '^launches' && [ "$AUTO" = 1 ]; then section "install Chromium for the browser tests (first time only)" npx playwright install --with-deps chromium; fi

  # 1. everything that needs no network and no Firebase project: syntax, unit tests, type checker, load smoke, browser suite with a stand-in for Firebase
  if [ "${LEAFIO_SKIP_CHECKALL:-0}" = 1 ]; then skip "check-all (syntax, unit tests, types, smoke, browser suite)" "LEAFIO_SKIP_CHECKALL=1 was set"; else
  section "check-all (syntax, unit tests, types, smoke, browser suite)" bash tools/check-all.sh
  fi

  # 2. the Firestore rules, for real, in the local emulator (needs Java + firebase-tools + internet the first time)
  if [ -x node_modules/.bin/firebase ] && command -v java >/dev/null 2>&1; then
    section "firestore rules in the emulator (npm run test:rules)" timeout 900 npm run test:rules
  else
    skip "firestore rules in the emulator (npm run test:rules)" "needs $([ -x node_modules/.bin/firebase ] || echo 'firebase-tools (run: npm install) ')$(command -v java >/dev/null 2>&1 || echo 'Java (Codespace: sudo apt-get update && sudo apt-get install -y default-jre-headless)')"
  fi

  # 3a. how heavy the page is (about 4 minutes; opt-in): the numbers are only comparable with other runs on the same kind of machine
  if [ "${LEAFIO_PERF:-0}" = 1 ]; then section "perf baseline (tools/perf.mjs: 300 messages at 1x / 4x / 6x slower CPU)" env PERF_CPU_NOTE="codespace=${CODESPACES:-no}" node tools/perf.mjs
  else skip "perf baseline (tools/perf.mjs)" "set LEAFIO_PERF=1 to run it (about 4 minutes)"; fi

  # 3. the black-box probe against a TEST project
  if [ -n "${LEAFIO_PROBE_PROJECT:-}" ] && [ -n "${LEAFIO_PROBE_KEY:-}" ]; then
    args=(--i-own-this-project --project "$LEAFIO_PROBE_PROJECT" --key "$LEAFIO_PROBE_KEY")
    [ -n "${LEAFIO_PROBE_SITE:-}" ] && args+=(--site "$LEAFIO_PROBE_SITE")
    if [ -n "${LEAFIO_PROBE_USER:-}" ] && [ -n "${LEAFIO_PROBE_PASSWORD:-}" ]; then args+=(--user "$LEAFIO_PROBE_USER" --password "$LEAFIO_PROBE_PASSWORD"); [ "${LEAFIO_PROBE_WRITES:-0}" = 1 ] && args+=(--writes); fi
    echo; echo "(probe options: project=$LEAFIO_PROBE_PROJECT site=${LEAFIO_PROBE_SITE:-none} user=${LEAFIO_PROBE_USER:-none} writes=${LEAFIO_PROBE_WRITES:-0}; key and password not echoed)"
    section "probe against $LEAFIO_PROBE_PROJECT (read D0d first: if it is not PASS, ignore the rest)" node tools/probe.mjs "${args[@]}"
  else
    skip "probe (tools/probe.mjs)" "set LEAFIO_PROBE_PROJECT and LEAFIO_PROBE_KEY (a TEST project) to run it"
  fi

  echo; echo "################ SUMMARY ################"
  local bad=0 i
  for i in "${!NAMES[@]}"; do printf '%-72s %s\n' "${NAMES[$i]}" "${RESULTS[$i]}"; case "${RESULTS[$i]}" in FAIL*) bad=1 ;; esac; done
  echo; echo "LOG FILE: $LOG     <- send this one file back"
  return $bad
}

main 2>&1 | redact | tee "$LOG"
rc=${PIPESTATUS[0]}
echo "(log saved: $LOG)"
exit "$rc"
