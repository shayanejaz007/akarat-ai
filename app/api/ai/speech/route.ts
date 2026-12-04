import type { NextRequest } from "next/server";
import { callerIp, resolveCaller } from "@/lib/caller";
import { allow } from "@/lib/rate-limit";

/**
 * POST /api/ai/speech   { text: string, lang: "ar" | "en" }  →  audio/mpeg
 * GET  /api/ai/speech   →  { available: boolean }
 *
 * The advisor's voice. Phones and browsers ship text-to-speech voices that
 * sound robotic, Arabic ones most of all, so a voice conversation with the
 * advisor reads its answers with a neural voice instead: a woman's, with a
 * Jordanian accent in Arabic.
 *
 * Two providers, whichever is configured (ElevenLabs first):
 *
 *   ElevenLabs   ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID (a voice chosen in
 *                ElevenLabs' library: a Levantine or Jordanian woman's),
 *                optionally ELEVENLABS_VOICE_ID_EN for English and
 *                ELEVENLABS_MODEL (default eleven_multilingual_v2;
 *                eleven_flash_v2_5 answers faster, a little less natural).
 *   Azure        AZURE_SPEECH_KEY and AZURE_SPEECH_REGION. Arabic is read by
 *                ar-JO-SanaNeural, Azure's Jordanian Arabic woman's voice;
 *                English by en-US-AvaMultilingualNeural. AZURE_VOICE_AR and
 *                AZURE_VOICE_EN override them.
 *
 * With neither, GET says so and the app and the website keep the device's
 * own voice: nothing breaks, it just sounds as it did.
 *
 * The provider key stays in this function's environment. Clients send a
 * sentence or two at a time (they start playing the first while the next is
 * made), so a request is short and the first words come quickly. Callers
 * are anyone who may use the advisor, under a per-minute allowance.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_CHARS = 800;
const PER_MINUTE_ANON = 30;
const PER_MINUTE_SIGNED_IN = 60;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ue000-\uf8ff]/g;

type Provider = "elevenlabs" | "azure";

function provider(): Provider | null {
  if (process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID) return "elevenlabs";
  if (process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION) return "azure";
  return null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export function GET() {
  return json(200, { available: provider() !== null });
}

const xml = (s: string) =>
  s.replace(/[<>&'"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

async function elevenLabs(text: string, lang: "ar" | "en", signal: AbortSignal): Promise<Response> {
  const voice = (lang === "en" && process.env.ELEVENLABS_VOICE_ID_EN) || process.env.ELEVENLABS_VOICE_ID!;
  const model = process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2";
  // Only the newer models take a language hint; multilingual v2 reads it
  // from the text.
  const hint = /flash|turbo|v3/.test(model) ? { language_code: lang } : {};
  return fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
    {
      method: "POST",
      signal,
      headers: {
        "xi-api-key": process.env.ELEVENLABS_API_KEY!,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: model,
        ...hint,
        // A little looser than the defaults: warmer, more like talking than
        // reading aloud, without drifting from the voice.
        voice_settings: { stability: 0.42, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true },
      }),
    },
  );
}

async function azure(text: string, lang: "ar" | "en", signal: AbortSignal): Promise<Response> {
  const region = process.env.AZURE_SPEECH_REGION!;
  const voice =
    lang === "ar"
      ? process.env.AZURE_VOICE_AR || "ar-JO-SanaNeural"
      : process.env.AZURE_VOICE_EN || "en-US-AvaMultilingualNeural";
  const locale = lang === "ar" ? "ar-JO" : "en-US";
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}">` +
    `<voice name="${xml(voice)}"><prosody rate="+4%">${xml(text)}</prosody></voice></speak>`;
  return fetch(`https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    signal,
    headers: {
      "Ocp-Apim-Subscription-Key": process.env.AZURE_SPEECH_KEY!,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
      "User-Agent": "akarat-ai",
    },
    body: ssml,
  });
}

export async function POST(request: NextRequest) {
  const which = provider();
  if (!which) return json(503, { error: "not_configured" });

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_CHARS * 4 + 200) return json(413, { error: "too_long" });
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "bad_request" });
  }
  const text = typeof body.text === "string" ? body.text.replace(CONTROL, "").trim() : "";
  if (!text) return json(400, { error: "bad_request" });
  if (text.length > MAX_CHARS) return json(413, { error: "too_long" });
  const lang = body.lang === "en" ? "en" : "ar";

  const { user } = await resolveCaller(request);
  const key = user?.id ?? callerIp(request);
  if (!(await allow(`speech:${key}`, user ? PER_MINUTE_SIGNED_IN : PER_MINUTE_ANON))) {
    return json(429, { error: "rate_limited" });
  }

  // The client hanging up (the reader interrupted) stops the provider too.
  const upstream = await (which === "elevenlabs" ? elevenLabs : azure)(text, lang, request.signal).catch(
    () => null,
  );
  if (!upstream || !upstream.ok || !upstream.body) {
    console.warn(JSON.stringify({ evt: "speech_failed", provider: which, status: upstream?.status ?? 0 }));
    return json(502, { error: "unavailable" });
  }
  // Streamed through as it arrives, so playback can start before the end.
  return new Response(upstream.body, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
  });
}
