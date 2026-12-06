import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../../core/config/env.dart';
import '../../shared/services/preferences.dart';

/// Whether the reader has agreed to the AI features sharing what they ask
/// with the AI companies behind them: Anthropic (Claude) for the advisor and
/// listing translation, ElevenLabs for the advisor's voice and for hearing
/// the reader's in a voice conversation. App Store guideline 5.1.2(i) asks
/// for that permission, explicitly, before anything goes to a third-party
/// AI. Kept on this device; changed in Profile.
final aiConsentProvider = NotifierProvider<AiConsent, bool>(AiConsent.new);

class AiConsent extends Notifier<bool> {
  @override
  bool build() => ref.watch(preferencesProvider).aiConsent;

  Future<void> set(bool agreed) async {
    await ref.read(preferencesProvider).setAiConsent(agreed);
    state = agreed;
  }
}

/// True once the reader has agreed, asking them first if they have not:
/// call before anything is sent to an AI service. "Not now" sends nothing.
Future<bool> ensureAiConsent(BuildContext context, WidgetRef ref) async {
  if (ref.read(aiConsentProvider)) return true;
  final agreed = await showModalBottomSheet<bool>(
    context: context,
    // Above the tab bar, which would otherwise cover the buttons.
    useRootNavigator: true,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => const AiConsentSheet(),
  );
  if (agreed != true) return false;
  await ref.read(aiConsentProvider.notifier).set(true);
  return true;
}

/// What the AI features share, with whom, and the choice.
class AiConsentSheet extends StatelessWidget {
  const AiConsentSheet({super.key});

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final c = context.colors;
    final body = context.text.bodyMedium?.copyWith(color: c.inkMuted, height: 1.5);
    Widget point(IconData icon, String text) => Padding(
      padding: const EdgeInsets.only(bottom: Space.sm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.only(top: 2, end: Space.sm),
            child: Icon(icon, size: 20, color: c.forest),
          ),
          Expanded(child: Text(text, style: body)),
        ],
      ),
    );

    // The choice stays in reach on the smallest phones: the explanation
    // scrolls, the buttons do not.
    return Padding(
      padding: const EdgeInsets.fromLTRB(Space.gutter, Space.sm, Space.gutter, Space.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(header: true, child: Text(l.aiConsentTitle, style: context.text.titleLarge)),
          const SizedBox(height: Space.md),
          Flexible(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  point(Icons.auto_awesome_rounded, l.aiConsentClaude),
                  point(Icons.graphic_eq_rounded, l.aiConsentVoice),
                  point(Icons.mic_none_rounded, l.aiConsentSpeech),
                  point(Icons.shield_outlined, l.aiConsentCare),
                  point(Icons.toggle_on_outlined, l.aiConsentChange),
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: TextButton(
                      key: const Key('ai-consent-policy'),
                      onPressed: () => launchUrl(
                        Uri.parse('${Env.siteUrl}/${context.lang}/privacy'),
                        mode: LaunchMode.externalApplication,
                      ),
                      child: Text(l.aiConsentPolicy),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: Space.sm),
          FilledButton(
            key: const Key('ai-consent-agree'),
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(l.aiConsentAgree),
          ),
          const SizedBox(height: Space.xs),
          TextButton(
            key: const Key('ai-consent-decline'),
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(l.aiConsentDecline),
          ),
        ],
      ),
    );
  }
}
