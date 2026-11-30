// Design preview with sample data (no network): flutter run -t lib/preview.dart. Swipe between the screens.
import 'dart:convert';

import 'package:flutter/material.dart';

import 'main.dart';
import 'protocol.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final me = await Identity.fromSeed(List.generate(32, (i) => 7 * i + 3));
  ApprovalRequest req(String id, String summary, String app, String cls, int secs) {
    final p = {'t': 'req', 'v': 1, 'id': id, 'nonce': 'n', 'reply': 'x', 'summary': summary, 'reason': cls, 'app': app, 'device': 'Anurag\'s iPhone', 'class': cls,
      'exp': DateTime.now().add(Duration(seconds: secs)).millisecondsSinceEpoch ~/ 1000};
    return ApprovalRequest.fromLink('mobius-approve://r?d=${base64Url.encode(utf8.encode(jsonEncode(p))).replaceAll('=', '')}')!;
  }

  final pay = req('a1', 'tap "Pay ₹128 using PhonePe UPI"', 'in.swiggy', 'payment', 222);
  final send = req('a2', 'tap "Send" in a chat', 'com.whatsapp', 'send', 70);
  final ntfy = Ntfy('http://127.0.0.1:9');
  runApp(MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: ThemeData(brightness: Brightness.dark),
    home: PageView(children: [
      PairPage(me: me, onPaired: (_) {}),
      HomePage(me: me, pairing: const {'topic': 't', 'base': 'https://ntfy.sh'}, answered: const {}, onOpen: (_) {}, onUnpaired: () {}, demo: [(pay, ''), (send, '')]),
      RequestPage(me: me, ntfy: ntfy, request: pay, onAnswered: () {}),
      RequestPage(me: me, ntfy: ntfy, request: pay, onAnswered: () {}, demoDone: true),
      RequestPage(me: me, ntfy: ntfy, request: send, onAnswered: () {}, demoDone: false),
    ]),
  ));
}
