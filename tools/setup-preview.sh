#!/usr/bin/env bash
# Leafio: one-time setup of a SECOND, empty Firebase project for the preview branch (so the live project is never touched).
#
# Run it in a GitHub Codespace (Linux, so this is a shell script, not a .bat file), on your experiment branch:
#     bash tools/setup-preview.sh <new-project-id>          e.g.  bash tools/setup-preview.sh leafio-test-4821
#
# It does the parts the Firebase CLI can do, in order, and stops with a plain message if one fails:
#   1 sign in   2 find or create the project   3 find or create the web app and write its config into public/app.js
#   4 create the Firestore database   5 publish firestore.rules and switch Email/Password sign-in on
# Then it prints what only the Firebase console can do (sign-up off, service-account key) and the git commands.
# It refuses to run against the live project id, and refuses to run on main/master.
# STATUS: logic tested against a fake CLI (tests/setup-preview.test.mjs); NEVER run against real Firebase by the author.
set -u
LIVE_ID="free-chat-interface"
FB=${FIREBASE_CMD:-"npx --yes firebase-tools@14"}       # tests replace this with a fake CLI
LOCATION=${FS_LOCATION:-eur3}                            # Firestore location, cannot be changed later (eur3 = Europe multi-region)
PID=${1:-}

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }

[ -n "$PID" ] || die "Usage: bash tools/setup-preview.sh <new-firebase-project-id>   (a NEW id, for example leafio-test-4821)"
[ "$PID" != "$LIVE_ID" ] || die "$PID is the LIVE project. This script only sets up a second, empty one. Pick a new id."
printf '%s' "$PID" | grep -Eq '^[a-z][a-z0-9-]{4,28}[a-z0-9]$' || die "A project id is 6-30 characters: lowercase letters, digits and hyphens, starting with a letter."
{ [ -f public/app.js ] && [ -f firebase.preview.json ]; } || die "Run this from the repository root (the folder that contains public/ and firebase.preview.json)."
BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "?")
case "$BRANCH" in
  main|master|"?") die "You are on '$BRANCH'. This script edits public/app.js to point at the TEST project, so run it on your experiment branch (git checkout experiment).";;
esac

say "1/5 Sign in to Firebase"
if ! $FB login:list 2>&1 | grep -qi "logged in as"; then
  echo "A link will appear. Open it, sign in with the Google account that owns the projects, and paste the code back here."
  $FB login --no-localhost || die "Sign-in failed. Run it again."
fi

say "2/5 Project $PID"
if ! $FB projects:list 2>/dev/null | tr '│|┃' '   ' | tr -s ' \t' '\n\n' | grep -qx -- "$PID"; then
  echo "Not in your account yet: creating it ..."
  $FB projects:create "$PID" --display-name "Leafio test" \
    || die "Could not create the project from here. Create it by hand: console.firebase.google.com -> Add project, and give it exactly the id $PID (or pick another id). Then run this script again."
fi

say "3/5 Web app and config"
APPID=$($FB apps:list WEB --project "$PID" 2>&1 | grep -oE '1:[0-9]+:web:[0-9a-f]+' | head -1)
if [ -z "$APPID" ]; then
  $FB apps:create WEB "Leafio preview" --project "$PID" \
    || die "Could not register the web app. Console -> Project settings -> Your apps -> Add app (Web), then run this script again."
  APPID=$($FB apps:list WEB --project "$PID" 2>&1 | grep -oE '1:[0-9]+:web:[0-9a-f]+' | head -1)
fi
[ -n "$APPID" ] || die "No web app found for $PID. Console -> Project settings -> Your apps -> Add app (Web), then run again."
CFG=$($FB apps:sdkconfig WEB "$APPID" --project "$PID" 2>&1) || die "Could not read the web app config: $CFG"
CFG_TEXT="$CFG" node - "$PID" <<'JS' || die "Could not write the config into public/app.js (nothing was changed)."
const fs = require('fs'), pid = process.argv[2], t = process.env.CFG_TEXT;
const get = k => { const m = t.match(new RegExp('"?' + k + '"?\\s*:\\s*"([^"]*)"')); return m && m[1]; };
const c = { apiKey: get('apiKey'), authDomain: get('authDomain'), projectId: get('projectId'),
  storageBucket: get('storageBucket') || pid + '.firebasestorage.app', messagingSenderId: get('messagingSenderId'), appId: get('appId') };
const bad = Object.entries(c).filter(([, v]) => !v).map(([k]) => k);
if (bad.length || c.projectId !== pid) { console.error('Config from the CLI is incomplete or for another project. Missing: ' + (bad.join(', ') || 'none') + '; projectId=' + c.projectId); process.exit(1); }
const src = fs.readFileSync('public/app.js', 'utf8'), re = /const firebaseConfig = \{[\s\S]*?\n\};/;
if (!re.test(src)) { console.error('firebaseConfig block not found in public/app.js'); process.exit(1); }
const block = 'const firebaseConfig = {\n' + Object.entries(c).map(([k, v]) => '  ' + k + ': ' + JSON.stringify(v)).join(',\n') + '\n};';
fs.writeFileSync('public/app.js', src.replace(re, () => block));
console.log('public/app.js now points at ' + pid + ' (web app ' + c.appId + ')');
JS
cp public/app.js "${TMPDIR:-/tmp}/leafio_app_check.mjs" && node --check "${TMPDIR:-/tmp}/leafio_app_check.mjs" || die "public/app.js no longer parses after the edit. Restore it with: git checkout public/app.js"

say "4/5 Firestore database"
if $FB firestore:databases:list --project "$PID" 2>&1 | grep -q '(default)'; then
  echo "Already exists."
else
  $FB firestore:databases:create '(default)' --location="$LOCATION" --project "$PID" \
    || die "Could not create the database. Console -> Build -> Firestore Database -> Create database -> Production mode, then run this script again."
fi

say "5/5 Security rules and Email/Password sign-in"
$FB deploy --only firestore --config firebase.preview.json --project "$PID" \
  || die "Publishing the rules failed. Console -> Firestore Database -> Rules -> paste firestore.rules -> Publish, then continue below."
AUTH_OK=yes
$FB deploy --only auth --config firebase.preview.json --project "$PID" || AUTH_OK=no

cat <<MSG

== DONE by the script: project $PID has the web config in public/app.js, a Firestore database and the rules from firestore.rules.
$( [ "$AUTH_OK" = yes ] && echo "   Email/Password sign-in was switched on." || echo "   NOT done: Email/Password sign-in. Console -> Authentication -> Get started -> Sign-in method -> Email/Password -> Enable." )

== STILL TO DO BY HAND (the Firebase CLI cannot do these), in https://console.firebase.google.com/project/$PID :
   1. Authentication -> Settings -> User actions: UNTICK "Enable create (sign-up)"; tick email enumeration protection.
      Authentication -> Sign-in method: Anonymous must stay OFF.
   2. Authentication -> Settings -> Authorized domains: add your Cloudflare preview host (for example leafio-test.pages.dev).
   3. Project settings -> Service accounts -> Generate new private key. Upload the .json into the Codespace as serviceAccountKey.json
      in the repository root (it is in .gitignore; delete it when you are done with this test project).
   4. Create two test users and link them (passwords at least 12 characters):
        npm install
        node create-user.js add alice "a long passphrase here"
        node create-user.js add bob "another long passphrase"
        node create-user.js link alice bob
   5. Commit the config as ITS OWN commit and push:
        git add public/app.js firebase.preview.json && git commit -m "preview: point at the test Firebase project" && git push
      Before this branch is ever merged into the live branch, undo that one commit (git revert <its id>): the live site must keep
      the live project's config.
MSG
