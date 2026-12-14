import { DESKTOP_POLICY_ENFORCEMENT_ENABLED } from "@openwork/types/den/desktop-policies";
import { isHostedDenHost, type DenBootstrapConfig } from "./den";
import type { DesktopDistributionInfo } from "./desktop";
import { normalizeOrganizationServerInput } from "./organization-server-input";

type ActivationBootstrap = Pick<DenBootstrapConfig, "requireActivation" | "enterpriseActivation">;

export function resolvePrefilledEnterpriseServer(bootstrap: Pick<DenBootstrapConfig, "source" | "baseUrl">): string | null {
  if (bootstrap.source !== "file") return null;
  const origin = normalizeOrganizationServerInput(bootstrap.baseUrl);
  if (!origin) return null;
  if (isHostedDenHost(new URL(origin).hostname)) return null;
  return origin;
}

function activationRequirement(distribution: DesktopDistributionInfo, bootstrap: ActivationBootstrap) {
  return distribution.flavor === "enterprise"
    ? distribution.requireActivation
    : (typeof bootstrap.requireActivation === "boolean"
        ? bootstrap.requireActivation
        : distribution.requireActivation);
}

function enterpriseActivationComplete(activation: ActivationBootstrap["enterpriseActivation"]): boolean {
  if (
    !activation
    || typeof activation !== "object"
    || typeof activation.activatedAt !== "string"
    || !activation.activatedAt.trim()
    || typeof activation.denBaseUrl !== "string"
  ) return false;

  try {
    const { protocol } = new URL(activation.denBaseUrl.trim());
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function enterpriseActivationRequired(
  distribution: DesktopDistributionInfo,
  bootstrap: ActivationBootstrap,
) {
  return activationRequirement(distribution, bootstrap)
    && !enterpriseActivationComplete(bootstrap.enterpriseActivation);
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

export type DenActivationErrorCode = "activation_declined" | "activation_invalid" | "activation_unavailable" | "desktop_confirmation_required";

export class DenActivationError extends Error {
  constructor(readonly code: DenActivationErrorCode, message: string) {
    super(code === "activation_declined" ? "Linking was cancelled." : message);
  }
}

function isActivationErrorCode(code: unknown): code is DenActivationErrorCode {
  return code === "activation_declined" || code === "activation_invalid" || code === "activation_unavailable";
}

export function readBootstrapActivationError(error: unknown): DenActivationError | undefined {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error && isActivationErrorCode(error.code)) return new DenActivationError(error.code, error.message);
  const message = error.message.replace(/^Error invoking remote method 'openwork:desktop:invoke': Error: /, "");
  const marker = /^(activation_declined|activation_invalid|activation_unavailable): (.+)$/.exec(message);
  if (marker && isActivationErrorCode(marker[1])) return new DenActivationError(marker[1], marker[2]);
}
