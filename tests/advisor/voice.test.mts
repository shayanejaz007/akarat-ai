import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// A stand-in for the browser's speech recognition, driven by the test.
type Fake = {
  lang: string; continuous: boolean; interimResults: boolean;
  started: boolean; stopped: boolean; aborted: boolean;
  onstart?: () => void; onresult?: (e: unknown) => void; onerror?: (e: unknown) => void; onend?: () => void; onspeechstart?: () => void;
  start(): void; stop(): void; abort(): void;
};
const made: Fake[] = [];
class FakeSR {
  lang = ""; continuous = false; interimResults = false;
  started = false; stopped = false; aborted = false;
  onstart?: () => void; onresult?: (e: unknown) => void; onerror?: (e: unknown) => void; onend?: () => void; onspeechstart?: () => void;
  constructor() { made.push(this as unknown as Fake); }
  start() { this.started = true; setTimeout(() => this.onstart?.(), 1); }
  // Like a browser: stop() finalises what was being recognised, then ends.
  stop() { this.stopped = true; setTimeout(() => this.onend?.(), 5); }
  abort() { this.aborted = true; }
}
(globalThis as any).window = { SpeechRecognition: FakeSR, isSecureContext: true };

const { createVoice, joinSpeech, createEchoFilter } = await import("../../lib/advisor-client.js");

const last = () => made[made.length - 1];
const results = (...items: [string, boolean][]) => ({ resultIndex: 0, results: items.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function dictation(o: { silenceMs?: number; noSpeechMs?: number } = {}) {
  const got: { states: string[]; final: string[]; errors: string[]; barged: string[] } = { states: [], final: [], errors: [], barged: [] };
  const v = createVoice({
    onBarge: (t: string) => got.barged.push(t),
    onState: (s: string) => got.states.push(s),
    onFinal: (t: string) => got.final.push(t),
    onError: (c: string) => got.errors.push(c),
    silenceMs: o.silenceMs ?? 60_000,
    noSpeechMs: o.noSpeechMs ?? 60_000,
  })!;
  return { v, got };
}

beforeEach(() => { made.length = 0; });

test("joinSpeech: a repeat of the earlier words replaces them; new words are added", () => {
  assert.equal(joinSpeech("", "hello"), "hello");
  assert.equal(joinSpeech("apartments in", "apartments in Khalda"), "apartments in Khalda");
  assert.equal(joinSpeech("apartments in Khalda", "Khalda"), "apartments in Khalda");
  assert.equal(joinSpeech("apartments in Khalda", "with a garden"), "apartments in Khalda with a garden");
  assert.equal(joinSpeech("بدي شقة", "بدي شقة بعبدون"), "بدي شقة بعبدون");
});

test("nothing reaches the page while speaking; Done delivers the whole transcript once", async () => {
  const { v, got } = dictation();
  v.start("en");
  await wait(5);
  const r = last();
  assert.equal(r.lang, "en-US");
  assert.equal(r.continuous, true);
  r.onspeechstart?.();
  r.onresult?.(results(["apartments in", false]));
  r.onresult?.(results(["apartments in Khalda", true], ["with a", false]));
  assert.deepEqual(got.final, [], "no words before the end");
  assert.ok(got.states.includes("hearing"));
  v.done();
  assert.equal(got.states.at(-1), "finishing");
  r.onresult?.(results(["apartments in Khalda", true], ["with a garden", true]));
  await wait(20);
  assert.deepEqual(got.final, ["apartments in Khalda with a garden"]);
  assert.equal(got.states.at(-1), "idle");
  assert.equal(v.listening, false);
});

test("a pause after speech finishes by itself", async () => {
  const { v, got } = dictation({ silenceMs: 300 });
  v.start("ar");
  await wait(5);
  assert.equal(last().lang, "ar-JO");
  last().onresult?.(results(["بدي شقة بعمان بسعر أقل من ٧٠ ألف دينار", true]));
  await wait(700);
  assert.deepEqual(got.final, ["بدي شقة بعمان بسعر أقل من ٧٠ ألف دينار"]);
});

test("Android's repeated results are not doubled", async () => {
  const { v, got } = dictation();
  v.start("en");
  await wait(5);
  last().onresult?.(results(["three bedrooms", true], ["three bedrooms in Abdoun", true]));
  v.done();
  await wait(20);
  assert.deepEqual(got.final, ["three bedrooms in Abdoun"]);
});

test("a browser that stops at every pause is restarted, and the words are kept", async () => {
  const { v, got } = dictation({ silenceMs: 60_000 });
  v.start("en");
  await wait(5);
  const first = last();
  first.onresult?.(results(["a villa in Dabouq", true]));
  first.onend?.();
  await wait(5);
  assert.equal(made.length, 2, "listening again");
  last().onresult?.(results(["under 600,000", true]));
  v.done();
  await wait(20);
  assert.deepEqual(got.final, ["a villa in Dabouq under 600,000"]);
});

test("cancel discards everything", async () => {
  const { v, got } = dictation();
  v.start("en");
  await wait(5);
  last().onresult?.(results(["never mind", true]));
  v.cancel();
  await wait(20);
  assert.deepEqual(got.final, []);
  assert.deepEqual(got.errors, []);
  assert.equal(last().aborted, true);
  assert.equal(got.states.at(-1), "idle");
});

test("silence from the start is reported, not left listening", async () => {
  const { v, got } = dictation({ noSpeechMs: 300 });
  v.start("en");
  await wait(700);
  assert.deepEqual(got.errors, ["no-speech"]);
  assert.equal(v.listening, false);
});

test("a blocked microphone is reported; words heard before a failure are kept", async () => {
  let d = dictation();
  d.v.start("en");
  await wait(5);
  last().onerror?.({ error: "service-not-allowed" });
  assert.deepEqual(d.got.errors, ["not-allowed"]);

  d = dictation();
  d.v.start("en");
  await wait(5);
  last().onresult?.(results(["flats in Khalda", true]));
  last().onerror?.({ error: "network" });
  assert.deepEqual(d.got.final, ["flats in Khalda"]);
  assert.deepEqual(d.got.errors, []);
});

test("an unsupported dialect falls back quietly; switching language keeps what was said", async () => {
  const { v, got } = dictation();
  v.start("ar");
  await wait(5);
  last().onerror?.({ error: "language-not-supported" });
  await wait(5);
  assert.equal(last().lang, "ar-SA");
  last().onresult?.(results(["شقة", true]));
  v.setLang("en");
  await wait(5);
  assert.equal(last().lang, "en-US");
  last().onresult?.(results(["with a garden", true]));
  v.done();
  await wait(20);
  assert.deepEqual(got.final, ["شقة with a garden"]);
});

/* ── Cutting in while the advisor talks ── */

const reply = "هلا! لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك. أحسن وحدة سعرها 120,000 دينار. بتحب أحجزلك معاينة؟";

test("echo filter: the reply heard back, numbers said aloud included, is not the person", () => {
  const e = createEchoFilter(reply);
  assert.equal(e.take("هلا لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك احسن وحده سعرها مية وعشرين الف دينار"), null);
  assert.equal(createEchoFilter("I found three flats in Abdoun within your budget").take("I found three flat in Abdou within your budget"), null);
  assert.equal(e.interrupted, false);
});

test("echo filter: two new words in a row, or one meaning stop, are the person; the cut then stays put", () => {
  const e = createEchoFilter(reply);
  assert.equal(e.take("هلا لقيتلك كتير ثلاث"), null, "one stray word is not enough");
  assert.equal(e.take("هلا لقيتلك ثلاث شقق بدي فيلا بدابوق"), "بدي فيلا بدابوق");
  assert.equal(e.take("هلا لقيتلك ثلاث شقق بدي فيلا بدابوق ضمن ميزانيتك"), "بدي فيلا بدابوق ضمن ميزانيتك");
  assert.equal(createEchoFilter(reply).take("هلا لقيتلك استني"), "استني");
  assert.equal(createEchoFilter("Wait for the owner to reply.").take("wait for the owner"), null, "unless the reply says it");
});

test("listening through a reply: the echo is ignored, the person cutting in is heard from their first word", async () => {
  const { v, got } = dictation({ silenceMs: 300, noSpeechMs: 200 });
  v.start("ar", { echo: createEchoFilter(reply) });
  await wait(5);
  last().onresult?.(results(["هلا لقيتلك ثلاث شقق", false]));
  await wait(400);
  assert.deepEqual(got.barged, [], "the reply heard back");
  assert.deepEqual(got.errors, [], "and no 'no speech' while the reply plays");
  assert.ok(!got.states.includes("hearing"));
  // The recogniser stops by itself mid-reply: it listens on.
  last().onend?.();
  await wait(5);
  assert.equal(v.listening, true);
  last().onresult?.(results(["ثلاث شقق بدي فيلا بدابوق", false]));
  assert.deepEqual(got.barged, ["بدي فيلا بدابوق"]);
  assert.equal(got.states.at(-1), "hearing");
  last().onresult?.(results(["ثلاث شقق بدي فيلا بدابوق بأقل من مليون", true]));
  await wait(700);
  assert.deepEqual(got.final, ["بدي فيلا بدابوق بأقل من مليون"]);
});

test("listening through a reply that the microphone cannot: no error, the reply just plays on", async () => {
  const { v, got } = dictation();
  v.start("en", { echo: createEchoFilter("Here are two villas.") });
  await wait(5);
  last().onerror?.({ error: "not-allowed" });
  assert.deepEqual(got.errors, []);
  assert.equal(v.listening, false);
});

const { endOfTurnPause } = await import("../../lib/advisor-client.js");

test("a turn ends on about a second's pause, longer mid-thought or after a word or two", () => {
  assert.equal(endOfTurnPause("find me a villa in Dabouq"), 1000);
  assert.equal(endOfTurnPause("بدي شقة بعبدون ثلاث غرف"), 1000);
  assert.ok(endOfTurnPause("find me a villa in") > 1500);
  assert.ok(endOfTurnPause("بدي شقة بعبدون يعني") > 1500);
  assert.ok(endOfTurnPause("villas") > 1000);
});

test("silenceMs 'turn': a finished thought is sent after about a second, an unfinished one waits", async () => {
  const got: string[] = [];
  const v = createVoice({ onFinal: (t: string) => got.push(t), silenceMs: "turn", noSpeechMs: 60_000 })!;
  v.start("en");
  await wait(5);
  last().onresult?.(results(["find me a villa in", false]));
  await wait(1300);
  assert.deepEqual(got, [], "stopped on 'in': more is coming");
  last().onresult?.(results(["find me a villa in Dabouq", false]));
  await wait(700);
  assert.deepEqual(got, []);
  await wait(700);
  assert.deepEqual(got, ["find me a villa in Dabouq"]);
});

test("echo filter: someone following along does not cut in; a stray word stirs; 'no' and 'لا' do cut in", () => {
  const en = createEchoFilter("I found two villas in Dabouq. Do you want something cheaper?");
  assert.equal(en.take("I found two mm hmm yeah okay"), null);
  assert.equal(en.stirring, false);
  assert.equal(en.take("I found two villas pizza"), null);
  assert.equal(en.stirring, true);
  assert.equal(createEchoFilter("I found two villas").take("I found no"), "no");
  assert.equal(createEchoFilter("لقيتلك فيلتين بدابوق").take("لقيتلك اه تمام"), null);
  assert.equal(createEchoFilter("لقيتلك فيلتين بدابوق").take("لقيتلك لا"), "لا");
});

test("echo filter: words of the reply written after listening began are its echo too", () => {
  const echo = createEchoFilter("I found two villas in Dabouq.");
  echo.add("One has a private pool and garden.");
  assert.equal(echo.take("one has a private pool and garden"), null);
});

test("listening through a reply: a stray word turns the voice down (onStir) without cutting in", async () => {
  let stirred = 0;
  const barged: string[] = [];
  const v = createVoice({ onBarge: (t: string) => barged.push(t), onStir: () => stirred++, silenceMs: 300, noSpeechMs: 200 })!;
  v.start("en", { echo: createEchoFilter("I found two villas in Dabouq") });
  await wait(5);
  last().onresult?.(results(["I found two villas pizza", false]));
  assert.equal(stirred, 1);
  assert.deepEqual(barged, []);
  v.cancel();
});
