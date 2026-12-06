import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/theme/tokens.dart';
import '../ai_search/voice/barge_in.dart';
import '../ai_search/voice/speaker.dart';
import '../ai_search/voice/speech_service.dart';
import '../ai_search/voice/voice_search_sheet.dart' show VoiceOrb;
import 'advisor_controller.dart';
import 'advisor_models.dart';

/// Opens the voice conversation with the advisor over the whole screen.
Future<void> showVoiceConversation(BuildContext context) => Navigator.of(
  context,
  rootNavigator: true,
).push(MaterialPageRoute<void>(fullscreenDialog: true, builder: (_) => const VoiceConversation()));

enum _Talk { starting, listening, thinking, speaking, paused }

/// Talking with the advisor: the reader speaks, a pause sends it, the answer
/// is read aloud, and the microphone opens again.
///
/// The reader speaks Arabic or English, or both, without saying which:
/// [SpeechService.bilingual] listening hears either, and the answer comes
/// back in the language they spoke. Only when the phone's own recognition
/// stands in (one language at a time) is there a language switch.
///
/// Each turn goes through [AdvisorController.send] like a typed one, so the
/// chat behind this screen holds everything said, with the listings. The
/// microphone stays open while the answer is read, so the reader can cut in
/// just by talking, as with a person; [EchoFilter] keeps the advisor from
/// taking its own voice, heard back through the loudspeaker, for theirs.
class VoiceConversation extends ConsumerStatefulWidget {
  const VoiceConversation({super.key});

  @override
  ConsumerState<VoiceConversation> createState() => _VoiceConversationState();
}

class _VoiceConversationState extends ConsumerState<VoiceConversation> {
  static const _ground = Color(0xFF12140E);
  static const _cream = Color(0xFFF7F2E7);

  late SpeechService _speech;
  late Speaker _speaker;
  _Talk _state = _Talk.starting;

  /// The language the reader is speaking: chosen with the switch, or, when
  /// listening is bilingual, the one they last spoke.
  String? _langOrNull;
  String get _lang => _langOrNull ?? 'en';
  String _heard = '';
  String _reply = '';
  String? _note;
  double _level = 0;
  double _min = double.infinity;
  double _max = double.negativeInfinity;

  /// The recognition locale last listened in.
  String? _locale;

  /// Set while listening through an answer for the reader to cut in.
  EchoFilter? _echo;

  /// What the voice is reading, added to while the answer is written.
  SpeechQueue? _queue;

  /// Everything handed to the voice this turn: what may be heard back.
  String _said = '';

  /// Ends the reader's turn after a pause (see [endOfTurnPause]).
  Timer? _endTimer;

  /// Brings the voice back up when a word that sounded like the reader
  /// came to nothing.
  Timer? _duckTimer;
  bool _ducked = false;

  /// Whether listening has started once, so it is known whether there is a
  /// language to choose (bilingual listening needs none).
  bool _known = false;

  /// Bumped whenever the conversation moves on, so a late callback from an
  /// earlier turn changes nothing.
  int _session = 0;

  @override
  void initState() {
    super.initState();
    _speech = ref.read(speechServiceProvider);
    _speaker = ref.read(speakerProvider);
    // The voice gets ready while the reader speaks and the advisor thinks.
    unawaited(_speaker.prepare());
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_listen());
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Listen in the interface's language to begin with.
    _langOrNull ??= context.lang;
  }

  @override
  void dispose() {
    _session++;
    _endTimer?.cancel();
    _duckTimer?.cancel();
    unawaited(_speech.close());
    _hush();
    super.dispose();
  }

  /// Silences the voice and drops what it still had to read.
  void _hush() {
    _queue?.cancel();
    _queue = null;
    _duckTimer?.cancel();
    _ducked = false;
    unawaited(_speaker.stop());
  }

  /// The voice drops back while the reader may be starting to talk, and
  /// comes back up if they were not.
  void _duck() {
    _duckTimer?.cancel();
    _duckTimer = Timer(const Duration(milliseconds: 1400), () {
      if (!_ducked) return;
      _ducked = false;
      unawaited(_speaker.duck(false));
    });
    if (_ducked) return;
    _ducked = true;
    unawaited(_speaker.duck(true));
  }

  /// The reader has said something: a pause after it ends their turn, about
  /// a second, longer when they stopped mid-thought. Bilingual listening
  /// ends the turn itself when the recogniser hears the pause; this is the
  /// fallback, so it waits longer (its words arrive about once a second).
  void _expectEnd(int session) {
    _endTimer?.cancel();
    if (_heard.trim().isEmpty) return;
    final wait = endOfTurnPause(_heard) + (_speech.bilingual ? const Duration(milliseconds: 1600) : Duration.zero);
    _endTimer = Timer(wait, () {
      if (mounted && session == _session && _state == _Talk.listening) unawaited(_ask());
    });
  }

  void _pause([String? note]) {
    _session++;
    _echo = null;
    _endTimer?.cancel();
    unawaited(_speech.cancel());
    setState(() {
      _state = _Talk.paused;
      _note = note;
      _level = 0;
    });
  }

  String _failureText(SpeechFailure f) {
    final l = context.l10n;
    return switch (f) {
      SpeechFailure.denied => l.voiceDenied,
      SpeechFailure.unavailable => l.voiceUnavailable,
      SpeechFailure.network => l.voiceNetwork,
      SpeechFailure.noSpeech => l.voiceNoSpeech,
      SpeechFailure.other => l.voiceOther,
    };
  }

  Future<void> _listen() async {
    final session = ++_session;
    _endTimer?.cancel();
    _hush();
    if (_echo != null) {
      // Still listening through the answer that just ended: close that
      // first, and give the recogniser a moment before it opens again.
      _echo = null;
      await _speech.cancel();
      if (!_speech.bilingual) await Future<void>.delayed(const Duration(milliseconds: 250));
      if (!mounted || session != _session) return;
    }
    setState(() {
      _state = _Talk.starting;
      _note = null;
      _level = 0;
      _min = double.infinity;
      _max = double.negativeInfinity;
    });
    final ready = await _speech.prepare();
    if (!mounted || session != _session) return;
    _known = true;
    if (!ready) return _pause(_failureText(_speech.lastFailure ?? SpeechFailure.unavailable));
    final ids = await _speech.localeIds();
    final locale = _speech.bilingual ? bilingualLocale : pickSpeechLocale(ids, _lang);
    if (!mounted || session != _session) return;
    if (locale == null) return _pause(context.l10n.voiceNoArabic);
    _locale = locale;
    unawaited(HapticFeedback.mediumImpact());
    setState(() {
      _state = _Talk.listening;
      _heard = '';
    });
    await _speech.listen(
      localeId: locale,
      onWords: (words, isFinal) {
        if (!mounted || session != _session) return;
        setState(() => _heard = words);
        if (isFinal) {
          unawaited(_ask());
        } else {
          _expectEnd(session);
        }
      },
      onLevel: (db) => _hearLevel(session, db),
      onFailure: (f) => _turnFailed(session, f),
      onDone: () {
        if (mounted && session == _session && _state == _Talk.listening) unawaited(_ask());
      },
    );
  }

  void _hearLevel(int session, double db) {
    if (!mounted || session != _session) return;
    _min = math.min(_min, db);
    _max = math.max(_max, db);
    final span = _max - _min;
    final v = span < 0.5 ? 0.0 : ((db - _min) / span).clamp(0.0, 1.0);
    setState(() => _level = _level * 0.55 + v * 0.45);
    // Still talking, ahead of the recogniser's words: not a pause yet.
    if (v > 0.6 && (_endTimer?.isActive ?? false)) _expectEnd(session);
  }

  void _turnFailed(int session, SpeechFailure f) {
    if (!mounted || session != _session) return;
    // A pause after some words is the end of the turn; silence is not a
    // fault either: the orb waits for a tap.
    if (f == SpeechFailure.noSpeech) return _heard.trim().isEmpty ? _pause() : unawaited(_ask());
    _pause(_failureText(f));
  }

  /// Listens while the answer is read aloud. Words that are not the answer
  /// heard back mean the reader is talking: the voice stops at once, and
  /// what they say is their next turn, from its first word.
  Future<void> _listenThrough(int session) async {
    final locale = _locale;
    if (locale == null || !mounted || session != _session || _state != _Talk.speaking) return;
    final echo = _echo = EchoFilter(_said);
    var over = false;
    // The recogniser stopped by itself (a pause in the reply, its time
    // limit) while the answer is still being read: listen on.
    void again() {
      if (over) return;
      over = true;
      if (!mounted || session != _session || _state != _Talk.speaking || !identical(_echo, echo)) return;
      unawaited(Future<void>.delayed(const Duration(milliseconds: 250), () => _listenThrough(session)));
    }

    await _speech.listen(
      localeId: locale,
      keepOpen: true,
      onWords: (words, isFinal) {
        if (!mounted || session != _session || !identical(_echo, echo)) return;
        final mine = echo.take(words);
        if (mine == null) {
          // A word that is not the answer's: perhaps the reader starting.
          if (echo.stirring && _state == _Talk.speaking) _duck();
          if (isFinal) again();
          return;
        }
        if (_state == _Talk.speaking) {
          _hush();
          unawaited(HapticFeedback.mediumImpact());
          _min = double.infinity;
          _max = double.negativeInfinity;
          setState(() {
            _state = _Talk.listening;
            _note = null;
          });
        }
        setState(() => _heard = mine);
        if (isFinal) {
          unawaited(_ask());
        } else {
          _expectEnd(session);
        }
      },
      onLevel: (db) {
        if (echo.interrupted) _hearLevel(session, db);
      },
      onFailure: (f) {
        if (!identical(_echo, echo)) return;
        if (echo.interrupted) return _turnFailed(session, f);
        // No cutting in this time (no microphone, no recogniser): the answer
        // is still read to the end.
        if (f != SpeechFailure.denied && f != SpeechFailure.unavailable) again();
      },
      onDone: () {
        if (!mounted || session != _session || !identical(_echo, echo)) return;
        if (!echo.interrupted) return again();
        if (_state == _Talk.listening) unawaited(_ask());
      },
    );
  }

  /// The voice for words: their own language when they say enough to
  /// tell, else the one the reader is speaking.
  String _voiceLang(String text) {
    final letters = RegExp(r'\p{L}', unicode: true).allMatches(text).length;
    if (letters < 4) return _lang;
    return arabicShare(text) > 0.3 ? 'ar' : 'en';
  }

  Future<void> _ask() async {
    if (_state != _Talk.listening) return;
    _endTimer?.cancel();
    final text = _heard.trim();
    if (text.isEmpty) return _pause();
    final session = ++_session;
    // Bilingual: the conversation goes on in the language just spoken.
    if (_speech.bilingual && RegExp(r'\p{L}', unicode: true).allMatches(text).length >= 4) {
      _langOrNull = arabicShare(text) > 0.3 ? 'ar' : 'en';
    }
    final l = context.l10n;
    final uiLang = context.lang;
    _echo = null;
    _hush();
    _said = '';
    unawaited(_speech.cancel());
    unawaited(HapticFeedback.lightImpact());
    setState(() {
      _state = _Talk.thinking;
      _heard = text;
      _reply = '';
      _level = 0;
    });

    // An answer that was cut in on is still being written into the chat:
    // the next question waits for it, so the advisor remembers both.
    final advisor = ref.read(advisorProvider.notifier);
    for (var i = 0; i < 120 && ref.read(advisorProvider).busy; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 100));
      if (!mounted || session != _session) return;
    }
    if (ref.read(advisorProvider).busy) {
      advisor.stop();
      await Future<void>.delayed(const Duration(milliseconds: 300));
      if (!mounted || session != _session) return;
    }

    // Read as it is written: the first sentence is on its way to the voice
    // while the advisor is still writing the next.
    final queue = _queue = SpeechQueue();
    final feed = ReplyFeed();
    Future<SpeakResult>? reading;
    void begin(String first) {
      reading = _speaker.sayAll(queue, lang: _voiceLang(first));
      setState(() => _state = _Talk.speaking);
      unawaited(_listenThrough(session));
    }

    Timer? quiet;
    void heard(AdvisorTurn turn, {bool finished = false}) {
      quiet?.cancel();
      if (!mounted || session != _session || !identical(_queue, queue)) return;
      // A sentence is said once it is finished; the words before a search
      // ("let me look") as soon as the search begins.
      final pieces = feed.take(turn.plainText, flush: finished || turn.current?.s != 'writing');
      // A full stop with nothing after it for a moment: the advisor has
      // stopped writing (to search, say), and that sentence can be said.
      if (!finished && feed.heldAtStop) {
        quiet = Timer(const Duration(milliseconds: 350), () => heard(turn, finished: true));
      }
      if (pieces.isEmpty) return;
      pieces.forEach(queue.add);
      final said = pieces.join(' ');
      _said = _said.isEmpty ? said : '$_said $said';
      _echo?.add(said);
      setState(() => _reply = feed.text);
      if (reading == null) begin(said);
    }

    final turn = await advisor.send(text, lang: uiLang, voice: true, onUpdate: heard);
    // Closed, or moved on, while the advisor worked (or cut in on while it
    // wrote): the answer is in the chat and nothing more is read out.
    if (!mounted || session != _session || !identical(_queue, queue)) return;
    final shown = turn != null && turn.parts.any((p) => p is CardsPart || p is ComparePart);
    final ok = turn != null && turn.status == TurnStatus.done && turn.redacted == null && (turn.hasText || shown);
    if (!ok) {
      _hush();
      return _pause(l.talkFailed);
    }
    heard(turn, finished: true);
    if (reading == null) {
      // Nothing in words: the listings are on the screen.
      queue.add(l.talkOnScreen);
      _said = l.talkOnScreen;
      begin(l.talkOnScreen);
    }
    queue.close();
    final written = speakable(turn.plainText, max: 4000);
    setState(() => _reply = written.isEmpty ? l.talkOnScreen : written);
    final result = await reading!;
    // Cut in on: the reader's turn has already begun.
    if (!mounted || session != _session || _state != _Talk.speaking) return;
    switch (result) {
      case SpeakResult.spoken:
        unawaited(_listen());
      case SpeakResult.stopped:
        break;
      // Not read aloud: the answer stays on screen, and the orb waits.
      case SpeakResult.noVoice:
        _pause(l.talkNoVoice);
      case SpeakResult.failed:
        _pause(l.talkSpeakFailed);
    }
  }

  /// The orb is the one control: send now, interrupt, or start again.
  void _orb() {
    switch (_state) {
      case _Talk.listening:
        unawaited(_ask());
      case _Talk.speaking || _Talk.paused:
        unawaited(_listen());
      case _Talk.starting || _Talk.thinking:
        break;
    }
  }

  void _switchLang() {
    setState(() => _langOrNull = _lang == 'ar' ? 'en' : 'ar');
    if (_state == _Talk.listening || _state == _Talk.starting || _state == _Talk.paused) unawaited(_listen());
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final (title, hint, orbLabel, icon) = switch (_state) {
      _Talk.starting => (l.voiceStarting, '', l.voiceStarting, Icons.mic_none_rounded),
      _Talk.listening => (l.voiceListening, l.talkHintListening, l.talkOrbSend, Icons.mic_rounded),
      _Talk.thinking => (l.talkThinking, l.talkHintThinking, l.talkThinking, Icons.more_horiz_rounded),
      _Talk.speaking => (l.talkSpeaking, l.talkHintSpeaking, l.talkOrbInterrupt, Icons.graphic_eq_rounded),
      _Talk.paused => (l.talkPaused, '', l.talkOrbStart, Icons.mic_none_rounded),
    };
    final soft = _cream.withValues(alpha: 0.66);
    final edge = BorderSide(color: _cream.withValues(alpha: 0.24));
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: _ground,
        body: DecoratedBox(
          decoration: const BoxDecoration(
            gradient: RadialGradient(center: Alignment(0, -0.35), radius: 1.1, colors: [Color(0xFF2A2418), _ground]),
          ),
          child: SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(Space.md, Space.xs, Space.md, Space.md),
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: _speech.bilingual
                              ? Semantics(
                                  label: l.talkBilingualHint,
                                  excludeSemantics: true,
                                  child: Container(
                                    constraints: const BoxConstraints(minHeight: 44),
                                    padding: const EdgeInsets.symmetric(horizontal: Space.sm),
                                    decoration: BoxDecoration(
                                      border: Border.fromBorderSide(edge),
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(Icons.translate_rounded, size: 18, color: soft),
                                        const SizedBox(width: Space.xs),
                                        Flexible(
                                          child: Text(
                                            l.talkBilingual,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: context.text.labelLarge?.copyWith(color: soft),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                )
                              : !_known
                              ? const SizedBox(height: 44)
                              : Tooltip(
                                  message: l.talkLangSwitch,
                                  child: OutlinedButton.icon(
                                    onPressed: _switchLang,
                                    style: OutlinedButton.styleFrom(
                                      foregroundColor: _cream,
                                      backgroundColor: Colors.transparent,
                                      side: edge,
                                      shape: const StadiumBorder(),
                                      minimumSize: const Size(0, 44),
                                    ),
                                    icon: const Icon(Icons.language_rounded, size: 18),
                                    label: Text(
                                      _lang == 'ar' ? l.talkLangAr : l.talkLangEn,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                ),
                        ),
                      ),
                      const SizedBox(width: Space.sm),
                      IconButton(
                        tooltip: l.talkClose,
                        onPressed: () => Navigator.of(context).pop(),
                        style: IconButton.styleFrom(
                          foregroundColor: _cream,
                          side: edge,
                          minimumSize: const Size(44, 44),
                        ),
                        icon: const Icon(Icons.close_rounded, size: 20),
                      ),
                    ],
                  ),
                  Expanded(
                    child: Center(
                      child: SingleChildScrollView(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Semantics(
                              button: true,
                              label: orbLabel,
                              excludeSemantics: true,
                              child: GestureDetector(
                                behavior: HitTestBehavior.opaque,
                                onTap: _orb,
                                child: AnimatedOpacity(
                                  opacity: _state == _Talk.paused ? 0.55 : 1,
                                  duration: Motion.normal,
                                  child: VoiceOrb(
                                    level: _state == _Talk.speaking ? 0.35 : _level,
                                    active: _state != _Talk.paused && _state != _Talk.starting,
                                    size: 148,
                                    icon: icon,
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(height: Space.xs),
                            Semantics(
                              liveRegion: true,
                              child: Text(
                                title,
                                textAlign: TextAlign.center,
                                style: context.text.titleLarge?.copyWith(color: _cream),
                              ),
                            ),
                            if (hint.isNotEmpty) ...[
                              const SizedBox(height: Space.xxs),
                              Text(
                                hint,
                                textAlign: TextAlign.center,
                                style: context.text.bodySmall?.copyWith(color: soft),
                              ),
                            ],
                            if (_note case final note?) ...[
                              const SizedBox(height: Space.sm),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: Space.md, vertical: Space.xs),
                                decoration: BoxDecoration(
                                  color: _cream.withValues(alpha: 0.1),
                                  borderRadius: Radii.field,
                                ),
                                child: Text(
                                  note,
                                  textAlign: TextAlign.center,
                                  style: context.text.bodySmall?.copyWith(color: _cream),
                                ),
                              ),
                            ],
                            if (_heard.isNotEmpty) ...[
                              const SizedBox(height: Space.lg),
                              Text(
                                _heard,
                                textAlign: TextAlign.center,
                                style: context.text.bodyMedium?.copyWith(color: _cream.withValues(alpha: 0.6)),
                              ),
                            ],
                            if (_reply.isNotEmpty) ...[
                              const SizedBox(height: Space.sm),
                              Text(
                                _reply,
                                textAlign: TextAlign.center,
                                style: context.text.bodyLarge?.copyWith(color: _cream, height: 1.6),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                  Text(
                    l.talkKept,
                    textAlign: TextAlign.center,
                    style: context.text.labelSmall?.copyWith(color: _cream.withValues(alpha: 0.5)),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
