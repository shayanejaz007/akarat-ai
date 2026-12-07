import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getListing, type Listing } from "../../../../lib/listing-server";
import { ALL_CITIES as CITIES, ALL_NEIGHBORHOODS as NEIGHBORHOODS, TYPES, AMENITIES } from "../../../../lib/reference";

/**
 * Server-rendered listing page.
 *
 * The marketplace itself is a client-rendered document, which means a crawler
 * that does not execute JavaScript sees a page with no listings, titles or
 * prices in it. This route is the answer to that: real HTML per property,
 * with the structured data search engines actually read.
 *
 * It also gives a listing a URL for the first time. Before this, a property
 * existed only as client state, so there was no link to share.
 *
 * Revalidated rather than rendered per request — a listing changes rarely and
 * a crawler should not be able to drive database load.
 */

export const revalidate = 300;
export const dynamicParams = true;

import { SITE_URL as SITE } from "../../../../lib/site";
import { sizedImg } from "../../../../lib/images.js";
import { readable } from "../../../../lib/phone.js";
type Lang = "en" | "ar";

export function generateStaticParams() {
  return [{ lang: "en" }, { lang: "ar" }];
}

function asLang(v: string): Lang {
  return v === "ar" ? "ar" : "en";
}

function loc(list: { id: string; en: string; ar: string }[], id: string | null, lang: Lang) {
  const hit = list.find((x) => x.id === id);
  return hit ? (lang === "ar" ? hit.ar : hit.en) : "";
}

function titleOf(row: Listing, lang: Lang) {
  return (lang === "ar" ? row.title_ar : row.title_en) || row.title_en || row.title_ar || "";
}

function placeOf(row: Listing, lang: Lang) {
  return [
    loc(NEIGHBORHOODS, row.neighborhood_id, lang),
    loc(CITIES, row.city_id, lang),
  ].filter(Boolean).join(lang === "ar" ? " ، " : ", ");
}

function priceOf(row: Listing, lang: Lang) {
  if (row.price_on_request && row.deal !== "daily") return lang === "ar" ? "السعر عند الطلب" : "Price on request";
  // Western digits in both languages, as the app and the marketplace show them.
  const n = new Intl.NumberFormat("en-US").format(row.price_jod);
  const jod = lang === "ar" ? "دينار" : "JOD";
  if (row.deal === "rent") return `${n} ${jod}${lang === "ar" ? " / شهرياً" : " / month"}`;
  if (row.deal === "daily") return `${n} ${jod}${lang === "ar" ? " / ليلة" : " / night"}`;
  return `${n} ${jod}`;
}

function descriptionOf(row: Listing, lang: Lang) {
  const p = row.payload || {};
  const written = (lang === "ar" ? p.description_ar : p.description_en)
    || p.description_en || p.description_ar || "";
  if (written.trim()) return written.trim();
  // Listings are not required to carry a description, so build one from the
  // columns rather than shipping an empty meta description.
  const bits = [
    loc(TYPES, row.property_type, lang),
    placeOf(row, lang),
    row.bedrooms ? `${row.bedrooms} ${lang === "ar" ? "غرف نوم" : "bedrooms"}` : "",
    row.area_sqm ? `${row.area_sqm} m²` : "",
    priceOf(row, lang),
  ].filter(Boolean);
  return bits.join(lang === "ar" ? " · " : " · ");
}

function firstImage(row: Listing) {
  return (row.payload.images || []).find(
    (m) => m?.url && m.type !== "video" && !/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(m.url)
  )?.url;
}

export async function generateMetadata(
  { params }: { params: Promise<{ lang: string; id: string }> }
): Promise<Metadata> {
  const p = await params;
  const lang = asLang(p.lang);
  const row = await getListing(p.id);
  if (!row) return { title: lang === "ar" ? "الإعلان غير موجود" : "Listing not found" };

  const title = `${titleOf(row, lang)} — ${priceOf(row, lang)}`;
  const description = descriptionOf(row, lang).slice(0, 300);
  // Listings without photos fall back to the brand card rather than sharing
  // as a bare link.
  const image = firstImage(row) || "/assets/og-image.jpg";

  return {
    title,
    description,
    alternates: {
      canonical: `/${lang}/property/${row.id}`,
      languages: {
        "en-JO": `/en/property/${row.id}`,
        "ar-JO": `/ar/property/${row.id}`,
        "x-default": `/en/property/${row.id}`,
      },
    },
    openGraph: {
      type: "article",
      title,
      description,
      url: `/${lang}/property/${row.id}`,
      locale: lang === "ar" ? "ar_JO" : "en_JO",
      images: image ? [{ url: image }] : undefined,
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title,
      description,
      images: image ? [image] : undefined,
    },
  };
}

/**
 * JSON-LD for an inline <script>, with the characters that can close the tag
 * escaped.
 *
 * JSON.stringify escapes quotes and backslashes but leaves < and / alone, and
 * `name` and `description` here come from the listing title and description —
 * fields any registered owner types. A title of
 *
 *     Nice flat </script><script>...</script>
 *
 * therefore closed this tag and ran whatever came after it, on a public,
 * server-rendered page: stored cross-site scripting, waiting for someone to
 * try it.
 *
 * These are JSON escapes, so anything parsing this gets the original string
 * back unchanged and Google reads the same structured data as before. U+2028
 * and U+2029 are escaped as well: both are legal inside a JSON string but are
 * line terminators to a JavaScript parser, which breaks it a different way.
 */
function safeJsonLd(value: unknown): string {
  const BS = String.fromCharCode(92);
  return JSON.stringify(value)
    .split('<').join(BS + 'u003c')
    .split('>').join(BS + 'u003e')
    .split('&').join(BS + 'u0026')
    .split(String.fromCharCode(0x2028)).join(BS + 'u2028')
    .split(String.fromCharCode(0x2029)).join(BS + 'u2029');
}

export default async function PropertyPage(
  { params }: { params: Promise<{ lang: string; id: string }> }
) {
  const p = await params;
  const lang = asLang(p.lang);
  const ar = lang === "ar";
  const row = await getListing(p.id);
  if (!row) notFound();

  const title = titleOf(row, lang);
  const place = placeOf(row, lang);
  const media = (row.payload.images || []).filter((m) => m?.url);
  const cover = firstImage(row);

  const facts = ([
    [ar ? "النوع" : "Type", loc(TYPES, row.property_type, lang)],
    [ar ? "غرف النوم" : "Bedrooms", row.bedrooms ? String(row.bedrooms) : ""],
    [ar ? "الحمامات" : "Bathrooms", row.bathrooms ? String(row.bathrooms) : ""],
    [ar ? "المساحة" : "Area", row.area_sqm ? `${row.area_sqm} m²` : ""],
    [ar ? "مساحة الأرض" : "Land", row.land_sqm ? `${row.land_sqm} m²` : ""],
    [ar ? "سنة البناء" : "Year built", row.year_built ? String(row.year_built) : ""],
  ] as [string, string][]).filter(([, v]) => v);

  const rawPhone = ((row.payload.contact && row.payload.contact.phone) || "").trim();
  const telHref = rawPhone ? `tel:${rawPhone.replace(/[^\d+]/g, "")}` : "";
  const phone = readable(rawPhone);

  const amenities = (row.payload.amenities || [])
    .map((id) => loc(AMENITIES, id, lang))
    .filter(Boolean);

  // schema.org RealEstateListing. This is the part search engines parse into
  // rich results; the visible markup below is for the human who lands here.
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "RealEstateListing",
    "@id": `${SITE}/${lang}/property/${row.id}`,
    url: `${SITE}/${lang}/property/${row.id}`,
    name: title,
    description: descriptionOf(row, lang),
    inLanguage: ar ? "ar-JO" : "en-JO",
    datePosted: row.published_at || row.created_at,
    image: media.filter((m) => m.type !== "video").map((m) => m.url),
    offers: {
      "@type": "Offer",
      // No price is published for a listing priced on request: none is given.
      ...(row.price_on_request ? {} : { price: row.price_jod, priceCurrency: "JOD" }),
      availability: "https://schema.org/InStock",
      businessFunction:
        row.deal === "rent" || row.deal === "daily"
          ? "http://purl.org/goodrelations/v1#LeaseOut"
          : "http://purl.org/goodrelations/v1#Sell",
    },
    ...(phone ? { telephone: phone } : {}),
    address: {
      "@type": "PostalAddress",
      addressCountry: "JO",
      addressLocality: loc(CITIES, row.city_id, lang) || undefined,
      addressRegion: loc(NEIGHBORHOODS, row.neighborhood_id, lang) || undefined,
    },
    ...(row.area_sqm
      ? { floorSize: { "@type": "QuantitativeValue", value: row.area_sqm, unitCode: "MTK" } }
      : {}),
    ...(row.bedrooms ? { numberOfBedrooms: row.bedrooms } : {}),
    ...(row.bathrooms ? { numberOfBathroomsTotal: row.bathrooms } : {}),
  };

  const ink = "#17170F";
  const cream = "#F7F2E7";
  const green = "#007A3D";

  return (
    <main
      dir={ar ? "rtl" : "ltr"}
      lang={ar ? "ar" : "en"}
      style={{
        background: cream,
        color: ink,
        minHeight: "100vh",
        margin: 0,
        fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        fontWeight: 300,
      }}
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />

      <div style={{ maxWidth: 940, margin: "0 auto", padding: "28px 20px 72px" }}>
        <a
          href={`/${lang}`}
          style={{ display: "inline-flex", alignItems: "center", gap: 10, textDecoration: "none", color: ink }}
        >
          <img src="/assets/akarat-mark.png" alt="" width={26} height={35} />
          <span style={{ fontWeight: 600, fontSize: 17 }}>Akarat.ai</span>
        </a>

        <h1 style={{ fontSize: 30, fontWeight: 600, margin: "26px 0 6px", lineHeight: 1.25 }}>
          {title}
        </h1>
        {row.verified && (
          <p style={{ display: "inline-flex", alignItems: "center", gap: 7, margin: "4px 0 10px", padding: "5px 12px 5px 9px", borderRadius: 100, background: "rgba(0,122,61,0.09)", color: green, fontSize: 13.5, fontWeight: 500 }}>
            <VerifiedMark size={16} />
            {ar ? "إعلان موثّق من أكارات" : "Verified by Akarat.ai"}
          </p>
        )}
        {place && (
          <p style={{ margin: "0 0 4px", fontSize: 15, color: "rgba(23,23,15,0.62)" }}>{place}</p>
        )}
        <p style={{ margin: "0 0 22px", fontSize: 23, fontWeight: 600, color: green }}>
          {priceOf(row, lang)}
        </p>

        {cover && (
          <div style={{ position: "relative" }}>
            <img
              src={sizedImg(cover, 1600)}
              alt={title}
              style={{
                width: "100%", maxHeight: 460, objectFit: "cover",
                borderRadius: 20, display: "block", background: "#EDE7D9",
              }}
            />
            {row.verified && (
              <span style={{ position: "absolute", top: 14, insetInlineStart: 14, display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 12px 5px 8px", borderRadius: 100, background: "rgba(255,255,255,0.95)", color: green, fontSize: 12, fontWeight: 600, boxShadow: "0 2px 10px rgba(0,0,0,0.18)" }}>
                <VerifiedMark size={15} />
                {ar ? "موثّق" : "Verified"}
              </span>
            )}
          </div>
        )}

        {media.length > 1 && (
          <div
            style={{
              display: "grid", gap: 10, marginTop: 10,
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
            }}
          >
            {media.slice(1).map((m, i) =>
              m.type === "video" ? (
                <video
                  key={i}
                  src={m.url}
                  controls
                  preload="metadata"
                  style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", borderRadius: 14, background: ink }}
                />
              ) : (
                <img
                  key={i}
                  src={sizedImg(m.url, 480)}
                  alt=""
                  style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", borderRadius: 14, background: "#EDE7D9" }}
                />
              )
            )}
          </div>
        )}

        {facts.length > 0 && (
          <>
            <h2 style={{ fontSize: 18, fontWeight: 600, margin: "30px 0 12px" }}>
              {ar ? "المواصفات" : "Specifications"}
            </h2>
            <dl
              style={{
                display: "grid", gap: 12, margin: 0,
                gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              }}
            >
              {facts.map(([k, v]) => (
                <div key={k}>
                  <dt style={{ fontSize: 12, color: "rgba(23,23,15,0.55)" }}>{k}</dt>
                  <dd style={{ margin: "3px 0 0", fontSize: 15.5, fontWeight: 500 }}>{v}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        {descriptionOf(row, lang) && (
          <>
            <h2 style={{ fontSize: 18, fontWeight: 600, margin: "30px 0 10px" }}>
              {ar ? "الوصف" : "About this property"}
            </h2>
            <p style={{ margin: 0, fontSize: 15.5, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>
              {descriptionOf(row, lang)}
            </p>
          </>
        )}

        {amenities.length > 0 && (
          <>
            <h2 style={{ fontSize: 18, fontWeight: 600, margin: "30px 0 10px" }}>
              {ar ? "المرافق" : "Amenities"}
            </h2>
            <ul style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
              {amenities.map((a) => (
                <li
                  key={a}
                  style={{
                    padding: "6px 12px", borderRadius: 100, fontSize: 13,
                    border: "1px solid rgba(23,23,15,0.16)", background: "#FFFFFF",
                  }}
                >
                  {a}
                </li>
              ))}
            </ul>
          </>
        )}

        {phone && (
          <p style={{ marginTop: 34, marginBottom: 0 }}>
            <a
              href={telHref}
              style={{
                display: "inline-block", padding: "13px 22px", borderRadius: 100,
                background: green, color: "#FFFFFF", textDecoration: "none",
                fontSize: 15, fontWeight: 500, fontVariantNumeric: "tabular-nums",
              }}
            >
              {ar ? `اتصل: ${phone}` : `Call ${phone}`}
            </a>
          </p>
        )}

        <p style={{ marginTop: phone ? 14 : 34 }}>
          <a
            href={`/${lang}?property=${row.id}`}
            style={{
              display: "inline-block", padding: "13px 22px", borderRadius: 100,
              background: phone ? "transparent" : green,
              color: phone ? green : "#FFFFFF",
              border: phone ? `1px solid ${green}` : "none",
              textDecoration: "none", fontSize: 15, fontWeight: 500,
            }}
          >
            {ar ? "افتح على Akarat.ai" : "Open on Akarat.ai"}
          </a>
        </p>

        <p style={{ marginTop: 18, fontSize: 13 }}>
          <a href={`/${ar ? "en" : "ar"}/property/${row.id}`} style={{ color: green }}>
            {ar ? "View in English" : "اعرض بالعربية"}
          </a>
        </p>
      </div>
    </main>
  );
}

/** The verified seal (public/assets/icons/verified.svg), in the text colour. */
function VerifiedMark({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5 14.4 5l3.4-.3.5 3.4 2.9 1.8-1.6 3 1.6 3-2.9 1.8-.5 3.4-3.4-.3L12 21.5 9.6 19l-3.4.3-.5-3.4L2.8 14l1.6-3-1.6-3 2.9-1.8.5-3.4L9.6 5z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  );
}
