# mobius_protect

Declare the sensitive actions in your Flutter app, so any AI agent operating it through [Mobius](https://github.com/Anu-Code07/mobius) must get a human's approval before paying, booking, sending or deleting, **whatever the button says**.

```dart
MobiusProtect(
  action: SensitiveAction.payment,
  amount: total,
  currency: 'INR',
  child: FilledButton(onPressed: pay, child: Text('Pay ₹$total')),
)
```

How it works:
- **Carried in the accessibility identifier.** The declaration goes in the control's identifier (`mobius:payment:438:INR`): the Android resource id or the iOS `accessibilityIdentifier`. Screen readers don't announce it, so users see no change.
- **Authoritative.** Mobius treats a declaration as the truth. A misleading label like "Close" on a Pay button can't get past it.
- **Feeds amount rules.** The declared amount drives rules like "allow food payments up to ₹200".

Actions: `payment · booking · send · delete · account · install · secret`.

## Your app's rules for AI agents

```dart
// Agents may never do this, not even with the user's approval.
MobiusProtect(action: SensitiveAction.account, never: true, child: TextButton(onPressed: closeAccount, child: Text('Close account')))

// Cap what agents may pay in your app, or keep them out entirely.
MobiusAppPolicy(maxAgentAmount: 2000, currency: 'INR', child: MaterialApp(...))
MobiusAppPolicy(agents: AgentAccess.never, child: MaterialApp(...))   // agents may read, not act

// A control that sounds risky but isn't ("Confirm" on a filter sheet). Honoured only if the user trusts your app.
MobiusSafe(child: FilledButton(onPressed: applyFilters, child: Text('Confirm')))
```

Your app can always make things stricter for agents. It can relax them (`MobiusSafe`) only when the user lists it in Mobius's `trusted_apps`, so a hostile app can't use it to wave its own Pay button through.

| Declaration | Identifier | Android resource id |
|---|---|---|
| Never for agents | `mobius:account:never` | `mobius_account_never` |
| App cap | `mobius-policy:max:2000:INR` | `mobius_policy_max_2000_INR` |
| No agents | `mobius-policy:agents:never` | `mobius_policy_agents_never` |
| Safe | `mobius:safe` | `mobius_safe` |

Not on Flutter? Set the same identifier yourself:
- **Android:** a resource id like `mobius_payment_438_INR`.
- **iOS:** `accessibilityIdentifier = "mobius:payment:438:INR"`.

## License

Apache-2.0 (see [LICENSE](LICENSE)).
