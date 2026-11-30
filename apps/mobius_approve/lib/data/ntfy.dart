// Data: the ntfy transport (publish, poll). Polling, not streaming: proxies often buffer streams.
import 'dart:convert';

import 'package:http/http.dart' as http;

class Ntfy {
  Ntfy(this.base, [http.Client? client]) : _c = client ?? http.Client();
  final String base;
  final http.Client _c;

  Future<void> publish(String topic, String message) async {
    final r = await _c.post(Uri.parse('$base/$topic'), body: message);
    if (r.statusCode >= 300) throw Exception('ntfy ${r.statusCode}');
  }

  /// Every cached message on a topic: (message text, click link).
  Future<List<({String message, String? click})>> poll(String topic, {String since = 'all'}) async {
    final r = await _c.get(Uri.parse('$base/$topic/json?poll=1&since=$since'));
    if (r.statusCode >= 300) throw Exception('ntfy ${r.statusCode}');
    final out = <({String message, String? click})>[];
    for (final line in const LineSplitter().convert(utf8.decode(r.bodyBytes))) {
      try {
        final j = jsonDecode(line) as Map<String, dynamic>;
        if (j['event'] == 'message') out.add((message: j['message'] as String? ?? '', click: j['click'] as String?));
      } catch (_) {}
    }
    return out;
  }
}
