import { readDenSettings } from "@/app/lib/den";
import { orgFeaturesQueryKey } from "@/react-app/infra/org-feature-query";
import { getReactQueryClient } from "@/react-app/infra/query-client";

export const LOCAL_PREFERENCES_KEY = "openwork.preferences";
export const DEFAULT_SHOW_THINKING = false;

export type LinkOpenDestination = "openwork" | "external";

export function isLinkOpenDestination(value: unknown): value is LinkOpenDestination {
  return value === "openwork" || value === "external";
}

export type FollowUpDefault = "queue" | "steer";

export function isFollowUpDefault(value: unknown): value is FollowUpDefault {
  return value === "queue" || value === "steer";
}

export const SHOW_THINKING_RESET_MARKER = "showThinkingResetToOff";

export function needsShowThinkingReset(stored: unknown): boolean {
  return Boolean(stored) && typeof stored === "object" && Reflect.get(stored as object, SHOW_THINKING_RESET_MARKER) !== true;
}

export function readShowThinkingPreference(): boolean {
  if (typeof window === "undefined") return DEFAULT_SHOW_THINKING;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFERENCES_KEY);
    if (!raw) return DEFAULT_SHOW_THINKING;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || needsShowThinkingReset(parsed)) return DEFAULT_SHOW_THINKING;
    const value = Reflect.get(parsed, "showThinking");
    return typeof value === "boolean" ? value : DEFAULT_SHOW_THINKING;
  } catch {
    return DEFAULT_SHOW_THINKING;
  }
}

export function readActivitySummaryPreference(): boolean {
  const settings = readDenSettings();
  const organizationId = settings.activeOrgId?.trim();
  const features = getReactQueryClient().getQueryData<Record<string, boolean>>(
    organizationId ? orgFeaturesQueryKey(organizationId) : ["den", "deployment-features", settings.baseUrl]);
  return features?.compactChatActivity === true;
}
