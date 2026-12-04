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
 * Store pages, once the apps are published. The iOS app is in TestFlight and
 * the Android app is not yet on Google Play (December 2026), so both are
 * unset and the download links stay hidden rather than pointing nowhere.
 */
export const APPS = {
  ios: (process.env.NEXT_PUBLIC_APP_STORE_URL || "").trim(),
  android: (process.env.NEXT_PUBLIC_PLAY_STORE_URL || "").trim(),
};

export type Lang = "en" | "ar";

export const abs = (path: string) => `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
