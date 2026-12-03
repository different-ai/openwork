import { AD_CONSENT_FEATURE, countryNeedsConsent } from "../../../lib/ad-consent";
import { landingFeatureEnabled } from "../../../lib/den-features";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (!(await landingFeatureEnabled(AD_CONSENT_FEATURE))) {
    return Response.json({ error: "feature_disabled" }, { status: 404, headers: NO_STORE });
  }
  return Response.json(
    { needsConsent: countryNeedsConsent(request.headers.get("x-vercel-ip-country")) },
    { headers: NO_STORE },
  );
}
