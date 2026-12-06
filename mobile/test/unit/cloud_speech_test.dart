import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:akarat/features/ai_search/voice/cloud_speech.dart';
import 'package:akarat/features/ai_search/voice/speech_service.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fakes.dart';

// Bilingual listening (CloudSpeechService): the microphone streamed to the
// realtime recogniser, one session for the whole conversation, the phone's
// own recognition when there is none.

class _Mic implements MicSource {
  _Mic({this.allowed = true});
  final bool allowed;
  StreamController<Uint8List>? audio;
  int starts = 0;
  int stops = 0;

  @override
  Future<bool> permission() async => allowed;

  @override
  Future<Stream<Uint8List>> start(int sampleRate) async {
    starts++;
    audio = StreamController<Uint8List>();
    return audio!.stream;
  }

  @override
  Future<void> stop() async {
    stops++;
    await audio?.close();
  }

  /// 50 ms of a tone at [amplitude] (0 is silence).
  void speak([int amplitude = 8000]) {
    final b = ByteData(1600);
    for (var i = 0; i < 800; i++) {
      b.setInt16(i * 2, i.isEven ? amplitude : -amplitude, Endian.little);
    }
    audio!.add(b.buffer.asUint8List());
  }
}

class _Socket implements SttSocket {
  final incoming = StreamController<dynamic>();
  final sent = <Map<String, dynamic>>[];
  bool closed = false;

  @override
  Stream<dynamic> get messages => incoming.stream;

  @override
  void send(String message) => sent.add(jsonDecode(message) as Map<String, dynamic>);

  @override
  Future<void> close() async {
    if (closed) return;
    closed = true;
    await incoming.close();
  }

  void partial(String text) => incoming.add(jsonEncode({'message_type': 'partial_transcript', 'text': text}));
  void commit(String text) => incoming.add(jsonEncode({'message_type': 'committed_transcript', 'text': text}));
  void error(String type) => incoming.add(jsonEncode({'message_type': type, 'error': 'x'}));

  /// Whether the last audio sent was all zeros.
  bool get lastWasSilence => base64Decode(sent.last['audio_base_64'] as String).every((b) => b == 0);
}

class _Rig {
  _Rig({bool mints = true, bool allowed = true, Duration shortest = const Duration(seconds: 5)})
    : mic = _Mic(allowed: allowed) {
    service = CloudSpeechService(
      mint: () async {
        mintCount++;
        return mints ? (url: Uri.parse('wss://stt.test/realtime?token=t$mintCount'), sampleRate: 16000) : null;
      },
      fallback: device,
      mic: mic,
      connect: (url) async {
        urls.add(url);
        final s = _Socket();
        sockets.add(s);
        return s;
      },
      holdAfterUnfinished: const Duration(milliseconds: 80),
      shortestSession: shortest,
    );
  }

  final _Mic mic;
  final device = FakeSpeechService();
  late final CloudSpeechService service;
  final sockets = <_Socket>[];
  final urls = <Uri>[];
  int mintCount = 0;
  final words = <(String, bool)>[];
  final levels = <double>[];
  final failures = <SpeechFailure>[];

  _Socket get socket => sockets.last;

  Future<void> listen({bool keepOpen = false}) => service.listen(
    localeId: bilingualLocale,
    keepOpen: keepOpen,
    onWords: (w, f) => words.add((w, f)),
    onLevel: levels.add,
    onFailure: failures.add,
    onDone: () {},
  );
}

Future<void> _settle() => Future<void>.delayed(Duration.zero);

void main() {
  setUp(CloudSpeechService.resetRefusal);

  test('one session hears Arabic and English, with no language to choose', () async {
    final r = _Rig();
    expect(await r.service.prepare(), isTrue);
    expect(r.service.bilingual, isTrue);
    expect(await r.service.localeIds(), [bilingualLocale]);
    await r.listen();
    r.socket.partial('بدي شقة');
    r.socket.partial('بدي شقة بعبدون');
    await _settle();
    expect(r.words.last, ('بدي شقة بعبدون', false));
    r.socket.commit('بدي شقة بعبدون.');
    await _settle();
    expect(r.words.last, ('بدي شقة بعبدون.', true));

    // The next turn, in English, on the same session.
    await r.service.cancel();
    expect(await r.service.prepare(), isTrue);
    await r.listen();
    r.socket.commit('Actually, show me villas in Dabouq.');
    await _settle();
    expect(r.words.last, ('Actually, show me villas in Dabouq.', true));
    expect(r.sockets, hasLength(1));
    expect(r.mintCount, 1);
    expect(r.mic.starts, 1);
  });

  test('a sentence that stops on "and" or "يعني" waits for more', () async {
    final r = _Rig();
    await r.service.prepare();
    await r.listen();
    r.socket.commit('I want three bedrooms and');
    await _settle();
    expect(r.words.last, ('I want three bedrooms and', false));
    r.socket.partial('a garden');
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(r.words.where((w) => w.$2), isEmpty, reason: 'still talking: not the end of the turn');
    r.socket.commit('a garden.');
    await _settle();
    expect(r.words.last, ('I want three bedrooms and a garden.', true));

    r.words.clear();
    r.socket.commit('بدي شقة يعني');
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(r.words.last, ('بدي شقة يعني', true), reason: 'nothing more came: the turn ends after the wait');
  });

  test('between turns the recogniser hears silence, and nothing is passed on', () async {
    final r = _Rig();
    await r.service.prepare();
    r.mic.speak();
    await _settle();
    expect(r.socket.lastWasSilence, isTrue);
    r.socket.commit('said while the advisor was thinking');
    await _settle();
    expect(r.words, isEmpty);
    expect(r.levels, isEmpty);

    await r.listen();
    r.mic.speak();
    await _settle();
    expect(r.socket.lastWasSilence, isFalse);
    expect(r.socket.sent.last['message_type'], 'input_audio_chunk');
    expect(r.socket.sent.last['sample_rate'], 16000);
    expect(r.levels.last, greaterThan(-30));
  });

  test('a sentence begun before listening opened is not taken for the turn', () async {
    final r = _Rig();
    await r.service.prepare();
    r.socket.partial('the advisor heard back');
    await _settle();
    await r.listen();
    r.socket.partial('the advisor heard back through');
    r.socket.commit('the advisor heard back through the speaker.');
    r.socket.commit('Stop, what about Khalda?');
    await _settle();
    expect(r.words, [('Stop, what about Khalda?', true)]);
  });

  test('a session that ends is replaced for the same conversation', () async {
    final r = _Rig(shortest: Duration.zero);
    await r.service.prepare();
    await r.listen(keepOpen: true);
    r.socket.error('session_time_limit_exceeded');
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(r.sockets.length, 2, reason: 'a new session, with a new token');
    expect(r.mintCount, 2);
    expect(r.mic.starts, 1, reason: 'the microphone stays open');
    expect(r.failures, isEmpty);
    // Still listening, on the new one.
    r.socket.commit('Three bedrooms.');
    await _settle();
    expect(r.words.last, ('Three bedrooms.', true));
  });

  test('a session that fails at once is not reopened in a loop', () async {
    final r = _Rig();
    await r.service.prepare();
    await r.listen();
    r.socket.error('transcriber_error');
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(r.sockets, hasLength(1));
    expect(r.failures, [SpeechFailure.network]);
  });

  test('ElevenLabs refusing the account: the phone recognises from then on', () async {
    final r = _Rig();
    await r.service.prepare();
    await r.listen();
    r.socket.error('quota_exceeded');
    await _settle();
    await _settle();
    expect(r.failures, [SpeechFailure.network]);
    expect(r.mic.stops, 1);
    // The next attempt does not try again.
    expect(await r.service.prepare(), isTrue);
    expect(r.service.bilingual, isFalse);
    expect(r.mintCount, 1);
  });

  test('no session to be had: the phone recognises, one language at a time', () async {
    final r = _Rig(mints: false);
    expect(await r.service.prepare(), isTrue);
    expect(r.service.bilingual, isFalse);
    expect(await r.service.localeIds(), r.device.locales);
    await r.service.listen(localeId: 'ar_JO', onWords: (_, _) {}, onLevel: (_) {}, onFailure: (_) {}, onDone: () {});
    expect(r.device.listenedIn, ['ar_JO']);
    expect(r.mic.starts, 0);
  });

  test('the microphone refused: no fallback, and the reader is told why', () async {
    final r = _Rig(allowed: false);
    expect(await r.service.prepare(), isFalse);
    expect(r.service.lastFailure, SpeechFailure.denied);
    expect(r.sockets, isEmpty);
  });

  test('closing lets go of the microphone and the session, and the next conversation starts afresh', () async {
    final r = _Rig();
    await r.service.prepare();
    await r.service.close();
    expect(r.socket.closed, isTrue);
    expect(r.mic.stops, 1);
    expect(r.service.bilingual, isFalse);
    expect(await r.service.prepare(), isTrue);
    expect(r.sockets, hasLength(2));
    expect(r.service.bilingual, isTrue);
  });

  test('loudness of a chunk', () {
    expect(levelDb(Uint8List(3200)), -90);
    final loud = ByteData(4)
      ..setInt16(0, 32767, Endian.little)
      ..setInt16(2, -32767, Endian.little);
    expect(levelDb(loud.buffer.asUint8List()), closeTo(0, 0.01));
  });
}
