// Supabase access for the Akarat.ai prototype.
//
// The publishable key is designed to be exposed in a browser: it grants
// exactly what Row Level Security allows and nothing more. Every policy
// is in supabase/migrations/0001_init.sql — a client can read active
// listings plus its own rows, and can only write rows whose owner_id
// equals its own auth.uid().

// Values come from NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY,
// baked into public/config.js at build time by scripts/sync-public.mjs. The
// literals below are the fallback so a fresh checkout with no .env still runs;
// set the env vars to point staging and production at different projects
// without editing source.
const CFG = (typeof window !== 'undefined' && window.__AKARAT_CONFIG) || {};
const SUPABASE_URL = CFG.supabaseUrl || 'https://ppqftdcdpshfokjqnuhq.supabase.co';
const SUPABASE_KEY = CFG.supabaseKey || 'sb_publishable_Xrp8dp25j0fk4-XNpbS5eQ_hXZnIfrH';

let _client = null;
let _loading = null;

export async function getClient() {
  if (_client) return _client;
  if (_loading) return _loading;
  _loading = import('https://esm.sh/@supabase/supabase-js@2.45.4')
    .then(({ createClient }) => {
      _client = createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'akarat.auth' }
      });
      return _client;
    });
  return _loading;
}

/* ────────────────────────────────────────────────────────────
   Payload compression.

   A listing's queryable facts (price, beds, city, status) stay in real
   columns so Postgres can index and filter them. Everything bulky and
   free-form travels together in one gzipped blob: both descriptions,
   the amenity list, image metadata and contact preferences.

   Typical saving on a full bilingual listing is 60–75%, because the
   two descriptions and the repeated JSON keys compress extremely well.
   ──────────────────────────────────────────────────────────── */

const hasCompression = typeof CompressionStream !== 'undefined';

async function streamToBytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

function bytesToBase64(bytes) {
  let s = '';
  const CHUNK = 0x8000; // avoid blowing the argument limit on large blobs
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// object → { payload_gz, payload_bytes, raw_bytes, ratio }
export async function packPayload(obj) {
  const json = JSON.stringify(obj);
  const raw = new TextEncoder().encode(json);
  if (!hasCompression) {
    // Older browser: store it readable rather than failing the save.
    const b64 = bytesToBase64(raw);
    return { payload_gz: 'raw:' + b64, payload_bytes: b64.length, raw_bytes: raw.length, ratio: 1 };
  }
  const cs = new CompressionStream('gzip');
  const stream = new Blob([raw]).stream().pipeThrough(cs);
  const gz = await streamToBytes(stream);
  const b64 = bytesToBase64(gz);
  return {
    payload_gz: 'gz:' + b64,
    payload_bytes: gz.length,
    raw_bytes: raw.length,
    ratio: raw.length ? gz.length / raw.length : 1
  };
}

// stored string → original object
export async function unpackPayload(stored) {
  if (!stored) return {};
  try {
    if (stored.startsWith('raw:')) {
      return JSON.parse(new TextDecoder().decode(base64ToBytes(stored.slice(4))));
    }
    const bytes = base64ToBytes(stored.startsWith('gz:') ? stored.slice(3) : stored);
    if (!hasCompression) return {};
    const ds = new DecompressionStream('gzip');
    const out = await streamToBytes(new Blob([bytes]).stream().pipeThrough(ds));
    return JSON.parse(new TextDecoder().decode(out));
  } catch (e) {
    console.warn('payload could not be read', e);
    return {};
  }
}

/* ──────────────── auth ──────────────── */

export async function signUp(email, password, fullName) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName || '' } }
  });
  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

// Where Google and the reset email send the browser back to. Must be listed
// under Authentication → URL Configuration → Redirect URLs, or Supabase falls
// back to the Site URL.
function returnUrl() {
  return window.location.origin + window.location.pathname;
}

// Leaves the page for Google's consent screen. The session arrives in the URL
// on the way back and the client picks it up on load.
// Thrown when Supabase has no Google provider configured. Recognised by the
// caller so it can say what to do instead of showing Supabase's wording.
export const PROVIDER_DISABLED = 'provider-disabled';

// What each provider is called on screen, and the extra parameters it wants.
// Google takes prompt=select_account so someone with several accounts is asked
// which; Facebook has no equivalent and rejects unknown parameters, so it gets
// none. `email` is requested explicitly from Facebook because a Facebook
// account registered with a phone number may have no email to return, and we
// would rather fail at the consent screen than end up with an account that has
// no address on it.
const OAUTH = {
  google:   { label: 'Google',   params: { prompt: 'select_account' }, scopes: undefined },
  facebook: { label: 'Facebook', params: {},                           scopes: 'email' },
  // Apple returns a name and an email on the very first authorisation only,
  // and the address may be a private relay that forwards rather than the
  // person's real one. Both are normal, and neither is something to work
  // around: the relay address receives mail exactly like any other.
  apple:    { label: 'Apple',    params: {},                           scopes: 'name email' }
};

/**
 * Starts an OAuth sign-in, checking the destination before leaving the site.
 *
 * skipBrowserRedirect, deliberately. Left to itself the client navigates the
 * moment it has a URL, and if the provider is not configured the browser lands
 * on Supabase's /authorize answering 400 with a JSON body — which the person
 * then reads, on a page that is not this site, halfway through a sign-up.
 * Nothing in the app could catch it, because by then the app was gone. So: get
 * the URL, check it, then go.
 */
export async function signInWithProvider(provider) {
  const cfg = OAUTH[provider];
  if (!cfg) throw new Error(`Unknown provider: ${provider}`);
  const sb = await getClient();
  const { data, error } = await sb.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: returnUrl(),
      queryParams: cfg.params,
      scopes: cfg.scopes,
      skipBrowserRedirect: true
    }
  });
  if (error) throw error;
  if (!data || !data.url) throw new Error(`${cfg.label} sign-in is unavailable right now.`);

  // A configured provider answers with a redirect to the provider's own
  // domain, which `redirect: 'manual'` reports as an opaque response. An
  // unconfigured one answers 400 with JSON.
  try {
    const res = await fetch(data.url, { method: 'GET', redirect: 'manual' });
    if (res.type !== 'opaqueredirect' && res.status >= 400) {
      let msg = '';
      try { msg = (await res.json()).msg || ''; } catch { /* not JSON */ }
      if (/not enabled|unsupported provider/i.test(msg)) {
        const e = new Error(msg);
        e.code = PROVIDER_DISABLED;
        e.provider = provider;
        throw e;
      }
      throw new Error(msg || `${cfg.label} sign-in failed (${res.status})`);
    }
  } catch (e) {
    // Only a verdict counts. A network or CORS failure here says nothing about
    // whether the provider works, and must not block a sign-in that would have
    // succeeded.
    if (e && (e.code === PROVIDER_DISABLED || /sign-in failed/.test(e.message || ''))) throw e;
  }

  window.location.assign(data.url);
}

export const signInWithGoogle = () => signInWithProvider('google');
export const signInWithFacebook = () => signInWithProvider('facebook');
export const signInWithApple = () => signInWithProvider('apple');

/* ──────────────── connected accounts ────────────────
   Supabase keeps one row per way of signing in — an `identity` — so the same
   user can hold an email/password identity, a Google one and a Facebook one
   at once. Linking matters because without it a seller who registered with an
   email and later clicks Continue with Facebook lands in a second, empty
   account and concludes their listings are gone.

   linkIdentity needs "Manual linking" switched on in the Supabase dashboard
   (Authentication → Settings). Off, it answers 422 and the app says so rather
   than failing quietly. */

export async function listIdentities() {
  const sb = await getClient();
  const { data, error } = await sb.auth.getUserIdentities();
  if (error) return [];
  return (data && data.identities) || [];
}

export async function linkProvider(provider) {
  if (!OAUTH[provider]) throw new Error(`Unknown provider: ${provider}`);
  const sb = await getClient();
  const { error } = await sb.auth.linkIdentity({
    provider,
    options: { redirectTo: returnUrl() }
  });
  if (error) {
    if (/manual linking|not enabled|disabled/i.test(error.message || '')) {
      const e = new Error(error.message);
      e.code = PROVIDER_DISABLED;
      throw e;
    }
    throw error;
  }
}

/**
 * Removes a way of signing in. Supabase refuses to remove the last one, which
 * is the behaviour we want — an account with no identity left cannot be signed
 * into by anybody, including its owner.
 */
export async function unlinkProvider(identity) {
  const sb = await getClient();
  const { error } = await sb.auth.unlinkIdentity(identity);
  if (error) throw error;
}

// Emails a one-time link. Following it signs the user in with a recovery
// session and fires PASSWORD_RECOVERY, where the app asks for a new password.
export async function sendPasswordReset(email) {
  const sb = await getClient();
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: returnUrl() });
  if (error) throw error;
}

export async function updatePassword(password) {
  const sb = await getClient();
  const { error } = await sb.auth.updateUser({ password });
  if (error) throw error;
}

/* ──────────────── phone sign-in ────────────────
   Supabase sends the one-time code; it does not deliver it. Delivery is a
   provider configured under Authentication → Providers → Phone, and nothing
   here works until one is. Google Cloud is not involved at any point — that
   was only ever for the Google button above.

   OTP_CHANNEL is the single setting that decides how the code travels.
   'whatsapp' is the default because a message to a Jordanian or Gulf number
   costs roughly a tenth of an SMS and WhatsApp is near-universal here; it
   needs Twilio to have approved a WhatsApp sender first. Switch it to 'sms'
   to launch before that approval lands, and switch it back afterwards —
   nothing else in the codebase changes. See SUPABASE.md.

   The number must already be E.164 (lib/phone.js → toE164). Passing anything
   else fails at Twilio with a message that tells the person nothing. */

export const OTP_CHANNEL = 'whatsapp';

export async function sendPhoneOtp(e164) {
  if (!e164) throw new Error('No phone number');
  const sb = await getClient();
  const { error } = await sb.auth.signInWithOtp({
    phone: e164,
    options: { channel: OTP_CHANNEL }
  });
  if (error) throw error;
}

/**
 * Exchanges the code for a session. `type: 'sms'` regardless of the channel:
 * it names the OTP family, not the transport, so a WhatsApp code verifies
 * under the same type.
 */
export async function verifyPhoneOtp(e164, token) {
  const sb = await getClient();
  const { data, error } = await sb.auth.verifyOtp({
    phone: e164,
    token: String(token || '').trim(),
    type: 'sms'
  });
  if (error) throw error;
  return data;
}

/* ──────────────── attaching a phone to an existing account ────────────────
   Someone who signed up by email and later signs in by phone would otherwise
   get a second, empty account and conclude their listings had been deleted.
   Linking the number to the account they already have is what prevents that:
   afterwards, signing in by phone reaches the same user and the same
   listings. Supabase sends a code to confirm the number belongs to them. */

export async function startPhoneLink(e164) {
  if (!e164) throw new Error('No phone number');
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Not signed in');
  const { error } = await sb.auth.updateUser({ phone: e164 });
  if (error) throw error;
}

// A change of phone on an existing user is its own OTP type. Verifying it
// with 'sms' fails, which is the kind of mismatch that reads as a bad code.
export async function confirmPhoneLink(e164, token) {
  const sb = await getClient();
  const { data, error } = await sb.auth.verifyOtp({
    phone: e164,
    token: String(token || '').trim(),
    type: 'phone_change'
  });
  if (error) throw error;
  return data;
}

// The number already on the account, if any, so the dashboard can show it.
export async function currentPhone() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  return (user && user.phone) ? ('+' + String(user.phone).replace(/^\+/, '')) : null;
}

export async function signOut() {
  const sb = await getClient();
  await sb.auth.signOut();
}

export async function getSession() {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  return data.session || null;
}

export async function onAuthChange(fn) {
  const sb = await getClient();
  const { data } = sb.auth.onAuthStateChange((event, session) => fn(session, event));
  return () => data.subscription.unsubscribe();
}

/* ──────────────── activity, for the admin panel ────────────────
   One random id per browser, kept in localStorage: it is what makes "people
   on the site right now" and "opened the same listing twice" countable
   without knowing who anyone is. Signed-in visits are tied to the account by
   the database from the session itself (0018_admin_analytics.sql). Every
   failure is silent: none of this may get in the way of the page. */

function sessionId() {
  try {
    let id = localStorage.getItem('akarat.sid');
    if (!id) {
      id = (crypto.randomUUID && crypto.randomUUID()) || (Date.now().toString(36) + Math.random().toString(36).slice(2));
      localStorage.setItem('akarat.sid', id);
    }
    return id;
  } catch {
    // Storage blocked: one id per page load still counts the visit.
    return (sessionId._mem ||= Date.now().toString(36) + Math.random().toString(36).slice(2));
  }
}

export async function recordView(propertyId) {
  if (!propertyId) return;
  try {
    const sb = await getClient();
    await sb.rpc('record_view', { p_property: propertyId, p_session: sessionId(), p_platform: 'web' });
  } catch { /* not counted; nothing else changes */ }
}

export async function heartbeat() {
  try {
    const sb = await getClient();
    await sb.rpc('heartbeat', { p_session: sessionId(), p_platform: 'web' });
  } catch { /* same */ }
}

/* ──────────────── translation ────────────────
   The listing form fills whichever language the owner did not write in. The
   work happens in /api/translate (app/api/translate/route.ts), which holds
   the model key; this only carries the session token there. Any failure —
   signed out, no key configured, slow network — resolves to null, and the
   form carries on as it did before translation existed. */

export async function translateListing(from, title, description) {
  try {
    const sb = await getClient();
    const { data } = await sb.auth.getSession();
    const token = data.session && data.session.access_token;
    if (!token) return null;
    const res = await fetch('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ from, title: title || '', description: description || '' }),
      signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) return null;
    const out = await res.json();
    return { title: String(out.title || ''), description: String(out.description || '') };
  } catch {
    return null;
  }
}

/* ──────────────── properties ──────────────── */

// Invisible direction marks (U+202A–202E, U+2066–2069) pasted into a title
// or description from another app: the page lays out Arabic and numbers by
// itself, and a stray mark only shuffles words, so they are never kept.
const DIRECTION_MARKS = /[\u202a-\u202e\u2066-\u2069]/g;
export const plainText = s => (typeof s === 'string' ? s.replace(DIRECTION_MARKS, '') : s);
const plainPayload = p => (p && typeof p === 'object'
  ? { ...p, description_en: plainText(p.description_en), description_ar: plainText(p.description_ar) }
  : p);
const plainFields = f => (f && typeof f === 'object'
  ? { ...f, ...('title_en' in f ? { title_en: plainText(f.title_en) } : {}), ...('title_ar' in f ? { title_ar: plainText(f.title_ar) } : {}) }
  : f);
// A row as the pages use it: payload unpacked, text without stray marks.
const readRow = async row => ({
  ...row,
  title_en: plainText(row.title_en),
  title_ar: plainText(row.title_ar),
  payload: plainPayload(await unpackPayload(row.payload_gz))
});

// Owner's listings, newest first, with each payload decompressed.
export async function listMyProperties() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb
    .from('properties')
    .select('*')
    .eq('owner_id', user.id)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return Promise.all((data || []).map(readRow));
}

// `fields` are the indexed columns; `payload` is everything else and is
// gzipped before it leaves the browser.
export async function createProperty(fields, payload) {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Not signed in');
  payload = plainPayload(payload);
  fields = plainFields(fields);
  const packed = await packPayload(payload || {});
  // `ratio` is a UI-only statistic for the save note. The table has no such
  // column, and PostgREST rejects the whole insert if it is sent.
  const { ratio, ...columns } = packed;
  const { data, error } = await sb
    .from('properties')
    .insert({ ...fields, owner_id: user.id, ...columns })
    .select()
    .single();
  if (error) throw error;
  return { ...data, payload: payload || {}, _compression: packed };
}

/**
 * Rewrites an existing listing. Same shape as createProperty, so the form can
 * build one object and pick the call.
 *
 * owner_id and status are deliberately not touchable here: ownership is not
 * an editable field, and status has its own control (updatePropertyStatus) so
 * that saving an edit cannot quietly republish a listing the owner had
 * hidden. The `.eq('owner_id')` is belt and braces — the RLS policy in
 * 0001_init.sql already refuses any other row — but it keeps a bug in this
 * file from becoming a bug in someone else's listing.
 */
export async function updateProperty(id, fields, payload) {
  if (!id) throw new Error('No listing id');
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Not signed in');
  payload = plainPayload(payload);
  const packed = await packPayload(payload || {});
  const { ratio, ...columns } = packed;
  const { owner_id, status, id: _ignored, ...safe } = plainFields(fields) || {};
  const { data, error } = await sb
    .from('properties')
    .update({ ...safe, ...columns })
    .eq('id', id)
    .eq('owner_id', user.id)
    .select()
    .single();
  if (error) throw error;
  return { ...data, payload: payload || {}, _compression: packed };
}

/* ──────────────── exact coordinates ────────────────
   properties.lat/lng is the publishable point and may be displaced. The real
   one lives in property_locations, which 0010_location.sql makes readable by
   its owner alone. See lib/geo.js → blur(). */

export async function saveExactLocation(propertyId, { lat, lng, placeId = null, address = null }) {
  if (!propertyId || lat == null || lng == null) return;
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Not signed in');
  const { error } = await sb.from('property_locations').upsert({
    property_id: propertyId,
    owner_id: user.id,
    lat,
    lng,
    place_id: placeId,
    address
  }, { onConflict: 'property_id' });
  if (error) throw error;
}

/**
 * The owner's own exact pin, for reopening the form on a listing they are
 * editing. Returns null when there is none, and also when the table does not
 * exist yet — an owner who has not run 0010 should get the dropdowns back,
 * not a failed edit.
 */
export async function getExactLocation(propertyId) {
  if (!propertyId) return null;
  const sb = await getClient();
  const { data, error } = await sb
    .from('property_locations')
    .select('lat, lng, place_id, address')
    .eq('property_id', propertyId)
    .maybeSingle();
  if (error) return null;
  return data || null;
}

/* ──────────────── listing media (photos + video) ────────────────
   Files go to Supabase Storage, never into payload_gz: gzipped base64 of a
   JPEG is larger than the JPEG and would bloat every row read. The payload
   keeps only the public URLs.

   Paths are prefixed with the owner's user id, which is what the storage
   policy in 0006_listing_photos.sql checks on write. */

const MEDIA_BUCKET = 'listing-photos';
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEOS = 2;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];

/* ──────────────── downscaling before upload ────────────────
   A phone camera writes 4000 px JPEGs at three to six megabytes. The cards
   that display them are about 300 px wide, so an audit of the home page found
   7 MB of photographs being fetched to fill three thumbnails — one of them
   4032 px shown at 301 px. On a Jordanian mobile connection that is the
   difference between a site that feels immediate and one people leave.

   Resizing here, before the bytes ever leave the browser, is what fixes it on
   the free plan: Supabase's own image transformation would serve a perfect
   size per layout but is a paid feature. It also costs the owner less upload
   time and less stored data, and it is permanent — every listing added from
   now on is small at rest, with no transformation step in the request path.

   1600 px is the ceiling because the detail page shows photos full width on a
   desktop display, and a lightbox opens them larger still. Below that they
   start to look soft; above it nothing on screen can use the pixels. */

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.85;

async function downscaleImage(file) {
  // Only worth it for photographs. A PNG is usually a screenshot or a graphic
  // with text, where re-encoding to JPEG is visibly worse, and an AVIF/WebP
  // is already small. Anything unexpected falls through untouched.
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return file;
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return file;

  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const longest = Math.max(width, height);
    if (longest <= MAX_EDGE) { bitmap.close(); return file; }

    const scale = MAX_EDGE / longest;
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
    // A resize that did not actually save anything is not worth the quality
    // loss or the changed file type.
    if (!blob || blob.size >= file.size) return file;

    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() });
  } catch {
    // Anything at all going wrong here must not stop the listing being
    // published. The original uploads, exactly as it did before.
    return file;
  }
}

function extensionFor(file) {
  const fromName = (file.name.split('.').pop() || '').toLowerCase();
  if (/^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  // A file with no usable extension still needs one, or Storage serves it as
  // application/octet-stream and the browser downloads it instead of playing it.
  return file.type === 'video/quicktime' ? 'mov'
    : file.type.startsWith('video/') ? file.type.slice(6)
    : file.type.slice(6) || 'jpg';
}

/**
 * Uploads listing images and video clips to Storage and returns the public
 * URLs. Each entry carries its own `type` so the gallery knows whether to
 * render an <img> or a <video>; entries written before video existed have no
 * `type` and are read as images.
 *
 * The size and MIME limits below are the client-side half of the check. The
 * bucket enforces the same numbers server-side (0006 + 0007), because a
 * browser check is a courtesy, not a control.
 */
export async function uploadListingMedia(files, onProgress) {
  if (!files || !files.length) return [];
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Not signed in');

  const list = Array.from(files);
  if (list.filter(f => f.type.startsWith('video/')).length > MAX_VIDEOS) {
    throw new Error(`Two video clips is the maximum`);
  }

  const out = [];
  let done = 0;
  for (const original of list) {
    const isVideo = original.type.startsWith('video/');
    const allowed = isVideo ? VIDEO_TYPES : IMAGE_TYPES;
    if (!allowed.includes(original.type)) {
      throw new Error(`${original.name} is not a supported ${isVideo ? 'video' : 'image'} format`);
    }

    // Downscale first, then check the cap against what is actually being
    // uploaded. Doing it in this order means a 12 MB photo straight off a
    // phone succeeds at about 300 KB, rather than being refused for a size it
    // was never going to be sent at. Video is passed through untouched:
    // re-encoding it in the browser is slow and lossy.
    const file = isVideo ? original : await downscaleImage(original);

    const cap = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (file.size > cap) {
      throw new Error(`${original.name} is larger than ${isVideo ? '50' : '6'} MB`);
    }
    const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionFor(file)}`;
    const { error } = await sb.storage.from(MEDIA_BUCKET)
      .upload(path, file, { cacheControl: '31536000', upsert: false, contentType: file.type });
    if (error) throw error;
    const { data } = sb.storage.from(MEDIA_BUCKET).getPublicUrl(path);
    out.push({ url: data.publicUrl, path, type: isVideo ? 'video' : 'image' });
    done += 1;
    if (onProgress) onProgress(done, list.length);
  }
  return out;
}

// Kept so anything still calling the old name keeps working.
export const uploadListingPhotos = uploadListingMedia;

export async function deleteListingPhoto(path) {
  const sb = await getClient();
  const { error } = await sb.storage.from(MEDIA_BUCKET).remove([path]);
  if (error) throw error;
}

/* ──────────────── public marketplace ────────────────
   Listings from every owner that the public may see. RLS (0011) limits this
   to active, sold and rented, so no one sees a draft, a paused row or an
   archived one. Sold and rented are included on purpose: they stay on the
   marketplace greyed out and marked, rather than vanishing mid-link. */

// What the public read policy in 0011_sold_visible.sql allows. Kept here as
// one list so a query cannot drift from the policy and silently return less.
export const PUBLIC_STATUSES = ['active', 'sold', 'rented'];

// A closed listing is still shown, but it is not for sale any more. The UI
// greys it; anything that offers a property as available should exclude it.
export const CLOSED_STATUSES = ['sold', 'rented'];

export function isClosed(row) {
  return !!row && CLOSED_STATUSES.includes(row.status);
}

/**
 * One active listing by id, for a deep link into a property that is not in
 * the currently loaded page of results. RLS keeps this to active rows.
 */
export async function getPropertyById(id) {
  if (!id) return null;
  const sb = await getClient();
  const { data, error } = await sb
    .from('properties')
    .select('*')
    .eq('id', id)
    .in('status', PUBLIC_STATUSES)
    .limit(1);
  if (error || !data || !data.length) return null;
  return readRow(data[0]);
}

/**
 * Listings by id, public ones only, in the order asked for: the Saved page
 * and anything else that keeps ids rather than rows. Unknown or hidden ids
 * are simply missing from the result.
 */
export async function getPropertiesByIds(ids) {
  const want = [...new Set((ids || []).filter(id => /^[0-9a-f-]{36}$/i.test(String(id))))].slice(0, 200);
  if (!want.length) return [];
  const sb = await getClient();
  const { data, error } = await sb.from('properties').select('*').in('id', want).in('status', PUBLIC_STATUSES);
  if (error) throw error;
  const rows = await Promise.all((data || []).map(readRow));
  const byId = new Map(rows.map(r => [r.id, r]));
  return want.map(id => byId.get(id)).filter(Boolean);
}

/**
 * The signed-in account's saved listings (favorites, 0014), newest first,
 * as ids. Empty when signed out.
 */
export async function listFavorites() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb.from('favorites').select('property_id, created_at')
    .eq('user_id', user.id).order('created_at', { ascending: false }).limit(500);
  if (error) throw error;
  return (data || []).map(r => r.property_id);
}

/** Saves or unsaves one listing for the signed-in account. */
export async function setFavorite(propertyId, saved) {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('signed out');
  if (saved) {
    const { error } = await sb.from('favorites')
      .upsert({ user_id: user.id, property_id: propertyId }, { onConflict: 'user_id,property_id', ignoreDuplicates: true });
    if (error) throw error;
  } else {
    const { error } = await sb.from('favorites').delete().eq('user_id', user.id).eq('property_id', propertyId);
    if (error) throw error;
  }
}

// Before migration 0025 the score column does not exist: list newest first
// rather than failing.
const noScoreYet = e => /quality_score|42703|PGRST204/.test(`${e && e.code} ${e && e.message}`);

export async function listPublicProperties({ deal = null, limit = 2000 } = {}) {
  const sb = await getClient();
  let q = sb.from('properties').select('*').in('status', PUBLIC_STATUSES);
  // Buy and Rent only. Daily rentals have their own page and loader
  // (searchDailyRentals); named rather than excluded, because 'daily' is not
  // a valid deal until 0019 has run and naming it would fail the query.
  q = deal ? q.eq('deal', deal) : q.in('deal', ['sale', 'rent']);
  // The best listings first (quality_score, 0025), newest among equals.
  let { data, error } = await q
    .order('quality_score', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error && noScoreYet(error)) {
    let again = sb.from('properties').select('*').in('status', PUBLIC_STATUSES);
    again = deal ? again.eq('deal', deal) : again.in('deal', ['sale', 'rent']);
    ({ data, error } = await again.order('created_at', { ascending: false }).limit(limit));
  }
  if (error) throw error;
  return Promise.all((data || []).map(readRow));
}

// Must match the listing_status enum in 0001_init.sql exactly. Sending a
// value it does not define fails at the database with "invalid input value
// for enum", which surfaces to the owner as an unexplained rejection.
export const LISTING_STATUSES = [
  'draft', 'pending', 'active', 'rejected', 'paused', 'sold', 'rented', 'archived'
];

export async function updatePropertyStatus(id, status) {
  if (!LISTING_STATUSES.includes(status)) {
    throw new Error(`"${status}" is not a listing status. Expected one of: ${LISTING_STATUSES.join(', ')}`);
  }
  const sb = await getClient();
  const { error } = await sb.from('properties').update({ status }).eq('id', id);
  if (error) throw error;
}

export async function deleteProperty(id) {
  const sb = await getClient();
  const { error } = await sb.from('properties').delete().eq('id', id);
  if (error) throw error;
}

/* ──────────────── external index ────────────────
   Reads the crawler's output. One row per distinct property via the grouped
   view, so a listing found on three portals arrives once with all three
   source links. Returns [] when the index is empty, never a placeholder. */

export async function searchExternalIndex(c, limit = 30) {
  if (!c) return [];
  const sb = await getClient();
  let q = sb.from('external_properties_grouped').select('*');
  if (c.deal) q = q.eq('transaction_type', c.deal);
  if (c.city) q = q.eq('city_id', c.city);
  if (c.hood) q = q.eq('neighborhood_id', c.hood);
  if (c.budgetMax) q = q.lte('price_low', Math.round(c.budgetMax * 1.15));
  if (c.budgetMin) q = q.gte('price_low', c.budgetMin);
  if (c.beds != null) q = q.gte('bedrooms', Math.max(0, c.beds - 1));
  if (c.baths != null) q = q.gte('bathrooms', Math.max(0, c.baths - 1));

  const { data, error } = await q.order('last_seen_at', { ascending: false }).limit(limit);
  if (error) {
    // Index not migrated yet, or unreachable. The UI falls back to portal
    // deep links, which is why this stays quiet rather than throwing.
    return [];
  }
  const now = Date.now();
  return (data || []).map(r => {
    const listings = Array.isArray(r.listings) ? r.listings : [];
    const freshest = listings.reduce((a, b) =>
      (!a || new Date(b.last_checked_at) > new Date(a.last_checked_at)) ? b : a, null);
    const checkedDays = freshest
      ? Math.floor((now - new Date(freshest.last_checked_at).getTime()) / 86400000)
      : null;
    return {
      id: 'x-' + r.group_key,
      source: r.sources && r.sources.length > 1
        ? `${r.sources.length} sources`
        : (r.sources && r.sources[0]) || 'external',
      sources: r.sources || [],
      sourceCount: r.source_count || 1,
      listings,
      url: listings.length ? listings[0].url : null,
      kind: 'known_marketplace',
      en: r.title, ar: r.title,
      deal: r.transaction_type,
      type: r.property_type ? String(r.property_type).toLowerCase() : null,
      city: r.city_id, hood: r.neighborhood_id,
      price: r.price_low,
      priceHigh: r.price_high,
      beds: r.bedrooms, baths: r.bathrooms, area: r.area_sqm,
      lat: r.latitude, lng: r.longitude,
      image: r.image_url,
      checked: checkedDays,
      amen: []
    };
  });
}

// Is the index live, and how much is in it? Drives the coverage panel.
export async function indexStatus() {
  const sb = await getClient();
  const [props, sources] = await Promise.all([
    sb.from('external_properties').select('*', { count: 'exact', head: true }),
    sb.from('external_sources').select('id,name,enabled')
  ]);
  if (props.error || sources.error) return { ready: false, count: 0, sources: [] };
  return {
    ready: true,
    count: props.count || 0,
    sources: sources.data || []
  };
}

/* ──────────────── daily rentals ────────────────
   Short stays priced per night (0019_daily_rentals.sql). A daily listing is
   an ordinary properties row with deal = 'daily' that the public can see
   only once an admin approves it. Renters ask for dates through
   booking_requests; the owner's phone reaches them only when the owner
   approves, and the database refuses overlapping confirmed stays.

   Errors from the database arrive as short keys (daily_unavailable, …) in
   e.message, with any number in e.details; dailyError() words them. */

const unpackRows = rows => Promise.all((rows || []).map(readRow));

/** A date as the database stores it: YYYY-MM-DD, in local time. */
export function isoDay(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Approved daily rentals, optionally only those free for the dates asked and
// big enough for the party. [] when 0019 has not been run.
export async function searchDailyRentals({ checkIn = null, checkOut = null, guests = null, city = null, limit = 60 } = {}) {
  const sb = await getClient();
  let q = sb.rpc('search_daily_rentals', {
    p_check_in: checkIn && checkOut ? checkIn : null,
    p_check_out: checkIn && checkOut ? checkOut : null,
    p_guests: guests ? Number(guests) : null
  });
  if (city) q = q.eq('city_id', city);
  let { data, error } = await q
    .order('quality_score', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error && noScoreYet(error)) {
    let again = sb.rpc('search_daily_rentals', {
      p_check_in: checkIn && checkOut ? checkIn : null,
      p_check_out: checkIn && checkOut ? checkOut : null,
      p_guests: guests ? Number(guests) : null
    });
    if (city) again = again.eq('city_id', city);
    ({ data, error } = await again.order('created_at', { ascending: false }).limit(limit));
  }
  if (error) {
    if (/search_daily_rentals|PGRST202|42883/.test(`${error.code} ${error.message}`)) return [];
    throw error;
  }
  return unpackRows(data);
}

// Nights a calendar greys out, between two dates, as a Set of 'YYYY-MM-DD'.
export async function dailyUnavailable(propertyId, from, to) {
  const sb = await getClient();
  const { data, error } = await sb.rpc('daily_unavailable_days', { p_property: propertyId, p_from: from, p_to: to });
  if (error) throw error;
  return new Set((data || []).map(String));
}

export async function requestBooking({ propertyId, checkIn, checkOut, guests, message, name }) {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('daily_sign_in');
  // owner_id and the prices are filled in by the database from the listing.
  const { data, error } = await sb
    .from('booking_requests')
    .insert({
      property_id: propertyId,
      renter_id: user.id,
      renter_name: (name || '').trim() || (user.user_metadata && user.user_metadata.full_name) || '',
      check_in: checkIn,
      check_out: checkOut,
      guests: Number(guests) || 1,
      message: (message || '').trim() || null
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

const BOOKING_COLUMNS = 'id,property_id,owner_id,renter_id,renter_name,check_in,check_out,nights,guests,message,'
  + 'nightly_price,total_price,status,owner_phone,response_note,closed_reason,cancelled_by,responded_at,created_at';

// The renter's own requests, newest first. The listing comes along while it
// is still visible to them.
export async function myBookingRequests() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb
    .from('booking_requests')
    .select(`${BOOKING_COLUMNS},properties(id,title_en,title_ar,city_id,neighborhood_id,payload_gz)`)
    .eq('renter_id', user.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return Promise.all((data || []).map(async r => ({
    ...r,
    properties: r.properties ? { ...r.properties, payload: await unpackPayload(r.properties.payload_gz) } : null
  })));
}

// Requests for the owner's listings, newest first.
export async function incomingBookingRequests() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb
    .from('booking_requests')
    .select(`${BOOKING_COLUMNS},properties(id,title_en,title_ar)`)
    .eq('owner_id', user.id)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return data || [];
}

// approve (with the phone to share) | reject | confirm | cancel
export async function respondBooking(id, action, { phone = null, note = null } = {}) {
  const sb = await getClient();
  const { data, error } = await sb.rpc('booking_respond', {
    p_request: id, p_action: action, p_phone: phone, p_note: note
  });
  if (error) throw error;
  return data;
}

// The number an owner last shared, or the one on their profile, to prefill
// the approval box.
export async function lastSharedPhone() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return '';
  const [shared, profile] = await Promise.all([
    sb.from('booking_requests').select('owner_phone').eq('owner_id', user.id)
      .not('owner_phone', 'is', null).order('responded_at', { ascending: false }).limit(1),
    sb.from('profiles').select('phone').eq('id', user.id).maybeSingle()
  ]);
  return (shared.data && shared.data[0] && shared.data[0].owner_phone)
    || (profile.data && profile.data.phone) || user.phone || '';
}

export async function listBlockedDays(propertyId) {
  const sb = await getClient();
  const { data, error } = await sb.from('daily_blocked_days').select('day').eq('property_id', propertyId);
  if (error) throw error;
  return new Set((data || []).map(r => String(r.day)));
}

export async function setDayBlocked(propertyId, day, blocked) {
  const sb = await getClient();
  const { error } = blocked
    ? await sb.from('daily_blocked_days').upsert({ property_id: propertyId, day }, { onConflict: 'property_id,day', ignoreDuplicates: true })
    : await sb.from('daily_blocked_days').delete().eq('property_id', propertyId).eq('day', day);
  if (error) throw error;
}

/* ──────────────── notifications ──────────────── */

export async function listNotifications() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb
    .from('notifications')
    .select('id,kind,property_id,booking_id,data,read_at,created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return [];
  return data || [];
}

export async function markNotificationsRead() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  await sb.from('notifications').update({ read_at: new Date().toISOString() })
    .eq('user_id', user.id).is('read_at', null);
}

// Calls onChange whenever this account gets a notification or one of its
// booking requests changes. Returns the unsubscribe.
export async function watchAccount(userId, onChange) {
  const sb = await getClient();
  const channel = sb.channel(`account:${userId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'booking_requests', filter: `owner_id=eq.${userId}` }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'booking_requests', filter: `renter_id=eq.${userId}` }, onChange)
    .subscribe();
  return () => { sb.removeChannel(channel); };
}

/* ──────────────── places (0023_locations.sql) ──────────────── */

// What an admin has changed in the bundled place list: the rows marked
// edited. Null when 0023 has not been run (no such columns), which tells
// the caller the database only knows the original, hand-checked places.
export async function editedPlaces() {
  const sb = await getClient();
  const pick = 'id,name_en,name_ar,lat,lng,aliases,active';
  const [g, c, n] = await Promise.all([
    sb.from('governorates').select(pick).eq('edited', true).limit(500),
    sb.from('cities').select(`${pick},governorate_id`).eq('edited', true).limit(3000),
    sb.from('neighborhoods').select(`${pick},city_id`).eq('edited', true).limit(3000)
  ]);
  if (g.error || c.error || n.error) return null;
  return { governorates: g.data || [], cities: c.data || [], neighborhoods: n.data || [] };
}

/* ──────────────── services (0024_services.sql) ────────────────
   service_requests has no policies at all: a request is only ever read or
   written through the functions below, which check who is asking. Photos go
   to a private bucket, each person into their own folder. */

export async function listServiceCategories() {
  const sb = await getClient();
  const { data, error } = await sb
    .from('service_categories')
    .select('id,name_en,name_ar,examples_en,examples_ar,icon,sort,custom')
    .order('sort')
    .order('name_en');
  if (error) throw error;
  return data || [];
}

export const SERVICE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const SERVICE_PHOTO_BYTES = 8 * 1024 * 1024;

/**
 * Uploads a request's photos and returns their paths. Each is named after
 * the submission's token and its place in the list, so sending the same
 * submission again (after a dropped connection) finds the files already
 * there instead of making new ones. `onProgress(i, n)` is called before
 * each upload.
 */
export async function uploadServicePhotos(files, token, onProgress) {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('sign_in');
  const list = Array.from(files || []);
  if (list.length > 6) throw new Error('photo_count');
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const original = list[i];
    if (!SERVICE_PHOTO_TYPES.includes(original.type)) throw new Error('photo_type');
    if (onProgress) onProgress(i + 1, list.length);
    // HEIC can't be redrawn in most browsers; it goes as it is.
    const file = /heic|heif/.test(original.type) ? original : await downscaleImage(original);
    if (file.size > SERVICE_PHOTO_BYTES) throw new Error('photo_size');
    const path = `${user.id}/${token}-${i}.${extensionFor(file)}`;
    const { error } = await sb.storage.from('service-photos')
      .upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type });
    // Already there: this is the same submission sent again.
    if (error && !/exists|duplicate/i.test(error.message || '') && String(error.statusCode) !== '409') throw error;
    out.push(path);
  }
  return out;
}

// { id, ref, status, created_at, duplicate }. A retry with the same
// client_token returns the first request, with duplicate: true.
export async function createServiceRequest(fields) {
  const sb = await getClient();
  const { data, error } = await sb.rpc('create_service_request', { p: fields });
  if (error) throw error;
  return data;
}

// The signed-in person's requests, newest first, each with the updates
// meant for them (never the team's internal notes).
export async function myServiceRequests() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb.rpc('my_service_requests');
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

// Allowed until work begins (pending, under review or accepted).
export async function cancelServiceRequest(id, reason) {
  const sb = await getClient();
  const { data, error } = await sb.rpc('cancel_service_request', { p_id: id, p_reason: reason || null });
  if (error) throw error;
  return data;
}

// Links to the person's own request photos, good for an hour: { path: url }.
export async function servicePhotoUrls(paths) {
  if (!paths || !paths.length) return {};
  const sb = await getClient();
  const { data, error } = await sb.storage.from('service-photos').createSignedUrls(paths, 3600);
  if (error) return {};
  const out = {};
  for (const r of data || []) if (r && r.signedUrl && r.path) out[r.path] = r.signedUrl;
  return out;
}

// The account's name, number and email, to fill in a form's contact fields.
export async function myContact() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data } = await sb.from('profiles').select('full_name,phone').eq('id', user.id).maybeSingle();
  return {
    name: (data && data.full_name) || (user.user_metadata && user.user_metadata.full_name) || '',
    phone: (data && data.phone) || (user.phone ? `+${String(user.phone).replace(/^\+/, '')}` : ''),
    email: user.email || ''
  };
}

export async function listInquiries() {
  const sb = await getClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return [];
  const { data, error } = await sb
    .from('inquiries')
    .select('*, properties(title_en)')
    .eq('owner_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return data || [];
}
