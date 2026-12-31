"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, MessageSquare, UserPlus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { getLibraryConnectorShareRoute, getLibraryRoute, getMcpConnectionRoute, getOrgAccessFlags } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { connectorReturnToAgent } from "./my-agent-connector-navigation";
import { ownedAccessStatus } from "./access-summary";
import { connectorChatDeepLink, connectorChatPrompt } from "./connector-catalog";
import { connectorAccountReady } from "./connector-detail";
import { canOpenConnectorManagement } from "./connector-library-navigation";
import { toolSummary, toolTitle, useMemberSignIn } from "./connector-setup";
import { useDenToast } from "./den-toast";
import { formatAddedDate } from "./item-dates";
import { ItemHeader, ItemPage, SectionTitle } from "./item-header";
import { DetailRows, ItemMenu, removeEntry, ItemPanel, LinkButton } from "./item-list";
import { ConnectorLogo } from "./item-logo";
import { libraryQueryKeys, useLibrary } from "./library-data";
import { isOwnedByViewer, libraryItemDescription, receivedStatus } from "./library-view";
import { personalApiKeyStatus, personalApiKeyStatusLabel } from "./member-api-key";
import { MemberApiKeyDialog } from "./member-api-key-dialog";
import {
  type ExternalMcpTool,
  useDeleteMcpConnection,
  useDisconnectMyProviderAccount,
  useMcpConnections,
  useMcpConnectionTools,
} from "./mcp-connections-data";

const TOOLS_PREVIEW = 3;

export function WhatYourAiCanDo({ tools, loading, signedIn, error }: {
  tools: readonly ExternalMcpTool[];
  loading: boolean;
  signedIn: boolean;
  error: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const available = signedIn ? tools : [];
  const visible = expanded ? available : available.slice(0, TOOLS_PREVIEW);
  const count = available.length === 1 ? "1 thing" : `${available.length} things`;
  return (
    <section className="flex flex-col gap-2.5" data-testid="what-your-ai-can-do">
      <SectionTitle title="What your AI can do" meta={available.length > 0 ? count : undefined} />
      <ItemPanel>
        {!signedIn ? <p className="py-3 text-[13px] text-[var(--dls-text-secondary)]">They show up after you sign in.</p> : null}
        {signedIn && loading ? <p className="py-3 text-[13px] text-[var(--dls-text-secondary)]">Reading them now...</p> : null}
        {signedIn && error ? <p className="py-3 text-[13px] text-[var(--dls-text-secondary)]">OpenWork could not read them right now.</p> : null}
        {visible.map((tool) => (
          <div key={tool.name} className="flex min-h-12 flex-col justify-center py-1.5" data-testid="connector-tool">
            <p className="text-[13px] font-medium leading-5 text-[var(--dls-text-primary)]">{toolTitle(tool)}</p>
            {toolSummary(tool) ? <p className="text-[12px] leading-4 text-[var(--dls-text-secondary)]">{toolSummary(tool)}</p> : null}
          </div>
        ))}
        {available.length > TOOLS_PREVIEW ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="flex items-center gap-1.5 py-3 text-left text-[13px] font-medium text-[var(--dls-text-secondary)] hover:text-[var(--dls-text-primary)]"
          >
            {expanded ? "Show less" : `Show all ${available.length}`}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
          </button>
        ) : null}
      </ItemPanel>
    </section>
  );
}

export function ChatButton({ name }: { name: string }) {
  return (
    <DenButton size="sm" icon={MessageSquare} href={connectorChatDeepLink({ connector: name, prompt: connectorChatPrompt(name) })}>
      Chat
    </DenButton>
  );
}

export function LibraryConnectorScreen({ connectionId }: { connectionId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const toast = useDenToast();
  const { orgSlug, orgContext } = useOrgDashboard();
  const library = useLibrary();
  const usable = useMcpConnections("usable");
  const signIn = useMemberSignIn();
  const deleteConnection = useDeleteMcpConnection();
  const disconnect = useDisconnectMyProviderAccount();
  const connection = usable.data?.find((entry) => entry.id === connectionId) ?? null;
  const item = library.data?.find((entry) => entry.type === "connection" && entry.id === connectionId) ?? null;
  const signedIn = Boolean(connection && (connection.authType === "none" || connectorAccountReady(connection)));
  const apiKeyStatus = connection ? personalApiKeyStatus(connection) : null;
  const tools = useMcpConnectionTools(connectionId, signedIn);
  const viewerId = orgContext?.currentMember.id ?? null;
  const mine = Boolean(connection?.access) || Boolean(item && isOwnedByViewer(item, viewerId, new Set()));
  const back = connectorReturnToAgent(orgSlug, params.get("from")) ?? { href: getLibraryRoute(orgSlug), label: "My Library" };
  const memberAccess = orgContext
    ? getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions)
    : null;
  const canManage = canOpenConnectorManagement(memberAccess);

  if (!connection && (usable.isLoading || library.isLoading)) {
    return <ItemPage><ItemHeader back={back} title="Loading..." /></ItemPage>;
  }
  if (!connection && (usable.error || library.error)) {
    return <ItemPage><ItemHeader back={back} title="It did not load" description="Reload the page to try again." /></ItemPage>;
  }
  if (!connection) {
    return <ItemPage><ItemHeader back={back} title="Not in your Library" description="It may have been removed, or it is no longer shared with you." /></ItemPage>;
  }

  const name = connection.name;
  const creator = connection.createdByName?.trim() || (connection.createdByYou ? "You" : null);
  const personEdge = item?.edges.find((edge) => edge.kind === "person");
  const added = formatAddedDate(personEdge?.kind === "person" ? personEdge.grantedAt : connection.connectedAt);
  const who = mine && orgContext
    ? ownedAccessStatus(connection.access, orgContext, viewerId)
    : item ? receivedStatus(item.edges) : "";

  async function remove() {
    await deleteConnection.mutateAsync(connectionId);
    await queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items });
    toast({ title: `${name} is removed`, description: "Nobody can use it anymore." });
    router.push(getLibraryRoute(orgSlug));
  }

  async function signOut() {
    if (!connection) return;
    await disconnect.mutateAsync(connection);
    await queryClient.invalidateQueries({ queryKey: libraryQueryKeys.items });
  }

  return (
    <ItemPage testId="library-connector">
      <ItemHeader
        back={back}
        logo={<ConnectorLogo name={name} url={connection.url} size="lg" />}
        title={name}
        description={item ? libraryItemDescription(item) : undefined}
        actions={(
          <>
            <ItemMenu
              size="md"
              label={`More for ${name}`}
              entries={[
                ...(canManage ? [{ label: "Manage", href: getMcpConnectionRoute(orgSlug, connectionId) }] : []),
                ...(connection.connectedForMe && connection.credentialMode === "per_member" ? [{ label: apiKeyStatus ? "Remove key" : "Sign out", onSelect: () => void signOut() }] : []),
                ...(mine ? [removeEntry(name, remove)] : []),
              ]}
            />
            {mine ? (
              <LinkButton size="sm" href={getLibraryConnectorShareRoute(orgSlug, connectionId)}>
                <UserPlus className="h-4 w-4" aria-hidden />
                Share
              </LinkButton>
            ) : null}
            <ChatButton name={name} />
          </>
        )}
      />
      <WhatYourAiCanDo tools={tools.data?.tools ?? []} loading={tools.isLoading} signedIn={signedIn} error={Boolean(tools.error)} />
      <section className="flex flex-col gap-2.5">
        <SectionTitle title="Details" />
        <DetailRows
          rows={[
            { label: "Who can use it", value: who },
            ...(creator ? [{ label: "Added by", value: creator }] : []),
            ...(connection.authType === "none" ? [] : [{
              label: connection.authType === "apikey" ? "Key" : "Signed in as",
              value: apiKeyStatus === "saved_unverified" || apiKeyStatus === "ready"
                ? personalApiKeyStatusLabel(apiKeyStatus)
                : apiKeyStatus === "missing" || apiKeyStatus === "reconnect_required"
                  ? <DenButton variant="secondary" size="xs" loading={signIn.pendingId === connectionId} onClick={() => void signIn.signIn(connection)}>{apiKeyStatus === "reconnect_required" ? "Replace key" : "Add key"}</DenButton>
                  : signedIn
                    ? connection.authType === "apikey" ? "Organization key ready" : connection.externalAccountId ?? "You"
                    : connection.authType === "apikey"
                      ? "Ask an admin to replace the organization key"
                      : <DenButton variant="secondary" size="xs" loading={signIn.pendingId === connectionId} onClick={() => void signIn.signIn(connection)}>Sign in</DenButton>,
            }]),
            ...(added ? [{ label: "Added", value: added }] : []),
          ]}
        />
      </section>
      <MemberApiKeyDialog target={signIn.apiKeyTarget} onClose={signIn.closeApiKey} />
    </ItemPage>
  );
}
