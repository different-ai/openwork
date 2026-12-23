"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { useState } from "react";
import { mcpPermissionLines } from "../../../mcp/consent-scope-choices";
import { DenButton } from "../../_components/ui/button";
import { DASHBOARD_PAGE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenNotice } from "../../_components/ui/notice";
import { DenPageHeader } from "../../_components/ui/page-header";
import { useDenFlow } from "../../_providers/den-flow-provider";
import { ConfirmDialog, ItemPanel, ItemRow, ItemRowsSkeleton } from "../_components/item-list";
import { InventoryEmpty } from "../_features/computers/inventory-parts";
import { connectedAppName, disconnectApp, loadConnectedApps, type ConnectedApp } from "../_features/connected-apps/connected-apps-data";
import { useConnectedAppsAvailability } from "../_features/connected-apps/use-connected-apps-availability";

export default function ConnectedAppsPage() {
  const availability = useConnectedAppsAvailability();
  const { user } = useDenFlow();
  if (availability.isPending) return null;
  if (availability.data !== true) notFound();
  if (!user) return null;
  return <ConnectedApps key={user.id} userId={user.id} />;
}

function ConnectedApps({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const queryKey = ["connected-apps", userId];
  const apps = useQuery({ queryKey, queryFn: ({ signal }) => loadConnectedApps(signal) });
  const [confirming, setConfirming] = useState<ConnectedApp | null>(null);

  async function disconnect() {
    if (!confirming) return;
    await disconnectApp(confirming.id);
    await cache.cancelQueries({ queryKey });
    cache.setQueryData<ConnectedApp[]>(queryKey, (items) => items?.filter((item) => item.id !== confirming.id));
  }

  return (
    <div className={`${DASHBOARD_PAGE_CLASS} grid gap-4`}>
      <DenPageHeader size="compact" title="Connected apps" />
      {apps.isError ? <DenNotice presentation="inline" tone="error" message="Couldn’t load your connected apps." action={
        <DenButton size="sm" variant="secondary" disabled={apps.isFetching} onClick={() => void apps.refetch()}>Try again</DenButton>
      } /> : null}
      {apps.isPending ? <ItemRowsSkeleton label="Loading connected apps" /> : null}
      {apps.data?.length === 0 ? <InventoryEmpty>No apps connected</InventoryEmpty> : null}
      {apps.data?.length ? (
        <ItemPanel>
          {apps.data.map((app) => {
            const name = connectedAppName(app);
            return <ItemRow key={app.id} title={name} wrapDescription wideAction
              description={<>
                <span className="block">{app.organizationName ? `Workspace: ${app.organizationName}` : app.organizationId ? "Unnamed workspace" : "No workspace"}</span>
                <span className="block">Connected <time dateTime={app.connectedAt}>{new Date(app.connectedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</time></span>
                {mcpPermissionLines(app.scopes.join(" ")).map((line) => <span className="block" key={line}>{line}</span>)}
              </>}
              action={<DenButton size="sm" variant="secondary" aria-label={`Disconnect ${name}`} onClick={() => setConfirming(app)}>Disconnect</DenButton>}
            />;
          })}
        </ItemPanel>
      ) : null}
      <ConfirmDialog destructive confirm={confirming ? {
        title: `Disconnect ${connectedAppName(confirming)}?`,
        description: `The app will lose access to ${confirming.organizationName || (confirming.organizationId ? "this workspace" : "your account")} immediately and will have to ask again to reconnect.`,
        action: "Disconnect",
      } : null} onConfirm={disconnect} onClose={() => setConfirming(null)} />
    </div>
  );
}
