export const AD_CONSENT_FEATURE = "landingAdConsent";
export const AD_CONSENT_COOKIE = "openwork_ad_consent";
export const CONSENT_REGION_COOKIE = "openwork_consent_region";
export const NO_CONSENT_NEEDED_REGION = "default";
export const AD_CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 182;
export const LINKEDIN_PARTNER_ID = "10519420";
export const POSTHOG_STORED_PERSISTENCE = "localStorage+cookie";
export const POSTHOG_MEMORY_PERSISTENCE = "memory";

export type AdConsentChoice = "accepted" | "rejected";

export type AdConsentDecision = {
  loadTag: boolean;
  storeAnalytics: boolean;
  showBanner: boolean;
};

const CONSENT_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE",
  "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO",
  "GB",
  "CH",
]);

export function countryNeedsConsent(country: string | null | undefined): boolean {
  const code = country?.trim().toUpperCase();
  if (!code) return true;
  return CONSENT_COUNTRIES.has(code);
}

export function parseAdConsentChoice(value: string | null | undefined): AdConsentChoice | null {
  return value === "accepted" || value === "rejected" ? value : null;
}

export function readCookie(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

export function readAdConsentChoice(cookieHeader: string): AdConsentChoice | null {
  return parseAdConsentChoice(readCookie(cookieHeader, AD_CONSENT_COOKIE));
}

export function readNoConsentNeeded(cookieHeader: string): boolean {
  return readCookie(cookieHeader, CONSENT_REGION_COOKIE) === NO_CONSENT_NEEDED_REGION;
}

function firstPartyCookie(name: string, value: string, secure: boolean): string {
  const attributes = [`${name}=${value}`, "Path=/", `Max-Age=${AD_CONSENT_MAX_AGE_SECONDS}`, "SameSite=Lax"];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

export function adConsentCookie(choice: AdConsentChoice, secure: boolean): string {
  return firstPartyCookie(AD_CONSENT_COOKIE, choice, secure);
}

export function noConsentNeededCookie(secure: boolean): string {
  return firstPartyCookie(CONSENT_REGION_COOKIE, NO_CONSENT_NEEDED_REGION, secure);
}

export function adConsentDecision({ choice, needsConsent }: { choice: AdConsentChoice | null; needsConsent: boolean }): AdConsentDecision {
  if (choice === "accepted") return { loadTag: true, storeAnalytics: true, showBanner: false };
  if (choice === "rejected") return { loadTag: false, storeAnalytics: false, showBanner: false };
  return needsConsent
    ? { loadTag: false, storeAnalytics: false, showBanner: true }
    : { loadTag: true, storeAnalytics: true, showBanner: false };
}

export type StoredPosthogIdentity = {
  distinctId: string;
  deviceId: string | null;
  identified: boolean;
};

export function posthogStartsStored(cookieHeader: string): boolean {
  const choice = readCookie(cookieHeader, AD_CONSENT_COOKIE);
  return choice === "accepted" || (choice !== "rejected" && readNoConsentNeeded(cookieHeader));
}

export function posthogStorageName(projectKey: string): string {
  return `ph_${projectKey}_posthog`;
}

export function parseStoredPosthogIdentity(raw: string | null | undefined): StoredPosthogIdentity | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.startsWith("%7B") ? decodeURIComponent(raw) : raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const distinctId: unknown = Reflect.get(parsed, "distinct_id");
  if (typeof distinctId !== "string" || !distinctId) return null;
  const deviceId: unknown = Reflect.get(parsed, "$device_id");
  return {
    distinctId,
    deviceId: typeof deviceId === "string" && deviceId ? deviceId : null,
    identified: Reflect.get(parsed, "$user_state") === "identified",
  };
}

export function posthogPersistenceExpression(): string {
  const has = (name: string, value: string) => `/(?:^|;\\s*)${name}=${value}(?:;|$)/.test(document.cookie)`;
  const accepted = has(AD_CONSENT_COOKIE, "accepted");
  const rejected = has(AD_CONSENT_COOKIE, "rejected");
  const noConsentNeeded = has(CONSENT_REGION_COOKIE, NO_CONSENT_NEEDED_REGION);
  return `${accepted} || (!${rejected} && ${noConsentNeeded}) ? ${JSON.stringify(POSTHOG_STORED_PERSISTENCE)} : ${JSON.stringify(POSTHOG_MEMORY_PERSISTENCE)}`;
}

export function isPosthogStorageKey(name: string): boolean {
  return name.startsWith("ph_") || name.startsWith("__ph");
}

export function cookieNames(cookieHeader: string): string[] {
  return cookieHeader
    .split(";")
    .map(part => part.split("=")[0].trim())
    .filter(Boolean);
}

export function expiredCookies(name: string, hostname: string): string[] {
  const labels = hostname.split(".");
  const domains = labels.length > 1 && !/^[\d.]+$/.test(hostname)
    ? labels.slice(0, -1).map((_, index) => labels.slice(index).join("."))
    : [];
  return [
    `${name}=; Path=/; Max-Age=0`,
    ...domains.map(domain => `${name}=; Path=/; Domain=.${domain}; Max-Age=0`),
  ];
}

export function linkedInInsightSnippet(partnerId: string): string {
  const id = JSON.stringify(partnerId);
  return [
    `window._linkedin_partner_id = ${id};`,
    "window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];",
    "window._linkedin_data_partner_ids.push(window._linkedin_partner_id);",
    "(function(l){if(!l){window.lintrk=function(a,b){window.lintrk.q.push([a,b])};window.lintrk.q=[]}var s=document.getElementsByTagName(\"script\")[0];var b=document.createElement(\"script\");b.type=\"text/javascript\";b.async=true;b.src=\"https://snap.licdn.com/li.lms-analytics/insight.min.js\";s.parentNode.insertBefore(b,s);})(window.lintrk);",
  ].join("\n");
}
