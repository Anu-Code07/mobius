# Mobius Approve

Approve or reject what your AI agent is about to do, from your phone, with Face ID or your fingerprint.

When an agent working through [Mobius](https://github.com/Anu-Code07/mobius) reaches a payment, a booking, a message or anything else that needs you, the request comes to this app. Your answer is **signed with a key that never leaves the phone**. Mobius accepts only answers signed by a phone you paired, tied to that request's one-time code and its exact wording, so nobody can approve in your name, including the agent.

## Use it

1. Install the free **ntfy** app and **Mobius Approve** on your phone. ntfy delivers the notifications; tapping one opens Mobius Approve.
2. On your Mac, run `npx -y @anuraghq/mobius pair` and enter the code it shows in the app.
3. Check both screens show the same key fingerprint, answer `y`, and confirm with Touch ID or your password.
4. Restart your agent. From now on, approvals come to your phone.

`mobius pair list` shows paired phones; `mobius pair remove` unpairs them.

## How it works

- **Transport:** [ntfy](https://ntfy.sh) (ntfy.sh, or your own server via `MOBIUS_NTFY_URL`). No Mobius server.
- **Pairing:** the phone posts its Ed25519 public key on a topic derived from the one-time code. A person at the Mac confirms the fingerprint and authenticates. Pairing refuses to run without a terminal, so an agent can't pair itself.
- **Approving:** the phone signs `mobius-approve/v1|<id>|<nonce>|<decision>|sha256(<summary>)`. Approving needs Face ID, fingerprint or the passcode; rejecting doesn't.
- **Key storage:** in the iOS Keychain (this device only, never synced or backed up) or Android's Keystore-backed storage.

## Build

```bash
flutter test          # protocol tests: signatures match Mobius byte for byte
flutter build ios     # or: flutter build apk
```
