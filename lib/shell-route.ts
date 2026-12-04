/**
 * The handler behind /, /en and /ar. Static and regenerated every five
 * minutes (ISR): a crawler cannot drive database load, and a new listing
 * reaches the served HTML within that window.
 */
import { homeData } from "./home-data";
import { renderShell } from "./shell";
import { appLinks, type Lang } from "./site";

export async function shellResponse(lang: Lang, home: string): Promise<Response> {
  const [data, apps] = await Promise.all([homeData(), appLinks()]);
  const html = renderShell(lang, data, home, apps);
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Language": lang,
      Link: '</vendor/react.production.min.js>; rel=preload; as=script, </support.js>; rel=preload; as=script',
    },
  });
}
