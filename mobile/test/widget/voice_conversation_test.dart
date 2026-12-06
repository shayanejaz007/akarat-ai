import 'dart:async';

import 'package:akarat/features/advisor/advisor_controller.dart';
import 'package:akarat/features/advisor/voice_conversation.dart';
import 'package:akarat/features/ai_hub/ai_hub_screen.dart';
import 'package:akarat/features/ai_search/voice/speaker.dart';
import 'package:akarat/features/ai_search/voice/speech_service.dart';
import 'package:akarat/features/assistant/assistant_stream.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import '../support/assistant_fakes.dart';
import '../support/fakes.dart';
import '../support/harness.dart';

/// The orb breathes while the conversation is open, so the screen never
/// "settles": step time forward instead.
Future<void> step(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

List<StreamEvent> _answer(String message) {
  final arabic = arabicShare(message) > 0.3;
  return [
    {'t': 'status', 's': 'akarat_search'},
    {'t': 'text', 'd': arabic ? 'لقيتلك **فيلتين** بدابوق' : 'I found **two villas** in Dabouq'},
    {
      't': 'cite',
      'n': [1],
    },
    {'t': 'text', 'd': arabic ? '. بدك أرخص؟' : '. Do you want something cheaper?'},
    {'t': 'done', 'transcript': 't1'},
  ];
}

/// Turns the reader was asked for, not counting the listening done while an
/// answer is read (for the reader to cut in).
int _turns(FakeSpeechService speech) => speech.keptOpen.where((open) => !open).length;

Future<List<Override>> _deps(FakeAdvisorApi api, FakeSpeechService speech, FakeSpeaker speaker) async => [
  ...await TestDeps(speech: speech, speaker: speaker).overrides(),
  advisorApiProvider.overrideWithValue(api),
];

void main() {
  test('a reply is said without its markup, citations, tables or links', () {
    expect(
      speakable(
        '**Found 3** apartments${citeMarker([1, 2])} in Abdoun.\n\n- First: 85,000 JOD\n'
        '| a | b |\n|---|---|\nSee https://example.com/x now',
      ),
      'Found 3 apartments in Abdoun.\nFirst: 85,000 JOD\nSee now',
    );
    final long = List.filled(40, 'This sentence is about a flat in Amman.').join(' ');
    final cut = speakable(long, max: 200);
    expect(cut.length, lessThanOrEqualTo(200));
    expect(cut.endsWith('.'), isTrue);
  });

  test('the voice follows the language of the reply, Jordanian Arabic first', () {
    expect(arabicShare('لقيتلك شقتين بعبدون'), greaterThan(0.9));
    expect(arabicShare('Two flats in Abdoun'), 0);
    expect(pickVoiceLanguage(['en-US', 'ar-SA', 'ar-JO'], 'ar'), 'ar-JO');
    expect(pickVoiceLanguage(['en-GB', 'ar-001'], 'ar'), 'ar-001');
    expect(pickVoiceLanguage(['en_GB', 'fr-FR'], 'en'), 'en_GB');
    expect(pickVoiceLanguage(['en-US'], 'ar'), isNull);
  });

  group('Voice conversation', () {
    testWidgets('hears a question, asks the advisor, reads the answer, then listens again', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      expect(find.text('Listening…'), findsOneWidget);
      expect(speech.listenedIn, ['en_US']);
      // The voice was got ready as the conversation opened, before any reply.
      expect(speaker.prepared, 1);

      speech.say('find me a villa in Dabouq', done: true);
      await step(tester);
      // Asked as a spoken turn, so the advisor answers briefly, to be heard.
      expect(api.asked.single.message, 'find me a villa in Dabouq');
      expect(api.spoken, [true]);
      // Read aloud as plain words, in the reply's language, and shown too.
      expect(speaker.said.single, (text: 'I found two villas in Dabouq. Do you want something cheaper?', lang: 'en'));
      expect(find.text('Speaking…'), findsOneWidget);
      expect(find.text('find me a villa in Dabouq'), findsOneWidget);
      expect(find.text('I found two villas in Dabouq. Do you want something cheaper?'), findsOneWidget);
      // The microphone stays open while the answer is read, for the reader
      // to cut in.
      expect(speech.keptOpen, [false, true]);

      speaker.hold!.complete();
      await step(tester);
      expect(find.text('Listening…'), findsOneWidget);
      expect(_turns(speech), 2);
    });

    testWidgets('starts reading the first sentence while the rest is still being written', (tester) async {
      final api = FakeAdvisorApi(_answer)..hold = Completer<void>();
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa in Dabouq', done: true);
      // Looked at before the writing has paused long enough for its last
      // sentence to go too.
      await tester.pump(const Duration(milliseconds: 200));
      // The answer is not finished, and its first sentence is being said.
      expect(speaker.pieces, ['I found two villas in Dabouq.']);
      expect(find.text('Speaking…'), findsOneWidget);
      expect(speech.keptOpen, [false, true]);

      api.hold!.complete();
      await step(tester);
      expect(speaker.pieces, ['I found two villas in Dabouq.', 'Do you want something cheaper?']);
      expect(speaker.said.single.text, 'I found two villas in Dabouq. Do you want something cheaper?');
    });

    testWidgets('what the advisor says before it searches is heard while it searches', (tester) async {
      final api = FakeAdvisorApi(
        (_) => [
          {'t': 'text', 'd': 'Sure, let me look'},
          {'t': 'status', 's': 'akarat_search'},
          {'t': 'text', 'd': '\n\nI found two villas in Dabouq.'},
          {'t': 'done', 'transcript': 't1'},
        ],
      )..hold = Completer<void>();
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa in Dabouq', done: true);
      await tester.pump(const Duration(milliseconds: 200));
      expect(speaker.pieces, ['Sure, let me look']);
      api.hold!.complete();
      await step(tester);
      expect(speaker.pieces, ['Sure, let me look', 'I found two villas in Dabouq.']);
    });

    testWidgets('a finished sentence followed by a pause in the writing is said without waiting for more', (
      tester,
    ) async {
      final api = FakeAdvisorApi(
        (_) => [
          {'t': 'text', 'd': 'Sure, let me look.'},
          {'t': 'done', 'transcript': 't1'},
        ],
      )..hold = Completer<void>();
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa in Dabouq', done: true);
      await tester.pump(const Duration(milliseconds: 200));
      expect(speaker.pieces, isEmpty, reason: 'more may follow straight away');
      await step(tester);
      expect(speaker.pieces, ['Sure, let me look.']);
      api.hold!.complete();
      await step(tester);
    });

    testWidgets('a pause of about a second ends the question, without waiting on the recogniser', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      // Stopped mid-thought: given longer.
      speech.say('find me a villa in');
      await tester.pump(const Duration(milliseconds: 1200));
      expect(api.asked, isEmpty);
      speech.say('find me a villa in Dabouq');
      await tester.pump(const Duration(milliseconds: 600));
      expect(api.asked, isEmpty);
      await tester.pump(const Duration(milliseconds: 500));
      await step(tester);
      expect(api.asked.single.message, 'find me a villa in Dabouq');
    });

    testWidgets('a stray word turns the voice down, and it comes back up', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      speech.say('I found two villas pizza');
      await tester.pump(const Duration(milliseconds: 100));
      expect(speaker.ducked, isTrue);
      expect(speaker.stops, 0);
      await tester.pump(const Duration(milliseconds: 1500));
      expect(speaker.ducked, isFalse);
      expect(find.text('Speaking…'), findsOneWidget);
    });

    testWidgets('a question asked over an answer still being written waits for it', (tester) async {
      final api = FakeAdvisorApi(_answer)..hold = Completer<void>();
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await tester.pump(const Duration(milliseconds: 200));
      expect(speaker.pieces, ['I found two villas in Dabouq.']);
      speech.say('I found two villas show me flats in Abdoun', done: true);
      await step(tester);
      expect(speaker.stops, greaterThan(0));
      // Not asked until the first answer is complete, so it is remembered.
      expect(api.asked, hasLength(1));
      api
        ..hold!.complete()
        ..hold = null;
      await step(tester);
      expect(api.asked.map((a) => a.message), ['find me a villa', 'show me flats in Abdoun']);
      expect(api.asked.last.transcript, 't1');
    });

    testWidgets('speaks Arabic when asked in Arabic', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      await tester.tap(find.text('I’m speaking English'));
      await step(tester);
      expect(find.text('I’m speaking Arabic'), findsOneWidget);
      expect(speech.listenedIn.last, 'ar_JO');

      speech.say('بدي فيلا بدابوق', done: true);
      await step(tester);
      expect(speaker.said.single, (text: 'لقيتلك فيلتين بدابوق. بدك أرخص؟', lang: 'ar'));
    });

    testWidgets('bilingual listening: no language to choose, and the answer follows the language spoken', (
      tester,
    ) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService(bilingual: true);
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      expect(find.text('I’m speaking English'), findsNothing);
      expect(find.text('I’m speaking Arabic'), findsNothing);
      expect(find.text('Arabic or English'), findsOneWidget);
      expect(speech.listenedIn, [bilingualLocale]);

      speech.say('بدي فيلا بدابوق', done: true);
      await step(tester);
      expect(speaker.said.single, (text: 'لقيتلك فيلتين بدابوق. بدك أرخص؟', lang: 'ar'));
      speaker.hold!.complete();
      await step(tester);

      // Then English, with nothing switched.
      speaker.hold = Completer<void>();
      speech.say('and in Abdoun?', done: true);
      await step(tester);
      expect(speaker.said.last, (text: 'I found two villas in Dabouq. Do you want something cheaper?', lang: 'en'));
      expect(speech.listenedIn.toSet(), {bilingualLocale});
      speaker.hold!.complete();
      await step(tester);
    });

    testWidgets('closing the conversation lets go of the microphone', (tester) async {
      final speech = FakeSpeechService(bilingual: true);
      await pumpScreen(
        tester,
        const VoiceConversation(),
        overrides: await _deps(FakeAdvisorApi(_answer), speech, FakeSpeaker()),
      );
      await step(tester);
      await tester.tap(find.byTooltip('End voice conversation'));
      await step(tester);
      expect(speech.closed, 1);
    });

    testWidgets('a phone with no voice for the language shows the answer and waits', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker(result: SpeakResult.noVoice);
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      expect(find.text('I found two villas in Dabouq. Do you want something cheaper?'), findsOneWidget);
      expect(find.textContaining('no voice for this language'), findsOneWidget);
      expect(find.text('Tap the circle to speak'), findsOneWidget);
      expect(_turns(speech), 1);

      await tester.tap(find.bySemanticsLabel('Start speaking'));
      await step(tester);
      expect(find.text('Listening…'), findsOneWidget);
      expect(_turns(speech), 2);
    });

    testWidgets('tapping the orb while the answer is read interrupts it and listens', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      expect(find.text('Speaking…'), findsOneWidget);

      await tester.tap(find.bySemanticsLabel('Interrupt and speak'));
      await step(tester);
      expect(speaker.stops, greaterThan(0));
      expect(find.text('Listening…'), findsOneWidget);
      expect(_turns(speech), 2);
    });

    testWidgets('talking over the answer stops it, and what was said is the next question', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      expect(find.text('Speaking…'), findsOneWidget);
      expect(speech.keptOpen.last, isTrue);

      // The answer heard back through the loudspeaker is not the reader.
      speech.say('I found two villas in Dabouq do you want');
      await step(tester);
      expect(find.text('Speaking…'), findsOneWidget);
      expect(speaker.stops, 0);

      // New words are: the voice stops, and the reader has the floor.
      speech.say('I found two villas in Dabouq do you want show me apartments instead');
      await step(tester);
      expect(speaker.stops, 1);
      expect(find.text('Listening…'), findsOneWidget);
      expect(find.text('show me apartments instead'), findsOneWidget);

      speech.say('I found two villas in Dabouq do you want show me apartments instead in Abdoun', done: true);
      await step(tester);
      expect(api.asked.last.message, 'show me apartments instead in Abdoun');
    });

    testWidgets('one word that means stop is enough to cut in', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      await tester.tap(find.text('I’m speaking English'));
      await step(tester);
      speech.say('بدي فيلا بدابوق', done: true);
      await step(tester);
      expect(find.text('Speaking…'), findsOneWidget);
      speech.say('لقيتلك فيلتين استني');
      await step(tester);
      expect(speaker.stops, 1);
      expect(find.text('Listening…'), findsOneWidget);
    });

    testWidgets('when the recogniser stops by itself mid-answer, it listens on', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      expect(speech.keptOpen, [false, true]);
      speech.end();
      await step(tester);
      expect(speech.keptOpen, [false, true, true]);
      expect(find.text('Speaking…'), findsOneWidget);
      expect(speaker.stops, 0);
    });

    testWidgets('a refused microphone is explained, and silence is not an error', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final denied = FakeSpeechService(ready: false, failure: SpeechFailure.denied);
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, denied, FakeSpeaker()));
      await step(tester);
      expect(find.textContaining('Microphone access is off'), findsOneWidget);
      expect(find.text('Tap the circle to speak'), findsOneWidget);
      expect(api.asked, isEmpty);
    });

    testWidgets('silence pauses without a complaint', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, FakeSpeaker()));
      await step(tester);
      speech.fail(SpeechFailure.noSpeech);
      await step(tester);
      expect(find.text('Tap the circle to speak'), findsOneWidget);
      expect(find.textContaining('didn’t catch'), findsNothing);
      expect(api.asked, isEmpty);
    });

    testWidgets('an answer that failed is said to have failed, not read', (tester) async {
      final api = FakeAdvisorApi(
        (_) => [
          {'t': 'error', 'code': 'unavailable'},
        ],
      );
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker();
      await pumpScreen(tester, const VoiceConversation(), overrides: await _deps(api, speech, speaker));
      await step(tester);
      speech.say('find me a villa', done: true);
      await step(tester);
      expect(speaker.said, isEmpty);
      expect(find.textContaining('couldn’t be answered'), findsOneWidget);
    });

    testWidgets('the microphone on Property AI opens it, and the chat keeps what was said', (tester) async {
      final api = FakeAdvisorApi(_answer);
      final speech = FakeSpeechService();
      final speaker = FakeSpeaker()..hold = Completer<void>();
      await pumpScreen(tester, const AiHubScreen(), overrides: await _deps(api, speech, speaker));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Talk to Akarat AI'));
      await step(tester);
      expect(find.byType(VoiceConversation), findsOneWidget);
      speech.say('find me a villa in Dabouq', done: true);
      await step(tester);

      await tester.tap(find.byTooltip('End voice conversation'));
      await step(tester);
      await step(tester);
      expect(find.byType(VoiceConversation), findsNothing);
      // Reading stopped with the conversation; the turn is in the chat.
      expect(speaker.stops, greaterThan(0));
      expect(find.text('find me a villa in Dabouq'), findsOneWidget);
      expect(find.textContaining('two villas', findRichText: true), findsWidgets);
    });
  });
}
