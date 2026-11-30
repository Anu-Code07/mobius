# Mobius Approve

Approve or reject what your AI agent is about to do, from your phone, with Face ID or your fingerprint.

<p>
<img src="docs/screenshots/1-pair.jpg" width="19%" alt="Pairing">
<img src="docs/screenshots/2-home.jpg" width="19%" alt="Home: Protected, requests waiting">
<img src="docs/screenshots/3-decide.jpg" width="19%" alt="A payment waiting for approval">
<img src="docs/screenshots/4-approved.jpg" width="19%" alt="Approved">
<img src="docs/screenshots/5-rejected.jpg" width="19%" alt="Rejected">
</p>

When an agent working through [Mobius](https://github.com/Anu-Code07/mobius) reaches a payment, a booking, a message or anything else that needs you, the request comes to this app. Your answer is **signed with a key that never leaves the phone**. Mobius accepts only answers signed by a phone you paired, tied to that request's one-time code and its exact wording, so nobody can approve in your name, including the agent.

## Use it

1. Install the free **ntfy** app and **Mobius Approve** on your phone. ntfy delivers the notifications; tapping one opens Mobius Approve.
2. Ask your agent: *"Pair my phone with Mobius"* (it calls `mobius_pair_phone` and tells you a code). Or run `npx -y @anuraghq/mobius pair` in a terminal.
3. Enter the code in the app. Your computer shows the phone's key fingerprint: check it matches the app, click **Pair**, and confirm with Touch ID or your password.
4. That's it: approvals now come to your phone, no restart needed.

When something needs you, tap the notification, check what the agent is about to do, and **tap the fingerprint**: Face ID or your fingerprint confirms it, and the answer is signed and sent. Or tap **Reject**.

`mobius_pair_status` (or `mobius pair list`) shows paired phones; `mobius pair remove` unpairs them.

## Notifications

- **iPhone:** Mobius Approve notifies you itself while it's open or recently used. For notifications when it's closed, tap **Turn on notifications** on the home screen: it subscribes the free ntfy app (which has Apple push) to your pairing. With a paid Apple developer account, a small Mobius push service can replace ntfy.
- **Android:** the app keeps listening in the background (Android shows a quiet "listening" notification) and notifies you even when it's closed. No ntfy needed.

## How it works

- **Transport:** [ntfy](https://ntfy.sh) (ntfy.sh, or your own server via `MOBIUS_NTFY_URL`). No Mobius server.
- **Pairing:** the phone posts its Ed25519 public key on a topic derived from the one-time code. The person at the computer confirms the fingerprint in a dialog and proves it's them (Touch ID / password). An agent can call the pairing tool, but it can't fake that, so it can't pair a phone of its own.
- **Approving:** the phone signs `mobius-approve/v1|<id>|<nonce>|<decision>|sha256(<summary>)`. Approving needs Face ID, fingerprint or the passcode; rejecting doesn't.
- **Key storage:** in the iOS Keychain (this device only, never synced or backed up) or Android's Keystore-backed storage.

## Code

`lib/domain` (requests, signing; pure Dart) · `lib/data` (ntfy, key storage) · `lib/app` (the controller the screens listen to) · `lib/ui` (screens and the animation kit). Download size is about 6.7 MB.

## Build

```bash
flutter test          # protocol tests: signatures match Mobius byte for byte
flutter build ios --release --obfuscate --split-debug-info=build/symbols   # or: flutter build apk
flutter run -t lib/preview.dart   # every screen with sample data
```
