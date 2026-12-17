"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ALL_CITIES, ALL_NEIGHBORHOODS, AMENITIES, TYPES } from "../../../lib/reference";
import { useAdmin } from "../_components/context";
import { useFeedback } from "../_components/feedback";
import { Icon } from "../_components/icons";
import { Badge, Button, ButtonLink, Callout, Card, Empty, PageHeader, Segmented, Select, Switch, TableScroll, cx } from "../_components/ui";
import { ApiError, useList } from "../_lib/api";
import { ago } from "../_lib/format";

/*
 * Admin → Import listing (app/api/admin/import): an advertiser's listing on
 * OpenSooq, Facebook or elsewhere, brought onto Akarat.ai with their
 * agreement. Paste a link (OpenSooq) or the post's text and photos
 * (Facebook), check the draft, confirm the advertiser agreed, then publish
 * or keep it pending. It is listed under the house account, "Akarat.ai",
 * with the advertiser's phone as the contact.
 */

type Draft = {
  deal: "sale" | "rent" | "daily";
  property_type: string;
  price_jod: number | null;
  price_on_request: boolean;
  bedrooms: number | null;
  bathrooms: number | null;
  area_sqm: number | null;
  land_sqm: number | null;
  year_built: number | null;
  title_en: string;
  title_ar: string;
  description_en: string;
  description_ar: string;
  amenities: string[];
  phone: string | null;
  advertiser_name: string | null;
  warnings: string[];
};

type Preview = {
  draft: Draft;
  city_id: string | null;
  neighborhood_id: string | null;
  lat: number | null;
  lng: number | null;
  photos: string[];
  source: "opensooq" | "facebook" | "other";
  sourceUrl: string | null;
  sourceId: string | null;
  duplicate: { property_id: string | null; created_at: string } | null;
  setup: string | null;
};

type Form = {
  deal: Draft["deal"];
  property_type: string;
  price_jod: string;
  price_on_request: boolean;
  bedrooms: string;
  bathrooms: string;
  area_sqm: string;
  land_sqm: string;
  year_built: string;
  title_en: string;
  title_ar: string;
  description_en: string;
  description_ar: string;
  amenities: string[];
  city_id: string;
  neighborhood_id: string;
  phone: string;
  advertiser_name: string;
};

type Photo = { url: string; on: boolean; uploaded?: boolean };

type ImportRow = {
  id: string;
  created_at: string;
  source: Preview["source"];
  source_url: string | null;
  advertiser_name: string | null;
  advertiser_phone: string | null;
  property_id: string | null;
  properties: { id: string; title_en: string; title_ar: string | null; status: string; verified: boolean } | null;
};

const SOURCE: Record<Preview["source"], string> = { opensooq: "OpenSooq", facebook: "Facebook", other: "Other site" };
const n = (v: number | null | undefined) => (v == null ? "" : String(v));
const publicUrl = (id: string) => `/en/property/${id}`;

const MAX_PHOTOS = 20;
const CITY_OPTIONS = [...ALL_CITIES].sort((a, b) => a.en.localeCompare(b.en));

function formOf(p: Preview): Form {
  const d = p.draft;
  return {
    deal: d.deal,
    property_type: d.property_type,
    price_jod: n(d.price_jod),
    price_on_request: d.price_on_request,
    bedrooms: n(d.bedrooms),
    bathrooms: n(d.bathrooms),
    area_sqm: n(d.area_sqm),
    land_sqm: n(d.land_sqm),
    year_built: n(d.year_built),
    title_en: d.title_en,
    title_ar: d.title_ar,
    description_en: d.description_en,
    description_ar: d.description_ar,
    amenities: d.amenities,
    city_id: p.city_id ?? "",
    neighborhood_id: p.neighborhood_id ?? "",
    phone: d.phone ?? "",
    advertiser_name: d.advertiser_name ?? "",
  };
}

/** A photo from the computer, at most 1600 px on its longest side, as JPEG:
 *  small enough to send, big enough for the listing page. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error("Could not read that photo"))), "image/jpeg", 0.86));
}

export default function ImportPage() {
  const { api, signOut } = useAdmin();
  const { toast } = useFeedback();
  const [mode, setMode] = useState<"link" | "paste">("link");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState(0);
  const [consent, setConsent] = useState(false);
  const [consentNote, setConsentNote] = useState("");
  const [verified, setVerified] = useState(false);
  const [saving, setSaving] = useState<"publish" | "pending" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recent = useList<ImportRow>(api, "/api/admin/import", "imports", "");

  const set = (patch: Partial<Form>) => setForm(f => (f ? { ...f, ...patch } : f));
  const hoods = useMemo(
    () => (form?.city_id ? ALL_NEIGHBORHOODS.filter(h => h.city === form.city_id).sort((a, b) => a.en.localeCompare(b.en)) : []),
    [form?.city_id],
  );
  const chosen = photos.filter(p => p.on);

  async function read() {
    setReading(true);
    setReadError(null);
    try {
      const body = mode === "link" ? { action: "preview", url } : { action: "preview", text, url: url || undefined };
      const p = await api<Preview>("/api/admin/import", { method: "POST", body });
      setPreview(p);
      setForm(formOf(p));
      // The first 20 are chosen; the rest can be swapped in.
      setPhotos(p.photos.map((u, i) => ({ url: u, on: i < MAX_PHOTOS })));
      setConsent(false);
      setConsentNote("");
      setVerified(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not read that listing.";
      setReadError(msg);
      // Facebook (or a site that closes its pages to robots): paste instead.
      if (mode === "link" && /paste/i.test(msg)) setMode("paste");
    } finally {
      setReading(false);
    }
  }

  function startOver() {
    setPreview(null);
    setForm(null);
    setPhotos([]);
    setUrl("");
    setText("");
    setReadError(null);
  }

  /** Paste-only imports start with no draft: one from the text alone. */
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files).filter(f => f.type.startsWith("image/")).slice(0, 20);
    setUploading(c => c + list.length);
    for (const file of list) {
      try {
        const blob = await shrink(file);
        const res = await fetch("/api/admin/import", { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: blob, credentials: "same-origin" });
        if (res.status === 401) {
          await signOut();
          return;
        }
        const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
        if (!res.ok || !body.url) throw new Error(body.error || `Upload failed (${res.status})`);
        setPhotos(p => [...p, { url: body.url!, on: p.filter(x => x.on).length < MAX_PHOTOS, uploaded: true }]);
      } catch (e) {
        toast({ tone: "bad", title: `${file.name} was not added`, body: e instanceof Error ? e.message : undefined });
      } finally {
        setUploading(c => c - 1);
      }
    }
    if (fileInput.current) fileInput.current.value = "";
  }

  function toggle(i: number) {
    const p = photos[i];
    if (!p.on && chosen.length >= MAX_PHOTOS) {
      toast({ tone: "info", title: `${MAX_PHOTOS} photos at most`, body: "Leave one out first." });
      return;
    }
    setPhotos(ps => ps.map((q, j) => (j === i ? { ...q, on: !q.on } : q)));
  }

  function makeCover(i: number) {
    setPhotos(p => [{ ...p[i], on: true }, ...p.filter((_, j) => j !== i)]);
  }

  async function save(publish: boolean) {
    if (!form || !preview) return;
    setSaving(publish ? "publish" : "pending");
    try {
      const r = await api<{ id: string; status: string; photos: number; photosFailed: number }>("/api/admin/import", {
        method: "POST",
        body: {
          action: "create",
          ...form,
          neighborhood_id: form.neighborhood_id || null,
          lat: preview.lat,
          lng: preview.lng,
          photos: chosen.map(p => p.url),
          source: preview.source,
          sourceUrl: preview.sourceUrl,
          sourceId: preview.sourceId,
          consent,
          consentNote,
          publish,
          verified,
        },
      });
      toast({
        tone: "good",
        title: publish ? "Listing published" : "Listing saved as pending",
        body:
          `${r.photos} photo${r.photos === 1 ? "" : "s"}` +
          (r.photosFailed ? `; ${r.photosFailed} could not be copied` : "") +
          (publish ? "" : ". Approve it from Listings when it is ready."),
        action: { label: "View", run: () => window.open(publish ? publicUrl(r.id) : "/admin/listings?status=pending", "_blank") },
      });
      startOver();
      void recent.reload();
    } catch (e) {
      toast({ tone: "bad", title: "Not imported", body: e instanceof ApiError || e instanceof Error ? e.message : undefined });
    } finally {
      setSaving(null);
    }
  }

  const canRead = mode === "link" ? /^https?:\/\/\S+$/i.test(url.trim()) : text.trim().length >= 20;
  const priceOk = form && (form.price_on_request || Number(form.price_jod) > 0);
  const ready = !!form && consent && !!form.city_id && (!!form.title_en.trim() || !!form.title_ar.trim()) && priceOk;

  return (
    <div className="adm-imp">
      <PageHeader
        eyebrow="Marketplace"
        title="Import listing"
        subtitle="Bring an advertiser's listing from OpenSooq, Facebook or another site onto Akarat.ai, with their agreement. You check everything before it goes live."
      />

      {!preview && (
        <Card title="Where is the listing?" icon="download">
          <div className="adm-imp-start">
            <Segmented
              label="How to import"
              value={mode}
              onChange={v => { setMode(v); setReadError(null); }}
              options={[{ value: "link", label: "OpenSooq or other link" }, { value: "paste", label: "Paste text (Facebook)" }]}
            />
            <label className="adm-field">
              <span className="adm-field-label">
                {mode === "link" ? "Link to the listing" : "Link to the post"} {mode === "paste" && <small>(optional: it stops the same post being imported twice)</small>}
              </span>
              <input
                className="adm-input"
                value={url}
                onChange={e => setUrl(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && mode === "link" && canRead && !reading) void read(); }}
                placeholder={mode === "link" ? "https://jo.opensooq.com/en/search/290444660" : "https://www.facebook.com/groups/…/posts/…"}
                spellCheck={false}
                dir="ltr"
                inputMode="url"
              />
            </label>
            {mode === "paste" && (
              <label className="adm-field">
                <span className="adm-field-label">The post&apos;s text <small>(copy it from Facebook, WhatsApp or anywhere; you add the photos on the next step)</small></span>
                <textarea value={text} onChange={e => setText(e.target.value)} rows={8} maxLength={8000} dir="auto" placeholder="للبيع شقة في خلدا، 3 نوم، 2 حمام، 160 م…" />
              </label>
            )}
            {readError && <Callout tone={mode === "paste" && /paste/i.test(readError) ? "info" : "bad"}>{readError}</Callout>}
            <div>
              <Button variant="primary" icon="sparkles" loading={reading} disabled={!canRead || reading} onClick={read}>
                {reading ? "Reading the listing…" : "Read the listing"}
              </Button>
            </div>
            <p className="adm-hint">
              OpenSooq: the details, photos and map pin are read from the listing&apos;s public page. Its phone number is not (OpenSooq keeps it behind a sign-in): ask the advertiser for it.
              Other sites (Abu Judom, agency sites, …): the photo gallery, full description, details and the phone on the page&apos;s call button.
              Facebook posts can only be seen signed in, so they are never fetched: paste the text and upload the photos.
            </p>
          </div>
        </Card>
      )}

      {preview && form && (
        <>
          {preview.setup && <Callout tone="warn" title="One-time setup">{preview.setup}</Callout>}
          {preview.duplicate && (
            <Callout
              tone="warn"
              title={`Imported already, ${ago(preview.duplicate.created_at)}`}
              action={preview.duplicate.property_id ? <ButtonLink href={publicUrl(preview.duplicate.property_id)} external size="sm" icon="external">View it</ButtonLink> : undefined}
            >
              This {SOURCE[preview.source]} listing is on Akarat.ai already. Importing it again is refused.
            </Callout>
          )}
          {preview.draft.warnings.length > 0 && (
            <Callout tone="warn" title="Check before publishing">
              <ul className="adm-imp-warnings">{preview.draft.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </Callout>
          )}

          <Card
            title="Photos"
            icon="image"
            caption={`${chosen.length} of ${photos.length} chosen (${MAX_PHOTOS} at most). The first is the cover. Click a photo to leave it out or put it back.`}
            actions={
              <>
                <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={e => void upload(e.target.files)} />
                <Button size="sm" icon="plus" loading={uploading > 0} onClick={() => fileInput.current?.click()}>
                  {uploading > 0 ? `Uploading ${uploading}…` : "Add photos"}
                </Button>
              </>
            }
          >
            {photos.length ? (
              <ul className="adm-imp-photos">
                {photos.map((p, i) => (
                  <li key={p.url} className={cx("adm-imp-photo", !p.on && "is-off")}>
                    <button type="button" className="adm-imp-photo-pick" aria-pressed={p.on} onClick={() => toggle(i)} title={p.on ? "Leave this photo out" : "Use this photo"}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                      <span className="adm-imp-photo-tick"><Icon name={p.on ? "check" : "x"} size={14} /></span>
                    </button>
                    {i === 0 && p.on ? <span className="adm-imp-cover">Cover</span> : p.on && <button type="button" className="adm-imp-make-cover" onClick={() => makeCover(i)}>Make cover</button>}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty small icon="image" title="No photos yet" body="Add the advertiser's photos. A listing with photos is shown far more." />
            )}
          </Card>

          <Card title="The listing" icon="building" caption={preview.sourceUrl ? <a href={preview.sourceUrl} target="_blank" rel="noreferrer noopener">From {SOURCE[preview.source]} ↗</a> : `From ${SOURCE[preview.source]}`}>
            <div className="adm-grid g-3">
              <label className="adm-field">
                <span className="adm-field-label">Deal</span>
                <Select label="Deal" value={form.deal} onChange={v => set({ deal: v as Form["deal"] })} options={[{ value: "sale", label: "For sale" }, { value: "rent", label: "For rent (monthly)" }, { value: "daily", label: "Daily rental" }]} />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Type</span>
                <Select label="Type" value={form.property_type} onChange={v => set({ property_type: v })} options={TYPES.map(t => ({ value: t.id, label: t.en }))} />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Price (JOD){form.deal === "rent" && <small> a month</small>}</span>
                <input className="adm-input" inputMode="numeric" value={form.price_on_request ? "" : form.price_jod} disabled={form.price_on_request} onChange={e => set({ price_jod: e.target.value.replace(/[^\d]/g, "") })} placeholder={form.price_on_request ? "On request" : "95000"} />
              </label>
            </div>
            <div className="adm-imp-row">
              <label className="adm-imp-check">
                <input type="checkbox" checked={form.price_on_request} onChange={e => set({ price_on_request: e.target.checked })} /> Price on request
              </label>
            </div>
            <div className="adm-grid g-4">
              {([["bedrooms", "Bedrooms"], ["bathrooms", "Bathrooms"], ["area_sqm", "Area (m²)"], ["land_sqm", "Land (m²)"]] as const).map(([k, label]) => (
                <label key={k} className="adm-field">
                  <span className="adm-field-label">{label}</span>
                  <input className="adm-input" inputMode="numeric" value={form[k]} onChange={e => set({ [k]: e.target.value.replace(/[^\d]/g, "") } as Partial<Form>)} />
                </label>
              ))}
            </div>
            <div className="adm-grid g-3">
              <label className="adm-field">
                <span className="adm-field-label">City</span>
                <Select
                  label="City"
                  value={form.city_id}
                  onChange={v => set({ city_id: v, neighborhood_id: "" })}
                  options={[{ value: "", label: "Choose…" }, ...CITY_OPTIONS.map(c => ({ value: c.id, label: `${c.en} · ${c.ar}` }))]}
                />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Neighbourhood</span>
                <Select
                  label="Neighbourhood"
                  value={form.neighborhood_id}
                  disabled={!form.city_id}
                  onChange={v => set({ neighborhood_id: v })}
                  options={[{ value: "", label: hoods.length ? "None" : "—" }, ...hoods.map(h => ({ value: h.id, label: `${h.en} · ${h.ar}` }))]}
                />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Year built</span>
                <input className="adm-input" inputMode="numeric" value={form.year_built} onChange={e => set({ year_built: e.target.value.replace(/[^\d]/g, "").slice(0, 4) })} />
              </label>
            </div>
            <p className="adm-hint" style={{ marginBottom: 16 }}>
              {preview.lat != null ? "The map pin comes from the source and is shown approximately (within about 300 m)." : "No map pin in the source: the listing is placed at the neighbourhood's (or city's) centre."}
            </p>

            <div className="adm-grid g-2">
              <label className="adm-field">
                <span className="adm-field-label">Title in English</span>
                <input className="adm-input" value={form.title_en} maxLength={120} onChange={e => set({ title_en: e.target.value })} />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">العنوان بالعربية</span>
                <input className="adm-input" value={form.title_ar} maxLength={120} onChange={e => set({ title_ar: e.target.value })} dir="rtl" lang="ar" />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Description in English</span>
                <textarea value={form.description_en} rows={9} maxLength={6000} onChange={e => set({ description_en: e.target.value })} />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">الوصف بالعربية</span>
                <textarea value={form.description_ar} rows={9} maxLength={6000} onChange={e => set({ description_ar: e.target.value })} dir="rtl" lang="ar" />
              </label>
            </div>

            <div className="adm-field">
              <span className="adm-field-label">Amenities</span>
              <div className="adm-imp-amenities">
                {AMENITIES.map(a => (
                  <label key={a.id} className="adm-imp-check">
                    <input
                      type="checkbox"
                      checked={form.amenities.includes(a.id)}
                      onChange={e => set({ amenities: e.target.checked ? [...form.amenities, a.id] : form.amenities.filter(x => x !== a.id) })}
                    />{" "}
                    {a.en}
                  </label>
                ))}
              </div>
            </div>
          </Card>

          <Card title="The advertiser" icon="user" caption="The listing is under the Akarat.ai account; buyers call or WhatsApp this number.">
            <div className="adm-grid g-2">
              <label className="adm-field">
                <span className="adm-field-label">Phone <small>{form.deal === "daily" ? "(daily rentals share it with approved guests only)" : "(needed to publish)"}</small></span>
                <input className="adm-input" value={form.phone} onChange={e => set({ phone: e.target.value })} placeholder="079 123 4567" dir="ltr" inputMode="tel" />
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Name <small>(kept with the import; not shown)</small></span>
                <input className="adm-input" value={form.advertiser_name} maxLength={160} onChange={e => set({ advertiser_name: e.target.value })} dir="auto" />
              </label>
            </div>
          </Card>

          <Card title="Approval" icon="shield">
            <label className={cx("adm-imp-consent", consent && "is-on")}>
              <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
              <span>
                <strong>The advertiser agreed to list this on Akarat.ai.</strong>
                <span className="adm-hint">Recorded with today&apos;s date and the source link. Nothing is imported without it.</span>
              </span>
            </label>
            <label className="adm-field" style={{ marginTop: 12 }}>
              <span className="adm-field-label">How they agreed <small>(optional)</small></span>
              <input className="adm-input" value={consentNote} maxLength={1000} onChange={e => setConsentNote(e.target.value)} placeholder="Called them on 7 Dec; they asked us to list it." dir="auto" />
            </label>
            <div style={{ marginTop: 12 }}>
              <Switch
                checked={form.deal === "daily" || verified}
                disabled={form.deal === "daily"}
                onChange={setVerified}
                label="Mark as verified"
                hint={
                  form.deal === "daily"
                    ? "A daily rental is verified when it is approved: publishing it here approves it; keeping it pending leaves it in Daily rentals for review."
                    : "Shows the Verified badge on the listing's photo and page. Only when the team has checked the property and the advertiser."
                }
              />
            </div>
            <div className="adm-imp-actions">
              <Button variant="primary" icon="check" disabled={!ready || !!saving || !!preview.duplicate || uploading > 0} loading={saving === "publish"} onClick={() => save(true)}>
                Approve and publish
              </Button>
              <Button disabled={!ready || !!saving || !!preview.duplicate || uploading > 0} loading={saving === "pending"} onClick={() => save(false)}>
                Save as pending
              </Button>
              <Button variant="ghost" disabled={!!saving} onClick={startOver}>Start over</Button>
              {!ready && (
                <span className="adm-hint">
                  {!consent ? "Tick the advertiser's agreement to continue." : !form.city_id ? "Choose the city." : !priceOk ? "Add the price, or mark it on request." : "Add a title."}
                </span>
              )}
            </div>
          </Card>
        </>
      )}

      <Card title="Recent imports" icon="layers">
        {recent.extra.setup ? (
          <Callout tone="warn" title="One-time setup">{String(recent.extra.setup)}</Callout>
        ) : recent.rows && recent.rows.length ? (
          <TableScroll label="Recent imports">
            <table className="adm-table">
              <thead>
                <tr><th>Listing</th><th>From</th><th>Advertiser</th><th>Status</th><th>Imported</th></tr>
              </thead>
              <tbody>
                {recent.rows.map(r => (
                  <tr key={r.id}>
                    <td>
                      {r.properties ? (
                        <Link href={publicUrl(r.properties.id)} target="_blank">{r.properties.title_en || r.properties.title_ar}</Link>
                      ) : (
                        <span className="adm-cell-sub">Deleted</span>
                      )}
                    </td>
                    <td>{r.source_url ? <a href={r.source_url} target="_blank" rel="noreferrer noopener">{SOURCE[r.source]} ↗</a> : SOURCE[r.source]}</td>
                    <td>{r.advertiser_name || "—"}{r.advertiser_phone && <div className="adm-cell-sub" dir="ltr">{r.advertiser_phone}</div>}</td>
                    <td>
                      {r.properties && <Badge tone={r.properties.status === "active" ? "good" : r.properties.status === "pending" ? "warn" : "neutral"} dot>{r.properties.status}</Badge>}{" "}
                      {r.properties?.verified && <Badge tone="good" icon="shield">Verified</Badge>}
                    </td>
                    <td>{ago(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : (
          <Empty small icon="download" title={recent.loading ? "Loading…" : "Nothing imported yet"} />
        )}
      </Card>
    </div>
  );
}
