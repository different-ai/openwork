import { sanitizeAttribution } from "./attribution";
import { denApiUrl, landingFeatureEnabled } from "./landing-features";

const FEATURE_KEY = "landingDownloadLinkEmail";
const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const CAMPAIGN_VALUE = /^[\w.~ +-]+$/;

export type DownloadLinkCampaign = Partial<Record<(typeof CAMPAIGN_KEYS)[number], string>>;

export { denApiUrl };

export function downloadLinkEmailEnabled(): Promise<boolean> {
  return landingFeatureEnabled(FEATURE_KEY);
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
