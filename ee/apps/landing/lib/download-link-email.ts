import { sanitizeAttribution } from "./attribution";

const FEATURE_KEY = "landingDownloadLinkEmail";
const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const CAMPAIGN_VALUE = /^[\w.~ +-]+$/;

export type DownloadLinkCampaign = Partial<Record<(typeof CAMPAIGN_KEYS)[number], string>>;

export function denApiUrl() {
  return (process.env.DEN_API_URL?.trim() || "https://api.openworklabs.com").replace(/\/+$/, "");
}

export async function downloadLinkEmailEnabled(): Promise<boolean> {
  try {
    const response = await fetch(`${denApiUrl()}/v1/features`, { next: { revalidate: 60 } });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("features" in body)) return false;
    const features: unknown = body.features;
    return Boolean(features && typeof features === "object" && FEATURE_KEY in features && Reflect.get(features, FEATURE_KEY) === true);
  } catch {
    return false;
  }
}

export function downloadLinkCampaign(attribution: unknown): DownloadLinkCampaign | undefined {
  const clean = sanitizeAttribution(attribution);
  const campaign: DownloadLinkCampaign = {};
  for (const key of CAMPAIGN_KEYS) {
    const value = clean[key];
    if (value && CAMPAIGN_VALUE.test(value)) campaign[key] = value;
  }
  return Object.keys(campaign).length > 0 ? campaign : undefined;
}

export function isPhoneUserAgent(userAgent: string) {
  return /android|iphone|ipad|ipod|mobile/i.test(userAgent);
}
