import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:google_maps_flutter/google_maps_flutter.dart' show BitmapDescriptor;
import 'package:material_ui/material_ui.dart';

/// A pin drawn as an image for Google's native map, with the point on the
/// image that sits on the map location.
class PinImage {
  const PinImage({required this.icon, required this.anchor, required this.size});
  final BitmapDescriptor icon;

  /// Fractions of the image: (0.5, 1) is the middle of the bottom edge.
  final Offset anchor;

  /// Logical size, for tests and layout checks.
  final Size size;
}

/// The map's pins as images: the same rounded price label with a pointer,
/// numbered bubble and location pin that the key-free map draws in Flutter.
/// Native maps take images, not widgets. Each distinct pin is drawn once,
/// at the screen's pixel density, and kept.
class MapPinImages {
  MapPinImages({required this.devicePixelRatio, required this.textStyle, required this.textScale});

  final double devicePixelRatio;

  /// The theme's label style, with the app's fonts and Arabic fallback.
  final TextStyle textStyle;

  /// Text size factor, capped like the Flutter pins (1.0 to 1.2).
  final double textScale;

  final _cache = <String, Future<PinImage>>{};

  /// Room around a pin for its shadow.
  static const double _margin = 4;
  static const double _pointer = 7;

  /// A price label: [background] fill, white edge, a pointer underneath.
  Future<PinImage> price(String label, {required Color background, required Color foreground, required bool selected}) {
    final key = 'p|$label|${background.toARGB32()}|${foreground.toARGB32()}|$selected';
    return _cache[key] ??= _draw(() {
      final text = _text(label, foreground, selected ? 14 : 13);
      final border = selected ? 2.5 : 1.5;
      final bubbleH = (selected ? 34.0 : 30.0) * textScale;
      final bubbleW = math.max(text.width + 20 + 2 * border, 44.0);
      final size = Size(bubbleW + 2 * _margin, bubbleH + _pointer + 2 * _margin);
      return (
        size,
        (Canvas c) {
          final bubble = RRect.fromRectAndRadius(
            Rect.fromLTWH(_margin, _margin, bubbleW, bubbleH),
            Radius.circular(bubbleH / 2),
          );
          _shadow(c, bubble, selected ? 0.35 : 0.22, selected ? 6 : 3);
          c.drawRRect(bubble, Paint()..color = Colors.white);
          c.drawRRect(bubble.deflate(border), Paint()..color = background);
          final mid = _margin + bubbleW / 2;
          final top = _margin + bubbleH - border;
          c.drawPath(
            Path()
              ..moveTo(mid - 6, top)
              ..lineTo(mid + 6, top)
              ..lineTo(mid, _margin + bubbleH + _pointer)
              ..close(),
            Paint()..color = background,
          );
          text.paint(c, Offset(mid - text.width / 2, _margin + (bubbleH - text.height) / 2));
          text.dispose();
        },
        // The pointer's tip.
        Offset(0.5, (_margin + bubbleH + _pointer) / size.height),
      );
    });
  }

  final _widths = <String, double>{};

  /// A price label's width on screen, for laying labels out without overlap.
  double priceWidth(String label) => _widths[label] ??= () {
    final text = _text(label, Colors.white, 13);
    final w = math.max(text.width + 20 + 3, 44.0);
    text.dispose();
    return w;
  }();

  /// The small diamond a listing shows when its price does not fit: [colour]
  /// fill, a white edge, a soft shadow. Centred on the location.
  Future<PinImage> diamond(Color colour, {bool large = false}) {
    final key = 'd|${colour.toARGB32()}|$large';
    return _cache[key] ??= _draw(() {
      final side = large ? 16.0 : 12.0;
      final half = side * math.sqrt2 / 2;
      final box = 2 * half + 2 * _margin;
      return (
        Size.square(box),
        (Canvas c) {
          final mid = box / 2;
          Path shape(double h) => Path()
            ..moveTo(mid, mid - h)
            ..lineTo(mid + h, mid)
            ..lineTo(mid, mid + h)
            ..lineTo(mid - h, mid)
            ..close();
          c.drawPath(
            shape(half).shift(const Offset(0, 1.5)),
            Paint()
              ..color = Colors.black.withValues(alpha: 0.28)
              ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 1.5),
          );
          c.drawPath(shape(half), Paint()..color = Colors.white);
          c.drawPath(shape(half - 2), Paint()..color = colour);
        },
        const Offset(0.5, 0.5),
      );
    });
  }

  /// A moment between a listing's diamond (t = 0) and its price label
  /// (t = 1), for when one turns into the other as the map zooms: the
  /// diamond turns upright, widens into the label and rises onto its pointer
  /// while the price fades in. Anchored on the location, like both ends.
  Future<PinImage> morph(String label, {required Color background, required Color foreground, required double t}) {
    final step = (t.clamp(0.0, 1.0) * 100).round();
    final key = 'm|$label|${background.toARGB32()}|${foreground.toARGB32()}|$step';
    return _cache[key] ??= _draw(() {
      final p = step / 100;
      final e = Curves.easeInOut.transform(p);
      final text = _text(label, foreground.withValues(alpha: p < 0.55 ? 0 : (p - 0.55) / 0.45), 13);
      const border = 1.5;
      final bubbleH = 30.0 * textScale;
      final bubbleW = math.max(text.width + 20 + 2 * border, 44.0);
      const diamond = 12.0;
      // Room below the location for the diamond, which is centred on it.
      const below = diamond;
      final size = Size(bubbleW + 2 * _margin, bubbleH + _pointer + 2 * _margin + below);
      final tip = _margin + bubbleH + _pointer;
      return (
        size,
        (Canvas c) {
          final mid = size.width / 2;
          final w = ui.lerpDouble(diamond, bubbleW, e)!;
          final h = ui.lerpDouble(diamond, bubbleH, e)!;
          final centreY = ui.lerpDouble(tip, _margin + bubbleH / 2, e)!;
          c
            ..save()
            ..translate(mid, centreY)
            ..rotate((1 - e) * math.pi / 4);
          final shape = RRect.fromRectAndRadius(
            Rect.fromCenter(center: Offset.zero, width: w, height: h),
            Radius.circular(ui.lerpDouble(1.5, h / 2, e)!),
          );
          _shadow(c, shape, 0.22, 3);
          c.drawRRect(shape, Paint()..color = Colors.white);
          c.drawRRect(shape.deflate(border), Paint()..color = background);
          c.restore();
          if (e > 0.5) {
            final top = centreY + h / 2 - border;
            c.drawPath(
              Path()
                ..moveTo(mid - 6, top)
                ..lineTo(mid + 6, top)
                ..lineTo(mid, top + (tip - top) * (e - 0.5) * 2)
                ..close(),
              Paint()..color = background.withValues(alpha: (e - 0.5) * 2),
            );
          }
          text.paint(c, Offset(mid - text.width / 2, centreY - text.height / 2));
          text.dispose();
        },
        Offset(0.5, tip / size.height),
      );
    });
  }

  /// A cluster: a circle in [colour] with how many listings it holds. Grows
  /// a little with the count, so a dense area reads as dense.
  Future<PinImage> cluster(int count, Color colour) {
    final label = count > 999 ? '999+' : '$count';
    final key = 'c|$label|${colour.toARGB32()}';
    return _cache[key] ??= _draw(() {
      final text = _text(label, Colors.white, 13);
      final d = math.max(math.min(30 + 4 * math.log(count) / math.ln10 * 2, 44), text.width + 16) * textScale;
      final box = d + 2 * _margin;
      return (
        Size.square(box),
        (Canvas c) {
          final centre = Offset(box / 2, box / 2);
          c.drawCircle(
            centre.translate(0, 2),
            d / 2,
            Paint()
              ..color = Colors.black.withValues(alpha: 0.25)
              ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2),
          );
          // A pale halo, then the white edge and the fill.
          c.drawCircle(centre, d / 2, Paint()..color = Colors.white);
          c.drawCircle(centre, d / 2 - 2.5, Paint()..color = colour);
          text.paint(c, centre - Offset(text.width / 2, text.height / 2));
          text.dispose();
        },
        const Offset(0.5, 0.5),
      );
    });
  }

  /// The single location pin of a listing's own map and the pin picker.
  Future<PinImage> place(Color colour) {
    final key = 'l|${colour.toARGB32()}';
    return _cache[key] ??= _draw(() {
      const glyph = Icons.location_on_rounded;
      const side = 44.0;
      final painter = TextPainter(
        text: TextSpan(
          text: String.fromCharCode(glyph.codePoint),
          style: TextStyle(
            fontFamily: glyph.fontFamily,
            package: glyph.fontPackage,
            fontSize: side,
            color: colour,
            shadows: [Shadow(color: Colors.black.withValues(alpha: 0.3), blurRadius: 3, offset: const Offset(0, 1))],
          ),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      const size = Size.square(side + 2 * _margin);
      return (
        size,
        (Canvas c) {
          painter.paint(c, const Offset(_margin, _margin));
          painter.dispose();
        },
        // The glyph's tip sits a little above its box's bottom edge.
        const Offset(0.5, (_margin + side * 0.92) / (side + 2 * _margin)),
      );
    });
  }

  TextPainter _text(String text, Color colour, double size) => TextPainter(
    text: TextSpan(
      text: text,
      style: textStyle.copyWith(color: colour, fontSize: size * textScale, fontWeight: FontWeight.w700, height: 1.1),
    ),
    // Prices read left to right in both languages, as on the Flutter pins.
    textDirection: TextDirection.ltr,
    maxLines: 1,
  )..layout();

  static void _shadow(Canvas c, RRect shape, double alpha, double blur) {
    c.drawRRect(
      shape.shift(const Offset(0, 2)),
      Paint()
        ..color = Colors.black.withValues(alpha: alpha)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, blur / 2),
    );
  }

  /// Lays the pin out, paints it at device pixels and wraps it for the map.
  Future<PinImage> _draw((Size, void Function(Canvas), Offset) Function() layout) async {
    final (size, paint, anchor) = layout();
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder)..scale(devicePixelRatio);
    paint(canvas);
    final picture = recorder.endRecording();
    final image = await picture.toImage(
      (size.width * devicePixelRatio).ceil(),
      (size.height * devicePixelRatio).ceil(),
    );
    picture.dispose();
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    return PinImage(
      icon: BitmapDescriptor.bytes(png!.buffer.asUint8List(), imagePixelRatio: devicePixelRatio),
      anchor: anchor,
      size: size,
    );
  }
}
