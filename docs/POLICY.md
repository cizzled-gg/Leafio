# Operating policy (DRAFT for the owner to finish: lines marked OWNER are decisions only you can make)
Copilot review point 4: end-to-end encryption protects confidentiality; it does not replace rules about abuse and who may use the service.

## What the operator can and cannot see
* **Cannot read:** direct messages (end-to-end encrypted in the browser; the server stores ciphertext). The operator also cannot read anyone's password.
* **Can see:** the #everyone channel (not encrypted: the app says so), profiles, who follows whom, when messages were sent, which accounts exist.
* **Cannot prove** what a DM said. A screenshot of a DM can be faked, so a report about a DM is a report by one person, not evidence.

## Reporting abuse (OWNER: choose the channel)
* How to report: OWNER: write one contact (for example a handle that the owner reads). The app has no "report" button yet (planned, `.nocommit/PLAN.md` Tier 4).
* For #everyone: send the message's time and author; the owner can look at it.
* For a DM: the reporter decides whether to show their own side of the conversation. Nothing is read without a member's own act.

## What the operator may do
* **Disable an account** (`node create-user.js disable <handle>`): signs the person out everywhere; a token already issued works for up to one hour. `enable` reverses it. Their old messages stay.
* **Remove an account** (`remove`): deletes the login; past messages remain in the database.
* **Reset a key or password** (`reset-key`, `passwd`): these make that person's **old DMs permanently unreadable**. The tool refuses to run without `--yes` and says so. Use only on the person's own request or after they lost access.
* Pins in #everyone: moderators only.
* OWNER: how long a report is answered (for example "within a week"), and whether people are told when their account is disabled.

## What is kept
* Messages stay until deleted by their author (shown as "This message was deleted"; a write-only audit line is kept for the owner). OWNER: retention period, if any, once the archive and auto-delete features exist (`.nocommit/PLAN.md` C2, C4).
* No analytics, no trackers.
