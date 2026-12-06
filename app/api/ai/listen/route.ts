import type { NextRequest } from "next/server";
import { callerIp, resolveCaller } from "@/lib/caller";
import { allow } from "@/lib/rate-limit";
import { listenAvailable, mintListenSession } from "@/lib/listen";

/**
 * GET  /api/ai/listen   →  { available: boolean }
 * POST /api/ai/listen   →  { url, sampleRate, expiresInSeconds }
 *
 * Bilingual listening for a voice conversation with the advisor: the client
 * streams its microphone to ElevenLabs' realtime recogniser, which hears
 * Arabic and English together, so nobody has to say which they will speak.
 * POST mints the single-use token that opens one such session (lib/listen.ts).
 *
 * With no key, or when ElevenLabs refuses, the client listens with the
 * device's own recognition and shows the language switch, as before.
 *
 * A conversation opens one session and opens another only when one ends, so
 * the allowance is small. Callers are anyone who may use the advisor.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const PER_MINUTE_ANON = 6;
const PER_MINUTE_SIGNED_IN = 12;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export function GET() {
  return json(200, { available: listenAvailable() });
}

export async function POST(request: NextRequest) {
  if (!listenAvailable()) return json(503, { error: "not_configured" });

  const { user } = await resolveCaller(request);
  const key = user?.id ?? callerIp(request);
  if (!(await allow(`listen:${key}`, user ? PER_MINUTE_SIGNED_IN : PER_MINUTE_ANON))) {
    return json(429, { error: "rate_limited" });
  }

  const session = await mintListenSession({ signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]) });
  if (!session) return json(502, { error: "unavailable" });
  return json(200, session);
}
