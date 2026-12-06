/**
 * Listening in two languages at once.
 *
 * A phone's or a browser's own speech recognition hears one language at a
 * time, so a voice conversation used to make the user say which one they
 * would speak. ElevenLabs' realtime recogniser (Scribe) hears Jordanian
 * Arabic and English together, mixed in one sentence if need be, so the
 * conversation just follows whichever the user speaks.
 *
 * The client streams its microphone straight to ElevenLabs over a WebSocket:
 * relaying audio through a serverless function would add a hop and cannot
 * hold a socket open anyway. What it needs from us is a single-use token,
 * minted here with the key that never leaves this server, and the address
 * with the settings to use. A token opens one session, and only a
 * recognition session.
 *
 *   ELEVENLABS_API_KEY        the same key the voice uses (lib/speech.ts)
 *   ELEVENLABS_STT_MODEL      default scribe_v2_realtime
 *
 * Server-only.
 */

export const STT_DEFAULT_MODEL = "scribe_v2_realtime";
export const STT_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
export const STT_TOKEN_URL = "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe";
/** The audio clients send: 16-bit little-endian PCM, mono, 16 kHz. */
export const STT_SAMPLE_RATE = 16000;
/**
 * How long a pause the recogniser takes for the end of a sentence. Its commit
 * then comes about a second after the user stops; the client still waits a
 * little longer after a sentence that ends on "and" or "يعني".
 */
export const STT_PAUSE_SECS = 0.6;
/** One session's longest life; the client opens another when it ends. */
export const STT_SESSION_SECS = 15 * 60;

/**
 * Words the recogniser is told to expect: the places people ask about most,
 * which it would otherwise write as something that sounds alike. ElevenLabs
 * takes at most 50, each at most 20 characters.
 */
export const STT_KEYTERMS: readonly string[] = [
  "Akarat",
  "عقارات",
  "Abdoun", "عبدون",
  "Dabouq", "دابوق",
  "Khalda", "خلدا",
  "Sweifieh", "الصويفية",
  "Shmeisani", "الشميساني",
  "Jubeiha", "الجبيهة",
  "Tla' Al Ali", "تلاع العلي",
  "Deir Ghbar", "دير غبار",
  "Um Uthaina", "أم أذينة",
  "Rabieh", "الرابية",
  "Dahiyat Al Rasheed", "ضاحية الرشيد",
  "Marj Al Hamam", "مرج الحمام",
  "Al Kursi", "الكرسي",
  "Shafa Badran", "شفا بدران",
  "Abu Nseir", "أبو نصير",
  "Jabal Amman", "جبل عمان",
  "Al Weibdeh", "اللويبدة",
  "Badr Jdeedeh", "بدر الجديدة",
  "Aqaba", "العقبة",
  "Irbid", "إربد",
  "Zarqa", "الزرقاء",
  "Madaba", "مادبا",
];

export type ListenEnv = Record<string, string | undefined>;

/** Whether this server can offer bilingual listening at all. */
export function listenAvailable(env: ListenEnv = process.env): boolean {
  return Boolean(env.ELEVENLABS_API_KEY);
}

/** The address a client opens, token included. */
export function listenUrl(token: string, env: ListenEnv = process.env): string {
  const q = new URLSearchParams({
    model_id: env.ELEVENLABS_STT_MODEL || STT_DEFAULT_MODEL,
    audio_format: `pcm_${STT_SAMPLE_RATE}`,
    commit_strategy: "vad",
    vad_silence_threshold_secs: String(STT_PAUSE_SECS),
    // Arabic first: Jordanian speech is what a general recogniser gets wrong,
    // and English beside it covers both the English speaker and the Arabic
    // speaker who says "apartment" or "compound" mid-sentence.
    language_code: "ar",
    include_language_detection: "true",
    token,
  });
  q.append("secondary_languages", "en");
  for (const k of new Set(STT_KEYTERMS)) if (k.length <= 20) q.append("keyterms", k);
  return `${STT_URL}?${q}`;
}

export type MintDeps = { env?: ListenEnv; fetch?: typeof fetch; signal?: AbortSignal };

export type Session = { url: string; sampleRate: number; expiresInSeconds: number };

/**
 * A single-use token from ElevenLabs, as the address a client opens. Null
 * when there is no key or ElevenLabs says no; the client then listens with
 * the device's own recognition, one language at a time, as before.
 */
export async function mintListenSession(deps: MintDeps = {}): Promise<Session | null> {
  const env = deps.env ?? process.env;
  const key = env.ELEVENLABS_API_KEY;
  if (!key) return null;
  const doFetch = deps.fetch ?? fetch;
  try {
    const r = await doFetch(STT_TOKEN_URL, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ maxSessionDurationSeconds: STT_SESSION_SECS }),
      signal: deps.signal ?? AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.warn(`[listen] token refused: ${r.status}`);
      return null;
    }
    const body = (await r.json()) as { token?: unknown };
    if (typeof body.token !== "string" || !body.token) return null;
    return { url: listenUrl(body.token, env), sampleRate: STT_SAMPLE_RATE, expiresInSeconds: STT_SESSION_SECS };
  } catch (e) {
    console.warn(`[listen] token failed: ${e instanceof Error ? e.name : "error"}`);
    return null;
  }
}
