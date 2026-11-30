import 'dart:io';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app/controller.dart';
import '../domain/approval.dart';
import 'kit.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.c, required this.onOpen});
  final ApproveController c;
  final void Function(ApprovalRequest) onOpen;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  int _lastCount = 0;
  bool? _ntfyOn;

  /// Closed-app notifications come through the ntfy app (it has Apple push). Subscribe it to this phone's topic.
  Future<void> _turnOnNotifications() async {
    final p = widget.c.pairing!;
    final host = Uri.parse(p.base).host;
    final opened = await launchUrl(Uri.parse('ntfy://$host/${p.topic}'), mode: LaunchMode.externalApplication).catchError((_) => false);
    if (!mounted) return;
    if (!opened) await Clipboard.setData(ClipboardData(text: p.topic));
    if (!mounted) return;
    await showCupertinoModalPopup<void>(
      context: context,
      builder: (sheet) => CupertinoActionSheet(
        title: Text(opened ? 'Subscribe in ntfy' : 'Set up ntfy'),
        message: Text(opened
            ? 'In ntfy, confirm the subscription. Then send a test: it should pop up as a notification.'
            : 'Install the free ntfy app, tap +, paste the topic (copied) and use server $host. Then send a test.'),
        actions: [
          if (!opened) CupertinoActionSheetAction(onPressed: () => launchUrl(Uri.parse('https://ntfy.sh/app'), mode: LaunchMode.externalApplication), child: const Text('Get the ntfy app')),
          CupertinoActionSheetAction(onPressed: () async { HapticFeedback.lightImpact(); await widget.c.sendTestNotification(); }, child: const Text('Send a test notification')),
          CupertinoActionSheetAction(isDefaultAction: true, onPressed: () async { Navigator.pop(sheet); await widget.c.setNotificationsOn(true); if (mounted) setState(() => _ntfyOn = true); }, child: const Text('It works')),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.pop(sheet), child: const Text('Later')),
      ),
    );
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.c.startPolling();
    widget.c.addListener(_buzz);
    // Android listens in the background itself; iOS needs the ntfy app for closed-app notifications.
    if (!Platform.isAndroid) widget.c.notificationsOn().then((v) { if (mounted) setState(() => _ntfyOn = v); });
  }

  /// A new request arrives: a tap on the wrist, so to speak.
  void _buzz() {
    if (widget.c.pending.length > _lastCount) HapticFeedback.mediumImpact();
    _lastCount = widget.c.pending.length;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) widget.c.refresh();
  }

  @override
  void dispose() {
    widget.c.removeListener(_buzz);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _menu() => showCupertinoModalPopup<void>(
        context: context,
        builder: (sheet) => CupertinoActionSheet(
          title: Text('Paired · key ${widget.c.fp ?? ''}'),
          message: const Text('Approvals for your AI agent come to this phone.'),
          actions: [
            CupertinoActionSheetAction(isDestructiveAction: true, onPressed: () { Navigator.pop(sheet); widget.c.unpair(); }, child: const Text('Unpair this phone')),
          ],
          cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.pop(sheet), child: const Text('Cancel')),
        ),
      );

  Widget _check(String t, String d, int delay) => Reveal(
        delay: delay,
        child: Padding(
          padding: const EdgeInsets.only(top: 14),
          child: Row(children: [
            Container(width: 22, height: 22, decoration: const BoxDecoration(shape: BoxShape.circle, color: sign), child: const Icon(CupertinoIcons.checkmark_alt, size: 15, color: deep)),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(t, style: body(15, w: FontWeight.w600, c: ink)), Text(d, style: body(13, c: ink3))])),
          ]),
        ),
      );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.c,
        builder: (_, _) {
          final c = widget.c, pending = c.pending;
          return Scaffold(
            backgroundColor: Colors.transparent,
            body: Backdrop(
              warm: pending.isNotEmpty,
              child: SafeArea(
                bottom: false,
                child: CustomScrollView(
                  physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                  slivers: [
                    CupertinoSliverRefreshControl(onRefresh: c.refresh),
                    SliverPadding(
                      padding: const EdgeInsets.fromLTRB(20, 10, 20, 40),
                      sliver: SliverList.list(children: [
                        Row(children: [
                          const Logo(size: 36),
                          const SizedBox(width: 12),
                          Expanded(child: Text('Mobius Approve', style: display(18, w: 650))),
                          CupertinoButton(padding: EdgeInsets.zero, onPressed: _menu, child: const Icon(CupertinoIcons.ellipsis_circle, color: ink2, size: 26)),
                        ]),
                        const SizedBox(height: 18),
                        Reveal(
                          child: Glass(
                            padding: const EdgeInsets.all(20),
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Row(children: [
                                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                  Text(c.offline ? 'Offline' : 'Protected', style: display(26, w: 700, c: c.offline ? no : ink)),
                                  const SizedBox(height: 2),
                                  Text(c.offline ? 'Can\'t reach ${Uri.parse(c.pairing?.base ?? '').host}' : 'Listening for your agent', style: body(14, c: ink3)),
                                ])),
                                // The agent, riding the loop: alive while Mobius is listening.
                                SizedBox(width: 96, height: 52, child: MobiusLoop(dot: c.offline ? no : sign, speed: c.offline ? 0 : 1)),
                              ]),
                              _check('Paired with Mobius', 'Only this phone\'s answers count', 80),
                              _check('Signing key on this phone', 'Key ${c.fp ?? ''} · never leaves the device', 140),
                              _check('${Platform.isIOS ? 'Face ID' : 'Fingerprint'} to approve', 'Nothing is approved without you', 200),
                            ]),
                          ),
                        ),
                        if (_ntfyOn == false) ...[
                          const SizedBox(height: 14),
                          Reveal(
                            delay: 120,
                            child: Glass(
                              onTap: _turnOnNotifications,
                              border: sign.withValues(alpha: .45),
                              child: Row(children: [
                                const Icon(CupertinoIcons.bell_fill, color: sign, size: 26),
                                const SizedBox(width: 14),
                                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                  Text('Turn on notifications', style: body(15.5, w: FontWeight.w700, c: ink)),
                                  Text('So you hear about requests even when this app is closed', style: body(13, c: ink3)),
                                ])),
                                const Icon(CupertinoIcons.chevron_forward, color: ink3, size: 18),
                              ]),
                            ),
                          ),
                        ],
                        const SizedBox(height: 28),
                        Row(children: [
                          Text('Waiting for you', style: display(18, w: 650)),
                          const SizedBox(width: 10),
                          AnimatedScale(
                            scale: pending.isEmpty ? 0 : 1, duration: const Duration(milliseconds: 350), curve: Curves.easeOutBack,
                            child: Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3), decoration: BoxDecoration(color: held, borderRadius: BorderRadius.circular(99)), child: Text('${pending.length}', style: body(13, w: FontWeight.w800, c: deep))),
                          ),
                        ]),
                        const SizedBox(height: 12),
                        AnimatedSwitcher(
                          duration: const Duration(milliseconds: 400),
                          child: pending.isEmpty
                              ? Glass(
                                  key: const ValueKey('clear'),
                                  padding: const EdgeInsets.symmetric(vertical: 34, horizontal: 20),
                                  child: Column(children: [
                                    Icon(CupertinoIcons.checkmark_shield, size: 44, color: ink3.withValues(alpha: .8)),
                                    const SizedBox(height: 12),
                                    Text('All clear', style: display(18, w: 600)),
                                    const SizedBox(height: 6),
                                    Text('Your agent pauses here before it pays, books, sends or deletes anything.', textAlign: TextAlign.center, style: body(14.5, c: ink3)),
                                  ]),
                                )
                              : Column(key: ValueKey(pending.length), children: [
                                  for (final (i, r) in pending.indexed)
                                    Reveal(delay: 70 * i, child: Padding(padding: const EdgeInsets.only(bottom: 12), child: RequestTile(r: r, onTap: () { HapticFeedback.selectionClick(); widget.onOpen(r); }))),
                                ]),
                        ),
                      ]),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      );
}

class RequestTile extends StatelessWidget {
  const RequestTile({super.key, required this.r, required this.onTap});
  final ApprovalRequest r;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final amt = amountIn(r.summary);
    return Glass(
      onTap: onTap,
      border: held.withValues(alpha: .45),
      padding: const EdgeInsets.all(16),
      child: Row(children: [
        ActionBadge(cls: r.actionClass, summary: r.summary, size: 48),
        const SizedBox(width: 14),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(r.summary, maxLines: 2, overflow: TextOverflow.ellipsis, style: body(15.5, w: FontWeight.w600, c: ink)),
          const SizedBox(height: 3),
          TimeLeft(until: r.expires, builder: (s) => Text('${r.app ?? r.device} · $s left', style: body(13, c: ink3))),
        ])),
        if (amt != null) Padding(padding: const EdgeInsets.only(left: 8), child: Text(amt.text, style: display(16, w: 650))),
        const SizedBox(width: 4),
        const Icon(CupertinoIcons.chevron_forward, color: ink3, size: 18),
      ]),
    );
  }
}
