import 'package:akarat/features/advisor/advisor_controller.dart';
import 'package:akarat/features/ai_hub/ai_hub_screen.dart';
import 'package:akarat/features/assistant/assistant_stream.dart';
import 'package:akarat/features/profile/profile_screen.dart';
import 'package:akarat/shared/repositories/translation_repository.dart';
import 'package:akarat/shared/services/preferences.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../support/assistant_fakes.dart';
import '../support/harness.dart';

// App Store guideline 5.1.2(i): nothing goes to a third-party AI until the
// reader has said yes, and they can take that back in Profile.

List<StreamEvent> _answer(String _) => [
  {'t': 'text', 'd': 'Two villas fit your budget.'},
  {'t': 'done', 'transcript': 't1'},
];

const _notAgreed = {'akarat.aiConsent.2': false};

Future<List<Override>> _deps(FakeAdvisorApi advisor, {Map<String, Object> prefs = _notAgreed}) async => [
  ...await TestDeps().overrides(prefs: prefs),
  advisorApiProvider.overrideWithValue(advisor),
];

Future<void> _ask(WidgetTester tester, String text) async {
  await tester.enterText(find.byType(TextField), text);
  await tester.pump();
  await tester.tap(find.byTooltip('Send'));
  await tester.pumpAndSettle();
}

Future<bool?> _stored() async => (await SharedPreferences.getInstance()).getBool('akarat.aiConsent.2');

void main() {
  testWidgets('the first question asks permission, and "Not now" sends nothing', (tester) async {
    final advisor = FakeAdvisorApi(_answer);
    await pumpScreen(tester, const AiHubScreen(), overrides: await _deps(advisor));
    await tester.pumpAndSettle();

    await _ask(tester, 'Villas in Dabouq');
    expect(find.byKey(const Key('ai-consent-agree')), findsOneWidget);
    expect(find.textContaining('Anthropic'), findsWidgets, reason: 'the sheet names who receives the question');
    expect(find.textContaining('ElevenLabs'), findsWidgets);

    await tester.tap(find.byKey(const Key('ai-consent-decline')));
    await tester.pumpAndSettle();
    expect(advisor.asked, isEmpty);
    expect(await _stored(), isFalse);
  });

  testWidgets('agreeing sends the question, and is not asked again', (tester) async {
    final advisor = FakeAdvisorApi(_answer);
    await pumpScreen(tester, const AiHubScreen(), overrides: await _deps(advisor));
    await tester.pumpAndSettle();

    await _ask(tester, 'Villas in Dabouq');
    await tester.tap(find.byKey(const Key('ai-consent-agree')));
    await tester.pumpAndSettle();
    expect(advisor.asked.map((a) => a.message), ['Villas in Dabouq']);
    expect(await _stored(), isTrue);

    await _ask(tester, 'And in Abdoun?');
    expect(find.byKey(const Key('ai-consent-agree')), findsNothing);
    expect(advisor.asked, hasLength(2));
  });

  testWidgets('the voice conversation asks too, before the microphone opens', (tester) async {
    final advisor = FakeAdvisorApi(_answer);
    await pumpScreen(tester, const AiHubScreen(), overrides: await _deps(advisor));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Talk to Akarat AI').first);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('ai-consent-agree')), findsOneWidget);
    await tester.tap(find.byKey(const Key('ai-consent-decline')));
    await tester.pumpAndSettle();
    expect(advisor.asked, isEmpty);
  });

  test('a yes to the earlier terms, before voices were heard, does not count', () async {
    SharedPreferences.setMockInitialValues({'akarat.aiConsent': true});
    final prefs = Preferences(await SharedPreferences.getInstance());
    expect(prefs.aiConsent, isFalse);
    await prefs.setAiConsent(true);
    expect(prefs.aiConsent, isTrue);
  });

  testWidgets('Profile shows the choice and takes it back', (tester) async {
    await pumpScreen(
      tester,
      const ProfileScreen(),
      overrides: await TestDeps().overrides(user: fakeUser(), prefs: const {'akarat.aiConsent.2': true}),
    );
    await tester.pumpAndSettle();
    final toggle = find.byKey(const Key('settings-ai'));
    await tester.ensureVisible(toggle);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(toggle).value, isTrue);

    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(toggle).value, isFalse);
    expect(await _stored(), isFalse);

    // Switching it back on shows what is shared before it takes effect.
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('ai-consent-agree')), findsOneWidget);
    await tester.tap(find.byKey(const Key('ai-consent-agree')));
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(toggle).value, isTrue);
    expect(await _stored(), isTrue);
  });

  test('listing translation sends nothing without permission', () async {
    var requests = 0;
    final dio = Dio()
      ..interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            requests++;
            handler.resolve(Response(requestOptions: options, data: {'title': 'T', 'description': 'D'}));
          },
        ),
      );
    var allowed = false;
    final repo = TranslationRepository(dio, allowed: () => allowed);
    expect(await repo.translate(from: 'en', title: 'Villa'), isNull);
    expect(requests, 0);

    allowed = true;
    expect((await repo.translate(from: 'en', title: 'Villa'))?.title, 'T');
    expect(requests, 1);
  });
}
