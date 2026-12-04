import 'package:akarat/features/ai_search/voice/speaker.dart';
import 'package:flutter_test/flutter_test.dart';

/// How the advisor's replies are cut for the neural voice: a short first
/// piece so it starts talking quickly, pieces cut between sentences, and
/// nothing lost on the way.
void main() {
  const reply = 'هلا! لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك. '
      'أحسن وحدة فيها ثلاث غرف نوم وبلكونة كبيرة، سعرها حوالي مية وعشرين ألف دينار. '
      'بتحب أحجزلك معاينة؟ أو بدك أدوّرلك بخلدا كمان؟';

  String squash(String s) => s.replaceAll(RegExp(r'\s+'), ' ').trim();

  test('the first piece is short and nothing is lost', () {
    final parts = speechChunks(reply);
    expect(parts.length, greaterThanOrEqualTo(2));
    expect(parts.first.length, lessThanOrEqualTo(160));
    expect(squash(parts.join(' ')), squash(reply));
  });

  test('pieces end at a sentence', () {
    for (final p in speechChunks(reply)) {
      expect(p, matches(RegExp(r'[.!?؟]$')));
    }
  });

  test('one endless sentence is still cut, at a space', () {
    final long = List.generate(120, (i) => 'word$i').join(' ');
    final parts = speechChunks(long);
    expect(parts.length, greaterThan(1));
    for (final p in parts) {
      expect(p.length, lessThanOrEqualTo(360));
      expect(p, isNot(startsWith(' ')));
    }
    expect(parts.join(' '), long);
  });

  test('empty text has nothing to say', () {
    expect(speechChunks('   '), isEmpty);
  });
}
