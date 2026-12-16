import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geocoding/geocoding.dart' as gc;
import 'package:geolocator/geolocator.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../utils/geo.dart';

/// Why the phone's position could not be read.
enum LocateProblem { servicesOff, denied, failed }

/// Where the phone is, or why not.
typedef LocateResult = ({LatLngPoint? at, LocateProblem? problem});

/// Reads the phone's position, asking for permission the first time. Only
/// ever called from the "my location" button on a map: the position moves
/// that map and is not stored or sent anywhere.
class Locator {
  const Locator();

  Future<LocateResult> find() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return (at: null, problem: LocateProblem.servicesOff);
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied || permission == LocationPermission.deniedForever) {
        return (at: null, problem: LocateProblem.denied);
      }
      final p = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 15)),
      );
      return (at: LatLngPoint(p.latitude, p.longitude), problem: null);
    } on Object {
      return (at: null, problem: LocateProblem.failed);
    }
  }
}

/// Overridable, so tests never touch the device's location.
final locatorProvider = Provider<Locator>((ref) => const Locator());

/// The street a point is on, in the app's language, from the phone's own
/// geocoder (Apple's on iOS, Google's on Android): no key, and nothing of
/// ours in between. '' when it knows nothing finer than a town, or is
/// offline; the caller then names the area.
class StreetFinder {
  const StreetFinder();

  Future<String> find(LatLngPoint at, String lang) async {
    try {
      final marks = await gc.Geocoding(locale: Locale(lang == 'ar' ? 'ar' : 'en'))
          .placemarkFromCoordinates(at.lat, at.lng)
          .timeout(const Duration(seconds: 8));
      return streetLine(marks, lang);
    } on Object {
      return '';
    }
  }
}

/// Overridable, so tests never call the platform geocoder.
final streetFinderProvider = Provider<StreetFinder>((ref) => const StreetFinder());

// Plus codes ("8G3Q+2V") mean nothing to someone at the door.
final _plusCode = RegExp(r'^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b', caseSensitive: false);

/// "Wasfi Al-Tal Street 23, Khalda": the first result with a street, its
/// number, and the area it is in. The town and country are left out: the
/// form's place field already holds them. Mirrors streetOf in lib/geo.js.
String streetLine(List<gc.Placemark> marks, String lang) {
  for (final m in marks) {
    final road = (m.thoroughfare ?? '').trim();
    if (road.isEmpty || _plusCode.hasMatch(road)) continue;
    final number = (m.subThoroughfare ?? '').trim();
    final area = (m.subLocality ?? '').trim();
    final seen = <String>{};
    return [number.isEmpty ? road : '$road $number', area]
        .where((x) => x.isNotEmpty && !_plusCode.hasMatch(x) && seen.add(x))
        .join(lang == 'ar' ? '، ' : ', ');
  }
  return '';
}

/// Inside Jordan's box, as the forms check a pin.
bool inJordan(LatLngPoint p) => p.lat >= 29 && p.lat <= 33.5 && p.lng >= 34.8 && p.lng <= 39.5;

/// What a pin map does with "my location": the person is at the place, so
/// the pin drops where they are and [onPinned] hears of it. Outside Jordan
/// nothing is pinned, and a snackbar says why.
bool pinHere(BuildContext context, LatLngPoint at, ValueChanged<LatLngPoint> onPinned) {
  if (!inJordan(at)) {
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(context.l10n.mapLocateAbroad)));
    return false;
  }
  onPinned(at);
  return true;
}

/// A round white button on a map that finds the phone and hands the point
/// to [onFound]; the map moves there. A refusal is explained in a snackbar.
class LocateButton extends ConsumerStatefulWidget {
  const LocateButton({super.key, required this.onFound});
  final ValueChanged<LatLngPoint> onFound;

  @override
  ConsumerState<LocateButton> createState() => _LocateButtonState();
}

class _LocateButtonState extends ConsumerState<LocateButton> {
  bool _busy = false;

  Future<void> _go() async {
    if (_busy) return;
    final l = context.l10n;
    final messenger = ScaffoldMessenger.maybeOf(context);
    unawaited(HapticFeedback.selectionClick());
    setState(() => _busy = true);
    final r = await ref.read(locatorProvider).find();
    if (!mounted) return;
    setState(() => _busy = false);
    final at = r.at;
    if (at != null) {
      widget.onFound(at);
      return;
    }
    messenger?.showSnackBar(
      SnackBar(
        content: Text(switch (r.problem) {
          LocateProblem.servicesOff => l.mapLocateOff,
          LocateProblem.denied => l.mapLocateDenied,
          _ => l.mapLocateFailed,
        }),
        action: r.problem == LocateProblem.denied
            ? SnackBarAction(label: l.mapLocateSettings, onPressed: () => unawaited(Geolocator.openAppSettings()))
            : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    const ink = Color(0xFF1C1C1E);
    return Semantics(
      button: true,
      label: context.l10n.mapLocateMe,
      excludeSemantics: true,
      child: Tooltip(
        message: context.l10n.mapLocateMe,
        child: Material(
          color: Colors.white,
          shape: const CircleBorder(),
          elevation: 2,
          shadowColor: Colors.black.withValues(alpha: 0.3),
          child: InkWell(
            customBorder: const CircleBorder(),
            onTap: () => unawaited(_go()),
            child: SizedBox(
              width: 44,
              height: 44,
              child: Center(
                child: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2, color: ink),
                      )
                    : const Icon(Icons.my_location_rounded, size: 22, color: ink),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The "you are here" dot for the key-free maps (Google draws its own).
class HereDot extends StatelessWidget {
  const HereDot({super.key});

  @override
  Widget build(BuildContext context) => Container(
    decoration: BoxDecoration(
      color: const Color(0xFF1A73E8),
      shape: BoxShape.circle,
      border: Border.all(color: Colors.white, width: 3),
      boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.3), blurRadius: 4)],
    ),
  );
}

/// Space the button keeps from the map's edge.
const locateInset = Space.sm;
