/// Telling the listener's voice from the advisor's own, while the advisor is
/// talking.
///
/// The microphone stays open while a reply is read aloud, so the listener
/// can cut in, as in a conversation with a person. It also hears the reply
/// itself coming out of the loudspeaker. What the recogniser makes of that
/// echo is the reply's own words (give or take a letter) and the numbers in
/// it said out loud, so a transcript is the listener's only from where it
/// stops matching the reply: two words in a row that the reply does not
/// contain, or one word that means "stop".
///
/// The same rules run on the website (createEchoFilter in
/// lib/advisor-client.js).
class EchoFilter {
  EchoFilter(String reply) : _reply = {for (final w in _words(reply)) ..._forms(w)};

  final Set<String> _reply;

  /// Where the listener's words start in the transcript, once found. From
  /// then on it stays put: the reply has stopped, and anything after that
  /// point is theirs even when it repeats a word of the reply.
  int? _cut;

  /// True once the listener has cut in.
  bool get interrupted => _cut != null;

  /// The listener's words in [heard], the whole transcript so far; null
  /// while all of it could be the reply heard back.
  String? take(String heard) {
    final words = _words(heard);
    _cut ??= _start(words);
    final cut = _cut;
    if (cut == null) return null;
    return cut >= words.length ? '' : words.sublist(cut).join(' ');
  }

  int? _start(List<String> words) {
    for (var i = 0; i < words.length; i++) {
      if (_isEcho(words[i])) continue;
      if (_stopWords.contains(_norm(words[i]))) return i;
      if (i + 1 < words.length && !_isEcho(words[i + 1])) return i;
    }
    return null;
  }

  bool _isEcho(String word) {
    final forms = _forms(word);
    if (forms.isEmpty) return true;
    for (final f in forms) {
      if (_reply.contains(f) || _spoken.contains(f) || RegExp(r'^[\d.,٫٬%]+$').hasMatch(f)) return true;
    }
    // Heard a letter off ("عبدو" for "عبدون", "flat" for "flats").
    final n = forms.first;
    if (n.length < 4) return false;
    for (final r in _reply) {
      if ((r.length - n.length).abs() <= 1 && r.length >= 4 && _withinOne(n, r)) return true;
    }
    return false;
  }
}

List<String> _words(String text) =>
    text.split(RegExp(r'\s+')).map((w) => w.trim()).where((w) => _norm(w).isNotEmpty).toList();

/// Lower case, no punctuation or Arabic diacritics, and the letters people
/// (and recognisers) write either way made one.
String _norm(String word) => word
    .toLowerCase()
    .replaceAll(RegExp(r'[ً-ٰٟـ]'), '')
    .replaceAll(RegExp(r'[أإآٱ]'), 'ا')
    .replaceAll('ة', 'ه')
    .replaceAll('ى', 'ي')
    .replaceAll('ؤ', 'و')
    .replaceAll('ئ', 'ي')
    .replaceAll(RegExp(r'[^\p{L}\p{N}]', unicode: true), '');

/// A word and the same word without the prefixes Arabic joins to it ("و",
/// "ال", "بال", "لل") or an English plural "s".
Set<String> _forms(String word) {
  final n = _norm(word);
  if (n.isEmpty) return const {};
  final out = {n};
  for (final p in const ['وال', 'بال', 'فال', 'كال', 'لل', 'ال', 'و', 'ب', 'ل', 'ف']) {
    if (n.startsWith(p) && n.length - p.length >= 2) out.add(n.substring(p.length));
  }
  if (n.length > 3 && n.endsWith('s')) out.add(n.substring(0, n.length - 1));
  return out;
}

bool _withinOne(String a, String b) {
  if (a == b) return true;
  if (a.length == b.length) {
    var diff = 0;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i] && ++diff > 1) return false;
    }
    return true;
  }
  final (s, l) = a.length < b.length ? (a, b) : (b, a);
  var i = 0, j = 0, skipped = false;
  while (i < s.length && j < l.length) {
    if (s[i] == l[j]) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

/// Numbers and money as a voice reads them: the reply writes "120,000 JOD",
/// the loudspeaker says "مية وعشرين ألف دينار".
final Set<String> _spoken = {
  for (final w in const [
    // English
    'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty',
    'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'million', 'and', 'point',
    'dinar', 'dinars', 'jod', 'jd', 'percent', 'square', 'metres', 'meters', 'sqm', 'per', 'month', 'night',
    // Arabic, standard and Jordanian
    'صفر', 'واحد', 'وحده', 'اثنين', 'ثنتين', 'اثنتين', 'ثلاث', 'ثلاثه', 'تلات', 'تلاته', 'اربع', 'اربعه', 'خمس',
    'خمسه', 'ست', 'سته', 'سبع', 'سبعه', 'ثمان', 'ثماني', 'ثمانيه', 'تمن', 'تمنيه', 'تسع', 'تسعه', 'عشر', 'عشره',
    'احدعش', 'اطنعش', 'عشرين', 'ثلاثين', 'تلاتين', 'اربعين', 'خمسين', 'ستين', 'سبعين', 'ثمانين', 'تمانين',
    'تسعين', 'ميه', 'مئه', 'مية', 'ميتين', 'مئتين', 'مائه', 'الف', 'الاف', 'الفين', 'مليون', 'ملايين', 'فاصله',
    'دينار', 'دنانير', 'بالميه', 'بالمئه', 'متر', 'مربع', 'شهريا', 'بالشهر', 'لليله', 'بالليله',
  ])
    _norm(w),
};

/// One word that means "stop talking", when the reply does not say it.
final Set<String> _stopWords = {
  for (final w in const [
    'stop',
    'wait',
    'hold',
    'hang',
    'sorry',
    'pause',
    'enough',
    'excuse',
    'وقف',
    'وقفي',
    'اوقف',
    'اوقفي',
    'استني',
    'استنى',
    'استنا',
    'لحظه',
    'خلص',
    'خلاص',
    'اسكت',
    'اسكتي',
    'بكفي',
  ])
    _norm(w),
};
