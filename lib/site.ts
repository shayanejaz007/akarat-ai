/**
 * The site's public identity, in one place: its address, how to reach it,
 * and where its apps are. Read by the server-rendered shell, the property
 * pages, metadata, the sitemap and robots.txt.
 *
 * SITE_URL is the origin the site is actually served from. akarat.ai answers
 * with a 308 to www.akarat.ai, so every canonical, hreflang, Open Graph and
 * sitemap URL has to name www: a canonical that redirects tells a search
 * engine the page it is reading is not the real one.
 *
 * Contact and store fields are empty until there is a real value. Nothing
 * here is invented: an empty field renders nothing, which is the rule the
 * rest of the codebase follows (README, "No invented data").
 */

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.akarat.ai").replace(/\/+$/, "");

/** The company that owns and runs Akarat.ai, exactly as registered. */
export const LEGAL_NAME = "Precision and Numbers for Artificial Intelligence Company / Limited Liability";

export const CONTACT = {
  email: "hello@akarat.ai",
  supportEmail: "support@akarat.ai",
  /** E.164, e.g. +962791234567. Shown as a tel: link when set. */
  phone: (process.env.NEXT_PUBLIC_CONTACT_PHONE || "").trim(),
  /** E.164 without the plus for wa.me, derived from a WhatsApp number when set. */
  whatsapp: (process.env.NEXT_PUBLIC_CONTACT_WHATSAPP || "").trim(),
  city: { en: "Amman, Jordan", ar: "عمّان، الأردن" },
};

/**
 * Store pages, once the apps are published. Set by hand with
 * NEXT_PUBLIC_APP_STORE_URL / NEXT_PUBLIC_PLAY_STORE_URL, or, when those are
 * unset, found by appLinks() below.
 */
export const APPS = {
  ios: (process.env.NEXT_PUBLIC_APP_STORE_URL || "").trim(),
  android: (process.env.NEXT_PUBLIC_PLAY_STORE_URL || "").trim(),
};

export type AppLinks = { ios: string; android: string };

/** The apps' id in both stores (applicationId and bundle identifier). */
const APP_ID = (process.env.NEXT_PUBLIC_APP_ID || "ai.akarat.app").trim();

const STORE_CHECK = { next: { revalidate: 3600 }, signal: undefined as AbortSignal | undefined };
const timeout = () => (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(4000) : undefined);

/** The App Store page, from Apple's public lookup, once the app is live there. */
async function appStoreUrl(): Promise<string> {
  for (const country of ["jo", "us"]) {
    try {
      const res = await fetch(
        `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(APP_ID)}&country=${country}`,
        { ...STORE_CHECK, signal: timeout() },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { results?: { trackViewUrl?: string }[] };
      const url = json.results?.[0]?.trackViewUrl;
      if (url && url.startsWith("https://apps.apple.com/")) return url.split("?")[0];
    } catch {
      /* the store did not answer: try again at the next check */
    }
  }
  return "";
}

/** The Google Play page, once it exists (Play answers 404 until then). */
async function playStoreUrl(): Promise<string> {
  const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(APP_ID)}`;
  try {
    const res = await fetch(url, { ...STORE_CHECK, method: "HEAD", signal: timeout() });
    return res.status === 200 ? url : "";
  } catch {
    return "";
  }
}

/**
 * Where to get the apps: the links set by hand, otherwise whatever the two
 * stores say, checked at most hourly. Until an app is published its link is
 * empty and nothing is shown; the day it goes live, the link appears on the
 * site by itself.
 */
export async function appLinks(): Promise<AppLinks> {
  const [ios, android] = await Promise.all([
    APPS.ios || appStoreUrl(),
    APPS.android || playStoreUrl(),
  ]);
  return { ios, android };
}

export type Lang = "en" | "ar";

export const abs = (path: string) => `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
