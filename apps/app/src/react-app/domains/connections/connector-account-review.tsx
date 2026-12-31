/** @jsxImportSource react */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Plug } from "lucide-react";

import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { createDenClient, readDenSettings, type DenExternalMcpPreset } from "@/app/lib/den";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { resolveExtensionIconUrl } from "@/react-app/design-system/extension-icon-src";
import { IconImage } from "@/react-app/design-system/icon-image";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { isManagedDesktop, reviewLocalConnectors, type LocalConnectorReview } from "@/react-app/kernel/connector-setup";
import { useConnectorReviewStore } from "@/react-app/kernel/connector-review-store";
import { announceAddedConnections, useOrgMcpConnections } from "./use-org-mcp-connections";

type Setup = { state: "adding" } | { state: "added"; id: string; signIn: boolean } | { state: "failed" };

export function ConnectorAccountReview({ client, workspaceId, enabled }: {
  client: OpenworkServerClient | null;
  workspaceId: string;
  enabled: boolean;
}) {
  const auth = useDenAuth();
  const waiting = useConnectorReviewStore((state) => state.waiting);
  const reviewed = useConnectorReviewStore((state) => state.reviewed);
  const offered = enabled && isDesktopRuntime() && !isManagedDesktop();
  const settings = readDenSettings();
  const identity = auth.verifiedIdentity;
  const organizationId = identity && settings.activeOrgId?.trim() === identity.organizationId ? identity.organizationId : null;
  const account = organizationId && identity ? JSON.stringify([settings.baseUrl, identity.principalId, organizationId]) : null;

  const review = useQuery({
    queryKey: ["connector-account-review", account, client?.baseUrl, workspaceId],
    enabled: Boolean(offered && waiting && auth.isSignedIn && account && client && workspaceId),
    retry: 1,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!organizationId || !client) throw new Error("Sign in before reviewing connectors.");
      const den = createDenClient({ baseUrl: settings.baseUrl, token: settings.authToken?.trim() ?? "" });
      const [local, presets, connections] = await Promise.all([
        client.listMcp(workspaceId), den.listMcpConnectionPresets(organizationId), den.listMcpConnections(organizationId),
      ]);
      return reviewLocalConnectors({ servers: local.items, presets, connections });
    },
  });
  const known = new Set(account ? reviewed[account] : []);
  const connectors = review.data ?? [];
  const fresh = connectors.some((connector) => connector.preset && !known.has(connector.name));

  if (!account || !organizationId || !waiting || !offered || !fresh) return null;
  return (
    <PublicPart path="library.connector.review" value={{ count: connectors.length }}>
      <ConnectorReview key={account} connectors={connectors} organizationId={organizationId}
        onClose={() => useConnectorReviewStore.getState().finish(account, connectors.map((connector) => connector.name))} />
    </PublicPart>
  );
}

function ConnectorReview({ connectors, organizationId, onClose }: {
  connectors: readonly LocalConnectorReview[];
  organizationId: string;
  onClose: () => void;
}) {
  const org = useOrgMcpConnections();
  const [selected, setSelected] = useState(() => new Set(connectors.flatMap((item) => item.preset?.authType === "none" ? [item.name] : [])));
  const [setups, setSetups] = useState<Record<string, Setup>>({});
  const [error, setError] = useState<string | null>(null);
  const busy = Object.values(setups).some((setup) => setup.state === "adding");
  const finished = !busy && Object.values(setups).some((setup) => setup.state === "added");
  const chosen = connectors.flatMap((item) => item.preset && selected.has(item.name) ? [{ name: item.name, preset: item.preset }] : []);
  useLayoutProtection(busy);

  const update = (name: string, setup: Setup) => setSetups((current) => ({ ...current, [name]: setup }));
  const add = async (den: ReturnType<typeof createDenClient>, existing: readonly { id: string; url: string }[], preset: DenExternalMcpPreset) => {
    const match = existing.find((connection) => connection.url === preset.url);
    return match?.id ?? den.createPersonalMcpConnection(organizationId, {
      name: preset.displayName, url: preset.url, authType: preset.authType === "none" ? "none" : "oauth",
    });
  };
  const setUp = async () => {
    if (busy || !chosen.length) return;
    const settings = readDenSettings();
    if (settings.activeOrgId?.trim() !== organizationId) {
      setError(t("extensions.review_account_changed"));
      return;
    }
    setError(null);
    for (const { name } of chosen) update(name, { state: "adding" });
    const den = createDenClient({ baseUrl: settings.baseUrl, token: settings.authToken?.trim() ?? "" });
    const existing = await den.listMcpConnections(organizationId).catch(() => null);
    const toSignIn: string[] = [];
    for (const { name, preset } of chosen) {
      try {
        if (!existing) throw new Error("Connections could not be checked.");
        const id = await add(den, existing, preset);
        const signIn = preset.authType === "oauth";
        if (signIn) toSignIn.push(id);
        update(name, { state: "added", id, signIn });
      } catch {
        update(name, { state: "failed" });
      }
    }
    await org.refresh();
    announceAddedConnections();
    if (toSignIn.length === 1 && toSignIn[0]) void org.connect(toSignIn[0]);
  };

  const status = (item: LocalConnectorReview) => {
    const setup = setups[item.name];
    if (setup?.state === "failed") return <span role="alert" className="text-red-11">{t("extensions.review_failed")}</span>;
    if (setup?.state === "adding") return <Loader2 aria-label={t("extensions.connector_adding", { name: item.label })} className="size-4 animate-spin motion-reduce:animate-none" />;
    if (setup?.state === "added") {
      const connection = org.connections.find((entry) => entry.id === setup.id);
      if (!setup.signIn || connection?.connectedForMe) return t("extensions.review_added");
      const connecting = org.connectingId === setup.id;
      return (
        <PublicPart path="library.connector.review.signIn" value={{ disabled: connecting }}>
          <Button size="sm" variant="outline" disabled={connecting} onClick={() => void org.connect(setup.id)}>
            {connecting ? t("extensions.review_waiting") : t("extensions.connector_sign_in_with", { name: item.label })}
          </Button>
        </PublicPart>
      );
    }
    if (!item.preset) return t("extensions.review_local_only");
    return item.preset.authType === "none" ? t("extensions.review_ready") : t("extensions.connector_sign_in_with", { name: item.label });
  };

  return (
    <PublicPart path="library.connector.review.dialog" value={{ busy }}>
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={!busy} className="flex max-h-[min(640px,90dvh)] flex-col overflow-hidden sm:max-w-lg" data-testid="connector-account-review">
        <DialogHeader className="pr-8">
          <DialogTitle>{t("extensions.review_title")}</DialogTitle>
          <DialogDescription className="text-pretty">{t("extensions.review_detail")}</DialogDescription>
        </DialogHeader>
        <PublicPart path="library.connector.review.list" value={{ count: connectors.length, busy }}>
          <ul className="min-h-0 divide-y divide-border overflow-y-auto">
            {connectors.map((item) => {
              const locked = !item.preset || busy || Boolean(setups[item.name] && setups[item.name]?.state !== "failed");
              return (
                <li key={item.name}>
                  <label className="flex min-h-12 items-center gap-3 text-sm" data-review-connector={item.name}>
                    <Checkbox aria-label={item.label} disabled={locked} checked={selected.has(item.name)} onCheckedChange={(checked) => setSelected((current) => {
                      const next = new Set(current);
                      if (checked) next.add(item.name); else next.delete(item.name);
                      return next;
                    })} />
                    <span className={`flex size-6 shrink-0 items-center justify-center rounded-md${item.preset ? " dark:bg-white" : ""}`}>
                      <IconImage src={item.preset ? resolveExtensionIconUrl({ iconSrc: item.iconSrc, iconSlug: item.preset.presetId, serviceUrl: item.preset.url }) : undefined} size={18} fallback={<Plug aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />} />
                    </span>
                    <span className={`min-w-0 flex-1 truncate font-medium${item.preset ? "" : " text-muted-foreground"}`}>{item.label}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{status(item)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </PublicPart>
        {error ?? org.error ? <p role="alert" className="text-sm text-red-11">{error ?? org.error}</p> : null}
        <DialogFooter>
          {finished ? (
            <PublicPart path="library.connector.review.done" value={{ label: t("common.done") }}>
              {({ label }) => <Button onClick={onClose}>{label}</Button>}
            </PublicPart>
          ) : <>
            <PublicPart path="library.connector.review.dismiss" value={{ label: t("extensions.review_not_now"), disabled: busy }}>
              {({ label, disabled }) => <Button variant="outline" disabled={disabled} onClick={onClose}>{label}</Button>}
            </PublicPart>
            <PublicPart path="library.connector.review.setUp" value={{ count: chosen.length, disabled: busy || !chosen.length }}>
              {({ disabled }) => (
                <Button disabled={disabled} onClick={() => void setUp()}>
                  {chosen.length === 1 && chosen[0] ? t("extensions.review_set_up_one", { name: chosen[0].preset.displayName }) : t("extensions.review_set_up")}
                </Button>
              )}
            </PublicPart>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </PublicPart>
  );
}
