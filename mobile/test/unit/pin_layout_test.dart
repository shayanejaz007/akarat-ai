import 'dart:math' as math;

import 'package:akarat/core/widgets/maps.dart' show MapPins;
import 'package:akarat/core/widgets/pin_layout.dart';
import 'package:akarat/shared/models/listing.dart';
import 'package:flutter_test/flutter_test.dart';

/// The listings map's layout (pin_layout.dart): diamonds zoomed out, prices
/// where they fit zoomed in, clusters where listings crowd, and nothing
/// drawn on top of anything else.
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

  test('the chosen listing shows its price at any zoom, and is never clustered', () {
    final crowd = [for (var i = 0; i < 20; i++) listing('p$i', 31.95 + i * 0.0001, 35.91)];
    final marks = layoutPins(crowd, zoom: 7, labelWidth: width, selectedId: 'p5');
    final chosen = marks.where((m) => m.kind != PinKind.cluster && m.listing.id == 'p5');
    expect(chosen.single.kind, PinKind.price);
    expect(marks.where((m) => m.kind == PinKind.cluster).single.members.map((l) => l.id), isNot(contains('p5')));
  });

  test('listings that would overlap are clustered, and every listing is counted once', () {
    final rnd = math.Random(7);
    final dense = [
      for (var i = 0; i < 2000; i++) listing('d$i', 31.9 + rnd.nextDouble() * 0.1, 35.85 + rnd.nextDouble() * 0.1),
    ];
    final marks = layoutPins(dense, zoom: 11, labelWidth: width);
    final counted = marks.fold<int>(0, (n, m) => n + m.members.length);
    expect(counted, dense.length);
    expect(marks.length, lessThan(dense.length ~/ 4));
    expect(marks.any((m) => m.kind == PinKind.cluster), isTrue);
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

  test('no cluster or diamond sits on top of another, at any zoom', () {
    final rnd = math.Random(19);
    // Jordan's real shape: most listings in a few towns, a few far out.
    final pins = [
      for (var i = 0; i < 600; i++)
        switch (i % 4) {
          0 => listing('a$i', 31.95 + rnd.nextDouble() * 0.12, 35.85 + rnd.nextDouble() * 0.12),
          1 => listing('b$i', 32.0 + rnd.nextDouble() * 0.2, 36.0 + rnd.nextDouble() * 0.2),
          2 => listing('c$i', 32.5 + rnd.nextDouble() * 0.1, 35.8 + rnd.nextDouble() * 0.1),
          _ => listing('d$i', 29.5 + rnd.nextDouble() * 3, 35 + rnd.nextDouble() * 2),
        },
    ];
    for (final zoom in [6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 13.0, 15.0]) {
      final scale = 256 * math.pow(2, zoom);
      final marks = layoutPins(pins, zoom: zoom, labelWidth: width);
      final round = [
        for (final m in marks)
          if (m.kind != PinKind.price)
            (
              x: (m.lng + 180) / 360 * scale,
              y: (0.5 - math.log((1 + math.sin(m.lat * math.pi / 180)) / (1 - math.sin(m.lat * math.pi / 180))) / (4 * math.pi)) * scale,
              r: m.kind == PinKind.cluster ? clusterDiameter(m.members.length) / 2 + 2 : 11.0,
            ),
      ];
      for (var i = 0; i < round.length; i++) {
        for (var j = i + 1; j < round.length; j++) {
          final d = math.sqrt(math.pow(round[i].x - round[j].x, 2) + math.pow(round[i].y - round[j].y, 2));
          expect(d, greaterThanOrEqualTo(round[i].r + round[j].r), reason: 'markers $i and $j overlap at zoom $zoom');
        }
      }
      expect(marks.fold<int>(0, (n, m) => n + m.members.length), pins.length);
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
    expect(MapPins.ofAll(spread), MapPins.mixed);
    expect(MapPins.ofAll([spread[1], listing('y', 31, 35, deal: 'rent')]), MapPins.rent);
  });
}
