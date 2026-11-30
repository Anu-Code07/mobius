import 'dart:io';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app/controller.dart';
import '../domain/approval.dart';
import 'kit.dart';

class RequestPage extends StatefulWidget {
  const RequestPage({super.key, required this.c, required this.request, this.demoDone});
  final ApproveController c;
  final ApprovalRequest request;

  /// Design previews: show the result screen directly.
  final bool? demoDone;
  @override
  State<RequestPage> createState() => _RequestPageState();
}

class _RequestPageState extends State<RequestPage> {
  bool busy = false;
  int failed = 0;
  bool? approved; // set once answered
  String? error;
  late final DateTime opened = DateTime.now();

  @override
  void initState() {
    super.initState();
    approved = widget.demoDone;
  }

  Future<void> _answer(bool approve) async {
    if (widget.request.expired || busy) return;
    setState(() { busy = true; error = null; });
    try {
      // The result shows the instant the decision is final; the signed answer is sent meanwhile.
      await widget.c.answer(widget.request, approve, onDecided: () {
        approve ? HapticFeedback.heavyImpact() : HapticFeedback.mediumImpact();
        if (mounted) setState(() => approved = approve);
      });
      if (mounted) setState(() => busy = false);
    } on NotConfirmed {
      HapticFeedback.heavyImpact();
      setState(() { busy = false; failed++; error = 'Not confirmed. Nothing was approved.'; });
    } on PlatformException catch (e) {
      HapticFeedback.heavyImpact();
      setState(() { busy = false; failed++; error = '${Platform.isIOS ? 'Face ID' : 'Fingerprint'} unavailable: ${e.message}'; });
    } catch (_) {
      // Sending failed after the result showed: go back to the decision, say so, and let them retry.
      HapticFeedback.heavyImpact();
      if (mounted) setState(() { busy = false; approved = null; failed++; error = 'Couldn\'t send your answer. Check your connection and try again.'; });
    }
  }

  Widget _info(IconData i, String k, String v) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(children: [
          Icon(i, size: 18, color: ink3),
          const SizedBox(width: 12),
          Text(k, style: body(15, c: ink3)),
          const SizedBox(width: 12),
          Expanded(child: Text(v, textAlign: TextAlign.right, overflow: TextOverflow.ellipsis, style: body(15, w: FontWeight.w600, c: ink))),
        ]),
      );

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.transparent,
        body: AnimatedSwitcher(
          duration: const Duration(milliseconds: 300),
          switchInCurve: Curves.easeOutCubic,
          child: approved != null ? ResultView(key: const ValueKey('done'), approved: approved!, request: widget.request, fp: widget.c.fp) : _decide(),
        ),
      );

  Widget _decide() {
    final r = widget.request;
    final amt = amountIn(r.summary);
    return Backdrop(
      key: const ValueKey('decide'),
      warm: true,
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(22, 4, 22, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              CupertinoButton(padding: EdgeInsets.zero, onPressed: () => Navigator.maybePop(context), child: const Icon(CupertinoIcons.xmark, color: ink2, size: 22)),
              const Spacer(),
              const WaitingPill(),
              const Spacer(),
              const SizedBox(width: 44),
            ]),
            const SizedBox(height: 14),
            Reveal(child: Center(child: CountdownRing(opened: opened, until: r.expires, size: 96, child: ActionBadge(cls: r.actionClass, summary: r.summary, size: 66, round: true)))),
            const SizedBox(height: 8),
            Center(child: TimeLeft(until: r.expires, builder: (s) => Text(r.expired ? 'Expired' : '$s left', style: body(13.5, w: FontWeight.w600, c: r.expired ? no : ink3)))),
            const SizedBox(height: 12),
            Reveal(delay: 80, child: Text(labelFor(r.actionClass).toUpperCase(), textAlign: TextAlign.center, style: body(12.5, w: FontWeight.w700, c: held, ls: 2))),
            const SizedBox(height: 4),
            if (amt != null) Reveal(delay: 120, child: CountUp(amount: amt, style: display(50, w: 750, ls: -1.5))),
            const SizedBox(height: 4),
            Reveal(delay: 160, child: Text(r.summary, textAlign: TextAlign.center, style: body(amt != null ? 16.5 : 22, w: FontWeight.w600, c: amt != null ? ink2 : ink, h: 1.3))),
            const SizedBox(height: 14),
            Reveal(
              delay: 200,
              child: Glass(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
                child: Column(children: [
                  _info(CupertinoIcons.info_circle, 'Why it stopped', r.reason),
                  Container(height: .5, color: line),
                  if (r.app != null) ...[_info(CupertinoIcons.square_grid_2x2, 'App', r.app!), Container(height: .5, color: line)],
                  _info(CupertinoIcons.device_phone_portrait, 'Device', r.device),
                ]),
              ),
            ),
            const Spacer(),
            if (error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Shake(child: Text(error!, textAlign: TextAlign.center, style: body(14, c: no)))),
            if (r.expired)
              Text('This request expired. Your agent was told no.', textAlign: TextAlign.center, style: body(15.5, c: ink3))
            else ...[
              Reveal(delay: 240, child: Center(child: FingerprintApprove(busy: busy, failed: failed, onTap: () => _answer(true), biometric: Platform.isIOS ? 'Face ID' : 'fingerprint'))),
              CupertinoButton(onPressed: busy ? null : () => _answer(false), child: Text('Reject', style: body(17, w: FontWeight.w700, c: no))),
            ],
            Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              const Icon(CupertinoIcons.lock_fill, size: 12, color: ink3),
              const SizedBox(width: 6),
              Text('Signed with a key only this phone holds', style: body(12, c: ink3)),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// After answering: a short burst, then the summary.
class ResultView extends StatelessWidget {
  const ResultView({super.key, required this.approved, required this.request, required this.fp});
  final bool approved;
  final ApprovalRequest request;
  final String? fp;
  @override
  Widget build(BuildContext context) => Backdrop(
        tint: approved ? sign : no,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(26),
            child: Column(children: [
              const Spacer(flex: 2),
              ResultBurst(approved: approved),
              const SizedBox(height: 14),
              Reveal(delay: 180, child: approved ? Text('Approved', style: display(36, w: 750)) : Shake(delay: 180, child: Text('Rejected', style: display(36, w: 750)))),
              const SizedBox(height: 10),
              Reveal(delay: 240, child: Text(approved ? 'Your agent continues.' : 'Your agent was told no. Nothing happened.', style: body(16.5))),
              const SizedBox(height: 22),
              Reveal(
                delay: 300,
                child: Glass(
                  child: Column(children: [
                    Text(request.summary, textAlign: TextAlign.center, style: body(16, w: FontWeight.w600, c: ink)),
                    const SizedBox(height: 8),
                    Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(CupertinoIcons.signature, size: 15, color: approved ? sign : no),
                      const SizedBox(width: 6),
                      Flexible(child: Text('Signed by this phone${fp == null ? '' : ' · $fp'}', style: body(12.5, c: ink3))),
                    ]),
                  ]),
                ),
              ),
              const Spacer(flex: 3),
              Reveal(delay: 360, child: PrimaryButton(label: 'Done', onPressed: () => Navigator.maybePop(context), color: approved ? null : no)),
            ]),
          ),
        ),
      );
}
