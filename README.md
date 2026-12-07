# LEAFIO (v1.8.0; the older "Mk 2.x" labels below are builds v1.x under their old names)

A small invite-only chat website with end-to-end encrypted direct messages and no e-mail address required.
Accounts are created by the owner; people sign in with a handle and a password.

### What is and is not private
| | |
|---|---|
| **Direct messages** | End-to-end encrypted in the browser (ECDH P-256 + AES-GCM). Message text, formatting, replies and **attachment links** are inside the ciphertext. The operator sees who messaged whom and when, not what. |
| **`#everyone`** | **Not encrypted.** Anyone signed in, and the operator, can read it. |
| **Keys** | Your private key is locked with your password and can only be read by you. Each device remembers a contact's key the first time it sees it; if it ever changes, sending is blocked until you review the fingerprints ("safety numbers"). |
| **Error reports** | On by default, switch in Settings > Security. A report is an error code, app and browser version, and yes/no browser facts: never messages, keys, handles or account ids. It is encrypted in your browser so that only the owner's key can open it, and is never kept on your device. See `docs/ERROR_CODES.md`. |
| **Metadata** | Who follows whom (only the two people can see an edge), when you are online (unless you choose "Appear offline"), and message timing are visible to the operator. |
| **Lost password** | The owner can reset it, which also resets your key: old DMs become unreadable. That is inherent to end-to-end encryption. |

### How this was made (honest version)
The code is written and reviewed with Claude (Anthropic); the conversations are kept. That is AI assistance, **not an independent security audit**. What you can check yourself: the source is open, `npm test` runs the cryptography against fixed test vectors, `npm run test:rules` checks the database rules, and `tools/probe.mjs` attacks a deployment from outside. See `docs/ROBUSTNESS_TEST_PLAN.md` and `SECURITY.md`.

Built on Firebase (Auth + Firestore), GitHub and Cloudflare (static hosting).

### Features (Mk 2.2)
**Layout:** Discord-like. Sidebar with Everyone, DMs, user discovery and your profile card; ribbons for settings, activity, privacy, notifications and follows.

**Chat (Mk 2.3 additions: edit your own message, pin messages, themes; untested in a browser):** rich formatting (bold, italic, underline, strikethrough, font, size, colour; selection handling reworked in 2.2, confirm in your browser), Wormhole file cards, reactions, **replies**, **private starring** with a starred list, delete your own message (leaves a tombstone), typing indicators, unread divider.

**Settings:** Statistics tab (how full the free database is, measured by the owner, not live). **Profile:** unique handle (changeable), display name with font and colour, password change (12+ characters, re-locks your DM key), picture (re-encoded to a small JPEG), bio, status, **mood**, **"I am exponential at … and my hobby is …"**, game links with public/mutual visibility, presence (automatic, or **Appear offline**).

**Safety:** automatic sign-out after 10 minutes of inactivity (also forgets the cached key); key-change blocking; strict Content-Security-Policy; DM access requires mutual follows and is re-checked on every message.

### Repository layout and commands
`public/` is the whole site (served as-is) · `firestore.rules` is the database's authorization · `create-user.js` is the admin CLI · `tests/` · `tools/` · `docs/`

| What | Where |
|---|---|
| What changed, what is still open, browser checklist | [`docs/CHANGES.md`](docs/CHANGES.md) |
| Hosting on Cloudflare, CSP, cut-over order | [`docs/CLOUDFLARE.md`](docs/CLOUDFLARE.md) |
| Robustness and attack-surface test plan | [`docs/ROBUSTNESS_TEST_PLAN.md`](docs/ROBUSTNESS_TEST_PLAN.md) |
| Roadmap analysis | [`docs/NEXT_STEPS_MK3.md`](docs/NEXT_STEPS_MK3.md) |
| Wire formats and Firestore schema (kept as the spec for a future general API; its game-client sections are dormant) | [`docs/PROTOCOL.md`](docs/PROTOCOL.md) and `docs/interop-vectors.json` (frozen crypto test vectors) |
| Reporting a vulnerability | [`SECURITY.md`](SECURITY.md) |

```
npm test                              # crypto, rendering, composer, idle-timer, theme tests + the rules cross-check, probe and preview-setup self-tests (81); no network; Node 20+
npm run check                         # everything that needs no Firebase: syntax, tests, type check, smoke, real-browser suite (needs Playwright + Chromium)
npm run test:browser                  # 168 real-browser checks (11 scenarios + a page-vs-firestore.rules cross-check) against an in-memory Firebase stand-in, shipped headers with the CSP enforcing
npm install && npm run test:rules     # Firestore rules in the emulator (needs Java)
npm run run-all                       # EVERYTHING in one go (checks, rules emulator if Java is present, probe if configured) and ONE log file in logs/ (see tools/run-all-and-log.sh; Windows: tools\run-all-and-log.bat)
npm run serve                         # open public/ locally on http://localhost:8787
npm run probe -- --i-own-this-project --project <id> --key <apiKey> --site https://<host>
node create-user.js usage             # v1.7: measure the database for the Statistics tab (about weekly)
node create-user.js owner add alice   # v1.7: who can read the sealed error reports; then: diag-keygen (prints the key once), diag-purge
node create-user.js                   # add, passwd (needs --yes), reset-key (needs --yes),  disable, enable, remove, list, link, unlink, flag, migrate, migrate-keys, migrate-members
```

### Upcoming (Mk 3, remaining)
**Built, rules untested in the emulator:** polls in `#everyone` · login-screen rating · owner-wide thread background · second avatar and `avatars/` (v1.5.0) · many more emoji (v1.6.0). **Still open:** stickers · private temporary group threads (each needs a design decision). The ordered plan is in `.nocommit/PLAN.md` (kept out of git).
