// Domain: what an approval request is, what the phone signs, and how pairing codes and fingerprints are derived.
// Pure Dart (no Flutter, no network, no storage). Mirrors packages/host/src/policy/phone.ts; test vectors keep them in step.
import 'dart:convert';

import 'package:cryptography/cryptography.dart';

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

String _normCode(String code) => code.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '');
bool validCode(String code) => _normCode(code).length == 8;

/// The pairing topic for a code (the code itself never goes over the network).
Future<String> pairingTopic(String code) async => 'mobius-pair-${_hex((await _sha.hash(utf8.encode(_normCode(code)))).bytes).substring(0, 24)}';

/// Where this phone listens for requests, once paired.
class Pairing {
  const Pairing(this.topic, this.base);
  final String topic, base;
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

  /// The request's own link (what the notification opens).
  String get link => 'mobius-approve://r?d=${base64Url.encode(utf8.encode(jsonEncode(raw))).replaceAll('=', '')}';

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

/// This phone's Ed25519 key.
class Signer {
  Signer._(this._kp, this.pub);
  final SimpleKeyPair _kp;
  final List<int> pub;

  static Future<Signer> fromSeed(List<int> seed) async {
    final kp = await _ed.newKeyPairFromSeed(seed);
    return Signer._(kp, (await kp.extractPublicKey()).bytes);
  }

  /// A new key; returns its 32-byte seed for storage.
  static Future<(Signer, List<int>)> generate() async {
    final seed = await (await _ed.newKeyPair()).extractPrivateKeyBytes();
    return (await fromSeed(seed), seed);
  }

  Future<String> sign(String text) async => base64.encode((await _ed.sign(utf8.encode(text), keyPair: _kp)).bytes);
}

/// The answer message for a request: the decision, signed over its id, nonce and exact wording.
Future<String> answerMessage(Signer me, ApprovalRequest r, bool approve) async {
  final decision = approve ? 'approve' : 'reject';
  final sig = await me.sign(await signedText(r.id, r.nonce, decision, r.summary));
  return jsonEncode({'t': 'ans', 'id': r.id, 'nonce': r.nonce, 'decision': decision, 'sig': sig});
}

/// The pairing hello the phone posts: its public key and name.
String helloMessage(Signer me, String name) => jsonEncode({'t': 'hello', 'pub': base64.encode(me.pub), 'name': name});

/// The Mac's reply on the pairing topic, if this message is one.
String? pairedTopicIn(String message) {
  try {
    final j = jsonDecode(message) as Map<String, dynamic>;
    return j['t'] == 'paired' && j['topic'] is String ? j['topic'] as String : null;
  } catch (_) {
    return null;
  }
}
