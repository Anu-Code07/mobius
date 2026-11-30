// Look and motion for Mobius Approve: palette, type, frosted glass, the living Möbius loop, and the animations.
import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

// ---------- palette (site + icon) ----------
const deep = Color(0xFF0B0920), ground = Color(0xFF16123C), glass = Color(0x14FFFFFF), line = Color(0x24FFFFFF);
const ink = Color(0xFFF5F3FF), ink2 = Color(0xFFCBC7EA), ink3 = Color(0xFF8F8ABA);
const sign = Color(0xFF34D399), signDeep = Color(0xFF0FA97A), violet = Color(0xFF8B5CF6), indigo = Color(0xFF4338CA), no = Color(0xFFFF6B5B), held = Color(0xFFF7C66B);

/// Headlines: Unbounded (the website's display face). Body: the system font (San Francisco on iPhone).
TextStyle display(double size, {double w = 700, Color c = ink, double h = 1.08, double ls = -0.6}) =>
    TextStyle(fontFamily: 'Unbounded', fontSize: size, fontVariations: [FontVariation('wght', w)], color: c, height: h, letterSpacing: ls);
TextStyle body(double size, {FontWeight w = FontWeight.w400, Color c = ink2, double h = 1.38, double ls = -0.1}) =>
    TextStyle(fontSize: size, fontWeight: w, color: c, height: h, letterSpacing: ls);

const _labels = {'payment': 'Payment', 'booking': 'Booking', 'send': 'Message', 'delete': 'Delete', 'account': 'Account change', 'secret': 'Secret', 'install': 'Install', 'permission': 'Permission'};
String labelFor(String? c) => _labels[c] ?? 'Action';

/// An amount found in the wording: "₹128" in 'tap "Pay ₹128 using PhonePe UPI"'.
class Amount {
  Amount(this.symbol, this.value, this.text);
  final String symbol, text;
  final double value;
}

Amount? amountIn(String s) {
  final m = RegExp(r'(₹|Rs\.?|INR|\$|€|£)\s?([\d,]+(?:\.\d+)?)').firstMatch(s);
  if (m == null) return null;
  final sym = {'Rs': '₹', 'Rs.': '₹', 'INR': '₹'}[m.group(1)] ?? m.group(1)!;
  final v = double.tryParse(m.group(2)!.replaceAll(',', ''));
  return v == null ? null : Amount(sym, v, '$sym${groupDigits(v, sym)}');
}

/// 1,23,456 for rupees (Indian grouping), 123,456 otherwise.
String groupDigits(double v, String sym) {
  final whole = v.truncate().toString();
  final frac = v == v.truncateToDouble() ? '' : (v - v.truncate()).toStringAsFixed(2).substring(1);
  if (whole.length <= 3) return whole + frac;
  if (sym == '₹') {
    final last = whole.substring(whole.length - 3);
    var rest = whole.substring(0, whole.length - 3);
    final parts = <String>[];
    while (rest.length > 2) { parts.insert(0, rest.substring(rest.length - 2)); rest = rest.substring(0, rest.length - 2); }
    if (rest.isNotEmpty) parts.insert(0, rest);
    return '${parts.join(',')},$last$frac';
  }
  return whole.replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+$)'), (m) => '${m[1]},') + frac;
}

// ---------- surfaces ----------

/// Deep indigo with slowly drifting aurora glows. `warm` shifts the glow to amber (something is waiting); `tint` to a
/// result colour.
class Backdrop extends StatefulWidget {
  const Backdrop({super.key, required this.child, this.warm = false, this.tint});
  final Widget child;
  final bool warm;
  final Color? tint;
  @override
  State<Backdrop> createState() => _BackdropState();
}

class _BackdropState extends State<Backdrop> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(seconds: 18))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.tint ?? (widget.warm ? held : violet);
    return DecoratedBox(
      decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [ground, deep])),
      child: Stack(fit: StackFit.expand, children: [
        AnimatedBuilder(
          animation: _c,
          builder: (_, _) {
            final t = _c.value * 2 * math.pi;
            return Stack(children: [
              _orb(Alignment(0.9 + .25 * math.sin(t), -1.05 + .12 * math.cos(t)), a.withValues(alpha: .5), 480),
              _orb(Alignment(-1.0 + .2 * math.cos(t * .7), 1.0 + .1 * math.sin(t * .7)), indigo.withValues(alpha: .45), 440),
              _orb(Alignment(-.6 + .3 * math.sin(t * .5 + 1), -.2 + .2 * math.cos(t * .5)), violet.withValues(alpha: .14), 360),
            ]);
          },
        ),
        widget.child,
      ]),
    );
  }

  Widget _orb(Alignment al, Color c, double size) => Align(
        alignment: al,
        child: IgnorePointer(child: AnimatedContainer(duration: const Duration(milliseconds: 900), width: size, height: size, decoration: BoxDecoration(shape: BoxShape.circle, gradient: RadialGradient(colors: [c, c.withValues(alpha: 0)])))),
      );
}

/// Frosted card: blurs what's behind it, like iOS materials.
class Glass extends StatefulWidget {
  const Glass({super.key, required this.child, this.padding = const EdgeInsets.all(18), this.border = line, this.onTap});
  final Widget child;
  final EdgeInsets padding;
  final Color border;
  final VoidCallback? onTap;
  @override
  State<Glass> createState() => _GlassState();
}

class _GlassState extends State<Glass> {
  bool down = false;
  @override
  Widget build(BuildContext context) => GestureDetector(
        onTapDown: widget.onTap == null ? null : (_) => setState(() => down = true),
        onTapUp: widget.onTap == null ? null : (_) { setState(() => down = false); widget.onTap!(); },
        onTapCancel: () => setState(() => down = false),
        child: AnimatedScale(
          scale: down ? .97 : 1,
          duration: const Duration(milliseconds: 140),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(24),
            child: BackdropFilter(
              filter: ui.ImageFilter.blur(sigmaX: 22, sigmaY: 22),
              child: Container(
                padding: widget.padding,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(24),
                  border: Border.all(color: widget.border, width: .8),
                  gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Colors.white.withValues(alpha: .10), Colors.white.withValues(alpha: .04)]),
                ),
                child: widget.child,
              ),
            ),
          ),
        ),
      );
}

class Logo extends StatelessWidget {
  const Logo({super.key, this.size = 40});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(borderRadius: BorderRadius.circular(size * .24), boxShadow: [BoxShadow(color: violet.withValues(alpha: .45), blurRadius: size * .5, offset: Offset(0, size * .12))]),
        child: ClipRRect(borderRadius: BorderRadius.circular(size * .24), child: Image.asset('assets/logo.png', width: size, height: size)),
      );
}

/// Big call to action with a press-in feel and a light sheen.
class PrimaryButton extends StatefulWidget {
  const PrimaryButton({super.key, required this.label, required this.onPressed, this.icon, this.color});
  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final Color? color;
  @override
  State<PrimaryButton> createState() => _PrimaryButtonState();
}

class _PrimaryButtonState extends State<PrimaryButton> {
  bool down = false;
  @override
  Widget build(BuildContext context) {
    final c = widget.color ?? sign;
    return GestureDetector(
      onTapDown: widget.onPressed == null ? null : (_) => setState(() => down = true),
      onTapUp: widget.onPressed == null ? null : (_) { setState(() => down = false); HapticFeedback.lightImpact(); widget.onPressed!(); },
      onTapCancel: () => setState(() => down = false),
      child: AnimatedScale(
        scale: down ? .97 : 1,
        duration: const Duration(milliseconds: 120),
        child: AnimatedOpacity(
          opacity: widget.onPressed == null ? .5 : 1,
          duration: const Duration(milliseconds: 200),
          child: Container(
            height: 58,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(18),
              gradient: LinearGradient(colors: [Color.lerp(c, Colors.white, .12)!, widget.color == null ? signDeep : Color.lerp(c, Colors.black, .2)!]),
              boxShadow: [BoxShadow(color: c.withValues(alpha: down ? .2 : .4), blurRadius: down ? 12 : 26, offset: const Offset(0, 10))],
            ),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              if (widget.icon != null) ...[Icon(widget.icon, color: deep, size: 21), const SizedBox(width: 8)],
              Text(widget.label, style: body(17.5, w: FontWeight.w700, c: deep)),
            ]),
          ),
        ),
      ),
    );
  }
}

// ---------- motion ----------

/// Fades and rises into place after `delay` ms.
class Reveal extends StatefulWidget {
  const Reveal({super.key, required this.child, this.delay = 0});
  final Widget child;
  final int delay;
  @override
  State<Reveal> createState() => _RevealState();
}

class _RevealState extends State<Reveal> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 620));
  Timer? _t;
  @override
  void initState() {
    super.initState();
    _t = Timer(Duration(milliseconds: widget.delay), () { if (mounted) _c.forward(); });
  }

  @override
  void dispose() {
    _t?.cancel();
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final a = CurvedAnimation(parent: _c, curve: Curves.easeOutCubic);
    return AnimatedBuilder(
      animation: a,
      builder: (_, child) => Opacity(opacity: a.value, child: Transform.translate(offset: Offset(0, 18 * (1 - a.value)), child: Transform.scale(scale: .97 + .03 * a.value, child: child))),
      child: widget.child,
    );
  }
}

/// A short horizontal shake (errors, "Rejected").
class Shake extends StatefulWidget {
  const Shake({super.key, required this.child, this.delay = 0});
  final Widget child;
  final int delay;
  @override
  State<Shake> createState() => _ShakeState();
}

class _ShakeState extends State<Shake> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 520));
  @override
  void initState() {
    super.initState();
    Future<void>.delayed(Duration(milliseconds: widget.delay), () { if (mounted) _c.forward(); });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, child) => Transform.translate(offset: Offset(math.sin(_c.value * math.pi * 6) * 10 * (1 - _c.value), 0), child: child),
        child: widget.child,
      );
}

/// The Möbius loop, alive: a ribbon that pinches at its crossing, a light sweeping along it, and the agent (a dot with
/// a comet tail) riding the loop. `speed` 0 freezes it.
class MobiusLoop extends StatefulWidget {
  const MobiusLoop({super.key, this.dot = sign, this.speed = 1});
  final Color dot;
  final double speed;
  @override
  State<MobiusLoop> createState() => _MobiusLoopState();
}

class _MobiusLoopState extends State<MobiusLoop> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 3600))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(
        child: AnimatedBuilder(animation: _c, builder: (_, _) => CustomPaint(painter: _LoopPainter(widget.speed == 0 ? .12 : _c.value, widget.dot), size: Size.infinite)),
      );
}

class _LoopPainter extends CustomPainter {
  _LoopPainter(this.t, this.dot);
  final double t;
  final Color dot;

  Offset _at(double u, Size s) {
    final a = s.width * .44, th = u * 2 * math.pi, d = 1 + math.pow(math.sin(th), 2);
    return Offset(s.width / 2 + a * math.cos(th) / d, s.height / 2 + a * math.sin(th) * math.cos(th) / d * 1.15);
  }

  @override
  void paint(Canvas c, Size s) {
    const n = 240;
    final base = s.width * .075;
    // Glow pass, then the ribbon: thick on the lobes, pinched at the crossing (the twist), a light sweeping along it.
    for (final glow in [true, false]) {
      for (var i = 0; i < n; i++) {
        final u0 = i / n, u1 = (i + 1) / n;
        final w = base * (.32 + .68 * (math.cos(u0 * 2 * math.pi)).abs());
        final sweep = (1 + math.cos(2 * math.pi * (u0 - t))) / 2; // 1 where the light is
        final col = Color.lerp(const Color(0xFFB9A8FF), Colors.white, sweep)!;
        c.drawLine(_at(u0, s), _at(u1, s), Paint()
          ..color = glow ? violet.withValues(alpha: .35 + .3 * sweep) : col
          ..strokeWidth = glow ? w * 1.9 : w
          ..strokeCap = StrokeCap.round
          ..maskFilter = glow ? const MaskFilter.blur(BlurStyle.normal, 8) : null);
      }
    }
    // The agent: a dot with a fading comet tail.
    for (var k = 18; k >= 0; k--) {
      final p = _at(t - k * .006, s);
      final f = 1 - k / 19;
      c.drawCircle(p, base * .55 * f + 1, Paint()..color = dot.withValues(alpha: .55 * f * f));
    }
    final p = _at(t, s);
    c.drawCircle(p, base * 1.3, Paint()..color = dot.withValues(alpha: .45)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 10));
    c.drawCircle(p, base * .62, Paint()..color = dot);
    c.drawCircle(p, base * .25, Paint()..color = Colors.white.withValues(alpha: .9));
  }

  @override
  bool shouldRepaint(_LoopPainter o) => o.t != t || o.dot != dot;
}

/// "Your agent is waiting" with a breathing amber dot.
class WaitingPill extends StatefulWidget {
  const WaitingPill({super.key});
  @override
  State<WaitingPill> createState() => _WaitingPillState();
}

class _WaitingPillState extends State<WaitingPill> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400))..repeat(reverse: true);
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
        decoration: BoxDecoration(color: held.withValues(alpha: .13), borderRadius: BorderRadius.circular(99), border: Border.all(color: held.withValues(alpha: .4))),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          AnimatedBuilder(animation: _c, builder: (_, _) => Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, color: held, boxShadow: [BoxShadow(color: held.withValues(alpha: .9), blurRadius: 4 + 8 * _c.value)]))),
          const SizedBox(width: 8),
          Text('Your agent is waiting', style: body(13, w: FontWeight.w600, c: held)),
        ]),
      );
}

/// The action's symbol in a tinted tile (₹ for rupee payments).
class ActionBadge extends StatelessWidget {
  const ActionBadge({super.key, required this.cls, required this.summary, this.size = 48, this.round = false});
  final String? cls;
  final String summary;
  final double size;
  final bool round;
  static const _icons = {
    'payment': CupertinoIcons.creditcard_fill, 'booking': CupertinoIcons.calendar_badge_plus, 'send': CupertinoIcons.paperplane_fill, 'delete': CupertinoIcons.trash_fill,
    'account': CupertinoIcons.person_crop_circle_fill, 'secret': CupertinoIcons.lock_fill, 'install': CupertinoIcons.arrow_down_circle_fill, 'permission': CupertinoIcons.shield_lefthalf_fill,
  };
  @override
  Widget build(BuildContext context) {
    final a = amountIn(summary);
    final glyph = a != null && (cls == 'payment' || cls == 'booking') ? Text(a.symbol, style: display(size * .46, w: 700, c: held)) : Icon(_icons[cls] ?? CupertinoIcons.hand_raised_fill, color: held, size: size * .46);
    return Container(
      width: size, height: size, alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: round ? BoxShape.circle : BoxShape.rectangle,
        borderRadius: round ? null : BorderRadius.circular(size * .31),
        gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [held.withValues(alpha: .28), held.withValues(alpha: .07)]),
      ),
      child: glyph,
    );
  }
}

/// "3:42" left until `until`, ticking.
class TimeLeft extends StatefulWidget {
  const TimeLeft({super.key, required this.until, required this.builder});
  final DateTime until;
  final Widget Function(String) builder;
  @override
  State<TimeLeft> createState() => _TimeLeftState();
}

class _TimeLeftState extends State<TimeLeft> {
  Timer? _t;
  @override
  void initState() {
    super.initState();
    _t = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.until.difference(DateTime.now());
    final s = d.isNegative ? '0:00' : '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';
    return widget.builder(s);
  }
}

/// A ring that drains smoothly until the request expires; turns red in the last 15 s.
class CountdownRing extends StatefulWidget {
  const CountdownRing({super.key, required this.opened, required this.until, required this.child, this.size = 118});
  final DateTime opened, until;
  final double size;
  final Widget child;
  @override
  State<CountdownRing> createState() => _CountdownRingState();
}

class _CountdownRingState extends State<CountdownRing> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(seconds: 1))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
        width: widget.size, height: widget.size,
        child: AnimatedBuilder(
          animation: _c,
          builder: (_, child) {
            final total = widget.until.difference(widget.opened).inMilliseconds.clamp(1, 1 << 31);
            final left = widget.until.difference(DateTime.now()).inMilliseconds;
            return CustomPaint(painter: _RingPainter((left / total).clamp(0.0, 1.0), left < 15000 ? no : held), child: child);
          },
          child: Center(child: widget.child),
        ),
      );
}

class _RingPainter extends CustomPainter {
  _RingPainter(this.frac, this.color);
  final double frac;
  final Color color;
  @override
  void paint(Canvas c, Size s) {
    final r = (Offset.zero & s).deflate(5);
    c.drawArc(r, 0, 2 * math.pi, false, Paint()..style = PaintingStyle.stroke..strokeWidth = 5..color = line);
    final sweep = 2 * math.pi * frac;
    final paint = Paint()
      ..style = PaintingStyle.stroke..strokeWidth = 5..strokeCap = StrokeCap.round
      ..shader = SweepGradient(startAngle: -math.pi / 2, endAngle: -math.pi / 2 + math.max(sweep, .01), colors: [color.withValues(alpha: .35), color], transform: const GradientRotation(-math.pi / 2)).createShader(r);
    c.drawArc(r, -math.pi / 2, sweep, false, Paint()..style = PaintingStyle.stroke..strokeWidth = 12..color = color.withValues(alpha: .18)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6));
    c.drawArc(r, -math.pi / 2, sweep, false, paint);
    // A bright head at the end of the arc.
    final a = -math.pi / 2 + sweep;
    final head = r.center + Offset(math.cos(a), math.sin(a)) * (r.width / 2);
    c.drawCircle(head, 4.5, Paint()..color = Colors.white);
  }

  @override
  bool shouldRepaint(_RingPainter o) => o.frac != frac || o.color != color;
}

/// The amount counts up from 0 (₹0 → ₹128), slowing as it lands.
class CountUp extends StatelessWidget {
  const CountUp({super.key, required this.amount, required this.style});
  final Amount amount;
  final TextStyle style;
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: amount.value),
        duration: const Duration(milliseconds: 1100),
        curve: Curves.easeOutExpo,
        builder: (_, v, _) => Text('${amount.symbol}${groupDigits(amount.value == amount.value.truncateToDouble() ? v.roundToDouble() : v, amount.symbol)}',
            textAlign: TextAlign.center, style: style.copyWith(fontFeatures: const [FontFeature.tabularFigures()])),
      );
}

/// Approve with a tap on the fingerprint: Face ID / the fingerprint sensor is asked at once, while a fast scan sweeps
/// up the ridges and lights them. While the phone confirms, the ridges pulse; if it fails they drain back with a shake.
class FingerprintApprove extends StatefulWidget {
  const FingerprintApprove({super.key, required this.onTap, required this.busy, required this.biometric, this.failed = 0});
  final VoidCallback onTap;
  final bool busy;
  final String biometric;

  /// Bumped by the parent on every failed attempt (drains the ridges and shakes).
  final int failed;
  @override
  State<FingerprintApprove> createState() => _FingerprintApproveState();
}

class _FingerprintApproveState extends State<FingerprintApprove> with TickerProviderStateMixin {
  late final AnimationController _scan = AnimationController(vsync: this, duration: const Duration(milliseconds: 420), reverseDuration: const Duration(milliseconds: 380));
  late final AnimationController _idle = AnimationController(vsync: this, duration: const Duration(milliseconds: 2200))..repeat(reverse: true);
  late final AnimationController _shake = AnimationController(vsync: this, duration: const Duration(milliseconds: 420));

  @override
  void didUpdateWidget(FingerprintApprove old) {
    super.didUpdateWidget(old);
    if (widget.failed != old.failed) { _scan.reverse(); _shake.forward(from: 0); }
  }

  @override
  void dispose() {
    _scan.dispose();
    _idle.dispose();
    _shake.dispose();
    super.dispose();
  }

  void _tap() {
    if (widget.busy) return;
    widget.onTap(); // ask for Face ID first: the system prompt is what the user waits for
    HapticFeedback.mediumImpact();
    _scan.forward(from: 0); // the scan plays underneath it
  }

  // Fires on touch-down (not on lift), so Face ID appears the moment a finger lands.
  @override
  Widget build(BuildContext context) => Listener(
        onPointerDown: (_) => _tap(),
        behavior: HitTestBehavior.opaque,
        child: AnimatedBuilder(
          animation: Listenable.merge([_scan, _idle, _shake]),
          builder: (_, _) {
            final v = Curves.easeOutCubic.transform(_scan.value);
            final dx = math.sin(_shake.value * math.pi * 6) * 9 * (1 - _shake.value);
            final label = widget.busy ? 'Confirming…' : 'Approve with ${widget.biometric}';
            return Transform.translate(
              offset: Offset(dx, 0),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                SizedBox(width: 132, height: 132, child: CustomPaint(painter: _PrintPainter(v, _idle.value, widget.busy))),
                const SizedBox(height: 12),
                AnimatedDefaultTextStyle(
                  duration: const Duration(milliseconds: 200),
                  style: body(17, w: FontWeight.w700, c: v > 0 ? sign : ink),
                  child: Text(label),
                ),
                const SizedBox(height: 2),
                Text(widget.busy ? '' : 'Tap the fingerprint', style: body(13, c: ink3)),
              ]),
            );
          },
        ),
      );
}

class _PrintPainter extends CustomPainter {
  _PrintPainter(this.v, this.breath, this.busy);
  final double v, breath;
  final bool busy;

  /// Fingerprint ridges: nested open loops around a core, gaps where real ridges break, plus a few lower strokes.
  static final List<Path> _ridges = () {
    final out = <Path>[];
    const cx = 66.0, cy = 70.0;
    for (var i = 0; i < 10; i++) {
      final rx = 6.0 + i * 5.2, ry = 8.0 + i * 5.9;
      final a0 = (205 - i * 5 + (i % 3) * 8) * math.pi / 180, a1 = (515 - i * 4 - (i % 2) * 16) * math.pi / 180;
      final p = Path();
      for (var k = 0; k <= 48; k++) {
        final a = a0 + (a1 - a0) * k / 48;
        final pt = Offset(cx + rx * math.cos(a), cy - 5 + ry * math.sin(a));
        k == 0 ? p.moveTo(pt.dx, pt.dy) : p.lineTo(pt.dx, pt.dy);
      }
      out.add(p);
    }
    out.add(Path()..moveTo(40, 126)..quadraticBezierTo(49, 112, 46, 94));
    out.add(Path()..moveTo(92, 126)..quadraticBezierTo(84, 112, 88, 96));
    return out;
  }();

  @override
  void paint(Canvas c, Size s) {
    final k = s.width / 132;
    c.scale(k);
    const box = Rect.fromLTWH(0, 0, 132, 132);
    // Glow behind, breathing when idle, strong once scanned.
    c.drawCircle(const Offset(66, 66), 58, Paint()..color = (v > 0 ? sign : violet).withValues(alpha: .10 + .08 * breath + .22 * v)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 24));
    // Scanner brackets close in as it scans.
    final inset = 8 - 5 * v;
    final bc = Color.lerp(ink3, sign, v)!;
    final bp = Paint()..style = PaintingStyle.stroke..strokeWidth = 3..strokeCap = StrokeCap.round..color = bc;
    for (final (x, y, sx, sy) in [(inset, inset, 1.0, 1.0), (132 - inset, inset, -1.0, 1.0), (inset, 132 - inset, 1.0, -1.0), (132 - inset, 132 - inset, -1.0, -1.0)]) {
      c.drawPath(Path()..moveTo(x, y + 14 * sy)..lineTo(x, y)..lineTo(x + 14 * sx, y), bp);
    }
    // Dim ridges.
    final dim = Paint()..style = PaintingStyle.stroke..strokeWidth = 3.2..strokeCap = StrokeCap.round..color = const Color(0xFFB9A8FF).withValues(alpha: .45 + .2 * breath * (1 - v));
    for (final r in _ridges) { c.drawPath(r, dim); }
    if (v <= 0) return;
    // Lit ridges below the scan line (bottom to top), pulsing while the phone confirms.
    final y = 132 - 132 * v;
    final pulse = busy && v >= 1 ? .75 + .25 * breath : 1.0;
    c.save();
    c.clipRect(Rect.fromLTWH(0, y, 132, 132));
    final shader = const LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [sign, Color(0xFF5EEAD4)]).createShader(box);
    final glow = Paint()..style = PaintingStyle.stroke..strokeWidth = 7..strokeCap = StrokeCap.round..shader = shader..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5)..color = Colors.white.withValues(alpha: .6 * pulse);
    final lit = Paint()..style = PaintingStyle.stroke..strokeWidth = 3.4..strokeCap = StrokeCap.round..shader = shader;
    for (final r in _ridges) { c.drawPath(r, glow); c.drawPath(r, lit); }
    c.restore();
    // The scan line itself, while sweeping.
    if (v < 1) {
      c.drawRect(Rect.fromLTWH(10, y - 6, 112, 12), Paint()..color = sign.withValues(alpha: .35)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6));
      c.drawRRect(RRect.fromRectAndRadius(Rect.fromLTWH(10, y - 1.5, 112, 3), const Radius.circular(2)), Paint()..color = const Color(0xFFD1FAE5));
    }
  }

  @override
  bool shouldRepaint(_PrintPainter o) => o.v != v || o.breath != breath || o.busy != busy;
}

/// The result moment: the disc pops in, rings ripple out, sparks fly, and the check (or cross) draws itself.
class ResultBurst extends StatefulWidget {
  const ResultBurst({super.key, required this.approved});
  final bool approved;
  @override
  State<ResultBurst> createState() => _ResultBurstState();
}

class _ResultBurstState extends State<ResultBurst> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 850))..forward();
  final _seed = math.Random().nextInt(1 << 20);
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
        width: 300, height: 260,
        child: AnimatedBuilder(animation: _c, builder: (_, _) => CustomPaint(painter: _BurstPainter(_c.value, widget.approved, _seed))),
      );
}

class _BurstPainter extends CustomPainter {
  _BurstPainter(this.t, this.ok, this.seed);
  final double t;
  final bool ok;
  final int seed;

  double _iv(double a, double b, [Curve c = Curves.linear]) => c.transform(((t - a) / (b - a)).clamp(0.0, 1.0));

  @override
  void paint(Canvas c, Size s) {
    final o = s.center(Offset.zero);
    final col = ok ? sign : no, col2 = ok ? signDeep : const Color(0xFFD9412F);
    // Ripples.
    for (var k = 0; k < 2; k++) {
      final p = _iv(.18 + k * .14, .8 + k * .2, Curves.easeOutCubic);
      if (p <= 0 || p >= 1) continue;
      c.drawCircle(o, 64 + 90 * p, Paint()..style = PaintingStyle.stroke..strokeWidth = 2.5 * (1 - p)..color = col.withValues(alpha: .7 * (1 - p)));
    }
    // Sparks: a burst of streaks in brand colours, slowing as they fly out.
    final rnd = math.Random(seed);
    final sp = _iv(.2, 1, Curves.easeOutQuart);
    if (sp > 0 && sp < 1) {
      for (var i = 0; i < 16; i++) {
        final ang = i / 16 * 2 * math.pi + rnd.nextDouble() * .3;
        final dist = 70 + (60 + rnd.nextDouble() * 70) * sp;
        final len = 10 * (1 - sp) + 2;
        final dir = Offset(math.cos(ang), math.sin(ang));
        final p = o + dir * dist + Offset(0, 18 * sp * sp); // a touch of gravity
        final sc = [col, Colors.white, violet, held][i % (ok ? 3 : 2)];
        c.drawLine(p, p + dir * len, Paint()..color = sc.withValues(alpha: 1 - sp)..strokeWidth = 3..strokeCap = StrokeCap.round);
      }
    }
    // The disc: pops in with overshoot, glowing.
    final pop = _iv(0, .5, Curves.easeOutBack);
    final r = 64 * pop;
    if (r > 0) {
      c.drawCircle(o, r * 1.5, Paint()..color = col.withValues(alpha: .35)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 28));
      c.drawCircle(o, r, Paint()..shader = LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color.lerp(col, Colors.white, .15)!, col2]).createShader(Rect.fromCircle(center: o, radius: r)));
    }
    // The mark draws itself.
    final draw = _iv(.28, .62, Curves.easeOutCubic);
    if (draw > 0) {
      final path = Path();
      if (ok) {
        path..moveTo(o.dx - 28, o.dy + 2)..lineTo(o.dx - 8, o.dy + 22)..lineTo(o.dx + 30, o.dy - 20);
      } else {
        path..moveTo(o.dx - 22, o.dy - 22)..lineTo(o.dx + 22, o.dy + 22)..moveTo(o.dx + 22, o.dy - 22)..lineTo(o.dx - 22, o.dy + 22);
      }
      final out = Path();
      final metrics = path.computeMetrics().toList();
      final total = metrics.fold<double>(0, (a, m) => a + m.length);
      var budget = total * draw;
      for (final m in metrics) {
        if (budget <= 0) break;
        out.addPath(m.extractPath(0, math.min(budget, m.length)), Offset.zero);
        budget -= m.length;
      }
      c.drawPath(out, Paint()..style = PaintingStyle.stroke..strokeWidth = 11..strokeCap = StrokeCap.round..strokeJoin = StrokeJoin.round..color = deep);
    }
  }

  @override
  bool shouldRepaint(_BurstPainter o) => o.t != t;
}
