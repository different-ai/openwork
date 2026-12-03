import { buildResponseHeaders, jsonResponse, rateLimitFormRequest, validateAntiSpamFields, validateTrustedOrigin, verifyFormBotProtection } from "../_lib/security";
import { denApiUrl } from "../../../lib/den-features";
import { downloadLinkCampaign } from "../../../lib/download-link-email";

type DownloadLinkPayload = {
  email: string;
  website?: string;
  startedAt?: number | string;
  attribution?: unknown;
};

function readPayload(raw: string): DownloadLinkPayload | null {
  const body: unknown = JSON.parse(raw);
  if (!body || typeof body !== "object") return null;
  const email: unknown = Reflect.get(body, "email");
  const website: unknown = Reflect.get(body, "website");
  const startedAt: unknown = Reflect.get(body, "startedAt");
  return {
    email: typeof email === "string" ? email.trim() : "",
    website: typeof website === "string" ? website : undefined,
    startedAt: typeof startedAt === "number" || typeof startedAt === "string" ? startedAt : undefined,
    attribution: Reflect.get(body, "attribution"),
  };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SEND_FAILED = "The link could not be emailed. Try again in a moment.";

export async function POST(request: Request) {
  const originCheck = validateTrustedOrigin(request);
  if (!originCheck.ok) {
    return jsonResponse(request, { error: originCheck.error }, originCheck.status);
  }

  const rateLimit = rateLimitFormRequest(request, "download-link");
  if (!rateLimit.ok) {
    return new Response(JSON.stringify({ error: "Too many requests. Try again in a minute." }), {
      status: 429,
      headers: { ...buildResponseHeaders(request), "X-Retry-After": String(rateLimit.retryAfterSeconds) },
    });
  }

  const botProtection = await verifyFormBotProtection();
  if (!botProtection.ok) {
    return jsonResponse(request, { error: "This form only accepts browser submissions. Download OpenWork at https://openworklabs.com/download." }, botProtection.status);
  }

  let payload: DownloadLinkPayload;
  try {
    const raw = await request.text();
    if (raw.length > 3000) {
      return jsonResponse(request, { error: "Request payload is too large." }, 413);
    }
    const parsed = readPayload(raw);
    if (!parsed) {
      return jsonResponse(request, { error: "Invalid request payload." }, 400);
    }
    payload = parsed;
  } catch {
    return jsonResponse(request, { error: "Invalid request payload." }, 400);
  }

  const antiSpam = validateAntiSpamFields(payload);
  if (!antiSpam.ok) {
    return jsonResponse(request, { error: antiSpam.error }, antiSpam.status);
  }

  const email = payload.email;
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return jsonResponse(request, { error: "Enter a valid email address." }, 400);
  }

  const campaign = downloadLinkCampaign(payload.attribution);
  let response: Response;
  try {
    response = await fetch(`${denApiUrl()}/v1/download-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(campaign ? { email, campaign } : { email }),
      cache: "no-store",
    });
  } catch {
    return jsonResponse(request, { error: SEND_FAILED }, 502);
  }

  if (response.ok) {
    return jsonResponse(request, { ok: true });
  }
  if (response.status === 429) {
    return jsonResponse(request, { error: "That address was sent the link several times already. Check your inbox, or try again tomorrow." }, 429);
  }
  if (response.status === 400) {
    return jsonResponse(request, { error: "Enter a valid email address." }, 400);
  }
  if (response.status === 404) {
    return jsonResponse(request, { error: "Emailing the link is not available right now. Open openworklabs.com/download on your computer." }, 404);
  }
  return jsonResponse(request, { error: SEND_FAILED }, 502);
}
