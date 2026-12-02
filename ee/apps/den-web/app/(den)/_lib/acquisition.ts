export type WebAcquisition = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  landing_page?: string;
  landing_referrer_host?: string;
};

const STORAGE_KEY = "openwork:web:acquisition";
const HOST_PATTERN = /^[a-z0-9.-]+$/i;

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

  if (utm_source) out.utm_source = utm_source;
  if (utm_medium) out.utm_medium = utm_medium;
  if (utm_campaign) out.utm_campaign = utm_campaign;
  if (utm_content) out.utm_content = utm_content;
  if (landing_page) out.landing_page = landing_page;
  if (landing_referrer_host) out.landing_referrer_host = landing_referrer_host;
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
