// Data (Android only): a foreground service that keeps listening for requests while the app is closed and raises a
// notification for each new one. Android's standard way to stay connected; it shows a quiet "listening" notification.
// (iOS doesn't allow this; there the ntfy app delivers closed-app notifications.)
import 'dart:convert';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';

import '../domain/approval.dart';
import 'notifier.dart';
import 'ntfy.dart';

@pragma('vm:entry-point')
void androidListenerEntry() => FlutterForegroundTask.setTaskHandler(_Listener());

class _Listener extends TaskHandler {
  final _notifier = Notifier();
  final _seen = <String>{};
  Ntfy? _ntfy;
  String? _topic;

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    _topic = await FlutterForegroundTask.getData<String>(key: 'topic');
    final base = await FlutterForegroundTask.getData<String>(key: 'base');
    if (base != null) _ntfy = Ntfy(base);
    final seen = await FlutterForegroundTask.getData<String>(key: 'seen');
    if (seen != null) _seen.addAll((jsonDecode(seen) as List).cast<String>());
    await _notifier.initQuiet();
  }

  @override
  void onRepeatEvent(DateTime timestamp) => _check();

  Future<void> _check() async {
    final n = _ntfy, t = _topic;
    if (n == null || t == null) return;
    try {
      var changed = false;
      for (final m in await n.poll(t, since: '15m')) {
        final r = ApprovalRequest.fromLink(m.click);
        if (r == null || r.expired || !_seen.add(r.id)) continue;
        changed = true;
        // Already answered (from the app)? Then don't ring.
        if ((await n.poll(r.reply)).isNotEmpty) continue;
        await _notifier.show(r);
      }
      if (changed) await FlutterForegroundTask.saveData(key: 'seen', value: jsonEncode(_seen.toList().reversed.take(200).toList()));
    } catch (_) {/* offline: try again next tick */}
  }

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {}
}

class AndroidListener {
  static Future<void> start(Pairing p) async {
    await FlutterForegroundTask.saveData(key: 'topic', value: p.topic);
    await FlutterForegroundTask.saveData(key: 'base', value: p.base);
    FlutterForegroundTask.init(
      androidNotificationOptions: AndroidNotificationOptions(channelId: 'listening', channelName: 'Listening for your agent', channelDescription: 'Keeps Mobius Approve ready for approval requests'),
      iosNotificationOptions: const IOSNotificationOptions(showNotification: false),
      foregroundTaskOptions: ForegroundTaskOptions(eventAction: ForegroundTaskEventAction.repeat(4000), autoRunOnBoot: true, allowWakeLock: true, allowWifiLock: true),
    );
    if (await FlutterForegroundTask.isRunningService) return;
    await FlutterForegroundTask.startService(notificationTitle: 'Mobius Approve is listening', notificationText: 'You\'ll be notified when your agent needs you', callback: androidListenerEntry);
  }

  static Future<void> stop() => FlutterForegroundTask.stopService();
}
