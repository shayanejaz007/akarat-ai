import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listenAvailable,
  listenUrl,
  mintListenSession,
  STT_KEYTERMS,
  STT_SESSION_SECS,
  STT_TOKEN_URL,
} from "../../lib/listen.ts";

// Bilingual listening (lib/listen.ts, behind /api/ai/listen): the server
// mints a single-use token and says where to send the audio; the key never
// leaves it.

const KEY = "sk-test-key";

test("available only with an ElevenLabs key", () => {
  assert.equal(listenAvailable({}), false);
  assert.equal(listenAvailable({ ELEVENLABS_API_KEY: KEY }), true);
});

test("the address hears Arabic and English together and carries no key", () => {
  const url = new URL(listenUrl("tok-123", { ELEVENLABS_API_KEY: KEY }));
  assert.equal(url.origin + url.pathname, "wss://api.elevenlabs.io/v1/speech-to-text/realtime");
  const q = url.searchParams;
  assert.equal(q.get("model_id"), "scribe_v2_realtime");
  assert.equal(q.get("audio_format"), "pcm_16000");
  assert.equal(q.get("commit_strategy"), "vad");
  assert.equal(q.get("language_code"), "ar");
  assert.deepEqual(q.getAll("secondary_languages"), ["en"]);
  assert.equal(q.get("token"), "tok-123");
  assert.ok(Number(q.get("vad_silence_threshold_secs")) <= 0.8, "a pause ends a sentence quickly");
  assert.ok(!url.href.includes(KEY));
});

test("keyterms stay within ElevenLabs' limits", () => {
  const terms = new URL(listenUrl("t", {})).searchParams.getAll("keyterms");
  assert.ok(terms.length > 10 && terms.length <= 50, `${terms.length} keyterms`);
  assert.equal(new Set(terms).size, terms.length);
  for (const t of terms) assert.ok(t.length <= 20, t);
  assert.ok(terms.includes("Abdoun") && terms.includes("عبدون"));
  assert.ok(STT_KEYTERMS.length >= terms.length);
});

test("another model can be chosen", () => {
  const url = new URL(listenUrl("t", { ELEVENLABS_STT_MODEL: "scribe_v3_live" }));
  assert.equal(url.searchParams.get("model_id"), "scribe_v3_live");
});

test("mints a token with the key in a header", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ token: "single-use" }), { status: 200 });
  }) as unknown as typeof fetch;
  const s = await mintListenSession({ env: { ELEVENLABS_API_KEY: KEY }, fetch: fake });
  assert.ok(s);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, STT_TOKEN_URL);
  assert.equal((calls[0].init.headers as Record<string, string>)["xi-api-key"], KEY);
  assert.equal(new URL(s.url).searchParams.get("token"), "single-use");
  assert.equal(s.sampleRate, 16000);
  assert.equal(s.expiresInSeconds, STT_SESSION_SECS);
  assert.ok(!s.url.includes(KEY));
});

test("no key, a refusal, a bad answer or a failure: null, never a throw", async () => {
  let called = 0;
  const ok = (async () => { called++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
  assert.equal(await mintListenSession({ env: {}, fetch: ok }), null);
  assert.equal(called, 0, "no key, no call");

  const refuse = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
  assert.equal(await mintListenSession({ env: { ELEVENLABS_API_KEY: KEY }, fetch: refuse }), null);

  assert.equal(await mintListenSession({ env: { ELEVENLABS_API_KEY: KEY }, fetch: ok }), null);

  const fail = (async () => { throw new TypeError("network"); }) as unknown as typeof fetch;
  assert.equal(await mintListenSession({ env: { ELEVENLABS_API_KEY: KEY }, fetch: fail }), null);
});
