import { shellResponse } from "@/lib/shell-route";

// /en and /ar: the marketplace, server-rendered in that language. Any other
// single segment is a 404 (dynamicParams = false), as it was before.
export const revalidate = 300;
export const dynamicParams = false;

export function generateStaticParams() {
  return [{ lang: "en" }, { lang: "ar" }];
}

export async function GET(_req: Request, { params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  return shellResponse(lang === "en" ? "en" : "ar", `/${lang === "en" ? "en" : "ar"}`);
}
