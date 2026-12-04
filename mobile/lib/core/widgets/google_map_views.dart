import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../../shared/models/listing.dart';
import '../utils/geo.dart';
import 'locate.dart';
import 'map_layer.dart';
import 'map_pin_images.dart';
import 'maps.dart' show MapPins, mapTilesProvider, spreadPins;
import 'pin_layout.dart';

/// The maps drawn by Google's native SDK, used when a Maps key is built in
/// (see [GoogleMapsSetup]): the same pins, clusters and behaviour as the
/// key-free maps in maps.dart, plus satellite imagery. Map loads in the
/// mobile SDKs are free.

const _jordan = LatLng(31.25, 36.2);

/// A calmer Google map for property: shops and transit icons off, so the
/// price pins stand out. Applies to the satellite view's labels too.
const _lightStyle = '''
[
  {"featureType":"poi.business","stylers":[{"visibility":"off"}]},
  {"featureType":"transit","elementType":"labels.icon","stylers":[{"visibility":"off"}]}
]''';

/// The street map in the dark theme, in the app's own dark greens.
const _darkStyle = '''
[
  {"elementType":"geometry","stylers":[{"color":"#161616"}]},
  {"elementType":"labels.text.fill","stylers":[{"color":"#a6a6a6"}]},
  {"elementType":"labels.text.stroke","stylers":[{"color":"#0b0b0b"}]},
  {"featureType":"administrative","elementType":"geometry.stroke","stylers":[{"color":"#3a3a3a"}]},
  {"featureType":"poi","elementType":"geometry","stylers":[{"color":"#1c1c1c"}]},
  {"featureType":"poi.business","stylers":[{"visibility":"off"}]},
  {"featureType":"poi.park","elementType":"geometry","stylers":[{"color":"#17221d"}]},
  {"featureType":"road","elementType":"geometry","stylers":[{"color":"#262626"}]},
  {"featureType":"road","elementType":"geometry.stroke","stylers":[{"color":"#111111"}]},
  {"featureType":"road.highway","elementType":"geometry","stylers":[{"color":"#363636"}]},
  {"featureType":"transit","stylers":[{"visibility":"off"}]},
  {"featureType":"water","elementType":"geometry","stylers":[{"color":"#0e1418"}]},
  {"featureType":"water","elementType":"labels.text.fill","stylers":[{"color":"#5f6b72"}]}
]''';

String _style(BuildContext context, MapLayer layer) =>
    layer == MapLayer.map && Theme.of(context).brightness == Brightness.dark ? _darkStyle : _lightStyle;

MapType _type(MapLayer layer) => layer == MapLayer.satellite ? MapType.hybrid : MapType.normal;

/// Draws pins for one map at this screen's density and text size.
MapPinImages _imagesFor(BuildContext context, MapPinImages? current) {
  final dpr = MediaQuery.devicePixelRatioOf(context);
  final scale = MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 1.2);
  final style = context.text.labelMedium!;
  if (current != null && current.devicePixelRatio == dpr && current.textScale == scale && current.textStyle == style) {
    return current;
  }
  return MapPinImages(devicePixelRatio: dpr, textStyle: style, textScale: scale);
}

LatLngBounds _bounds(Iterable<Listing> pins) {
  var south = 90.0, north = -90.0, west = 180.0, east = -180.0;
  for (final l in pins) {
    south = math.min(south, l.lat!);
    north = math.max(north, l.lat!);
    west = math.min(west, l.lng!);
    east = math.max(east, l.lng!);
  }
  return LatLngBounds(southwest: LatLng(south, west), northeast: LatLng(north, east));
}

/// Moves the camera without letting a map that is not laid out yet (no size
/// for bounds) throw.
void _move(GoogleMapController? map, CameraUpdate update, {bool animate = false}) {
  if (map == null) return;
  final done = animate ? map.animateCamera(update) : map.moveCamera(update);
  unawaited(done.catchError((Object _) {}));
}

/// Explore's map on Google: see `ListingsMap`.
class GoogleListingsMap extends ConsumerStatefulWidget {
  const GoogleListingsMap({
    super.key,
    required this.listings,
    required this.lang,
    required this.onSelect,
    this.selected,
    this.focus,
    this.topInset = 0,
    this.bottomInset = 0,
    this.onView,
  });

  final List<Listing> listings;
  final String lang;
  final Listing? selected;
  final ValueChanged<Listing?> onSelect;
  final Listing? focus;
  final double topInset;
  final double bottomInset;
  final ValueChanged<MapView>? onView;

  @override
  ConsumerState<GoogleListingsMap> createState() => _GoogleListingsMapState();
}

class _GoogleListingsMapState extends ConsumerState<GoogleListingsMap> with SingleTickerProviderStateMixin {
  // The phone's own position is shown once the person asked for it.
  bool _here = false;
  GoogleMapController? _map;
  String _fittedFor = '';

  /// The camera's zoom, followed while it moves.
  double _zoom = 7;

  /// The zoom the pins were drawn for: redrawn when the camera settles, not
  /// on every frame of a pinch.
  double _drawnAt = 7;

  MapPinImages? _images;
  final _icons = <String, PinImage>{};
  final _pending = <String>{};

  List<Listing> get _pinned => spreadPins(widget.listings.where((l) => l.hasCoordinates).toList());

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final images = _imagesFor(context, _images);
    if (!identical(images, _images)) {
      _images = images;
      _icons.clear();
      _pending.clear();
    }
  }

  @override
  void didUpdateWidget(GoogleListingsMap old) {
    super.didUpdateWidget(old);
    _fit();
    final f = widget.focus;
    if (f != null && f.hasCoordinates && f.id != old.focus?.id) {
      // The map's padding keeps the pin in the clear space between the
      // header and the cards.
      _move(_map, CameraUpdate.newLatLngZoom(LatLng(f.lat!, f.lng!), math.max(_zoom, 12)), animate: true);
    }
  }

  /// Frames the pins when the set of pins changes (new filters), not on
  /// every rebuild, so the reader's own panning is left alone.
  void _fit() {
    final map = _map;
    if (map == null) return;
    final pins = _pinned;
    final signature = pins.map((l) => l.id).join(',');
    if (signature == _fittedFor) return;
    _fittedFor = signature;
    if (pins.isEmpty) {
      _move(map, CameraUpdate.newLatLngZoom(_jordan, 7));
      return;
    }
    final b = _bounds(pins);
    final tight =
        b.northeast.latitude - b.southwest.latitude < 0.01 && b.northeast.longitude - b.southwest.longitude < 0.01;
    _move(
      map,
      tight
          ? CameraUpdate.newLatLngZoom(
              LatLng(
                (b.northeast.latitude + b.southwest.latitude) / 2,
                (b.northeast.longitude + b.southwest.longitude) / 2,
              ),
              13,
            )
          : CameraUpdate.newLatLngBounds(b, 48),
    );
  }

  Color _colour(Listing l) => MapPins.of(l);

  /// Draws any pins not drawn yet, then shows them.
  void _request(Map<String, Future<PinImage> Function()> wanted) {
    final images = _images;
    final missing = [
      for (final e in wanted.entries)
        if (!_icons.containsKey(e.key) && _pending.add(e.key)) e,
    ];
    if (missing.isEmpty) return;
    unawaited(
      Future.wait([for (final e in missing) e.value().then((img) => MapEntry(e.key, img))]).then((drawn) {
        if (!mounted || !identical(images, _images)) return;
        setState(() {
          _icons.addEntries(drawn);
          _pending.removeAll(drawn.map((e) => e.key));
        });
      }),
    );
  }

  /// What is on screen, padded by half a screen each way so a short pan
  /// finds markers already there. Null until the map first settles.
  LatLngBounds? _region;

  /// The last layout, kept until the zoom, the area, the listings or the
  /// selection change, so a rebuild for any other reason does not redo it.
  List<PinMark> _marks = const [];
  String _laidOutFor = '';

  /// What each marker was last drawn as: a marker that changes (a diamond
  /// becoming its price, a cluster parting) fades in rather than jumping.
  Map<String, PinKind> _drawnKinds = const {};
  Set<String> _fresh = const {};

  /// Listings turning from a diamond into their price (true) or back
  /// (false): drawn through the in-between shapes instead of fading.
  Map<String, bool> _morphs = const {};

  /// In-between shapes drawn for each morph.
  static const _morphSteps = [0.2, 0.4, 0.6, 0.8];

  /// What each marker last showed: kept on screen while its next image is
  /// still being drawn, so a marker never blinks out as it changes.
  final _shown = <String, PinImage>{};

  /// A change waits to start until the images it moves through are drawn
  /// (or for at most [_readyWait]), showing what was there meanwhile, so it
  /// never plays half of it with shapes missing.
  bool _startWhenReady = false;
  Timer? _readyTimer;
  static const _readyWait = Duration(milliseconds: 250);

  /// More than this many changing at once (a big zoom step) fade instead.
  static const _maxMorphs = 40;
  late final AnimationController _appear = AnimationController(vsync: this, duration: const Duration(milliseconds: 280))
    ..addListener(() {
      if (mounted) setState(() {});
    });

  @override
  void dispose() {
    _readyTimer?.cancel();
    _appear.dispose();
    super.dispose();
  }

  Future<void> _readRegion() async {
    final map = _map;
    if (map == null) return;
    try {
      final r = await map.getVisibleRegion();
      if (!mounted) return;
      widget.onView?.call(
        MapView(
          south: r.southwest.latitude,
          west: r.southwest.longitude,
          north: r.northeast.latitude,
          east: r.northeast.longitude,
        ),
      );
      final dLat = (r.northeast.latitude - r.southwest.latitude) / 2;
      final dLng = (r.northeast.longitude - r.southwest.longitude) / 2;
      if (!mounted) return;
      setState(() {
        _region = LatLngBounds(
          southwest: LatLng(r.southwest.latitude - dLat, r.southwest.longitude - dLng),
          northeast: LatLng(r.northeast.latitude + dLat, r.northeast.longitude + dLng),
        );
      });
    } on Object {
      // Not laid out yet: every pin is drawn until it is.
    }
  }

  bool _inRegion(Listing l) {
    final r = _region;
    if (r == null) return true;
    return l.lat! >= r.southwest.latitude &&
        l.lat! <= r.northeast.latitude &&
        l.lng! >= r.southwest.longitude &&
        l.lng! <= r.northeast.longitude;
  }

  List<PinMark> _layout(List<Listing> pins, MapPinImages images) {
    final shown = pins.where(_inRegion).toList();
    final r = _region;
    final signature = [
      _drawnAt.toStringAsFixed(2),
      widget.selected?.id,
      widget.lang,
      if (r != null) '${r.southwest.latitude.toStringAsFixed(3)},${r.northeast.longitude.toStringAsFixed(3)}',
      shown.length,
      shown.map((l) => l.id).join(','),
    ].join('|');
    if (signature == _laidOutFor) return _marks;
    _laidOutFor = signature;
    _marks = layoutPins(
      shown,
      zoom: _drawnAt,
      selectedId: widget.selected?.id,
      labelWidth: (l) => images.priceWidth(l.pinPrice(widget.lang)),
    );
    final kinds = {for (final m in _marks) m.id: m.kind};
    final changed = {
      for (final e in kinds.entries)
        if (_drawnKinds[e.key] != e.value) e.key,
    };
    // A layout redone mid-change (the camera settles in two steps: the zoom,
    // then the area) keeps the changes already under way.
    final running = _appear.isAnimating;
    final morphs = <String, bool>{
      if (running)
        for (final e in _morphs.entries)
          if (kinds[e.key] == (e.value ? PinKind.price : PinKind.diamond)) e.key: e.value,
    };
    for (final id in changed) {
      if (morphs.length >= _maxMorphs || id == widget.selected?.id) continue;
      final before = _drawnKinds[id], now = kinds[id];
      // Diamond to price grows; price back to diamond shrinks: either way
      // one movement rather than one marker swapped for another.
      if (before == PinKind.diamond && now == PinKind.price) morphs[id] = true;
      if (before == PinKind.price && now == PinKind.diamond) morphs[id] = false;
    }
    _morphs = morphs;
    _fresh = {
      if (running)
        for (final id in _fresh)
          if (kinds[id] == _drawnKinds[id]) id,
      ...changed,
    };
    // The first layout appears at once; only changes after it move.
    if (_drawnKinds.isNotEmpty && changed.isNotEmpty && !MediaQuery.disableAnimationsOf(context)) {
      _appear.stop();
      _startWhenReady = true;
      _readyTimer?.cancel();
      _readyTimer = Timer(_readyWait, () {
        if (mounted && _startWhenReady) _start();
      });
    } else if (!running) {
      _fresh = const {};
      _morphs = const {};
    }
    _drawnKinds = kinds;
    return _marks;
  }

  void _start() {
    _readyTimer?.cancel();
    _startWhenReady = false;
    _appear.forward(from: 0);
  }

  /// A cluster opens: the camera frames its listings, or steps in two zoom
  /// levels when they sit almost on one spot.
  void _openCluster(PinMark m) {
    final b = _bounds(m.members);
    final tiny =
        b.northeast.latitude - b.southwest.latitude < 0.002 && b.northeast.longitude - b.southwest.longitude < 0.002;
    _move(
      _map,
      tiny
          ? CameraUpdate.newLatLngZoom(LatLng(m.lat, m.lng), math.min(_zoom + 2, 19))
          : CameraUpdate.newLatLngBounds(b, 72),
      animate: true,
    );
  }

  @override
  Widget build(BuildContext context) {
    final layer = ref.watch(mapLayerProvider);
    final images = _images!;
    final pins = _pinned;
    final marks = _layout(pins, images);
    final l10n = context.l10n;
    final fade = _startWhenReady ? 0.0 : (_appear.isAnimating ? Curves.easeOut.transform(_appear.value) : 1.0);
    final moving = _startWhenReady || _appear.isAnimating;

    final wanted = <String, Future<PinImage> Function()>{};
    String keyFor(PinMark m, {required bool chosen}) {
      switch (m.kind) {
        case PinKind.cluster:
          final colour = MapPins.ofAll(m.members);
          final key = 'c|${m.members.length}|${colour.toARGB32()}';
          wanted[key] = () => images.cluster(m.members.length, colour);
          return key;
        case PinKind.diamond:
          final colour = _colour(m.listing);
          final key = 'd|${colour.toARGB32()}';
          wanted[key] = () => images.diamond(colour);
          return key;
        case PinKind.price:
          final l = m.listing;
          final label = l.pinPrice(widget.lang);
          final bg = _colour(l);
          final key = 'p|$label|${bg.toARGB32()}|$chosen';
          wanted[key] = () => images.price(label, background: bg, foreground: MapPins.textOf(l), selected: chosen);
          return key;
      }
    }

    /// The in-between shape for this frame, when [m] is turning from a
    /// diamond into its price or back, and that shape is drawn.
    PinImage? morphing(PinMark m) {
      final toPrice = _morphs[m.id];
      if (toPrice == null) return null;
      final l = m.listing;
      final label = l.pinPrice(widget.lang);
      final bg = _colour(l);
      final fg = MapPins.textOf(l);
      // Drawn as soon as the change is known, so the first frames have them.
      String keyAt(double t) => 'm|$label|${bg.toARGB32()}|${(t * 100).round()}';
      for (final t in _morphSteps) {
        wanted[keyAt(t)] = () => images.morph(label, background: bg, foreground: fg, t: t);
      }
      if (!moving) return null;
      // How far along from diamond (0) to price (1) this frame is.
      final p = toPrice ? fade : 1 - fade;
      if (p >= 0.9) {
        if (toPrice) return null;
        final key = 'p|$label|${bg.toARGB32()}|false';
        wanted[key] = () => images.price(label, background: bg, foreground: fg, selected: false);
        return _icons[key];
      }
      if (p < 0.1) {
        if (!toPrice) return null;
        final key = 'd|${bg.toARGB32()}';
        wanted[key] = () => images.diamond(bg);
        return _icons[key];
      }
      return _icons[keyAt(_morphSteps.lastWhere((t) => t <= p + 0.1, orElse: () => _morphSteps.first))];
    }

    Marker? marker(PinMark m) {
      final chosen = m.kind != PinKind.cluster && m.listing.id == widget.selected?.id;
      final settled = _icons[keyFor(m, chosen: chosen)];
      final between = morphing(m);
      final img = between ?? settled ?? _shown[m.id];
      if (img == null) return null;
      _shown[m.id] = img;
      final cluster = m.kind == PinKind.cluster;
      return Marker(
        markerId: MarkerId(m.id),
        position: LatLng(m.lat, m.lng),
        icon: img.icon,
        anchor: img.anchor,
        alpha: between != null || !_fresh.contains(m.id) ? 1 : 0.2 + 0.8 * fade,
        consumeTapEvents: true,
        // Prices above diamonds, clusters above both, the chosen one on top.
        zIndexInt: chosen ? 4 : (cluster ? 3 : (m.kind == PinKind.price ? 2 : 1)),
        // Read out by screen readers; never shown, as taps are taken here.
        infoWindow: InfoWindow(
          title: cluster
              ? l10n.mapCluster(m.members.length)
              : '${m.listing.priceText(widget.lang)}, ${m.listing.title(widget.lang)}',
        ),
        onTap: () => cluster ? _openCluster(m) : widget.onSelect(m.listing),
      );
    }

    final markers = <Marker>{for (final m in marks) ?marker(m)};
    if (_startWhenReady && wanted.keys.every(_icons.containsKey)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _startWhenReady) _start();
      });
    }
    if (_shown.length > marks.length * 2 + 64) {
      final live = {for (final m in marks) m.id};
      _shown.removeWhere((id, _) => !live.contains(id));
    }
    _request(wanted);

    return Stack(
      fit: StackFit.expand,
      children: [
        _googleMap(context, layer, markers, pins),
        PositionedDirectional(
          end: locateInset,
          bottom: widget.bottomInset + locateInset,
          child: LocateButton(
            onFound: (at) {
              // Permission is granted by now: Google draws its own blue dot.
              setState(() => _here = true);
              _move(_map, CameraUpdate.newLatLngZoom(LatLng(at.lat, at.lng), 16), animate: true);
            },
          ),
        ),
      ],
    );
  }

  Widget _googleMap(BuildContext context, MapLayer layer, Set<Marker> markers, List<Listing> pins) {
    return GoogleMap(
      myLocationEnabled: _here,
      initialCameraPosition: const CameraPosition(target: _jordan, zoom: 7),
      onMapCreated: (map) {
        _map = map;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _fit();
        });
      },
      mapType: _type(layer),
      style: _style(context, layer),
      // Google's logo and the framing stay clear of the floating controls.
      padding: EdgeInsets.only(top: widget.topInset, bottom: widget.bottomInset),
      markers: markers,
      circles: {
        for (final l in pins.where((l) => !l.isExactLocation))
          Circle(
            circleId: CircleId(l.id),
            center: LatLng(l.lat!, l.lng!),
            radius: Geo.blurRadiusMetres.toDouble(),
            fillColor: _colour(l).withValues(alpha: 0.12),
            strokeColor: _colour(l).withValues(alpha: 0.5),
            strokeWidth: 1,
          ),
      },
      onCameraMove: (camera) => _zoom = camera.zoom,
      onCameraIdle: () {
        if ((_zoom - _drawnAt).abs() > 0.05) setState(() => _drawnAt = _zoom);
        unawaited(_readRegion());
      },
      onTap: (_) => widget.onSelect(null),
      minMaxZoomPreference: const MinMaxZoomPreference(5, 19),
      rotateGesturesEnabled: false,
      tiltGesturesEnabled: false,
      zoomControlsEnabled: false,
      myLocationButtonEnabled: false,
      mapToolbarEnabled: false,
      compassEnabled: false,
      indoorViewEnabled: false,
    );
  }
}

/// A listing's own map on Google: see `LocationPreview`.
class GoogleLocationPreview extends ConsumerStatefulWidget {
  const GoogleLocationPreview({super.key, required this.lat, required this.lng, required this.exact});
  final double lat;
  final double lng;
  final bool exact;

  @override
  ConsumerState<GoogleLocationPreview> createState() => _GoogleLocationPreviewState();
}

class _GoogleLocationPreviewState extends ConsumerState<GoogleLocationPreview> {
  MapPinImages? _images;
  PinImage? _pin;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final images = _imagesFor(context, _images);
    if (identical(images, _images)) return;
    _images = images;
    if (widget.exact) {
      unawaited(
        images.place(MapPins.place).then((pin) {
          if (mounted) setState(() => _pin = pin);
        }),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final layer = ref.watch(mapLayerProvider);
    final at = LatLng(widget.lat, widget.lng);
    final pin = _pin;
    return Stack(
      fit: StackFit.expand,
      children: [
        // A still picture of the map inside the scrolling page: the page
        // scrolls over it, and on Android it is drawn once (lite mode).
        IgnorePointer(
          child: GoogleMap(
            initialCameraPosition: CameraPosition(target: at, zoom: widget.exact ? 16 : 14.6),
            liteModeEnabled: defaultTargetPlatform == TargetPlatform.android,
            mapType: _type(layer),
            style: _style(context, layer),
            markers: {
              if (widget.exact && pin != null)
                Marker(markerId: const MarkerId('place'), position: at, icon: pin.icon, anchor: pin.anchor),
            },
            circles: {
              if (!widget.exact)
                Circle(
                  circleId: const CircleId('area'),
                  center: at,
                  radius: Geo.blurRadiusMetres.toDouble(),
                  fillColor: c.emerald.withValues(alpha: 0.18),
                  strokeColor: c.emerald,
                  strokeWidth: 2,
                ),
            },
            scrollGesturesEnabled: false,
            zoomGesturesEnabled: false,
            rotateGesturesEnabled: false,
            tiltGesturesEnabled: false,
            zoomControlsEnabled: false,
            myLocationButtonEnabled: false,
            mapToolbarEnabled: false,
            compassEnabled: false,
          ),
        ),
        const PositionedDirectional(top: 8, end: 8, child: MapLayerButton()),
      ],
    );
  }
}

/// The listing form's pin picker on Google: see `PinPicker`. The satellite
/// view lets an owner find their own building.
class GooglePinPicker extends ConsumerStatefulWidget {
  const GooglePinPicker({
    super.key,
    required this.initial,
    required this.center,
    required this.onChanged,
    this.centerZoom = 12,
  });
  final LatLngPoint? initial;
  final LatLngPoint center;

  /// How close to look at [center] while no pin is placed: a neighbourhood
  /// closer than a city, a city closer than a governorate.
  final double centerZoom;
  final ValueChanged<LatLngPoint> onChanged;

  @override
  ConsumerState<GooglePinPicker> createState() => _GooglePinPickerState();
}

class _GooglePinPickerState extends ConsumerState<GooglePinPicker> {
  GoogleMapController? _map;
  bool _here = false;
  late LatLngPoint? _pin = widget.initial;
  MapPinImages? _images;
  PinImage? _icon;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final images = _imagesFor(context, _images);
    if (identical(images, _images)) return;
    _images = images;
    unawaited(
      images.place(MapPins.place).then((icon) {
        if (mounted) setState(() => _icon = icon);
      }),
    );
  }

  @override
  void didUpdateWidget(GooglePinPicker old) {
    super.didUpdateWidget(old);
    if (widget.initial != old.initial) _pin = widget.initial;
    if (widget.center != old.center && widget.initial == null) {
      _move(
        _map,
        CameraUpdate.newLatLngZoom(LatLng(widget.center.lat, widget.center.lng), widget.centerZoom),
        animate: true,
      );
    }
  }

  void _set(LatLng p) {
    final point = LatLngPoint(p.latitude, p.longitude);
    setState(() => _pin = point);
    widget.onChanged(point);
  }

  @override
  Widget build(BuildContext context) {
    final layer = ref.watch(pinLayerProvider);
    final start = _pin ?? widget.center;
    final pin = _pin;
    final icon = _icon;
    return Stack(
      fit: StackFit.expand,
      children: [
        GoogleMap(
          myLocationEnabled: _here,
          initialCameraPosition: CameraPosition(
            target: LatLng(start.lat, start.lng),
            zoom: _pin == null ? widget.centerZoom : 17,
          ),
          onMapCreated: (map) => _map = map,
          mapType: _type(layer),
          style: _style(context, layer),
          markers: {
            if (pin != null && icon != null)
              Marker(
                markerId: const MarkerId('pin'),
                position: LatLng(pin.lat, pin.lng),
                icon: icon.icon,
                anchor: icon.anchor,
                draggable: true,
                onDragEnd: _set,
              ),
          },
          // Tap to drop the pin, as on the website; dragging moves it too.
          onTap: _set,
          // Inside a scrolling form, the map takes every touch on it.
          gestureRecognizers: const {Factory<OneSequenceGestureRecognizer>(EagerGestureRecognizer.new)},
          rotateGesturesEnabled: false,
          tiltGesturesEnabled: false,
          zoomControlsEnabled: false,
          myLocationButtonEnabled: false,
          mapToolbarEnabled: false,
          compassEnabled: false,
        ),
        const PositionedDirectional(top: 8, end: 8, child: MapLayerButton(pin: true)),
        PositionedDirectional(
          end: 8,
          bottom: 8,
          child: LocateButton(
            onFound: (at) {
              setState(() => _here = true);
              _move(_map, CameraUpdate.newLatLngZoom(LatLng(at.lat, at.lng), 17), animate: true);
            },
          ),
        ),
      ],
    );
  }
}

/// Whether Google draws the maps here: a key is built in and tiles are on
/// (tests turn tiles off).
bool useGoogleMaps(WidgetRef ref) => ref.watch(googleMapsProvider) && ref.watch(mapTilesProvider);
