# Security policy

## Reporting a vulnerability
Please **do not open a public issue** for a security problem.
Use GitHub's private reporting: repository → **Security → Report a vulnerability** (the owner must switch "Private vulnerability reporting" on under Settings → Code security).
Include what you did, what you expected, what happened, and the commit or release you tested.
You will get an acknowledgement; there is no bounty. If you test, use your own deployment or a dummy Firebase project, never other people's accounts or data, and do not flood or brute-force anything. Good-faith research that follows this is welcome.

## What is in scope
The web client in `public/`, `firestore.rules`, `create-user.js`, the protocol in `docs/PROTOCOL.md`, the hosting headers in `public/_headers`.

## What to know before you report
- The Firebase **web API key** in `app.js` is public by design; finding it is not a vulnerability. Access is controlled by the rules, the admin-set `member` claim and Auth settings (see `docs/ROBUSTNESS_TEST_PLAN.md` §0).
- `#everyone` is intentionally plaintext. Direct messages are end-to-end encrypted, and the operator can see metadata (who/when).
- Known and accepted limits are listed in `docs/CHANGES.md` ("Not fixed here"): no forward secrecy, no rate limiting inside Firestore rules, an exact-id handle lookup on the login screen, and the hosting account being part of the trusted base.
- Run `tools/probe.mjs` against a deployment before reporting an access-control problem; it checks the common ones.

## Supported versions
Only the latest release on `main`.
