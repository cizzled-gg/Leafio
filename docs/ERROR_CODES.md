# Leafio error codes

Generated from `public/leafio-diag.js` for app version 1.8.0. **Do not edit by hand** (`node tools/gen-error-codes.mjs`). Codes are forever: new ones are added at the end of an area, none is renumbered or reused.

A problem has up to two codes: the **place** it happened (a "site", numbered 101 and up) and the **reason** (a "cause", numbered 001 to 099). Example: `LF-MSG-102 / LF-DB-001` means "sending a message failed because the database refused it".

Before sign-in nothing can be reported, so the login page shows the codes for the person to read out. After sign-in, reports are sealed to the owner key and appear under Settings > Diagnostics (owner only). See `docs/CHANGES.md` (v1.7.0) for what a report may contain.

## AUTH: Sign-in

| Code | What | What it usually means |
|---|---|---|
| `LF-AUTH-001` | The handle and password were not accepted | Wrong handle or password, or the account was disabled or removed by the owner. |
| `LF-AUTH-002` | Too many sign-in attempts | Wait a few minutes. Repeated attempts are slowed down on purpose. |
| `LF-AUTH-003` | The account is disabled | The owner switched this account off. |
| `LF-AUTH-004` | Signed in, but the account has no member permission | The owner has not enabled this account for the app yet (or the permission has not refreshed: sign out and in again). |
| `LF-AUTH-101` | Sign-in attempt failed <br><sub>`login.fail`</sub> | The cause code says why (wrong password, blocked network, too many attempts). |
| `LF-AUTH-102` | Could not look up the handle before signing in <br><sub>`login.lookup`</sub> | The handle directory could not be read; the page falls back to the default sign-in address. Often a blocked connection. |
| `LF-AUTH-103` | Could not read the account permissions after signing in <br><sub>`session.claims`</sub> | The sign-in token could not be fetched or refreshed. |
| `LF-AUTH-104` | Sign-out request failed <br><sub>`session.signout`</sub> | The local sign-out still happened. |

## KEY: Encryption keys

| Code | What | What it usually means |
|---|---|---|
| `LF-KEY-001` | Web Crypto is unavailable | The page is not in a secure context, or the browser blocks crypto.subtle. |
| `LF-KEY-002` | A cryptographic operation failed | OperationError / DataError: wrong password for the key, damaged data, or a different key than expected. |
| `LF-KEY-101` | Could not read the stored key backup <br><sub>`key.secretRead`</sub> | userSecrets could not be read: rules, network or a blocked connection. |
| `LF-KEY-102` | Key backup migration failed <br><sub>`key.migrate`</sub> | The one-time move of the key backup did not finish. |
| `LF-KEY-103` | Key protection upgrade failed <br><sub>`key.wrapUpgrade`</sub> | The stronger password protection of the key could not be written. |
| `LF-KEY-104` | Could not load or create the encryption identity <br><sub>`key.identity`</sub> | The cached key could not be read; the page asks for the password instead. |
| `LF-KEY-105` | Unlocking the encryption key failed <br><sub>`key.unlock`</sub> | Wrong password for the key, or the key backup is damaged. |
| `LF-KEY-106` | Could not prepare the shared key with a contact <br><sub>`key.peer`</sub> | The contact's key could not be read or derived. |
| `LF-KEY-107` | Could not show the safety numbers <br><sub>`key.safety`</sub> | A fingerprint could not be computed. |
| `LF-KEY-108` | A message could not be decrypted <br><sub>`key.decrypt`</sub> | Wrong or changed key, damaged message, or the key is not loaded. |
| `LF-KEY-109` | Could not show a key fingerprint <br><sub>`key.fingerprint`</sub> | The key on the profile is not a valid public key. |

## DB: Database

| Code | What | What it usually means |
|---|---|---|
| `LF-DB-001` | The database refused the request (permission-denied) | The security rules said no: not allowed for this account, a rule mismatch between page and database, or the account lost its member permission. |
| `LF-DB-002` | Not signed in (unauthenticated) | The session ended or the sign-in token could not be refreshed. |
| `LF-DB-003` | Not found | The item does not exist (anymore). |
| `LF-DB-004` | The free daily or storage allowance is used up (resource-exhausted) | The Firebase free plan limit was reached. It resets daily for reads and writes; storage needs the owner to make space. |
| `LF-DB-005` | The request was invalid or conflicted | failed-precondition, invalid-argument, already-exists: usually a bug or a changed rule. |
| `LF-DB-006` | The request was cancelled or timed out | aborted, cancelled or deadline-exceeded: a flaky connection or a blocked connection. |

## NET: Network and blocking

| Code | What | What it usually means |
|---|---|---|
| `LF-NET-001` | The database could not be reached (unavailable) | Offline, a firewall, or an extension / DNS filter blocking Google domains such as firestore.googleapis.com. |
| `LF-NET-002` | The sign-in service could not be reached | Offline, or an extension / VPN / DNS filter blocking identitytoolkit.googleapis.com or securetoken.googleapis.com. |
| `LF-NET-003` | A network request failed | A generic failed fetch: offline, blocked by an extension, or a proxy. |
| `LF-NET-101` | Something was blocked by the content security policy <br><sub>`sys.csp`</sub> | A script, style or connection the page does not allow. The host and directive say what; extensions injecting code show up here. |

## STO: Browser storage

| Code | What | What it usually means |
|---|---|---|
| `LF-STO-001` | Browser storage (IndexedDB) is unavailable or blocked | Private mode, "clear site data on exit", or an extension. The decryption key cannot be cached, so the password is asked on every visit. |
| `LF-STO-002` | Browser storage is full | The browser refused to store more data (QuotaExceededError). |
| `LF-STO-003` | Browser storage is blocked by a security setting | Site data or cookies are blocked for this site (SecurityError). |
| `LF-STO-101` | Could not open the private browser storage <br><sub>`idb.open`</sub> | IndexedDB is blocked or broken in this browser or profile. |
| `LF-STO-102` | Could not cache the decryption key <br><sub>`idb.put`</sub> | The key stays in memory only; the password is asked next time. |
| `LF-STO-103` | Could not read the cached decryption key <br><sub>`idb.get`</sub> | The password is asked instead. |
| `LF-STO-104` | Could not remove the cached decryption key on sign-out <br><sub>`idb.del`</sub> | The key may remain on this device until the site data is cleared. |

## MSG: Messages

| Code | What | What it usually means |
|---|---|---|
| `LF-MSG-101` | A message could not be drawn <br><sub>`msg.render`</sub> | Unexpected message content or a page bug; a placeholder is shown instead. |
| `LF-MSG-102` | Sending a message failed <br><sub>`msg.send`</sub> | The cause code says why. |
| `LF-MSG-103` | Editing a message failed <br><sub>`msg.edit`</sub> | The cause code says why. |
| `LF-MSG-104` | Deleting a message failed <br><sub>`msg.delete`</sub> | The cause code says why. |
| `LF-MSG-105` | Adding or removing a reaction failed <br><sub>`msg.react`</sub> | The cause code says why. |
| `LF-MSG-106` | Starring a message failed <br><sub>`msg.star`</sub> | The private star list could not be saved. |
| `LF-MSG-107` | Pinning or unpinning failed <br><sub>`msg.pin`</sub> | Only moderators can pin in #everyone; otherwise see the cause code. |
| `LF-MSG-108` | Saving the read marker failed <br><sub>`msg.markRead`</sub> | Harmless: the unread divider may be off. |
| `LF-MSG-109` | Opening a conversation failed to create its record <br><sub>`msg.openRoom`</sub> | The conversation record could not be created or already exists. |
| `LF-MSG-110` | Loading starred or pinned messages failed <br><sub>`msg.list`</sub> | One or more messages could not be fetched. |
| `LF-MSG-111` | Recording a poll vote failed <br><sub>`msg.vote`</sub> | The poll may have closed. |
| `LF-MSG-112` | Creating a poll failed <br><sub>`msg.pollCreate`</sub> | The cause code says why. |
| `LF-MSG-113` | The typing indicator could not be written <br><sub>`msg.typing`</sub> | Harmless. |
| `LF-MSG-114` | Applying text formatting to the selection failed <br><sub>`msg.format`</sub> | The selection spanned unusual structure, or an extension changed the editor. Relevant to the text-colour report. |
| `LF-MSG-115` | Turning incognito on or off failed <br><sub>`msg.incognito`</sub> | The cause code says why. |

## PRF: Profile and settings

| Code | What | What it usually means |
|---|---|---|
| `LF-PRF-101` | Could not read the private part of a profile <br><sub>`prf.private`</sub> | profilePrivate could not be read. |
| `LF-PRF-102` | Moving profile links to the private record failed <br><sub>`prf.links`</sub> | The one-time migration did not finish. |
| `LF-PRF-103` | A picture could not be read or re-encoded <br><sub>`prf.image`</sub> | Unsupported image, or the browser blocked canvas reading (some privacy extensions do). |
| `LF-PRF-104` | Saving the theme failed <br><sub>`prf.theme`</sub> | The cause code says why. |
| `LF-PRF-105` | Changing the presence mode failed <br><sub>`prf.presence`</sub> | The cause code says why. |
| `LF-PRF-106` | Saving the profile failed <br><sub>`prf.save`</sub> | The cause code says why. |
| `LF-PRF-107` | Changing the password failed <br><sub>`prf.password`</sub> | The cause code says why; the key backup was rolled back if it was partly written. |
| `LF-PRF-108` | A picture could not be loaded <br><sub>`prf.avatar`</sub> | The avatar document could not be read; the initial letter is shown. |
| `LF-PRF-109` | The rating on the sign-in screen could not be read <br><sub>`prf.rating`</sub> | Usually the first sign that Google domains are blocked: the rating is the first thing read before sign-in. |
| `LF-PRF-110` | The Statistics sheet could not read its numbers <br><sub>`prf.stats`</sub> | config/usage or usage/<you> could not be read. |

## PRS: Presence and notifications

| Code | What | What it usually means |
|---|---|---|
| `LF-PRS-101` | The presence indicator could not be written <br><sub>`prs.write`</sub> | Harmless; the indicator may be off. |
| `LF-PRS-102` | A notification could not be written <br><sub>`prs.notif`</sub> | The other person may not see a notification. |
| `LF-PRS-103` | Saving the directory visit failed <br><sub>`prs.directory`</sub> | Harmless. |

## ENV: Environment

| Code | What | What it usually means |
|---|---|---|
| `LF-ENV-101` | The page is not served over HTTPS <br><sub>`env.http`</sub> | Encryption features are disabled by the browser. |
| `LF-ENV-102` | Web Crypto is unavailable <br><sub>`env.subtle`</sub> | Direct messages cannot be encrypted in this session. |
| `LF-ENV-103` | The browsing context is not secure <br><sub>`env.context`</sub> | Storage and crypto guarantees do not hold. |
| `LF-ENV-104` | IndexedDB is unavailable <br><sub>`env.idb`</sub> | The decryption key cannot be cached. |
| `LF-ENV-105` | The page is running inside a frame <br><sub>`env.framed`</sub> | Possible clickjacking, or an extension or tool embedding the page. |

## SYS: Unexpected errors

| Code | What | What it usually means |
|---|---|---|
| `LF-SYS-001` | Unclassified error | The error had no recognisable code. The site code says where it happened. |
| `LF-SYS-101` | An unhandled script error <br><sub>`sys.error`</sub> | A page bug, or a script injected by an extension. The cause code and host (if any) say more. |
| `LF-SYS-102` | An unhandled failed promise <br><sub>`sys.rejection`</sub> | A page bug or a blocked request nobody caught. |
| `LF-SYS-199` | A failure at a place with no code <br><sub>`sys.unknown`</sub> | A call used a site id that is not in the catalogue (a bug). |
