import 'package:akarat/features/ai_search/voice/barge_in.dart';
import 'package:flutter_test/flutter_test.dart';

/// Telling the reader's voice from the advisor's own while it talks: the
/// reply heard back through the loudspeaker never counts as the reader.
void main() {
  const reply = 'هلا! لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك. أحسن وحدة سعرها 120,000 دينار. بتحب أحجزلك معاينة؟';

  test('the reply heard back is not the reader, even with its numbers said aloud', () {
    final echo = EchoFilter(reply);
    expect(echo.take('هلا لقيتلك ثلاث شقق بعبدون'), isNull);
    expect(echo.take('هلا لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك احسن وحده سعرها مية وعشرين الف دينار'), isNull);
    expect(echo.interrupted, isFalse);
  });

  test('a letter off is still the echo', () {
    final echo = EchoFilter('I found three flats in Abdoun within your budget');
    expect(echo.take('I found three flat in Abdou within your budget'), isNull);
  });

  test('two new words in a row are the reader, from the first of them', () {
    final echo = EchoFilter(reply);
    expect(echo.take('هلا لقيتلك ثلاث شقق بدي فيلا بدابوق'), 'بدي فيلا بدابوق');
    expect(echo.interrupted, isTrue);
    // From then on the cut stays put, even for words the reply has.
    expect(echo.take('هلا لقيتلك ثلاث شقق بدي فيلا بدابوق ضمن ميزانيتك'), 'بدي فيلا بدابوق ضمن ميزانيتك');
  });

  test('one stray word is not an interruption; one word meaning stop is', () {
    final echo = EchoFilter(reply);
    expect(echo.take('هلا لقيتلك كتير ثلاث شقق'), isNull);
    expect(echo.take('هلا لقيتلك ثلاث شقق استني'), 'استني');
    expect(EchoFilter('Here are three flats').take('here are three wait'), 'wait');
  });

  test('a stop word the reply itself says is still the echo', () {
    final echo = EchoFilter('Wait until the owner replies, then book a viewing.');
    expect(echo.take('wait until the owner replies'), isNull);
  });
}
