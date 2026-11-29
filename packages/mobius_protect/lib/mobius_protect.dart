/// Declare sensitive actions so AI agents operating your app through Mobius must get a human's approval.
///
/// Mobius normally infers risk from what a button says. A declaration is authoritative instead: an agent (or an
/// attacker relabelling a button) can't talk its way past it, and the declared amount feeds amount rules such as
/// "allow food payments up to ₹200". It's carried in the control's accessibility identifier (Android resource id,
/// iOS accessibilityIdentifier), which screen readers don't announce, so users see no change.
library;

import 'package:flutter/widgets.dart';

/// What a control does when tapped. Matches Mobius action classes.
enum SensitiveAction { payment, booking, send, delete, account, install, secret }

/// The identifier Mobius reads: `mobius:<action>[:<amount>[:<CURRENCY>]][:never]`.
/// `never`: AI agents may not do this at all, not even with the user's approval.
String mobiusIdentifier(SensitiveAction action, {num? amount, String? currency, bool never = false}) {
  assert(currency == null || amount != null, 'currency needs an amount');
  assert(currency == null || RegExp(r'^[A-Za-z]{3}$').hasMatch(currency), 'currency is an ISO 4217 code, e.g. INR');
  final a = amount == null ? '' : ':${amount is int || amount == amount.roundToDouble() ? amount.toInt() : amount}';
  return 'mobius:${action.name}$a${currency == null ? '' : ':${currency.toUpperCase()}'}${never ? ':never' : ''}';
}

/// Wrap the control that commits the action.
///
/// ```dart
/// MobiusProtect(
///   action: SensitiveAction.payment,
///   amount: total,
///   currency: 'INR',
///   child: FilledButton(onPressed: pay, child: Text('Pay ₹$total')),
/// )
/// ```
class MobiusProtect extends StatelessWidget {
  const MobiusProtect({super.key, required this.action, this.amount, this.currency, this.never = false, required this.child});

  final SensitiveAction action;
  final num? amount;
  final String? currency;

  /// AI agents may not do this at all (e.g. close the account, change the payout bank), not even with approval.
  final bool never;
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      Semantics(identifier: mobiusIdentifier(action, amount: amount, currency: currency, never: never), container: true, child: child);
}

/// Mark a control harmless for agents, so Mobius doesn't ask about it even where its wording sounds risky
/// (a "Confirm" that only applies a filter). Mobius honours it only if the user trusts your app (`trusted_apps`).
class MobiusSafe extends StatelessWidget {
  const MobiusSafe({super.key, required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Semantics(identifier: 'mobius:safe', container: true, child: child);
}

/// Whether AI agents may act in your app at all.
enum AgentAccess { allowed, never }

/// The identifier for an app-wide agent policy: `mobius-policy[:max:<amount>[:<CURRENCY>]][:agents:never]`.
String mobiusPolicyIdentifier({num? maxAgentAmount, String? currency, AgentAccess agents = AgentAccess.allowed}) {
  assert(currency == null || maxAgentAmount != null, 'currency needs maxAgentAmount');
  final max = maxAgentAmount == null ? '' : ':max:${maxAgentAmount is int || maxAgentAmount == maxAgentAmount.roundToDouble() ? maxAgentAmount.toInt() : maxAgentAmount}${currency == null ? '' : ':${currency.toUpperCase()}'}';
  return 'mobius-policy$max${agents == AgentAccess.never ? ':agents:never' : ''}';
}

/// Your app's rules for AI agents, wrapped around the app (or any screen): cap what agents may pay, or keep agents
/// out entirely. Mobius blocks anything above the cap; with `agents: AgentAccess.never` agents may read but not act.
///
/// ```dart
/// MobiusAppPolicy(maxAgentAmount: 2000, currency: 'INR', child: MaterialApp(...))
/// ```
class MobiusAppPolicy extends StatelessWidget {
  const MobiusAppPolicy({super.key, this.maxAgentAmount, this.currency, this.agents = AgentAccess.allowed, required this.child});
  final num? maxAgentAmount;
  final String? currency;
  final AgentAccess agents;
  final Widget child;
  @override
  Widget build(BuildContext context) =>
      Semantics(identifier: mobiusPolicyIdentifier(maxAgentAmount: maxAgentAmount, currency: currency, agents: agents), container: true, child: child);
}
