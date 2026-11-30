// App: the one controller the screens listen to. It owns the key, the pairing, the pending list and the answers;
// screens only render its state and call its methods.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../data/ntfy.dart';
import '../data/store.dart';
import '../domain/approval.dart';

/// Thrown when the owner didn't confirm (Face ID / fingerprint cancelled or failed).
class NotConfirmed implements Exception {}

class ApproveController extends ChangeNotifier {
  ApproveController({required this.store, required this.confirmOwner, Ntfy Function(String base)? ntfy, List<ApprovalRequest>? demo, this.onNewRequest})
      : _ntfy = ntfy ?? Ntfy.new,
        _demo = demo;

  /// Called once for each request that appears after the first check (to notify the user).
  final void Function(ApprovalRequest)? onNewRequest;
  final _seen = <String>{};
  bool _checkedOnce = false;

  final Store store;

  /// Asks the phone's owner (Face ID / fingerprint / passcode). Injected so the logic runs in tests without a phone.
  final Future<bool> Function(String reason) confirmOwner;
  final Ntfy Function(String base) _ntfy;
  final List<ApprovalRequest>? _demo;

  Signer? me;
  String? fp;
  Pairing? pairing;
  List<ApprovalRequest> pending = [];
  bool offline = false;
  final answered = <String>{};
  Timer? _poll;

  bool get ready => me != null;

  Future<void> load() async {
    final seed = await store.read('seed');
    if (seed == null) {
      final (s, raw) = await Signer.generate();
      await store.write('seed', base64.encode(raw));
      me = s;
    } else {
      me = await Signer.fromSeed(base64.decode(seed));
    }
    fp = await fingerprint(me!.pub);
    final t = await store.read('topic'), b = await store.read('base');
    pairing = t == null || b == null ? null : Pairing(t, b);
    if (_demo != null) pending = _demo;
    notifyListeners();
  }

  /// Pair with the Mac running `mobius pair`. Returns null when paired, else what went wrong.
  Future<String?> pair(String code, String name, String base, {bool Function()? cancelled}) async {
    if (!validCode(code)) return 'Enter the 8-character code your Mac shows.';
    final n = _ntfy(base);
    try {
      final topic = await pairingTopic(code);
      await n.publish(topic, helloMessage(me!, name.trim().isEmpty ? 'Phone' : name.trim()));
      final until = DateTime.now().add(const Duration(minutes: 5));
      while (DateTime.now().isBefore(until) && !(cancelled?.call() ?? false)) {
        for (final m in await n.poll(topic)) {
          final t = pairedTopicIn(m.message);
          if (t != null) {
            await store.write('topic', t);
            await store.write('base', base);
            pairing = Pairing(t, base);
            notifyListeners();
            return null;
          }
        }
        await Future<void>.delayed(const Duration(seconds: 2));
      }
      return cancelled?.call() ?? false ? 'Cancelled.' : 'Your computer didn\'t confirm in time. Ask your agent to pair again.';
    } catch (_) {
      return 'Couldn\'t reach $base. Check your connection.';
    }
  }

  /// Whether the user set up the ntfy app for closed-app notifications (they confirm it in the app).
  Future<bool> notificationsOn() async => await store.read('ntfy_on') == '1';
  Future<void> setNotificationsOn(bool on) async { on ? await store.write('ntfy_on', '1') : await store.delete('ntfy_on'); notifyListeners(); }

  /// A plain message on this phone's topic: the ntfy app shows it, Mobius Approve ignores it (not a request).
  Future<void> sendTestNotification() => _ntfy(pairing!.base).publish(pairing!.topic, 'Mobius Approve: notifications are on. Requests from your agent will appear like this.');

  Future<void> unpair() async {
    stopPolling();
    for (final k in ['topic', 'base']) {
      await store.delete(k);
    }
    pairing = null;
    pending = [];
    notifyListeners();
  }

  void startPolling() {
    if (_demo != null || _poll != null) return;
    refresh();
    _poll = Timer.periodic(const Duration(seconds: 3), (_) => refresh());
  }

  void stopPolling() {
    _poll?.cancel();
    _poll = null;
  }

  /// Requests still waiting: the topic's last 15 minutes, not expired, not answered here. Newest first.
  Future<void> refresh() async {
    final p = pairing;
    if (p == null || _demo != null) return;
    try {
      final msgs = await _ntfy(p.base).poll(p.topic, since: '15m');
      final seen = <String>{};
      final out = <ApprovalRequest>[];
      for (final m in msgs.reversed) {
        final r = ApprovalRequest.fromLink(m.click);
        if (r == null || r.expired || answered.contains(r.id) || !seen.add(r.id)) continue;
        out.add(r);
      }
      for (final r in out) {
        if (_seen.add(r.id) && _checkedOnce) onNewRequest?.call(r);
      }
      _checkedOnce = true;
      pending = out;
      offline = false;
    } catch (_) {
      offline = true;
    }
    notifyListeners();
  }

  /// Answer a request. Approving asks the owner first (throws [NotConfirmed] if they don't); rejecting never does.
  /// [onDecided] runs as soon as the decision is final (after Face ID, before the network), so the UI can respond
  /// at once; if sending then fails, this throws and the caller shows the error.
  Future<void> answer(ApprovalRequest r, bool approve, {VoidCallback? onDecided}) async {
    if (approve && !await confirmOwner('Approve: ${r.summary}')) throw NotConfirmed();
    final message = answerMessage(me!, r, approve);
    onDecided?.call();
    if (_demo == null) await _ntfy(pairing!.base).publish(r.reply, await message);
    answered.add(r.id);
    pending = pending.where((x) => x.id != r.id).toList();
    notifyListeners();
  }

  @override
  void dispose() {
    stopPolling();
    super.dispose();
  }
}
