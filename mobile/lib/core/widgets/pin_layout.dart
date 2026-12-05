import 'dart:math' as math;

import '../../shared/models/listing.dart';

/// How one listing is drawn on the listings map.
enum PinKind {
  /// A small coloured diamond: the listing's place, without its price.
  diamond,

  /// The price label, used where there is room for it.
  price,
}

/// One listing's marker. Every listing keeps a marker of its own: they are
/// never merged into a numbered group.
class PinMark {
  const PinMark._(this.kind, this.listing);

  final PinKind kind;
  final Listing listing;

  double get lat => listing.lat!;
  double get lng => listing.lng!;

  /// Stable across redraws, so a map can tell what changed.
  String get id => listing.id;
}

/// Zoom from which a listing may show its price instead of a diamond. Below
/// it (the country and a whole governorate), every listing is a diamond.
const double kPriceZoom = 11;

/// Room kept between two labels, so prices never touch.
const double _gapPx = 4;

/// Height of a price label with its pointer, in logical pixels.
const double kPriceHeight = 37;

({double x, double y}) _project(double lat, double lng, double scale) {
  final s = math.sin(lat.clamp(-85.0, 85.0) * math.pi / 180);
  return (x: (lng + 180) / 360 * scale, y: (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * scale);
}

class _Rect {
  _Rect(this.l, this.t, this.r, this.b);
  final double l, t, r, b;
  bool hits(_Rect o) => l < o.r + _gapPx && o.l < r + _gapPx && t < o.b + _gapPx && o.t < b + _gapPx;
}

/// Lays out the listings map for one zoom: zoomed out every listing is a
/// diamond; from [kPriceZoom] each shows its price wherever the label does
/// not run into one already placed, and stays a diamond where it would.
/// The website's exLayout follows the same rules.
///
/// Works in screen pixels (256-pixel tiles, as both map engines use), with a
/// spatial hash, so it stays linear in the number of listings and can be
/// redone whenever the camera settles, even with thousands of them.
///
/// [pins] keep their order: earlier listings win a contested spot, so the
/// layout is stable from one redraw to the next. The [selectedId] listing
/// always shows its price, at any zoom. [labelWidth] gives a price label's
/// width in logical pixels.
List<PinMark> layoutPins(
  List<Listing> pins, {
  required double zoom,
  required double Function(Listing) labelWidth,
  String? selectedId,
}) {
  final scale = 256 * math.pow(2, zoom).toDouble();
  int cellKey(int cx, int cy) => cx * 1000003 + cy;
  final placed = <int, List<_Rect>>{};
  const cell = 64.0;
  bool free(_Rect r) {
    for (var cx = (r.l / cell).floor(); cx <= (r.r / cell).floor(); cx++) {
      for (var cy = (r.t / cell).floor(); cy <= (r.b / cell).floor(); cy++) {
        for (final o in placed[cellKey(cx, cy)] ?? const <_Rect>[]) {
          if (o.hits(r)) return false;
        }
      }
    }
    return true;
  }

  void put(_Rect r) {
    for (var cx = (r.l / cell).floor(); cx <= (r.r / cell).floor(); cx++) {
      for (var cy = (r.t / cell).floor(); cy <= (r.b / cell).floor(); cy++) {
        (placed[cellKey(cx, cy)] ??= []).add(r);
      }
    }
  }

  // The chosen listing claims its room first, then the rest in order.
  final order = [for (var i = 0; i < pins.length; i++) i]
    ..sort((a, b) => (pins[b].id == selectedId ? 1 : 0) - (pins[a].id == selectedId ? 1 : 0));
  final out = <PinMark>[];
  for (final i in order) {
    final l = pins[i];
    final chosen = l.id == selectedId;
    var kind = PinKind.diamond;
    if (chosen || zoom >= kPriceZoom) {
      final p = _project(l.lat!, l.lng!, scale);
      final w = labelWidth(l);
      final r = _Rect(p.x - w / 2, p.y - kPriceHeight, p.x + w / 2, p.y);
      if (chosen || free(r)) {
        put(r);
        kind = PinKind.price;
      }
    }
    out.add(PinMark._(kind, l));
  }
  return out;
}

/// The part of the map on screen, as the camera last settled.
class MapView {
  const MapView({required this.south, required this.west, required this.north, required this.east});
  final double south, west, north, east;

  bool contains(Listing l) =>
      l.hasCoordinates && l.lat! >= south && l.lat! <= north && l.lng! >= west && l.lng! <= east;
}
