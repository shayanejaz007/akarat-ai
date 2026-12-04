import '../../core/utils/formatters.dart';
import '../../core/utils/payload_codec.dart';
import '../reference/market_data.dart';

/// Text from a row or a payload, or null when the value is anything else.
/// Rows are written by more than one client over time; a stray `false` where
/// text belongs must not take a whole page of results down with it.
String? _str(Object? v) => v is String ? v : null;

/// Invisible direction marks (U+202A–202E, U+2066–2069) pasted into a title
/// from another app: Flutter lays out Arabic and numbers by itself, and a
/// stray mark only shuffles the words, so they are dropped.
final _directionMarks = RegExp(r'[\u202A-\u202E\u2066-\u2069]');
String? _text(Object? v) => v is String ? v.replaceAll(_directionMarks, '') : null;

/// `deal_type` in Postgres. `daily` is a short stay priced per night
/// (0019_daily_rentals.sql); it has its own tab and never appears in Buy or
/// Rent.
enum DealType {
  sale,
  rent,
  daily;

  static DealType parse(Object? v) => switch (v) {
    'rent' => DealType.rent,
    'daily' => DealType.daily,
    _ => DealType.sale,
  };
}

/// Where a daily rental stands with the admins. Only `approved` is public;
/// the owner sees the rest on their own listing, with the admin's note.
enum DailyReview {
  pending,
  approved,
  rejected,
  suspended;

  static DailyReview? parse(Object? v) => switch (v) {
    'pending' => pending,
    'approved' => approved,
    'rejected' => rejected,
    'suspended' => suspended,
    _ => null,
  };
}

/// `listing_status` in Postgres. Must match the enum exactly: an unknown value
/// is rejected by the database with "invalid input value for enum".
enum ListingStatus {
  draft,
  pending,
  active,
  rejected,
  paused,
  sold,
  rented,
  archived;

  static ListingStatus parse(Object? v) =>
      ListingStatus.values.firstWhere((s) => s.name == v, orElse: () => ListingStatus.draft);

  /// What the public read policy (0011_sold_visible.sql) returns.
  static const public = [active, sold, rented];

  /// No longer available, but still shown, greyed and marked.
  bool get isClosed => this == sold || this == rented;
}

/// Added by migration 0010. Null on a row means the column is absent, i.e.
/// that migration has not run on the database the row came from.
enum LocationPrecision {
  exact,
  approximate;

  static LocationPrecision? parse(Object? v) => switch (v) {
    'exact' => exact,
    'approximate' => approximate,
    _ => null,
  };
}

enum MediaKind { image, video }

/// One photo or clip in Storage. Entries written before video existed have no
/// `type` and are images; a URL ending in a video extension is a video
/// whatever it claims, as on the website.
class MediaItem {
  const MediaItem({required this.url, this.path, this.kind = MediaKind.image});

  final String url;

  /// Storage path under the `listing-photos` bucket, `<owner_id>/<file>`.
  final String? path;
  final MediaKind kind;

  bool get isVideo => kind == MediaKind.video;

  static final _videoExt = RegExp(r'\.(mp4|webm|mov|m4v)(\?|#|$)', caseSensitive: false);

  static MediaItem? fromJson(Object? json) {
    if (json is! Map) return null;
    final url = json['url'];
    if (url is! String || url.isEmpty) return null;
    final isVideo = json['type'] == 'video' || _videoExt.hasMatch(url);
    return MediaItem(
      url: url,
      path: json['path'] is String ? json['path'] as String : null,
      kind: isVideo ? MediaKind.video : MediaKind.image,
    );
  }

  Map<String, Object?> toJson() => {'url': url, 'path': path, 'type': isVideo ? 'video' : 'image'};
}

class ListingContact {
  const ListingContact({this.phone = '', this.whatsapp = false, this.messaging = false});

  final String phone;
  final bool whatsapp;
  final bool messaging;

  bool get hasPhone => phone.trim().isNotEmpty;

  static ListingContact fromJson(Object? json) {
    if (json is! Map) return const ListingContact();
    return ListingContact(
      phone: _str(json['phone'])?.trim() ?? '',
      whatsapp: json['whatsapp'] == true,
      messaging: json['messaging'] == true,
    );
  }

  Map<String, Object?> toJson() => {'phone': phone.trim(), 'whatsapp': whatsapp, 'messaging': messaging};
}

/// The decompressed `payload_gz` blob.
class ListingPayload {
  const ListingPayload({
    this.descriptionEn = '',
    this.descriptionAr = '',
    this.amenities = const [],
    this.media = const [],
    this.contact = const ListingContact(),
  });

  final String descriptionEn;
  final String descriptionAr;
  final List<String> amenities;

  /// Stored under the key `images`, which predates video.
  final List<MediaItem> media;
  final ListingContact contact;

  static ListingPayload fromJson(Map<String, Object?> json) {
    final images = json['images'];
    final amenities = json['amenities'];
    return ListingPayload(
      descriptionEn: _text(json['description_en']) ?? '',
      descriptionAr: _text(json['description_ar']) ?? '',
      amenities: amenities is List ? amenities.whereType<String>().toList() : const [],
      media: images is List ? images.map(MediaItem.fromJson).whereType<MediaItem>().toList() : const [],
      contact: ListingContact.fromJson(json['contact']),
    );
  }

  /// Same keys, same shape as the website's listing form writes.
  Map<String, Object?> toJson() => {
    'amenities': amenities,
    'description_en': descriptionEn.trim(),
    'description_ar': descriptionAr.trim(),
    'images': media.map((m) => m.toJson()).toList(),
    'contact': contact.toJson(),
  };
}

/// One row of `public.properties`, payload unpacked.
class Listing {
  const Listing({
    required this.id,
    required this.ownerId,
    required this.status,
    required this.deal,
    required this.propertyType,
    required this.priceJod,
    required this.titleEn,
    required this.createdAt,
    this.priceOnRequest = false,
    this.qualityScore,
    this.titleAr,
    this.cityId,
    this.neighborhoodId,
    this.lat,
    this.lng,
    this.bedrooms,
    this.bathrooms,
    this.areaSqm,
    this.landSqm,
    this.yearBuilt,
    this.verified = false,
    this.featured = false,
    this.payload = const ListingPayload(),
    this.updatedAt,
    this.publishedAt,
    this.locationPrecision,
    this.address,
    this.maxGuests,
    this.minNights,
    this.dailyReview,
    this.dailyReviewNote,
    this.views = 0,
    this.saves = 0,
  });

  final String id;
  final String ownerId;
  final ListingStatus status;
  final DealType deal;
  final String propertyType;
  final String? cityId;
  final String? neighborhoodId;

  /// The PUBLISHABLE point. Exact only when [locationPrecision] is exact;
  /// otherwise displaced by up to 300 m. Never assume it is the building.
  final double? lat;
  final double? lng;
  final int priceJod;

  /// The owner publishes no price (migration 0025); [priceJod] is then 0.
  /// Never true for a daily rental, which is booked at its nightly price.
  final bool priceOnRequest;

  /// How complete the listing is, 0–100 (lib/listing-score.js on the
  /// website's server). Null until it has been scored.
  final int? qualityScore;
  final int? bedrooms;
  final int? bathrooms;
  final int? areaSqm;
  final int? landSqm;
  final int? yearBuilt;
  final String titleEn;
  final String? titleAr;
  final bool verified;
  final bool featured;
  final ListingPayload payload;
  final DateTime createdAt;
  final DateTime? updatedAt;
  final DateTime? publishedAt;
  final LocationPrecision? locationPrecision;

  /// Published only alongside an exact pin.
  final String? address;

  /// Daily rentals only: how many it sleeps, the shortest stay, and the
  /// admins' review with the reason they gave.
  final int? maxGuests;
  final int? minNights;
  final DailyReview? dailyReview;
  final String? dailyReviewNote;

  /// How many times the listing was opened, and how many people saved it
  /// (`properties.views` and `.saves`, counted by the database itself).
  final int views;
  final int saves;

  bool get isClosed => status.isClosed;
  bool get isRent => deal == DealType.rent;
  bool get isDaily => deal == DealType.daily;

  /// The shortest stay a daily rental takes; one night when unstated.
  int get minimumNights => (minNights ?? 1).clamp(1, 30);
  bool get hasCoordinates => lat != null && lng != null;
  bool get isExactLocation => locationPrecision == LocationPrecision.exact;

  /// Arabic content from the database wins; with no Arabic value the English
  /// one is shown — never a machine translation of it.
  String title(String lang) {
    final ar = titleAr?.trim() ?? '';
    final en = titleEn.trim();
    if (lang == 'ar') return ar.isNotEmpty ? ar : en;
    return en.isNotEmpty ? en : ar;
  }

  String description(String lang) {
    final en = payload.descriptionEn.trim();
    final ar = payload.descriptionAr.trim();
    if (lang == 'ar') return ar.isNotEmpty ? ar : en;
    return en.isNotEmpty ? en : ar;
  }

  String place(String lang) => Market.placeLabel(cityId, neighborhoodId, lang);

  /// The first photograph; a card is a still frame, so a leading video clip
  /// is skipped rather than shown as a broken image.
  String? get coverUrl {
    for (final m in payload.media) {
      if (!m.isVideo) return m.url;
    }
    return null;
  }

  List<MediaItem> get media => payload.media;

  /// Days since the listing last changed, which is what "listed N days ago"
  /// means on the website's search results.
  DateTime get freshness => updatedAt ?? publishedAt ?? createdAt;

  /// Listed in the last seven days and still open: cards flag it "New".
  bool isNewAt(DateTime now) => !isClosed && now.difference(publishedAt ?? createdAt).inDays < 7;
  bool get isNew => isNewAt(DateTime.now());

  /// The asking price per square metre, for a sale with a published price
  /// and a size: what buyers in Jordan compare on. Built area, or the land
  /// for a plot.
  int? get pricePerSqm {
    final size = areaSqm ?? landSqm;
    if (isRent || isDaily || priceOnRequest || priceJod <= 0 || size == null || size <= 0) return null;
    return (priceJod / size).round();
  }

  static int? _int(Object? v) => switch (v) {
    final int i => i,
    final num n => n.round(),
    final String s => int.tryParse(s),
    _ => null,
  };

  static double? _double(Object? v) => switch (v) {
    final num n => n.toDouble(),
    final String s => double.tryParse(s),
    _ => null,
  };

  static DateTime? _date(Object? v) => v is String ? DateTime.tryParse(v) : null;

  factory Listing.fromRow(Map<String, Object?> row) {
    final unpacked = PayloadCodec.unpack(_str(row['payload_gz']));
    return Listing(
      id: row['id']! as String,
      ownerId: _str(row['owner_id']) ?? '',
      status: ListingStatus.parse(row['status']),
      deal: DealType.parse(row['deal']),
      propertyType: _str(row['property_type']) ?? '',
      cityId: _str(row['city_id']),
      neighborhoodId: _str(row['neighborhood_id']),
      lat: _double(row['lat']),
      lng: _double(row['lng']),
      priceJod: _int(row['price_jod']) ?? 0,
      priceOnRequest: row['price_on_request'] == true && row['deal'] != 'daily',
      qualityScore: _int(row['quality_score']),
      bedrooms: _int(row['bedrooms']),
      bathrooms: _int(row['bathrooms']),
      areaSqm: _int(row['area_sqm']),
      landSqm: _int(row['land_sqm']),
      yearBuilt: _int(row['year_built']),
      titleEn: _text(row['title_en']) ?? '',
      titleAr: _text(row['title_ar']),
      verified: row['verified'] == true,
      featured: row['featured'] == true,
      payload: ListingPayload.fromJson(unpacked),
      createdAt: _date(row['created_at']) ?? DateTime.fromMillisecondsSinceEpoch(0),
      updatedAt: _date(row['updated_at']),
      publishedAt: _date(row['published_at']),
      locationPrecision: LocationPrecision.parse(row['location_precision']),
      address: _str(row['address']),
      maxGuests: _int(row['max_guests']),
      minNights: _int(row['min_nights']),
      dailyReview: DailyReview.parse(row['daily_review']),
      dailyReviewNote: _str(row['daily_review_note']),
      views: _int(row['views']) ?? 0,
      saves: _int(row['saves']) ?? 0,
    );
  }

  /// This listing drawn at another point: for a map, never saved.
  Listing at(double lat, double lng) => _copy(lat: lat, lng: lng);

  Listing copyWith({ListingStatus? status}) => _copy(status: status);

  Listing _copy({ListingStatus? status, double? lat, double? lng}) => Listing(
    id: id,
    ownerId: ownerId,
    status: status ?? this.status,
    deal: deal,
    propertyType: propertyType,
    priceJod: priceJod,
    priceOnRequest: priceOnRequest,
    qualityScore: qualityScore,
    titleEn: titleEn,
    titleAr: titleAr,
    createdAt: createdAt,
    cityId: cityId,
    neighborhoodId: neighborhoodId,
    lat: lat ?? this.lat,
    lng: lng ?? this.lng,
    bedrooms: bedrooms,
    bathrooms: bathrooms,
    areaSqm: areaSqm,
    landSqm: landSqm,
    yearBuilt: yearBuilt,
    verified: verified,
    featured: featured,
    payload: payload,
    updatedAt: updatedAt,
    publishedAt: publishedAt,
    locationPrecision: locationPrecision,
    address: address,
    maxGuests: maxGuests,
    minNights: minNights,
    dailyReview: dailyReview,
    dailyReviewNote: dailyReviewNote,
    views: views,
    saves: saves,
  );
}

/// A listing's price as people read it: "Price on request" when the owner
/// chose not to publish one, otherwise the figure with its period.
extension ListingPrice on Listing {
  String priceText(String lang) =>
      priceOnRequest ? priceOnRequestText(lang) : Fmt.price(priceJod, lang: lang, rent: isRent, night: isDaily);

  /// For a map pin: short, and still says there is no published price.
  String pinPrice(String lang) => priceOnRequest
      ? (lang == 'ar' ? 'عند الطلب' : 'On request')
      : Fmt.compactPrice(priceJod, lang: lang, currency: false);
}

String priceOnRequestText(String lang) => lang == 'ar' ? 'السعر عند الطلب' : 'Price on request';
