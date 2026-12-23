"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { listAllConnectorRequests, connectorAccessRequestResponseSchema, type ConnectorAccessRequest } from "@openwork/types/den/connector-access-requests";
import { DenButton } from "../../_components/ui/button";
import { getRequestError, requestJson } from "../../_lib/den-flow";
import { getAddConnectorRoute, getMcpConnectionRoute, type DenOrgContext } from "../../_lib/den-org";
import { accessPeopleIds } from "./access-summary";
import { connectionForPresetUrl, isNativeProviderCatalogId } from "./connector-catalog";
import { useDenToast } from "./den-toast";
import { ConnectorLogo } from "./item-logo";
import { LibraryCompactSection } from "./library-compact";
import { useMcpConnectionPresets, type ExternalMcpConnection, type ExternalMcpPreset } from "./mcp-connections-data";

const path = "/v1/mcp-connections/access-requests";
type Decision = "approve" | "decline";

export function requestedConnection(request: ConnectorAccessRequest, connections: readonly ExternalMcpConnection[], presets: readonly ExternalMcpPreset[]) {
  if (isNativeProviderCatalogId(request.presetId)) {
    return connections.find(connection => connection.nativeProviderKey === request.presetId || connection.id === request.presetId);
  }
  if (request.presetId === "custom") return connections.find(connection => connection.name.toLowerCase() === request.name.toLowerCase());
  const preset = presets.find(entry => entry.presetId === request.presetId);
  return preset ? connectionForPresetUrl(connections, preset.url) : undefined;
}

type RowProps = {
  item: ConnectorAccessRequest;
  href: string;
  existing: boolean;
  shared: boolean;
  saving: boolean;
  decide: (action: Decision) => void;
};

export function ConnectorRequestRow({ item, href, existing, shared, saving, decide }: RowProps) {
  const [confirmDecline, setConfirmDecline] = useState(false);
  const approved = item.status === "approved";
  const detail = approved ? `${item.requesterName} · Approved, ${existing ? "needs access" : "setup needed"}`
    : `${item.requesterName} requested access`;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--den-list-line)] py-3" data-testid="connector-request-row">
    <ConnectorLogo name={item.name} size="sm" />
    <div className="min-w-0 flex-1 basis-36">
      <p className="truncate text-[13px] font-medium text-[var(--dls-text-primary)]" title={item.name}>{item.name}</p>
      <p className="break-words text-[12px] text-[var(--dls-text-secondary)]">{detail}</p>
    </div>
    <div className="ml-auto flex flex-wrap items-center gap-1.5">
      {approved ? <DenButton size="xs" variant="secondary" href={href}>{existing ? "Manage access" : "Set up"}</DenButton>
        : confirmDecline ? <>
          <DenButton size="xs" variant="ghost" disabled={saving} onClick={() => setConfirmDecline(false)}>Cancel</DenButton>
          <DenButton size="xs" variant="destructive" loading={saving} onClick={() => decide("decline")}>Confirm decline</DenButton>
        </> : <>
          <DenButton size="xs" variant="ghost" disabled={saving} onClick={() => setConfirmDecline(true)}>Decline</DenButton>
          <DenButton size="xs" variant="secondary" loading={saving} onClick={() => decide("approve")}>{shared ? "Approve" : existing ? "Approve request" : "Approve setup"}</DenButton>
        </>}
    </div>
  </div>;
}

export function ConnectorRequestInbox({ context, orgSlug, connections }: {
  context: DenOrgContext;
  orgSlug: string | null;
  connections: readonly ExternalMcpConnection[];
}) {
  const orgId = context.organization.id;
  const headers = { "x-openwork-org-id": orgId };
  const key = ["connector-access-requests", orgId, context.currentMember.id, "admin"];
  const cache = useQueryClient();
  const toast = useDenToast();
  const queue = useQuery({
    queryKey: key,
    queryFn: () => listAllConnectorRequests(async cursor => {
      const { response, payload } = await requestJson(`${path}?scope=admin${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { headers });
      if (response.status === 404) return { items: [], nextCursor: null };
      if (!response.ok) throw getRequestError(payload, response, "Could not load connector requests.");
      return payload;
    }),
    refetchInterval: 30_000,
    retry: false,
  });
  const presets = useMcpConnectionPresets();
  const decision = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: Decision }) => {
      const { response, payload } = await requestJson(`${path}/${encodeURIComponent(id)}/${action}`, { method: "POST", headers });
      if (!response.ok) throw getRequestError(payload, response, "Could not save the decision.");
      return connectorAccessRequestResponseSchema.parse(payload).item;
    },
    onSuccess: item => {
      cache.setQueryData<ConnectorAccessRequest[]>(key, (items = []) => items.map(previous => previous.id === item.id ? item : previous));
      toast({ title: item.status === "approved" ? "Request approved" : "Request declined", description: `${item.requesterName} can see your decision in Library.` });
    },
    onError: () => toast({ title: "Couldn’t confirm the decision", description: "Check the request before trying again." }),
    onSettled: () => void cache.invalidateQueries({ queryKey: key }),
    retry: false,
  });
  if (queue.isError && !queue.data) return <div className="flex items-center gap-3 text-sm" role="alert">Couldn’t load connector requests.<DenButton variant="secondary" size="xs" onClick={() => void queue.refetch()}>Retry</DenButton></div>;
  const rows = (queue.data ?? []).flatMap(item => {
    if (item.status === "declined") return [];
    const connection = requestedConnection(item, connections, presets.data ?? []);
    const shared = Boolean(connection?.access && accessPeopleIds(connection.access, context, null).includes(item.requesterMemberId));
    if (shared && item.status === "approved") return [];
    const href = connection ? getMcpConnectionRoute(orgSlug, connection.id) : getAddConnectorRoute(orgSlug, item.presetId);
    return [<ConnectorRequestRow key={item.id} item={item} href={href} existing={Boolean(connection)} shared={shared}
      saving={decision.isPending && decision.variables.id === item.id}
      decide={action => decision.mutate({ id: item.id, action })} />];
  });
  if (!rows.length) return null;
  return <LibraryCompactSection title="Access requests" count={rows.length} testId="connector-request-inbox">
    <p className="pt-2 text-[12px] text-[var(--dls-text-secondary)]">Approval tells the member you agreed. Set up the connector and share it with them separately.</p>
    {rows}
  </LibraryCompactSection>;
}
