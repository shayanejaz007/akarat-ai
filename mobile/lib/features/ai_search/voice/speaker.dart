import 'dart:async';
import 'dart:io';

import 'package:audio_session/audio_session.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';

import '../../../core/networking/api_client.dart';
import '../../assistant/assistant_stream.dart' show citeClose, citeOpen;

/// How reading a reply aloud ended.
enum SpeakResult {
  spoken,

  /// The phone has no voice for that language: the reply is shown instead.
  noVoice,

  /// Silenced before it finished (interrupted, or the conversation closed).
  stopped,
  failed,
}

/// Reads text aloud: with the advisor's neural voice when the website has
/// one configured ([NeuralSpeaker]), else the phone's own ([DeviceSpeaker]).
abstract class Speaker {
  /// Completes when the text has been read, or could not be.
  Future<SpeakResult> speak(String text, {required String lang});

  /// Reads a reply that is still being written: each piece as it is added
  /// to [reply], the first as soon as it arrives. Completes once [reply] is
  /// closed and everything in it has been read, or reading stopped.
  Future<SpeakResult> sayAll(SpeechQueue reply, {required String lang});

  /// Quieter while the listener may be starting to talk over the voice, so
  /// they are not shouting over it; full volume again with [on] false.
  Future<void> duck(bool on);

  /// Called when a voice conversation opens, before anything is read: a
  /// voice that needs getting ready does it then. Never throws.
  Future<void> prepare();

  Future<void> stop();
}

/// Overridable, so tests never touch the device's voices.
final speakerProvider = Provider<Speaker>((ref) {
  final speaker = NeuralSpeaker(ref.watch(apiClientProvider), DeviceSpeaker());
  ref.onDispose(speaker.dispose);
  return speaker;
});

/// What is to be read aloud of a reply, added a piece at a time while the
/// reply is written. The reader takes pieces with [next].
class SpeechQueue {
  final _pending = <String>[];
  bool _closed = false;
  Completer<void>? _wake;

  /// Adds a piece to be read after the ones before it.
  void add(String text) {
    final t = text.trim();
    if (t.isEmpty || _closed) return;
    _pending.add(t);
    _poke();
  }

  /// Nothing more will be added: reading ends after what is queued.
  void close() {
    _closed = true;
    _poke();
  }

  /// Nothing more is read, not even what is queued.
  void cancel() {
    _pending.clear();
    close();
  }

  bool get closed => _closed;

  void _poke() {
    final w = _wake;
    _wake = null;
    if (w != null && !w.isCompleted) w.complete();
  }

  /// The next thing to say: every piece waiting, joined, up to [max]
  /// characters (at least one piece). Waits for one when none is waiting;
  /// null once the queue is closed and empty.
  Future<String?> next({int max = 360}) async {
    while (_pending.isEmpty) {
      if (_closed) return null;
      await (_wake ??= Completer<void>()).future;
    }
    var out = _pending.removeAt(0);
    while (_pending.isNotEmpty && out.length + 1 + _pending.first.length <= max) {
      out = '$out ${_pending.removeAt(0)}';
    }
    return out;
  }

  /// Puts back what could not be read, to be read first by someone else.
  void putBack(String text) {
    if (text.trim().isNotEmpty) _pending.insert(0, text.trim());
  }
}

/// A whole text, ready to be read with [Speaker.sayAll].
SpeechQueue queueOf(String text) {
  final q = SpeechQueue();
  for (final piece in speechChunks(text)) {
    q.add(piece);
  }
  return q..close();
}

/// A reply being written, said a sentence at a time: [take] hands out each
/// sentence once it is complete, so the voice starts on the first while
/// the rest is still being written.
class ReplyFeed {
  int _given = 0;
  String _text = '';

  /// The whole reply so far, as it is said.
  String get text => _text;

  /// Whether what has not been handed out yet ends on a full stop: a
  /// sentence finished, held only because nothing has followed it yet.
  bool get heldAtStop {
    if (_text.length <= _given) return false;
    final rest = _text.substring(_given).trimRight();
    return rest.isNotEmpty && _stops.contains(rest[rest.length - 1]);
  }

  /// The sentences of [written] (the whole reply so far) not handed out
  /// before. With [flush] (the reply is finished, or the advisor has gone
  /// to look something up), the words after the last full stop go too.
  List<String> take(String written, {bool flush = false}) {
    final all = speakable(written, max: 1 << 20);
    _text = all;
    if (all.length <= _given) return const [];
    final rest = all.substring(_given);
    final end = flush ? rest.length : _sentenceEnd(rest);
    if (end <= 0) return const [];
    _given += end;
    return [for (final s in _sentences(rest.substring(0, end))) ...speechChunks(s)];
  }

  /// Where the last finished sentence of [text] ends; 0 if none has.
  /// A long run with no full stop is cut after its last comma or space.
  static int _sentenceEnd(String text) {
    for (var i = text.length - 2; i >= 0; i--) {
      if (_stops.contains(text[i]) && _space.hasMatch(text[i + 1])) return i + 1;
    }
    if (text.length < 220) return 0;
    final comma = [text.lastIndexOf('، '), text.lastIndexOf(', ')].reduce((a, b) => a > b ? a : b);
    if (comma > 80) return comma + 1;
    final space = text.lastIndexOf(' ');
    return space > 80 ? space : 0;
  }

  static const _stops = '.!?؟…\n';
  static final _space = RegExp(r'\s');
}

/// A full stop with no space after it ("5.5", "akarat.ai") does not end a
/// sentence.
List<String> _sentences(String text) => RegExp(
  r'(?:[^.!?؟\n]|[.!?؟](?=[^\s.!?؟]))+[.!?؟]*',
  unicode: true,
).allMatches(text).map((m) => m[0]!.trim()).where((s) => s.isNotEmpty).toList();

/// A reply in pieces of at most [max] characters, cut between sentences: the
/// first piece is short so the voice starts quickly, and each next one is
/// made while the one before is playing.
List<String> speechChunks(String text, {int first = 160, int max = 360}) {
  final sentences = _sentences(text);
  final out = <String>[];
  var current = '';
  for (final s in sentences) {
    final limit = out.isEmpty ? first : max;
    if (current.isNotEmpty && current.length + 1 + s.length > limit) {
      out.add(current);
      current = s;
    } else {
      current = current.isEmpty ? s : '$current $s';
    }
    // A single sentence longer than the limit is cut at a space.
    while (current.length > max) {
      final cut = current.lastIndexOf(' ', max);
      final at = cut > max ~/ 2 ? cut : max;
      out.add(current.substring(0, at).trim());
      current = current.substring(at).trim();
    }
  }
  if (current.isNotEmpty) out.add(current);
  return out;
}

/// The advisor's own voice: natural speech made by the website
/// (/api/ai/speech: a neural voice, a woman's, Jordanian in Arabic), played
/// a piece at a time, the next piece fetched while one plays. Falls back to
/// [fallback], the phone's voice, when the website has no voice configured
/// or cannot be reached, so the conversation always gets an answer read.
class NeuralSpeaker implements Speaker {
  NeuralSpeaker(this._dio, this._fallback);

  final Dio _dio;
  final Speaker _fallback;
  AudioPlayer? _player;
  bool? _available;
  bool _sessionReady = false;
  int _run = 0;

  Future<bool>? _asking;

  Future<bool> _isAvailable() async {
    if (_available case final known?) return known;
    return _asking ??= _ask().whenComplete(() => _asking = null);
  }

  Future<bool> _ask() async {
    try {
      final res = await _dio.get<Object?>(
        '/api/ai/speech',
        options: Options(receiveTimeout: const Duration(seconds: 6)),
      );
      final data = res.data;
      return _available = data is Map && data['available'] == true;
    } on Object {
      // Unreachable now: the phone's voice this time, and ask again next.
      return false;
    }
  }

  /// Asks the website again whether it has a voice, as each conversation
  /// opens: the answer may have changed since, and asking is what has the
  /// website warm its voice, so the first reply starts without a wait.
  @override
  Future<void> prepare() async {
    _available = null;
    await _isAvailable();
  }

  Future<File> _fetch(String text, String lang, int run, int i) async {
    final res = await _dio.post<List<int>>(
      '/api/ai/speech',
      data: {'text': text, 'lang': lang},
      options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(seconds: 25)),
    );
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/akarat_voice_${run}_$i.mp3');
    await file.writeAsBytes(res.data!, flush: true);
    return file;
  }

  Future<AudioPlayer> _ready() async {
    if (!_sessionReady) {
      // Out of the loudspeaker, and quieting other audio while it talks.
      final session = await AudioSession.instance;
      await session.configure(const AudioSessionConfiguration.speech());
      _sessionReady = true;
    }
    // Not paused when another app takes the audio for a moment: listening
    // for the reader to cut in does exactly that on Android, and the voice
    // must carry on until they do.
    return _player ??= AudioPlayer(handleInterruptions: false);
  }

  @override
  Future<SpeakResult> speak(String text, {required String lang}) => sayAll(queueOf(text), lang: lang);

  /// The first piece is kept to a sentence or two, so the voice starts as
  /// soon as it can; later ones are longer, fewer requests and fewer seams.
  static const _firstPiece = 140;
  static const _piece = 360;

  @override
  Future<SpeakResult> sayAll(SpeechQueue reply, {required String lang}) async {
    final mine = ++_run;
    if (!await _isAvailable()) return mine == _run ? _fallback.sayAll(reply, lang: lang) : SpeakResult.stopped;
    if (mine != _run) return SpeakResult.stopped;

    var text = await reply.next(max: _firstPiece);
    if (mine != _run) return SpeakResult.stopped;
    if (text == null) return SpeakResult.spoken;
    var file = _fetch(text, lang, mine, 0);
    try {
      final player = await _ready();
      await player.setVolume(1);
      for (var i = 1; ; i++) {
        final File ready;
        try {
          ready = await file;
        } on Object {
          if (mine != _run) return SpeakResult.stopped;
          // The voice failed mid-reply: the phone reads the rest.
          reply.putBack(text!);
          return await _fallback.sayAll(reply, lang: lang);
        }
        if (mine != _run) return SpeakResult.stopped;
        // The next piece is made as soon as it is written, while this one
        // plays, so there is no wait between them.
        String? nextText;
        Future<File>? nextFile;
        final upcoming = reply.next(max: _piece).then((t) {
          nextText = t;
          if (t != null && mine == _run) nextFile = _fetch(t, lang, mine, i)..ignore();
        });
        await player.setFilePath(ready.path);
        if (mine != _run) return SpeakResult.stopped;
        // Completes when the piece ends, or when stop() interrupts it.
        await player.play();
        unawaited(ready.delete().then((_) {}, onError: (Object _) {}));
        if (mine != _run) return SpeakResult.stopped;
        await upcoming;
        if (mine != _run) return SpeakResult.stopped;
        if (nextText == null) return SpeakResult.spoken;
        text = nextText;
        file = nextFile!;
      }
    } on Object {
      return mine == _run ? SpeakResult.failed : SpeakResult.stopped;
    }
  }

  @override
  Future<void> duck(bool on) async {
    try {
      await _player?.setVolume(on ? 0.3 : 1);
    } on Object {
      // Nothing is playing.
    }
  }

  @override
  Future<void> stop() async {
    _run++;
    try {
      await _player?.stop();
    } on Object {
      // Nothing was playing.
    }
    await _fallback.stop();
  }

  Future<void> dispose() async {
    _run++;
    await _player?.dispose();
    _player = null;
  }
}

/// The share of a text's letters that are Arabic.
double arabicShare(String text) {
  final letters = RegExp(r'\p{L}', unicode: true).allMatches(text).length;
  if (letters == 0) return 0;
  return RegExp(r'[ء-يٮ-ۓ]').allMatches(text).length / letters;
}

/// A reply as it should be said: no markup, citation markers, table rows or
/// links. Cut at the end of a sentence when longer than [max].
String speakable(String text, {int max = 900}) {
  final table = RegExp(r'^\s*\|.*\|\s*$');
  final rule = RegExp(r'^\s*[-:| ]{3,}\s*$');
  final out = text
      .replaceAll(RegExp('$citeOpen[^$citeClose]*$citeClose'), '')
      .split('\n')
      .where((line) => !table.hasMatch(line) && !rule.hasMatch(line))
      .map((line) => line.replaceFirst(RegExp(r'^\s*(?:[-*•]|\d+[.)])\s+'), '').replaceFirst(RegExp(r'^#+\s*'), ''))
      .join('\n')
      .replaceAll(RegExp(r'\*\*|__|`'), '')
      .replaceAllMapped(RegExp(r'\[([^\]]+)\]\([^)]*\)'), (m) => m[1]!)
      .replaceAll(RegExp(r'https?://\S+'), '')
      .replaceAll(RegExp(r'[ \t]+'), ' ')
      .replaceAll(RegExp(r'\n{2,}'), '\n')
      .trim();
  if (out.length <= max) return out;
  final cut = out.substring(0, max);
  final end = ['. ', '؟ ', '? ', '! ', '\n'].map(cut.lastIndexOf).reduce((a, b) => a > b ? a : b);
  return (end > max * 0.5 ? cut.substring(0, end + 1) : cut).trim();
}

/// The voice to use for a language, from the ones the phone has: Jordanian
/// Arabic if there is one, then the common Arabic voices; US then any English.
String? pickVoiceLanguage(List<String> available, String lang) {
  String norm(String id) => id.replaceAll('_', '-').toLowerCase();
  final prefs = lang == 'ar' ? ['ar-JO', 'ar-SA', 'ar-001', 'ar-EG', 'ar-AE', 'ar'] : ['en-US', 'en-GB', 'en-AU', 'en'];
  for (final p in prefs) {
    for (final id in available) {
      if (norm(id) == p.toLowerCase()) return id;
    }
  }
  for (final id in available) {
    if (norm(id).startsWith('$lang-')) return id;
  }
  return null;
}

/// Reads text aloud with the phone's own voices (Android's text-to-speech
/// engine, Apple's speech synthesiser). Nothing is sent anywhere.
class DeviceSpeaker implements Speaker {
  final _tts = FlutterTts();
  bool _ready = false;
  int _run = 0;

  /// Nothing to get ready ahead: the phone's voices are on the phone.
  @override
  Future<void> prepare() async {}

  Future<void> _prepare() async {
    if (_ready) return;
    await _tts.awaitSpeakCompletion(true);
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      // Listening leaves the audio session set for recording, which plays
      // quietly through the earpiece: speak through the speaker instead.
      await _tts.setSharedInstance(true);
      await _tts.setIosAudioCategory(IosTextToSpeechAudioCategory.playback, [
        IosTextToSpeechAudioCategoryOptions.duckOthers,
      ]);
    }
    _ready = true;
  }

  @override
  Future<SpeakResult> sayAll(SpeechQueue reply, {required String lang}) async {
    final mine = ++_run;
    while (true) {
      final text = await reply.next(max: 4000);
      if (mine != _run) return SpeakResult.stopped;
      if (text == null) return SpeakResult.spoken;
      final result = await _say(text, lang, mine);
      if (result != SpeakResult.spoken) return result;
    }
  }

  /// The phone's voice is not turned down: it is quiet enough already, and
  /// changing it would only take effect on the next sentence.
  @override
  Future<void> duck(bool on) async {}

  @override
  Future<SpeakResult> speak(String text, {required String lang}) => _say(text, lang, ++_run);

  Future<SpeakResult> _say(String text, String lang, int mine) async {
    try {
      await _prepare();
      final languages = await _tts.getLanguages;
      final available = [
        if (languages is List)
          for (final l in languages) l.toString(),
      ];
      final voice = pickVoiceLanguage(available, lang);
      if (voice == null) return SpeakResult.noVoice;
      await _tts.setLanguage(voice);
      if (mine != _run) return SpeakResult.stopped;
      final result = await _tts.speak(text);
      if (mine != _run) return SpeakResult.stopped;
      return result == 1 ? SpeakResult.spoken : SpeakResult.failed;
    } on Object {
      return mine == _run ? SpeakResult.failed : SpeakResult.stopped;
    }
  }

  @override
  Future<void> stop() async {
    _run++;
    try {
      await _tts.stop();
    } on Object {
      // Nothing was being read.
    }
  }
}
