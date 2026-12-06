/// Telling the listener's voice from the advisor's own, while the advisor is
/// talking.
///
/// The microphone stays open while a reply is read aloud, so the listener
/// can cut in, as in a conversation with a person. It also hears the reply
/// itself coming out of the loudspeaker. What the recogniser makes of that
/// echo is the reply's own words (give or take a letter) and the numbers in
/// it said out loud, so a transcript is the listener's only from where it
/// stops matching the reply: two words in a row that the reply does not
/// contain, or one word that means "stop". "Mm-hm", "yeah", "اه" and the
/// like are a listener following along, not cutting in.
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

  bool _stirring = false;

  /// True once the listener has cut in.
  bool get interrupted => _cut != null;

  /// True when the last transcript had a word that is not the reply's, not
  /// yet enough to cut in: the listener may be starting to talk.
  bool get stirring => _stirring;

  /// More of the reply, written after listening began: the voice reads it
  /// too, so it is heard back too.
  void add(String more) {
    for (final w in _words(more)) {
      _reply.addAll(_forms(w));
    }
  }

  /// The listener's words in [heard], the whole transcript so far; null
  /// while all of it could be the reply heard back.
  String? take(String heard) {
    final words = _words(heard);
    _cut ??= _start(words);
    final cut = _cut;
    _stirring = cut == null && words.any((w) => !_ignored(w));
    if (cut == null) return null;
    return cut >= words.length ? '' : words.sublist(cut).join(' ');
  }

  bool _ignored(String word) => _isEcho(word) || _backchannel.contains(_norm(word));

  int? _start(List<String> words) {
    for (var i = 0; i < words.length; i++) {
      if (_ignored(words[i])) continue;
      if (_stopWords.contains(_norm(words[i]))) return i;
      if (i + 1 < words.length && !_ignored(words[i + 1])) return i;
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
    'no',
    'nope',
    'لا',
    'بس',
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

/// Someone following along: "mm-hm", "yeah", "aha", "اه", "تمام". Heard
/// while the advisor talks, they do not cut in.
final Set<String> _backchannel = {
  for (final w in const [
    'mm',
    'mhm',
    'mmhm',
    'hmm',
    'uh',
    'um',
    'huh',
    'uhhuh',
    'aha',
    'ah',
    'oh',
    'ok',
    'okay',
    'yeah',
    'yes',
    'yep',
    'right',
    'sure',
    'cool',
    'nice',
    'great',
    'wow',
    'اه',
    'اها',
    'ااه',
    'ايوه',
    'ايوا',
    'اي',
    'اكيد',
    'تمام',
    'ماشي',
    'طيب',
    'حلو',
    'زاكي',
    'ممم',
    'امم',
    'يب',
    'نعم',
  ])
    _norm(w),
};

/// How long a pause ends the listener's turn, after [heard]: about a second,
/// as between people, and longer when what they said so far stops on a word
/// that has more to come ("in", "and", "يعني") or is a word or two, which is
/// often someone gathering their thoughts.
Duration endOfTurnPause(String heard) {
  final words = _words(heard);
  if (words.isEmpty) return const Duration(milliseconds: 1800);
  final last = _norm(words.last);
  if (_unfinished.contains(last)) return const Duration(milliseconds: 1900);
  if (words.length <= 2) return const Duration(milliseconds: 1500);
  return const Duration(milliseconds: 1000);
}

/// Whether [heard] stops on a word no sentence ends on ("and", "يعني"):
/// the speaker is most likely still thinking.
bool endsMidThought(String heard) {
  final words = _words(heard);
  return words.isNotEmpty && _unfinished.contains(_norm(words.last));
}

/// Words a sentence does not end on.
final Set<String> _unfinished = {
  for (final w in const [
    // English
    'a', 'an', 'the', 'and', 'or', 'but', 'so', 'because', 'with', 'without', 'in', 'on', 'at', 'to', 'for', 'of',
    'from', 'near', 'by', 'about', 'than', 'that', 'which', 'like', 'um', 'uh', 'er', 'hmm', 'my', 'some', 'under',
    'over', 'around', 'between', 'is', 'are', 'i', 'want', 'need', 'maybe', 'also', 'if',
    // Arabic, standard and Jordanian
    'و', 'او', 'بس', 'يعني', 'في', 'فيه', 'من', 'على', 'عن', 'مع', 'ب', 'ل', 'الى', 'لل', 'عشان', 'لانه', 'اللي',
    'انه', 'بدي', 'بدنا', 'كمان', 'اذا', 'لو', 'ام', 'امم', 'اه', 'هاي', 'هاد', 'هذا', 'هذه', 'تبع', 'جنب', 'قريب',
    'حوالي', 'اقل', 'اكثر', 'تحت', 'فوق', 'بين',
  ])
    _norm(w),
};
