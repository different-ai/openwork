export type LandingAttribution = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  initial_landing_page?: string;
  initial_referrer_host?: string;
};

const STORAGE_KEY = "openwork:landing:attribution";
const CLOUD_ORIGIN = "https://app.openworklabs.com";
const VISITOR_ID_PARAM = "ow_vid";
const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const OWN_HOSTS = new Set([
  "openworklabs.com",
  "www.openworklabs.com",
  "app.openworklabs.com",
  "openwork.software",
  "www.openwork.software",
  "openworkapp.com",
  "www.openworkapp.com",
  "openwork.studio",
  "www.openwork.studio",
  "openworkco.com",
  "www.openworkco.com",
]);

function sanitizeToken(value: unknown, maxLength = 120): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLength);
}

export function sanitizeVisitorId(value: unknown): string | undefined {
  return typeof value === "string" && VISITOR_ID_PATTERN.test(value) ? value : undefined;
}

type VisitorIdSource = {
  config?: { persistence?: unknown };
  get_distinct_id?: () => unknown;
  has_opted_out_capturing?: () => unknown;
};

export function linkableVisitorId(client: VisitorIdSource | undefined): string | undefined {
  if (!client || client.config?.persistence === "memory" || client.has_opted_out_capturing?.() === true) {
    return undefined;
  }
  return sanitizeVisitorId(client.get_distinct_id?.());
}

export function sanitizeLandingPath(value: unknown): string | undefined {
  const cleaned = sanitizeToken(value, 200);
  if (!cleaned || !cleaned.startsWith("/")) return undefined;
  const pathOnly = cleaned.split(/[?#]/)[0] ?? "";
  return pathOnly.startsWith("/") ? pathOnly : undefined;
}

export function sanitizeReferrerHost(referrer: unknown, ownHost?: string): string | undefined {
  const cleaned = sanitizeToken(referrer, 500);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!host || OWN_HOSTS.has(host) || (ownHost && host === ownHost.toLowerCase())) {
      return undefined;
    }
    return host.slice(0, 120);
  } catch {
    return undefined;
  }
}

function readField(input: object, key: string): unknown {
  return key in input ? Reflect.get(input, key) : undefined;
}

export function sanitizeAttribution(input: unknown): LandingAttribution {
  if (!input || typeof input !== "object") return {};
  const out: LandingAttribution = {};
  const utm_source = sanitizeToken(readField(input, "utm_source"));
  const utm_medium = sanitizeToken(readField(input, "utm_medium"));
  const utm_campaign = sanitizeToken(readField(input, "utm_campaign"));
  const utm_content = sanitizeToken(readField(input, "utm_content"));
  const utm_term = sanitizeToken(readField(input, "utm_term"));
  const initial_landing_page = sanitizeLandingPath(readField(input, "initial_landing_page"));
  const initial_referrer_host = sanitizeToken(readField(input, "initial_referrer_host"));

  if (utm_source) out.utm_source = utm_source;
  if (utm_medium) out.utm_medium = utm_medium;
  if (utm_campaign) out.utm_campaign = utm_campaign;
  if (utm_content) out.utm_content = utm_content;
  if (utm_term) out.utm_term = utm_term;
  if (initial_landing_page) out.initial_landing_page = initial_landing_page;
  if (initial_referrer_host) out.initial_referrer_host = initial_referrer_host;
  return out;
}

export function parseAttributionFromLocation(
  pathname: string,
  search: string,
  referrer: string,
  ownHost: string,
): LandingAttribution {
  const params = new URLSearchParams(search);
  const out: LandingAttribution = {};

  const utm_source = sanitizeToken(params.get("utm_source"));
  const utm_medium = sanitizeToken(params.get("utm_medium"));
  const utm_campaign = sanitizeToken(params.get("utm_campaign"));
  const utm_content = sanitizeToken(params.get("utm_content"));
  const utm_term = sanitizeToken(params.get("utm_term"));
  const initial_landing_page = sanitizeLandingPath(pathname);
  const initial_referrer_host = sanitizeReferrerHost(referrer, ownHost);

  if (utm_source) out.utm_source = utm_source;
  if (utm_medium) out.utm_medium = utm_medium;
  if (utm_campaign) out.utm_campaign = utm_campaign;
  if (utm_content) out.utm_content = utm_content;
  if (utm_term) out.utm_term = utm_term;
  if (initial_landing_page) out.initial_landing_page = initial_landing_page;
  if (initial_referrer_host) out.initial_referrer_host = initial_referrer_host;
  return out;
}

export function mergeAttribution(
  existing: LandingAttribution | null,
  incoming: LandingAttribution,
): LandingAttribution {
  const base = existing ? sanitizeAttribution(existing) : {};
  const next = sanitizeAttribution(incoming);
  const hasIncomingCampaign = Boolean(next.utm_source || next.utm_campaign);

  return {
    initial_landing_page: base.initial_landing_page ?? next.initial_landing_page,
    initial_referrer_host: base.initial_referrer_host ?? next.initial_referrer_host,
    utm_source: hasIncomingCampaign ? next.utm_source : (base.utm_source ?? next.utm_source),
    utm_medium: hasIncomingCampaign ? next.utm_medium : (base.utm_medium ?? next.utm_medium),
    utm_campaign: hasIncomingCampaign ? next.utm_campaign : (base.utm_campaign ?? next.utm_campaign),
    utm_content: hasIncomingCampaign ? next.utm_content : (base.utm_content ?? next.utm_content),
    utm_term: hasIncomingCampaign ? next.utm_term : (base.utm_term ?? next.utm_term),
  };
}

export function appendAttributionToCloudUrl(
  href: string,
  attribution: LandingAttribution,
  visitorId?: unknown,
): string {
  try {
    const url = new URL(href);
    if (url.origin !== CLOUD_ORIGIN) return href;

    const pairs: Array<[string, string | undefined]> = [
      ["utm_source", attribution.utm_source],
      ["utm_medium", attribution.utm_medium],
      ["utm_campaign", attribution.utm_campaign],
      ["utm_content", attribution.utm_content],
      ["ow_lp", attribution.initial_landing_page],
      ["ow_ref", attribution.initial_referrer_host],
      [VISITOR_ID_PARAM, sanitizeVisitorId(visitorId)],
    ];

    for (const [key, value] of pairs) {
      if (value && !url.searchParams.has(key)) {
        url.searchParams.set(key, value);
      }
    }

    return url.toString();
  } catch {
    return href;
  }
}

export function readLandingAttribution(): LandingAttribution {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return sanitizeAttribution(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function captureLandingAttribution(): LandingAttribution {
  if (typeof window === "undefined") return {};
  try {
    const existing = readLandingAttribution();
    const incoming = parseAttributionFromLocation(
      window.location.pathname,
      window.location.search,
      document.referrer,
      window.location.hostname,
    );
    const merged = sanitizeAttribution(mergeAttribution(existing, incoming));
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return {};
  }
}
