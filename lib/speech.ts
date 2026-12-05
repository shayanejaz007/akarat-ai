import { ElevenLabsClient, ElevenLabsError } from "@elevenlabs/elevenlabs-js";

/* ── The advisor's voice ─────────────────────────────────────────────────
   Text to speech for /api/ai/speech, from whichever provider is configured,
   ElevenLabs first:

     ElevenLabs   ELEVENLABS_API_KEY. Optionally ELEVENLABS_VOICE_ID (a voice
                  from ElevenLabs' library, a Levantine or Jordanian woman's;
                  library voices need a paid plan), ELEVENLABS_VOICE_ID_EN for
                  English, and ELEVENLABS_MODEL (default eleven_v4, the most
                  natural; eleven_flash_v2_5 starts speaking sooner and costs
                  half the characters).
     Azure        AZURE_SPEECH_KEY and AZURE_SPEECH_REGION: ar-JO-SanaNeural
                  in Arabic, en-US-AvaMultilingualNeural in English;
                  AZURE_VOICE_AR and AZURE_VOICE_EN override them.

   Without a voice ID, or when the chosen one needs a plan the account no
   longer has, ElevenLabs reads with Sarah, a built-in woman's voice the free
   plan can use, which reads Arabic as well as English.

   When one provider fails the next is tried. When ElevenLabs is out of
   characters for the month, or its key is refused, it is set aside for a
   while, so every sentence does not wait on a refusal first; with no other
   provider the site then reports no voice and the clients read with the
   device's own, as they do whenever this fails. */

export type SpeechLang = "ar" | "en";
export type SpeechProvider = "elevenlabs" | "azure";
type Env = Record<string, string | undefined>;

/** Sarah, an ElevenLabs built-in voice: a woman's, usable on every plan. */
export const ELEVENLABS_DEFAULT_VOICE = "EXAVITQu4vr4xnSDxMaL";
export const ELEVENLABS_DEFAULT_MODEL = "eleven_v4";
/** How long ElevenLabs is set aside after it says the account cannot pay. */
export const ELEVENLABS_REST_MS = 15 * 60_000;

/** The part of the ElevenLabs client this uses, so a test can stand in. */
export type ElevenLabsTts = {
  textToSpeech: {
    stream: (
      voiceId: string,
      request: Record<string, unknown> & { text: string },
      options?: { abortSignal?: AbortSignal; maxRetries?: number; timeoutInSeconds?: number },
    ) => PromiseLike<ReadableStream<Uint8Array>>;
  };
};

export type SpeechDeps = {
  env?: Env;
  now?: () => number;
  elevenLabs?: () => ElevenLabsTts;
  fetch?: typeof fetch;
};

let restingUntil = 0;
let client: ElevenLabsTts | null = null;

/** Forgets that ElevenLabs was set aside. For tests. */
export function resetSpeech(): void {
  restingUntil = 0;
  client = null;
}

/** The providers that may be asked now, in the order they are tried. */
export function speechProviders(deps: SpeechDeps = {}): SpeechProvider[] {
  const env = deps.env ?? process.env;
  const now = (deps.now ?? Date.now)();
  const out: SpeechProvider[] = [];
  if (env.ELEVENLABS_API_KEY && now >= restingUntil) out.push("elevenlabs");
  if (env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION) out.push("azure");
  return out;
}

/** Why a provider said no, as a short code for the logs. */
export function failureCode(e: unknown): string {
  if (e instanceof ElevenLabsError || (e && typeof e === "object" && "statusCode" in e)) {
    const { statusCode, body } = e as { statusCode?: number; body?: unknown };
    const said = JSON.stringify(body ?? "");
    for (const code of ["quota_exceeded", "paid_plan_required", "invalid_api_key", "voice_not_found"]) {
      if (said.includes(code)) return code;
    }
    return `http_${statusCode ?? 0}`;
  }
  if (e instanceof Error && e.name === "AbortError") return "aborted";
  return "network";
}

function elevenLabsVoice(env: Env, lang: SpeechLang): string {
  return (lang === "en" && env.ELEVENLABS_VOICE_ID_EN) || env.ELEVENLABS_VOICE_ID || ELEVENLABS_DEFAULT_VOICE;
}

async function elevenLabs(text: string, lang: SpeechLang, signal: AbortSignal | undefined, deps: SpeechDeps) {
  const env = deps.env ?? process.env;
  // The SDK reads ELEVENLABS_API_KEY from the environment itself.
  const tts = deps.elevenLabs ? deps.elevenLabs() : (client ??= new ElevenLabsClient());
  const model = env.ELEVENLABS_MODEL || ELEVENLABS_DEFAULT_MODEL;
  // A little looser than the defaults: warmer, more like talking than reading
  // aloud. Eleven v4 takes only stability and similarity; the older models
  // take style and speaker boost too.
  const voiceSettings = /^eleven_v4/.test(model)
    ? { stability: 0.42, similarityBoost: 0.8 }
    : { stability: 0.42, similarityBoost: 0.8, style: 0.3, useSpeakerBoost: true };
  const say = (voiceId: string) =>
    tts.textToSpeech.stream(
      voiceId,
      {
        text,
        modelId: model,
        outputFormat: "mp3_44100_128",
        // Multilingual v2 reads the language from the text and refuses a hint.
        ...(/multilingual_v2|monolingual/.test(model) ? {} : { languageCode: lang }),
        voiceSettings,
      },
      // One retry: the free plan answers two requests at a time, and a reply
      // fetches its next sentence while one plays.
      { abortSignal: signal, maxRetries: 1, timeoutInSeconds: 25 },
    );
  const chosen = elevenLabsVoice(env, lang);
  try {
    return await say(chosen);
  } catch (e) {
    // A library voice on a plan that no longer allows it: the built-in one.
    if (chosen !== ELEVENLABS_DEFAULT_VOICE && failureCode(e) === "paid_plan_required") {
      return await say(ELEVENLABS_DEFAULT_VOICE);
    }
    throw e;
  }
}

const xml = (s: string) =>
  s.replace(/[<>&'"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

async function azure(text: string, lang: SpeechLang, signal: AbortSignal | undefined, deps: SpeechDeps) {
  const env = deps.env ?? process.env;
  const region = env.AZURE_SPEECH_REGION!;
  const voice =
    lang === "ar" ? env.AZURE_VOICE_AR || "ar-JO-SanaNeural" : env.AZURE_VOICE_EN || "en-US-AvaMultilingualNeural";
  const locale = lang === "ar" ? "ar-JO" : "en-US";
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}">` +
    `<voice name="${xml(voice)}"><prosody rate="+4%">${xml(text)}</prosody></voice></speak>`;
  const res = await (deps.fetch ?? fetch)(
    `https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`,
    {
      method: "POST",
      signal,
      headers: {
        "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY!,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
        "User-Agent": "akarat-ai",
      },
      body: ssml,
    },
  );
  if (!res.ok || !res.body) throw Object.assign(new Error("azure"), { statusCode: res.status, body: "" });
  return res.body;
}

/**
 * [text] read aloud in [lang] as streamed MP3, from the first provider that
 * manages it, or null when none can. Failures are logged without the text.
 */
export async function synthesize(
  text: string,
  lang: SpeechLang,
  signal?: AbortSignal,
  deps: SpeechDeps = {},
): Promise<{ provider: SpeechProvider; audio: ReadableStream<Uint8Array> } | null> {
  const now = deps.now ?? Date.now;
  for (const provider of speechProviders(deps)) {
    if (signal?.aborted) return null;
    try {
      const audio = await (provider === "elevenlabs" ? elevenLabs : azure)(text, lang, signal, deps);
      return { provider, audio };
    } catch (e) {
      const code = failureCode(e);
      if (code === "aborted" || signal?.aborted) return null;
      if (provider === "elevenlabs" && (code === "quota_exceeded" || code === "invalid_api_key" || code === "http_401")) {
        restingUntil = now() + ELEVENLABS_REST_MS;
      }
      console.warn(JSON.stringify({ evt: "speech_failed", provider, code }));
    }
  }
  return null;
}
