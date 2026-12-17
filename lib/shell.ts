/**
 * The marketplace document, served with real HTML in it.
 *
 * Akarat.dc.html is a template that a client-side runtime (support.js) turns
 * into React once it has loaded. Served as it is, anything that reads the
 * page without running JavaScript (a search engine's first pass, WhatsApp's
 * and Facebook's link previews, AI crawlers, SEO tools) received the raw
 * template: 1,155 unresolved holes such as {{ t.dashboard }}, links such as
 * href="{{ dMapHref }}", and no listings, contact details or counts at all
 * (measured on the live site, December 2026).
 *
 * This serves the same application with three changes:
 *
 *   1. The template travels as a JSON string in <script id="dc-template">.
 *      support.js reads it from there (parseDcDocument), so a browser builds
 *      exactly the page it built before, from the same source text, while a
 *      reader that does not run scripts never sees a template hole.
 *   2. The <head> is written here, per language: title, description,
 *      canonical, hreflang, Open Graph, Twitter and JSON-LD. The template's
 *      own copies are removed, because its helmet mounts them into <head>
 *      after boot and would contradict these (it hard-coded /en and the
 *      apex domain, which redirects).
 *   3. A server-rendered page (#ssr) carries the content: the real counts per
 *      category, the newest listings with links to their own pages, how the
 *      service works, contact details and app links. A browser running the
 *      app hides it (html.dc-js) and shows the app instead; without
 *      JavaScript, or if the app fails to start, it is what the reader gets.
 *
 * Server-only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HomeData, HomeListing } from "./home-data";
import { ALL_CITIES, ALL_NEIGHBORHOODS, TYPES } from "./reference";
import { CONTACT, LEGAL_NAME, SITE_URL, abs, type AppLinks, type Lang } from "./site";
import { sizedImg } from "./images.js";

type Parts = { head: string; hoisted: string; template: string; after: string };

let cached: Parts | null = null;

/** The source document split once per server instance. */
function parts(): Parts {
  if (cached) return cached;
  const src = readFileSync(join(process.cwd(), "Akarat.dc.html"), "utf8");

  const head = src.slice(src.indexOf("<head>") + "<head>".length, src.indexOf("</head>"))
    // The charset has to be first in <head>; the shell writes it there itself.
    .replace(/<meta charset="utf-8">\s*/i, "");

  const open = src.indexOf("<x-dc>");
  const close = src.lastIndexOf("</x-dc>");
  if (open < 0 || close < open) throw new Error("Akarat.dc.html: no <x-dc> template");
  let template = src.slice(open + "<x-dc>".length, close);

  const helmetEnd = template.indexOf("</helmet>");
  let helmet = template.slice(0, helmetEnd);
  const rest = template.slice(helmetEnd);

  // Scripts in the helmet ran because the parser met them inside <x-dc>. The
  // template is no longer parsed as HTML, so they move to <head>, in order.
  // GSAP is deferred: it is first used when the app boots, which is after
  // DOMContentLoaded, and deferred scripts have all run by then.
  const scripts: string[] = [];
  helmet = helmet.replace(/<script\b[^>]*>[\s\S]*?<\/script>\s*/g, m => {
    scripts.push(m.trim().replace(/^<script src=/, "<script defer src="));
    return "";
  });

  // The tags this shell writes per language. Left in the template, the helmet
  // would mount its English, apex-domain copies over them after boot.
  helmet = helmet
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
    .replace(/<meta name="description"[^>]*>\s*/gi, "")
    .replace(/<link rel="(?:canonical|alternate)"[^>]*>\s*/gi, "")
    .replace(/<meta property="og:[^"]*"[^>]*>\s*/gi, "")
    .replace(/<meta name="twitter:[^"]*"[^>]*>\s*/gi, "");

  template = helmet + rest;

  const after = src.slice(close + "</x-dc>".length, src.lastIndexOf("</body>"));
  cached = { head, hoisted: scripts.join("\n"), template, after };
  return cached;
}

/** Text for HTML: owners write listing titles, so everything is escaped. */
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * JSON inside <script>: nothing in it can close the tag or open a comment.
 * The template's braces are escaped too (below), so not even a tool that
 * greps the raw bytes finds a {{ }} hole in the page.
 */
const BS = String.fromCharCode(92);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const scriptJson = (v: unknown) =>
  JSON.stringify(v).split("<").join(BS + "u003c").split(LS).join(BS + "u2028").split(PS).join(BS + "u2029");

const nameOf = (list: { id: string; en: string; ar: string }[], id: string | null, lang: Lang) => {
  const hit = id ? list.find(x => x.id === id) : undefined;
  return hit ? hit[lang] : "";
};

// Western digits in both languages, as the app shows them.
const num = (n: number) => new Intl.NumberFormat("en-US").format(n);

export function priceText(row: Pick<HomeListing, "deal" | "price_jod" | "price_on_request">, lang: Lang) {
  const ar = lang === "ar";
  if (row.price_on_request && row.deal !== "daily") return ar ? "السعر عند الطلب" : "Price on request";
  const n = num(row.price_jod);
  if (row.deal === "rent") return ar ? `${n} دينار شهرياً` : `${n} JOD / month`;
  if (row.deal === "daily") return ar ? `${n} دينار لليلة` : `${n} JOD / night`;
  return ar ? `${n} دينار` : `${n} JOD`;
}

const COPY = {
  en: {
    title: "Akarat.ai: Property search across Jordan",
    description:
      "Homes, apartments and land for sale, for rent and by the night across Jordan. Search Akarat.ai's verified listings in English or Arabic, or ask the AI property advisor.",
    ogDescription: "Search the usual way, or say what you are looking for in English or Arabic.",
    h1: "Property search across Jordan",
    lead: "Search the usual way, or say what you are looking for in English or Arabic. Akarat.ai searches its own verified listings first, then the wider Jordanian market, and shows how each result was matched.",
    switchTo: "العربية",
    nav: { sale: "Buy", rent: "Rent", daily: "Daily rentals", contact: "Contact" },
    counts: (c: { sale: number; rent: number; daily: number }) =>
      `${num(c.sale)} for sale · ${num(c.rent)} for rent · ${num(c.daily)} daily rentals`,
    sections: { sale: "For sale", rent: "For rent", daily: "Daily rentals" },
    empty: "No listings in this category yet.",
    beds: (n: number) => `${n} bed${n === 1 ? "" : "s"}`,
    baths: (n: number) => `${n} bath${n === 1 ? "" : "s"}`,
    verified: "Verified",
    howTitle: "Tell us once. We do the searching.",
    howBody:
      "You write one sentence. We turn your words into search terms, match Jordanian place names to real records, and rank the results. Nothing is made up along the way.",
    ownersTitle: "List once. Manage everything in one place.",
    ownersBody:
      "One guided flow takes the location, details, features, price and both descriptions. We review it, then it goes live. Inquiries, viewing requests and performance sit in one dashboard.",
    servicesTitle: "Home services",
    servicesBody:
      "Plumbing, air conditioning, cleaning and more, requested in one place. Our team calls you to arrange it, and nothing is booked or priced until you agree.",
    contactTitle: "Contact",
    email: "Email",
    support: "Support",
    phone: "Phone",
    whatsapp: "WhatsApp",
    appsTitle: "Get the app",
    ios: "Download on the App Store",
    android: "Get it on Google Play",
    open: "Open Akarat.ai",
    privacy: "Privacy policy",
    terms: "Terms of use",
    deletion: "Delete your data",
    footer: "Akarat.ai. Property search across Jordan.",
  },
  ar: {
    title: "أكارات: البحث عن العقارات في الأردن",
    description:
      "شقق وبيوت وأراضٍ للبيع والإيجار والإيجار اليومي في كل مناطق الأردن. ابحث في إعلانات أكارات الموثّقة بالعربية أو الإنجليزية، أو اسأل المستشار العقاري الذكي.",
    ogDescription: "ابحث بالطريقة المعتادة، أو اكتب ما تريده بالعربية أو الإنجليزية.",
    h1: "البحث عن العقارات في الأردن",
    lead: "ابحث بالطريقة المعتادة، أو اكتب ما تريده بالعربية أو الإنجليزية. يبحث أكارات أولاً في إعلاناته الموثّقة ثم في السوق العقاري الأردني، ويوضّح لك سبب ظهور كل نتيجة.",
    switchTo: "English",
    nav: { sale: "شراء", rent: "إيجار", daily: "إيجار يومي", contact: "تواصل معنا" },
    counts: (c: { sale: number; rent: number; daily: number }) =>
      `${num(c.sale)} للبيع · ${num(c.rent)} للإيجار · ${num(c.daily)} للإيجار اليومي`,
    sections: { sale: "للبيع", rent: "للإيجار", daily: "إيجار يومي" },
    empty: "لا توجد إعلانات في هذه الفئة بعد.",
    beds: (n: number) => (n === 1 ? "غرفة نوم واحدة" : n === 2 ? "غرفتا نوم" : `${n} غرف نوم`),
    baths: (n: number) => (n === 1 ? "حمّام واحد" : n === 2 ? "حمّامان" : `${n} حمّامات`),
    verified: "موثّق",
    howTitle: "اكتب طلبك مرة واحدة، ونتولّى البحث.",
    howBody:
      "تكتب جملة واحدة، فنحوّل كلماتك إلى شروط بحث، ونطابق أسماء المناطق الأردنية مع سجلات معتمدة، ونرتّب النتائج. لا شيء مُختلَق.",
    ownersTitle: "أضف عقارك مرة، وأدِر كل شيء من مكان واحد.",
    ownersBody:
      "مسار واحد موجّه يجمع الموقع والمواصفات والمزايا والسعر والوصف بالعربية والإنجليزية. نراجعه ثم يُنشر، وتبقى الاستفسارات وطلبات المعاينة والأداء في لوحة تحكم واحدة.",
    servicesTitle: "خدمات المنزل",
    servicesBody:
      "سباكة وتكييف وتنظيف وغيرها، تطلبها من مكان واحد. يتصل بك فريقنا لترتيبها، ولا يُحجز شيء ولا يُسعَّر قبل موافقتك.",
    contactTitle: "تواصل معنا",
    email: "البريد الإلكتروني",
    support: "الدعم",
    phone: "الهاتف",
    whatsapp: "واتساب",
    appsTitle: "حمّل التطبيق",
    ios: "حمّله من App Store",
    android: "احصل عليه من Google Play",
    open: "افتح أكارات",
    privacy: "سياسة الخصوصية",
    terms: "شروط الاستخدام",
    deletion: "حذف بياناتك",
    footer: "أكارات. البحث عن العقارات في جميع أنحاء الأردن.",
  },
} as const;

const CSS = `
html.dc-js #ssr{display:none}
#ssr{--ink:#17170F;--muted:rgba(23,23,15,.62);--line:rgba(23,23,15,.12);--green:#007A3D;
  background:#F7F2E7;color:var(--ink);font:16px/1.6 Poppins,"IBM Plex Sans Arabic",system-ui,sans-serif;min-height:100vh}
@media (prefers-color-scheme:dark){#ssr{--ink:#F2EEE4;--muted:rgba(242,238,228,.66);--line:rgba(242,238,228,.14);--green:#3FBF7F;background:#12140E}}
#ssr *{box-sizing:border-box}
#ssr a{color:inherit}
#ssr .w{max-width:1120px;margin:0 auto;padding:0 20px}
#ssr header{border-bottom:1px solid var(--line)}
#ssr header .w{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;justify-content:space-between;min-height:64px}
#ssr .brand{font-weight:600;font-size:20px;text-decoration:none}
#ssr nav{display:flex;flex-wrap:wrap;gap:4px 16px}
#ssr nav a{text-decoration:none;color:var(--muted);padding:10px 0}
#ssr h1{font-size:clamp(30px,5vw,48px);line-height:1.15;font-weight:600;margin:48px 0 12px}
#ssr .lead{color:var(--muted);max-width:62ch;margin:0}
#ssr .counts{margin:20px 0 0;font-weight:500}
#ssr h2{font-size:24px;font-weight:600;margin:48px 0 16px}
#ssr .grid{list-style:none;margin:0;padding:0;display:grid;gap:20px;grid-template-columns:repeat(auto-fill,minmax(240px,1fr))}
#ssr .card a{display:block;text-decoration:none}
#ssr .card img,#ssr .card .ph{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:16px;background:var(--line)}
#ssr .card h3{font-size:16px;font-weight:500;margin:10px 0 2px}
#ssr .price{font-weight:600}
#ssr .meta{color:var(--muted);font-size:14px;margin:0}
#ssr .tag{font-size:12px;color:var(--green);font-weight:500}
#ssr .cols{display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
#ssr .cols p{color:var(--muted);margin:0}
#ssr .cols h2{margin-top:56px;font-size:20px}
#ssr dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}
#ssr dt{color:var(--muted)}#ssr dd{margin:0}
#ssr footer{margin-top:64px;border-top:1px solid var(--line);padding:24px 0 40px;color:var(--muted);font-size:14px}
#ssr footer .w{display:flex;flex-wrap:wrap;gap:8px 20px;justify-content:space-between}
#ssr footer nav a{padding:4px 0}
`;

function card(row: HomeListing, lang: Lang) {
  const t = COPY[lang];
  const title = (lang === "ar" ? row.title_ar : row.title_en) || row.title_en || row.title_ar || "";
  const place = [nameOf(ALL_NEIGHBORHOODS, row.neighborhood_id, lang), nameOf(ALL_CITIES, row.city_id, lang)]
    .filter(Boolean)
    .join(lang === "ar" ? "، " : ", ");
  const facts = [
    nameOf(TYPES, row.property_type, lang),
    row.bedrooms ? t.beds(row.bedrooms) : "",
    row.bathrooms ? t.baths(row.bathrooms) : "",
    row.area_sqm ? `${num(row.area_sqm)} ${lang === "ar" ? "م²" : "m²"}` : "",
  ].filter(Boolean).join(" · ");
  const img = row.cover
    ? `<img src="${esc(sizedImg(row.cover, 640))}" alt="${esc(title)}" loading="lazy" decoding="async" width="480" height="360">`
    : `<span class="ph" aria-hidden="true"></span>`;
  return `<li class="card"><a href="/${lang}/property/${esc(row.id)}">${img}
<h3>${esc(title)}</h3>
<p class="price">${esc(priceText(row, lang))}${row.verified ? ` <span class="tag">${t.verified}</span>` : ""}</p>
${place ? `<p class="meta">${esc(place)}</p>` : ""}${facts ? `<p class="meta">${esc(facts)}</p>` : ""}</a></li>`;
}

function body(lang: Lang, data: HomeData, home: string, apps: AppLinks) {
  const t = COPY[lang];
  const other: Lang = lang === "ar" ? "en" : "ar";
  const deals = ["sale", "rent", "daily"] as const;
  const section = (deal: (typeof deals)[number]) => {
    const rows = data.listings.filter(r => r.deal === deal);
    return `<section id="${deal}" aria-labelledby="h-${deal}"><h2 id="h-${deal}">${t.sections[deal]}</h2>${
      rows.length ? `<ul class="grid">${rows.map(r => card(r, lang)).join("\n")}</ul>` : `<p class="meta">${t.empty}</p>`
    }</section>`;
  };
  const contact = [
    `<dt>${t.email}</dt><dd><a href="mailto:${CONTACT.email}">${CONTACT.email}</a></dd>`,
    `<dt>${t.support}</dt><dd><a href="mailto:${CONTACT.supportEmail}">${CONTACT.supportEmail}</a></dd>`,
    CONTACT.phone ? `<dt>${t.phone}</dt><dd><a href="tel:${esc(CONTACT.phone)}" dir="ltr">${esc(CONTACT.phone)}</a></dd>` : "",
    CONTACT.whatsapp
      ? `<dt>${t.whatsapp}</dt><dd><a href="https://wa.me/${esc(CONTACT.whatsapp.replace(/\D/g, ""))}" dir="ltr">${esc(CONTACT.whatsapp)}</a></dd>`
      : "",
  ].join("");
  const appLinksHtml = [
    apps.ios ? `<a href="${esc(apps.ios)}" rel="noopener">${t.ios}</a>` : "",
    apps.android ? `<a href="${esc(apps.android)}" rel="noopener">${t.android}</a>` : "",
  ].filter(Boolean);
  return `<div id="ssr">
<header><div class="w"><a class="brand" href="${home}">Akarat.ai</a>
<nav aria-label="${lang === "ar" ? "الأقسام" : "Sections"}"><a href="#sale">${t.nav.sale}</a><a href="#rent">${t.nav.rent}</a><a href="#daily">${t.nav.daily}</a><a href="#contact">${t.nav.contact}</a><a href="/${other}" hreflang="${other}" lang="${other}">${t.switchTo}</a></nav></div></header>
<main class="w">
<h1>${t.h1}</h1>
<p class="lead">${t.lead}</p>
${data.counts ? `<p class="counts">${t.counts(data.counts)}</p>` : ""}
${deals.map(section).join("\n")}
<div class="cols">
<section><h2>${t.howTitle}</h2><p>${t.howBody}</p></section>
<section><h2>${t.ownersTitle}</h2><p>${t.ownersBody}</p></section>
<section><h2>${t.servicesTitle}</h2><p>${t.servicesBody}</p></section>
</div>
<div class="cols">
<section id="contact"><h2>${t.contactTitle}</h2><dl>${contact}</dl><p>${CONTACT.city[lang]}</p></section>
${appLinksHtml.length ? `<section><h2>${t.appsTitle}</h2><p>${appLinksHtml.join(" · ")}</p></section>` : ""}
</div>
</main>
<footer><div class="w"><span>© ${new Date().getFullYear()} ${t.footer} ${lang === "ar" ? "تملكها وتديرها شركة" : "Owned and operated by"} <span dir="ltr">${LEGAL_NAME}</span>.</span>
<nav aria-label="${lang === "ar" ? "روابط" : "Links"}"><a href="/${lang}/privacy">${t.privacy}</a><a href="/${lang}/terms">${t.terms}</a><a href="/${lang}/data-deletion">${t.deletion}</a><a href="/${lang}/support">${t.support}</a></nav></div></footer>
</div>`;
}

function seoHead(lang: Lang, data: HomeData) {
  const t = COPY[lang];
  const url = abs(`/${lang}`);
  const image = abs("/assets/og-image.jpg");
  const tags = [
    `<title>${esc(t.title)}</title>`,
    `<meta name="description" content="${esc(t.description)}">`,
    `<link rel="canonical" href="${url}">`,
    `<link rel="alternate" hreflang="ar-JO" href="${abs("/ar")}">`,
    `<link rel="alternate" hreflang="en-JO" href="${abs("/en")}">`,
    `<link rel="alternate" hreflang="x-default" href="${abs("/en")}">`,
    `<meta name="robots" content="index, follow, max-image-preview:large">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Akarat.ai">`,
    `<meta property="og:title" content="${esc(t.title)}">`,
    `<meta property="og:description" content="${esc(t.ogDescription)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:locale" content="${lang === "ar" ? "ar_JO" : "en_JO"}">`,
    `<meta property="og:locale:alternate" content="${lang === "ar" ? "en_JO" : "ar_JO"}">`,
    `<meta property="og:image" content="${image}">`,
    `<meta property="og:image:secure_url" content="${image}">`,
    `<meta property="og:image:type" content="image/jpeg">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="Akarat.ai">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(t.title)}">`,
    `<meta name="twitter:description" content="${esc(t.ogDescription)}">`,
    `<meta name="twitter:image" content="${image}">`,
  ];

  const org: Record<string, unknown> = {
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    name: "Akarat.ai",
    legalName: LEGAL_NAME,
    alternateName: "أكارات",
    url: SITE_URL,
    logo: abs("/assets/icon-512.png"),
    email: CONTACT.email,
    address: { "@type": "PostalAddress", addressLocality: "Amman", addressCountry: "JO" },
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: CONTACT.supportEmail,
        ...(CONTACT.phone ? { telephone: CONTACT.phone } : {}),
        availableLanguage: ["Arabic", "English"],
        areaServed: "JO",
      },
    ],
  };
  const graph: Record<string, unknown>[] = [
    org,
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: SITE_URL,
      name: "Akarat.ai",
      inLanguage: ["ar-JO", "en-JO"],
      publisher: { "@id": `${SITE_URL}/#organization` },
    },
  ];
  if (data.listings.length) {
    graph.push({
      "@type": "ItemList",
      name: lang === "ar" ? "أحدث الإعلانات" : "Latest listings",
      itemListElement: data.listings.map((r, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: abs(`/${lang}/property/${r.id}`),
        name: (lang === "ar" ? r.title_ar : r.title_en) || r.title_en || r.title_ar || "",
      })),
    });
  }
  tags.push(`<script type="application/ld+json">${scriptJson({ "@context": "https://schema.org", "@graph": graph })}</script>`);
  return tags.join("\n");
}

/**
 * The whole document for one language. `home` is the path the brand link
 * points at, which is the page itself.
 */
export function renderShell(
  lang: Lang,
  data: HomeData,
  home = `/${lang}`,
  apps: AppLinks = { ios: "", android: "" },
): string {
  const p = parts();
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
${seoHead(lang, data)}
<script>document.documentElement.classList.add('dc-js');window.__AKARAT_APPS__=${scriptJson(apps)}</script>
<style>${CSS}</style>
${p.head.trim()}
${p.hoisted}
</head>
<body>
${body(lang, data, home, apps)}
<x-dc></x-dc>
<script type="application/json" id="dc-template">${scriptJson(p.template).split("{").join(BS + "u007b")}</script>
<script>
/* If the app never starts (a blocked CDN, a script error), show the server-
   rendered page rather than an empty one. Once the app has drawn, it is
   hidden again. */
(function () {
  var t0 = Date.now(), el = document.documentElement;
  var id = setInterval(function () {
    var root = document.getElementById('dc-root');
    if (root && root.firstChild) { el.classList.add('dc-js'); clearInterval(id); return; }
    if (Date.now() - t0 > 10000) el.classList.remove('dc-js');
    if (Date.now() - t0 > 60000) clearInterval(id);
  }, 500);
})();
</script>
${p.after.trim()}
</body>
</html>`;
}
