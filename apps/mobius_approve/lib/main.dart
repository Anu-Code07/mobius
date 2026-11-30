// Mobius Approve: approve or reject what your AI agent is about to do, with Face ID / fingerprint. Answers are signed
// with a key that never leaves this phone, so nobody else (not even the agent) can approve in your name.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

import 'protocol.dart';

void main() => runApp(const MobiusApprove());

const _ground = Color(0xFF14132B), _lift = Color(0xFF1F1E3D), _line = Color(0xFF34325A), _ink = Color(0xFFF2F1FA);
const _ink2 = Color(0xFFC6C4DC), _ink3 = Color(0xFF9A98B8), _sign = Color(0xFF4FE0A6), _no = Color(0xFFF2735E), _held = Color(0xFFF5C76A);

class MobiusApprove extends StatelessWidget {
  const MobiusApprove({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Mobius Approve',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          brightness: Brightness.dark,
          scaffoldBackgroundColor: _ground,
          colorScheme: const ColorScheme.dark(primary: _sign, surface: _lift, onPrimary: _ground, error: _no),
          appBarTheme: const AppBarTheme(backgroundColor: _ground, elevation: 0, foregroundColor: _ink),
          inputDecorationTheme: const InputDecorationTheme(filled: true, fillColor: _lift, border: OutlineInputBorder(borderSide: BorderSide(color: _line))),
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
    _nav.currentState?.push(MaterialPageRoute(builder: (_) => RequestPage(me: me!, ntfy: Ntfy(pairing!['base']!), request: r, onAnswered: () => answered.add(r.id))));
  }

  @override
  void dispose() {
    _links?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (me == null) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return Navigator(
      key: _nav,
      onGenerateRoute: (_) => MaterialPageRoute(
        builder: (_) => pairing == null
            ? PairPage(me: me!, onPaired: (p) => setState(() => pairing = p))
            : HomePage(me: me!, pairing: pairing!, answered: answered, onOpen: _open, onUnpaired: () => setState(() => pairing = null)),
      ),
    );
  }
}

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
    final c = code.text.trim();
    if (c.replaceAll(RegExp(r'[^A-Za-z0-9]'), '').length != 8) return setState(() => status = 'Enter the 8-character code from `mobius pair`.');
    setState(() { busy = true; status = 'Waiting for your Mac. Check it shows the same fingerprint, then confirm there.'; });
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
              await Identity.savePairing(j['topic'] as String, base, 'Mobius');
              widget.onPaired({'topic': j['topic'] as String, 'base': base, 'mac': 'Mobius'});
              return;
            }
          } catch (_) {}
        }
        await Future<void>.delayed(const Duration(seconds: 2));
      }
      setState(() { busy = false; status = 'The Mac didn\'t confirm in time. Run `mobius pair` again.'; });
    } catch (e) {
      setState(() { busy = false; status = 'Couldn\'t reach $base. Check the connection. ($e)'; });
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: ListView(padding: const EdgeInsets.all(24), children: [
            const SizedBox(height: 24),
            const Text('Mobius Approve', style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800, color: _ink)),
            const SizedBox(height: 8),
            const Text('Approve what your AI agent is about to do, from anywhere, with Face ID or your fingerprint.', style: TextStyle(color: _ink2, fontSize: 16)),
            const SizedBox(height: 28),
            const Text('On your Mac, run', style: TextStyle(color: _ink3)),
            const SizedBox(height: 6),
            const _Mono('npx -y @anuraghq/mobius pair'),
            const SizedBox(height: 20),
            TextField(controller: code, enabled: !busy, textCapitalization: TextCapitalization.characters, style: const TextStyle(fontSize: 22, letterSpacing: 3, fontFamily: 'Courier'),
                decoration: const InputDecoration(labelText: 'Pairing code', hintText: 'K7F2-9QXD'), inputFormatters: [LengthLimitingTextInputFormatter(9)],
                textInputAction: TextInputAction.go, onSubmitted: (_) => busy ? null : _pair()),
            const SizedBox(height: 12),
            TextField(controller: name, enabled: !busy, decoration: const InputDecoration(labelText: 'Name for this phone')),
            TextButton(onPressed: () => setState(() => advanced = !advanced), child: Text(advanced ? 'Hide server' : 'Own ntfy server?')),
            if (advanced) TextField(controller: server, enabled: !busy, decoration: const InputDecoration(labelText: 'ntfy server')),
            const SizedBox(height: 16),
            FilledButton(onPressed: busy ? null : _pair, style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)), child: Text(busy ? 'Pairing…' : 'Pair')),
            if (fp != null) ...[
              const SizedBox(height: 24),
              const Text('This phone\'s key fingerprint', style: TextStyle(color: _ink3)),
              const SizedBox(height: 4),
              Text(fp!, style: const TextStyle(fontSize: 22, letterSpacing: 2, color: _sign, fontFamily: 'Courier', fontWeight: FontWeight.w700)),
              const Text('Your Mac shows the phone\'s fingerprint while pairing. Pair only if they match.', style: TextStyle(color: _ink3, fontSize: 13)),
            ],
            if (status != null) Padding(padding: const EdgeInsets.only(top: 18), child: Text(status!, style: const TextStyle(color: _ink2))),
            const SizedBox(height: 24),
            const Text('Also install the free "ntfy" app: it delivers the notifications. Tapping one opens Mobius Approve.', style: TextStyle(color: _ink3, fontSize: 13)),
          ]),
        ),
      );
}

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.me, required this.pairing, required this.answered, required this.onOpen, required this.onUnpaired});
  final Identity me;
  final Map<String, String> pairing;
  final Set<String> answered;
  final void Function(String link) onOpen;
  final VoidCallback onUnpaired;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  List<(ApprovalRequest, String)> pending = [];
  String? fp, error;
  Timer? _t;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    fingerprint(widget.me.pub).then((f) => setState(() => fp = f));
    _refresh();
    _t = Timer.periodic(const Duration(seconds: 3), (_) => _refresh());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) _refresh();
  }

  /// Requests still waiting: from the topic's last 15 minutes, not expired, not answered on this phone.
  Future<void> _refresh() async {
    try {
      final msgs = await Ntfy(widget.pairing['base']!).poll(widget.pairing['topic']!, since: '15m');
      final seen = <String>{};
      final out = <(ApprovalRequest, String)>[];
      for (final m in msgs.reversed) {
        final r = ApprovalRequest.fromLink(m.click);
        if (r == null || r.expired || widget.answered.contains(r.id) || !seen.add(r.id)) continue;
        out.add((r, m.click!));
      }
      if (mounted) setState(() { pending = out; error = null; });
    } catch (_) {
      if (mounted) setState(() => error = 'Offline: can\'t reach ${widget.pairing['base']}');
    }
  }

  @override
  void dispose() {
    _t?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  Future<void> _unpair() async {
    final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
      title: const Text('Unpair this phone?'), content: const Text('Approvals will stop coming here. Also run `mobius pair remove` on your Mac.'),
      actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), TextButton(onPressed: () => Navigator.pop(c, true), child: const Text('Unpair'))]));
    if (ok == true) { await Identity.unpair(); widget.onUnpaired(); }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Mobius Approve'), actions: [IconButton(onPressed: _unpair, icon: const Icon(Icons.link_off), tooltip: 'Unpair')]),
        body: RefreshIndicator(
          onRefresh: _refresh,
          child: ListView(padding: const EdgeInsets.all(20), children: [
            Row(children: [
              const Icon(Icons.verified_user, color: _sign, size: 18),
              const SizedBox(width: 8),
              Expanded(child: Text('Paired · key $fp', style: const TextStyle(color: _ink3))),
            ]),
            if (error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(error!, style: const TextStyle(color: _no))),
            const SizedBox(height: 20),
            if (pending.isEmpty) ...[
              const SizedBox(height: 80),
              const Icon(Icons.shield_outlined, size: 56, color: _line),
              const SizedBox(height: 12),
              const Text('Nothing waiting for you.', textAlign: TextAlign.center, style: TextStyle(color: _ink2, fontSize: 17)),
              const Text('When your agent reaches a payment, a booking or a message, it pauses and asks here.', textAlign: TextAlign.center, style: TextStyle(color: _ink3)),
            ],
            for (final (r, link) in pending) _RequestCard(r: r, onTap: () async { widget.onOpen(link); }),
          ]),
        ),
      );
}

class _RequestCard extends StatelessWidget {
  const _RequestCard({required this.r, required this.onTap});
  final ApprovalRequest r;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Card(
        color: _lift,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: _line)),
        child: ListTile(
          contentPadding: const EdgeInsets.all(16),
          onTap: onTap,
          leading: const Icon(Icons.pan_tool_alt_outlined, color: _held),
          title: Text(r.summary, style: const TextStyle(color: _ink, fontWeight: FontWeight.w600)),
          subtitle: Text('${r.app ?? r.device} · ${r.reason}', style: const TextStyle(color: _ink3)),
          trailing: const Icon(Icons.chevron_right, color: _ink3),
        ),
      );
}

class RequestPage extends StatefulWidget {
  const RequestPage({super.key, required this.me, required this.ntfy, required this.request, required this.onAnswered});
  final Identity me;
  final Ntfy ntfy;
  final ApprovalRequest request;
  final VoidCallback onAnswered;
  @override
  State<RequestPage> createState() => _RequestPageState();
}

class _RequestPageState extends State<RequestPage> {
  bool busy = false;
  String? done, error;
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  Future<void> _answer(bool approve) async {
    final r = widget.request;
    if (r.expired) return;
    setState(() { busy = true; error = null; });
    try {
      // Approving needs the phone's owner: Face ID / fingerprint (or the passcode). Rejecting never does.
      if (approve) {
        final ok = await LocalAuthentication().authenticate(localizedReason: 'Approve: ${r.summary}', sensitiveTransaction: true);
        if (!ok) { setState(() { busy = false; error = 'Not confirmed. Nothing was approved.'; }); return; }
      }
      await answer(widget.me, widget.ntfy, r, approve);
      widget.onAnswered();
      setState(() { busy = false; done = approve ? 'Approved. Your agent continues.' : 'Rejected. Your agent was told no.'; });
    } catch (e) {
      setState(() { busy = false; error = e is PlatformException ? 'Face ID / fingerprint unavailable: ${e.message}' : 'Couldn\'t send the answer. Check the connection.'; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.request;
    final left = r.expires.difference(DateTime.now());
    return Scaffold(
      appBar: AppBar(title: const Text('Approve?')),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text((r.actionClass == null || r.actionClass == 'unknown' ? 'ACTION' : r.actionClass!).toUpperCase(), style: const TextStyle(color: _held, letterSpacing: 1.5, fontSize: 13, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            Text(r.summary, style: const TextStyle(color: _ink, fontSize: 24, fontWeight: FontWeight.w700, height: 1.25)),
            const SizedBox(height: 18),
            _Row('Why it stopped', r.reason),
            if (r.app != null) _Row('App', r.app!),
            _Row('Device', r.device),
            _Row('Time left', r.expired ? 'expired' : '${left.inMinutes}:${(left.inSeconds % 60).toString().padLeft(2, '0')}'),
            const Spacer(),
            if (done != null)
              Text(done!, textAlign: TextAlign.center, style: const TextStyle(color: _sign, fontSize: 18, fontWeight: FontWeight.w600))
            else if (r.expired)
              const Text('This request expired. Your agent was told no.', textAlign: TextAlign.center, style: TextStyle(color: _ink3))
            else ...[
              if (error != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(error!, textAlign: TextAlign.center, style: const TextStyle(color: _no))),
              FilledButton.icon(onPressed: busy ? null : () => _answer(true), icon: const Icon(Icons.fingerprint), label: const Text('Approve'),
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(56), textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700))),
              const SizedBox(height: 12),
              OutlinedButton(onPressed: busy ? null : () => _answer(false), style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(52), foregroundColor: _no, side: const BorderSide(color: _no)), child: const Text('Reject')),
            ],
            const SizedBox(height: 8),
            const Text('Your answer is signed with a key only this phone holds.', textAlign: TextAlign.center, style: TextStyle(color: _ink3, fontSize: 12)),
          ]),
        ),
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row(this.k, this.v);
  final String k, v;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 120, child: Text(k, style: const TextStyle(color: _ink3))),
          Expanded(child: Text(v, style: const TextStyle(color: _ink2))),
        ]),
      );
}

class _Mono extends StatelessWidget {
  const _Mono(this.t);
  final String t;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: _lift, border: Border.all(color: _line), borderRadius: BorderRadius.circular(10)),
        child: SelectableText(t, style: const TextStyle(fontFamily: 'Courier', color: _ink)),
      );
}
