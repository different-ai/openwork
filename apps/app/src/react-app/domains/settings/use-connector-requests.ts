import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConnectorAccessRequest } from "@openwork/types/den/connector-access-requests";
import type { DenClient } from "@/app/lib/den";

export type AccessRequestInput = { presetId: string; name: string };
export type MemberRequests = {
  items: readonly ConnectorAccessRequest[];
  submit: (input: AccessRequestInput) => Promise<ConnectorAccessRequest>;
  busy: boolean;
  failed: boolean;
  retry: () => void;
};

export function matchingRequest(items: readonly ConnectorAccessRequest[], presetId: string, name: string) {
  const normalized = name.trim().toLowerCase();
  return items.find(item => item.presetId === presetId && (presetId !== "custom" || item.name.trim().toLowerCase() === normalized));
}

export function useConnectorRequests(client: DenClient, baseUrl: string, orgId: string, principal: string | undefined, enabled: boolean) {
  const cache = useQueryClient();
  const key = ["library-connector-requests", baseUrl, orgId, principal];
  const requests = useQuery({
    queryKey: key,
    enabled: enabled && Boolean(orgId && principal),
    queryFn: () => client.listConnectorAccessRequests(orgId),
    refetchInterval: query => query.state.data?.some(item => item.status === "pending") ? 30_000 : false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const send = useMutation({
    mutationKey: [...key, "send"],
    mutationFn: (input: AccessRequestInput) => client.requestConnectorAccess(orgId, input),
    onSuccess: (item) => {
      cache.setQueryData<ConnectorAccessRequest[]>(key, (items = []) => [item, ...items.filter(row => row.id !== item.id)]);
      void cache.invalidateQueries({ queryKey: key });
    },
    onError: () => void cache.invalidateQueries({ queryKey: key }),
    retry: false,
  });
  if (!enabled || requests.data === null) return undefined;
  return {
    items: requests.data ?? [],
    submit: send.mutateAsync,
    busy: send.isPending || requests.isLoading,
    failed: requests.isError && !requests.data,
    retry: () => void requests.refetch(),
  } satisfies MemberRequests;
}
