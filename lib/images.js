// Listing photos, resized on the server.
//
// A photo in this project's Supabase storage can be fetched at the width it
// is shown (Supabase image transformations: /render/image/ instead of
// /object/), as WebP where the browser takes it. A card then downloads tens
// of kilobytes rather than the camera's megabytes. Any other address is left
// as it is. The page (sizedImg in Akarat.dc.html) and the apps
// (ListingImage.sized) follow the same rule.

const SB_OBJECT = /^(https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/)object\/public\/([^?#]+)$/;

/** `url` resized to `width` pixels across, or `url` unchanged. */
export function sizedImg(url, width) {
  const m = typeof url === 'string' && width ? url.match(SB_OBJECT) : null;
  return m ? `${m[1]}render/image/public/${m[2]}?width=${Math.min(width, 2500)}&quality=75` : (url || '');
}
