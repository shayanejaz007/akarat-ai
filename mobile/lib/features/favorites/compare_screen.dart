import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../../core/utils/formatters.dart';
import '../../core/widgets/listing_image.dart';
import '../../shared/models/listing.dart';
import '../../shared/reference/market_data.dart';
import '../property_details/payment_estimate.dart';
import '../property_details/property_details_screen.dart';

/// The most homes compared at once, on the website as in the app.
const int compareMax = 4;

/// One cell of the comparison: what it says, and whether it is the best in
/// its row.
class CompareCell {
  const CompareCell(this.text, {this.best = false});
  final String text;
  final bool best;
}

/// One attribute across every home being compared.
class CompareLine {
  const CompareLine(this.label, this.cells);
  final String label;
  final List<CompareCell> cells;
}

/// The comparison table's rows for [homes], in [lang]. Each row marks its
/// best value (the lowest price, the most space, the most rooms) when the
/// homes differ on it. Rows no home has a value for are left out. The
/// website's compareVals builds the same table.
List<CompareLine> compareLines(List<Listing> homes, String lang, {DateTime? now}) {
  final ar = lang == 'ar';
  const dash = '—';
  final today = now ?? DateTime.now();
  String jod(num v) => ar ? '${Fmt.number(v.round())} د.أ' : '${Fmt.number(v.round())} JOD';
  bool sale(Listing l) => l.deal == DealType.sale && !l.priceOnRequest && l.priceJod > 0;
  final sameDeal = homes.length > 1 && homes.every((h) => h.deal == homes.first.deal);
  // Land and flats are priced per metre on different scales: only ranked
  // between homes of one type.
  final sameType = homes.length > 1 && homes.every((h) => h.propertyType == homes.first.propertyType);

  CompareLine line(String label, String Function(Listing) text, {num? Function(Listing)? score, bool lowWins = false}) {
    final nums = score == null ? const <num?>[] : homes.map(score).toList();
    final valid = nums.whereType<num>().toList();
    num? best;
    if (valid.length >= 2 && valid.reduce(math.min) != valid.reduce(math.max)) {
      best = lowWins ? valid.reduce(math.min) : valid.reduce(math.max);
    }
    return CompareLine(label, [
      for (var i = 0; i < homes.length; i++)
        CompareCell(text(homes[i]).isEmpty ? dash : text(homes[i]), best: best != null && nums[i] == best),
    ]);
  }

  String days(Listing l) {
    final d = math.max(0, today.difference(l.publishedAt ?? l.createdAt).inDays);
    if (ar) {
      return d == 0
          ? 'اليوم'
          : d == 1
          ? 'يوم واحد'
          : d == 2
          ? 'يومان'
          : d <= 10
          ? '$d أيام'
          : '$d يوماً';
    }
    return d == 0 ? 'Today' : (d == 1 ? '1 day' : '$d days');
  }

  final lines = [
    line(
      ar ? 'السعر' : 'Price',
      (l) => l.priceText(lang),
      score: sameDeal ? (l) => l.priceOnRequest || l.priceJod <= 0 ? null : l.priceJod : null,
      lowWins: true,
    ),
    line(
      ar ? 'السعر للمتر' : 'Price per m²',
      (l) => l.pricePerSqm == null
          ? ''
          : (ar ? '${Fmt.number(l.pricePerSqm!)} د.أ/م²' : '${Fmt.number(l.pricePerSqm!)} JOD/m²'),
      score: sameType ? (l) => l.pricePerSqm : null,
      lowWins: true,
    ),
    line(
      ar ? 'القسط الشهري التقديري' : 'Est. monthly payment',
      (l) => sale(l) && !l.isClosed ? jod(monthlyPayment(l.priceJod * 0.8, 7.5, 25)) : '',
      score: (l) => sale(l) && !l.isClosed ? l.priceJod : null,
      lowWins: true,
    ),
    line(ar ? 'نوع العقار' : 'Property type', (l) => Market.type(l.propertyType)?.label(lang) ?? l.propertyType),
    line(
      ar ? 'غرف النوم' : 'Bedrooms',
      (l) => l.bedrooms == null || l.bedrooms == 0 ? '' : '${l.bedrooms}',
      score: (l) => l.bedrooms,
    ),
    line(
      ar ? 'الحمّامات' : 'Bathrooms',
      (l) => l.bathrooms == null || l.bathrooms == 0 ? '' : '${l.bathrooms}',
      score: (l) => l.bathrooms,
    ),
    line(
      ar ? 'المساحة' : 'Floor area',
      (l) => l.areaSqm == null ? '' : Fmt.area(l.areaSqm!, lang: lang),
      score: (l) => l.areaSqm,
    ),
    line(
      ar ? 'مساحة الأرض' : 'Land',
      (l) => l.landSqm == null ? '' : Fmt.area(l.landSqm!, lang: lang),
      score: (l) => l.landSqm,
    ),
    line(ar ? 'الموقع' : 'Location', (l) => l.place(lang).isEmpty ? (ar ? 'الأردن' : 'Jordan') : l.place(lang)),
    line(ar ? 'مدة العرض' : 'On Akarat', days),
    line(ar ? 'المشاهدات' : 'Views', (l) => l.views > 0 ? Fmt.number(l.views) : ''),
    line(
      ar ? 'الحالة' : 'Status',
      (l) => l.isClosed
          ? (l.status == ListingStatus.rented ? (ar ? 'مؤجَّر' : 'Rented') : (ar ? 'مباع' : 'Sold'))
          : (ar ? 'متاح' : 'Available'),
    ),
  ];
  return [
    for (final l in lines)
      if (l.cells.any((c) => c.text != dash)) l,
  ];
}

/// Two to four saved homes side by side. A home can be dropped from the
/// table; dropping down to one closes it.
class CompareScreen extends StatefulWidget {
  const CompareScreen({super.key, required this.homes});
  final List<Listing> homes;

  @override
  State<CompareScreen> createState() => _CompareScreenState();
}

class _CompareScreenState extends State<CompareScreen> {
  late final List<Listing> _homes = [...widget.homes.take(compareMax)];

  static const double _labelWidth = 116;
  static const double _colWidth = 168;

  void _drop(Listing l) {
    if (_homes.length <= 2) {
      Navigator.of(context).pop();
      return;
    }
    setState(() => _homes.remove(l));
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final lang = context.lang;
    final ar = lang == 'ar';
    final lines = compareLines(_homes, lang);
    final width = _labelWidth + _homes.length * _colWidth;

    Widget head(Listing l) => SizedBox(
      width: _colWidth,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(Space.xxs, Space.sm, Space.xs, Space.sm),
        child: Stack(
          children: [
            Semantics(
              button: true,
              label: '${l.title(lang)}, ${l.priceText(lang)}',
              excludeSemantics: true,
              child: InkWell(
                borderRadius: Radii.tile,
                onTap: () => openProperty(context, l),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    ClipRRect(
                      borderRadius: Radii.tile,
                      child: SizedBox(
                        height: 104,
                        width: double.infinity,
                        child: ListingImage(url: l.coverUrl, greyscale: l.isClosed, decodeWidth: 336),
                      ),
                    ),
                    const SizedBox(height: Space.xs),
                    Text(l.title(lang), maxLines: 2, overflow: TextOverflow.ellipsis, style: context.text.titleSmall),
                  ],
                ),
              ),
            ),
            PositionedDirectional(
              top: 4,
              end: 4,
              child: Material(
                color: Colors.white.withValues(alpha: 0.94),
                shape: const CircleBorder(),
                elevation: 2,
                child: IconButton(
                  key: Key('compare-drop-${l.id}'),
                  tooltip: ar ? 'أزل من المقارنة' : 'Remove from comparison',
                  visualDensity: VisualDensity.compact,
                  iconSize: 18,
                  icon: const Icon(Icons.close_rounded, color: Color(0xFF1A1A1A)),
                  onPressed: () => _drop(l),
                ),
              ),
            ),
          ],
        ),
      ),
    );

    Widget row(CompareLine line) => DecoratedBox(
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: c.border)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: _labelWidth,
            child: Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(Space.md, Space.sm, Space.xs, Space.sm),
              child: Text(line.label, style: context.text.labelMedium?.copyWith(color: c.inkMuted)),
            ),
          ),
          for (final cell in line.cells)
            SizedBox(
              width: _colWidth,
              child: Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(Space.xxs, Space.sm, Space.xs, Space.sm),
                child: Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(text: cell.text),
                      if (cell.best)
                        TextSpan(
                          text: ar ? '  · الأفضل' : '  · Best',
                          style: context.text.labelSmall?.copyWith(color: c.emerald, fontWeight: FontWeight.w600),
                        ),
                    ],
                  ),
                  style: context.text.bodyMedium?.copyWith(
                    color: cell.best ? c.emerald : c.ink,
                    fontWeight: cell.best ? FontWeight.w600 : FontWeight.w400,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ),
            ),
        ],
      ),
    );

    return Scaffold(
      appBar: AppBar(title: Text(ar ? 'قارن العقارات' : 'Compare homes')),
      body: ListView(
        padding: EdgeInsets.only(bottom: Space.xxl + MediaQuery.paddingOf(context).bottom),
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SizedBox(
              width: width,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const SizedBox(width: _labelWidth),
                      for (final l in _homes) head(l),
                    ],
                  ),
                  for (final line in lines) row(line),
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.md, Space.md, Space.md, 0),
            child: Text(
              ar
                  ? 'المظلَّل هو الأفضل في كل صف: الأقل سعراً، والأكبر مساحة، والأكثر غرفاً. القسط بدفعة أولى 20% وفائدة 7.5% لمدة 25 سنة، تقدير فقط.'
                  : 'Highlighted values are the best in each row: the lowest price, the most space, the most rooms. Payments assume 20% down, 7.5% interest over 25 years, estimates only.',
              style: context.text.labelSmall?.copyWith(color: c.inkFaint, height: 1.5),
            ),
          ),
        ],
      ),
    );
  }
}
