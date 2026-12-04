import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // Nothing here is secret — RLS is what protects data — but there is
        // no reason to spend crawl budget on endpoints that return JSON.
        // The admin panel is behind a password and its data behind the API;
        // there is still nothing in it for a search engine.
        disallow: ["/api/", "/admin"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
