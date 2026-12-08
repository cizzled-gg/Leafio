# What changed in Leafio 2.1, and what is still open

Source of the findings: `qs_arch_review.md` (L-01 … L-17). Evidence labels: **V** = verified by running code in this review, **R** = fixed by reading and reasoning only (needs your browser/emulator run), **—** = cannot be fixed in this layer.

## v1.8.1 (owner request 2026-12-08: lag + DM loading). STATUS: sandbox green (218 browser checks, 4 new unit tests); the lag fix itself could NOT be measured here
* **Lag.** Cause found by reading the stylesheet (R, not measured): the page background was three full-window blobs blurred by 90 px and animated forever, and the sidebar, top bar and chat bar each blurred whatever was behind them (`backdrop-filter`) - so the graphics card re-blurred most of the window every frame, even when idle and even on a fast PC. Fix: the background is now three static gradients (painted once, same colours), and the live blurs are gone (those panels are a little more opaque instead). `tests/lag-guard.test.mjs` fails if `backdrop-filter`, `filter:blur` or an animated background ever returns.
* **Honest limit:** the sandbox paints in software at about 6 frames a second whatever the page does, so before/after timing here is meaningless (`tools/frames.mjs` prints per-frame main-thread cost; it showed script+layout+style under 3 ms per frame, i.e. the main thread is NOT the problem, which points at the graphics card work above). Please judge by feel on your PC, and tell me if it is still slow: then the next suspects are message-list redraws, which the same tool can measure.
* **DM list loading.** After sign-in the list is built from three live lists (threads, who you follow, who follows you). Until all three have answered, a small spinner row "Loading your conversations..." shows, and the "no conversations yet" hint stays hidden, so an empty list can no longer look like lost chats. Scenario S19 checks it with a deliberately slowed list.

## v1.8.0 (owner request 2026-12-08: incognito chat). STATUS: sandbox green (214 browser checks, 5 new unit tests); the new rules are NOT run in the emulator
* **Incognito chat (direct messages).** A "🕶 Incognito" button in the chat bar of a DM switches it on for the conversation (either person can switch it on or off; a bar tells both of them). While it is on, every new message carries an `expireAt` about an hour ahead, and **the page hides each message one hour after its server time** (it redraws by itself at that moment, no reload). The hour is counted from the server's time, so a wrong phone clock can neither hide a message early nor keep it. Pins, stars and quotes of an expired message show nothing or "message deleted".
* **Rules:** `dms/{t}` accepts a boolean `incognito`; while it is true a message without `expireAt` is refused; `expireAt` (when present) must be a timestamp 30 to 90 minutes ahead (tolerates a slow or fast phone clock). Everything else about DM messages is unchanged. Two new rules tests (run them in the Codespace).
* **Removing the leftovers from the database:** the page can only hide; real deletion is `node create-user.js purge-expired` (deletes every incognito message whose expiry passed), or, instead, a Firestore TTL policy on the collection group `messages`, field `expireAt` (Firebase console > Firestore > TTL; free-plan availability is RECALLED, VERIFY). Reactions on a purged message are not removed by the command.
* **Honest limits (also in the confirmation dialog):** incognito cannot stop a screenshot, a copy, or a modified client from keeping a message; and the operator still sees who messaged whom and when (metadata) until the purge.
* New error code LF-MSG-115 (incognito switch failed). `docs/ERROR_CODES.md` regenerated.
* Cards (B4/X3/X4) are next, see PLAN; no code yet.

## v1.7.1 (owner request 2026-12-08). STATUS: sandbox green (202 browser checks)
* **Deleted messages leave no trace on screen.** The "This message was deleted" row is gone: the message simply disappears for everyone. (The database still keeps an empty tombstone with no text and no author, because the rules forbid real deletes; the audit entry is unchanged.) A reply that quoted a deleted message still says "message deleted" inside the quote.

## v1.7.0 (Tier 2b: Statistics and the diagnostics system; owner requests 2026-12-07). STATUS: sandbox green (13 + 16 new unit tests, 202 browser checks); rules and CLI commands NOT run against the emulator or a project

* **Statistics (A1), rebuilt.** `node create-user.js usage [--limit-mb 1024]` measures the database (counts plus a small sample per collection, a few hundred reads) and writes `config/usage` (totals) and `usage/{uid}` (each person's own numbers; only that person can read it: new rule). Settings has a **Statistics** tab: your part, the whole database with a bar, a warning over 70 %, "measured N days ago, not live", "partly measured" when something was skipped. Sizes are estimates (index entries are not counted). The sheet draws numbers and fixed labels only. Code: `tools/usage-core.mjs`, helpers at the end of `public/leafio-safe.js`.
* **Diagnostics: one stable code per place a failure can happen.** `public/leafio-diag.js` holds the catalogue (**53 site codes** LF-AREA-101 and up, **19 cause codes** LF-AREA-001 to 099); `docs/ERROR_CODES.md` is generated from it (a test fails if it is stale). 33 failure points in the page report a site code plus a cause code (permission-denied, unavailable, quota, blocked storage, crypto failure, ...). Global handlers catch unhandled errors, unhandled rejections and **content-security-policy violations** (which is how an extension injecting code shows up). The environment checks (no HTTPS, no Web Crypto, no IndexedDB, in a frame) also have codes. Codes are append-only.
* **What a report may contain** (closed list, enforced in one function and re-checked by the reader): the two codes, a count, app version, browser family and major version, OS family, seven yes/no environment flags (IndexedDB, Web Crypto, localStorage, sessionStorage, cookies, secure context, framed), a "before sign-in" bit, and for blocked requests a scrubbed host name (extension ids, paths and queries are dropped). **Never** message text, keys, handles, account ids, e-mail addresses or error message strings.
* **Sealed to the owner.** Each report is encrypted in the browser (ephemeral ECDH P-256, HKDF-SHA256, AES-256-GCM) to the owner's public key and written to `diag/{random id}` with **no account id**. `config/diagKey` publishes the current public key. The private key is ONE string (`LFOK1...`) you keep in a password manager; it is never stored by the page. **Why not TOTP:** a 6-digit code is not an encryption key (anyone holding the stored reports could try all million), so it can only protect the vault entry that holds the key. **One-time keys:** `diag-keygen` makes a fresh pair and publishes the new public key; reports sealed to an old key stay readable only to whoever still holds that old string, so forgetting it makes them permanently unreadable.
* **Who can read:** rules let any member create a well-formed report (exact field list, size caps, server time) and let **only the account with the `owner` claim** read or delete them. Owner screen: Settings > Diagnostics (shown only to the owner): paste the key, reports are opened in the browser, grouped by code with who was hit and which browser features were missing; the key box is emptied at once; "Delete the reports shown" removes exactly those.
* **Opt-out, by default on:** Settings > Security > Error reports. The switch is stored on the account (`userState.diagOff`), not on the device; until it is known nothing is sent; switching off forgets everything queued. "What was sent this session" shows the plain reports. Reports are kept in memory only, never on the device; a failing send is dropped, never retried; the same problem is sent at most once per ten minutes (it is counted), and at most 40 distinct problems per page load.
* **Before sign-in** nothing can be written (no account), so the login screen shows the code(s) to read out, e.g. "(LF-AUTH-101 / LF-NET-002)"; they are also sent after sign-in if reporting is on.
* **Admin commands:** `owner add|remove <handle>` (the claim; takes effect at next sign-in), `diag-keygen` (prints the private string once), `diag-purge [--days N]`.
* Fixed on the way: the "page is not using HTTPS" privacy flag fired on `http://127.0.0.1` (a secure context).
* **Tests:** `tests/usage-core.test.mjs`, `tests/usage-safe.test.mjs`, `tests/diag.test.mjs` (catalogue integrity, sealing and tampering, scrubbing, allow-list, reporter behaviour incl. no browser storage), browser scenarios S16 (Statistics) and S17 (reports end to end: sealed fields only, owner key opens, other key does not, opt-out, login code, owner reader, hostile report, delete), `tests/rules.test.mjs` (+2: `usage`, `diag`, `diagOff`) which still need your Codespace run.
* **Not built, on purpose, one zip at a time:** temporary sticker reactions (item 9) and private temporary threads (item 18) are next (v1.8.0, v1.9.0); each changes the rules and the crypto and needs its own Codespace run first. Strengthening the security-awareness system is recorded (PLAN S1).

## v1.6.2 (owner requests 2026-12-05). STATUS: sandbox green (114 unit tests, 168 browser checks); not yet run on a phone

* **"My account was lost" warning, in two places** (owner request): the **Follow requests** sheet now starts with a notice that someone who says they are a friend with a lost account should not be believed on their word, that accepting is allowed only after checking in another way (a call, in person), and that accepting lets them send direct messages. The **Encryption key changed** sheet gets the same warning in red (a reset key is exactly what "my account was lost" looks like, and exactly what an impersonator hopes you accept). Tests: S2 (+1) and a new scenario S15 (3 checks).
* **Not built, recorded as PLAN item R9:** "give them the full DM history" after you verified someone who lost their account. Today a person who loses their password loses their OWN old DMs (the key is locked with the password; no recovery exists); the other person's phone can still read the old conversation, so a phone-to-phone restore is possible in principle but is a crypto design of its own. The page does not promise it.
* How to reset a forgotten password or remove an account: `.nocommit/CODESPACE_RUNBOOK.md`.

## v1.6.1 (Tier 2a: measure first, then fix what the numbers show). STATUS: sandbox green (114 unit tests, 164 browser checks); Codespace and a real phone not yet run on this build

* **`tools/perf.mjs`** (opt-in in the runner: `LEAFIO_PERF=1`): loads #everyone with 300 messages and measures sign-in to first draw, room switch, DOM size, scroll frames, incoming-message latency, emoji picker and long tasks at CPU 1x / 4x / 6x slower. Baseline and caveats: `.nocommit/PERF_BASELINE.md`.
* **The message list is no longer rebuilt from scratch on every change.** The baseline showed an incoming message cost about 0.5 s at normal CPU speed and 2 to 3 s slowed down, because all 300 messages were redrawn each time. Now `renderMessages` redraws only the END of the list when only the end changed (a new message, an edit or delete of one of the last 3 messages, the 300-message window sliding by up to 5) and takes the old full path in every other case: a different room, a DOM that is no longer the one drawn, identical rows (a caller asking for a refresh, for example after the key unlocked), an older message changed, an unread divider that might move. The decision is a pure function, `planRender()` in `public/leafio-safe.js`. **Measured: an incoming message now takes about 12 times less** (median 507 to about 40 ms at 1x; 2223 to 139-211 ms at 4x). Full draws are unchanged.
* **Tests:** `tests/render-plan.test.mjs` (11 unit tests of the decision) and browser scenario S14 (19 checks): after an append, a tail edit, a tombstone, an old-row edit and a 300-message window slide, the incrementally updated list must be **byte-identical to a full redraw** and, where promised, the older nodes must be the very same DOM nodes. A deliberate bug in the slide path was injected once to prove these checks fail when they should.
* Tried and reverted: `content-visibility: auto` on message rows (no clear gain, breaks `innerText`).

## v1.6.0 (Tier 1: small patches and the test runner). STATUS: sandbox green; first Codespace run: 145/145 browser checks, 28/29 rules tests (the 1 failure fixed in -r3, not yet re-run); probe and a real phone never run

* **Renamed Foxie to Leafio** in every user-visible text (title, sign-in header, dialogs, privacy centre, theme label, placeholder) and in the probe's page check. **Kept on purpose:** the browser-storage database is still called `foxie-keys` (it holds the cached DM key and the pinned peer keys; a new name would silently drop every pin). Migration is planned (`.nocommit/PLAN.md`, Tier 3).
* **Emoji:** `public/leafio-emoji.js` (generated by `tools/gen-emoji.mjs`): 950 distinct emoji in 8 categories + 12 quick reactions, up from about 70. Each is a valid RGI emoji, at most 8 UTF-16 units (rules cap: 16), none newer than Emoji 11.0 (older phones would show an empty box), no flags (they draw as two letters on Windows), no skin-tone variants. The picker (composer button and reactions) has tabs (Recently used, Quick, 8 categories), draws **only the open category** and uses one click listener, so a long list costs nothing on a slow phone. "Recently used" lives in this browser tab only (`sessionStorage`). Removed from the old list because they are newer than 11.0: 🤌 🫶 🥲.
* **`create-user.js passwd` and `reset-key` now stop first** (exit 1, nothing changed) and say that old DMs become permanently unreadable; `--yes` at the end confirms. (Copilot point 2.) The unset-secret message said `_v2`; the variable is `FIREBASE_SERVICE_ACCOUNT_JSON_V2`.
* **`tools/run-all-and-log.sh`** (+ `.bat` twin for a Windows PC; `npm run run-all`): runs check-all, the rules emulator (if Java and firebase-tools are present) and the probe (if `LEAFIO_PROBE_*` variables are set), and writes ONE log file to `logs/` (git-ignored) with the environment, the tree fingerprint, every section's exit code and a summary. API keys and private-key blocks are blanked in the log; the probe's `--key` and `--password` are masked in the echoed command.
* Runner fix (found by the owner's first Codespace run, 2026-12-04): the first version **hung silently** at the "chromium" line when Chromium was not installed (the check left a server open, so it never exited and printed nothing). Now bounded to 60 s and always exits; in a Codespace it installs Chromium itself (`npx playwright install --with-deps chromium`, **that path is untested here: no internet**); a check-all that skipped a step is reported **PARTIAL**, not PASS.
* **Found by the first Codespace run (2026-12-04) and fixed:** (1) `tools/check-all.sh` step 3 (type checker) failed whenever TypeScript was found at the relative path `node_modules/typescript/bin/tsc` (it runs from inside `public/`): the path is now made absolute. The same bug would have failed the GitHub Actions workflow. (2) **`firestore.rules`: a DM message or DM edit with a malformed `iv` was accepted** (`isStr(iv, 16)` only caps the length): now `iv.size() == 16` exactly. Low impact (a sender can already write garbage ciphertext into their own message) but it was the one failing test of the first emulator run. A matching assertion was added to the edits test. (3) `.gitignore` also lists the emulator's `firestore-debug.log` / `ui-debug.log`; the runner's key-line filter understands Node 24's `ℹ tests N` format.
* **Probe A3** reports INCONCLUSIVE (not FAIL) when there is no HTTP answer at all.
* **Tests:** +12 unit tests (emoji module, the `--yes` gate), +7 browser checks (picker tabs, one category at a time, recents, a reaction picked from the Objects tab, composer insert).
**Evidence:** sandbox, 2026-12-04, Chromium only, Firebase stand-in: 103 unit tests, 145 browser checks, exit 0; rules cross-check 109 to 110 writes (it varies by one between identical runs), 256 reads. **Not run:** the rules in the emulator, the runner's emulator and auto-install paths, the probe against a real project, a real low-end phone.

## v1.5.0 (built as "2.5.0" by an earlier thread; renamed 2026-12-02). STATUS: check-all green in the sandbox; the new rules never run in the emulator

Reconstructed from a diff against Mk 2.4.2 (that thread left no notes). Profile pictures moved out of the world-readable `users/{uid}` into `avatars/{uid}` (`get` for members, `list` refused, owner-only writes, inline JPEG up to 70 kB), fetched one at a time when first drawn. Second avatar `photo2` shown peeking behind the main one (NEXT_STEPS item 10). `node create-user.js migrate-avatars [strip]` copies old photos (never overwrites), then optionally removes the old copies (only where the copy exists). Probe checks D26 to D28. `@firebase/rules-unit-testing` raised to ^5. `public/app.js` carries the `leafio-v2` Firebase config. `package.json` version set to 1.5.0 (was 2.5.0): versions are v1.x.x between releases, the December-2026 build is v2.0.0.
**Evidence:** sandbox, 2026-12-02, Chromium only, Firebase stand-in: 91 unit tests, 138 browser checks, exit 0. **Not run:** rules in the emulator (so the `avatars` rule is unproven), the migration against a real project, Firefox/Safari.

## Mk 2.4.2: preview setup script (2026-12-01). STATUS: logic tested against a fake CLI; never run against real Firebase or Cloudflare

The owner created a branch `experiment` and needs a second Firebase project for the preview. Added: `tools/setup-preview.sh <new-project-id>` (sign in, find or create project / web app / Firestore database, write the web config into `public/app.js`, publish `firestore.rules`, switch Email/Password on, then print what only the console can do and the git commands), `firebase.preview.json` (rules + `auth.providers.emailPassword`, used only by that script), and a new section *Test deployment first* in `docs/CLOUDFLARE.md` (order of operations, Cloudflare Git integration without a Codespace).

| Safety property | Evidence |
|---|---|
| refuses the live project id (`free-chat-interface`), a malformed id, a missing id, and the `main` / `master` branch; no CLI call happens in those cases | **V** `tests/setup-preview.test.mjs` (each check was proved to fail by removing the check from the script) |
| edits only the `firebaseConfig` block of `public/app.js`; refuses a CLI answer for another project | **V** same file |
| safe to run twice (creates nothing the second time); a failed step stops it, it never prints "DONE" after a failure; a failed Email/Password switch is reported, not hidden | **V** same file |
| the Firebase CLI accepts these commands and flags: `login --no-localhost`, `projects:create`, `apps:create/list/sdkconfig`, `firestore:databases:create ... --location`, `deploy --only firestore\|auth --config` | `apps:*`, `firestore:databases:create` and the `auth.providers.emailPassword` + `deploy --only auth` mechanism are **V from official docs**; `login --no-localhost`, `--config`, the `login:list` wording and the `apps:sdkconfig` output format are **RECALLED, VERIFY** (the script's parsing is tolerant, and every failing step prints the console alternative) |
| turning sign-up off, the service-account key and the authorised domain | **not scriptable** from the documented CLI: printed as manual steps |

Packaging (2026-12-01): the repository is now delivered as a **flat** zip (files at the zip root, no `Leafio-fixed/` folder) plus `push-to-github.sh`, which puts the tree on a branch of the owner's repo (never `main`/`master`, never a force push). `.gitattributes` was added so line endings stay LF on every machine. No code or rules changed.

## Mk 2.4.1: robustness pass (2026-12-01). STATUS: Chromium-tested against a stand-in, probe tested against a mock; the Firestore rules are STILL not run in the emulator

Scope: the robustness-test and patch items the handoff listed for the sandbox, plus what reading the code and rules turned up. No rules were changed (an unrun rules change adds risk; proposals are below). `npm run check` on the final build: 73 unit tests, 119 browser checks.

| Item | Finding | Fix | Evidence |
|---|---|---|---|
| Delete (risk 3 in the handoff) | `deleteMessage` wrote the audit entry first and the tombstone second, as two writes. A refused tombstone left a `deletionLog` line for a delete that never happened | both writes are one `writeBatch`: both apply or neither | **V** browser S10: after a refused delete the old code leaves a second audit entry, the new code does not (the check fails on the old code) |
| Typing indicator | the rules only require `at is timestamp` and the client wrote its own clock, so one member writing a stamp hours ahead made \"X is typing…\" show for everyone until the stamp passed | stamps more than 10 s ahead are ignored (`TYPING_SKEW`) | **V** browser S10 (fails on the old code). Rules untouched: see proposals |
| New: `tools/rules-shape.mjs` | the browser suite runs against a stand-in with no rules, so a page that writes a key the rules do not list, omits a required one, sends the client clock where the rules demand server time, or reads a collection the rules deny passes every browser check and fails only on Firebase | the stand-in logs every write and read; at the end of the browser suite the log is checked against `firestore.rules` read as text (NECESSARY conditions only: a matching, non-denied rule; written keys inside the rule's `hasOnly` list; `hasAll` keys present on create; `== request.time` fields written with `serverTimestamp()`; top-level `matches` / `in [..]` constraints) | **V** 10 unit tests with planted mismatches; a planted bug in `app.js` (extra key + client clock on `deletionLog`) fails the browser suite. On the current code: 86 writes and 196 reads, 0 problems. **Not** a rules evaluation: membership claims, follow edges, sizes and nested values are not checked |
| Probe: denials for the wrong reason | D4, D5, D7, D11, D12, D15, D17 sent a client timestamp (D5 sent none, and an extra `title` key), which the rules refuse anyway, so they would have "passed" even if the property they test (forged uid, over-size text, `javascript:` URL, extra key, forged reaction/presence) were allowed | those checks now send real server time (`documents:commit` + `REQUEST_TIME`), and a **positive control** (D0d: a valid write is accepted) must pass first, otherwise the write checks stop with INCONCLUSIVE instead of passing | **V** against the mock (`tests/probe.test.mjs`: secure server → all PASS; leaky server → 19 FAIL; refused control → no attack check runs). The REST field names (`updateMask`, `updateTransforms`, `setToServerValue: REQUEST_TIME`) are **V** from Google's reference. Whether the real rules accept a `REQUEST_TIME` transform as `== request.time` is **UNK** until you run it: D0d will say |
| Probe: new checks | nothing tested the Mk 2.3 / 2.4 surface | D19 non-moderator pinning, D20/D20a `profilePrivate` without a mutual follow (+ own-read control), D21/D22 theme with CSS or an unlisted preset, D23c/D23a/D23 own-message edit controls and a skipped revision, D24 editing someone else's message, D25 tombstones its own probe message (the one stub it leaves behind) | **V** against the mock only. `--no-key-scope` skips the Google API-key checks |
| Browser suite | no check for delete, typing, follow / accept / unfollow, reactions, stars, Appear offline, rename, availability | S10 (delete, typing), S11 (all of the others); the stand-in is now atomic for batches and can refuse a write (`__FB.deny`) | **V** (Chromium, stand-in) |
| Docs | robustness plan had duplicate IDs (two C10, two C11) and no rows for edit, pins, profilePrivate, themes, presence | renumbered; rows added; test counts updated | — |

**Label reconciliation.** In the tables below, **R (UI)** has been upgraded to **V (Chromium, stand-in)** where a browser scenario now exercises it; every **R (rules)** stays R, because the rules have never run in the emulator.

| Feature | Now verified in Chromium by | Still not covered by any automated check |
|---|---|---|
| Edit own message | S1 (#everyone), S2 (DM v3, wrong revision fails authentication) | rollback warning for a lower revision |
| Pins | S3 (moderator pins in #everyone), S4 (no pin button for members) | DM pins |
| Stars, Reply | S3 (reply stores id + author only), S11 (star stored in `userState`) | the \"★ Starred\" list |
| Mood / skill / hobby | S6 (rendering of hostile values), cross-check of the profile write | the mood buttons themselves |
| Availability, private links | S11 (written to `profilePrivate`, not the public profile) | display converted to the viewer's time zone |
| Themes, owner background | S3, S9 | — |
| Presence, Appear offline | S11 (setting stored) | heartbeat timing, last-seen display |
| Follow, accept, unfollow, notifications | S11 (documents written, notification carries kind + sender only) | notification list UI, decline, withdraw |
| Reactions | S11 (#everyone, toggled on and off) | DM reactions |
| Delete, typing indicator | S10 | — |
| Polls, login rating | S8, S9 | closing a poll by time |
| Idle sign-out | 6 unit tests with an injected clock | the real timer in a browser |

**Rules proposals (NOT applied, need the emulator).** (1) `typing`: require `at == request.time`, which also needs the page to write `serverTimestamp()` instead of `Timestamp.fromMillis(now)`; today the client clock is used and the page-side guard above is the only protection. (2) List fields hold unvalidated elements: `users.gameLinks` and `profilePrivate.links` (≤ 12) and `dms.pins` (≤ 5), `rooms/everyone.pins` (≤ 10) cap only the count, so one member can make their own `users` document close to the 1 MiB document limit, and every client streams all `users` documents. Rules cannot loop; the fix is per-index checks written out, as `pollOk` does. Neither is applied here.

## Mk 2.4: polls, login-screen rating, owner's thread background. STATUS: Chromium-tested against a stand-in; the new RULES are unrun

Built on conservative assumptions (the owner never answered the design questions, see `HANDOFF_NEXT_THREAD.md` §7). Each is easy to change.

| Item | What | Assumption made |
|---|---|---|
| 17 Polls | 📊 button in `#everyone`: question (≤200) + 2-6 options (≤80) + optional close (1 h / 1 d / 3 d / 7 d, never more than 30 days). One vote per member = one document `rooms/everyone/messages/{id}/votes/{uid}`; change by tapping another option, withdraw by tapping your choice again; closed or deleted polls take no changes; options cannot be edited. Rendered with `textContent` only. | `#everyone` only (no DM polls: encrypted votes would need their own design); votes visible to members; vote changes allowed |
| 16 Login rating | `config/rating` `{value 0-5, count?, label?}` shown on the sign-in screen as stars + number. Set by the owner: `node create-user.js rating set 4.7 23 "from testers"`, `rating clear`. The ONLY document readable without signing in besides the exact handle lookup; exact `get` only, no listing, no app writes. | The owner sets the number by hand; nothing is aggregated automatically |
| 6 / 8 Thread background | Owner-wide background for the message area: `node create-user.js theme bg <dusk\|aurora\|ember\|grid\|none>`. The database stores only the id; the gradients are constants in `leafio-theme.js` (no CSS from data, no images). `theme global` now merges so it keeps the background. | One background for everyone, chosen by the owner; no per-conversation background and no uploaded image |

New rules: `pollOk` (shape, per-option checks, close time via `request.time.toMillis()`), `pollOpen`, the `votes/{voter}` match, `config/rating` (`allow get: if true`), and `publicEdit` now refuses a message that has a `poll`. **None of this has run in the emulator.** New tests: 7 unit, 2 emulator (unrun), 25 browser checks (S8 polls, S9 rating and background). Totals: 76 unit tests, 96 browser checks. Checklist items 27-30 below.

**Deploy order:** publish the rules (they must include `config/rating` and the votes match) **before** the new client, otherwise vote writes are refused and the login screen cannot read the rating (it hides itself on any error).

**ASO removed (2026-11-29, owner decision).** Deleted `tools/ref-client.mjs`, `tools/mock-firebase.mjs`, `tests/ref-client.test.mjs`, `docs/ASO_SETUP.md` and the `mock`/`ref` npm scripts. Kept `docs/PROTOCOL.md` and `docs/interop-vectors.json` (spec and frozen crypto vectors for a future general API). Unit tests are now 59 (the 17 reference-client tests went with it); browser checks 96. The `flag` command and `config/leafio` only served the removed client.

## Mk 2.3.2: second verification pass (2026-11-29). STATUS: Chromium-tested against an in-memory Firebase stand-in; rules NOT run in the emulator

| Found by | Problem | Fix | Checked |
|---|---|---|---|
| Code review of `leafio-safe.js` | **`linkify` deleted trailing punctuation after a URL** ("see https://x.com." lost its ".", "(see https://x.com)" lost its ")") and cut Wikipedia-style `..._(b)` links | punctuation stays as text after the link; a closing ")" stays in the link only if the URL opened one; 2 unit tests (the first fails on the old code) | V |
| Review of CI | CI ran only unit tests + syntax: it never ran the use-before-declaration check, the smoke test or the browser suite (the Mk 2.3 crash class) | CI job now runs `tools/check-all.sh`; with `CI=true` a skipped step (no TypeScript, no Chromium) FAILS; the type step now detects a crashed checker | V locally (a planted use-before-declaration fails the script); the GitHub workflow itself has NOT been run |
| Review | `package.json` said 2.1.0 | 2.3.2, `npm run check`, `typescript` dev dependency, `engines` | V |
| Browser suite S5 | The app had **no ARIA at all**; Settings inputs and mood buttons had no accessible name | names on icon buttons and controls, `role=textbox` editor, live regions, dialogs (`role=dialog`, `aria-modal`, Tab focus trap, focus returns to the opener), `aria-pressed` | V (Chromium; no screen reader was used) |

New: the test server now sends the real `public/_headers` with the CSP **enforcing** and any violation fails a run (proved by planting violations). Scenarios S5 accessibility, S6 hostile profile/message/attachment data (everything rendered inert, no fix needed), S7 avatar upload. Totals: 69 unit tests, 71 browser checks. The CSP result covers only the features the scenarios exercise.

## Mk 2.3.1: first verification pass (2026-11-29). STATUS: Chromium-tested against an in-memory Firebase stand-in; rules NOT run in the emulator

| Found by | Problem | Fix | Checked |
|---|---|---|---|
| Smoke test, then real Chromium | **Page crashed on load for everyone**: `editor.addEventListener(...)` (app.js, edit/Esc handler) ran before `const editor` was declared (TDZ `ReferenceError`), so the module aborted and the login button did nothing | `const editor = $('#editor')` moved next to the `$` helper | V (original reproduced in browser; fixed build passes) |
| Browser formatting test | `fontStack` quoted `Georgia, serif` / `Courier New, monospace` as ONE family name, so both fonts silently fell back to sans-serif | quote only the family; generic keyword unquoted; unit test added | V |
| Review of the checker | `tools/check-all.sh` ignored TS2448/TS2454 (use before declaration), which is exactly what the crash was | now fails on them | V |

New: `tools/browser/` (`harness.mjs`, `fb-stub.mjs`, `serve.mjs`, `load.mjs`, `e2e.mjs`), `npm run test:browser`, step 5 of `check-all.sh`. 47 browser checks pass (sign-in; #everyone send/edit/Esc; DM round trip with a Node-side peer incl. v3 edit and key-change block/trust; formatting; reply; moderator pin; theme; every top-bar sheet; non-mod restrictions). The stand-in is NOT Firebase: it proves nothing about rules or indexes.

Documentation checked against official docs: `Map.get(key, default)`, string `<`, `split(regex)`, rules complexity limits (no `let` used, max 3 path captures).

## Mk 2.2: Phase 0 and Phase 1 of the roadmap (this batch)

| Roadmap item | What was built | Where | Checked |
|---|---|---|---|
| Phase 0: presence cost | Presence moved to `presence/{uid}`; heartbeat 1 min → **5 min**; "online" = seen within 7 min; a heartbeat no longer re-sends the whole profile to everyone. Reads from presence fall from ~N² per minute to ~N²/5, and profile snapshots stop firing every minute | `app.js`, rules | R (rules), **UNK** (measure in the Usage tab) |
| 12 Presence indicator | Settings → "Appear offline": stops the heartbeat (last-seen does not betray activity); you are always shown offline after sign-out | `app.js`, `userState.invisible` | R |
| 15 Idle sign-out | 10 minutes without input signs out: warning at 9:30, goes offline, **deletes the cached key**, clears memory. A laptop that slept an hour signs out on wake | `leafio-idle.js`, `performLogout` | V (6 tests, injected clock) |
| 5 Formatting | Likely cause fixed: font/size/colour controls lost the selection. The last selection is remembered and restored, styling no longer nests spans, the words stay selected for the next style, colour picking no longer steals focus. Extraction moved to `leafio-safe.js` and tested | `app.js`, `leafio-safe.js` | V (7 tests on the extractor + round trip), **UNK** (needs your browser, see checklist 15) |
| 3 Private stars | ☆/★ on any message; a "★ Starred" list per conversation (loads each message, decrypts DMs, skips deleted). Stored in your private `userState`, capped at 200 | `app.js`, rules | R |
| 4 Reply | ↩ on any message; a bar shows what you reply to; the quote above the reply is looked up live. **Only the id and author are stored**, never the text, so deleting the original removes its text from every reply. In DMs the reference is inside the ciphertext | `app.js`, `leafio-safe.js`, rules | V (`cleanQuote`), R (rules) |
| 13 Mood | five emojis, validated in rules | `app.js`, rules | R |
| 14 "I am exponential at … my hobby is …" | two ≤ 40-character fields, rendered as text | `app.js`, rules | R |
| README / `SECURITY.md` | README rewritten to match reality (E2EE scope, AI-assistance wording, current features); `SECURITY.md` added | repo root | n/a |

New tests: 13 more unit tests (39 total) and 3 more rules tests (presence, userState, replies, mood limits). `probe.mjs` gained D15–D17 (forged presence, another user's stars, a reply smuggling text).

**Rules changed again:** users no longer accept `online`/`lastSeen` (the old site's heartbeat will fail, which is fine once it is retired), and gain `mood`, `skill`, `hobby`. Re-run `npm run test:rules` before publishing.

## Mk 2.3: Phase 2/3 items built (edit, pins, private profile, themes). STATUS: written, partly unit-tested, NOT browser- or emulator-tested

| Roadmap item | What was built | Where | Checked |
|---|---|---|---|
| 1 Edit own message | ✎ on your own messages. DMs re-encrypt as **envelope v3** (same key as v2; the revision number is in the AAD; the database accepts only `rev = old + 1`, `v == 3`, server `editedAt`). `#everyone` edits update `text`/`rich` with the same `rev` rule. "(edited)" label; a warning if a lower revision than one already seen this session is shown (rollback hint). Earlier formatting is dropped when you edit (plain text is loaded). Deleting also clears `rev`/`editedAt`. No edit time limit (owner question) | `leafio-crypto.js`, `app.js`, rules | V (crypto: 3 tests + v3 vector), V (ref-client reads v3), R (rules + UI) |
| 2 Pins | 📌 on a message. DMs: either participant, max 5, ids stored on the thread document. `#everyone`: **moderators only** (custom claim `mod`; `node create-user.js mod add <handle>`; takes effect at next sign-in), max 10, stored on `rooms/everyone`. "📌 N pinned" bar and list with Jump/Unpin. Starred and pinned lists share one loader | `app.js`, rules, `create-user.js` | R |
| 11 Availability (+ a privacy fix) | New `profilePrivate/{uid}`: readable only by its owner and **mutual followers (enforced by rules)**. Holds "Available today HH:MM–HH:MM" (shown converted to the viewer's time zone, only on the day it was set) and the game links marked "mutuals only". **Found while building it:** that "mutuals only" setting was cosmetic before, because the links sat on the world-readable profile. Links now move to the private record at the owner's next sign-in; `node create-user.js migrate-private-links` moves everyone's at once | `app.js`, `leafio-safe.js`, rules, `create-user.js` | V (helpers: 2 tests), R (rules, UI) |
| 7/8 Themes | Settings → Theme (preset + optional accent, autosaves). Owner-wide theme with `node create-user.js theme global <preset> [#rrggbb] [forced]` (forced wins over personal choices). A theme is **data, never CSS**: five fixed presets + a `#rrggbb` accent, applied through CSS custom properties; an accent that would be unreadable (<3:1) is ignored. Light theme deliberately not included | `leafio-theme.js`, `app.js`, rules, `create-user.js` | V (6 tests incl. WCAG contrast of every preset), R (UI/rules) |

Not built (need your decisions or a larger design): 6 thread background, 9 temporary stickers, 10 secondary avatar, 16 login-screen rating, 17 polls, 18 private group threads. See `docs/NEXT_STEPS_MK3.md`.

Contract note: **envelope v3 (edited messages)** is new on the wire. A client that only knows v1/v2 must show "unsupported" for it (the reference client reads it). The vectors file gained `dm.v3Message` (additive; existing keys unchanged).

## Baseline for the game client (contract 1.3)

| Piece | What | Checked |
|---|---|---|
| `tools/ref-client.mjs` | Node reference client: the exact REST + crypto sequence the game must implement; CLI incl. `selftest` | V (16 end-to-end tests) |
| `tools/mock-firebase.mjs` | Local mock of Auth + Firestore REST, seeded from the vectors, with a behavioural model of the DM rules and failure injection | V (used by the tests); **not** the real rules |
| `tests/ref-client.test.mjs` | 16 scenarios: v1/v2 read, send round trip, create-first thread, not-mutual/no-key, unfollow, key pinning, idempotent retry, 500 retry, token refresh/revoke, hostile rows, remote switch, selftest | V |
| `config/leafio` + `create-user.js flag` | Remote on/off switch for the game, read-only for members | R (rules test written) |
| `create-user.js link/unlink` | Mutual follow for test accounts | R |
| `docs/ASO_SETUP.md` | Dummy-project setup, mock usage, `selftest`, C# class map | n/a |

**A contract correction found while building the mock:** a GET (or a query) on a thread that does not exist yet is refused (**403, not 404**), because the read rule looks at `resource.data.participants`. The earlier "GET, then create on 404" flow would not have worked. The contract now says create-first (200/409 = ready, 403 ⇒ GET fallback). Confirm with `selftest` on the dummy project.

## Found after the first hand-over (critical): open sign-up

By default **anyone with the public API key can register a Firebase Auth user** (Firebase's docs: users "can sign up … without administrative intervention"; it is disabled in Authentication → Settings → User actions). The original rules, and my first Mk 2.1 rules, only asked *"is the caller signed in?"*, so a stranger could register and then read every profile and `#everyone`, post, claim handles and spam. "Admin-created accounts only" held only if that console switch was off.

Fix (defence in depth, both needed):
1. **Rules:** `signedIn()` now means *signed in **and** carries the `member` custom claim*, which only `create-user.js` (Admin SDK) can set. Zero extra reads. Tested in `rules.test.mjs` ("self-registered stranger", "claim removed").
2. **Console:** turn sign-up off, turn Anonymous off, turn email-enumeration protection on (`docs/ROBUSTNESS_TEST_PLAN.md` §0).
3. **Page:** refuses a signed-in user without the claim (forces one token refresh first) with "This account is not enabled for Leafio."
4. **Admin:** `add` sets the claim; **`migrate-members` must be run once for existing accounts, before the new rules are published**; `disable` clears it (an already-issued token lives up to one hour).

## Fixed

| ID | Problem | Fix | Where | Checked |
|---|---|---|---|---|
| L-01 | DM attachment link stored in plaintext (Wormhole links carry their key) | Attachment is part of the encrypted envelope `{b,r,f}`; rules reject a top-level `file` on DMs | `app.js send()`, `firestore.rules` | R (rules), V (envelope cleaning) |
| L-02 | Every member could download everyone's password-wrapped private key | Moved to `userSecrets/{uid}` (owner-only); legacy copies migrate at login, or all at once with `node create-user.js migrate-keys`; new wraps are v2 (iterations recorded, uid bound as AAD) | `app.js loadSecret`, `leafio-crypto.js`, rules, `create-user.js` | V (wrap tests), R (rules) |
| L-03 | No key authentication: a swapped public key went unnoticed | Trust-on-first-use pins per device; any change **blocks sending** until the user reviews both fingerprints; fingerprints and "Safety numbers" in profile and chat bar; live detection while a chat is open; rules reject a published key containing the private scalar | `app.js prepareSharedKey/openSafety`, rules | V (fingerprints), R (UI flow) |
| L-04 | Attachment URL used unvalidated on read (`javascript:` sink) | Validated on read: only `https://*.wormhole.app`; also enforced in rules for `#everyone`; strict CSP | `leafio-safe.js`, rules, `_headers` | V |
| L-05 | One malformed message (`rich:[null]`) broke the whole channel for everyone | Defensive parsing, run/length caps, per-message `try/catch`, render-token so a stale render cannot overwrite a newer one | `leafio-safe.js`, `renderMessages` | V |
| L-06 | DM messages: plaintext allowed, unbounded size, still writable after unfollow | Rules: ciphertext only, exact key set, `v == 2`, size caps, both follow edges re-checked on every message | rules | R |
| L-07 | Non-canonical thread ids allowed duplicate threads | Rules require sorted participants and matching id; client stops re-writing the thread on every open | rules, `openRoom` | R |
| L-08 | Profile fields unvalidated; external avatar URL = IP-harvesting pixel; username not tied to the `usernames` claim | Field validation in rules; avatars only inline JPEG data (rules + `safePhoto`); handle change is one atomic batch tied to a `usernames` claim; CSP `img-src 'self' data:` | rules, `app.js saveProfile`, `leafio-safe.js` | V (`safePhoto`), R (rules) |
| L-09 | Any member could rewrite the whole reactions map (forge others') | One document per (message, emoji, user); the document id must end in the caller's uid; old map shown read-only | `app.js`, rules | R |
| L-10 | Typing and notifications writable by anyone; fake "security" notifications possible; typing rooms readable by outsiders | Typing is one document per person per room with a membership check; notifications carry only a kind + sender uid (the page composes the text) and require a real request/edge | `app.js`, rules | R |
| L-11 | Handle claims: any loginEmail, any handle, no format check | Handle regex and `loginEmail == token.email` in rules | rules | R |
| L-12 | Static ECDH key, no KDF, no AAD (replay / re-attribution possible) | **Envelope v2**: HKDF key bound to thread and both uids; AAD = thread · message id · sender uid. v1 stays readable | `leafio-crypto.js` | V |
| L-13 | Cached decryption key survived logout and sat on a shared `github.io` origin | Logout deletes the cached key; password is dropped from memory after unlock; dedicated origin + CSP (see CLOUDFLARE.md) | `app.js`, `_headers` | R |
| L-15 | Deleter anonymity relied on the client; `deletionLog` unvalidated | Rules require the tombstone to drop `uid` and content; log entries are shape-checked | rules | R |
| L-16 | `btoa(String.fromCharCode(...bytes))` throws on large buffers | Chunked base64 | `leafio-crypto.js` | V |
| — | Admin `passwd` left users with a key nobody could open (no way to create a new one) | `passwd` now also signs out all sessions and resets the DM identity; new `reset-key`, `disable`, `enable`; min password 12 | `create-user.js` | R |
| — | Password change could leave the key and the password out of step if the second write failed | Re-wrap → store → change password → roll back on failure | `changePassword` | R |
| — | Set-up/unlock dead-end when no key existed and no password was in memory | `promptUnlock` has `unlock`, `setup`, `reset` modes; password is verified against Firebase before a key is created | `app.js` | R |
| — | Firebase Auth loaded Google's popup/redirect machinery at start-up (blocks a tight CSP) | `initializeAuth` with explicit persistence | `app.js` | R |

## Not fixed here (and why)

| Item | Why | Mitigation |
|---|---|---|
| **L-14 rate limiting / free-tier exhaustion** | Firestore rules cannot rate-limit | Budget alerts; consider App Check; a server component later |
| Past exposure of wrapped keys | They were readable by every member until `migrate-keys` runs | Run it, then have people with short passwords change them (Settings → Security) |
| No forward secrecy / post-compromise recovery | Needs a ratchet protocol, a larger project | Envelope v2 is the foundation; do not improvise a protocol |
| `usernames` readable by exact id without login | The login screen needs it before anyone is signed in | Accepted: reveals that a handle exists and its login email |
| `#everyone` is plaintext; metadata (who, when, follow graph partly, presence) is visible to the operator | By design | Labelled in the UI |
| Hosting/deploy account is in the trusted base | Whoever can change the served JS can capture the password typed into the login form | 2FA/passkeys on GitHub **and** Cloudflare, protected branch; vendoring the Firebase SDK + SRI is a follow-up (no network in this review to download it) |
| Passwords are used exactly as typed (no Unicode normalisation) | Changing it would lock existing keys | Documented in `docs/PROTOCOL.md` |

## What was NOT run

- **Firestore rules in the emulator.** `tests/rules.test.mjs` is written but could not be executed in this review (no network, no Firebase tooling). Run `npm install && npm run test:rules` first; expect possible small fixes. Two constructs deserve a look if a test fails: string comparison `participants[0] < participants[1]`, and `roomId.split('_')`.
- **The page in a browser.** (Updated for Mk 2.4.1.) `app.js` passes a type check, loads under a stubbed Firebase and DOM, and the real page runs in Chromium against an in-memory Firebase stand-in (119 checks). Firefox and Safari, a real device, and the real Firebase SDK have not been used: use the checklist below.
- **CSP.** Ships as `Content-Security-Policy-Report-Only`. Enforce it only after the console is clean.

## Browser checklist (on the Cloudflare preview URL, with test accounts)

1. Log in (handle + password). Wrong password shows the generic error.
2. First login of a legacy account: console shows no errors; `userSecrets/{uid}` appears and the profile's `wrappedPrivateKey` is gone.
3. Open a DM with a mutual follow: chip shows "🔒 End-to-end encrypted · XXXX XXXX". Send, receive on a second browser. Old (v1) messages still readable.
4. Firestore console: a new DM message has only `uid, createdAt, ct, iv, v:2`. No `text`, no `file`.
5. Send a Wormhole attachment in a DM: Firestore shows nothing about it outside `ct`.
6. Admin: `node create-user.js reset-key bob --yes` (since v1.6.0 `--yes` is required). Bob logs in; Alice's open chat flips to "⚠ Key changed", sending is blocked, the safety-numbers sheet shows old/new fingerprints; "trust" unblocks.
7. Reactions and typing work; a forged reaction via the console is rejected.
8. Change handle; log out; log in with the new handle. Old handle no longer resolves.
9. Change password; log out/in; DMs still decrypt. (Failure path: block `identitytoolkit` in dev tools mid-change; the old password must still work.)
10. Log out; IndexedDB `foxie-keys` no longer holds `priv:<uid>`; log in again prompts nothing extra.
11. Settings → Security → "Reset encryption key…" asks for the password and warns about old DMs.
12. Console: no `[Report Only]` CSP violations while doing all of the above.

### Added with Mk 2.3 (all UNTESTED in a browser)
20. Edit: hover your own message → ✎; the text loads into the box, bar says "Editing…"; change it, send. Both browsers show "(edited)". Firestore for a DM: the document gained `rev: 1`, `v: 3`, `editedAt`, a new `ct`/`iv`; no plaintext. Esc cancels. Edit again → `rev: 2`. Try to edit someone else's message through the console: refused.
21. Pins (DM): 📌 on a message in a DM → the "📌 1 pinned" bar appears for BOTH people; Jump scrolls; Unpin removes. A 6th pin is refused politely.
22. Pins (#everyone): as a normal member there is no 📌 button. `node create-user.js mod add <handle>`, sign that person out and in: the button appears and works.
23. Availability: Settings → "Available today" 18:00–20:00 → Save. A mutual follower's profile card shows it in their own time zone. A non-mutual member's card shows nothing and a direct read of `profilePrivate/<uid>` is refused. The next day it disappears.
24. Mutual-only links: add a game link, "Make private", Save. Firestore: it is in `profilePrivate`, NOT in `users.gameLinks`. A non-mutual member cannot see it.
25. Themes: pick Midnight, Forest, Plum, High contrast: the page recolours at once and survives reload; a bad accent (near-black) is ignored. `node create-user.js theme global forest forced` recolours everyone and the personal choice stops applying; `theme clear` undoes it.
26. Console: no errors in any of 20–25; no `[Report Only]` CSP violations.
27. Polls: in `#everyone` tap 📊, make a poll with 3 options and "In 1 hour". It appears for everyone; two accounts vote, counts and percentages update live in both; change a vote; tap your choice again to withdraw. In Firestore there is exactly one `votes/<uid>` document per voter. A poll cannot be edited (✎ keeps the text only if you edit a normal message). A DM has no 📊 button.
28. Polls, closed: create one with "In 1 hour" and set the stored `closesAt` into the past in the console (or wait): the options turn grey and say "closed"; voting is refused by the rules.
29. Login rating: `node create-user.js rating set 4.7 23 "testers"` then open the site signed out: ★ line appears. `rating clear`: it disappears. In a private window there is no console error.
30. Background: `node create-user.js theme bg aurora` → message area gets the gradient for everybody; `theme bg none` removes it; `theme global midnight` afterwards keeps the background.

### Added with Mk 2.2
13. Presence: with two browsers, the other one shows 🟢 within a minute of loading; tick "Appear offline" in Settings and the dot goes grey for the other browser, and "last seen" stops moving. Sign out: grey.
14. Idle: leave a tab alone for 10 minutes (or set `IDLE_MS` to 60 000 to test): a warning toast appears at 30 s before, then you are signed out and `priv:<uid>` is gone from IndexedDB. Moving the mouse during the warning cancels it.
15. **Formatting (the item to prove):** type a sentence, select two words, then in turn: press **B**, **I**, **U**, **S**; choose a Font; choose a Size; pick a Colour. After each, the words keep their selection and the new style shows. Send, then check the message renders identically on the other browser. Repeat inside a DM. Try "⨯" (clear). If any step does nothing, note which browser and which step.
16. Stars: hover a message → ☆ → it becomes ★ with a gold star on the row; open "★ Starred": it lists it; "Unstar" removes it. Delete the message from its author: it drops out of the list. Stars are not visible to the other browser.
17. Reply: ↩ on a message, the bar shows the quote, send; the reply shows "↩ name  quoted text"; clicking it scrolls to the original. Delete the original: the reply says "message deleted". In Firestore, a DM reply's document still only has `uid, createdAt, ct, iv, v`; an `#everyone` reply has `q: {id, uid}` and no quoted text.
18. Mood / blurb: set a mood and the two blurb fields in Settings → Identity → Save; open your profile card and the other browser's view of it.
19. Firestore usage: compare the Usage tab for 30 minutes with 3 browsers open before and after (reads from presence should be far lower).
