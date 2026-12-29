import { useSyncExternalStore } from "react";
import { HOSTED_DEFAULT_DEN_BASE_URL, isHostedDenHost, readDenBootstrapConfig, readDenSettings, resolveDenBaseUrls } from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { readDesktopDistributionInfo } from "@/app/lib/desktop";
import { t } from "@/i18n";


export function formatControlPlaneHost(value: string) {
  const baseUrl = resolveDenBaseUrls(value).baseUrl;
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function resolveControlPlaneDisplay({ baseUrl, brandAppName, distributionFlavor }: {
  baseUrl?: string | null;
  brandAppName?: string | null;
  distributionFlavor: ReturnType<typeof readDesktopDistributionInfo>["flavor"];
}) {
  const origin = resolveDenBaseUrls(baseUrl?.trim() || HOSTED_DEFAULT_DEN_BASE_URL).baseUrl;
  const isHosted = isHostedDenHost(new URL(origin).hostname);
  const host = formatControlPlaneHost(origin);
  const brand = brandAppName?.trim();
  const enterprise = distributionFlavor === "enterprise";
  const serviceName = isHosted ? "OpenWork Cloud"
    : brand && brand !== "OpenWork" ? brand
    : enterprise ? "OpenWork Enterprise" : host;
  const deploymentLabel = isHosted ? t("app.hosted") : enterprise ? "Enterprise" : "Self-hosted";
  return { origin, host, isHosted, serviceName, deploymentLabel };
}

function subscribe(listener: () => void) {
  window.addEventListener(denSettingsChangedEvent, listener);
  return () => window.removeEventListener(denSettingsChangedEvent, listener);
}

function readBaseUrl() {
  return readDenSettings().baseUrl;
}

export function useControlPlaneDisplay({ baseUrl, brandAppName }: { baseUrl?: string; brandAppName?: string | null } = {}) {
  const storedBaseUrl = useSyncExternalStore(subscribe, readBaseUrl, readBaseUrl);
  const { flavor } = readDesktopDistributionInfo();
  return resolveControlPlaneDisplay({
    baseUrl: baseUrl ?? storedBaseUrl,
    brandAppName: brandAppName ?? (flavor === "enterprise" ? null : readDenBootstrapConfig().brandAppName),
    distributionFlavor: flavor,
  });
}
