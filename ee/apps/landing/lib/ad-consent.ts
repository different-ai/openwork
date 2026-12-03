export const AD_CONSENT_FEATURE = "landingAdConsent";
export const AD_CONSENT_COOKIE = "openwork_ad_consent";
export const AD_CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 182;
export const LINKEDIN_PARTNER_ID = "10519420";

export type AdConsentChoice = "accepted" | "rejected";

export type AdConsentDecision = {
  loadTag: boolean;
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

export function readAdConsentChoice(cookieHeader: string): AdConsentChoice | null {
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== AD_CONSENT_COOKIE) continue;
    return parseAdConsentChoice(part.slice(separator + 1).trim());
  }
  return null;
}

export function adConsentCookie(choice: AdConsentChoice, secure: boolean): string {
  const attributes = [`${AD_CONSENT_COOKIE}=${choice}`, "Path=/", `Max-Age=${AD_CONSENT_MAX_AGE_SECONDS}`, "SameSite=Lax"];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

export function adConsentDecision({ choice, needsConsent }: { choice: AdConsentChoice | null; needsConsent: boolean }): AdConsentDecision {
  if (choice === "accepted") return { loadTag: true, showBanner: false };
  if (choice === "rejected") return { loadTag: false, showBanner: false };
  return needsConsent ? { loadTag: false, showBanner: true } : { loadTag: true, showBanner: false };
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
