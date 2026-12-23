import type { DeviceShareOptions } from "@openwork/types/den/device-provider-share";
import { isCloudManagedProviderKey } from "../../connections/provider-auth/cloud-provider-config";
import type { ProviderCredentialHealth } from "../../connections/provider-auth/credential-health";
import type { SharedDeviceProviderArrival } from "../../connections/provider-auth/shared-provider-sync";
import { t } from "@/i18n";

export type ShareableDeviceProvider = { id: string; name: string; source?: "env" | "api" | "config" | "custom" };

export function deviceShareCandidates(
  providers: readonly ShareableDeviceProvider[],
  health: (providerId: string) => ProviderCredentialHealth,
): ShareableDeviceProvider[] {
  return providers.filter((provider) => provider.source === "api" && !isCloudManagedProviderKey(provider.id) && health(provider.id) !== "rejected");
}

export type DeviceProviderShareRow =
  | { state: "shareable" }
  | { state: "shared"; sharedAs: string };

export function deviceProviderShareRows(
  options: DeviceShareOptions | null | undefined,
  candidates: readonly ShareableDeviceProvider[],
): ReadonlyMap<string, DeviceProviderShareRow> {
  const rows = new Map<string, DeviceProviderShareRow>();
  if (!options?.canShare) return rows;
  for (const provider of options.providers) {
    if (!candidates.some((candidate) => candidate.id === provider.providerId)) continue;
    if (provider.status === "shareable") rows.set(provider.providerId, { state: "shareable" });
    else if (provider.status === "shared") rows.set(provider.providerId, { state: "shared", sharedAs: provider.sharedAs?.trim() || provider.name });
  }
  return rows;
}

export type OrganizationShareEmptyState =
  | { kind: "share"; provider: { id: string; name: string } }
  | { kind: "add" }
  | { kind: "locked"; managerName: string | null }
  | null;

export function organizationShareEmptyState(
  options: DeviceShareOptions | null | undefined,
  candidates: readonly ShareableDeviceProvider[],
): OrganizationShareEmptyState {
  if (!options) return null;
  if (!options.canShare) return options.blocker === "no_permission" ? { kind: "locked", managerName: options.managerName?.trim() || null } : null;
  const rows = deviceProviderShareRows(options, candidates);
  const first = candidates.find((candidate) => rows.get(candidate.id)?.state === "shareable");
  return first ? { kind: "share", provider: { id: first.id, name: first.name } } : { kind: "add" };
}

export function shareLockedLine(managerName: string | null, organizationName: string): string {
  return t("settings.manages_ai_providers_for", { manager_name: managerName || t("settings.your_workspace_owner"), organization_name: organizationName });
}

export function shareConsentFacts(input: { providerName: string; organizationName: string; guided?: boolean }): Array<{ label: string; value: string }> {
  return [
    { label: t("extensions.add_access_label"), value: t("settings.everyone_in_including_people_you_invite_later", { organization_name: input.organizationName }) },
    { label: t("settings.provider_source_api"), value: input.guided
      ? t("settings.a_copy_is_stored_encrypted_in_ai")
      : t("settings.leaves_this_device_and_is_stored_encrypted") },
    { label: t("settings.cost"), value: t("settings.their_usage_is_billed_to_your_account", { provider_name: input.providerName }) },
    { label: t("settings.changing_it"), value: t("settings.limit_who_uses_it_or_remove_it") },
  ];
}

export function shareFailureMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  switch (code) {
    case "already_shared": return t("settings.your_organization_already_has_this_provider");
    case "not_shareable": return t("settings.this_provider_cant_be_shared_from_this");
    case "no_device_key": return t("settings.no_api_key_for_this_provider_is");
    case "forbidden": return t("settings.only_people_who_manage_ai_gateway_can");
    case "gateway_unavailable": return t("settings.ai_gateway_is_not_set_up_for");
    case "feature_disabled": return t("settings.sharing_from_this_device_is_not_available");
    case "share_unconfirmed": return t("settings.openwork_cloud_did_not_confirm_the_share");
    case "account_mismatch": return t("settings.verify_with_the_account_already_signed_in");
    case "no_session":
    case "organization_mismatch": return t("settings.your_account_or_organization_changed_close");
    case "share_failed":
    case "den_unreachable": return t("settings.could_not_share_this_provider_nothing_was");
    default: return t("settings.could_not_confirm_this_share_check_ai");
  }
}

export function shareNeedsVerification(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "verification_required";
}

export function shareNeedsReview(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  return typeof code !== "string" || ![
    "already_shared", "not_shareable", "no_device_key", "forbidden", "gateway_unavailable",
    "feature_disabled", "no_session", "organization_mismatch", "account_mismatch",
    "share_failed", "den_unreachable", "verification_required", "invalid_provider",
  ].includes(code);
}

export type SharedProviderArrival = SharedDeviceProviderArrival;

export function shareOutcomeFacts(input: { providerName: string; organizationName: string; arrival: SharedProviderArrival }): Array<{ label: string; value: string }> {
  if (input.arrival.status === "pending") return [
    { label: t("common.shared"), value: t("settings.has_in_ai_gateway", { organization_name: input.organizationName, provider_name: input.providerName }) },
    { label: t("extensions.surface_this_device"), value: t("settings.not_listed_under_here_yet_your_key", { organization_name: input.organizationName }) },
  ];
  return [
    { label: t("settings.shared_as"), value: t("settings.listed_under_from", { name: input.arrival.name, organization_name: input.organizationName }) },
    { label: t("settings.use_their_copy"), value: t("settings.removes_your_key_from_this_device_models", { provider_name: input.providerName, organization_name: input.organizationName }) },
    { label: t("settings.keep_both"), value: t("settings.your_key_stays_on_this_device_and", { provider_name: input.providerName }) },
  ];
}

export function shareOutcomeTitle(input: { providerName: string; organizationName: string; arrival: SharedProviderArrival }): string {
  return input.arrival.status === "arrived"
    ? t("settings.is_shared_with", { provider_name: input.providerName, organization_name: input.organizationName })
    : t("settings.is_shared_but_not_on_this_device", { provider_name: input.providerName });
}
