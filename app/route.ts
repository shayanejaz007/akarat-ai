import { shellResponse } from "@/lib/shell-route";

// The bare address opens in Arabic, the app's default (a returning reader's
// stored choice still wins once the app starts). Its canonical is /ar, so the
// two are one page to a search engine.
export const revalidate = 300;

export function GET() {
  return shellResponse("ar", "/ar");
}
