import { readLandingAttribution } from "./attribution";

type PosthogClient = {
  capture?: (event: string, properties?: Record<string, unknown>) => void;
  get_distinct_id?: () => unknown;
};

declare global {
  interface Window {
    posthog?: PosthogClient;
  }
}

export const POSTHOG_PROJECT_KEY = "phc_4YnPTlDVYPjgwKvLuNxhbHjV5kadgvd7XLzVHWnCXAI";

export function capturePosthogEvent(event: string, properties?: Record<string, unknown>): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const attribution = readLandingAttribution();
    const payload = { ...attribution, ...(properties ?? {}) };
    window.posthog?.capture?.(event, payload);
  } catch {
  }
}

export function readPosthogDistinctId(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  try {
    const distinctId = window.posthog?.get_distinct_id?.();
    return typeof distinctId === "string" ? distinctId : undefined;
  } catch {
    return undefined;
  }
}
