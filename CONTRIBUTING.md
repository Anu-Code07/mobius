# Contributing to Mobius

Thanks for helping. A few things to know:

- **Licensing.** The engine (`packages/host`, `drivers/mobiusagent-driver`, the npm package) is under [FSL-1.1-ALv2](LICENSE); each release becomes Apache-2.0 two years after it ships. The protocol spec (`docs/spec`), the Break Mobius benchmark (`docs/benchmark`, `packages/host/bench`) and the Flutter SDK (`packages/mobius_protect`) are Apache-2.0, each with its own LICENSE file.
- **Contributor License Agreement.** Before a pull request can be merged, sign the [CLA](CLA.md) by commenting on the pull request: `I have read the CLA Document and I hereby sign the CLA`. A bot records it; you sign once.
- **Found an attack that gets through?** Open an issue with the screen and what the agent did. Every attack that ever got through stays in Break Mobius as a permanent test.
- **Before you push:** `npm run typecheck && npm test` (the benchmark runs as part of the tests; any regression or false alarm fails the build). Driver changes: `cargo test --release` in `drivers/mobiusagent-driver`.
- **Style.** Small, readable changes. Comments say *why*, not what. No new dependency for what a few lines can do.
- **Security issues:** please don't open a public issue; contact the maintainer through [GitHub](https://github.com/Anu-Code07) first.
