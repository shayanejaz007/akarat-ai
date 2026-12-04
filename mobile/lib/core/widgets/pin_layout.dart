import 'dart:math' as math;

import '../../shared/models/listing.dart';

/// How one marker on the listings map is drawn.
enum PinKind {
  /// A small coloured diamond: the listing's place, without its price.
  diamond,

  /// The price label, used where there is room for it.
  price,

  /// A numbered circle standing for listings too close to tell apart.
  cluster,
}

/// One marker: a single listing (diamond or price) or a cluster of them.
class PinMark {
  const PinMark._(this.kind, this.members, this.lat, this.lng);

  final PinKind kind;

  /// The listings it stands for: exactly one unless it is a cluster.
  final List<Listing> members;
  final double lat;
  final double lng;

  Listing get listing => members.first;

  /// Stable across redraws, so a map can tell what changed.
  String get id => kind == PinKind.cluster ? 'c|${members.first.id}|${members.length}' : members.first.id;
}

/// Zoom from which a listing may show its price instead of a diamond. Below
/// it (the country and a whole governorate), every listing is a diamond.
const double kPriceZoom = 11;

/// From here on nothing is clustered: listings on one building have already
/// been set apart by `spreadPins`, and each keeps a marker of its own.
const double kClusterUntilZoom = 16;

/// Screen distance under which two diamonds would overlap: closer than this,
/// they share a cluster.
const double _clusterPx = 22;

/// Room kept between two labels, so prices never touch.
const double _gapPx = 4;

/// Height of a price label with its pointer, in logical pixels.
const double kPriceHeight = 37;

/// Diameter a cluster circle reserves.
const double _clusterBox = 36;

({double x, double y}) _project(double lat, double lng, double scale) {
  final s = math.sin(lat.clamp(-85.0, 85.0) * math.pi / 180);
  return (
    x: (lng + 180) / 360 * scale,
    y: (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * scale,
  );
}

class _Rect {
  _Rect(this.l, this.t, this.r, this.b);
  final double l, t, r, b;
  bool hits(_Rect o) => l < o.r + _gapPx && o.l < r + _gapPx && t < o.b + _gapPx && o.t < b + _gapPx;
}

/// Lays out the listings map for one zoom: which listings are clustered, and
/// which of the rest have room to show their price.
///
/// Works in screen pixels (256-pixel tiles, as both map engines use), with a
/// spatial hash, so it stays linear in the number of listings and can be
/// redone whenever the camera settles, even with thousands of them.
///
/// [pins] keep their order: earlier listings win a contested spot, so the
/// layout is stable from one redraw to the next. The [selectedId] listing is
/// never clustered and always shows its price, on top. [labelWidth] gives a
/// price label's width in logical pixels.
List<PinMark> layoutPins(
  List<Listing> pins, {
  required double zoom,
  required double Function(Listing) labelWidth,
  String? selectedId,
}) {
  final scale = 256 * math.pow(2, zoom).toDouble();
  final pts = [for (final l in pins) _project(l.lat!, l.lng!, scale)];

  // 1. Clusters: each listing joins the first cluster whose leader is within
  //    reach, or leads a new one.
  final leaders = <int>[];
  final members = <int, List<int>>{};
  final cells = <int, List<int>>{};
  int cellKey(int cx, int cy) => cx * 1000003 + cy;
  final cluster = zoom < kClusterUntilZoom;
  for (var i = 0; i < pins.length; i++) {
    if (pins[i].id == selectedId || !cluster) {
      leaders.add(i);
      members[i] = [i];
      continue;
    }
    final p = pts[i];
    final cx = (p.x / _clusterPx).floor(), cy = (p.y / _clusterPx).floor();
    int? joined;
    search:
    for (var dx = -1; dx <= 1; dx++) {
      for (var dy = -1; dy <= 1; dy++) {
        for (final j in cells[cellKey(cx + dx, cy + dy)] ?? const <int>[]) {
          final q = pts[j];
          if ((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y) < _clusterPx * _clusterPx) {
            joined = j;
            break search;
          }
        }
      }
    }
    if (joined != null) {
      members[joined]!.add(i);
    } else {
      leaders.add(i);
      members[i] = [i];
      (cells[cellKey(cx, cy)] ??= []).add(i);
    }
  }

  // 2. Labels: the selected listing first, then the rest in order, each
  //    shows its price if its label does not run into one already placed.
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

  _Rect priceRect(int i) {
    final p = pts[i];
    final w = labelWidth(pins[i]);
    return _Rect(p.x - w / 2, p.y - kPriceHeight, p.x + w / 2, p.y);
  }

  final out = <PinMark>[];
  final kinds = <int, PinKind>{};

  // Clusters keep their room first: a label never covers a cluster's count.
  for (final i in leaders) {
    final group = members[i]!;
    if (group.length < 2) continue;
    var lat = 0.0, lng = 0.0;
    for (final j in group) {
      lat += pins[j].lat!;
      lng += pins[j].lng!;
    }
    lat /= group.length;
    lng /= group.length;
    final c = _project(lat, lng, scale);
    put(_Rect(c.x - _clusterBox / 2, c.y - _clusterBox / 2, c.x + _clusterBox / 2, c.y + _clusterBox / 2));
    out.add(PinMark._(PinKind.cluster, [for (final j in group) pins[j]], lat, lng));
  }

  final singles = [for (final i in leaders) if (members[i]!.length == 1) i]
    ..sort((a, b) => (pins[b].id == selectedId ? 1 : 0) - (pins[a].id == selectedId ? 1 : 0));
  for (final i in singles) {
    final chosen = pins[i].id == selectedId;
    var kind = PinKind.diamond;
    if (chosen || zoom >= kPriceZoom) {
      final r = priceRect(i);
      if (chosen || free(r)) {
        put(r);
        kind = PinKind.price;
      }
    }
    kinds[i] = kind;
  }
  // Diamonds go down after every label has had its chance, so a diamond
  // never pushes a price off the map; they only need to stay clear of each
  // other, which clustering already ensured.
  for (final i in singles) {
    out.add(PinMark._(kinds[i]!, [pins[i]], pins[i].lat!, pins[i].lng!));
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
