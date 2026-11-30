import 'dart:io';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app/controller.dart';
import 'kit.dart';

class PairPage extends StatefulWidget {
  const PairPage({super.key, required this.c});
  final ApproveController c;
  @override
  State<PairPage> createState() => _PairPageState();
}

class _PairPageState extends State<PairPage> {
  final code = TextEditingController(), server = TextEditingController(text: 'https://ntfy.sh');
  final name = TextEditingController(text: Platform.isIOS ? 'iPhone' : 'Android phone');
  String? status;
  bool busy = false, advanced = false;

  Future<void> _pair() async {
    FocusScope.of(context).unfocus();
    HapticFeedback.lightImpact();
    setState(() { busy = true; status = null; });
    final err = await widget.c.pair(code.text, name.text, server.text.trim().replaceAll(RegExp(r'/$'), ''), cancelled: () => !busy || !mounted);
    if (!mounted) return;
    if (err == null) { HapticFeedback.heavyImpact(); return; } // the root switches to Home
    HapticFeedback.heavyImpact();
    setState(() { busy = false; status = err == 'Cancelled.' ? null : err; });
  }

  Widget _step(int n, String t, String d, int delay) => Reveal(
        delay: delay,
        child: Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(width: 28, height: 28, alignment: Alignment.center, decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: sign.withValues(alpha: .6))),
                child: Text('$n', style: body(13, w: FontWeight.w700, c: sign))),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(t, style: body(15.5, w: FontWeight.w600, c: ink)), const SizedBox(height: 1), Text(d, style: body(13.5, c: ink3))])),
          ]),
        ),
      );

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.transparent,
        body: Backdrop(child: SafeArea(child: AnimatedSwitcher(duration: const Duration(milliseconds: 400), child: busy ? _waiting() : _form()))),
      );

  /// While the Mac confirms: the loop animates; the fingerprint is the one thing to check.
  Widget _waiting() => Padding(
        key: const ValueKey('wait'),
        padding: const EdgeInsets.all(28),
        child: Column(children: [
          const Spacer(),
          const SizedBox(width: 240, height: 130, child: MobiusLoop()),
          const SizedBox(height: 30),
          Text('Waiting for your computer', style: display(24, w: 700)),
          const SizedBox(height: 10),
          Text('Check your computer shows this fingerprint,\nthen confirm there with Touch ID or your password.', textAlign: TextAlign.center, style: body(15.5)),
          const SizedBox(height: 26),
          Glass(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 18),
            child: Column(children: [
              Text('THIS PHONE\'S KEY', style: body(11.5, w: FontWeight.w700, c: ink3, ls: 1.4)),
              const SizedBox(height: 6),
              Text(widget.c.fp ?? '', style: display(24, w: 600, c: sign, ls: 1.5)),
            ]),
          ),
          const Spacer(),
          CupertinoButton(onPressed: () => setState(() => busy = false), child: Text('Cancel', style: body(16, c: ink3))),
        ]),
      );

  Widget _form() => ListView(
        key: const ValueKey('form'),
        physics: const BouncingScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(24, 24, 24, 40),
        children: [
          const Reveal(child: Align(alignment: Alignment.centerLeft, child: Logo(size: 68))),
          const SizedBox(height: 22),
          Reveal(delay: 60, child: Text('Approve your\nagent from\nanywhere.', style: display(34, w: 750))),
          const SizedBox(height: 12),
          Reveal(delay: 120, child: Text('When your AI agent reaches a payment, a booking or a message, it waits for you here. One look, one tap.', style: body(16.5))),
          const SizedBox(height: 28),
          _step(1, 'Ask your agent', '"Pair my phone with Mobius" (or run  npx -y @anuraghq/mobius pair)', 180),
          _step(2, 'Enter the code it gives you', 'Eight characters, like K7F2-9QXD', 240),
          _step(3, 'Match the fingerprint', 'Then confirm on your computer with Touch ID or your password', 300),
          const SizedBox(height: 6),
          Reveal(
            delay: 360,
            child: Glass(
              padding: const EdgeInsets.fromLTRB(18, 14, 18, 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('PAIRING CODE', style: body(11.5, w: FontWeight.w700, c: ink3, ls: 1.4)),
                CupertinoTextField(
                  controller: code, textCapitalization: TextCapitalization.characters, textAlign: TextAlign.center, autocorrect: false,
                  style: display(28, w: 600, ls: 4), cursorColor: sign, decoration: null, padding: const EdgeInsets.symmetric(vertical: 14),
                  placeholder: 'XXXX-XXXX', placeholderStyle: display(28, w: 500, c: ink3.withValues(alpha: .35), ls: 4),
                  inputFormatters: [LengthLimitingTextInputFormatter(9)], textInputAction: TextInputAction.go, onSubmitted: (_) => _pair(),
                ),
                Container(height: 1, color: line),
                CupertinoTextField(controller: name, style: body(16, c: ink), decoration: null, padding: const EdgeInsets.symmetric(vertical: 12), prefix: Text('Name   ', style: body(15, c: ink3))),
                if (advanced) ...[
                  Container(height: 1, color: line),
                  CupertinoTextField(controller: server, style: body(15, c: ink), decoration: null, padding: const EdgeInsets.symmetric(vertical: 12), prefix: Text('Server   ', style: body(15, c: ink3)), keyboardType: TextInputType.url, autocorrect: false),
                ],
              ]),
            ),
          ),
          Align(alignment: Alignment.centerLeft, child: CupertinoButton(padding: const EdgeInsets.symmetric(vertical: 10), onPressed: () => setState(() => advanced = !advanced), child: Text(advanced ? 'Use ntfy.sh' : 'Use my own ntfy server', style: body(14, c: ink3)))),
          Reveal(delay: 420, child: PrimaryButton(label: 'Pair this phone', icon: CupertinoIcons.link, onPressed: _pair)),
          if (status != null) Padding(padding: const EdgeInsets.only(top: 16), child: Shake(child: Text(status!, style: body(14.5, c: no), textAlign: TextAlign.center))),
          const SizedBox(height: 24),
          Reveal(
            delay: 480,
            child: Glass(
              child: Row(children: [
                const Icon(CupertinoIcons.lock_shield_fill, color: sign, size: 30),
                const SizedBox(width: 14),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('This phone\'s key', style: body(13, c: ink3)),
                  Text(widget.c.fp ?? '', style: display(19, w: 600, c: sign, ls: 1.5)),
                ])),
              ]),
            ),
          ),
          const SizedBox(height: 18),
          Text('Also install the free ntfy app. It delivers the notifications; tapping one opens Mobius Approve.', style: body(13, c: ink3), textAlign: TextAlign.center),
        ],
      );
}
