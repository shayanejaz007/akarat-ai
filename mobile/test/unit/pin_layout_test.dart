import 'dart:math' as math;

import 'package:akarat/core/widgets/maps.dart' show MapPins;
import 'package:akarat/core/widgets/pin_layout.dart';
import 'package:akarat/shared/models/listing.dart';
import 'package:flutter_test/flutter_test.dart';

/// The listings map's layout (pin_layout.dart): a diamond for every
/// listing zoomed out, its price where it fits zoomed in, and never a
/// numbered group: each listing keeps a marker of its own.
void main() {
  Listing listing(String id, double lat, double lng, {String deal = 'sale', String status = 'active'}) =>
      Listing.fromRow({
        'id': id,
        'owner_id': 'o1',
        'status': status,
        'deal': deal,
        'property_type': 'apartment',
        'price_jod': 95000,
        'title_en': 'Flat $id',
        'lat': lat,
        'lng': lng,
        'created_at': '2026-11-01T10:00:00Z',
      });

  double width(Listing _) => 60;

  // Amman, Irbid and Aqaba: far apart at any zoom.
  final spread = [
    listing('amman', 31.95, 35.91),
    listing('irbid', 32.55, 35.85, deal: 'rent'),
    listing('aqaba', 29.53, 35.01, deal: 'daily'),
  ];

  test('zoomed out, every listing is a diamond', () {
    final marks = layoutPins(spread, zoom: 7, labelWidth: width);
    expect(marks.map((m) => m.kind).toSet(), {PinKind.diamond});
    expect(marks, hasLength(3));
  });

  test('zoomed in with room, listings show their price', () {
    final marks = layoutPins(spread, zoom: 13, labelWidth: width);
    expect(marks.map((m) => m.kind).toSet(), {PinKind.price});
  });

  test('the chosen listing shows its price at any zoom; the rest stay diamonds', () {
    final crowd = [for (var i = 0; i < 20; i++) listing('p$i', 31.95 + i * 0.0001, 35.91)];
    final marks = layoutPins(crowd, zoom: 7, labelWidth: width, selectedId: 'p5');
    expect(marks.where((m) => m.listing.id == 'p5').single.kind, PinKind.price);
    expect(marks.where((m) => m.kind == PinKind.price), hasLength(1));
  });

  test('crowded listings are never grouped: each keeps its own marker, at every zoom', () {
    final rnd = math.Random(7);
    final dense = [
      for (var i = 0; i < 2000; i++) listing('d$i', 31.9 + rnd.nextDouble() * 0.1, 35.85 + rnd.nextDouble() * 0.1),
    ];
    for (final zoom in [6.0, 9.0, 11.0, 14.0, 17.0]) {
      final marks = layoutPins(dense, zoom: zoom, labelWidth: width);
      expect(marks, hasLength(dense.length), reason: 'zoom $zoom');
      expect({for (final m in marks) m.listing.id}, hasLength(dense.length));
      expect(marks.map((m) => m.kind).toSet(), zoom < kPriceZoom ? {PinKind.diamond} : {PinKind.diamond, PinKind.price});
    }
  });

  test('price labels never overlap one another', () {
    final rnd = math.Random(3);
    final pins = [
      for (var i = 0; i < 400; i++) listing('q$i', 31.9 + rnd.nextDouble() * 0.05, 35.85 + rnd.nextDouble() * 0.05),
    ];
    for (final zoom in [11.0, 12.5, 14.0, 16.0]) {
      final scale = 256 * math.pow(2, zoom);
      ({double x, double y}) at(PinMark m) {
        final s = math.sin(m.lat * math.pi / 180);
        return (x: (m.lng + 180) / 360 * scale, y: (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * scale);
      }

      final labels = [for (final m in layoutPins(pins, zoom: zoom, labelWidth: width)) if (m.kind == PinKind.price) at(m)];
      for (var i = 0; i < labels.length; i++) {
        for (var j = i + 1; j < labels.length; j++) {
          final overlapX = (labels[i].x - labels[j].x).abs() < 60;
          final overlapY = (labels[i].y - labels[j].y).abs() < kPriceHeight;
          expect(overlapX && overlapY, isFalse, reason: 'labels $i and $j overlap at zoom $zoom');
        }
      }
    }
  });

  test('more prices appear as the map zooms in', () {
    final rnd = math.Random(11);
    final pins = [
      for (var i = 0; i < 300; i++) listing('z$i', 31.75 + rnd.nextDouble() * 0.4, 35.7 + rnd.nextDouble() * 0.4),
    ];
    int prices(double z) => layoutPins(pins, zoom: z, labelWidth: width).where((m) => m.kind == PinKind.price).length;
    expect(prices(10), 0);
    expect(prices(12), greaterThan(0));
    expect(prices(15), greaterThan(prices(12)));
    expect(prices(17), greaterThan(prices(15)));
  });

  test('2,000 listings lay out quickly enough to redo on every camera stop', () {
    final rnd = math.Random(5);
    final pins = [
      for (var i = 0; i < 2000; i++) listing('s$i', 29.5 + rnd.nextDouble() * 3, 35 + rnd.nextDouble() * 2),
    ];
    final watch = Stopwatch()..start();
    for (final z in [7.0, 9.0, 11.0, 13.0, 15.0]) {
      layoutPins(pins, zoom: z, labelWidth: width);
    }
    expect(watch.elapsedMilliseconds / 5, lessThan(50));
  });

  test('each kind of deal has its own colour: red, blue and green', () {
    expect(MapPins.of(spread[0]), MapPins.sale);
    expect(MapPins.of(spread[1]), MapPins.rent);
    expect(MapPins.of(spread[2]), MapPins.daily);
    expect(MapPins.of(listing('x', 31, 35, status: 'sold')), MapPins.closed);
  });
}
