# Policies and approvals

Part of the [Mobius docs](../README.md). Mobius works with safe defaults; read this when you want to change what asks you.

## Policies: deciding what needs you

Mobius ships with safe defaults; you don't need a policy file to start. Write one when you want to **relax** a default ask for something you trust, or **tighten** something further.

### How a decision is made

For every action, in this order:

1. **Hard blocks** (`blocked_apps`): banking, trading, UPI and password-manager apps can't be opened or read at all. Back, Home and Recents always work so the agent can leave. **No rule can loosen a hard block.**
2. **What the app declares** (`mobius:payment:438:INR` on a control): trusted over any label.
3. **What the target says, and what is drawn under the finger**: commit words in any wording (`risky_words`, 6 Indian languages, icon glyphs like `➤`), look-alike letters, words split across views, text read from the pixels (OCR) when the label is missing or lies.
4. **Context**: a plain "Continue" on a screen showing an amount due, slide-to-pay gestures, OS permission prompts, typing into password/PIN/OTP fields (`secret_entry`), submitting text (`submit`; a search box doesn't count), and in `approval_apps` (messaging, social): Send/Post, Enter, Like/Follow/Comment/Reply/Call and unlabeled icons. Opening chats, reading, scrolling and typing a draft don't ask.

**Fewer prompts.** An unlabeled icon in a bottom tab bar is treated as navigation. When you approve a tap Mobius couldn't identify, the same tap in the same app won't ask again for 10 minutes. Payments, sends, deletes and secrets ask every time.

**Task grants: approve the task, not every tap.** The agent calls `mobius_request_grant` with a goal, the apps, what it may do and a budget: *"Order a veg thali for lunch · in swiggy · allows payment · up to 300 in total · for 30 min"*. You approve once. Inside the grant, steps that would have asked go through. Each payment is checked against the largest amount on screen and taken from the budget. When the budget runs out, the grant expires, or the agent leaves the named apps, Mobius asks again. A grant never covers blocked apps, PIN/password entry, or a payment whose amount Mobius can't read. Every action records the grant that allowed it (`rule_id: grant.grt_…`). `mobius_end_grant` ends it early; `mobius_get_policy` lists active grants.
5. **Your rules** (`rules`): first match wins and can change the decision (except a hard block).

**Changing the policy at runtime.** Agents see the policy with `mobius_get_policy` and edit `blocked_apps`, `approval_apps` or `risky_words` with `mobius_update_policy`. Adding an entry makes the policy stricter and applies at once. Removing one loosens it, so the user must approve it first (the same dialog, with Touch ID on macOS). Every change is written to the audit log and saved to `~/.mobius/policy.json` (or `MOBIUS_POLICY`).

The result is `allow`, `approval_required` or `blocked`, with an **action class** (`payment`, `booking`, `send`, `delete`, `account`, `install`, `permission`, `secret`) and the rule id, all recorded in the audit log.

### Writing a policy file

Point `MOBIUS_POLICY` at a JSON file. Fields you set **replace** the default for that field (so setting `blocked_apps` replaces the whole built-in list); fields you leave out keep their defaults. Most people only set `version` and `rules`.

```json
{
  "version": "riya-2026-11-12",
  "rules": [
    {
      "id": "small-food-orders",
      "description": "Agents may pay for food up to ₹200 without asking",
      "effect": "allow",
      "app": "bundl\\.swiggy|com\\.application\\.zomato",
      "action_class": ["payment"],
      "max_amount": 200
    },
    {
      "id": "instagram-scroll-is-reading",
      "description": "Scrolling Reels only reads; likes, comments and sends still ask",
      "effect": "allow",
      "app": "com\\.burbn\\.instagram",
      "tool": ["scroll", "swipe"]
    },
    {
      "id": "instagram-tabs-are-navigation",
      "effect": "allow",
      "app": "com\\.burbn\\.instagram",
      "tool": ["tap"],
      "target": "^(Reels|Main feed|Explore)$"
    },
    {
      "id": "whatsapp-always-ask",
      "effect": "approval_required",
      "app": "com\\.whatsapp",
      "action_class": ["send"]
    },
    {
      "id": "never-delete-accounts",
      "description": "Not even with approval",
      "effect": "blocked",
      "action_class": ["delete"],
      "target": "account"
    }
  ]
}
```

**Rule fields** (all optional except `id` and `effect`; a rule matches when every field you set matches):

| Field | Matches | Example |
|---|---|---|
| `id` | Your name for the rule; recorded on every decision it makes | `"small-food-orders"` |
| `effect` | What happens: `allow`, `approval_required` or `blocked` | `"allow"` |
| `app` | Regex on the app id, from the start of a dotted segment | `"bundl\\.swiggy"` |
| `tool` | The action: `tap`, `type`, `scroll`, `swipe`, `press_key`, `open_app`, `open_url`, or a `mobius_*` tool name | `["scroll", "swipe"]` |
| `action_class` | What Mobius classified the action as | `["payment"]` |
| `target` | Regex (case-insensitive) tried on the control's text, label and id separately, then together | `"^Reels$"` |
| `max_amount` | Only when the amount is known and both it and the largest amount on screen are at most this | `200` |
| `description` | Shown in the audit reason | |

**Policy fields:**

| Field | Default | What it does |
|---|---|---|
| `version` | `"default"` | Your label, recorded on every audit entry; signed sessions can be pinned to it |
| `rules` | `[]` | The rules above |
| `blocked_apps` | banking, trading, UPI, password managers | Apps that are refused outright (regexes on app-id segments) |
| `approval_apps` | messaging, social apps | Apps where anything that speaks for the user asks (send, post, Enter, like/follow/comment/call, unlabeled icons); browsing doesn't |
| `risky_words` | pay, order, buy, book, send, delete, confirm … in 7 languages | Words that make a tap ask |
| `secret_entry` | `approval_required` | Typing into password / PIN / OTP fields |
| `submit` | `approval_required` | Pressing Enter or submitting text |
| `approval_timeout_s` | `90` | How long an approval waits before it expires (fails closed) |
| `approval_auth` | `device_owner` on macOS | After Approve, also require Touch ID or your login password |
| `trusted_apps` | `[]` | Apps whose own `mobius:safe` declarations are honoured. Apps can always tighten what agents may do in them (`:never`, `mobius-policy:max`, `mobius-policy:agents:never`); only trusted apps may loosen |
| `dry_run` | `false` | Decide and audit, but don't ask (blocks still apply). For tuning rules |

**Tips**
- **Keep rules narrow.** Scope them to one app and one tool, and match on visible text where you can. A rule on a button *id* alone (for example `buy_button`) can match a different screen than you meant.
- **Tune with `dry_run`.** Run your agent with `"dry_run": true` on an emulator, then read the decisions in `mobius audit export`: each entry has the decision, rule id, action class and amount.
- **See every default** in [`packages/host/src/policy/policy.ts`](../packages/host/src/policy/policy.ts) (`DEFAULT_POLICY`). There's a commented example in [`docs/policy.example.json`](policy.example.json).

## Approvals

When an action needs a human, Mobius holds it and asks:

- **On a Mac (default):** a native *Mobius approval* dialog shows the app, the exact action ("single tap on button 'Pay ₹128 using PhonePe UPI'") and why it was held. **Reject** is the default button. **Approve** then asks for Touch ID or your login password, so an agent with a shell can't click it for you.
- **On your phone:** run `npx -y @anuraghq/mobius phone`, install the free ntfy app and subscribe to the topic it prints. Each approval arrives as a push with **Approve** / **Reject** buttons, so you can step away while the agent works. Each request uses its own reply channel and one-time code, and no answer means no. Anyone who knows the topic can answer, so keep it secret. Approval text goes through ntfy.sh unless you run your own server (`MOBIUS_NTFY_URL`, `MOBIUS_NTFY_TOKEN`). `mobius phone off` switches back to the Mac dialog.
- **In the Mobius Approve app (recommended for phones):** ask your agent to *"pair my phone with Mobius"* (`mobius_pair_phone`), or run `npx -y @anuraghq/mobius pair`, and enter the code in [Mobius Approve](https://github.com/Anu-Code07/mobius-approve). Confirm the fingerprint on your Mac with Touch ID. Approvals arrive on your phone; you approve with Face ID or fingerprint. Each answer is signed with a key that never leaves the phone and is bound to that request and its exact wording. Mobius accepts nothing else, so not even the agent can approve itself.
- **Never (bypass mode):** set `MOBIUS_BYPASS=1` in the MCP server's env, or run `mobius mcp --bypass`. Nothing asks; blocked apps stay blocked. Only the operator can turn it on, never the agent.
- **Anywhere else:** set `MOBIUS_APPROVAL_WEBHOOK=<url>` (and `MOBIUS_APPROVAL_TOKEN`). Mobius POSTs each request to your Slack bot, push service or backend and waits for `{"decision": "approved"}`.

Everything fails closed: no answer within `approval_timeout_s`, an unreachable webhook or a cancelled Touch ID all mean *rejected*. After an approval Mobius re-reads the screen, and if the target changed while you were deciding (bait and switch) the action is refused.
