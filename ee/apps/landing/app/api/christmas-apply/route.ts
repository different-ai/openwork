import { ForbiddenError } from "@team-plain/graphql";
import {
  SALES_EMAIL,
  buildResponseHeaders,
  formRequiresBrowserBody,
  jsonResponse,
  rateLimitFormRequest,
  validateAntiSpamFields,
  validateTrustedOrigin,
  verifyFormBotProtection,
} from "../_lib/security";
import { createPlainFormClient } from "../_lib/plain";
import { sanitizeAttribution, type LandingAttribution } from "../../../lib/attribution";
import {
  formatChristmasApplicationSummary,
  validateChristmasApplication,
  type ChristmasApplicationInput,
  type ValidatedChristmasApplication,
} from "../../../lib/christmas-rollout";

const LOOPS_CONTACTS_API_URL = "https://app.loops.so/api/v1/contacts/update";
const LOOPS_EVENTS_API_URL = "https://app.loops.so/api/v1/events/send";
const CHRISTMAS_EVENT_NAME = "christmasRolloutApplied";
const CHRISTMAS_SOURCE = "Christmas Self-Hosted Rollout";
const CHRISTMAS_GROUP = "Christmas Self-Hosted Applications";

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

function readAntiSpamInput(body: ChristmasApplicationInput) {
  return {
    website: typeof body.website === "string" ? body.website : undefined,
    startedAt:
      typeof body.startedAt === "number" || typeof body.startedAt === "string"
        ? body.startedAt
        : undefined,
  };
}

function readAttributionInput(value: unknown): LandingAttribution | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const read = (key: string) => {
    const raw: unknown = Reflect.get(value, key);
    return typeof raw === "string" ? raw : undefined;
  };
  return {
    utm_source: read("utm_source"),
    utm_medium: read("utm_medium"),
    utm_campaign: read("utm_campaign"),
    utm_content: read("utm_content"),
    utm_term: read("utm_term"),
    initial_landing_page: read("initial_landing_page"),
    initial_referrer_host: read("initial_referrer_host"),
  };
}

async function recordInPlain(
  apiKey: string,
  data: ValidatedChristmasApplication,
  summary: string,
) {
  const plain = createPlainFormClient(apiKey);
  const customerResult = await plain.upsertCustomer({
    identifier: { emailAddress: data.workEmail },
    onCreate: {
      fullName: data.fullName,
      email: { email: data.workEmail, isVerified: false },
    },
    onUpdate: {},
  });
  if (customerResult.error || !customerResult.customer?.id) {
    throw new Error("Plain customer upsert failed", { cause: customerResult.error?.code });
  }

  const threadResult = await plain.createThread({
    customerIdentifier: { customerId: customerResult.customer.id },
    title: `Christmas self-hosted application: ${data.company} (${data.companySize})`,
    components: [{ componentPlainText: { plainText: summary } }],
  });
  if (threadResult.error || !threadResult.thread?.id) {
    throw new Error("Plain thread creation failed", { cause: threadResult.error?.code });
  }
}

async function recordInLoops(
  apiKey: string,
  data: ValidatedChristmasApplication,
  summary: string,
  attribution: LandingAttribution,
  submittedAt: string,
) {
  const { firstName, lastName } = splitName(data.fullName);

  const contactResponse = await fetch(LOOPS_CONTACTS_API_URL, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: data.workEmail,
      firstName,
      lastName: lastName || undefined,
      company: data.company,
      notes: summary,
      source: CHRISTMAS_SOURCE,
      userGroup: CHRISTMAS_GROUP,
    }),
    cache: "no-store",
  });
  if (!contactResponse.ok) {
    throw new Error(`Loops contact update failed (${contactResponse.status})`);
  }

  const eventResponse = await fetch(LOOPS_EVENTS_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: data.workEmail,
      eventName: CHRISTMAS_EVENT_NAME,
      firstName,
      lastName: lastName || undefined,
      source: CHRISTMAS_SOURCE,
      userGroup: CHRISTMAS_GROUP,
      eventProperties: {
        fullName: data.fullName,
        company: data.company,
        companySize: data.companySize,
        role: data.role,
        hostingEnvironment: data.hostingEnvironment,
        christmasAccess: data.christmasAccess,
        leadershipBuyIn: data.leadershipBuyIn,
        firstWorkflow: data.firstWorkflow,
        submittedAt,
        page: "christmas",
        ...(attribution.utm_source ? { utmSource: attribution.utm_source } : {}),
        ...(attribution.utm_medium ? { utmMedium: attribution.utm_medium } : {}),
        ...(attribution.utm_campaign ? { utmCampaign: attribution.utm_campaign } : {}),
        ...(attribution.utm_content ? { utmContent: attribution.utm_content } : {}),
        ...(attribution.utm_term ? { utmTerm: attribution.utm_term } : {}),
        ...(attribution.initial_landing_page ? { landingPage: attribution.initial_landing_page } : {}),
        ...(attribution.initial_referrer_host ? { referrerHost: attribution.initial_referrer_host } : {}),
      },
    }),
    cache: "no-store",
  });
  if (!eventResponse.ok) {
    throw new Error(`Loops event send failed (${eventResponse.status})`);
  }
}

export async function POST(request: Request) {
  const originCheck = validateTrustedOrigin(request);
  if (!originCheck.ok) {
    return jsonResponse(request, { error: originCheck.error }, originCheck.status);
  }

  const rateLimit = rateLimitFormRequest(request, "christmas-apply");
  if (!rateLimit.ok) {
    return new Response(JSON.stringify({ error: "Application form is temporarily rate limited." }), {
      status: 429,
      headers: {
        ...buildResponseHeaders(request),
        "X-Retry-After": String(rateLimit.retryAfterSeconds),
      },
    });
  }

  const botProtection = await verifyFormBotProtection();
  if (!botProtection.ok) {
    return jsonResponse(
      request,
      formRequiresBrowserBody(
        `This form only accepts browser submissions. Email ${SALES_EMAIL} to apply directly.`,
        { email: SALES_EMAIL },
      ),
      botProtection.status,
    );
  }

  let body: ChristmasApplicationInput;
  try {
    const raw = await request.text();
    if (raw.length > 8000) {
      return jsonResponse(request, { error: "Request payload is too large." }, 413);
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return jsonResponse(request, { error: "Invalid request payload." }, 400);
    }
    body = {
      fullName: Reflect.get(parsed, "fullName"),
      workEmail: Reflect.get(parsed, "workEmail"),
      company: Reflect.get(parsed, "company"),
      companySize: Reflect.get(parsed, "companySize"),
      role: Reflect.get(parsed, "role"),
      hostingEnvironment: Reflect.get(parsed, "hostingEnvironment"),
      christmasAccess: Reflect.get(parsed, "christmasAccess"),
      leadershipBuyIn: Reflect.get(parsed, "leadershipBuyIn"),
      firstWorkflow: Reflect.get(parsed, "firstWorkflow"),
      website: Reflect.get(parsed, "website"),
      startedAt: Reflect.get(parsed, "startedAt"),
      attribution: Reflect.get(parsed, "attribution"),
    };
  } catch {
    return jsonResponse(request, { error: "Invalid request payload." }, 400);
  }

  const antiSpam = validateAntiSpamFields(readAntiSpamInput(body));
  if (!antiSpam.ok) {
    return jsonResponse(request, { error: antiSpam.error }, antiSpam.status);
  }

  const validated = validateChristmasApplication(body);
  if (!validated.ok) {
    return jsonResponse(request, { error: validated.error }, 400);
  }

  const plainKey = process.env.PLAIN_API_KEY?.trim() ?? "";
  const loopsKey = process.env.LOOPS_API_KEY?.trim() ?? "";
  if (!plainKey && !loopsKey) {
    return jsonResponse(
      request,
      { error: `Applications are temporarily unavailable. Please email ${SALES_EMAIL}.` },
      503,
    );
  }

  const submittedAt = new Date().toISOString();
  const attribution = sanitizeAttribution(readAttributionInput(body.attribution));
  const summary = formatChristmasApplicationSummary(validated.data, attribution, submittedAt);

  const tasks: Promise<void>[] = [];
  if (plainKey) {
    tasks.push(recordInPlain(plainKey, validated.data, summary));
  }
  if (loopsKey) {
    tasks.push(recordInLoops(loopsKey, validated.data, summary, attribution, submittedAt));
  }

  const settled = await Promise.allSettled(tasks);
  const anySucceeded = settled.some((result) => result.status === "fulfilled");
  for (const result of settled) {
    if (result.status === "rejected") {
      console.error("Christmas application delivery failed", {
        errorType: result.reason instanceof Error ? result.reason.name : "UnknownError",
        forbidden: result.reason instanceof ForbiddenError,
      });
    }
  }

  if (!anySucceeded) {
    return jsonResponse(
      request,
      { error: `We could not submit your application. Please try again or email ${SALES_EMAIL}.` },
      502,
    );
  }

  return jsonResponse(request, { ok: true });
}
