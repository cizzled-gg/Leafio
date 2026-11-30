# Next steps after Mk 2.1: analysis of the README

Source: `https://github.com/cizzled-gg/Leafio/blob/main/README.md`, fetched today. It is **byte-for-byte the Mk 2 README from your zip (67 lines)**, so Mk 2.1 (this review's fixes) is not on GitHub yet and the README still describes the old site. Everything below assumes Mk 2.1 gets pushed first.

Labels: **R** from reading code · **V** verified in a run · **UNK** needs a decision or a run.

## 1. What the README says vs. what is true now

| README statement | Status |
|---|---|
| "provides E2EE without requiring E-Mail" | True for **DMs** only. `#everyone` is plaintext and metadata (who/when/online/follow state) is visible to the operator. Say so on the first screen. |
| "The entire codes are dictated or unilaterally checked by Claude … thread saved for trust" | Honest about AI authorship, but it reads as an assurance. It is **not an independent audit**. Suggest: "AI-assisted; reviewed by AI; no human security audit." The trust anchor is the tests and the open source, not the thread. |
| "Formatting … Not working" | Likely cause found (§3, item 5). |
| "Pfp: Any image uploaded" | Now: re-encoded to a ≤ 70 kB JPEG; external URLs are refused. |
| "Reactions" | Reimplemented as one document per reaction (forgery-proof). Old reactions still display. |
| "Delete self message" | Now a real tombstone: rules force the content and uid to be removed. |
| "Password: change indefinitely" | Now ≥ 12 characters and re-wraps the DM key atomically with rollback. |
| (missing) | Hosting, tests, threat model, known limits, how to report a vulnerability, admin workflow. Mk 2.1's README section covers the first three; add a `SECURITY.md`. |

## 0. Status (updated with Mk 2.2)

| Item | State |
|---|---|
| Phase 0 items 6–7 (presence cost, README + `SECURITY.md`) | **Built** |
| Phase 0 items 1–5 (push, emulator run, Firebase settings, migrations, probe) | **Yours**: nothing I can do from here |
| 3 stars · 4 reply · 5 formatting · 12 presence mode · 13 mood · 14 blurb · 15 idle sign-out | **Built**, need your browser run (checklist 13–19 in `CHANGES.md`) |
| 1, 2, 11, 16, 17 (Phase 2) · 6–10 (Phase 3) · 18 (Phase 4) | Not started. Items 2/6/8 first need the `mod` claim decision, 16 needs your definition of "rating" |

### Update (Mk 2.3, later the same week)
Built but **untested in a browser/emulator**: 1 edit · 2 pins (+ `mod` claim) · 11 availability (via the enforced `profilePrivate`) · 7/8 themes. See `docs/CHANGES.md` "Mk 2.3" and checklist items 20–26.
**Update (Mk 2.4):** 6/8 (owner-wide thread background, presets only), 16 (login-screen rating, set by the owner by hand) and 17 (polls in `#everyone` only) are built on stated assumptions, Chromium-tested, rules unrun. **Still open:** 9 (stickers), 10 (second avatar, needs the avatar split first) and 18 (group threads, needs the group-key design), plus the Phase 0 owner actions.

## 2. Do first (Phase 0, no new features)

1. Push Mk 2.1 to a branch; deploy the **preview** on Cloudflare; run the 12-step checklist in `CHANGES.md`.
2. `npm install && npm run test:rules` → fix anything the emulator finds (I could not run it).
3. The five Firebase settings in `ROBUSTNESS_TEST_PLAN.md` §0 (sign-up off, anonymous off, enumeration protection, key restricted to three APIs, budget alert).
4. `node create-user.js migrate-members` **before** publishing the new rules, then `migrate-keys`.
5. `node tools/probe.mjs …` against a dummy project, then production: **0 FAIL**.
6. Fix **presence cost** (`ROBUSTNESS_TEST_PLAN.md` F1): reads grow ~N² with online users. Suggested: move `online/lastSeen` to `presence/{uid}`, write on change plus a 5-minute heartbeat, treat "online" as `lastSeen` < 7 min, and stop pinging in hidden tabs (already) and when idle. This is a small change with a large availability payoff. **UNK**: your real user count; if you will stay under ~5 simultaneous users it can wait.
7. Replace the README with the Mk 2.1 version and add `SECURITY.md`.

## 3. The Mk 3 list, item by item

Effort: **S** hours · **M** a day or two · **L** a week or more. "E2EE" = interaction with encrypted DMs.

| # | Feature | What it touches | E2EE interaction | Risks / what must be designed | Effort | Phase |
|---|---|---|---|---|---|---|
| 1 | Edit own post | message update rule; `edited`, new `ct` | Re-encrypt under the same message id. **Rollback problem:** an operator could restore an older ciphertext. Add a monotonically increasing `rev` to the AAD and require `rev = old + 1` in rules (envelope v2.1 → bump the contract) | rules currently forbid any update except tombstone; edit history (do you keep it?) | M | 2 |
| 2 | Pin / unpin any message, globally | `dms/{t}.pins` or `rooms/everyone.pins` | Pins reveal only message ids | **"Any member can unpin any pin" is a grief vector.** Suggest: DMs: either participant; `#everyone`: a `mod` claim, not everyone. Cap the number of pins | S–M | 2 |
| 3 | Star messages privately | `userState/{uid}.stars` (owner-only) | none (ids only) | cap the list; stars on deleted messages should disappear | S | 1 |
| 4 | Reply | envelope `q:{id, preview}` for DMs; top-level `replyTo` for `#everyone` | **The preview must live inside the ciphertext** or it leaks the quoted text | render the preview with `textContent`, clip to ~120 chars; quoted message may be deleted | M | 1 |
| 5 | Correct the formatting system | `applyStyleToSelection`, toolbar | none | **Likely root cause (R/UNK until reproduced):** the font/size/colour controls are `<select>`/`<input type=color>` elements. Using them moves focus out of the editor, the browser's selection collapses, and `applyStyleToSelection` returns at `if(range.collapsed)`. It also ends with `sel.removeAllRanges()`, so a second style or the caret is lost. Fix: remember the last non-collapsed range on `selectionchange` while the editor has focus and restore it before applying; keep the selection afterwards. Long-term: replace `document.execCommand` (deprecated) with a small run model. Add a browser test (Playwright) for B/I/U/S/font/size/colour on a selection | M | 1 |
| 6 | Global thread background (set/remove) | one shared doc `config/theme` | background image inside a DM would be per-thread state: store it **encrypted** in the thread, not in plaintext | **Who may change a *global* setting?** Any member can vandalise it. Needs the `mod`/`admin` claim. Images: external URLs are blocked by CSP; use presets or a ≤ 70 kB data URI | M | 3 |
| 7 | Self theme | `users/{uid}.theme` | none | **No free-form CSS ever.** Store a validated object: colours as `#rrggbb`, enums for layout; the page maps it to CSS variables | S–M | 3 |
| 8 | Global chat UI theme | `config/theme` | none | same moderation question as 6; defined precedence (global overrides self, as you wrote) | S | 3 |
| 9 | Image as temporary sticker reaction | image payload + expiry | In DMs the image is inside the envelope: the `ct` cap (24 000 chars ≈ 17 KB) forces tiny stickers | **Abuse and moderation:** images can be explicit; the operator cannot scan DMs. Decide the policy first (e.g. only from a curated pack, or only in DMs with mutual follows). "Temporary" = `expiresAt` hidden by the client + a Firestore TTL policy (deletion is best-effort, RECALLED "within ~24 h") | M–L | 3 |
| 10 | Secondary avatar behind the primary | `users/{uid}.photo2` | none | **Doubles the avatar payload that every client downloads** (see F2). Do the avatar split first: move photos to `avatars/{uid}`, fetched on demand and cached | M | 3 (after avatar split) |
| 11 | "Available at this time today" | `users/{uid}.availability` | none | Schedule data is sensitive (it reveals routine). Make it per-contact or "mutuals only"; validate as a small structure, not free text | M | 2 |
| 12 | Presence indicator: Available / Offline, offline on signout | presence doc | none | combine with the presence redesign (Phase 0 item 6); "offline on signout" must be written *before* sign-out (already done) and expire by itself if the tab dies | S | 1 |
| 13 | Mood indicator, 5 emojis | `users/{uid}.mood` enum | none | enum only (rules: `in ['😀', …]`) | S | 1 |
| 14 | "I am exponential at ___ and my hobby is ___" | two short strings | none | length caps in rules; render with `textContent`; consider profanity/abuse policy | S | 1 |
| 15 | Auto sign-out after 10 min idle | client timer | **Good for E2EE**: delete the cached key too | reset on input/pointer/visible; also run on tab restore; must `idbDel('priv:…')`, clear `S.priv`, `S.sessionPassword`, then `signOut`; warn 30 s before; do not lose an unsent draft silently | S | 1 |
| 16 | Dynamic rating on the login screen | public aggregate | none | The login screen is **unauthenticated**, so the rating must be a public document. Members cannot be allowed to write the aggregate (forgeable). Options: per-user vote docs + a manually/scheduled-updated `public/rating` written by the admin script. **UNK: what is being rated?** Needs your definition | M | 2 |
| 17 | Interactive poll | `rooms/…/polls/{id}` + `votes/{pollId}_{uid}` | In DMs: poll definition inside the envelope; votes are per-user docs (same pattern as reactions) | one vote per user enforced by document id; closing time enforced by `request.time` | M | 2 |
| 18 | Private temporary threads with invited members | new thread type | **Group E2EE: the hard one.** Options: (a) pairwise fan-out, one ciphertext per member per message (simple, n× writes); (b) a group key distributed to members through the existing pairwise channels, rotated whenever membership changes; (c) MLS (too large for this stack) | invitation = membership list in the thread doc; removal must rotate the key; "temporary" = `expiresAt` checked in rules on write + TTL cleanup; who can invite; size cap (≤ 8 suggested); every new rule needs emulator tests | L | 4 |

## 4. Suggested order

1. **Phase 0** (above): ship Mk 2.1 safely.
2. **Phase 1, small and safe:** 15 (idle sign-out), 5 (formatting fix + a browser test), 3 (stars), 12–14 (presence mode, mood, blurb), 4 (reply).
3. **Phase 2, needs rules design:** 1 (edit, with `rev`), 2 (pins, with roles), 11, 16, 17.
4. **Phase 3, visual and data-heavy:** avatar split → 10, 7, 8, 6, 9.
5. **Phase 4:** 18, after the protocol has settled, because it will reuse the pairwise channels and a version bump.

Every feature ships with: a rules change **and** an emulator test, a client validation **and** a unit test, a line in `PROTOCOL.md` if the wire format moves, and an entry in the browser checklist.

## 5. New roles are needed (items 2, 6, 8)
Today there are two kinds of account: member and nothing. Mk 3 needs a third. Use another custom claim set by the admin script (`mod: true`), checked in rules the same way as `member`. Do **not** put "is admin" in a Firestore document the user can edit (rules would then have to trust it).

## 6. Parallel track: the generalised third-party integration
You asked to be told when I move to a generic, ready-made integration for any game or app. It is the next track after Phase 0. What it needs, so you can decide scope now:
1. A **small, stable client contract** (the `leafio-contract-1` documents, already written for the Unity game) split into a *core* (identity, wrap, DM envelope, fingerprints) and *transports* (Firestore REST).
2. A **reference client in JavaScript** (Node + browser) that third parties can read and run against their own project, with the interop vectors as its test suite.
3. Per-app **claims** instead of one global `member` (e.g. `apps:["leafio","aso"]`), so one account system can serve several games without sharing data.
4. A documented **setup path for a new project** (Firebase project, rules, admin script, API key restrictions, App Check posture) so adopting it is a checklist, not a review.
5. The decisions you have not made yet: who may create accounts for a third-party app, how a game proves it is the game (App Check on Android needs a newer SDK than the 2.3 build uses, **UNK**), and moderation duties when messages are end-to-end encrypted.
