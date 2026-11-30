// Design preview with sample data (no network, no Face ID): flutter run -t lib/preview.dart. Swipe between screens.
import 'dart:convert';

import 'package:flutter/material.dart';

import 'app/controller.dart';
import 'data/store.dart';
import 'domain/approval.dart';
import 'main.dart' show theme;
import 'ui/home_page.dart';
import 'ui/pair_page.dart';
import 'ui/request_page.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  ApprovalRequest req(String id, String summary, String app, String cls, int secs) {
    final p = {'t': 'req', 'v': 1, 'id': id, 'nonce': 'n', 'reply': 'x', 'summary': summary, 'reason': cls, 'app': app, 'device': 'Anurag\'s iPhone', 'class': cls,
      'exp': DateTime.now().add(Duration(seconds: secs)).millisecondsSinceEpoch ~/ 1000};
    return ApprovalRequest.fromLink('mobius-approve://r?d=${base64Url.encode(utf8.encode(jsonEncode(p))).replaceAll('=', '')}')!;
  }

  final pay = req('a1', 'tap "Pay ₹128 using PhonePe UPI"', 'in.swiggy', 'payment', 222);
  final send = req('a2', 'tap "Send" in a chat', 'com.whatsapp', 'send', 70);
  final store = MemoryStore()..write('topic', 't')..write('base', 'https://ntfy.sh');
  final c = ApproveController(store: store, confirmOwner: (_) async => true, demo: [pay, send]);
  await c.load();
  final unpaired = ApproveController(store: MemoryStore(), confirmOwner: (_) async => true, demo: const []);
  await unpaired.load();
  runApp(MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: theme(),
    home: PageView(children: [
      PairPage(c: unpaired),
      HomePage(c: c, onOpen: (_) {}),
      RequestPage(c: c, request: pay),
      RequestPage(c: c, request: pay, demoDone: true),
      RequestPage(c: c, request: send, demoDone: false),
    ]),
  ));
}
