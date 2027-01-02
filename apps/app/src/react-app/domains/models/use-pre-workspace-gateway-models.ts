import { useCallback, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { createDenClient, type DenOrgUsableGatewayProvider } from "@/app/lib/den";
import { readGatewayUsageScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";
import type { ModelOption } from "@/app/types";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import { gatewayAssignmentsQueryKey } from "@/react-app/infra/provider-list-query";
import { assignedGatewayModelOptions } from "../connections/provider-auth/assigned-model-options";
import { personalDefaultOptions } from "./catalog";

const NO_MODELS: ReturnType<typeof assignedGatewayModelOptions> = [];

export function usePreWorkspaceGatewayModels(input: { enabled: boolean; sessionVersion?: number }) {
  const auth = useDenAuth();
  const scope = useSyncExternalStore(subscribeGatewayUsageScope, readGatewayUsageScope, readGatewayUsageScope);
  const identity = auth.verifiedIdentity;
  const authorized = auth.isSignedIn && Boolean(scope.token?.trim())
    && Boolean(identity?.principalId) && identity?.organizationId === scope.organizationId;
  const enabled = input.enabled && authorized;
  const query = useQuery({
    queryKey: [...gatewayAssignmentsQueryKey(identity?.organizationId ?? ""), scope.generation,
      identity?.principalId ?? "", input.sessionVersion ?? 0],
    queryFn: async ({ signal }) => {
      if (!identity || !scope.token || scope !== readGatewayUsageScope()) return [];
      const providers = await createDenClient({ baseUrl: scope.baseUrl, apiBaseUrl: scope.apiBaseUrl, token: scope.token })
        .listOrgUsableGatewayProviders(identity.organizationId);
      signal.throwIfAborted();
      return scope === readGatewayUsageScope() ? assignedGatewayModelOptions(providers) : [];
    },
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const { refetch } = query;
  const refresh = useCallback(async () => {
    if (enabled) await refetch();
  }, [enabled, refetch]);
  return { options: enabled && !query.isError ? query.data ?? NO_MODELS : NO_MODELS, authorized, refresh };
}

export function usePersonalDefaultOptions(input: {
  enabled: boolean;
  inventory: readonly DenOrgUsableGatewayProvider[] | null;
  options: readonly ModelOption[];
  disabledProviders: readonly string[];
}) {
  const pending = usePreWorkspaceGatewayModels({ enabled: input.enabled && !input.inventory });
  if (!input.enabled) return input.options;
  const assigned = pending.authorized && input.inventory ? assignedGatewayModelOptions(input.inventory) : pending.options;
  return personalDefaultOptions(input.options, assigned, input.disabledProviders);
}
