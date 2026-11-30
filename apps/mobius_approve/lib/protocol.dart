// The Mobius Approve protocol (mirrors packages/host/src/policy/phone.ts; the test vectors keep them in step).
import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

final _sha = Sha256();
final _ed = Ed25519();

String _hex(List<int> b) => b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();

/// What the phone signs: request id, one-time nonce, decision, and a hash of the exact wording shown.
Future<String> signedText(String id, String nonce, String decision, String summary) async =>
    'mobius-approve/v1|$id|$nonce|$decision|${_hex((await _sha.hash(utf8.encode(summary))).bytes)}';

/// Short key fingerprint shown on both screens while pairing, e.g. 65B6-0673-D6ED.
Future<String> fingerprint(List<int> pub) async {
  final h = _hex((await _sha.hash(pub)).bytes).substring(0, 12).toUpperCase();
  return '${h.substring(0, 4)}-${h.substring(4, 8)}-${h.substring(8)}';
}

/// The pairing topic for a code (the code itself never goes over the network).
Future<String> pairingTopic(String code) async {
  final c = code.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '');
  return 'mobius-pair-${_hex((await _sha.hash(utf8.encode(c))).bytes).substring(0, 24)}';
}

/// An approval request, as Mobius sends it inside the notification link.
class ApprovalRequest {
  ApprovalRequest(this.raw);
  final Map<String, dynamic> raw;
  String get id => raw['id'] as String;
  String get nonce => raw['nonce'] as String;
  String get reply => raw['reply'] as String;
  String get summary => raw['summary'] as String;
  String get reason => raw['reason'] as String? ?? '';
  String? get app => raw['app'] as String?;
  String get device => raw['device'] as String? ?? '';
  String? get actionClass => raw['class'] as String?;
  DateTime get expires => DateTime.fromMillisecondsSinceEpoch(((raw['exp'] as num?) ?? 0).toInt() * 1000);
  bool get expired => DateTime.now().isAfter(expires);

  /// From a `mobius-approve://r?d=<base64url JSON>` link; null if it isn't one.
  static ApprovalRequest? fromLink(String? link) {
    if (link == null) return null;
    final u = Uri.tryParse(link);
    final d = u?.queryParameters['d'];
    if (u == null || u.scheme != 'mobius-approve' || d == null) return null;
    try {
      final j = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(d)))) as Map<String, dynamic>;
      return j['t'] == 'req' && j['id'] is String && j['nonce'] is String && j['reply'] is String && j['summary'] is String ? ApprovalRequest(j) : null;
    } catch (_) {
      return null;
    }
  }
}

/// This phone's identity: an Ed25519 key kept in the Keychain / Android Keystore-backed storage, plus the pairing.
class Identity {
  Identity._(this._kp, this.pub);
  final SimpleKeyPair _kp;
  final List<int> pub;

  static const _store = FlutterSecureStorage(
    iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
    aOptions: AndroidOptions(), // v11: Keystore-backed encryption by default
  );

  /// The key never leaves this phone (not synced, not backed up: `this_device`).
  static Future<Identity> load() async {
    var seed = await _store.read(key: 'seed');
    if (seed == null) {
      final kp = await _ed.newKeyPair();
      seed = base64.encode(await kp.extractPrivateKeyBytes());
      await _store.write(key: 'seed', value: seed);
    }
    final kp = await _ed.newKeyPairFromSeed(base64.decode(seed));
    return Identity._(kp, (await kp.extractPublicKey()).bytes);
  }

  static Future<Identity> fromSeed(List<int> seed) async {
    final kp = await _ed.newKeyPairFromSeed(seed);
    return Identity._(kp, (await kp.extractPublicKey()).bytes);
  }

  Future<String> sign(String text) async => base64.encode((await _ed.sign(utf8.encode(text), keyPair: _kp)).bytes);

  static Future<Map<String, String>?> pairing() async {
    final t = await _store.read(key: 'topic'), b = await _store.read(key: 'base'), m = await _store.read(key: 'mac');
    return t == null || b == null ? null : {'topic': t, 'base': b, 'mac': m ?? 'Mobius'};
  }

  static Future<void> savePairing(String topic, String base, String mac) async {
    await _store.write(key: 'topic', value: topic);
    await _store.write(key: 'base', value: base);
    await _store.write(key: 'mac', value: mac);
  }

  static Future<void> unpair() async {
    for (final k in ['topic', 'base', 'mac']) {
      await _store.delete(key: k);
    }
  }
}

/// ntfy: publish and poll (polling, not streaming: proxies often buffer streams).
class Ntfy {
  Ntfy(this.base, [http.Client? client]) : _c = client ?? http.Client();
  final String base;
  final http.Client _c;

  Future<void> publish(String topic, String message) async {
    final r = await _c.post(Uri.parse('$base/$topic'), body: message);
    if (r.statusCode >= 300) throw Exception('ntfy ${r.statusCode}');
  }

  /// Every cached message on a topic: (message text, click link).
  Future<List<({String message, String? click})>> poll(String topic, {String since = 'all'}) async {
    final r = await _c.get(Uri.parse('$base/$topic/json?poll=1&since=$since'));
    if (r.statusCode >= 300) throw Exception('ntfy ${r.statusCode}');
    final out = <({String message, String? click})>[];
    for (final line in const LineSplitter().convert(utf8.decode(r.bodyBytes))) {
      try {
        final j = jsonDecode(line) as Map<String, dynamic>;
        if (j['event'] == 'message') out.add((message: j['message'] as String? ?? '', click: j['click'] as String?));
      } catch (_) {}
    }
    return out;
  }
}

/// Answer a request: sign the decision over its id, nonce and exact wording, and post it to its reply topic.
Future<void> answer(Identity me, Ntfy ntfy, ApprovalRequest r, bool approve) async {
  final decision = approve ? 'approve' : 'reject';
  final sig = await me.sign(await signedText(r.id, r.nonce, decision, r.summary));
  await ntfy.publish(r.reply, jsonEncode({'t': 'ans', 'id': r.id, 'nonce': r.nonce, 'decision': decision, 'sig': sig}));
}
