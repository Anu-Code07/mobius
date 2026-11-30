# Architecture

How Mobius sits between an AI agent and a real phone, what happens on every action, how approvals reach a person, and what is kept on disk. The diagrams are Mermaid; GitHub renders them.

## Components

```mermaid
flowchart LR
  subgraph Agent side
    A[AI agent<br/>Claude Code, Cursor, any MCP client]
    R[Your code<br/>REST / CI]
  end
  subgraph Mobius on your computer ["Mobius (Node, packages/host)"]
    I[Interface<br/>MCP server · REST API]
    S[Session<br/>observe · gate · act · verify]
    P[Policy engine<br/>classify → allow / ask / block]
    AP[Approvers<br/>Mac dialog + Touch ID · phone · webhook]
    PL[Control plane<br/>sessions · grants · kill switch]
    AU[Audit log<br/>signed, hash-chained SQLite]
    D[mobiusagent-driver<br/>Rust]
  end
  subgraph Phone
    AN[Android<br/>adb + on-device helper]
    IO[iPhone<br/>WebDriverAgent runner · Web Inspector]
  end
  MA[Mobius Approve<br/>Flutter app on your phone]
  N[(ntfy<br/>relay, untrusted)]

  A -- MCP stdio --> I
  R -- HTTP --> I
  I --> S
  S --> P
  S --> PL
  S --> AU
  S -- JSON over stdio --> D
  D -- adb --> AN
  D -- USB usbmux / CoreDevice tunnel --> IO
  P -- needs a person --> AP
  AP -- request --> N
  N --> MA
  MA -- Ed25519-signed answer --> N
  N --> AP
```

| Layer | Code | Responsibility |
|---|---|---|
| Interface | `packages/host/src/interface/` | MCP tools (`mcp.ts`, `mobius-tools.ts`), REST (`http.ts`). No decisions here. |
| Execution | `packages/host/src/execution/` | `session.ts` runs one action at a time per device; `observe.ts` turns the raw UI tree into an observation (element ids, untrusted-text marking, secret masking, hidden-text removal). |
| Policy | `packages/host/src/policy/` | `policy.ts` classifies and decides, and holds the approvers; `phone.ts` is the Mobius Approve protocol. |
| Infrastructure | `packages/host/src/infrastructure/` | `plane.ts` (agent sessions, task grants, kill switch, revocation); `registry.ts` (devices). |
| Observability | `packages/host/src/observability/` | `audit.ts` (signed chain), `signing.ts` (install key), `report.ts` (session and test reports), `compliance.ts` (compliance pack). |
| Driver | `drivers/mobiusagent-driver/` | Rust binary: screen dump, tap, type, OCR, screenshots, WebViews, AppFunctions on Android; WebDriverAgent and Web Inspector on iOS. |
| Approver app | `apps/mobius_approve/` | Pairs with one computer, shows requests, signs answers after Face ID / fingerprint. |

The agent never talks to the device or the approver directly. Every path to the phone goes through `Session.run`.

## One action, end to end

```mermaid
sequenceDiagram
  autonumber
  participant Ag as Agent
  participant S as Session
  participant Pl as Control plane
  participant Po as Policy
  participant Ap as Approver
  participant H as Person
  participant D as Driver / phone
  participant Au as Audit log

  Ag->>S: tap(element o12:e5)
  S->>Pl: kill switch? agent revoked? session valid?
  S->>D: re-read the screen now (time of check = time of use)
  S->>S: resolve target, list everything under the tap point
  opt money on screen, or a blind x,y tap
    S->>D: OCR: text actually drawn under the finger
  end
  S->>Po: evaluate(target, screen, under, app)
  alt blocked (banking / UPI / credential app, secret entry…)
    Po-->>S: blocked
  else allow (search, add to cart, Continue on a form…)
    Po-->>S: allow
  else consequential (pay, book, send, delete, account…)
    Po-->>S: approval_required
    S->>Pl: inside an active task grant with budget left?
    alt no grant covers it
      S->>Ap: request(summary = the real target text, app, reason)
      Ap->>H: Mac dialog + Touch ID, or Mobius Approve + Face ID
      H-->>Ap: approve / reject / no answer (= no)
      S->>Pl: re-check kill switch and revocation
      S->>D: re-read; is the target still exactly what was approved?
    end
  end
  S->>D: act (only if allowed or approved and unchanged)
  S->>D: settle, verify expectation
  S->>Au: record action, decision, deciding rule, class, amount (signed, chained)
  S-->>Ag: result {ok, status, state_changed, verified, error.hint}
```

Things this ordering guarantees:

- **The decision is Mobius's, not the agent's.** The agent supplies an element id or a point; the summary a person sees is built from the screen, not from the agent's words.
- **Stale targets are refused** before and after an approval (`STALE_ELEMENT`), so a button that changes while a person is looking can't be pressed.
- **Fail closed.** No approver answer means no. If the audit write fails, Mobius refuses every further action.
- **One action at a time per device.** Taps never interleave.

## Policy decision layers

```mermaid
flowchart TD
  X[Action + screen] --> B{Hard-blocked app or action?}
  B -- yes --> BL[blocked]
  B -- no --> AD{App declared it?<br/>mobius_protect / app policy}
  AD -- never --> BL
  AD -- sensitive --> ASK[approval_required]
  AD -- safe, trusted app --> OK[allow]
  AD -- none --> C[Classify from text, labels, ids,<br/>drawn pixels, everything under the tap]
  C --> M{Money screen?<br/>amount due, paywall, recurring}
  M -- commit words: Pay, Place, Choose, Continue… --> ASK
  M -- unlabeled / blind tap --> ASK
  C --> R{Risky class?<br/>payment · booking · send · delete · account · secret · install · permission}
  R -- yes --> ASK
  R -- no --> OK
  ASK --> G{Task grant covers it?}
  G -- yes, within budget --> OK
  G -- no --> H[Ask a person]
```

Rules are tuned against [Break Mobius](benchmark): 61 attacks must be stopped, and 12 ordinary actions (controls) must go through without a prompt. A regression in either fails `npm test`.

## Pairing and phone approvals

```mermaid
sequenceDiagram
  autonumber
  participant Ag as Agent
  participant M as Mobius (computer)
  participant U as Person at the computer
  participant N as ntfy relay
  participant P as Mobius Approve (phone)

  Note over Ag,P: Pairing (once)
  Ag->>M: pair_phone
  M-->>Ag: 8-character code (shown to the person)
  U->>P: type the code
  P->>P: create Ed25519 key in Keychain / Keystore
  P->>N: hello {public key, name} on topic sha256(code)[:24]
  N->>M: hello
  M->>U: dialog: fingerprint 65B6-0673-D6ED, Pair? (default Cancel) + Touch ID
  U-->>M: confirm
  M->>M: save key to ~/.mobius/phones.json
  M->>N: paired {private request topic}
  N->>P: paired

  Note over Ag,P: Each approval
  M->>N: request {id, one-time nonce, summary, app, class, expiry}
  N->>P: request (polled; local notification)
  P->>U: Face ID / fingerprint
  P->>N: answer {decision, sig = Ed25519(mobius-approve/v1|id|nonce|decision|sha256(summary))}
  N->>M: answer
  M->>M: verify signature with a paired key, nonce, wording hash; else ignore
```

ntfy only carries messages. Trust comes from the signature: someone who learns the topic can read request wording but can't forge an answer. Self-host ntfy with `MOBIUS_NTFY_URL` to keep wording private.

## Data on disk

Everything lives in `~/.mobius` (or `$MOBIUS_HOME`). Nothing is sent anywhere except approval requests to the configured approver.

| Path | What | Sensitive? |
|---|---|---|
| `mobius.db` | Audit log (SQLite): action, tool, parameters with typed text removed, decision, rule, class, amount, agent, session, signature, previous-row hash | Moderate: shows which apps and buttons |
| `keys/ed25519.pem`, `keys/retired/` | This install's signing key for the audit log and session tokens | **Yes** |
| `policy.json` | Operator policy (blocked apps, trusted apps, thresholds, timeouts) | Integrity-critical |
| `phones.json` | Paired phones' public keys and request topics | Integrity-critical |
| `grants/` | Active task grants (scope, budget, spent, expiry) | Integrity-critical |
| `pending/` | Approvals waiting for a person (removed when answered) | Low |
| `revoked/`, `STOP` | Revoked agent sessions; kill switch flag | Integrity-critical |
| `ntfy-topic` | Fallback phone-notification topic | Low |
| `obs/`, `outputs/` | Saved observations, screenshots, recordings, reports the agent asked for (secrets masked) | Moderate |
| `wda/` | iPhone runner build and cached connection ports | Low |

"Integrity-critical" files decide what is allowed. An agent with unrestricted shell access as your user could edit them; see [SECURITY.md](../SECURITY.md#assumptions-and-known-limits), assumption 1.

## Trust boundaries

| Boundary | Crossing | Protection |
|---|---|---|
| Agent → Mobius | MCP stdio, REST on localhost | Optional signed session tokens (`MOBIUS_REQUIRE_SESSION=1`); no approve tool exists |
| Screen → agent | Observations | Screen text marked untrusted; secrets masked; hidden text removed; screenshots withheld if a secret can't be masked |
| Mobius → phone | adb; USB / CoreDevice tunnel to WebDriverAgent | Local device connection; Developer Mode required on iPhone |
| Mobius ↔ approver | Mac dialog; ntfy; webhook | Touch ID after the dialog; Ed25519 signatures with nonce and wording hash; no answer = no |
| Past → present | Audit log | Each row signed and chained to the previous; `mobius audit verify` |
