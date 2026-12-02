import type { PersonalAgentDetail, PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { ActionContextMenu } from "@/components/ui/action-context-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { t } from "@/i18n";

import { standingChatSessionId } from "./agent-chat-mode";
import { agentChatForAgent, agentChatsInScope, isStandingChat, useAgentChatStore, type AgentChat } from "./agent-chat-store";
import { AgentFace } from "./agent-face";
import { AgentRenameDialog, agentRowMenuActions, useRenameAgent } from "./agent-rename";
import { firstName } from "./agent-words";
import { useAgentsRuntime } from "./agents-runtime";
import { agentListKey, agentsQueryRoot, isActiveRun, useAgentListQuery } from "./use-agents";

type AgentRow = {
  key: string;
  name: string | null;
  agentId: string | null;
  chat: AgentChat | null;
  ownerName?: string;
  role?: PersonalAgentRole;
  needsAttention?: boolean;
  working?: boolean;
};

type RenameState = { open: boolean; agentId: string; name: string };

export function agentSidebarGroups<T extends { listed?: boolean; agent: Pick<PersonalAgentDetail["agent"], "state"> }>(agents: readonly T[]) {
  const active = agents.filter((item) => item.agent.state === "active");
  return { listed: active.filter((item) => item.listed !== false), offered: active.filter((item) => item.listed === false) };
}

export function newAgentName(taken: readonly string[]): string {
  const base = t("agents.new");
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base} ${index}`;
    if (!taken.includes(name)) return name;
  }
}

export function AgentSidebarSection() {
  const queryClient = useQueryClient();
  const [sharingOpen, setSharingOpen] = useState(false);
  const [renaming, setRenaming] = useState<RenameState>({ open: false, agentId: "", name: "" });
  const rename = useRenameAgent();
  const runtime = useAgentsRuntime();
  const chats = useAgentChatStore((state) => state.chats);
  const agents = useAgentListQuery(runtime).data;
  const open = useMutation({
    mutationKey: [...agentsQueryRoot(runtime), "open-chat"],
    mutationFn: async (row: AgentRow | null) => {
      if (!runtime) return;
      const { denBaseUrl, organizationId, principal, workspaceId } = runtime;
      const store = useAgentChatStore.getState();
      const agentId = row?.agentId;
      if (agentId) {
        const chat = agentChatForAgent(store.chats, runtime, workspaceId, agentId);
        const sessionId = chat && isStandingChat(chat) ? chat.sessionId : standingChatSessionId(agentId);
        store.open({ denBaseUrl, organizationId, principal, workspaceId, sessionId, agentId, agentName: row.name });
        runtime.openSession(workspaceId, sessionId);
        if (workspaceId && (!chat || chat.chatLinkPending)) {
          store.save(runtime, sessionId, { chatLinkPending: true });
          await runtime.client.setPersonalAgentChat(organizationId, agentId, { workspaceId, sessionId });
          store.save(runtime, sessionId, { chatLinkPending: false });
          await queryClient.invalidateQueries({ queryKey: agentListKey(runtime) });
        }
        return;
      }
      if (row?.chat) {
        if (await runtime.sessionState(workspaceId, row.chat.sessionId) !== "gone") return runtime.openSession(workspaceId, row.chat.sessionId);
        return store.forget(runtime, row.chat.sessionId);
      }
      const created = await runtime.client.createPersonalAgent(organizationId, {
        name: newAgentName((queryClient.getQueryData<PersonalAgentDetail[]>(agentListKey(runtime)) ?? []).map((item) => item.agent.name)),
        brief: t("agents.new_brief"),
        idempotencyKey: crypto.randomUUID(),
      });
      queryClient.setQueryData<PersonalAgentDetail[]>(agentListKey(runtime), (items) =>
        items?.some((item) => item.agent.id === created.agent.id) ? items : [...items ?? [], created]);
      const sessionId = standingChatSessionId(created.agent.id);
      store.open({ denBaseUrl, organizationId, principal, workspaceId, sessionId, agentId: created.agent.id, agentName: created.agent.name });
      runtime.openSession(workspaceId, sessionId);
      if (workspaceId) {
        store.save(runtime, sessionId, { chatLinkPending: true });
        await runtime.client.setPersonalAgentChat(organizationId, created.agent.id, { workspaceId, sessionId });
        store.save(runtime, sessionId, { chatLinkPending: false });
      }
      await queryClient.invalidateQueries({ queryKey: agentListKey(runtime) });
    },
    onError: () => toast.error(t("agents.open_failed"), { id: "agent-chat-link" }),
  });
  if (!runtime) return null;

  const toRow = (item: PersonalAgentDetail): AgentRow => ({
    key: item.agent.id,
    name: item.agent.name,
    agentId: item.agent.id,
    chat: agentChatForAgent(chats, runtime, runtime.workspaceId, item.agent.id),
    ownerName: item.role === "owner" ? undefined : firstName(item.owner?.name),
    role: item.role,
    needsAttention: item.openRequestCount > 0,
    working: item.routines.some((routine) => isActiveRun(routine.latestRun)),
  });
  const { listed, offered } = agentSidebarGroups(agents ?? []);
  const unopened = offered.map(toRow).filter((row) => !row.chat || !isStandingChat(row.chat));
  const sharedLabel = t("agents.shared_with_you", { count: unopened.length });
  const rows: AgentRow[] = [
    ...listed.map(toRow),
    ...offered.map(toRow).filter((row) => row.chat && isStandingChat(row.chat)),
    ...agentChatsInScope(chats, runtime)
      .filter((chat) => chat.workspaceId === runtime.workspaceId && chat.agentId === null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((chat) => ({ key: chat.sessionId, name: chat.agentName, agentId: null, chat })),
  ];
  const closeRename = () => setRenaming((current) => ({ ...current, open: false }));
  const saveRename = () => {
    const name = renaming.name.trim();
    if (!name) return;
    if (name === agents?.find((item) => item.agent.id === renaming.agentId)?.agent.name) return closeRename();
    rename.mutate({ runtime, agentId: renaming.agentId, name }, { onSuccess: closeRename });
  };
  const rowMenu = (row: AgentRow) => {
    const { agentId, name, role } = row;
    return agentId && role ? agentRowMenuActions(role, () => setRenaming({ open: true, agentId, name: name ?? "" })) : [];
  };

  return (
    <SidebarGroup data-agents-section className="pb-0 pt-4">
      <SidebarGroupContent>
        <div className="flex h-6 items-center pe-2 ps-2.5">
          <span className="text-[11px] font-light text-muted-foreground">{t("agents.section")}</span>
          <button
            type="button"
            data-agents-new
            className="ml-auto flex size-5 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            disabled={open.isPending}
            onClick={() => open.mutate(null)}
            aria-label={t("agents.new_label")}
            title={t("agents.new_label")}
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        <SidebarMenu>
          {rows.map((row) => {
            const actions = rowMenu(row);
            const button = (
              <SidebarMenuButton
                type="button"
                data-agent-row={row.agentId ?? "new"}
                data-agent-name={row.name ?? ""}
                isActive={row.chat !== null && row.chat.sessionId === runtime.selectedSessionId}
                tooltip={row.name ?? t("agents.new")}
                disabled={open.isPending}
                onClick={() => open.mutate(row)}
              >
                <AgentFace name={row.name} />
                <span className="min-w-0 flex-1 truncate">{row.name ?? t("agents.new")}</span>
                {row.ownerName ? <small className="max-w-20 truncate text-[11px] text-muted-foreground">{t("agents.row_from", { name: row.ownerName })}</small> : null}
                {row.needsAttention ? <span role="img" aria-label={t("agents.row_needs_attention")} className="size-1.5 shrink-0 rounded-full bg-amber-9" />
                  : row.working ? <span role="status" aria-label={t("agents.row_working")} className="size-1.5 shrink-0 motion-safe:animate-pulse rounded-full bg-blue-9" /> : null}
              </SidebarMenuButton>
            );
            return (
              <SidebarMenuItem key={row.key}>
                {actions.length > 0 ? <ActionContextMenu actions={actions} render={<div className="contents" />} contentClassName="w-48">{button}</ActionContextMenu> : button}
              </SidebarMenuItem>
            );
          })}
          {unopened.length > 0 && (
            <SidebarMenuItem>
              <Popover open={sharingOpen} onOpenChange={setSharingOpen}>
                <PopoverTrigger render={<SidebarMenuButton type="button" className="text-xs text-muted-foreground" disabled={open.isPending} data-agents-shared />}>
                  <span className="min-w-0 flex-1 truncate">{sharedLabel}</span>
                  <ChevronRight aria-hidden="true" />
                </PopoverTrigger>
                <PopoverContent side="inline-end" align="start" className="w-64 gap-0 rounded-2xl p-1.5">
                  <PopoverTitle className="sr-only">{sharedLabel}</PopoverTitle>
                  {unopened.map((row) => (
                    <Button key={row.key} type="button" variant="ghost" size="sm" className="h-9 justify-start px-2" data-agent-shared-offer={row.agentId} onClick={() => {
                      setSharingOpen(false);
                      open.mutate(row);
                    }}>
                      <AgentFace name={row.name} />
                      <span className="min-w-0 flex-1 truncate text-start">{row.name}</span>
                      {row.ownerName && <small className="max-w-20 truncate text-xs font-normal text-muted-foreground">{t("agents.row_from", { name: row.ownerName })}</small>}
                    </Button>
                  ))}
                </PopoverContent>
              </Popover>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
        <AgentRenameDialog
          open={renaming.open}
          name={renaming.name}
          busy={rename.isPending}
          onNameChange={(name) => setRenaming((current) => ({ ...current, name }))}
          onClose={closeRename}
          onSave={saveRename}
        />
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
