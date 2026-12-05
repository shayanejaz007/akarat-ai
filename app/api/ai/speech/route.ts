import { after, type NextRequest } from "next/server";
import { callerIp, resolveCaller } from "@/lib/caller";
import { allow } from "@/lib/rate-limit";
import { speechProviders, synthesize, warmSpeech } from "@/lib/speech";

/**
 * POST /api/ai/speech   { text: string, lang: "ar" | "en" }  →  audio/mpeg
 * GET  /api/ai/speech   →  { available: boolean }
 *
 * Clients ask GET when a voice conversation opens, so it also warms the
 * voice there and then, after answering (warmSpeech, at most every few
 * minutes): the first answer then starts without a cold voice's wait.
 *
 * The advisor's voice. Phones and browsers ship text-to-speech voices that
 * sound robotic, Arabic ones most of all, so a voice conversation with the
 * advisor reads its answers with a neural voice instead: a woman's.
 * ElevenLabs reads them, or Azure's Jordanian voice; lib/speech.ts says
 * which settings choose what.
 *
 * With no provider configured, or none that can speak now, GET says so and
 * the app and the website keep the device's own voice: nothing breaks, it
 * just sounds as it did.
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

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩-]/g;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export function GET() {
  const available = speechProviders().length > 0;
  if (available) after(() => warmSpeech().then(() => {}));
  return json(200, { available });
}

export async function POST(request: NextRequest) {
  if (speechProviders().length === 0) return json(503, { error: "not_configured" });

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
  const spoken = await synthesize(text, lang, request.signal);
  if (!spoken) return json(502, { error: "unavailable" });
  // Streamed through as it arrives, so playback can start before the end.
  return new Response(spoken.audio, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
  });
}
