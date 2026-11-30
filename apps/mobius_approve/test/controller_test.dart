import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mobius_approve/app/controller.dart';
import 'package:mobius_approve/data/ntfy.dart';
import 'package:mobius_approve/data/store.dart';
import 'package:mobius_approve/domain/approval.dart';

/// A fake ntfy: topics hold messages; POST appends, GET ?poll=1 returns them as JSON lines.
class FakeNtfy {
  final topics = <String, List<Map<String, dynamic>>>{};
  void Function(String topic, String body)? onPublish;
  late final client = MockClient((r) async {
    final topic = r.url.pathSegments.first;
    if (r.method == 'POST') {
      topics.putIfAbsent(topic, () => []).add({'event': 'message', 'message': r.body});
      onPublish?.call(topic, r.body);
      return http.Response('{}', 200);
    }
    return http.Response((topics[topic] ?? []).map(jsonEncode).join('\n'), 200);
  });
  Ntfy make(String base) => Ntfy(base, client);
}

String link(Map<String, dynamic> p) => 'mobius-approve://r?d=${base64Url.encode(utf8.encode(jsonEncode(p))).replaceAll('=', '')}';

void main() {
  test('pairing: posts the key on the code topic and stores the topic the Mac answers with', () async {
    final n = FakeNtfy();
    final c = ApproveController(store: MemoryStore(), confirmOwner: (_) async => true, ntfy: n.make);
    await c.load();
    n.onPublish = (topic, body) {
      if (jsonDecode(body)['t'] == 'hello') n.topics[topic]!.add({'event': 'message', 'message': jsonEncode({'t': 'paired', 'topic': 'mobius-abc'})});
    };
    expect(await c.pair('k7f2-9qxd', 'Test', 'https://ntfy.test'), isNull);
    expect(c.pairing?.topic, 'mobius-abc');
    expect(n.topics[await pairingTopic('K7F2-9QXD')]!.first['message'], contains(base64.encode(c.me!.pub)));
    expect(await c.pair('short', 'Test', 'https://ntfy.test'), contains('8-character'));
  });

  test('requests: pending from the topic; approve asks the owner and posts a signed answer; reject never asks', () async {
    final n = FakeNtfy();
    var owner = true, asked = 0;
    final store = MemoryStore();
    await store.write('topic', 'mobius-abc');
    await store.write('base', 'https://ntfy.test');
    final c = ApproveController(store: store, confirmOwner: (_) async { asked++; return owner; }, ntfy: n.make);
    await c.load();
    Map<String, dynamic> req(String id) => {'t': 'req', 'v': 1, 'id': id, 'nonce': 'n-$id', 'reply': 'r-$id', 'summary': 'tap "Pay ₹128"', 'reason': 'payment', 'device': 'p', 'class': 'payment',
      'exp': DateTime.now().add(const Duration(minutes: 5)).millisecondsSinceEpoch ~/ 1000};
    n.topics['mobius-abc'] = [for (final id in ['a1', 'a2', 'a3']) {'event': 'message', 'message': 'x', 'click': link(req(id))}];
    await c.refresh();
    expect(c.pending.map((r) => r.id), ['a3', 'a2', 'a1']);

    await c.answer(c.pending.last, true); // a1
    final ans = jsonDecode(n.topics['r-a1']!.single['message'] as String);
    expect(ans['decision'], 'approve');
    expect(ans['sig'], await c.me!.sign(await signedText('a1', 'n-a1', 'approve', 'tap "Pay ₹128"')));
    expect(asked, 1);

    owner = false;
    await expectLater(c.answer(c.pending.last, true), throwsA(isA<NotConfirmed>())); // a2: Face ID cancelled
    expect(n.topics['r-a2'], isNull, reason: 'nothing sent without the owner');

    await c.answer(c.pending.first, false); // a3: reject
    expect(asked, 2, reason: 'rejecting never asks');
    expect(jsonDecode(n.topics['r-a3']!.single['message'] as String)['decision'], 'reject');

    await c.refresh();
    expect(c.pending.map((r) => r.id), ['a2'], reason: 'answered requests leave the list');
  });
}
