import 'package:akarat/features/property_details/payment_estimate.dart';
import 'package:akarat/shared/models/listing.dart';
import 'package:flutter_test/flutter_test.dart';

/// The listing's monthly payment estimate and its activity line
/// (payment_estimate.dart), which the website works out the same way.
void main() {
  Listing listing({
    String deal = 'sale',
    int price = 150000,
    bool onRequest = false,
    String status = 'active',
    int views = 0,
    int saves = 0,
    String created = '2026-11-01T10:00:00Z',
  }) => Listing.fromRow({
    'id': 'p1',
    'owner_id': 'o1',
    'status': status,
    'deal': deal,
    'property_type': 'apartment',
    'price_jod': price,
    'price_on_request': onRequest,
    'title_en': 'Flat',
    'views': views,
    'saves': saves,
    'created_at': created,
  });

  test('the repayment matches the standard annuity formula', () {
    // 120,000 over 25 years at 7.5%: 886.79 a month.
    expect(monthlyPayment(120000, 7.5, 25), closeTo(886.79, 0.01));
    expect(monthlyPayment(120000, 0, 10), 1000);
    expect(monthlyPayment(0, 7.5, 25), 0);
  });

  test('only an open sale with a published price gets an estimate', () {
    expect(hasPaymentEstimate(listing()), isTrue);
    expect(hasPaymentEstimate(listing(deal: 'rent')), isFalse);
    expect(hasPaymentEstimate(listing(deal: 'daily')), isFalse);
    expect(hasPaymentEstimate(listing(onRequest: true, price: 0)), isFalse);
    expect(hasPaymentEstimate(listing(status: 'sold')), isFalse);
  });

  test('views and saves come from the row', () {
    final l = listing(views: 29, saves: 3);
    expect((l.views, l.saves), (29, 3));
    expect(listing().views, 0);
  });

  test('the activity line says how fresh and how watched a listing is', () {
    final now = DateTime.utc(2026, 11, 13, 12);
    expect(activityLine(listing(views: 29, saves: 3), 'en', now: now), 'Listed 12 days ago · 29 views · 3 saves');
    expect(activityLine(listing(views: 1, saves: 1), 'en', now: now), 'Listed 12 days ago · 1 view · 1 save');
    expect(activityLine(listing(), 'en', now: DateTime.utc(2026, 11, 1, 20)), 'Listed today');
    expect(activityLine(listing(), 'en', now: DateTime.utc(2026, 11, 2, 12)), 'Listed yesterday');
    expect(activityLine(listing(views: 29, saves: 2), 'ar', now: now), 'أُضيف قبل 12 يوماً · 29 مشاهدة · حفظه شخصان');
    expect(activityLine(listing(views: 1), 'ar', now: DateTime.utc(2026, 11, 6, 12)), 'أُضيف قبل 5 أيام · مشاهدة واحدة');
  });
}
