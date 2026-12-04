# Leafio robustness & attack-surface test plan

Scope: your own deployment (a dummy Firebase project first, then production). Everything below is something an attacker can do **from a browser and the public source**, which is what "inspecting the website" gives them. Run it as defence: you are looking for the places where the answer is not "refused".

Labels: **V** verified from Firebase's official docs in this review · **R** from reading the code · **UNK** needs a run to know.

## 0. "They can find my API key by inspecting the site": what that really means

| Question | Answer |
|---|---|
| Can they see it? | **Yes, always.** The key is in `app.js`'s `firebaseConfig` and in every request the browser makes. It cannot be hidden from a web page. Your source is also public on GitHub. |
| Is that a vulnerability? | **No, by Firebase's design (V).** Firebase's docs say API keys for Firebase services only *identify* the project, are "OK to include in code or checked-in config files", and that data access is controlled by **Security Rules** and **App Check**, "not by keeping the key secret". |
| What can someone do with the key? | Call the same Firebase endpoints your site calls: sign in (if they have credentials), look up handles, **try to register accounts (V: allowed by default)**, send requests to Firestore. Whether any of that *succeeds* depends on rules, Auth settings and key restrictions. |
| What would actually hurt? | (1) **Open sign-up** + rules that trust "signed in". Closed here: rules now require an admin-set `member` claim. (2) A key that is **unrestricted** and works for billable APIs (Maps, Gemini…): bill abuse. (3) **Quota exhaustion** of the free tier by anyone who can write or read a lot. (4) **Password guessing** against the predictable `handle@wire.local`. (5) Mistakes in rules. |
| What is a secret here? | The **service-account JSON** (admin script), your **Cloudflare/GitHub/Firebase console logins**, and **users' passwords**. Never the web API key. |

Do these five things regardless of anything else:
1. Authentication → Settings → **User actions**: untick **Enable create (sign-up)** (V: documented; end-user sign-up then returns `auth/admin-restricted-operation`). Admin-created accounts still work. Some projects are asked to upgrade to Identity Platform to see this switch (reported by other users, **UNK** for yours).
2. Authentication → Sign-in method: only Email/Password enabled; **Anonymous off**.
3. Authentication → Settings → **Email enumeration protection** on.
4. Google Cloud → Credentials → the browser key: **API restrictions** = Identity Toolkit API, Token Service API, Cloud Firestore API (nothing else). Optionally HTTP-referrer restriction (friction only: a script can send any Referer).
5. Billing: set a **budget alert**, and consider staying on the Spark plan so a flood cannot become a bill.

## 1. How to run the tests

```
node tools/probe.mjs --i-own-this-project --project <id> --key <apiKey> --site https://<host>             # no account needed
node tools/probe.mjs --i-own-this-project --project <id> --key <apiKey> --site https://<host> \
     --user <test-handle> --password <test-password> --writes                                              # + hostile-member writes
npm install && npm run test:rules                                                                          # rules in the emulator
npm test                                                                                                   # crypto, rendering, idle, theme + rules cross-check + probe self-tests (73)
npm run test:browser                                                                                       # 119 checks in Chromium, incl. the page-vs-rules cross-check
```
`probe.mjs` checks, with an exact-403-or-it-doesn't-count rule: **A** sign-up/anonymous/enumeration, **B** every collection without a token, **C** a *self-registered stranger* (only if sign-up turned out to be open), **D** a hostile member (forged sender, cross-account writes, notification injection, reaction forgery, key with private scalar, external avatar, oversized fields, `javascript:` attachment), **E** hosting (CSP enforced, no inline script/eval, nosniff, framing, referrer policy, repo files not published, no secret-shaped strings in the shipped JS), **F** whether the key works for billable Google APIs. It refuses to run without `--i-own-this-project`, never brute-forces and never floods. `--no-key-scope` skips the Google API-key checks (F).

**Read a PASS in D correctly.** A refusal only proves something if the same request, made valid, is accepted. Since Mk 2.4.1 the probe first makes a valid server-time write (**D0d**, your own presence) and a valid own message (**D23c**) and an own edit (**D23a**); if a control is refused it reports INCONCLUSIVE and does not run the attack checks. The attack writes use `documents:commit` with `REQUEST_TIME`, so they are refused for the property they test (forged uid, size, URL, extra key) and not because of a wrong timestamp. D25 turns the probe's own message into a tombstone: one deleted stub per run stays in `#everyone` of the project you probe (rules forbid removing it), so use a dummy project.

*Its logic is tested against a mock server (`tests/probe.test.mjs`: secure server all PASS, leaky server FAIL, refused control stops the run). It has never been run against live Firebase, and whether the real rules accept a `REQUEST_TIME` transform as `== request.time` is unknown until D0d runs.*

## 2. What an inspector can learn, and what stops them

| They look at | They learn | What stops them | Test |
|---|---|---|---|
| `app.js` | project id, API key, collection names, every field name, the `@wire.local` pattern, the whole protocol | nothing; assume it is all known. Security must not depend on obscurity | read it yourself as an attacker |
| Network tab | requests/ids, your uid, ID token (theirs only) | TLS; tokens are per user | n/a |
| `GET /usernames/<handle>` | whether a handle exists, its uid and login email | accepted trade-off (login screen needs it) | probe **B9** |
| GitHub history | any secret ever committed, even if deleted later | n/a if none | §3-H1 |
| `/create-user.js`, `/package.json` | admin workflow, dependency list | only `public/` is served now (the old Pages site served the repo root) | probe **E7** |
| Source map / debug files | none shipped | — | probe **E7** |
| The rules (inferred by probing) | shape of every allowed write | the rules themselves | emulator tests, probe **D** |

## 3. Test matrix

### A. Account entry and authentication
| ID | Test | Expected | How |
|---|---|---|---|
| A1 | Register a user through the public sign-up REST call | refused (`ADMIN_ONLY_OPERATION`/`OPERATION_NOT_ALLOWED`) | probe A1 |
| A2 | Anonymous sign-in | refused | probe A2 |
| A3 | If A1 is open anyway: that stranger reads `users`, `#everyone`, any DM, `userSecrets`; posts; claims a handle | **every one refused** (no `member` claim) | probe C-checks; `rules.test.mjs` "self-registered stranger" |
| A4 | Login error for a real handle vs an unknown handle | identical message | probe A3 |
| A5 | Password guessing | Firebase throttles (`TOO_MANY_ATTEMPTS_TRY_LATER`); passwords ≥ 12 characters; **do not brute-force your own production**: check the policy, not the speed | manual: 6 wrong attempts on a test account, observe the throttle |
| A6 | Disabled/removed member (`create-user.js disable`) | after ≤ 1 h (token lifetime) every request is refused; sessions revoked | disable a test user; keep a tab open; observe |
| A7 | Token theft by XSS | no inline script, strict CSP, validated rendering | see C |
| A8 | Password change on the website while the game/another tab is signed in | other sessions get `E_SESSION_EXPIRED` on refresh | manual |

### B. Authorization (the rules)
Run `npm run test:rules` (≈45 cases) and probe **B/D**. Additionally, by hand in the console of a test project: create documents **with the Admin SDK / console** that a client could never write (legacy shapes, wrong types) and check the page copes (see E).

| ID | Test | Expected | How |
|---|---|---|---|
| B1 | Read another user's `userSecrets`, DMs, notifications, typing, follow edges | refused | probe D2, `rules.test.mjs` (**unrun**) |
| B2 | Write as another uid (messages, reactions, notifications, profile) | refused | see `rules.test.mjs` (**unrun**), probe D |
| B3 | Publish a key with the private scalar; external avatar URL; 100 kB bio; non-hex colour | refused | see `rules.test.mjs` (**unrun**), probe D |
| B4 | DM message with plaintext, extra fields, `v:1`, oversize `ct`, top-level `file` | refused | see `rules.test.mjs` (**unrun**), probe D |
| B5 | Message after unfollow | refused | see `rules.test.mjs` (**unrun**), probe D |
| B6 | Replay a DM ciphertext into another thread / change its message id / flip its `uid` (requires admin write) | page shows "can't read this message", never plaintext | see `rules.test.mjs` (**unrun**), probe D |
| B7 | Thread id with reversed participants | refused | see `rules.test.mjs` (**unrun**), probe D |
| B8 | Notification of a type other than the two follow kinds, or to a stranger | refused | probe D5 |
| B9 | Edit your own message skipping a revision (rev + 2); edit someone else's message; edit a poll | refused | probe D23 / D24; `rules.test.mjs` (**unrun**) |
| B10 | A non-moderator writes the `#everyone` pins; a participant pins more than 5 in a DM | refused | probe D19; `rules.test.mjs` (**unrun**) |
| B11 | Read another member's `profilePrivate` without a mutual follow; write someone else's | refused | probe D20 (+ D20a control); `rules.test.mjs` (**unrun**) |
| B12 | A theme whose accent carries CSS, an uppercase or non-hex accent, or a preset not on the list | refused | probe D21 / D22; `rules.test.mjs` (**unrun**) |
| B13 | Forge another member's presence, reaction, read markers or typing stamp | refused | probe D6 / D7 / D15 / D16 |

### C. Client robustness (what the page does with hostile *data*)
Members can write arbitrary JSON straight to Firestore, so the page must treat everything it reads as untrusted. Rules now block most shapes, but **old documents, admin-written documents and decrypted envelopes from a peer** are still untrusted.

Inject these in a **test project** (console or Admin SDK) one at a time into `rooms/everyone/messages` and, encrypted by a second test account, into a DM. For each, reload and check: the page renders, the channel is not blank, other messages are intact, the console has no uncaught error.

| ID | Document | Expected |
|---|---|---|
| C1 | `rich: [null]`, `rich: "x"`, `rich: [{t:{toString:1}}]`, 5 000 runs | plain text fallback / capped, no crash (unit-tested) |
| C2 | `text: "<img src=x onerror=alert(1)>"`, `<script>`, `"><svg onload=…>` | shown as literal text; no alert |
| C3 | `file.url`: `javascript:`, `data:`, `http://wormhole.app`, `https://wormhole.app.evil.com` | "Attachment blocked" card, no link |
| C4 | `text` 5 MB; `ct` not base64; `iv` 8 bytes; `v: 99` | stub message; no hang |
| C5 | Missing `createdAt`, `createdAt` as a string, `uid` as an object | message skipped or stubbed, ordering intact |
| C6 | `users/{uid}.photo` = `https://tracker.example/p.png`, `data:image/svg+xml…`, 5 MB | initials shown; **no request to tracker.example** (watch the Network tab) |
| C7 | `users/{uid}.nameColor = "red;position:fixed"`, `nameFont = "x\"onload=…"`, 2 000-char `bio` | rendered inert / clipped |
| C8 | Reaction doc with a 10 000-char emoji; 5 000 reactions on one message | capped by query limit; page stays responsive |
| C11 | Poll abuse: 1 or 7 options, empty/long/non-string option, `closesAt` in the past or > 30 days or not a number, poll with `rich`/`file`, question > 200, editing a poll, voting as another uid / with a bad index / with a forged time / on a closed, deleted or non-poll message, withdrawing someone else's vote | refused | `tests/rules.test.mjs` poll test (**unrun**); client side: unit + browser S8 |
| C12 | `config/rating` read signed out; list, write, delete | `get` allowed; everything else refused | `tests/rules.test.mjs` (**unrun**), browser S9 |
| C15 | `typing/everyone/who/<uid>.at` stamped hours in the future by a member | no "is typing…" (stamps more than 10 s ahead are ignored); the rules only require `is timestamp` | browser S10 (V; fails on the old code) |
| C16 | A delete the rules refuse (tombstone refused) | message intact, toast "Delete failed", **no** `deletionLog` entry (one atomic batch) | browser S10 (V; fails on the old code) |
| C10 | Hostile profile (`displayName`, `status`, `bio`, `skill`, `hobby`, `mood`, `nameFont`, `nameColor`, `photo`, `gameLinks`, `theme`) and hostile #everyone message (`text`, `rich`, `file`, `q`) | rendered inert, no request to the attacker host, no CSP violation | browser suite S6 (V, Chromium, stubbed Firebase) |
| C9 | `publicKey` = `{}`, wrong curve, with `d`, with huge strings | "Invalid encryption key" flag; no send |
| C13 | `wrapped` blob with `iters: 2e9` | refused before any PBKDF2 work (unit-tested) |
| C14 | A 300-message window of 5 000-char messages | scrolls, renders < 2 s on a mid phone |

### D. Cryptography and keys
`npm test` (26 tests) plus manual:

| ID | Test | Expected |
|---|---|---|
| D1 | Wrong password at unlock | "Wrong password", key stays locked, no crash |
| D2 | Peer resets their key (`create-user.js reset-key <handle> --yes`; without `--yes` it must stop and warn) | your chat shows **⚠ Key changed**, sending blocked, both fingerprints visible, old messages show "can't read" |
| D3 | Operator swaps `users/{peer}.publicKey` | identical to D2 (this is the MITM case) |
| D4 | Clear browser data, log in again | password unlocks; **pins are gone** so peers are trusted on first use again: expected limitation, compare fingerprints for high-value contacts |
| D5 | Log out | `priv:<uid>` removed from IndexedDB |
| D6 | Admin `passwd <handle> <pw> --yes` (without `--yes` it must stop and warn) | user can log in, new key is created, contacts see D2 |
| D7 | Two tabs, key reset in one | the other tab updates or blocks; no silent send to the old key |

### E. Hosting and supply chain
| ID | Test | Expected |
|---|---|---|
| E1 | CSP enforced, no `unsafe-inline`/`unsafe-eval` in `script-src` | probe E1/E2 |
| E2 | Console clean of `[Report Only]` violations during a full feature tour | §docs/CHANGES.md checklist |
| E3 | Repo files are not published | probe E7 |
| E4 | No secret-shaped strings in shipped JS | probe E8 |
| E5 | `git log --all -p | grep -iE "private_key|BEGIN PRIVATE KEY|serviceAccount"`; run a secret scanner (gitleaks/trufflehog) on the full history | no hits. If a service-account key was **ever** committed: rotate it, do not just delete the file |
| E6 | The Firebase SDK is loaded from `www.gstatic.com` at a pinned version | accepted dependency on Google; vendoring + SRI is the follow-up |
| E7 | 2FA/passkeys on GitHub, Cloudflare, Firebase/Google accounts; no shared logins | checklist |
| E8 | A PR that touches `public/` requires review | branch protection |

### F. Availability and cost (the quiet way a small project dies)
| ID | Finding / test | Why it matters |
|---|---|---|
| F1 | **Presence cost grows with the square of online users (R).** Each online client writes `users/{uid}` once a minute (`HEARTBEAT_MS = 60000`), and every client listens to the whole `users` collection, so each write is delivered (and billed as a read) to every client. Reads/min ≈ N². 5 users online ≈ 25/min · 20 users ≈ 400/min ≈ 24 000/h | Spark free tier ≈ 50 000 reads/day (RECALLED, verify): **20 users online for two hours can exhaust it with presence alone**; the app then fails for everyone until the daily reset |
| F2 | Every profile (up to 70 kB photo) is streamed to every client | page weight and read cost scale with users × avatar size |
| F3 | A member spamming `#everyone` / typing / reactions | rules cap size and shape, **not rate**. Quota alert + ability to `disable` a member are the controls |
| F4 | Run a soak: 3 browsers, 1 h, one message a minute; read the Usage tab in Firebase | numbers instead of guesses |
| F5 | Offline / flaky network: send while offline, reconnect | message appears once, no duplicate (Firestore SDK queues) |
| F6 | Clock skew (set the machine 2 h off) | typing indicator and "online" dots may be wrong, nothing breaks |

### G. Abuse and trust
| ID | Test | Expected |
|---|---|---|
| G1 | Impersonation: two accounts with the same display name | the `@handle` and, in DMs, the fingerprint distinguish them (handles are unique and rule-bound) |
| G2 | Social engineering through notifications | only follow kinds with text composed by the page |
| G3 | Unsolicited contact | follow needs acceptance; DMs need mutual follow; unfollow closes the thread |
| G4 | A member sharing a harmful file | links are Wormhole-only; the operator cannot see DM attachments. Moderation of E2EE content is a **policy** question, not a code one |

## 4. Exit criteria
Release when: all emulator tests pass; probe shows **0 FAIL** on the dummy project and on production; C1–C11 behave as stated; F1 is either fixed or you accept it with a written user cap; the five settings in §0 are done; the CSP is **enforcing**; the git-history secret scan is clean.

## 5. What this plan cannot show
A clean run proves the listed behaviours, not "100 % secure". Not covered: a compromised device or browser extension, a compromised Cloudflare/GitHub account, a malicious future change to the Firebase SDK, side channels, a user who chooses a weak password, and people simply showing messages to others.

### F. Page versus rules (static cross-check, no emulator)
`tools/rules-shape.mjs` runs at the end of `npm run test:browser`. The stand-in logs every document the page writes or reads; the tool checks that log against `firestore.rules` read as text.

| ID | What it catches | Result on this build |
|---|---|---|
| F1 | a write or read where no rule matches, or the rule is `if false` | none among 86 writes / 196 reads |
| F2 | a written or changed key that is not in the rule's `hasOnly` list | none |
| F3 | a key from the rule's `hasAll` list missing on create | none |
| F4 | a field the rule compares with `== request.time` written with the client clock | none |
| F5 | a value that breaks a top-level `matches(..)` or `in [..]` constraint | none |

Limits: necessary conditions only. It does not evaluate rules, so membership claims, follow edges, sizes, nested values and `get()` lookups are not checked, and it only sees flows the browser scenarios exercise (not covered: DM reactions, DM pins, decline / withdraw of follow requests, notification updates). `tests/rules-shape.test.mjs` proves it fails on planted mismatches. It does not replace `npm run test:rules`.
