import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ElevenLabsError } from "@elevenlabs/elevenlabs-js";
import {
  ELEVENLABS_ARABIC_VOICE,
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_DEFAULT_VOICE,
  ELEVENLABS_REST_MS,
  resetSpeech,
  speechProviders,
  synthesize,
  WARM_EVERY_MS,
  warmSpeech,
  type ElevenLabsTts,
} from "../../lib/speech.ts";

// The server side of the advisor's voice (lib/speech.ts, behind
// /api/ai/speech): which provider reads, and what happens when one says no.

const audio = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } });
const refusal = (statusCode: number, detail: object) => new ElevenLabsError({ message: "no", statusCode, body: { detail } });

type Call = { voiceId: string; request: Record<string, unknown> };
let calls: Call[] = [];
let answer: (call: Call) => ReadableStream<Uint8Array> = () => audio();
const fake: ElevenLabsTts = {
  textToSpeech: {
    stream: async (voiceId, request) => {
      const call = { voiceId, request };
      calls.push(call);
      return answer(call);
    },
  },
};
let clock = 1_000_000;
let azureCalls = 0;
const azureFetch = (async () => {
  azureCalls++;
  return new Response(audio(), { status: 200 });
}) as unknown as typeof fetch;
const deps = (env: Record<string, string>) => ({ env, now: () => clock, elevenLabs: () => fake, fetch: azureFetch });

const quiet = console.warn;
beforeEach(() => {
  resetSpeech();
  calls = [];
  azureCalls = 0;
  answer = () => audio();
  clock = 1_000_000;
  console.warn = () => {};
});
test.after(() => { console.warn = quiet; });

test("the key alone is enough: Lina reads Arabic, Sarah English, with the newest model and the language", async () => {
  const out = await synthesize("أهلاً", "ar", undefined, deps({ ELEVENLABS_API_KEY: "k" }));
  await synthesize("Hello", "en", undefined, deps({ ELEVENLABS_API_KEY: "k" }));
  assert.equal(out?.provider, "elevenlabs");
  assert.deepEqual(calls.map(c => c.voiceId), [ELEVENLABS_ARABIC_VOICE, ELEVENLABS_DEFAULT_VOICE]);
  assert.equal(calls[1].request.languageCode, "en");
  assert.equal(calls[0].request.modelId, ELEVENLABS_DEFAULT_MODEL);
  assert.equal(calls[0].request.languageCode, "ar");
  // Eleven v4 refuses style and speaker boost.
  assert.deepEqual(Object.keys(calls[0].request.voiceSettings as object).sort(), ["similarityBoost", "stability"]);
});

test("a chosen voice, an English one, and an older model's settings", async () => {
  const env = { ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "jordan", ELEVENLABS_VOICE_ID_EN: "english", ELEVENLABS_MODEL: "eleven_multilingual_v2" };
  await synthesize("أهلاً", "ar", undefined, deps(env));
  await synthesize("Hello", "en", undefined, deps(env));
  assert.deepEqual(calls.map(c => c.voiceId), ["jordan", "english"]);
  assert.equal(calls[0].request.languageCode, undefined);
  assert.equal((calls[0].request.voiceSettings as { style?: number }).style, 0.3);
});

test("a library voice on a plan that no longer allows it falls back to the built-in one", async () => {
  answer = ({ voiceId }) => {
    if (voiceId !== ELEVENLABS_DEFAULT_VOICE) throw refusal(402, { code: "paid_plan_required", status: "payment_required" });
    return audio();
  };
  const out = await synthesize("أهلاً", "ar", undefined, deps({ ELEVENLABS_API_KEY: "k" }));
  assert.equal(out?.provider, "elevenlabs");
  assert.deepEqual(calls.map(c => c.voiceId), [ELEVENLABS_ARABIC_VOICE, ELEVENLABS_DEFAULT_VOICE]);
});

test("warming says a word with each library voice, at most every few minutes", async () => {
  const env = { ELEVENLABS_API_KEY: "k" };
  assert.equal(await warmSpeech(deps(env)), 1);
  // Only Lina: Sarah, built in, is always ready.
  assert.deepEqual(calls.map(c => [c.voiceId, c.request.text]), [[ELEVENLABS_ARABIC_VOICE, "أهلاً"]]);
  assert.equal(await warmSpeech(deps(env)), 0, "asked again at once: not again");
  clock += WARM_EVERY_MS;
  assert.equal(await warmSpeech(deps(env)), 1);
  // Two chosen library voices are both warmed.
  resetSpeech();
  calls = [];
  await warmSpeech(deps({ ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "jordan", ELEVENLABS_VOICE_ID_EN: "english" }));
  assert.deepEqual(calls.map(c => c.voiceId).sort(), ["english", "jordan"]);
});

test("warming never throws, and does nothing without ElevenLabs", async () => {
  answer = () => { throw refusal(500, {}); };
  assert.equal(await warmSpeech(deps({ ELEVENLABS_API_KEY: "k" })), 0);
  assert.equal(await warmSpeech(deps({ AZURE_SPEECH_KEY: "a", AZURE_SPEECH_REGION: "westeurope" })), 0);
});

test("out of characters: no voice for a while, then ElevenLabs is asked again", async () => {
  answer = () => { throw refusal(401, { status: "quota_exceeded", message: "This request exceeds your quota" }); };
  const env = { ELEVENLABS_API_KEY: "k" };
  assert.equal(await synthesize("أهلاً", "ar", undefined, deps(env)), null);
  assert.deepEqual(speechProviders(deps(env)), []);
  clock += ELEVENLABS_REST_MS;
  assert.deepEqual(speechProviders(deps(env)), ["elevenlabs"]);
});

test("ElevenLabs failing hands the sentence to Azure, and Azure stands in while it rests", async () => {
  answer = () => { throw refusal(401, { status: "quota_exceeded" }); };
  const env = { ELEVENLABS_API_KEY: "k", AZURE_SPEECH_KEY: "a", AZURE_SPEECH_REGION: "westeurope" };
  assert.equal((await synthesize("أهلاً", "ar", undefined, deps(env)))?.provider, "azure");
  assert.equal((await synthesize("أهلاً", "ar", undefined, deps(env)))?.provider, "azure");
  assert.equal(calls.length, 1, "set aside after the first refusal");
  assert.equal(azureCalls, 2);
});

test("a passing failure does not set ElevenLabs aside", async () => {
  let fail = true;
  answer = () => { if (fail) throw refusal(500, { status: "error" }); return audio(); };
  const env = { ELEVENLABS_API_KEY: "k" };
  assert.equal(await synthesize("أهلاً", "ar", undefined, deps(env)), null);
  fail = false;
  assert.equal((await synthesize("أهلاً", "ar", undefined, deps(env)))?.provider, "elevenlabs");
});

test("nothing configured, nothing offered", () => {
  assert.deepEqual(speechProviders(deps({})), []);
});
