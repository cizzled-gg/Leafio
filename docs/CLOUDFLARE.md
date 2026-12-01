# Deploying Leafio on Cloudflare (static hosting only)

Scope: hosting the **static site in `public/`**. Firestore and Firebase Auth stay exactly where they are; the browser talks to Google directly. Cloudflare never sees messages, tokens or keys. Do not proxy Firebase traffic through a Worker: it would add a second party that sees tokens for no gain.

## What you need
A Cloudflare account (2FA on), this repo on GitHub (2FA on), access to the Firebase console and the Google Cloud console of the same project.

## Test deployment first: branch `experiment` + a second Firebase project (do these in this order)

Why a second project: Firestore rules are **project-wide**. Publishing the new rules on the live project breaks the old site for everyone at once. A second, empty project has no such risk, and the preview can be thrown away.

1. **Push the repository contents to the branch** (unzip first; the repo root must contain `public/`, `firestore.rules`, `package.json`, not a `Leafio-fixed/` folder and not the zip). If old site files sit at the repo root on that branch, delete them there: Cloudflare only serves `public/`. **Do not connect Cloudflare yet.** Until step 2, `public/app.js` still points at the LIVE Firebase project, and a new client should not be used against live data.
   The push also starts the GitHub Actions workflow (tab *Actions*): its `checks` job is the first real run of the CI, and its `rules` job is the first run of `tests/rules.test.mjs` in the emulator. Read both results; a red `rules` job is useful news, not a failure of the push.
2. **Set up the second Firebase project (GitHub Codespace on the `experiment` branch):** repository page -> *Code* -> *Codespaces* -> *Create codespace on experiment*. In its terminal: `bash tools/setup-preview.sh <new-project-id>` (for example `leafio-test-4821`; project ids are global, so pick something unusual). The script signs you in, creates the project, web app and Firestore database if they are missing, writes the new project's config into `public/app.js`, publishes `firestore.rules` and turns Email/Password sign-in on. It refuses the live project id and the `main` branch. Then do by hand what it prints (sign-up off, a service-account key, `create-user.js add alice` / `add bob` / `link alice bob`) and push the config commit. *Codespaces run Linux, which is why this is a shell script and not a `.bat` file.*
3. **Cloudflare, no Codespace needed:** dashboard -> *Workers & Pages* -> *Create* -> *Pages* -> *Connect to Git* -> pick the repo. For this test project set **Production branch = `experiment`**, **Build command = (empty)**, **Build output directory = `public`**, *Save and Deploy*. You get `https://<project>.pages.dev`; every later push to the branch redeploys it. (Pages also gives every non-production branch its own preview address `<branch>.<project>.pages.dev`. If you use *Workers Builds* instead: connect the repo to a Worker, *Settings -> Build -> Branch control*, tick **Builds for non-production branches**; the preview URL is under *Previews*. Both are from Cloudflare's current documentation.)
   *With a Codespace instead:* `npx wrangler pages deploy public --project-name <name> --branch=experiment` uploads directly, but it needs a Cloudflare login inside the Codespace (an API token in `CLOUDFLARE_API_TOKEN`; `wrangler login` redirects to localhost and usually fails there), which is why the dashboard route is simpler.
4. **Add the Cloudflare host to the test project:** Firebase console -> Authentication -> Settings -> *Authorized domains*. Open the URL, sign in as alice, open the browser console, and walk the checklist at the end of `docs/CHANGES.md` with alice and bob.
5. **Before this branch is ever merged into the live branch,** revert the one commit that changed `firebaseConfig` (`git revert <id>`): the live site must keep the live project's config. Then follow *Cut over* below.

## Steps (the full production procedure)

1. **Pick the permanent address first.** The cached encryption key, the Firebase session and device pins are stored per *origin*. Moving later signs everyone out and re-prompts everyone. A custom domain is best; `*.pages.dev` works but you cannot take it with you.
2. **Create the project.**
   - *Pages (simplest):* Workers & Pages → Create → Pages → connect the repo → Build command: *(empty)* · Build output directory: `public`.
   - *Workers static assets:* `npx wrangler deploy` (reads `wrangler.jsonc`, serves `./public`).
   Both honour `public/_headers`.
3. **Firebase / Google Cloud settings** (do before opening the preview). First the four that decide who can get in: Authentication → Settings → User actions → **untick "Enable create (sign-up)"** and **tick email enumeration protection**; Sign-in method → **Anonymous off**; the browser key → **API restrictions: Identity Toolkit, Token Service, Cloud Firestore only**. Then:
   - Firebase console → Authentication → Settings → **Authorized domains** → add the new host (harmless, sometimes required).
   - Google Cloud console → APIs & Services → Credentials → the **browser key** → if it has HTTP-referrer restrictions, add `https://<host>/*`.
   - ⚠ **First thing to test.** `index.html` and `_headers` set `Referrer-Policy: no-referrer`. If your key is referrer-restricted, Google may then see no referrer and reject sign-in with an error that looks like "wrong password". If that happens either remove the referrer restriction (the key is public by design; it is not what protects your data, the rules are) or change both places to `Referrer-Policy: origin`. Referrer restrictions never stop a script or an app, only other websites in browsers.
4. **Open the preview deployment** and run the checklist at the end of `docs/CHANGES.md`.
5. **Publish the Mk 2.4 rules before the client** (`config/rating` public get, poll votes). **Read the console.** `npm run test:browser` already runs the app under this policy in enforcing mode with zero violations, but only for the features it exercises and with Firebase stubbed, so the real Firebase endpoints and fonts are still unchecked. `Content-Security-Policy-Report-Only` lists anything the policy would block (fonts, Firebase endpoints). Add only the host the console names, nothing wildcard-broad.
6. **Enforce the CSP:** in `public/_headers` rename `Content-Security-Policy-Report-Only` to `Content-Security-Policy`, commit, redeploy, repeat the checklist.
7. **Cut over (one maintenance window, because old and new rules are not compatible):**
   1. Announce it. Everyone signs in again once (new origin).
   2. Deploy the new site (steps 2–6 done on the preview).
   3. **`node create-user.js migrate-members`** (gives every existing account the `member` claim the new rules require; harmless under the old rules). Skip this and everyone is locked out the moment the rules go live.
   4. Publish `firestore.rules` (Firebase console → Firestore → Rules → Publish, or `firebase deploy --only firestore:rules`). The console keeps a rules history, so rollback is one click. People already signed in pick up the claim when the page forces a token refresh on load.
   5. `node create-user.js migrate-keys`.
   6. Replace the GitHub Pages site with a "moved" notice, or delete it. **Leaving the old site up would let it keep writing under the old formats, which the new rules now reject.**
   7. Tell people with short passwords to change them (Settings → Security).
   8. Run `node tools/probe.mjs …` (see `docs/ROBUSTNESS_TEST_PLAN.md`): 0 FAIL.
   Safer: rehearse steps 2–4 on a second, empty Firebase project first (change `firebaseConfig` in `public/app.js`, create two test users with `create-user.js`).
8. **Rollback:** republish the previous rules from the console history and re-enable the old Pages site. Messages written as v2 will not be readable by the old site's code; that is the cost of rolling back after people used the new one.

## Hygiene (the host is part of the trusted base)
Whoever can change the served JavaScript can capture the password typed into the login form, and with it the DM key. So: 2FA or passkeys on GitHub and Cloudflare, no shared accounts, branch protection with review, no third-party Cloudflare apps/Workers on this zone, and later vendor the Firebase SDK into `public/` with a pinned hash instead of loading it from `gstatic.com`.
