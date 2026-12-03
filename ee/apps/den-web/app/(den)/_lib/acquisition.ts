export type WebAcquisition = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  landing_page?: string;
  landing_referrer_host?: string;
  landing_visitor_id?: string;
};

const STORAGE_KEY = "openwork:web:acquisition";
const HOST_PATTERN = /^[a-z0-9.-]+$/i;
const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function sanitizeToken(value: unknown, maxLength = 120): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLength);
}

function sanitizePath(value: unknown): string | undefined {
  const cleaned = sanitizeToken(value, 200);
  if (!cleaned || !cleaned.startsWith("/")) return undefined;
  const pathOnly = cleaned.split(/[?#]/)[0] ?? "";
  return pathOnly.startsWith("/") ? pathOnly : undefined;
}

function sanitizeHost(value: unknown): string | undefined {
  const cleaned = sanitizeToken(value, 120)?.toLowerCase();
  if (!cleaned || !HOST_PATTERN.test(cleaned) || !cleaned.includes(".")) return undefined;
  return cleaned;
}

function sanitizeVisitorId(value: unknown): string | undefined {
  return typeof value === "string" && VISITOR_ID_PATTERN.test(value) ? value : undefined;
}

function readField(input: object, key: string): unknown {
  return key in input ? Reflect.get(input, key) : undefined;
}

export function sanitizeAcquisition(input: unknown): WebAcquisition {
  if (!input || typeof input !== "object") return {};
  const out: WebAcquisition = {};
  const utm_source = sanitizeToken(readField(input, "utm_source"));
  const utm_medium = sanitizeToken(readField(input, "utm_medium"));
  const utm_campaign = sanitizeToken(readField(input, "utm_campaign"));
  const utm_content = sanitizeToken(readField(input, "utm_content"));
  const landing_page = sanitizePath(readField(input, "landing_page"));
  const landing_referrer_host = sanitizeHost(readField(input, "landing_referrer_host"));
  const landing_visitor_id = sanitizeVisitorId(readField(input, "landing_visitor_id"));

  if (utm_source) out.utm_source = utm_source;
  if (utm_medium) out.utm_medium = utm_medium;
  if (utm_campaign) out.utm_campaign = utm_campaign;
  if (utm_content) out.utm_content = utm_content;
  if (landing_page) out.landing_page = landing_page;
  if (landing_referrer_host) out.landing_referrer_host = landing_referrer_host;
  if (landing_visitor_id) out.landing_visitor_id = landing_visitor_id;
  return out;
}

export function parseAcquisitionFromSearch(search: string): WebAcquisition {
  const params = new URLSearchParams(search);
  return sanitizeAcquisition({
    utm_source: params.get("utm_source"),
    utm_medium: params.get("utm_medium"),
    utm_campaign: params.get("utm_campaign"),
    utm_content: params.get("utm_content"),
    landing_page: params.get("ow_lp"),
    landing_referrer_host: params.get("ow_ref"),
    landing_visitor_id: params.get("ow_vid"),
  });
}

export function captureWebAcquisition(): WebAcquisition {
  if (typeof window === "undefined") return {};
  try {
    const incoming = parseAcquisitionFromSearch(window.location.search);
    const existing = readWebAcquisition();
    const hasIncoming = Object.keys(incoming).length > 0;
    const merged = hasIncoming ? { ...existing, ...incoming } : existing;
    if (Object.keys(merged).length > 0) {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    }
    return merged;
  } catch {
    return {};
  }
}

export function readWebAcquisition(): WebAcquisition {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return sanitizeAcquisition(JSON.parse(raw));
  } catch {
    return {};
  }
}
