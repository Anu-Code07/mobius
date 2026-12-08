# Changelog

Versions of `@anuraghq/mobius`, newest first. Reconstructed from the git history for releases before 0.8.2.

## 0.8.2 (2026-12-08)

- Policy gate: `mobius_fill_text` with a newline and `mobius_press_keys` are gated like submits.
- Policy: amounts written in locale formats are parsed correctly for amount rules and grant budgets.
- Fresh-screen check: actions are gated against a fresh read of the screen.
- The phone pairing code is no longer shown to the agent.
- Reading files and device logs is gated.
- Policy files are validated when loaded.
- Tool profiles: `MOBIUS_TOOLS=core|qa|full` (default `core`, ~20 tools; `full` ~100).
- Prebuilt device drivers for macOS (arm64, x64), Linux (x64, arm64) and Windows (x64, Android only) as optional npm packages `@anuraghq/mobius-driver-<os>-<cpu>`.
- Requires Node 22.13+ (was 22.5+; `node:sqlite` needs 22.13 without a flag).
- CI: typecheck, tests and the Break Mobius benchmark on every pull request; driver clippy, build and tests on Linux and macOS; a release workflow; the GitHub Action installs a pinned version with the prebuilt driver instead of building it.

## 0.8.1 (2026-11-30)

- Evidence pack: architecture, reproduce guide, licence inventory; Break Mobius scorecard 61/61 attacks, 12/12 controls.
- iPhone: restart the phone's runner when it has stopped; honest error otherwise.
- Policy: "Choose <ride>" on a fare screen is a commit; Enter in a search box doesn't ask even when iOS reports no focus.
- SECURITY.md: reporting, scope, threat model, controls and their limits.

## 0.8.0 (2026-11-30)

- Mobius Approve: pair a phone (`mobius pair`, `mobius_pair_phone`, `mobius_pair_status`) and approve with Face ID / fingerprint; answers are signed on the phone.
- Contributor agreement, contributing guide, MCP Registry listing.

## 0.7.1 (2026-11-29)

- Reliable iPhone WebView inspection (one shared inspector connection per phone).

## 0.7.0 (2026-11-29)

- Compliance pack: evidence that every money action had a human behind it.
- `mobius test` and a GitHub Action: plain-English tests from the CLI and CI.
- Break Mobius results page, published from a fresh run.
- App-side agent policy: apps declare what agents may never do, spending caps, or no agents at all.

## 0.6.1 (2026-11-29)

- Plain-English tests: PASS / FAIL with evidence, HTML and JUnit.

## 0.6.0 (2026-11-29)

- Task grants: approve a task once, with a budget and an expiry.
- Approve from your phone through ntfy push.
- Session reports from the signed audit log.
- Hidden-text detector: instructions a person can't see never reach the agent.
- AppFunctions bridge (Android 16+), iPhone WebView inspection, iPhones over Wi-Fi, clipboard on iPhones.
- Break Mobius: attack families from published research.

## 0.5.1 (2026-11-29)

- Approvals only where it matters, plus bypass mode.

## 0.5.0 (2026-11-24)

- Agents can read and change the policy at runtime (loosening needs approval); card apps no longer ask on every tap.

## 0.4.5 (2026-11-16)

- `init`: no silent wait on Claude Code.

## 0.4.4 (2026-11-16)

- iOS: back gesture, correct device info, honest `hide_keyboard`.

## 0.4.3 (2026-11-16)

- iOS: dark / light mode switch works on real iPhones.

## 0.4.2 (2026-11-16)

- iOS: report the right foreground app while a notification banner is up.

## 0.4.1 (2026-11-16)

- Smaller package: driver built as one codegen unit, no type declarations.

## 0.4.0 (2026-11-16)

- Zero-friction setup: iOS builds itself, `init` configures every MCP client.

## 0.3.0 (2026-11-16)

- One-command onboarding: `mobius init` and `mobius doctor`.

## 0.2.1 (2026-11-12)

- npm README cleanup.

## 0.2.0 (2026-11-12)

- Relicensed to FSL-1.1-ALv2; the protocol spec, benchmark and Flutter SDK are Apache-2.0. Versions 0.1.0 to 0.1.4 stay Apache-2.0.

## 0.1.4 (2026-11-12)

- Launch film on a real iPhone; fixes from live runs on Swiggy, Instagram, Maps and Myntra.

## 0.1.3 (2026-11-12)

- Policy rules: anchored targets match label-only controls.

## 0.1.2 (2026-11-12)

- Security hardening from a full review of the host.

## 0.1.1 (2026-11-12)

- Honest action results, safe refs, visible-only taps, driver fixes.

## 0.1.0 (2026-11-12)

- First npm release: MCP server with layered risk policy, human-only approvals, signed hash-chained audit, signed agent sessions, the Mobius Agent Safety Protocol 0.1, Break Mobius, MCP and REST front doors, and its own Rust device driver for Android, iPhones and iOS simulators with the full `mobius_*` toolkit.
