import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createDenClient, readDenSettings } from "@/app/lib/den";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { toast } from "@/components/ui/sonner";
import { useDesktopConfig } from "./desktop-config-provider";
import { refreshProviderListQueries } from "@/react-app/infra/provider-list-query";
import { getVerifiedDenIdentity, useDenAuth } from "@/react-app/kernel/den-auth-context";
import { saveDeviceDefaultModel, useDeviceDefaultModel } from "@/react-app/kernel/model-config";
import { useWorkspaceModelProfile } from "@/react-app/kernel/use-workspace-model-default";
import { personalChoice } from "@/react-app/kernel/chat-defaults";
import type { ModelSettings, PersonalOption } from "@/react-app/kernel/chat-model-context";
import { markExplicitModelChoice } from "@/react-app/kernel/model-routing";
import { modelTitle } from "@/react-app/kernel/model-display";

export function useChatModelSettingsValue({ providers, start, allowLocal }: Pick<ModelSettings, "providers" | "start"> & { allowLocal?: boolean }) {
  const profile = useWorkspaceModelProfile();
  const auth = useDenAuth();
  const identity = auth.verifiedIdentity;
  const { config, refreshFresh } = useDesktopConfig();
  const queryClient = useQueryClient();
  const device = useDeviceDefaultModel(profile);
  const localOnly = Boolean(allowLocal) && isDesktopRuntime() && auth.status === "signed_out" && profile === "local";
  const settings = config.chatModelDefaults;
  const enabled = localOnly || Boolean(settings && auth.isSignedIn && identity && profile);
  const locked = Boolean(start?.locked || settings?.locked);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const save = useCallback(async (option: PersonalOption | null) => {
    if (!enabled || locked || saving.current || option?.problem || option?.disabled || option?.gatewayAuthorization) return false;
    const model = option && !localOnly ? personalChoice(option) : null;
    const onDevice = option && !model;
    const current = () => {
      const verified = getVerifiedDenIdentity();
      return localOnly ? !verified && !readDenSettings().authToken : !!verified &&
        identity?.principalId === verified.principalId && identity.organizationId === verified.organizationId;
    };
    if (!current() || (onDevice && !isDesktopRuntime())) return false;
    saving.current = true;
    setPending(true);
    let saved = false;
    try {
      if (onDevice) {
        if (!saveDeviceDefaultModel(profile, option)) throw new Error("storage");
      } else {
        if (identity && !localOnly) {
          const den = readDenSettings();
          if (!den.authToken || den.activeOrgId !== identity.organizationId) return false;
          const client = createDenClient({ baseUrl: den.baseUrl, apiBaseUrl: den.apiBaseUrl, token: den.authToken });
          await client.setPersonalChatModel(identity.organizationId, model);
          saved = true;
          if (!current()) return false;
        }
        if (device && !saveDeviceDefaultModel(profile, null)) throw new Error("storage");
        if (!localOnly) {
          const [updated] = await Promise.all([refreshFresh(), refreshProviderListQueries(queryClient),
            queryClient.invalidateQueries({ queryKey: ["den", "cloud-chat-composer"] })]);
          const personal = updated.chatModelDefaults?.personal;
          if (!updated.chatModelDefaults || personal?.providerId !== model?.providerId || personal?.modelId !== model?.modelId) {
            throw new Error("Could not verify the saved default.");
          }
        }
      }
      if (!current()) return false;
      markExplicitModelChoice();
      toast.success(option ? `${modelTitle(option)} is your default for new chats${onDevice ? " on this device" : ""}.` : "Your default model was cleared.");
      return true;
    } catch {
      if (current()) {
        toast.error(saved ? "Default saved. Refresh to see it here." : "Couldn’t save your default model. Refresh and try again.");
        if (!localOnly) void refreshFresh().catch(() => undefined);
      }
      return false;
    } finally {
      saving.current = false;
      setPending(false);
    }
  }, [enabled, locked, identity, localOnly, device, profile, queryClient, refreshFresh]);
  return useMemo<ModelSettings>(() => ({
    providers, start, locked, pending, localOnly, save: enabled ? save : undefined,
    personal: device?.model ?? (settings?.personal ? { providerID: settings.personal.providerId, modelID: settings.personal.modelId } : null),
  }), [providers, start, locked, pending, localOnly, enabled, save, device, settings]);
}
