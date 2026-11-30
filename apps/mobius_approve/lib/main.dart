// Mobius Approve: approve or reject what your AI agent is about to do, with Face ID / fingerprint. Answers are signed
// with a key that never leaves this phone, so nobody else (not even the agent) can approve in your name.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:app_links/app_links.dart';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

import 'protocol.dart';
import 'visuals.dart';

void main() {
  SystemChrome.setSystemUIOverlayStyle(SystemUiOverlayStyle.light);
  runApp(const MobiusApprove());
}

class MobiusApprove extends StatelessWidget {
  const MobiusApprove({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Mobius Approve',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          brightness: Brightness.dark,
          scaffoldBackgroundColor: deep,
          colorScheme: const ColorScheme.dark(primary: sign, surface: ground, onPrimary: deep, error: no),
          textSelectionTheme: const TextSelectionThemeData(cursorColor: sign),
          pageTransitionsTheme: const PageTransitionsTheme(builders: {TargetPlatform.iOS: CupertinoPageTransitionsBuilder(), TargetPlatform.android: CupertinoPageTransitionsBuilder()}),
        ),
        home: const Root(),
      );
}

/// Loads this phone's key and pairing, shows Pair or Home, and opens requests from notification links.
class Root extends StatefulWidget {
  const Root({super.key});
  @override
  State<Root> createState() => _RootState();
}

class _RootState extends State<Root> {
  Identity? me;
  Map<String, String>? pairing;
  final answered = <String>{};
  StreamSubscription<Uri>? _links;
  final _nav = GlobalKey<NavigatorState>();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final i = await Identity.load();
    final p = await Identity.pairing();
    setState(() { me = i; pairing = p; });
    final links = AppLinks();
    _links = links.uriLinkStream.listen((u) => _open(u.toString()));
    final first = await links.getInitialLink();
    if (first != null) _open(first.toString());
  }

  void _open(String link) {
    final r = ApprovalRequest.fromLink(link);
    if (r == null || me == null || pairing == null || answered.contains(r.id)) return;
    _nav.currentState?.push(CupertinoPageRoute(fullscreenDialog: true, builder: (_) => RequestPage(me: me!, ntfy: Ntfy(pairing!['base']!), request: r, onAnswered: () => answered.add(r.id))));
  }

  @override
  void dispose() {
    _links?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (me == null) return const Backdrop(child: Center(child: SizedBox(width: 160, height: 90, child: MobiusLoop())));
    return Navigator(
      key: _nav,
      onGenerateRoute: (_) => CupertinoPageRoute(
        builder: (_) => AnimatedSwitcher(
          duration: const Duration(milliseconds: 500),
          child: pairing == null
              ? PairPage(key: const ValueKey('pair'), me: me!, onPaired: (p) => setState(() => pairing = p))
              : HomePage(key: const ValueKey('home'), me: me!, pairing: pairing!, answered: answered, onOpen: _open, onUnpaired: () => setState(() => pairing = null)),
        ),
      ),
    );
  }
}

// ---------- pairing ----------
class PairPage extends StatefulWidget {
  const PairPage({super.key, required this.me, required this.onPaired});
  final Identity me;
  final void Function(Map<String, String>) onPaired;
  @override
  State<PairPage> createState() => _PairPageState();
}

class _PairPageState extends State<PairPage> {
  final code = TextEditingController(), server = TextEditingController(text: 'https://ntfy.sh');
  final name = TextEditingController(text: Platform.isIOS ? 'iPhone' : 'Android phone');
  String? fp, status;
  bool busy = false, advanced = false;

  @override
  void initState() {
    super.initState();
    fingerprint(widget.me.pub).then((f) => setState(() => fp = f));
  }

  Future<void> _pair() async {
    FocusScope.of(context).unfocus();
    final c = code.text.trim();
    if (c.replaceAll(RegExp(r'[^A-Za-z0-9]'), '').length != 8) {
      HapticFeedback.heavyImpact();
      return setState(() => status = 'Enter the 8-character code your Mac shows.');
    }
    HapticFeedback.lightImpact();
    setState(() { busy = true; status = null; });
    final base = server.text.trim().replaceAll(RegExp(r'/$'), '');
    final ntfy = Ntfy(base);
    try {
      final topic = await pairingTopic(c);
      await ntfy.publish(topic, jsonEncode({'t': 'hello', 'pub': base64.encode(widget.me.pub), 'name': name.text.trim().isEmpty ? 'Phone' : name.text.trim()}));
      final until = DateTime.now().add(const Duration(minutes: 5));
      while (mounted && DateTime.now().isBefore(until)) {
        for (final m in await ntfy.poll(topic)) {
          try {
            final j = jsonDecode(m.message) as Map<String, dynamic>;
            if (j['t'] == 'paired' && j['topic'] is String) {
              HapticFeedback.heavyImpact();
              await Identity.savePairing(j['topic'] as String, base, 'Mobius');
              widget.onPaired({'topic': j['topic'] as String, 'base': base, 'mac': 'Mobius'});
              return;
            }
          } catch (_) {}
        }
        await Future<void>.delayed(const Duration(seconds: 2));
      }
      setState(() { busy = false; status = 'Your Mac didn\'t confirm in time. Run `mobius pair` again.'; });
    } catch (e) {
      setState(() { busy = false; status = 'Couldn\'t reach $base. Check your connection.'; });
    }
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
        body: Backdrop(
          child: SafeArea(
            child: AnimatedSwitcher(
              duration: const Duration(milliseconds: 450),
              child: busy ? _waiting() : _form(),
            ),
          ),
        ),
      );

  /// While the Mac confirms: the loop animates, the fingerprint is the one thing to check.
  Widget _waiting() => Padding(
        key: const ValueKey('wait'),
        padding: const EdgeInsets.all(28),
        child: Column(children: [
          const Spacer(),
          const SizedBox(width: 240, height: 130, child: MobiusLoop()),
          const SizedBox(height: 30),
          Text('Waiting for your Mac', style: display(24, w: 700)),
          const SizedBox(height: 10),
          Text('Check your Mac shows this fingerprint,\nthen confirm there with Touch ID.', textAlign: TextAlign.center, style: body(15.5)),
          const SizedBox(height: 26),
          Glass(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 18),
            child: Column(children: [
              Text('THIS PHONE\'S KEY', style: body(11.5, w: FontWeight.w700, c: ink3, ls: 1.4)),
              const SizedBox(height: 6),
              Text(fp ?? '', style: display(24, w: 600, c: sign, ls: 1.5)),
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
          Reveal(delay: 120, child: Text('When your AI agent reaches a payment, a booking or a message, it waits for you here. One look, one hold.', style: body(16.5))),
          const SizedBox(height: 28),
          _step(1, 'On your Mac', 'Run  npx -y @anuraghq/mobius pair', 180),
          _step(2, 'Enter the code it shows', 'Eight characters, like K7F2-9QXD', 240),
          _step(3, 'Match the fingerprint', 'Both screens show the same key', 300),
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
          if (fp != null) ...[
            const SizedBox(height: 24),
            Reveal(
              delay: 480,
              child: Glass(
                child: Row(children: [
                  const Icon(CupertinoIcons.lock_shield_fill, color: sign, size: 30),
                  const SizedBox(width: 14),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('This phone\'s key', style: body(13, c: ink3)),
                    Text(fp!, style: display(19, w: 600, c: sign, ls: 1.5)),
                  ])),
                ]),
              ),
            ),
          ],
          const SizedBox(height: 18),
          Text('Also install the free ntfy app. It delivers the notifications; tapping one opens Mobius Approve.', style: body(13, c: ink3), textAlign: TextAlign.center),
        ],
      );
}

// ---------- home ----------
class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.me, required this.pairing, required this.answered, required this.onOpen, required this.onUnpaired, this.demo});
  final Identity me;
  final Map<String, String> pairing;
  final Set<String> answered;
  final void Function(String link) onOpen;
  final VoidCallback onUnpaired;

  /// Sample requests for design previews; no network.
  final List<(ApprovalRequest, String)>? demo;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  List<(ApprovalRequest, String)> pending = [];
  String? fp;
  bool offline = false;
  Timer? _t;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    fingerprint(widget.me.pub).then((f) => setState(() => fp = f));
    if (widget.demo != null) { pending = widget.demo!; return; }
    _refresh();
    _t = Timer.periodic(const Duration(seconds: 3), (_) => _refresh());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed && widget.demo == null) _refresh();
  }

  /// Requests still waiting: from the topic's last 15 minutes, not expired, not answered on this phone.
  Future<void> _refresh() async {
    if (widget.demo != null) return;
    try {
      final msgs = await Ntfy(widget.pairing['base']!).poll(widget.pairing['topic']!, since: '15m');
      final seen = <String>{};
      final out = <(ApprovalRequest, String)>[];
      for (final m in msgs.reversed) {
        final r = ApprovalRequest.fromLink(m.click);
        if (r == null || r.expired || widget.answered.contains(r.id) || !seen.add(r.id)) continue;
        out.add((r, m.click!));
      }
      if (out.length > pending.length) HapticFeedback.mediumImpact();
      if (mounted) setState(() { pending = out; offline = false; });
    } catch (_) {
      if (mounted) setState(() => offline = true);
    }
  }

  @override
  void dispose() {
    _t?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _menu() => showCupertinoModalPopup<void>(
        context: context,
        builder: (c) => CupertinoActionSheet(
          title: Text('Paired · key ${fp ?? ''}'),
          message: const Text('Approvals for your AI agent come to this phone.'),
          actions: [
            CupertinoActionSheetAction(
              isDestructiveAction: true,
              onPressed: () async {
                Navigator.pop(c);
                await Identity.unpair();
                widget.onUnpaired();
              },
              child: const Text('Unpair this phone'),
            ),
          ],
          cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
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
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.transparent,
        body: Backdrop(
          warm: pending.isNotEmpty,
          child: SafeArea(
            bottom: false,
            child: CustomScrollView(
              physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: _refresh),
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
                              Text(offline ? 'Offline' : 'Protected', style: display(26, w: 700, c: offline ? no : ink)),
                              const SizedBox(height: 2),
                              Text(offline ? 'Can\'t reach ${Uri.parse(widget.pairing['base']!).host}' : 'Listening for your agent', style: body(14, c: ink3)),
                            ])),
                            // The agent, riding the loop: alive while Mobius is listening.
                            SizedBox(width: 96, height: 52, child: MobiusLoop(dot: offline ? no : sign, speed: offline ? 0 : 1)),
                          ]),
                          _check('Paired with Mobius', 'Only this phone\'s answers count', 80),
                          _check('Signing key on this phone', fp == null ? '' : 'Key $fp · never leaves the device', 140),
                          _check('${Platform.isIOS ? 'Face ID' : 'Fingerprint'} to approve', 'Nothing is approved without you', 200),
                        ]),
                      ),
                    ),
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
                              for (final (i, (r, link)) in pending.indexed)
                                Reveal(delay: 70 * i, child: Padding(padding: const EdgeInsets.only(bottom: 12), child: RequestTile(r: r, onTap: () { HapticFeedback.selectionClick(); widget.onOpen(link); }))),
                            ]),
                    ),
                  ]),
                ),
              ],
            ),
          ),
        ),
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

// ---------- the decision ----------
class RequestPage extends StatefulWidget {
  const RequestPage({super.key, required this.me, required this.ntfy, required this.request, required this.onAnswered, this.demoDone});
  final Identity me;
  final Ntfy ntfy;
  final ApprovalRequest request;
  final VoidCallback onAnswered;

  /// Design previews: show the result screen directly.
  final bool? demoDone;
  @override
  State<RequestPage> createState() => _RequestPageState();
}

class _RequestPageState extends State<RequestPage> {
  bool busy = false;
  bool? approved; // set once answered
  String? error, fp;
  late final DateTime opened = DateTime.now();

  @override
  void initState() {
    super.initState();
    approved = widget.demoDone;
    fingerprint(widget.me.pub).then((f) => setState(() => fp = f));
  }

  Future<void> _answer(bool approve) async {
    final r = widget.request;
    if (r.expired || busy) return;
    setState(() { busy = true; error = null; });
    try {
      // Approving needs the phone's owner: Face ID / fingerprint (or the passcode). Rejecting never does.
      if (approve) {
        final ok = await LocalAuthentication().authenticate(localizedReason: 'Approve: ${r.summary}', sensitiveTransaction: true);
        if (!ok) { HapticFeedback.heavyImpact(); setState(() { busy = false; error = 'Not confirmed. Nothing was approved.'; }); return; }
      }
      await answer(widget.me, widget.ntfy, r, approve);
      widget.onAnswered();
      approve ? HapticFeedback.heavyImpact() : HapticFeedback.mediumImpact();
      setState(() { busy = false; approved = approve; });
    } catch (e) {
      HapticFeedback.heavyImpact();
      setState(() { busy = false; error = e is PlatformException ? 'Face ID / fingerprint unavailable: ${e.message}' : 'Couldn\'t send the answer. Check your connection.'; });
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
          duration: const Duration(milliseconds: 450),
          switchInCurve: Curves.easeOutCubic,
          child: approved != null ? ResultView(key: const ValueKey('done'), approved: approved!, request: widget.request, fp: fp) : _decide(),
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
          padding: const EdgeInsets.fromLTRB(22, 4, 22, 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              CupertinoButton(padding: EdgeInsets.zero, onPressed: () => Navigator.maybePop(context), child: const Icon(CupertinoIcons.xmark, color: ink2, size: 22)),
              const Spacer(),
              const WaitingPill(),
              const Spacer(),
              const SizedBox(width: 44),
            ]),
            const SizedBox(height: 18),
            Reveal(child: Center(child: CountdownRing(opened: opened, until: r.expires, child: ActionBadge(cls: r.actionClass, summary: r.summary, size: 80, round: true)))),
            const SizedBox(height: 10),
            Center(child: TimeLeft(until: r.expires, builder: (s) => Text(r.expired ? 'Expired' : '$s left', style: body(13.5, w: FontWeight.w600, c: r.expired ? no : ink3)))),
            const SizedBox(height: 16),
            Reveal(delay: 80, child: Text(labelFor(r.actionClass).toUpperCase(), textAlign: TextAlign.center, style: body(12.5, w: FontWeight.w700, c: held, ls: 2))),
            const SizedBox(height: 6),
            if (amt != null) Reveal(delay: 120, child: CountUp(amount: amt, style: display(54, w: 750, ls: -1.5))),
            const SizedBox(height: 6),
            Reveal(delay: 180, child: Text(r.summary, textAlign: TextAlign.center, style: body(amt != null ? 17 : 23, w: FontWeight.w600, c: amt != null ? ink2 : ink, h: 1.3))),
            const SizedBox(height: 22),
            Reveal(
              delay: 240,
              child: Glass(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                child: Column(children: [
                  _info(CupertinoIcons.info_circle, 'Why it stopped', r.reason),
                  Container(height: .5, color: line),
                  if (r.app != null) ...[_info(CupertinoIcons.square_grid_2x2, 'App', r.app!), Container(height: .5, color: line)],
                  _info(CupertinoIcons.device_phone_portrait, 'Device', r.device),
                ]),
              ),
            ),
            const Spacer(),
            if (error != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Shake(child: Text(error!, textAlign: TextAlign.center, style: body(14.5, c: no)))),
            if (r.expired)
              Text('This request expired. Your agent was told no.', textAlign: TextAlign.center, style: body(15.5, c: ink3))
            else ...[
              Reveal(delay: 320, child: HoldToApprove(enabled: !busy, onConfirmed: () => _answer(true), biometric: Platform.isIOS ? 'Face ID' : 'fingerprint')),
              const SizedBox(height: 6),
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

/// After answering: the burst, then a short summary.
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
              const SizedBox(height: 18),
              Reveal(delay: 350, child: approved ? Text('Approved', style: display(36, w: 750)) : Shake(delay: 350, child: Text('Rejected', style: display(36, w: 750)))),
              const SizedBox(height: 10),
              Reveal(delay: 450, child: Text(approved ? 'Your agent continues.' : 'Your agent was told no. Nothing happened.', style: body(16.5))),
              const SizedBox(height: 22),
              Reveal(
                delay: 550,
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
              Reveal(delay: 650, child: PrimaryButton(label: 'Done', onPressed: () => Navigator.maybePop(context), color: approved ? null : no)),
            ]),
          ),
        ),
      );
}
