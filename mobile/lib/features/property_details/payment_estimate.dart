import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../../core/utils/formatters.dart';
import '../../shared/models/listing.dart';

/// "Listed 12 days ago · 29 views · 3 saves": how fresh a listing is and how
/// much interest it has, from the counts the database keeps itself. A count
/// of nothing is left out rather than shown. The website's detailActivity
/// says the same, in the same words.
String activityLine(Listing l, String lang, {DateTime? now}) {
  final ar = lang == 'ar';
  final d = math.max(0, (now ?? DateTime.now()).difference(l.publishedAt ?? l.createdAt).inDays);
  final parts = <String>[
    if (ar)
      d == 0
          ? 'أُضيف اليوم'
          : d == 1
          ? 'أُضيف أمس'
          : d == 2
          ? 'أُضيف قبل يومين'
          : d <= 10
          ? 'أُضيف قبل $d أيام'
          : 'أُضيف قبل $d يوماً'
    else
      d == 0
          ? 'Listed today'
          : d == 1
          ? 'Listed yesterday'
          : 'Listed $d days ago',
  ];
  final views = math.max(0, l.views), saves = math.max(0, l.saves);
  if (views > 0) {
    parts.add(
      ar ? (views == 1 ? 'مشاهدة واحدة' : '${Fmt.number(views)} مشاهدة') : '${Fmt.number(views)} ${views == 1 ? 'view' : 'views'}',
    );
  }
  if (saves > 0) {
    parts.add(
      ar
          ? (saves == 1
                ? 'حفظه شخص واحد'
                : saves == 2
                ? 'حفظه شخصان'
                : saves <= 10
                ? 'حفظه $saves أشخاص'
                : 'حفظه ${Fmt.number(saves)} شخصاً')
          : '${Fmt.number(saves)} ${saves == 1 ? 'save' : 'saves'}',
    );
  }
  return parts.join(' · ');
}

/// The monthly repayment of a loan of [principal] at [ratePercent] a year
/// over [years]: the standard annuity formula, interest-free when the rate is
/// nought.
double monthlyPayment(double principal, double ratePercent, double years) {
  final months = (years * 12).round();
  if (principal <= 0 || months <= 0) return 0;
  final r = ratePercent / 100 / 12;
  if (r == 0) return principal / months;
  return principal * r / (1 - math.pow(1 + r, -months));
}

/// Whether [l] gets a payment estimate: a sale with a published price that
/// is still open.
bool hasPaymentEstimate(Listing l) =>
    l.deal == DealType.sale && !l.priceOnRequest && l.priceJod > 0 && !l.isClosed;

/// What a sale could cost a month with a bank loan, with Jordanian defaults
/// (20% down, 7.5% a year, 25 years) the reader can change. The website's
/// detailPayment works out the same figure.
class PaymentEstimate extends StatefulWidget {
  const PaymentEstimate({super.key, required this.listing});
  final Listing listing;

  static const double defaultDown = 20, defaultRate = 7.5, defaultYears = 25;

  @override
  State<PaymentEstimate> createState() => _PaymentEstimateState();
}

class _PaymentEstimateState extends State<PaymentEstimate> {
  final _down = TextEditingController(text: '20');
  final _rate = TextEditingController(text: '7.5');
  final _years = TextEditingController(text: '25');

  @override
  void dispose() {
    _down.dispose();
    _rate.dispose();
    _years.dispose();
    super.dispose();
  }

  double _read(TextEditingController c, double fallback, double lo, double hi) {
    final v = double.tryParse(c.text.trim());
    return v == null || !v.isFinite ? fallback : v.clamp(lo, hi).toDouble();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final ar = context.lang == 'ar';
    final price = widget.listing.priceJod.toDouble();
    final down = _read(_down, PaymentEstimate.defaultDown, 0, 100);
    final rate = _read(_rate, PaymentEstimate.defaultRate, 0, 30);
    final years = _read(_years, PaymentEstimate.defaultYears, 1, 40);
    final loan = price * (1 - down / 100);
    final monthly = monthlyPayment(loan, rate, years);
    String jod(num v) => ar ? '${Fmt.number(v.round())} د.أ' : '${Fmt.number(v.round())} JOD';

    Widget field(String label, TextEditingController controller, {bool decimal = false}) => Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: context.text.labelSmall?.copyWith(color: c.inkMuted), maxLines: 2),
          const SizedBox(height: Space.xxs),
          TextField(
            controller: controller,
            onChanged: (_) => setState(() {}),
            textDirection: TextDirection.ltr,
            keyboardType: TextInputType.numberWithOptions(decimal: decimal),
            inputFormatters: [
              FilteringTextInputFormatter.allow(RegExp(decimal ? r'[0-9.]' : r'[0-9]')),
              LengthLimitingTextInputFormatter(5),
            ],
            decoration: InputDecoration(
              isDense: true,
              semanticCounterText: label,
              contentPadding: const EdgeInsets.symmetric(horizontal: Space.sm, vertical: Space.sm),
              // The card is already the muted surface: the fields stand out
              // from it as white boxes with an edge.
              filled: true,
              fillColor: c.surface,
              enabledBorder: OutlineInputBorder(borderRadius: Radii.field, borderSide: BorderSide(color: c.border)),
              focusedBorder: OutlineInputBorder(borderRadius: Radii.field, borderSide: BorderSide(color: c.forest, width: 1.5)),
            ),
          ),
        ],
      ),
    );

    return Container(
      padding: const EdgeInsets.all(Space.md),
      decoration: BoxDecoration(
        color: c.surfaceMuted,
        borderRadius: Radii.card,
        border: Border.all(color: c.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            liveRegion: true,
            child: Wrap(
              crossAxisAlignment: WrapCrossAlignment.end,
              spacing: Space.xs,
              children: [
                Text(jod(monthly), style: context.type.priceLarge.copyWith(color: c.forest)),
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Text(ar ? 'شهرياً' : 'a month', style: context.text.bodyMedium?.copyWith(color: c.inkMuted)),
                ),
              ],
            ),
          ),
          const SizedBox(height: Space.xxs),
          Text(
            ar ? 'قرض ${jod(loan)} بعد دفعة أولى ${jod(price - loan)}' : 'A ${jod(loan)} loan after ${jod(price - loan)} down',
            style: context.text.bodySmall?.copyWith(color: c.inkMuted),
          ),
          const SizedBox(height: Space.md),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              field(ar ? 'الدفعة الأولى %' : 'Down payment %', _down),
              const SizedBox(width: Space.xs),
              field(ar ? 'الفائدة السنوية %' : 'Interest rate %', _rate, decimal: true),
              const SizedBox(width: Space.xs),
              field(ar ? 'المدة بالسنوات' : 'Term in years', _years),
            ],
          ),
          const SizedBox(height: Space.sm),
          Text(
            ar
                ? 'تقدير فقط، قبل الرسوم والتأمين. لكل بنك في الأردن نسبته وشروطه، ومنها التمويل الإسلامي بالمرابحة.'
                : 'An estimate only, before fees and insurance. Each bank in Jordan sets its own rate and terms, Islamic murabaha financing included.',
            style: context.text.labelSmall?.copyWith(color: c.inkFaint, height: 1.5),
          ),
        ],
      ),
    );
  }
}
