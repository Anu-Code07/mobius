# Command line

Part of the [Mobius docs](../README.md).

```bash
npx -y @anuraghq/mobius <command>
```

| Command | What it does |
|---|---|
| `init` | Set everything up: checks, iOS runner, and adds Mobius to Claude Code, Cursor and Claude Desktop |
| `doctor` | Check Node, driver, Android and iOS, with the exact fix for anything missing |
| `mcp` | Run the MCP server over stdio (what your agent starts) |
| `serve [--port 7777] [--host 127.0.0.1]` | REST API with the same engine (`POST /v1/actions`, `GET /v1/tools`, `GET /v1/audit`) |
| `setup-ios` | Build and sign the iOS runner once (finds your Apple team; `MOBIUS_TEAM_ID` to choose) |
| `--version`, `--help` | Version and usage |
| `stop` / `resume` | Kill switch: refuse every agent action on this machine, or allow them again |
| `audit verify` | Check the audit log's hash chain and signatures |
| `audit export` | Print the audit log as JSONL |
| `test "<goal>"` or `test tests.json` | Plain-English tests: each goal is run by Claude Code (headless) with Mobius attached, which records the checks and writes PASS / FAIL / INCONCLUSIVE with an HTML report per test and one `junit.xml`. `--app`, `--device`, `--model`; `--approve-on-emulator` lets approvals answer yes on emulators and simulators (never on real phones). Exits non-zero unless every test passes |
| `compliance [--since date] [--threshold n] [--out file]` | Evidence pack (HTML + JSON) that every payment or booking an agent made had a human behind it: approved one by one, inside a task grant you approved and within its budget, or allowed by a rule you wrote. Above `--threshold`, anything without a human is flagged as an exception. Each row carries its signed audit hash; exits non-zero on exceptions, so it can gate CI |
| `report [session] [--out file]` | A shareable HTML report of one agent session (default: the latest): every action, what needed you, what was refused or blocked, money involved, and whether the log verifies. `--list` shows sessions. Agents can write one with `mobius_session_report` |
| `pair [list \| remove]` | Pair a phone running Mobius Approve: signed approvals with Face ID / fingerprint. Needs you at the terminal and Touch ID / your password |
| `phone [off]` | Approve actions from your phone (ntfy push with Approve / Reject) |
| `session issue --agent <name> [--ttl 8h] [--policy-version v3]` | Mint a signed session token for an agent |
| `session revoke <id>` | Revoke a session token |
| `keys` / `keys --all` / `keys rotate` | Show or rotate the install's signing key |
