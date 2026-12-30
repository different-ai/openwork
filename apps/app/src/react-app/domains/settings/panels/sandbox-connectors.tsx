/** @jsxImportSource react */
import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { OpenworkSandboxConnector, OpenworkSandboxConnectorsResponse, OpenworkServerClient } from "@/app/lib/openwork-server";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { serviceNameFromSlug } from "@/lib/capability-call";
import { useSandboxConnectors } from "@/react-app/infra/use-sandbox";
import { LayoutSectionItem, LayoutSectionItemDescription, LayoutSectionItemFootnote, LayoutSectionItemHeader, LayoutSectionItemTitle } from "../settings-layout";

type SandboxConnectorsProps = { client: OpenworkServerClient | null; workspaceId: string | null; enabled: boolean };

export function sandboxConnectorsWith(current: OpenworkSandboxConnectorsResponse | null | undefined, update: OpenworkSandboxConnector) {
  return current && {
    ...current,
    connectors: current.connectors.map((entry) => entry.name === update.name && entry.url === update.url ? update : entry),
  };
}

export function SandboxConnectors({ client, workspaceId, enabled }: SandboxConnectorsProps) {
  const queryClient = useQueryClient();
  const { connectors, queryKey } = useSandboxConnectors({ client, workspaceId }, enabled);
  const save = useMutation({
    mutationFn: async (update: OpenworkSandboxConnector) => {
      if (!client || !workspaceId) throw new Error(t("context_panel.no_server_workspace"));
      return client.setSandboxConnector(workspaceId, update);
    },
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
  if (!enabled) return null;
  const view = save.isPending ? sandboxConnectorsWith(connectors.data, save.variables) : connectors.data;
  if (connectors.isError && !view) {
    return (
      <LayoutSectionItemFootnote>
        {t("sandbox.connectors_error")}{" "}
        <PublicPart path="settings.permissions.sandbox.connectors.retry" value={{ disabled: connectors.isFetching }}>
          <Button variant="link" size="sm" className="h-auto px-1" disabled={connectors.isFetching} onClick={() => void connectors.refetch()}>{t("common.retry")}</Button>
        </PublicPart>
      </LayoutSectionItemFootnote>
    );
  }
  if (!view || view.access === "off") return null;
  return (
    <LayoutSectionItem data-testid="sandbox-connectors" className="gap-1 border-t border-border py-2">
      <LayoutSectionItemHeader>
        <PublicPart path="settings.permissions.sandbox.connectors.heading" value={{ label: t("sandbox.connectors"), managed: view.access === "organization" }}>
          {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
        </PublicPart>
        <LayoutSectionItemDescription>
          {view.access === "organization" ? t("sandbox.connectors_organization") : t("sandbox.connectors_description")}
        </LayoutSectionItemDescription>
      </LayoutSectionItemHeader>
      {view.access === "allowed" && view.connectors.length === 0 ? (
        <PublicPart path="settings.permissions.sandbox.connectors.empty" value={{}}>
          <LayoutSectionItemFootnote>{t("sandbox.connectors_empty")}</LayoutSectionItemFootnote>
        </PublicPart>
      ) : null}
      {view.connectors.length > 0 ? (
        <ul className="divide-y divide-border">
          {view.connectors.map((connector) => {
            const name = serviceNameFromSlug(connector.name);
            return (
              <li key={`${connector.name} ${connector.url}`} className="flex min-h-10 items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground" title={connector.url}>{new URL(connector.url).host}</span>
                <PublicPart path="settings.permissions.sandbox.connectors.switch" value={{ checked: connector.allowed, disabled: save.isPending }}>
                  <Switch data-testid={`sandbox-connector-${connector.name}`} aria-label={t("sandbox.connector_switch", undefined, { name })}
                    checked={connector.allowed} disabled={save.isPending} onCheckedChange={(allowed) => save.mutate({ ...connector, allowed })} />
                </PublicPart>
              </li>
            );
          })}
        </ul>
      ) : null}
      {save.isError ? (
        <PublicPart path="settings.permissions.sandbox.connectors.error" value={{}}>
          <LayoutSectionItemFootnote className="text-destructive">{t("sandbox.connector_save_error", undefined, { name: serviceNameFromSlug(save.variables.name) })}</LayoutSectionItemFootnote>
        </PublicPart>
      ) : null}
    </LayoutSectionItem>
  );
}
