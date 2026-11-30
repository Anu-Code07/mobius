import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:mobius_approve/domain/approval.dart';

// Vectors produced by Mobius itself (packages/host/src/policy/phone.ts) for seed 1..32. If either side changes how it
// signs, hashes or derives topics, this fails.
void main() {
  test('signs exactly what Mobius verifies', () async {
    final me = await Signer.fromSeed(List.generate(32, (i) => i + 1));
    expect(base64.encode(me.pub), 'ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=');
    expect(await fingerprint(me.pub), '65B6-0673-D6ED');
    final text = await signedText('apr_1', 'n0nce', 'approve', 'tap "Pay ₹128"');
    expect(text, 'mobius-approve/v1|apr_1|n0nce|approve|12ea1c665c42d46aaba01b09e9830733c18a38f57fa42e418de1180eaa4c9084');
    expect(await me.sign(text), 'm0ZM3KUdAGZZG2sG4sZqn7Th0e+dQtiHrNWLLIqCC4GPI8R6zIaafP8aLCXGXZ4MxY7AC19ZUU2sgKpz0MuDAQ==');
  });

  test('pairing topic from the code, whatever the case or dashes', () async {
    expect(await pairingTopic('k7f2-9qxd'), 'mobius-pair-0c34e25b100d83ca28e33ebc');
    expect(await pairingTopic('K7F2 9QXD'), 'mobius-pair-0c34e25b100d83ca28e33ebc');
  });

  test('request links: valid ones parse, anything else is ignored', () {
    final p = {'t': 'req', 'v': 1, 'id': 'apr_1', 'nonce': 'n', 'reply': 'top-r1', 'summary': 'tap "Pay ₹128"', 'reason': 'payment', 'app': 'in.swiggy', 'device': 'iphone', 'class': 'payment', 'exp': 4102444800};
    final link = 'mobius-approve://r?d=${base64Url.encode(utf8.encode(jsonEncode(p))).replaceAll('=', '')}';
    final r = ApprovalRequest.fromLink(link)!;
    expect(r.summary, 'tap "Pay ₹128"');
    expect(r.expired, false);
    expect(ApprovalRequest.fromLink('https://evil.example/r?d=x'), isNull);
    expect(ApprovalRequest.fromLink('mobius-approve://r?d=bm90LWpzb24'), isNull);
  });
}
