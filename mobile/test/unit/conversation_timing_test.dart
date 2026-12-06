import 'package:akarat/features/ai_search/voice/barge_in.dart';
import 'package:akarat/features/ai_search/voice/speaker.dart';
import 'package:flutter_test/flutter_test.dart';

/// How the voice conversation keeps time: it starts reading a sentence as
/// soon as the advisor has written it, ends the reader's turn after a short
/// pause, and tells a reader following along from one cutting in.
void main() {
  group('ReplyFeed', () {
    test('hands out each sentence once it is finished, and never twice', () {
      final feed = ReplyFeed();
      expect(feed.take('I found **two villas**'), isEmpty);
      expect(feed.take('I found **two villas** in Dabouq. Do you'), ['I found two villas in Dabouq.']);
      expect(feed.take('I found **two villas** in Dabouq. Do you want'), isEmpty);
      expect(feed.take('I found **two villas** in Dabouq. Do you want one cheaper?', flush: true), [
        'Do you want one cheaper?',
      ]);
      expect(feed.take('I found **two villas** in Dabouq. Do you want one cheaper?', flush: true), isEmpty);
      expect(feed.text, 'I found two villas in Dabouq. Do you want one cheaper?');
    });

    test('the words before a search go as soon as the search begins', () {
      final feed = ReplyFeed();
      expect(feed.take('تمام، خليني أشوفلك'), isEmpty);
      expect(feed.take('تمام، خليني أشوفلك', flush: true), ['تمام، خليني أشوفلك']);
      expect(feed.take('تمام، خليني أشوفلك\n\nلقيتلك فيلتين بدابوق. بدك'), ['لقيتلك فيلتين بدابوق.']);
    });

    test('a number with a decimal point is not the end of a sentence', () {
      final feed = ReplyFeed();
      expect(feed.take('The yield is about 5.5'), isEmpty);
      expect(feed.take('The yield is about 5.5 percent. That'), ['The yield is about 5.5 percent.']);
    });

    test('a long run with no full stop is not held back for ever', () {
      final feed = ReplyFeed();
      final run = List.filled(30, 'and a garden').join(' ');
      expect(feed.take(run), isNotEmpty);
    });
  });

  test('the first piece read is short; later ones gather what has arrived', () async {
    final q = SpeechQueue()
      ..add('Sure, let me look.')
      ..add('I found two villas in Dabouq.')
      ..add('One has a pool.');
    expect(await q.next(max: 20), 'Sure, let me look.');
    expect(await q.next(), 'I found two villas in Dabouq. One has a pool.');
    q.close();
    expect(await q.next(), isNull);
  });

  test('a cancelled queue says nothing more, and a reader waiting on it is let go', () async {
    final q = SpeechQueue();
    final waiting = q.next();
    q
      ..add('Hello.')
      ..cancel();
    expect(await waiting, isNull);
    q.add('More.');
    expect(await q.next(), isNull);
  });

  group('end of the reader\'s turn', () {
    test('about a second after a finished thought', () {
      expect(endOfTurnPause('find me a villa in Dabouq'), const Duration(milliseconds: 1000));
      expect(endOfTurnPause('بدي شقة بعبدون ثلاث غرف'), const Duration(milliseconds: 1000));
    });

    test('longer mid-thought, or after a word or two', () {
      expect(endOfTurnPause('find me a villa in'), greaterThan(const Duration(milliseconds: 1500)));
      expect(endOfTurnPause('بدي شقة بعبدون و'), greaterThan(const Duration(milliseconds: 1500)));
      expect(endOfTurnPause('بدي شقة يعني'), greaterThan(const Duration(milliseconds: 1500)));
      expect(endOfTurnPause('villas'), greaterThan(const Duration(milliseconds: 1000)));
    });
  });

  group('cutting in', () {
    const reply = 'I found two villas in Dabouq. Do you want something cheaper?';

    test('a listener following along ("mm-hm", "yeah", "اه") does not cut in', () {
      final echo = EchoFilter(reply);
      expect(echo.take('I found two mm hmm yeah okay'), isNull);
      expect(echo.stirring, isFalse);
      expect(EchoFilter('لقيتلك فيلتين بدابوق').take('لقيتلك اه تمام ماشي'), isNull);
    });

    test('a word that is not the answer turns the voice down before it is sure', () {
      final echo = EchoFilter(reply);
      expect(echo.take('I found two villas pizza'), isNull);
      expect(echo.stirring, isTrue);
      expect(echo.take('I found two villas pizza place near me'), 'pizza place near me');
    });

    test('"no" and "لا" are enough to cut in', () {
      expect(EchoFilter(reply).take('I found no'), 'no');
      expect(EchoFilter('لقيتلك فيلتين بدابوق').take('لقيتلك لا'), 'لا');
    });

    test('words of the answer written after listening began are its echo too', () {
      final echo = EchoFilter('I found two villas in Dabouq.')..add('One has a private pool and garden.');
      expect(echo.take('one has a private pool and garden'), isNull);
    });
  });
}
