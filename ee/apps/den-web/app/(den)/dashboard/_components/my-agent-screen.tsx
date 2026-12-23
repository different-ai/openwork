"use client";

import { useState } from "react";
import { getLibraryAddConnectorRoute, getLibraryConnectorRoute, getLibraryMyAgentRoute, getLibraryRoute, getOrgAccessFlags, orgFeatureEnabled } from "../../_lib/den-org";
import { workbotEntryHref } from "../_lib/workbot-entry";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { ItemHeader, ItemPage } from "./item-header";
import { useLibrary, type LibraryConnectionItem, type LibraryItem } from "./library-data";
import { MyAgentPanel, MyAgentPanelSkeleton, MyAgentRow, MyAgentRowError, MyAgentRowSkeleton, type MyAgentLinks } from "./my-agent";
import { useMyAgent, useMyAgentChecks, useMyAgentToolCounts, useSaveMyAgent } from "./my-agent-data";
import { fromMyAgent, myAgentGoogleHref } from "./my-agent-connector-navigation";
import { myAgentAvailable } from "./my-agent-availability"
import { useWorkbotEntry } from "./workbot-entry-dialog";
import { useWorkbotReadiness } from "./workbot-readiness-data";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function MyAgentLibraryEntry() {
  const { orgSlug, orgContext } = useOrgDashboard();
  const orgId = orgContext?.organization.id ?? "";
  const agent = useMyAgent(orgId);
  const save = useSaveMyAgent(orgId);
  if (agent.isError) return <MyAgentRowError message={errorMessage(agent.error, "Couldn't load your agent.")} retrying={agent.isFetching} onRetry={() => void agent.refetch()} />;
  if (!agent.data) return <MyAgentRowSkeleton />;
  return <MyAgentRow view={agent.data} href={getLibraryMyAgentRoute(orgSlug)} now={Date.now()} saving={save.isPending} onToggle={(on) => save.mutate({ on })} />;
}

function isConnection(item: LibraryItem): item is LibraryConnectionItem {
  return item.type === "connection";
}

const CONNECTION_STATUS: Record<LibraryConnectionItem["state"], string> = {
  connected: "Ready",
  needs_signin: "Sign in",
  needs_admin_setup: "Needs admin setup",
  available: "Not connected",
};

export function MyAgentScreen() {
  const { orgSlug, orgContext } = useOrgDashboard();
  const orgId = orgContext?.organization.id ?? "";
  const available = myAgentAvailable(orgContext);
  const readiness = useWorkbotReadiness(orgId || null, available);
  const off = readiness.data?.enabled === false;
  const agent = useMyAgent(orgId, available && !off);
  const toolCounts = useMyAgentToolCounts(orgId, available && !off ? agent.data : undefined);
  const library = useLibrary();
  const save = useSaveMyAgent(orgId);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const earlier = useMyAgentChecks(orgId, available && !off && earlierOpen);
  const libraryHref = getLibraryRoute(orgSlug);
  const settingsPage = orgFeatureEnabled(orgContext, "workbotSettingsPage");
  const member = orgContext?.currentMember;
  const workbot = useWorkbotEntry({
    orgId: orgId || null,
    orgSlug,
    orgContext: orgContext ?? null,
    access: getOrgAccessFlags(member?.role ?? "member", member?.isOwner ?? false, member?.permissions),
    enabled: settingsPage && available,
  });
  const workbotHref = workbotEntryHref(orgId || null);
  const openWorkbot = settingsPage ? { href: workbotHref, onOpen: () => workbot.interceptNavigation(workbotHref) } : undefined;

  if (!available) return <ItemPage><ItemHeader title="My bot isn't on for you" description="Your organization hasn't turned it on yet." /></ItemPage>;
  if (off) return <ItemPage><ItemHeader title="My bot is off for your team" description="An admin can turn it on in Members › Teams." /></ItemPage>;
  if (agent.isError) return <ItemPage><ItemHeader title="It did not load" description={`${errorMessage(agent.error, "Couldn't load your agent.")} Reload the page to try again.`} /></ItemPage>;
  if (!agent.data) return <MyAgentPanelSkeleton library={libraryHref} title={settingsPage ? "Workbot" : undefined} />;

  const connections = (library.data ?? []).filter(isConnection);
  const used = (agent.data.sources ?? []).filter((source) => source.kind !== "other").flatMap((source) => source.connections);
  const googles = connections.filter((item) => item.provider === "google-workspace");
  const google = googles.find((item) => used.some((connection) => connection.id === item.id && connection.state !== "connected"))
    ?? googles.find((item) => used.some((connection) => connection.id === item.id))
    ?? googles[0];
  const links: MyAgentLinks = {
    library: libraryHref,
    google: {
      href: myAgentGoogleHref(orgSlug, google?.id),
      status: google ? CONNECTION_STATUS[google.state] : library.isError ? "Couldn't verify" : library.isLoading ? "" : "Not added",
    },
    connector: (connectionId) => fromMyAgent(getLibraryConnectorRoute(orgSlug, connectionId)),
    catalog: fromMyAgent(getLibraryAddConnectorRoute(orgSlug)),
  };

  return (
    <>
    <MyAgentPanel
      openWorkbot={openWorkbot}
      view={{ ...agent.data, sources: agent.data.sources?.map((source) => source.readTools === null && toolCounts.data?.[source.id] != null
        ? { ...source, readTools: toolCounts.data[source.id] } : source) }}
      setAll={(batches) => save.mutate(batches)}
      bulkDirection={save.isPending && Array.isArray(save.variables) ? save.variables[0]?.sources?.[0]?.on ?? undefined : undefined}
      pendingSources={save.isPending && !Array.isArray(save.variables) ? save.variables?.sources : undefined}
      now={Date.now()}
      links={links}
      saving={save.isPending}
      error={save.isError ? errorMessage(save.error, "Couldn't save. Try again.") : null}
      earlier={{
        open: earlierOpen,
        onToggle: setEarlierOpen,
        checks: earlier.data ?? null,
        loading: earlier.isLoading && earlierOpen,
        error: earlier.isError ? errorMessage(earlier.error, "Couldn't load this week's checks.") : null,
      }}
      onChange={(change) => save.mutate(change)}
    />
    {workbot.dialog}
    </>
  );
}
