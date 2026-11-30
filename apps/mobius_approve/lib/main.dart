// Mobius Approve: approve or reject what your AI agent is about to do, with Face ID / fingerprint. Answers are signed
// with a key that never leaves this phone, so nobody else (not even the agent) can approve in your name.
//
// Layout: domain/ (requests, signing; pure Dart) · data/ (ntfy, key storage) · app/ (the controller) · ui/ (screens,
// animation kit). Screens never touch the network or crypto directly.
import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

import 'app/controller.dart';
import 'dart:io';

import 'data/android_listener.dart';
import 'data/notifier.dart';
import 'data/store.dart';
import 'domain/approval.dart';
import 'ui/home_page.dart';
import 'ui/kit.dart';
import 'ui/pair_page.dart';
import 'ui/request_page.dart';

final notifier = Notifier();

void main() {
  SystemChrome.setSystemUIOverlayStyle(SystemUiOverlayStyle.light);
  final auth = LocalAuthentication(); // one instance, created before the first tap
  final c = ApproveController(store: SecureStore(), confirmOwner: (reason) => auth.authenticate(localizedReason: reason, sensitiveTransaction: true),
      onNewRequest: notifier.show);
  runApp(MobiusApprove(c: c));
}

ThemeData theme() => ThemeData(
      brightness: Brightness.dark,
      scaffoldBackgroundColor: deep,
      colorScheme: const ColorScheme.dark(primary: sign, surface: ground, onPrimary: deep, error: no),
      textSelectionTheme: const TextSelectionThemeData(cursorColor: sign),
      pageTransitionsTheme: const PageTransitionsTheme(builders: {TargetPlatform.iOS: CupertinoPageTransitionsBuilder(), TargetPlatform.android: CupertinoPageTransitionsBuilder()}),
    );

class MobiusApprove extends StatefulWidget {
  const MobiusApprove({super.key, required this.c});
  final ApproveController c;
  @override
  State<MobiusApprove> createState() => _MobiusApproveState();
}

class _MobiusApproveState extends State<MobiusApprove> {
  final _nav = GlobalKey<NavigatorState>();
  StreamSubscription<Uri>? _links;

  @override
  void initState() {
    super.initState();
    _start();
  }

  Future<void> _start() async {
    await widget.c.load();
    await notifier.init(_openLink); // a tapped notification opens its request, even if it launched the app
    // Android: keep listening while the app is closed (start once paired, stop when unpaired).
    if (Platform.isAndroid) {
      Future<void> sync() async => widget.c.pairing != null ? AndroidListener.start(widget.c.pairing!) : AndroidListener.stop();
      await sync();
      widget.c.addListener(() { sync(); });
    }
    final links = AppLinks();
    _links = links.uriLinkStream.listen((u) => _openLink(u.toString()));
    final first = await links.getInitialLink();
    if (first != null) _openLink(first.toString());
  }

  /// A notification was tapped: open its request (if it's for us and still open).
  void _openLink(String link) {
    final r = ApprovalRequest.fromLink(link);
    if (r != null && widget.c.pairing != null && !widget.c.answered.contains(r.id)) _open(r);
  }

  void _open(ApprovalRequest r) {
    notifier.clear(r);
    _push(r);
  }

  void _push(ApprovalRequest r) => _nav.currentState?.push(CupertinoPageRoute(fullscreenDialog: true, builder: (_) => RequestPage(c: widget.c, request: r)));

  @override
  void dispose() {
    _links?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Mobius Approve',
        debugShowCheckedModeBanner: false,
        navigatorKey: _nav,
        theme: theme(),
        home: ListenableBuilder(
          listenable: widget.c,
          builder: (_, _) => AnimatedSwitcher(
            duration: const Duration(milliseconds: 500),
            child: !widget.c.ready
                ? const Backdrop(key: ValueKey('boot'), child: Center(child: SizedBox(width: 160, height: 90, child: MobiusLoop())))
                : widget.c.pairing == null
                    ? PairPage(key: const ValueKey('pair'), c: widget.c)
                    : HomePage(key: const ValueKey('home'), c: widget.c, onOpen: _open),
          ),
        ),
      );
}
