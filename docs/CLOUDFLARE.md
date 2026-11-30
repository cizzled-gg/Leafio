# Deploying Leafio on Cloudflare (static hosting only)

Scope: hosting the **static site in `public/`**. Firestore and Firebase Auth stay exactly where they are; the browser talks to Google directly. Cloudflare never sees messages, tokens or keys. Do not proxy Firebase traffic through a Worker: it would add a second party that sees tokens for no gain.

## What you need
A Cloudflare account (2FA on), this repo on GitHub (2FA on), access to the Firebase console and the Google Cloud console of the same project.

## Steps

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
