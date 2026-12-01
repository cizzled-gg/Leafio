# What changed in Leafio 2.1, and what is still open

Source of the findings: `qs_arch_review.md` (L-01 … L-17). Evidence labels: **V** = verified by running code in this review, **R** = fixed by reading and reasoning only (needs your browser/emulator run), **—** = cannot be fixed in this layer.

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
6. Admin: `node create-user.js reset-key bob`. Bob logs in; Alice's open chat flips to "⚠ Key changed", sending is blocked, the safety-numbers sheet shows old/new fingerprints; "trust" unblocks.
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
