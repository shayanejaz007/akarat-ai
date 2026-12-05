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

/// A reply in pieces of at most [max] characters, cut between sentences: the
/// first piece is short so the voice starts quickly, and each next one is
/// made while the one before is playing.
List<String> speechChunks(String text, {int first = 160, int max = 360}) {
  final sentences = RegExp(
    r'[^.!?؟\n]+[.!?؟]*',
    unicode: true,
  ).allMatches(text).map((m) => m[0]!.trim()).where((s) => s.isNotEmpty).toList();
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
  Future<SpeakResult> speak(String text, {required String lang}) async {
    final mine = ++_run;
    if (text.trim().isEmpty) return SpeakResult.spoken;
    if (!await _isAvailable()) return mine == _run ? _fallback.speak(text, lang: lang) : SpeakResult.stopped;
    if (mine != _run) return SpeakResult.stopped;

    final parts = speechChunks(text);
    final files = <Future<File>>[];
    Future<File> part(int i) {
      while (files.length <= i) {
        final f = _fetch(parts[files.length], lang, mine, files.length);
        // Fetched ahead: an error is read when that piece's turn comes.
        f.ignore();
        files.add(f);
      }
      return files[i];
    }

    try {
      final player = await _ready();
      for (var i = 0; i < parts.length; i++) {
        final File file;
        try {
          file = await part(i);
        } on Object {
          if (mine != _run) return SpeakResult.stopped;
          // The voice failed mid-reply: the phone reads the rest.
          return await _fallback.speak(parts.sublist(i).join(' '), lang: lang);
        }
        if (mine != _run) return SpeakResult.stopped;
        if (i + 1 < parts.length) unawaited(part(i + 1));
        await player.setFilePath(file.path);
        if (mine != _run) return SpeakResult.stopped;
        // Completes when the piece ends, or when stop() interrupts it.
        await player.play();
        unawaited(file.delete().then((_) {}, onError: (Object _) {}));
        if (mine != _run) return SpeakResult.stopped;
      }
      return SpeakResult.spoken;
    } on Object {
      return mine == _run ? SpeakResult.failed : SpeakResult.stopped;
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
  Future<SpeakResult> speak(String text, {required String lang}) async {
    final mine = ++_run;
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
