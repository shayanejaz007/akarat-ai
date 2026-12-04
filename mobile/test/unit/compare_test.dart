import 'package:akarat/core/widgets/maps.dart' show tileAttribution;
import 'package:akarat/features/favorites/compare_screen.dart';
import 'package:akarat/shared/models/listing.dart';
import 'package:flutter_test/flutter_test.dart';

/// The compare table (compare_screen.dart), which the website's compareVals
/// builds the same way.
void main() {
  Listing home(
    String id, {
    String deal = 'sale',
    int price = 100000,
    int? beds,
    int? area,
    String status = 'active',
    int views = 0,
  }) => Listing.fromRow({
    'id': id,
    'owner_id': 'o1',
    'status': status,
    'deal': deal,
    'property_type': 'apartment',
    'price_jod': price,
    'bedrooms': ?beds,
    'area_sqm': ?area,
    'title_en': 'Flat $id',
    'views': views,
    'created_at': '2026-11-01T10:00:00Z',
  });

  CompareLine row(List<CompareLine> lines, String label) => lines.firstWhere((l) => l.label == label);
  List<bool> best(CompareLine l) => [for (final c in l.cells) c.best];

  final now = DateTime.utc(2026, 11, 13, 12);

  test('marks the lowest price and price per m², and the most space and rooms', () {
    final lines = compareLines(
      [home('a', price: 90000, beds: 3, area: 150), home('b', price: 120000, beds: 2, area: 200)],
      'en',
      now: now,
    );
    expect(best(row(lines, 'Price')), [true, false]);
    // 600 against 600 JOD/m²: no winner when they are the same.
    expect(row(lines, 'Price per m²').cells.map((c) => c.text), ['600 JOD/m²', '600 JOD/m²']);
    expect(best(row(lines, 'Price per m²')), [false, false]);
    expect(best(row(lines, 'Bedrooms')), [true, false]);
    expect(best(row(lines, 'Floor area')), [false, true]);
    expect(best(row(lines, 'Est. monthly payment')), [true, false]);
    expect(row(lines, 'On Akarat').cells.first.text, '12 days');
  });

  test('price per m² is only ranked between homes of one type', () {
    final land = Listing.fromRow({
      'id': 'l',
      'owner_id': 'o1',
      'status': 'active',
      'deal': 'sale',
      'property_type': 'land',
      'price_jod': 78000,
      'land_sqm': 2017,
      'title_en': 'Plot',
      'created_at': '2026-11-01T10:00:00Z',
    });
    final lines = compareLines([land, home('b', price: 15000, area: 150)], 'en', now: now);
    expect(best(row(lines, 'Price per m²')), [false, false]);
  });

  test('prices are only ranked when the deals match', () {
    final lines = compareLines(
      [home('a', price: 500, deal: 'rent', area: 90), home('b', price: 90000, area: 100)],
      'en',
      now: now,
    );
    expect(best(row(lines, 'Price')), [false, false]);
    // A rental has no price per m² or payment: a dash, and no ranking.
    expect(row(lines, 'Price per m²').cells.first.text, '—');
    expect(best(row(lines, 'Est. monthly payment')), [false, false]);
  });

  test('rows nobody has are left out; status and Arabic read right', () {
    final lines = compareLines([home('a', status: 'sold'), home('b')], 'ar', now: now);
    expect(lines.map((l) => l.label), isNot(contains('مساحة الأرض')));
    expect(lines.map((l) => l.label), isNot(contains('المشاهدات')));
    expect(row(lines, 'الحالة').cells.map((c) => c.text), ['مباع', 'متاح']);
    expect(row(lines, 'مدة العرض').cells.first.text, '12 يوماً');
    // A sold home gets no payment estimate.
    expect(row(lines, 'القسط الشهري التقديري').cells.first.text, '—');
  });

  test('the map credit follows the tile server', () {
    expect(
      tileAttribution(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      ),
      contains('Esri'),
    );
    expect(tileAttribution('https://tile.openstreetmap.org/{z}/{x}/{y}.png'), '© OpenStreetMap');
  });
}
