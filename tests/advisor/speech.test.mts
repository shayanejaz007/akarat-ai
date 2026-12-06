import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// The website's speaker (createSpeaker in lib/advisor-client.js): the neural
// voice from /api/ai/speech when the site has one, a piece at a time, and a
// clean fallback when it has none.

let available = true;
let failPosts = false;
let gets = 0;
const posts: { text: string; lang: string }[] = [];
const played: string[] = [];

class FakeAudio {
  static last: FakeAudio;
  src = "";
  paused = true;
  preload = "";
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeAudio.last = this; }
  play() {
    this.paused = false;
    if (!this.src.startsWith("data:")) {
      played.push(this.src);
      setTimeout(() => { this.paused = true; this.onended?.(); }, 2);
    }
    return Promise.resolve();
  }
  pause() { this.paused = true; }
}

(globalThis as any).window = { Audio: FakeAudio };
let blobs = 0;
(URL as any).createObjectURL = () => `blob:${++blobs}`;
(URL as any).revokeObjectURL = () => {};
(globalThis as any).fetch = async (url: string, init?: { method?: string; body?: string }) => {
  assert.equal(url, "/api/ai/speech");
  if (!init?.method) { gets++; return new Response(JSON.stringify({ available }), { status: 200 }); }
  if (failPosts) return new Response("{}", { status: 502 });
  posts.push(JSON.parse(init.body!));
  return new Response(new Blob(["mp3"]), { status: 200 });
};

const { createSpeaker, speechChunks } = await import("../../lib/advisor-client.js");
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const said = (s: ReturnType<typeof createSpeaker>, text: string) =>
  new Promise<string>(done => s!.speak(text, { onEnd: done }));

beforeEach(() => { available = true; failPosts = false; posts.length = 0; played.length = 0; });

const reply =
  "هلا! لقيتلك ثلاث شقق بعبدون ضمن ميزانيتك. أحسن وحدة فيها ثلاث غرف نوم وبلكونة كبيرة، سعرها حوالي مية وعشرين ألف دينار. " +
  "بتحب أحجزلك معاينة؟ أو بدك أدوّرلك بخلدا كمان؟";

test("speechChunks: a short first piece, cut between sentences, nothing lost", () => {
  const parts = speechChunks(reply);
  assert.ok(parts.length >= 2);
  assert.ok(parts[0].length <= 160);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), reply.trim().replace(/\s+/g, " "));
  for (const p of parts) assert.ok(p.length <= 360);
  // One endless sentence is still cut, at a space.
  const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  for (const p of speechChunks(long)) assert.ok(p.length <= 360 && !p.startsWith(" "));
});

test("with a neural voice, every piece is fetched and played in order, then 'spoken'", async () => {
  const s = createSpeaker();
  s!.prime();
  assert.equal(await said(s, reply), "spoken");
  assert.deepEqual(posts.map(p => p.text), speechChunks(reply));
  assert.ok(posts.every(p => p.lang === "ar"));
  assert.equal(played.length, posts.length);
});

test("English replies ask for the English voice", async () => {
  const s = createSpeaker();
  assert.equal(await said(s, "Hi! I found three flats in Abdoun within your budget."), "spoken");
  assert.equal(posts[0].lang, "en");
});

test("with no neural voice and no browser voice, it says so instead of hanging", async () => {
  available = false;
  const s = createSpeaker();
  assert.equal(await said(s, reply), "no-voice");
  assert.equal(posts.length, 0);
});

test("each later conversation asks again, which warms the voice and picks up a change", async () => {
  const s = createSpeaker();
  const before = gets;
  s!.prime();
  await wait(5);
  assert.equal(gets, before, "the first conversation uses the question asked at creation");
  // The voice ran out between conversations: the next one knows.
  available = false;
  s!.prime();
  await wait(5);
  assert.equal(gets, before + 1);
  assert.equal(await said(s, reply), "no-voice");
  assert.equal(posts.length, 0);
});

test("a failed fetch falls back rather than going quiet", async () => {
  failPosts = true;
  const s = createSpeaker();
  assert.equal(await said(s, reply), "no-voice");
});

test("stop() silences it, and the stopped reply never reports an end", async () => {
  const s = createSpeaker();
  let ended = false;
  s!.speak(reply, { onEnd: () => { ended = true; } });
  await wait(3);
  s!.stop();
  await wait(30);
  assert.equal(ended, false);
  assert.equal(FakeAudio.last.paused, true);
});

const { createSpeechQueue, createReplyFeed } = await import("../../lib/advisor-client.js");

test("a reply read as it is written: the first sentence is fetched and played before the rest exists", async () => {
  const s = createSpeaker()!;
  await wait(5);
  const q = createSpeechQueue();
  let ended = "";
  s.sayAll(q, { lang: "en", onEnd: (how: string) => { ended = how; } });
  q.add("Sure, let me look.");
  await wait(30);
  assert.deepEqual(posts.map(p => p.text), ["Sure, let me look."]);
  assert.equal(played.length, 1);
  assert.equal(ended, "", "still waiting for the rest");
  q.add("I found two villas in Dabouq.");
  q.add("One has a pool.");
  q.close();
  await wait(60);
  assert.deepEqual(posts.map(p => p.text), ["Sure, let me look.", "I found two villas in Dabouq. One has a pool."]);
  assert.equal(ended, "spoken");
});

test("a stopped reply that was waiting on more lets go, and says nothing more", async () => {
  const s = createSpeaker()!;
  await wait(5);
  const q = createSpeechQueue();
  let ended = "";
  s.sayAll(q, { lang: "en", onEnd: (how: string) => { ended = how; } });
  q.add("Sure, let me look.");
  await wait(30);
  s.stop();
  q.cancel();
  q.add("I found two villas.");
  await wait(30);
  assert.equal(posts.length, 1);
  assert.equal(ended, "");
});

test("the reply feed hands out finished sentences once, and the words before a search when it begins", () => {
  const feed = createReplyFeed();
  assert.deepEqual(feed.take("Sure, let me look"), []);
  assert.deepEqual(feed.take("Sure, let me look", { flush: true }), ["Sure, let me look"]);
  assert.deepEqual(feed.take("Sure, let me look\n\nI found **two villas** in Dabouq. Do"), ["I found two villas in Dabouq."]);
  assert.deepEqual(feed.take("Sure, let me look\n\nI found **two villas** in Dabouq. Do you want one cheaper?", { flush: true }), ["Do you want one cheaper?"]);
  assert.deepEqual(feed.take("Sure, let me look\n\nI found **two villas** in Dabouq. Do you want one cheaper?", { flush: true }), []);
  const decimal = createReplyFeed();
  assert.deepEqual(decimal.take("The yield is about 5.5 percent. That"), ["The yield is about 5.5 percent."]);
});

test("the reply feed knows when a finished sentence is only waiting for more to be written", () => {
  const feed = createReplyFeed();
  assert.deepEqual(feed.take("Sure, let me look."), []);
  assert.equal(feed.heldAtStop, true);
  assert.deepEqual(feed.take("Sure, let me look. I found"), ["Sure, let me look."]);
  assert.equal(feed.heldAtStop, false);
});
