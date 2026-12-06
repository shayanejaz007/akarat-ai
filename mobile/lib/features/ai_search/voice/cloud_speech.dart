import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:record/record.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'barge_in.dart' show endsMidThought;
import 'speech_service.dart';

/// The microphone, as 16-bit PCM at [sampleRate], mono. Overridable for tests.
abstract class MicSource {
  /// Asks for the microphone if needed.
  Future<bool> permission();
  Future<Stream<Uint8List>> start(int sampleRate);
  Future<void> stop();
}

/// A WebSocket to the recogniser. Overridable for tests.
abstract class SttSocket {
  Stream<dynamic> get messages;
  void send(String message);
  Future<void> close();
}

typedef SttConnect = Future<SttSocket> Function(Uri url);

/// Where to send the audio: a fresh single-use address from the website
/// (/api/ai/listen), or null when it has none to give.
typedef SttMint = Future<({Uri url, int sampleRate})?> Function();

/// Listening in Arabic and English at once.
///
/// A phone's own recogniser hears one language at a time, so the reader had
/// to say which they would speak. This streams the microphone to ElevenLabs'
/// realtime recogniser instead (the address and its single-use token come
/// from the website, which keeps the key), and that hears Jordanian Arabic
/// and English together, mixed in one sentence if need be.
///
/// One session serves a whole conversation: the microphone and the socket
/// stay open from the first [prepare] to [close], and [listen] and [cancel]
/// only decide whether what is heard is passed on. Between turns the
/// recogniser is sent silence, so nothing said then is taken for the next
/// turn. The microphone asks the platform for echo cancellation on Android,
/// so the advisor's own voice is mostly kept out; [EchoFilter] does the rest.
///
/// When the website has no recogniser, or it cannot be reached, everything
/// goes to [fallback], the phone's own recognition, one language at a time;
/// [bilingual] says which is in use, and the screens show the language
/// switch only for the phone's.
class CloudSpeechService implements SpeechService {
  CloudSpeechService({
    required this.mint,
    required this.fallback,
    MicSource? mic,
    SttConnect? connect,
    this.holdAfterUnfinished = const Duration(milliseconds: 900),
    this.shortestSession = const Duration(seconds: 5),
  }) : _mic = mic ?? RecordMic(),
       _connect = connect ?? ChannelSocket.connect;

  final SttMint mint;

  /// The phone's own recognition, when there is no session to be had.
  final SpeechService fallback;
  final MicSource _mic;
  final SttConnect _connect;

  /// How long a sentence that stopped on "and" or "يعني" waits for more
  /// before it counts as said.
  final Duration holdAfterUnfinished;

  /// A session that ends sooner than this after opening is not replaced:
  /// something is wrong that another would only repeat.
  final Duration shortestSession;

  /// Null: not tried yet in this conversation. False: the phone's own.
  bool? _cloud;
  SpeechFailure? _failure;
  SttSocket? _socket;
  StreamSubscription<dynamic>? _socketSub;
  StreamSubscription<Uint8List>? _micSub;
  Future<bool>? _opening;
  int _sampleRate = 16000;
  final _pending = BytesBuilder(copy: false);

  // The listener, while there is one.
  void Function(String, bool)? _onWords;
  void Function(double)? _onLevel;
  void Function(SpeechFailure)? _onFailure;
  bool get _open => _onWords != null;

  String _committed = '';
  String _partial = '';

  /// The recogniser was in the middle of a sentence when [listen] began:
  /// that sentence was said before, and is not passed on.
  bool _skipSentence = false;
  Timer? _hold;

  /// Bumped by [close], so a session that opens after it is dropped.
  int _gen = 0;

  /// ElevenLabs refused this account (its key, its quota): the phone's own
  /// recognition until the app restarts.
  static bool _refused = false;

  /// When the current session opened: one that ends at once is not
  /// reopened in a loop.
  DateTime _openedAt = DateTime(0);

  @override
  bool get bilingual => _cloud ?? false;

  @override
  SpeechFailure? get lastFailure => _cloud == false ? fallback.lastFailure : _failure;

  @override
  Future<bool> prepare() async {
    if (_cloud == false) return fallback.prepare();
    if (_socket != null) return true;
    final ok = !_refused && await _reopen();
    if (ok) return true;
    // Refused the microphone: the phone's recogniser would be refused too.
    if (_failure == SpeechFailure.denied) return false;
    _cloud = false;
    return fallback.prepare();
  }

  /// Opens a session, or joins the one already opening.
  Future<bool> _reopen() => _opening ??= _openSession().whenComplete(() => _opening = null);

  Future<bool> _openSession() async {
    final gen = _gen;
    _failure = null;
    final session = await _mintSafely();
    if (session == null || gen != _gen) return false;
    bool allowed;
    try {
      allowed = await _mic.permission();
    } on Object {
      allowed = false;
    }
    if (!allowed) {
      _failure = SpeechFailure.denied;
      return false;
    }
    if (gen != _gen) return false;
    final SttSocket socket;
    try {
      socket = await _connect(session.url).timeout(const Duration(seconds: 8));
    } on Object {
      return false;
    }
    if (gen != _gen) {
      unawaited(socket.close().catchError((Object _) {}));
      return false;
    }
    _openedAt = DateTime.now();
    _sampleRate = session.sampleRate;
    _socket = socket;
    _socketSub = socket.messages.listen(_onMessage, onDone: () => _ended(socket), onError: (_) => _ended(socket));
    if (_micSub == null) {
      try {
        final audio = await _mic.start(_sampleRate);
        if (gen != _gen) {
          await _mic.stop();
          return false;
        }
        _micSub = audio.listen(_onAudio, onError: (_) => _micFailed());
      } on Object {
        await _drop();
        return false;
      }
    }
    _cloud = true;
    return true;
  }

  Future<({Uri url, int sampleRate})?> _mintSafely() async {
    try {
      return await mint().timeout(const Duration(seconds: 8));
    } on Object {
      return null;
    }
  }

  @override
  Future<List<String>> localeIds() async => _cloud == true ? const [bilingualLocale] : fallback.localeIds();

  @override
  Future<void> listen({
    required String localeId,
    required void Function(String words, bool isFinal) onWords,
    required void Function(double level) onLevel,
    required void Function(SpeechFailure failure) onFailure,
    required void Function() onDone,
    bool keepOpen = false,
  }) async {
    if (_cloud != true) {
      return fallback.listen(
        localeId: localeId == bilingualLocale ? 'en_US' : localeId,
        onWords: onWords,
        onLevel: onLevel,
        onFailure: onFailure,
        onDone: onDone,
        keepOpen: keepOpen,
      );
    }
    _reset();
    _skipSentence = _partial.isNotEmpty;
    _partial = '';
    _onWords = onWords;
    _onLevel = onLevel;
    _onFailure = onFailure;
  }

  /// Stops passing words on. The session itself stays open for the next turn.
  @override
  Future<void> stop() => cancel();

  @override
  Future<void> cancel() async {
    if (_cloud == false) return fallback.cancel();
    _reset();
    _onWords = null;
    _onLevel = null;
    _onFailure = null;
  }

  @override
  Future<void> close() async {
    _gen++;
    await cancel();
    final wasDevice = _cloud == false;
    _cloud = null;
    await _drop();
    _pending.clear();
    await _micSub?.cancel();
    _micSub = null;
    try {
      await _mic.stop();
    } on Object {
      // Already stopped.
    }
    if (wasDevice) await fallback.close();
  }

  void _reset() {
    _hold?.cancel();
    _committed = '';
    _skipSentence = false;
  }

  Future<void> _drop() async {
    final socket = _socket;
    _socket = null;
    await _socketSub?.cancel();
    _socketSub = null;
    if (socket != null) unawaited(socket.close().catchError((Object _) {}));
  }

  // ── Audio ─────────────────────────────────────────────────────────────

  void _onAudio(Uint8List chunk) {
    if (_open) _onLevel?.call(levelDb(chunk));
    _pending.add(chunk);
    // About 50 ms a message.
    if (_pending.length < _sampleRate ~/ 10) return;
    final bytes = _pending.takeBytes();
    final socket = _socket;
    if (socket == null) return;
    // Between turns the recogniser hears silence, not the room.
    final audio = _open ? bytes : Uint8List(bytes.length);
    try {
      socket.send(
        jsonEncode({
          'message_type': 'input_audio_chunk',
          'audio_base_64': base64Encode(audio),
          'commit': false,
          'sample_rate': _sampleRate,
        }),
      );
    } on Object {
      // The socket is closing; _ended reconnects.
    }
  }

  void _micFailed() {
    _onFailure?.call(SpeechFailure.other);
    unawaited(close());
  }

  // ── What the recogniser says ──────────────────────────────────────────

  void _onMessage(dynamic raw) {
    if (raw is! String) return;
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException {
      return;
    }
    if (decoded is! Map) return;
    final type = decoded['message_type'];
    final text = decoded['text'] is String ? (decoded['text'] as String).trim() : '';
    switch (type) {
      case 'partial_transcript':
        _partial = text;
        if (_skipSentence || !_open || text.isEmpty) return;
        _hold?.cancel();
        _onWords?.call(_join(_committed, text), false);
      case 'committed_transcript':
        _partial = '';
        if (_skipSentence) {
          _skipSentence = false;
          return;
        }
        if (!_open || text.isEmpty) return;
        _committed = _join(_committed, text);
        _hold?.cancel();
        if (endsMidThought(_committed)) {
          _onWords?.call(_committed, false);
          _hold = Timer(holdAfterUnfinished, _finish);
        } else {
          _finish();
        }
      case 'auth_error' || 'quota_exceeded' || 'unaccepted_terms':
        _refused = true;
        unawaited(_socket?.close());
      case final String t when t.endsWith('error') || t.endsWith('exceeded') || t == 'rate_limited':
        // The session will not hear any more; _ended opens another.
        unawaited(_socket?.close());
    }
  }

  void _finish() {
    final said = _committed;
    _committed = '';
    if (said.isEmpty || !_open) return;
    _onWords?.call(said, true);
  }

  /// The session ended: its time limit, the network, ElevenLabs. Another is
  /// opened at once for the same conversation; if that fails, the listener
  /// hears why.
  void _ended(SttSocket socket) {
    if (!identical(socket, _socket)) return;
    _socket = null;
    _socketSub = null;
    _partial = '';
    final brief = DateTime.now().difference(_openedAt) < shortestSession;
    Future<bool> again() async => !_refused && !brief && await _reopen();
    unawaited(
      again().then((ok) {
        if (ok) return;
        _onFailure?.call(_failure ?? SpeechFailure.network);
        unawaited(close());
      }),
    );
  }

  /// For tests: forget that ElevenLabs refused.
  static void resetRefusal() => _refused = false;

  static String _join(String a, String b) => a.isEmpty ? b : (b.isEmpty ? a : '$a $b');
}

/// The "locale" of listening in both languages: the screens pass it back to
/// [SpeechService.listen], which ignores it.
const bilingualLocale = 'ar+en';

/// Loudness of a chunk of 16-bit little-endian PCM, in decibels below full
/// scale: about -90 for silence, 0 at the loudest.
double levelDb(Uint8List pcm) {
  final n = pcm.length ~/ 2;
  if (n == 0) return -90;
  final data = ByteData.sublistView(pcm);
  var sum = 0.0;
  for (var i = 0; i < n; i++) {
    final s = data.getInt16(i * 2, Endian.little) / 32768.0;
    sum += s * s;
  }
  final rms = math.sqrt(sum / n);
  return rms <= 0.00003 ? -90 : 20 * math.log(rms) / math.ln10;
}

/// The microphone through the record package.
class RecordMic implements MicSource {
  AudioRecorder? _recorder;

  @override
  Future<bool> permission() => (_recorder ??= AudioRecorder()).hasPermission();

  @override
  Future<Stream<Uint8List>> start(int sampleRate) {
    final recorder = _recorder ??= AudioRecorder();
    final android = Platform.isAndroid;
    return recorder.startStream(
      RecordConfig(
        encoder: AudioEncoder.pcm16bits,
        sampleRate: sampleRate,
        numChannels: 1,
        // Android: the platform's echo canceller keeps most of the advisor's
        // voice out of the microphone. iOS's (voice processing) also turns
        // down every other sound the app plays, the advisor's voice
        // included, so iOS records plainly and EchoFilter tells the two
        // apart.
        echoCancel: android,
        noiseSuppress: android,
        autoGain: android,
        androidConfig: const AndroidRecordConfig(
          audioSource: AndroidAudioSource.voiceCommunication,
          // A Bluetooth headset keeps its good sound for the advisor's voice.
          manageBluetooth: false,
        ),
        iosConfig: const IosRecordConfig(
          categoryOptions: [
            IosAudioCategoryOption.defaultToSpeaker,
            IosAudioCategoryOption.allowBluetooth,
            IosAudioCategoryOption.allowBluetoothA2DP,
          ],
        ),
      ),
    );
  }

  @override
  Future<void> stop() async {
    final recorder = _recorder;
    _recorder = null;
    if (recorder == null) return;
    await recorder.stop();
    await recorder.dispose();
  }
}

/// A WebSocket through web_socket_channel.
class ChannelSocket implements SttSocket {
  ChannelSocket._(this._channel);
  final WebSocketChannel _channel;

  static Future<SttSocket> connect(Uri url) async {
    final channel = WebSocketChannel.connect(url);
    await channel.ready;
    return ChannelSocket._(channel);
  }

  @override
  Stream<dynamic> get messages => _channel.stream;

  @override
  void send(String message) => _channel.sink.add(message);

  @override
  Future<void> close() async => _channel.sink.close();
}

/// Asks the website for a listening session.
SttMint mintFromSite(Dio dio) => () async {
  try {
    final res = await dio.post<Object?>('/api/ai/listen', options: Options(receiveTimeout: const Duration(seconds: 8)));
    final data = res.data;
    if (data is! Map || data['url'] is! String) return null;
    final url = Uri.tryParse(data['url'] as String);
    if (url == null || url.scheme != 'wss') return null;
    final rate = data['sampleRate'];
    return (url: url, sampleRate: rate is int && rate > 0 ? rate : 16000);
  } on Object {
    return null;
  }
};
