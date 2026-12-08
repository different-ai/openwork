import { DESKTOP_POLICY_ENFORCEMENT_ENABLED } from "@openwork/types/den/desktop-policies";
import { denOriginComparisonKey, HOSTED_DEFAULT_DEN_BASE_URL, type DenBootstrapConfig } from "./den";
import type { DesktopDistributionInfo } from "./desktop";
import { normalizeOrganizationServerInput } from "./organization-server-input";

type ActivationBootstrap = Pick<DenBootstrapConfig, "requireActivation" | "enterpriseActivation">;

export function resolvePrefilledEnterpriseServer(bootstrap: Pick<DenBootstrapConfig, "source" | "baseUrl">): string | null {
  if (bootstrap.source !== "file") return null;
  const origin = normalizeOrganizationServerInput(bootstrap.baseUrl);
  if (!origin) return null;
  const key = denOriginComparisonKey(origin);
  if (key === denOriginComparisonKey(HOSTED_DEFAULT_DEN_BASE_URL)
    || key === denOriginComparisonKey("https://api.openworklabs.com")) return null;
  return origin;
}

function activationRequirement(distribution: DesktopDistributionInfo, bootstrap: ActivationBootstrap) {
  return distribution.flavor === "enterprise"
    ? distribution.requireActivation
    : (typeof bootstrap.requireActivation === "boolean"
        ? bootstrap.requireActivation
        : distribution.requireActivation);
}

export function enterpriseActivationRequired(
  distribution: DesktopDistributionInfo,
  bootstrap: ActivationBootstrap,
) {
  return activationRequirement(distribution, bootstrap)
    && !(
      bootstrap.enterpriseActivation?.activatedAt
      && bootstrap.enterpriseActivation?.denBaseUrl
    );
}

export function outboundEgressAllowed(
  distribution: DesktopDistributionInfo,
  bootstrap: ActivationBootstrap,
  options: { desktopConfigLoading?: boolean } = {},
) {
  if (!activationRequirement(distribution, bootstrap)) return true;
  return !enterpriseActivationRequired(distribution, bootstrap)
    && (!DESKTOP_POLICY_ENFORCEMENT_ENABLED || options.desktopConfigLoading !== true);
}

export function externalTelemetryAllowed(distribution: Pick<DesktopDistributionInfo, "flavor">): boolean {
  return distribution.flavor !== "enterprise";
}
