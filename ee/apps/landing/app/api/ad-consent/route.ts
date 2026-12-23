import { countryNeedsConsent } from "../../../lib/ad-consent";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  return Response.json(
    { needsConsent: countryNeedsConsent(request.headers.get("x-vercel-ip-country")) },
    { headers: NO_STORE },
  );
}
