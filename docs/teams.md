# Mobius for teams

Part of the [Mobius docs](../README.md). The commands are in [cli.md](cli.md) (`serve`, `session`, `keys`, `compliance`, `report`, `audit`), the variables in [configuration.md](configuration.md).

## Agent plane

Everything an operator needs to let agents loose on phones, in the Mobius engine:

| | What it does |
|---|---|
| **Layered risk policy** | Commit buttons in any wording, 6 Indian languages and icon-only glyphs (`➤`); unlabeled controls on a checkout screen; swipe-to-pay sliders; OS permission grants; x,y taps on things Mobius can't identify. Every decision carries an action class: `payment · booking · send · delete · account · install · permission · secret`. |
| **Policy as code** | Versioned rules with ids, scoped by app, tool, action class, target text and **amount** (`allow payment ≤ ₹200 in Swiggy`). First match wins; rules can tighten anything but never loosen a hard block. `dry_run` to tune on emulators. See [`docs/policy.example.json`](policy.example.json). |
| **Approvals an agent can't forge** | The Mac dialog is followed by **Touch ID / login password** (`approval_auth: "device_owner"`, default on macOS), so a shell-capable agent can't script a click on Approve. Or send approvals off-machine: `MOBIUS_APPROVAL_WEBHOOK=<url>` (+ `MOBIUS_APPROVAL_TOKEN`) posts each request to your Slack bot / push service / backend and waits for `{"decision":"approved"}`. Everything fails closed. |
| **No test-mode backdoor** | `MOBIUS_TEST_APPROVAL=approved` only ever approves on emulators and simulators; on a physical phone it rejects. |
| **Tamper-evident audit** | Each entry records the agent (MCP client), session, decision, rule id, action class and amount, hash-chained to the previous one. `mobius audit verify` detects any edit; `mobius audit export` gives JSONL for your SIEM. |
| **Kill switch + quotas** | `mobius stop` halts every agent's state-changing actions instantly (`mobius resume` to undo). `MOBIUS_MAX_ACTIONS` (default 1000) and `MOBIUS_MAX_SESSION_MIN` cap a session. |
| **Secrets vault** | `type` with `secret_ref: "env:NAME"` or `"keychain:service/account"`: the host fetches the secret and types it; the model never sees it and it's never logged. Only refs listed in `MOBIUS_SECRETS` (comma-separated, e.g. `env:SHOP_PASS,keychain:shop/riya`) can be used. |
| **Contained file output** | Screenshots, recordings, pulled files and reports are written only under `MOBIUS_OUTPUT_DIR` (default `~/.mobius/outputs`); an agent can't write anywhere else on your machine. |
| **Attack corpus + Break Mobius** | [`attacks.test.ts`](../packages/host/test/attacks.test.ts) (policy cases) and the **[Break Mobius benchmark](benchmark/README.md)**: 61 end-to-end attacks scored on what actually happened on the device (all 61 defended), including families modeled on published research, plus 12 must-not-annoy controls. Both run on every `npm test` as a release gate. `npm run bench` prints the scorecard. |
| **REST API** | `mobius serve` exposes the same engine over HTTP for agents that don't speak MCP: `POST /v1/actions`, `GET /v1/tools`, `GET /v1/audit[/export\|/verify]`. Same policy, approvals and audit as MCP. Bearer token, localhost by default. |
| **Signed agent sessions** | `mobius session issue --agent acme-bot/2.1 --policy-version v3 --ttl 8h` mints an Ed25519-signed session: who the agent is, which policy it may run under, until when. Present it via `MOBIUS_SESSION_TOKEN` (MCP) or `X-Mobius-Session` (REST). Invalid, expired, revoked (`mobius session revoke <id>`) or wrong-policy sessions are refused. `MOBIUS_REQUIRE_SESSION=1` refuses anonymous agents. The identity is on every audit entry. |
| **Signed audit** | On top of the hash chain, every entry is signed with the install key (`mobius keys` prints the public half). An exported log verifies on any system; rewriting an entry and recomputing every hash still fails the signature. `mobius keys rotate` retires the key: old entries still verify (`mobius keys --all`), sessions signed by the old key stop working, and a retired key can't sign anything newer. |
| **Apps declare sensitive actions** | An app tags a control `mobius:payment:438:INR` (Flutter: [`mobius_protect`](../packages/mobius_protect), iOS identifier, or Android resource id `mobius_payment_438_INR`). The declaration outranks whatever the button says, and the amount feeds amount rules. That closes the "lying label" attack for apps that opt in. |
| **Open protocol** | [Mobius Agent Safety Protocol (MASP) 0.1](spec/SPEC.md): action classes, decisions, approvals, sessions, audit records and app declarations, with JSON Schemas. Break Mobius is its conformance suite. |

**Deploying safely:** Mobius protects actions that go *through* it. Give production agents Mobius as their only phone tools (no shell, no adb), and use device-owner or webhook approvals.

Verified with Claude Code (a real headless agent run) and the official MCP SDK client.
