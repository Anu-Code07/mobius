// Data: local notifications. Shown when a new request arrives while the app is running (open or recently in the
// background); tapping one opens the request. A closed app can't check for requests on iOS, so the ntfy app (which
// has Apple push) covers that: see HomePage's "Turn on notifications".
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../domain/approval.dart';

class Notifier {
  final _p = FlutterLocalNotificationsPlugin();

  /// Ask permission once and route taps to [onTap] (with the request's link), including a tap that launched the app.
  Future<void> init(void Function(String link) onTap) async {
    await _p.initialize(
      settings: const InitializationSettings(
        iOS: DarwinInitializationSettings(requestAlertPermission: true, requestBadgePermission: true, requestSoundPermission: true),
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      ),
      onDidReceiveNotificationResponse: (r) { if (r.payload != null) onTap(r.payload!); },
    );
    await _p.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()?.requestNotificationsPermission();
    final launch = await _p.getNotificationAppLaunchDetails();
    final payload = launch?.notificationResponse?.payload;
    if ((launch?.didNotificationLaunchApp ?? false) && payload != null) onTap(payload);
  }

  /// For the Android background listener (its own isolate): no permission prompt, taps open the app via the link.
  Future<void> initQuiet() async {
    await _p.initialize(settings: const InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher'), iOS: DarwinInitializationSettings()));
  }

  Future<void> show(ApprovalRequest r) => _p.show(
        id: r.id.hashCode & 0x7fffffff,
        title: 'Your agent is waiting',
        body: r.summary,
        payload: r.link,
        notificationDetails: const NotificationDetails(
          // Time-sensitive: breaks through Focus modes, like a bank's payment confirmation.
          iOS: DarwinNotificationDetails(presentAlert: true, presentSound: true, presentBanner: true, interruptionLevel: InterruptionLevel.timeSensitive),
          android: AndroidNotificationDetails('approvals', 'Approvals', channelDescription: 'Actions your AI agent is waiting for you to approve',
              importance: Importance.max, priority: Priority.high, category: AndroidNotificationCategory.reminder),
        ),
      );

  Future<void> clear(ApprovalRequest r) => _p.cancel(id: r.id.hashCode & 0x7fffffff);
}
