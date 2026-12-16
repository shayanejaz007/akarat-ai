import 'package:akarat/core/utils/geo.dart';
import 'package:akarat/core/widgets/locate.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geocoding/geocoding.dart';

void main() {
  test('the street, its number and the area; not the town or country', () {
    const marks = [
      Placemark(name: '8G3Q+2V', locality: 'Amman', country: 'Jordan'),
      Placemark(thoroughfare: 'Wasfi Al-Tal Street', subThoroughfare: '23', subLocality: 'Khalda', locality: 'Amman'),
    ];
    expect(streetLine(marks, 'en'), 'Wasfi Al-Tal Street 23, Khalda');
  });

  test('Arabic joins with the Arabic comma', () {
    const marks = [Placemark(thoroughfare: 'شارع وصفي التل', subLocality: 'خلدا')];
    expect(streetLine(marks, 'ar'), 'شارع وصفي التل، خلدا');
  });

  test('nothing finer than a town, or a plus code, is no street', () {
    expect(streetLine(const [Placemark(locality: 'Amman')], 'en'), '');
    expect(streetLine(const [Placemark(thoroughfare: '8G3Q+2V')], 'en'), '');
    expect(streetLine(const [], 'en'), '');
  });

  test('a point is in Jordan only inside its box', () {
    expect(inJordan(const LatLngPoint(31.95, 35.91)), isTrue);
    expect(inJordan(const LatLngPoint(51.5, -0.12)), isFalse);
  });
}
