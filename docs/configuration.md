# Configuration

Part of the [Mobius docs](../README.md).

## Environment variables

| Variable | What it does |
|---|---|
| `MOBIUS_POLICY` | Path to your policy JSON |
| `MOBIUS_APPROVAL_WEBHOOK`, `MOBIUS_APPROVAL_TOKEN` | Send approvals to your own service |
| `MOBIUS_BYPASS=1` (or `mobius mcp --bypass`) | Bypass mode: never ask, every approval is auto-approved (real phones too). Hard blocks still apply and everything is audited. For your own devices and unattended runs |
| `MOBIUS_APPROVAL_NTFY`, `MOBIUS_NTFY_URL`, `MOBIUS_NTFY_TOKEN` | Phone approvals through ntfy (set up by `mobius phone`) |
| `MOBIUS_SECRETS` | Comma-separated secret refs agents may type, e.g. `env:SHOP_PASS,keychain:shop/riya` |
| `MOBIUS_OUTPUT_DIR` | Where screenshots, recordings and reports are written (default `~/.mobius/outputs`) |
| `MOBIUS_MAX_ACTIONS`, `MOBIUS_MAX_SESSION_MIN` | Per-session quotas (default 1000 actions) |
| `MOBIUS_SESSION_TOKEN` | A signed session for this agent (see `session issue`) |
| `MOBIUS_REQUIRE_SESSION=1` | Refuse agents without a valid session |
| `MOBIUS_SESSION_PUBKEY` | Verify sessions with an operator key instead of this install's |
| `MOBIUS_API_TOKEN` | Bearer token for `serve` (generated if unset) |
| `MOBIUS_TEAM_ID` | Apple developer team for `setup-ios` (found automatically when you have one) |
| `MOBIUS_DRIVER_BIN` | Use a driver binary you built |
| `MOBIUS_WDA_DIR` | Where the iOS runner is built (default `~/.mobius/wda`) |
| `MOBIUS_HOME`, `MOBIUS_DB` | Where Mobius keeps its keys and audit log (default `~/.mobius`) |
| `MOBIUS_TOOLS` | Which tools agents get: `core` (default, ~20), `qa` or `full` (~100) |
| `MOBIUS_MOBILE_ALIASES=1` | Also expose the toolkit as `mobile_*` |

## Manual setup

`init` does all of this. Do it by hand only if you prefer.

**Android:** `adb devices` should list your phone or emulator as `device`. Mobius pushes its own small helper to the device the first time.

**iOS** (once per Mac): `npx -y @anuraghq/mobius setup-ios`. It finds your Apple team in your keychain; with several teams, set `MOBIUS_TEAM_ID`. On a real iPhone, trust the developer app once in Settings → General → VPN & Device Management.

**Agents:**
```bash
claude mcp add mobius -- npx -y @anuraghq/mobius@0.8.2 mcp
```
```json
{ "mcpServers": { "mobius": { "command": "npx", "args": ["-y", "@anuraghq/mobius@0.8.2", "mcp"] } } }
```

Ask for something:
- *"What devices are connected?"*
- *"On the emulator, open Settings and go to Network & internet."*
- *"On my iPhone, search Apple Maps for Cubbon Park and zoom in."*
- *"Order a burger on Swiggy and stop at payment."* (Mobius will ask you before paying.)
