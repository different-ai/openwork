import { linkableVisitorId, readLandingAttribution } from "./attribution";

type PosthogClient = {
  capture?: (event: string, properties?: Record<string, unknown>) => void;
  get_distinct_id?: () => unknown;
  has_opted_out_capturing?: () => unknown;
  config?: { persistence?: unknown };
  set_config?: (config: { persistence: string }) => void;
  reset?: (options: { bootstrap: { distinctID: string; isIdentifiedID: boolean } }) => void;
  register?: (properties: Record<string, string>) => void;
  unregister?: (property: string) => void;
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
    return linkableVisitorId(window.posthog);
  } catch {
    return undefined;
  }
}
