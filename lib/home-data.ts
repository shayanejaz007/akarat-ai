/**
 * What the server-rendered home page shows: how many listings there are in
 * each category, and the newest ones.
 *
 * Read with the publishable key through the REST endpoint, so Row Level
 * Security decides what comes back exactly as it does in the browser: active
 * listings only, and only their public columns. The owner's private row
 * (exact coordinates) is a separate table this never touches.
 */
import { plainText, unpackPayload, type Listing } from "./listing-server";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export type Counts = { sale: number; rent: number; daily: number };

export type HomeListing = Pick<
  Listing,
  | "id" | "deal" | "property_type" | "city_id" | "neighborhood_id" | "price_jod" | "price_on_request"
  | "bedrooms" | "bathrooms" | "area_sqm" | "title_en" | "title_ar" | "verified"
> & { cover: string | null };

export type HomeData = { counts: Counts | null; listings: HomeListing[] };

const headers = () => ({ apikey: SUPABASE_KEY!, Authorization: `Bearer ${SUPABASE_KEY}` });

/** A row count from PostgREST's Content-Range, without fetching the rows. */
async function count(deal: "sale" | "rent" | "daily"): Promise<number> {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/properties?status=eq.active&deal=eq.${deal}&select=id&limit=1`,
    { headers: { ...headers(), Prefer: "count=exact" }, next: { revalidate: 300 } },
  );
  if (!res.ok) throw new Error(`count ${deal}: ${res.status}`);
  const total = Number((res.headers.get("content-range") || "").split("/")[1]);
  if (!Number.isFinite(total)) throw new Error(`count ${deal}: no range`);
  return total;
}

const isVideo = (url: string, type?: string) => type === "video" || /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url);

/**
 * Never throws: a home page with no listings in it is still a home page, and
 * a database blip must not turn the front door into an error.
 */
export async function homeData(perDeal = 12): Promise<HomeData> {
  if (!SUPABASE_URL || !SUPABASE_KEY) return { counts: null, listings: [] };
  // The newest of each kind, so a busy category cannot crowd the others off.
  const newest = (deal: "sale" | "rent" | "daily") =>
    fetch(
      `${SUPABASE_URL}/rest/v1/properties?status=eq.active&deal=eq.${deal}&select=*&order=created_at.desc&limit=${perDeal}`,
      { headers: headers(), next: { revalidate: 300 } },
    )
      .then(r => (r.ok ? (r.json() as Promise<Listing[]>) : []))
      .catch(() => [] as Listing[]);
  const [counts, ...lists] = await Promise.all([
    Promise.all([count("sale"), count("rent"), count("daily")])
      .then(([sale, rent, daily]) => ({ sale, rent, daily }))
      .catch(() => null),
    newest("sale"),
    newest("rent"),
    newest("daily"),
  ]);
  const rows = lists.flat();
  const listings = rows.map(row => {
    const images = unpackPayload(row.payload_gz).images ?? [];
    const cover = images.find(m => m?.url && !isVideo(m.url, m.type))?.url ?? null;
    return {
      id: row.id,
      deal: row.deal,
      property_type: row.property_type,
      city_id: row.city_id,
      neighborhood_id: row.neighborhood_id,
      price_jod: row.price_jod,
      price_on_request: row.price_on_request ?? false,
      bedrooms: row.bedrooms,
      bathrooms: row.bathrooms,
      area_sqm: row.area_sqm,
      title_en: plainText(row.title_en),
      title_ar: plainText(row.title_ar),
      verified: row.verified,
      cover,
    };
  });
  return { counts, listings };
}
