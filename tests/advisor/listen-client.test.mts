import { test } from "node:test";
import assert from "node:assert/strict";

// The website's bilingual listening (createCloudVoice / createListener in
// lib/advisor-client.js): the microphone streamed to the realtime
// recogniser, one session for the whole conversation, the browser's own
// recognition when the site has none.

class FakeSR {
  lang = ""; continuous = false; interimResults = false;
  onstart?: () => void; onend?: () => void;
  start() { setTimeout(() => this.onstart?.(), 1); }
  stop() { setTimeout(() => this.onend?.(), 2); }
  abort() {}
}
(globalThis as any).window = { SpeechRecognition: FakeSR, isSecureContext: true };

const {
  createCloudVoice, createResampler, pcm16Base64, endsMidThought, createEchoFilter,
} = await import("../../lib/advisor-client.js");

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

class FakeSocket {
  static made: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  closed = false;
  onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.made.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 1);
  }
  send(m: string) { this.sent.push(JSON.parse(m)); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; setTimeout(() => this.onclose?.(), 0); }
  partial(text: string) { this.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text }) }); }
  commit(text: string) { this.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text }) }); }
  error(type: string) { this.onmessage?.({ data: JSON.stringify({ message_type: type, error: "x" }) }); }
  get lastWasSilence() { return Buffer.from(this.sent[this.sent.length - 1].audio_base_64, "base64").every(b => b === 0); }
}

class FakeContext {
  static last: FakeContext;
  sampleRate = 48000;
  state = "running";
  closed = false;
  proc: { onaudioprocess?: (e: unknown) => void } = {};
  constructor() { FakeContext.last = this; }
  resume() { return Promise.resolve(); }
  close() { this.closed = true; }
  get destination() { return {}; }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createScriptProcessor() {
    this.proc = { connect() {}, disconnect() {} } as any;
    return this.proc;
  }
  /** 2048 samples (about 43 ms at 48 kHz) at a level. */
  speak(level = 0.3) {
    const data = new Float32Array(2048).map((_, i) => (i % 2 ? level : -level));
    this.proc.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } });
  }
}

function rig(o: { mint?: boolean; mic?: string; holdMs?: number } = {}) {
  FakeSocket.made = [];
  const got = { states: [] as string[], final: [] as string[], errors: [] as string[], barged: [] as string[], stirs: 0, fetches: 0, tracksStopped: 0 };
  const v = createCloudVoice({
    onState: (s: string) => got.states.push(s),
    onFinal: (t: string) => got.final.push(t),
    onError: (c: string) => got.errors.push(c),
    onBarge: (t: string) => got.barged.push(t),
    onStir: () => { got.stirs++; },
    silenceMs: "turn",
    noSpeechMs: 60_000,
    holdMs: o.holdMs ?? 40,
    deps: {
      fetch: async () => {
        got.fetches++;
        return o.mint === false
          ? new Response("{}", { status: 503 })
          : new Response(JSON.stringify({ url: `wss://stt.test/r?token=t${got.fetches}`, sampleRate: 16000 }), { status: 200 });
      },
      WebSocket: FakeSocket,
      getUserMedia: async () => {
        if (o.mic) throw Object.assign(new Error("no"), { name: o.mic });
        return { getTracks: () => [{ stop: () => { got.tracksStopped++; } }] };
      },
      AudioContext: FakeContext,
    },
  });
  const sock = () => FakeSocket.made[FakeSocket.made.length - 1];
  return { v, got, sock };
}

test("resampling 48 kHz to 16 kHz keeps a third of the samples, continuously", () => {
  const r = createResampler(48000, 16000);
  const a = r(new Float32Array(2048).fill(0.5));
  const b = r(new Float32Array(2048).fill(0.5));
  assert.ok(Math.abs(a.length + b.length - (4096 / 3)) <= 2, `${a.length + b.length}`);
  assert.ok([...a, ...b].every(x => Math.abs(x - 0.5) < 1e-6));
});

test("16-bit PCM, little-endian, clipped", () => {
  const bytes = Buffer.from(pcm16Base64([0, 1, -1, 2]), "base64");
  assert.equal(bytes.length, 8);
  assert.equal(bytes.readInt16LE(0), 0);
  assert.equal(bytes.readInt16LE(2), 32767);
  assert.equal(bytes.readInt16LE(4), -32768);
  assert.equal(bytes.readInt16LE(6), 32767);
});

test("a sentence ending on a word with more to come", () => {
  assert.equal(endsMidThought("three bedrooms and"), true);
  assert.equal(endsMidThought("بدي شقة يعني"), true);
  assert.equal(endsMidThought("three bedrooms in Abdoun."), false);
});

test("one session hears Arabic, then English, with nothing to choose", async () => {
  const { v, got, sock } = rig();
  v.start("en");
  assert.equal(await v.open(), "ok");
  assert.equal(v.bilingual, true);
  sock().partial("بدي شقة");
  sock().commit("بدي شقة بعبدون.");
  assert.deepEqual(got.final, ["بدي شقة بعبدون."]);

  v.start("en");
  assert.equal(await v.open(), "ok");
  sock().commit("Actually, villas in Dabouq.");
  assert.deepEqual(got.final, ["بدي شقة بعبدون.", "Actually, villas in Dabouq."]);
  assert.equal(FakeSocket.made.length, 1, "the same session");
  assert.equal(got.fetches, 1, "one token");
  v.close();
});

test("the microphone goes out as 16 kHz PCM; between turns, silence", async () => {
  const { v, sock } = rig();
  v.start("ar");
  await v.open();
  FakeContext.last.speak();
  FakeContext.last.speak();
  const m = sock().sent[0];
  assert.equal(m.message_type, "input_audio_chunk");
  assert.equal(m.sample_rate, 16000);
  assert.equal(Buffer.from(m.audio_base_64, "base64").length, 1600, "50 ms");
  assert.equal(sock().lastWasSilence, false);
  v.cancel();
  FakeContext.last.speak();
  FakeContext.last.speak();
  assert.equal(sock().lastWasSilence, true);
  v.close();
});

test("a sentence that stops on \"and\" waits a moment for more", async () => {
  const { v, got, sock } = rig({ holdMs: 60 });
  v.start("en");
  await v.open();
  sock().commit("Three bedrooms and");
  await wait(20);
  assert.deepEqual(got.final, []);
  sock().partial("a garden");
  sock().commit("a garden.");
  assert.deepEqual(got.final, ["Three bedrooms and a garden."]);
  v.close();
});

test("a sentence begun before listening opened is not taken for the turn", async () => {
  const { v, got, sock } = rig();
  v.start("en");
  await v.open();
  v.cancel();
  sock().partial("the advisor heard back");
  v.start("en");
  sock().commit("the advisor heard back through the speaker.");
  sock().commit("What about Khalda?");
  assert.deepEqual(got.final, ["What about Khalda?"]);
  v.close();
});

test("listening through the answer: its echo is ignored, talking over it cuts in", async () => {
  const { v, got, sock } = rig();
  v.start("en");
  await v.open();
  sock().commit("Villas in Dabouq.");
  got.final.length = 0;
  const reply = "I found two villas in Dabouq. Do you want something cheaper?";
  v.start("en", { echo: createEchoFilter(reply) });
  sock().partial("I found two villas");
  sock().commit("I found two villas in Dabouq.");
  assert.deepEqual(got.barged, []);
  assert.deepEqual(got.final, []);
  sock().partial("I found two villas in Dabouq. Stop, show me Khalda");
  assert.equal(got.barged.length, 1);
  sock().commit("Stop, show me Khalda.");
  assert.deepEqual(got.final, ["Stop, show me Khalda."]);
  v.close();
});

test("no session to be had says so, and the microphone refused says that", async () => {
  const a = rig({ mint: false });
  a.v.start("en");
  assert.equal(await a.v.open(), "unavailable");
  a.v.close();
  const b = rig({ mic: "NotAllowedError" });
  b.v.start("en");
  assert.equal(await b.v.open(), "not-allowed");
  assert.equal(FakeSocket.made.length, 0);
});

test("a session that fails at once is not reopened in a loop", async () => {
  const { v, got, sock } = rig();
  v.start("en");
  await v.open();
  sock().error("transcriber_error");
  await wait(10);
  assert.equal(FakeSocket.made.length, 1);
  assert.deepEqual(got.errors, ["network"]);
  v.close();
});

test("closing lets go of the microphone, the audio and the session", async () => {
  const { v, got, sock } = rig();
  v.start("en");
  await v.open();
  const ctx = FakeContext.last;
  v.close();
  assert.equal(sock().closed, true);
  assert.equal(got.tracksStopped, 1);
  assert.equal(ctx.closed, true);
  assert.equal(v.listening, false);
});

test("createListener: bilingual when the site can, the browser's own when it cannot", async () => {
  const { createListener } = await import("../../lib/advisor-client.js");
  const w = (globalThis as any).window;
  w.AudioContext = FakeContext;
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, configurable: true });
  try {
    const make = (mint: boolean) => {
      const modes: string[] = [];
      const l = createListener({
        onMode: (m: string) => modes.push(m), onFinal() {}, onError() {}, onState() {},
        deps: {
          fetch: async () => (mint ? new Response(JSON.stringify({ url: "wss://stt.test/r?token=t" }), { status: 200 }) : new Response("{}", { status: 503 })),
          WebSocket: FakeSocket, AudioContext: FakeContext,
          getUserMedia: async () => ({ getTracks: () => [] }),
        },
      })!;
      return { l, modes };
    };
    const yes = make(true);
    assert.equal(yes.l.mode, null, "not known before the first start");
    yes.l.start("en");
    await wait(20);
    assert.deepEqual(yes.modes, ["cloud"]);
    assert.equal(yes.l.bilingual, true);
    assert.equal(yes.l.listening, true);
    yes.l.close();

    const no = make(false);
    no.l.start("ar");
    await wait(20);
    assert.deepEqual(no.modes, ["device"]);
    assert.equal(no.l.bilingual, false);
    assert.equal(no.l.listening, true, "the browser's recogniser took over the same turn");
    no.l.close();
  } finally {
    delete w.AudioContext;
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
  }
});
