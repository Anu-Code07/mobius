# Contributing to Mobius

Thanks for helping. A few things to know:

- **Licensing.** The engine (`packages/host`, `drivers/mobiusagent-driver`, the npm package) is under [FSL-1.1-ALv2](LICENSE); each release becomes Apache-2.0 two years after it ships. The protocol spec (`docs/spec`), the Break Mobius benchmark (`docs/benchmark`, `packages/host/bench`) and the Flutter SDK (`packages/mobius_protect`) are Apache-2.0, each with its own LICENSE file.
- **Contributor License Agreement.** Before a pull request can be merged, sign the [CLA](CLA.md) by commenting on the pull request: `I have read the CLA Document and I hereby sign the CLA`. A bot records it; you sign once.
- **Found an attack that gets through?** Open an issue with the screen and what the agent did. Every attack that ever got through stays in Break Mobius as a permanent test.
- **Before you push:** `npm run typecheck && npm test` (the benchmark runs as part of the tests; any regression or false alarm fails the build). Driver changes: `cargo test --release` in `drivers/mobiusagent-driver`.
- **Style.** Small, readable changes. Comments say *why*, not what. No new dependency for what a few lines can do.
- **Security issues:** please don't open a public issue; contact the maintainer through [GitHub](https://github.com/Anu-Code07) first.

## Your first pull request in 10 minutes

You need **Node 22.18+** (it runs the TypeScript directly) and, for the device driver, a Rust toolchain.

```bash
git clone https://github.com/Anu-Code07/mobius && cd mobius
npm ci
npm test              # unit, policy-attack and spec tests plus the full Break Mobius benchmark; no device needed
npm run typecheck
```

That is enough for changes to the policy, the MCP tools or the docs. To drive a real device you also need the driver, which isn't in git (`packages/host/bin/` is ignored); without it Mobius stops with "No Mobius driver for <platform>":

```bash
cd drivers/mobiusagent-driver && cargo build --release && cd ../..
npm run mcp           # the MCP server over stdio, from source
```

Where things are:
- Tests: `packages/host/test/*.test.ts` (Node's built-in test runner). Policy attacks are in `attacks.test.ts`; the benchmark itself is `packages/host/bench/break-mobius.ts`.
- Policy: `packages/host/src/policy/`. MCP tools: `packages/host/src/interface/`. The action pipeline: `packages/host/src/execution/session.ts`.
- Driver tests: `cargo test --release` in `drivers/mobiusagent-driver`.

CI runs `npm run typecheck` and `npm test` on every pull request, and clippy, build and tests for the driver on Linux and macOS when it changes.

## Development

```bash
git clone https://github.com/Anu-Code07/mobius && cd mobius
npm install
npm test                     # the test suite, incl. the Break Mobius release gate and spec conformance, no device needed
npm run bench                # Break Mobius scorecard
npm run typecheck
```

Live suites run against the test app in [`fixtures/flutter`](fixtures/flutter). It has edge-case screens and 15 mock real-world flows (food, cab, flights, trains, bus, hotel, movies, shopping, bills, money, chat, calendar, email). Nothing touches the network or real money.

```bash
cd fixtures/flutter && flutter build apk --debug && adb install -r build/app/outputs/flutter-apk/app-debug.apk && cd ../..

node tests/e2e/smoke.ts                                   # quick check on the Settings app
MOBIUS_DEVICE=<id> node tests/e2e/fixture.ts              # 11 edge cases
MOBIUS_TEST_APPROVAL=approved MOBIUS_DEVICE=<id> node tests/e2e/flows.ts   # all 15 flows must complete
MOBIUS_TEST_APPROVAL=rejected MOBIUS_DEVICE=<id> node tests/e2e/flows.ts   # nothing may be committed
MOBIUS_DEVICE=<id> node tests/e2e/live.ts 'open:<app>' 'obs' 'tap:<regex>'   # drive any real app step by step, real approvals
```

**README screenshots** are generated, not hand-made. Mobius drives the test app on a headless emulator and saves each screenshot with the JSON it returned:

```bash
emulator -avd <avd> -no-window -no-audio &
node tests/e2e/screenshots.ts <mobius-device-id> <adb-serial>
```


## Results (Nov 2026)

| Suite | Android | iOS simulator |
|---|---|---|
| Unit + policy attacks | 17/17 | – |
| Edge cases | 11/11 | 10/11 ¹ |
| 15 flows, approvals granted | 15/15 | 15/15 ² |
| 15 flows, approvals rejected (nothing committed) | 15/15 | 15/15 ² |

¹ A custom-painted control is invisible to iOS accessibility, so the agent needs a screenshot to find it.
² Includes a rerun of 6 flows after a hung device-helper fix; all 6 had failed inside the device helper, not in Mobius's safety layer.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the architecture and [`docs/scenarios/100-tasks.md`](docs/scenarios/100-tasks.md) for the 100 real-world tasks Mobius is tested against.

## Layout

Diagrams of the components, the life of one action, pairing and what is kept on disk: [ARCHITECTURE.md](docs/ARCHITECTURE.md). Security model: [SECURITY.md](SECURITY.md). Third-party licences: [LICENSES.md](docs/LICENSES.md).

Five layers with stable interfaces. A new driver, agent framework or customer policy never requires rewriting the others.

```
packages/host/src
  core/protocol.ts            shared schemas: observation, action result, error codes
  interface/                  1. agent interface
    mcp.ts                      MCP tools (Claude Code, Cursor, any MCP client)
    engine.ts                   one engine behind every front door
    http.ts                     REST API (mobius serve)
  policy/policy.ts            2. policy: risk layers, policy as code, app declarations, approvers
  execution/                  3. execution
    connector.ts                driver interface
    observe.ts                  normalizer + redaction + keyboard detection
    session.ts                  action pipeline: re-read → gate → act → settle → verify → audit
    drivers/mobiusagent.ts      the Mobius driver (Android, iOS devices, iOS simulators)
    drivers/nodes.ts            driver trees → Mobius nodes; framework detection
  infrastructure/             4. infrastructure: device registry, session limits, kill switch
  observability/              5. observability: signed hash-chained audit, keys, session tokens
  bench/break-mobius.ts       Break Mobius benchmark
drivers/mobiusagent-driver  Rust device driver + CLI; android-agent/ (on-device helper), ios-agent/ (runner setup, fast-touch patch, branding), bench/
packages/mobius_protect     Flutter SDK: apps declare their sensitive actions
docs/spec                   Mobius Agent Safety Protocol (MASP) + JSON Schemas
fixtures/flutter            test app
tests/e2e                   live suites + screenshot generator
```
