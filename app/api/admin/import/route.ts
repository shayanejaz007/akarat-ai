import { NextResponse, type NextRequest } from "next/server";
import { gzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fail, isUuid, requireAdmin } from "@/lib/admin";
import { allRows } from "@/lib/rows";
import { scoreOne } from "@/lib/listing-quality";
import { AMENITIES, TYPES } from "@/lib/reference";
import { toE164 } from "@/lib/phone.js";
import { blur } from "@/lib/geo.js";
import {
  ImportError,
  MAX_PHOTOS,
  draftFrom,
  matchPlace,
  pastedFacts,
  readListing,
  safeGet,
  type Place,
  type Source,
} from "@/lib/listing-import";

/**
 * Admin → Import listing: an advertiser's listing from another platform,
 * brought onto Akarat.ai with their agreement and the admin's approval.
 *
 *   GET                                  the latest imports
 *   POST { action: "preview", url }      read an OpenSooq (or other) page
 *   POST { action: "preview", text, link? }   a pasted post (Facebook, …)
 *        → { draft, city_id, neighborhood_id, lat, lng, photos, source, … }
 *   PUT  <image bytes>                   one photo the admin uploads
 *        → { url, path }
 *   POST { action: "create", …draft, consent: true, publish, verified }
 *        → { id, status }
 *
 * Every imported listing belongs to the house account ("Akarat.ai"), made
 * the first time it is needed; the advertiser's phone is the listing's
 * contact. Nothing is created without the admin confirming the advertiser
 * agreed, and that confirmation is recorded with the time and the source.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const BUCKET = "listing-photos";
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const TYPE_IDS = new Set(TYPES.map(t => t.id));
const AMENITY_IDS = new Set(AMENITIES.map(a => a.id));
const SETUP = "Run supabase/migrations/0027_listing_imports.sql in Supabase's SQL Editor first.";

const missingTable = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || /listing_imports|admin_settings/.test(e.message ?? ""));

/* ── The house account ─────────────────────────────────────────────────── */

async function houseAccount(db: SupabaseClient): Promise<string> {
  const saved = await db.from("admin_settings").select("value").eq("key", "house_account_id").maybeSingle();
  if (missingTable(saved.error)) throw new ImportError(SETUP, "unavailable");
  const id = saved.data?.value;
  if (isUuid(id)) {
    const { data } = await db.auth.admin.getUserById(id);
    if (data.user) return id;
  }

  const email = (process.env.HOUSE_ACCOUNT_EMAIL || "listings@akarat.ai").trim().toLowerCase();
  let userId: string | null = null;
  const made = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    password: randomBytes(24).toString("base64url"),
    user_metadata: { full_name: "Akarat.ai", locale: "en" },
  });
  if (made.data.user) userId = made.data.user.id;
  else {
    // Already there (made by hand, or by an earlier attempt): find it.
    for (let page = 1; page <= 20 && !userId; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
      if (error) break;
      userId = data.users.find(u => u.email?.toLowerCase() === email)?.id ?? null;
      if (data.users.length < 200) break;
    }
  }
  if (!userId) throw new ImportError(`Could not make the house account (${made.error?.message ?? "unknown error"}).`, "unavailable");

  await db.from("profiles").upsert({ id: userId, full_name: "Akarat.ai", agency: "Akarat.ai", role: "agent", verified: true });
  await db.from("admin_settings").upsert({ key: "house_account_id", value: userId, updated_at: new Date().toISOString() });
  return userId;
}

/* ── Places ────────────────────────────────────────────────────────────── */

type PlaceRow = Place & { lat: number | null; lng: number | null; city_id?: string };

async function places(db: SupabaseClient) {
  // All of them: there are more cities than one request returns.
  const [cities, hoods] = await Promise.all([
    allRows<PlaceRow>((from, to) => db.from("cities").select("id,name_en,name_ar,aliases,lat,lng").order("id").range(from, to)),
    allRows<PlaceRow>((from, to) => db.from("neighborhoods").select("id,city_id,name_en,name_ar,aliases,lat,lng").order("id").range(from, to)),
  ]);
  return { cities, hoods };
}

function placeIds(
  p: Awaited<ReturnType<typeof places>>,
  city: (string | null | undefined)[],
  hood: (string | null | undefined)[],
): { city_id: string | null; neighborhood_id: string | null } {
  let city_id = matchPlace(city, p.cities);
  let neighborhood_id = matchPlace(hood, city_id ? p.hoods.filter(h => h.city_id === city_id) : p.hoods);
  // A neighbourhood found without its city names the city too.
  if (neighborhood_id && !city_id) city_id = p.hoods.find(h => h.id === neighborhood_id)?.city_id ?? null;
  // Sometimes the "city" given is really a neighbourhood (an Amman district).
  if (!neighborhood_id && city.some(Boolean)) {
    const asHood = matchPlace(city, city_id ? p.hoods.filter(h => h.city_id === city_id) : p.hoods);
    if (asHood) {
      neighborhood_id = asHood;
      city_id ??= p.hoods.find(h => h.id === asHood)?.city_id ?? null;
    }
  }
  return { city_id, neighborhood_id };
}

/** Kilometres between two points. */
function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** The page's map pin, unless it is far from the neighbourhood the listing
 *  names: some sites put one default pin on every listing. Then the
 *  neighbourhood's centre, for the admin to move onto the building. */
function pinFor(
  p: Awaited<ReturnType<typeof places>>,
  ids: { city_id: string | null; neighborhood_id: string | null },
  lat: number | undefined,
  lng: number | undefined,
): { lat: number | null; lng: number | null; warning?: string } {
  const hood = ids.neighborhood_id ? p.hoods.find(h => h.id === ids.neighborhood_id) : null;
  const centre = hood?.lat != null && hood?.lng != null ? { lat: Number(hood.lat), lng: Number(hood.lng) } : null;
  const given = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  if (given && centre && km(given, centre) > 3) {
    return { ...centre, warning: `The page's map pin is ${Math.round(km(given, centre))} km from ${hood!.name_en}, so it was not used: the pin is on ${hood!.name_en}. Drag it onto the building.` };
  }
  if (given) return given;
  return centre ? { ...centre, warning: `The page has no map pin: the pin is on ${hood!.name_en}. Drag it onto the building.` } : { lat: null, lng: null };
}

/* ── Routes ────────────────────────────────────────────────────────────── */

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const { data, error } = await admin.db
    .from("listing_imports")
    .select("id,created_at,source,source_url,advertiser_name,advertiser_phone,consent_note,property_id,properties(id,title_en,title_ar,status,verified)")
    .order("created_at", { ascending: false })
    .limit(30);
  if (missingTable(error)) return NextResponse.json({ imports: [], setup: SETUP });
  if (error) return fail(error.message);
  return NextResponse.json({ imports: data ?? [] });
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    if (b.action === "preview") return await preview(admin.db, b);
    if (b.action === "create") return await create(admin.db, b);
    return fail("Unknown action", 400);
  } catch (e) {
    if (e instanceof ImportError) {
      const status = e.code === "unavailable" ? 503 : e.code === "fetch" ? 502 : 422;
      return NextResponse.json({ error: e.message, code: e.code }, { status });
    }
    return fail(e instanceof Error ? e.message : "Import failed");
  }
}

/** One photo from the admin's computer, already made smaller in the browser. */
export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) return fail("Photos must be JPEG, PNG, WebP or AVIF.", 415);
  const body = Buffer.from(await request.arrayBuffer());
  if (!body.length) return fail("Empty file", 400);
  if (body.length > MAX_IMAGE_BYTES) return fail("That photo is over 6 MB.", 413);
  if (!sniff(body, type)) return fail("That file is not the image it says it is.", 415);
  try {
    const house = await houseAccount(admin.db);
    return NextResponse.json(await store(admin.db, house, body, type));
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Upload failed", e instanceof ImportError ? 503 : 500);
  }
}

async function preview(db: SupabaseClient, b: Record<string, unknown>) {
  const url = typeof b.url === "string" ? b.url.trim().slice(0, 2000) : "";
  const pasted = typeof b.text === "string" ? b.text.trim() : "";
  if (!url && !pasted) return fail("A link or the listing's text is needed.", 400);
  if (pasted.length > 8000) return fail("That text is too long (8,000 characters at most).", 400);

  const facts = pasted ? pastedFacts(pasted, url || null) : await readListing(url);
  const [draft, p, duplicate] = await Promise.all([draftFrom(facts), places(db), findDuplicate(db, facts.source, facts.sourceId)]);
  const ids = placeIds(p, [draft.city, facts.city?.en, facts.city?.ar], [draft.neighborhood, facts.neighborhood?.en, facts.neighborhood?.ar]);
  if (!ids.city_id) draft.warnings.push("The city could not be matched: choose it.");
  const pin = pinFor(p, ids, facts.lat, facts.lng);
  if (pin.warning) draft.warnings.push(pin.warning);

  return NextResponse.json({
    draft,
    ...ids,
    lat: pin.lat,
    lng: pin.lng,
    photos: facts.photos,
    source: facts.source,
    sourceUrl: facts.sourceUrl,
    sourceId: facts.sourceId,
    duplicate: duplicate.row,
    setup: duplicate.setup ? SETUP : null,
  });
}

async function findDuplicate(db: SupabaseClient, source: Source, sourceId: string | null) {
  if (!sourceId) {
    const probe = await db.from("listing_imports").select("id").limit(1);
    return { row: null, setup: missingTable(probe.error) };
  }
  const { data, error } = await db
    .from("listing_imports")
    .select("id,created_at,property_id,properties(title_en,status)")
    .eq("source", source)
    .eq("source_listing_id", sourceId)
    .maybeSingle();
  return { row: data ?? null, setup: missingTable(error) };
}

const int = (v: unknown, max: number): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n) : NaN;
};
/** A Jordanian number however it was written; another country's only in
 *  full international form (+966…, 00966…). */
function phoneE164(raw: string): string | null {
  const jo = toE164(raw, "jo");
  if (jo) return jo;
  const digits = raw.replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
  const intl = /^\s*\+/.test(raw) ? digits : digits.startsWith("00") ? digits.slice(2) : "";
  return intl.length >= 8 && intl.length <= 15 && !intl.startsWith("0") ? `+${intl}` : null;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");

async function create(db: SupabaseClient, b: Record<string, unknown>) {
  if (b.consent !== true) return fail("Confirm the advertiser agreed to list this on Akarat.ai.", 400);

  const deal = b.deal;
  if (deal !== "sale" && deal !== "rent" && deal !== "daily") return fail("Choose sale, rent or daily.", 400);
  if (!TYPE_IDS.has(b.property_type as string)) return fail("Choose a property type.", 400);
  const title_en = str(b.title_en, 300);
  const title_ar = str(b.title_ar, 300);
  if (!title_en && !title_ar) return fail("A title is needed.", 400);
  const onRequest = b.price_on_request === true;
  const numbers = {
    price_jod: onRequest ? 0 : int(b.price_jod, 1e9),
    bedrooms: int(b.bedrooms, 50),
    bathrooms: int(b.bathrooms, 50),
    area_sqm: int(b.area_sqm, 1e7),
    land_sqm: int(b.land_sqm, 1e8),
    year_built: int(b.year_built, new Date().getFullYear() + 5),
  };
  for (const [k, v] of Object.entries(numbers)) if (Number.isNaN(v)) return fail(`${k.replace(/_/g, " ")} is not a number.`, 400);
  if (!onRequest && !numbers.price_jod) return fail("A price is needed, or mark it as price on request.", 400);
  if (numbers.year_built != null && numbers.year_built < 1900) return fail("year built is not a year.", 400);

  const p = await places(db);
  const city = p.cities.find(c => c.id === b.city_id);
  if (!city) return fail("Choose the city.", 400);
  const hood = b.neighborhood_id ? p.hoods.find(h => h.id === b.neighborhood_id && h.city_id === city.id) : null;
  if (b.neighborhood_id && !hood) return fail("That neighbourhood is not in that city.", 400);

  const phoneRaw = str(b.phone, 40);
  const phone = phoneRaw ? phoneE164(phoneRaw) : null;
  if (phoneRaw && !phone) return fail("That phone number does not look right.", 400);
  const publish = b.publish === true;
  if (publish && !phone && deal !== "daily") return fail("The advertiser's phone is needed to publish: it is how buyers reach them.", 400);

  const source = (["opensooq", "facebook", "other"].includes(b.source as string) ? b.source : "other") as Source;
  const sourceId = str(b.sourceId, 120) || null;
  const dup = await findDuplicate(db, source, sourceId);
  if (dup.setup) return fail(SETUP, 503);
  if (dup.row) return fail("This listing was imported already.", 409);

  const house = await houseAccount(db);

  // Photos: the source's, downloaded now, and any the admin uploaded.
  const wanted = (Array.isArray(b.photos) ? b.photos : []).filter((u): u is string => typeof u === "string").slice(0, MAX_PHOTOS);
  const ownPrefix = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${house}/`;
  const stored: ({ url: string; path: string; type: "image" } | null)[] = new Array(wanted.length).fill(null);
  let failed = 0;
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < wanted.length) {
        const i = next++;
        const u = wanted[i];
        try {
          if (u.startsWith(ownPrefix)) {
            stored[i] = { url: u, path: decodeURIComponent(u.slice(ownPrefix.length - house.length - 1)), type: "image" };
            continue;
          }
          const got = await safeGet(u, { accept: "image/avif,image/webp,image/jpeg,image/png", maxBytes: MAX_IMAGE_BYTES, timeoutMs: 20_000 });
          const type = Object.keys(IMAGE_TYPES).find(t => got.type.startsWith(t)) ?? sniffType(got.body);
          if (!type || !sniff(got.body, type)) throw new Error("not an image");
          stored[i] = await store(db, house, got.body, type);
        } catch {
          failed++;
        }
      }
    }),
  );
  const images = stored.filter((s): s is NonNullable<typeof s> => !!s);

  // The pin: the source's, blurred like any approximate pin; else the
  // neighbourhood's or the city's centre, which gives nothing away.
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  const hasPin = b.lat != null && b.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const pin = hasPin ? blur(lat, lng) : { lat: hood?.lat ?? city.lat ?? null, lng: hood?.lng ?? city.lng ?? null };

  const amenities = (Array.isArray(b.amenities) ? b.amenities : []).filter((a): a is string => AMENITY_IDS.has(a as string));
  const payload = {
    amenities: [...new Set(amenities)],
    description_en: str(b.description_en, 6000),
    description_ar: str(b.description_ar, 6000),
    images,
    contact: { phone: deal === "daily" ? "" : phone ?? "", whatsapp: true, messaging: true },
  };
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const gz = gzipSync(raw).toString("base64");
  const now = new Date().toISOString();

  const { data: row, error } = await db
    .from("properties")
    .insert({
      owner_id: house,
      status: publish ? "active" : "pending",
      ...(publish ? { published_at: now } : {}),
      verified: b.verified === true,
      // A daily rental is shown only once its review is approved, and the
      // database sets its Verified seal from that review (0019), so
      // approving here is that review. Kept pending, it waits in Admin →
      // Daily rentals like any other.
      ...(deal === "daily" ? { daily_review: publish ? "approved" : "pending", min_nights: 1 } : {}),
      deal,
      property_type: b.property_type,
      city_id: city.id,
      neighborhood_id: hood?.id ?? null,
      ...numbers,
      price_on_request: onRequest,
      title_en: title_en || title_ar,
      title_ar: title_ar || title_en,
      lat: pin.lat,
      lng: pin.lng,
      ...(pin.lat != null ? { location_precision: "approximate" } : {}),
      payload_gz: "gz:" + gz,
      payload_bytes: gz.length,
      raw_bytes: raw.length,
    })
    .select("id,status")
    .single();
  if (error || !row) {
    await removePhotos(db, images.filter(i => !wanted.includes(i.url)).map(i => i.path));
    return fail(error?.message ?? "The listing was not saved.");
  }

  const record = await db.from("listing_imports").insert({
    property_id: row.id,
    source,
    source_url: str(b.sourceUrl, 2000) || null,
    source_listing_id: sourceId,
    advertiser_name: str(b.advertiser_name, 160) || null,
    advertiser_phone: phone,
    consent_confirmed_at: now,
    consent_note: str(b.consentNote, 1000) || null,
  });
  if (record.error) {
    // No listing without its record of consent.
    await db.from("properties").delete().eq("id", row.id);
    await removePhotos(db, images.filter(i => !wanted.includes(i.url)).map(i => i.path));
    return fail(record.error.code === "23505" ? "This listing was imported already." : record.error.message, record.error.code === "23505" ? 409 : 500);
  }

  await scoreOne(db, row.id).catch(() => null);
  return NextResponse.json({ id: row.id, status: row.status, photos: images.length, photosFailed: failed });
}

/* ── Photos ────────────────────────────────────────────────────────────── */

function sniffType(b: Buffer): string | undefined {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.subarray(4, 12).toString("latin1").startsWith("ftypavi")) return "image/avif";
  return undefined;
}

const sniff = (b: Buffer, type: string) => sniffType(b) === type;

async function store(db: SupabaseClient, house: string, body: Buffer, type: string) {
  const path = `${house}/import-${Date.now()}-${randomBytes(4).toString("hex")}.${IMAGE_TYPES[type]}`;
  const { error } = await db.storage.from(BUCKET).upload(path, body, { contentType: type, cacheControl: "31536000", upsert: false });
  if (error) throw new Error(error.message);
  return { url: db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl, path, type: "image" as const };
}

async function removePhotos(db: SupabaseClient, paths: string[]) {
  if (paths.length) await db.storage.from(BUCKET).remove(paths).catch(() => null);
}
