import type { PersonalAgentDetail, PersonalAgentRole } from "@openwork/types/den/personal-agents";
import { useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { ActionContextMenu } from "@/components/ui/action-context-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { standingChatSessionId } from "./agent-chat-mode";
import { agentChatForAgent, agentChatsInScope, agentOrderKey, isStandingChat, useAgentChatStore, type AgentChat } from "./agent-chat-store";
import { AgentDeleteDialog, agentRowMenuActions, useDeleteAgent } from "./agent-delete";
import { AgentFace } from "./agent-face";
import { AgentRenameDialog, useRenameAgent } from "./agent-rename";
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
type DropTarget = { key: string; after: boolean };

const AGENT_DRAG_TYPE = "application/x-openwork-agent-row";

export function agentSidebarGroups<T extends { listed?: boolean; agent: Pick<PersonalAgentDetail["agent"], "state"> }>(agents: readonly T[]) {
  const active = agents.filter((item) => item.agent.state === "active");
  return { listed: active.filter((item) => item.listed !== false), offered: active.filter((item) => item.listed === false) };
}

export function orderAgentRows<T extends { key: string }>(rows: readonly T[], saved: readonly string[]): T[] {
  const rank = new Map(saved.map((key, index) => [key, index]));
  const known = rows.filter((row) => rank.has(row.key)).sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
  return [...known, ...rows.filter((row) => !rank.has(row.key))];
}

export function moveAgentRow(keys: readonly string[], source: string, target: string, after: boolean): string[] {
  if (source === target || !keys.includes(source) || !keys.includes(target)) return [...keys];
  const next = keys.filter((key) => key !== source);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source);
  return next;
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
  const [deleting, setDeleting] = useState<RenameState>({ open: false, agentId: "", name: "" });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const rename = useRenameAgent();
  const remove = useDeleteAgent();
  const runtime = useAgentsRuntime();
  const chats = useAgentChatStore((state) => state.chats);
  const savedOrder = useAgentChatStore((state) => runtime ? state.order[agentOrderKey(runtime)] : undefined);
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
  const rows: AgentRow[] = orderAgentRows([
    ...listed.map(toRow),
    ...offered.map(toRow).filter((row) => row.chat && isStandingChat(row.chat)),
    ...agentChatsInScope(chats, runtime)
      .filter((chat) => chat.workspaceId === runtime.workspaceId && chat.agentId === null)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((chat) => ({ key: chat.sessionId, name: chat.agentName, agentId: null, chat })),
  ], savedOrder ?? []);
  const closeRename = () => setRenaming((current) => ({ ...current, open: false }));
  const saveRename = () => {
    const name = renaming.name.trim();
    if (!name) return;
    if (name === agents?.find((item) => item.agent.id === renaming.agentId)?.agent.name) return closeRename();
    rename.mutate({ runtime, agentId: renaming.agentId, name }, { onSuccess: closeRename });
  };
  const closeDelete = () => setDeleting((current) => ({ ...current, open: false }));
  const confirmDelete = () => remove.mutate({ runtime, agentId: deleting.agentId, name: deleting.name }, { onSuccess: closeDelete });
  const rowMenu = (row: AgentRow) => {
    const { agentId, name, role } = row;
    return agentId && role ? agentRowMenuActions(role, {
      onRename: () => setRenaming({ open: true, agentId, name: name ?? "" }),
      onDelete: () => setDeleting({ open: true, agentId, name: name ?? "" }),
    }) : [];
  };
  const endDrag = () => {
    setDragging(null);
    setDropTarget(null);
  };
  const dropSide = (event: DragEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientY >= bounds.top + bounds.height / 2;
  };
  const dragProps = (row: AgentRow) => ({
    draggable: rows.length > 1,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData(AGENT_DRAG_TYPE, row.key);
      event.dataTransfer.effectAllowed = "move";
      setDragging(row.key);
    },
    onDragEnd: endDrag,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!dragging || dragging === row.key || !event.dataTransfer.types.includes(AGENT_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const after = dropSide(event);
      if (dropTarget?.key !== row.key || dropTarget.after !== after) setDropTarget({ key: row.key, after });
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
        setDropTarget((current) => current?.key === row.key ? null : current);
      }
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const source = event.dataTransfer.getData(AGENT_DRAG_TYPE);
      endDrag();
      if (!source || source === row.key) return;
      event.preventDefault();
      useAgentChatStore.getState().reorder(runtime, moveAgentRow(rows.map((item) => item.key), source, row.key, dropSide(event)));
    },
  });

  return (
    <SidebarGroup data-agents-section className="pb-0 pt-4">
      <SidebarGroupContent>
        <div className="flex h-6 items-center pe-2 ps-2.5">
          <PublicPart path="agents.sidebar.heading" value={{ label: t("agents.section") }}>
            {({ label }) => (
              <span className="text-[11px] font-light text-muted-foreground">{label}</span>
            )}
          </PublicPart>
          <PublicPart path="agents.sidebar.create" value={{ label: t("agents.new_label"), Icon: Plus, disabled: open.isPending }}>
            {({ label, Icon, disabled }) => (
              <button
                type="button"
                data-agents-new
                className="ml-auto flex size-5 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                disabled={disabled}
                onClick={() => open.mutate(null)}
                aria-label={label}
                title={label}
              >
                <Icon className="size-3.5" />
              </button>
            )}
          </PublicPart>
        </div>
        <SidebarMenu>
          {rows.map((row) => {
            const actions = rowMenu(row);
            const selected = row.chat !== null && row.chat.sessionId === runtime.selectedSessionId;
            const button = (
              <PublicPart path="agents.sidebar.row" value={{ selected, disabled: open.isPending, working: Boolean(row.working), needsAttention: Boolean(row.needsAttention) }}>
                <SidebarMenuButton
                  type="button"
                  data-agent-row={row.agentId ?? "new"}
                  data-agent-name={row.name ?? ""}
                  isActive={selected}
                  tooltip={row.name ?? t("agents.new")}
                  disabled={open.isPending}
                  onClick={() => open.mutate(row)}
                >
                  <PublicPart path="agents.sidebar.row.avatar" value={{ selected, compact: true }}>
                    {({ compact }) => <AgentFace name={row.name} size={compact ? "sm" : "md"} />}
                  </PublicPart>
                  <span className="min-w-0 flex-1 truncate">{row.name ?? t("agents.new")}</span>
                  {row.ownerName ? <small className="max-w-20 truncate text-[11px] text-muted-foreground">{t("agents.row_from", { name: row.ownerName })}</small> : null}
                  {row.needsAttention ? <span role="img" aria-label={t("agents.row_needs_attention")} className="size-1.5 shrink-0 rounded-full bg-amber-9" />
                    : row.working ? <span role="status" aria-label={t("agents.row_working")} className="size-1.5 shrink-0 motion-safe:animate-pulse rounded-full bg-blue-9" /> : null}
                </SidebarMenuButton>
              </PublicPart>
            );
            return (
              <SidebarMenuItem
                key={row.key}
                {...dragProps(row)}
                data-agent-drag-row={row.key}
                data-agent-drop-position={dropTarget?.key === row.key ? (dropTarget.after ? "after" : "before") : undefined}
                className={cn(
                  dropTarget?.key === row.key && "before:pointer-events-none before:absolute before:inset-x-0 before:z-10 before:h-px before:bg-primary",
                  dropTarget?.key === row.key && (dropTarget.after ? "before:bottom-0" : "before:top-0"),
                  dragging === row.key && "opacity-40",
                )}
              >
                {actions.length > 0 ? <ActionContextMenu actions={actions} render={<div className="contents" />} contentClassName="w-48">{button}</ActionContextMenu> : button}
              </SidebarMenuItem>
            );
          })}
          {unopened.length > 0 && (
            <SidebarMenuItem>
              <Popover open={sharingOpen} onOpenChange={setSharingOpen}>
                <PublicPart path="agents.sidebar.shared" value={{ label: sharedLabel, Icon: ChevronRight, disabled: open.isPending }}>
                  {({ label, Icon, disabled }) => (
                    <PopoverTrigger render={<SidebarMenuButton type="button" className="text-xs text-muted-foreground" disabled={disabled} data-agents-shared />}>
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      <Icon aria-hidden="true" />
                    </PopoverTrigger>
                  )}
                </PublicPart>
                <PopoverContent side="inline-end" align="start" className="w-64 gap-0 rounded-2xl p-1.5">
                  <PopoverTitle className="sr-only">{sharedLabel}</PopoverTitle>
                  {unopened.map((row) => (
                    <PublicPart key={row.key} path="agents.sidebar.offer" value={{ disabled: false }}>
                      <Button type="button" variant="ghost" size="sm" className="h-9 justify-start px-2" data-agent-shared-offer={row.agentId} onClick={() => {
                        setSharingOpen(false);
                        open.mutate(row);
                      }}>
                        <AgentFace name={row.name} />
                        <span className="min-w-0 flex-1 truncate text-start">{row.name}</span>
                        {row.ownerName && <small className="max-w-20 truncate text-xs font-normal text-muted-foreground">{t("agents.row_from", { name: row.ownerName })}</small>}
                      </Button>
                    </PublicPart>
                  ))}
                </PopoverContent>
              </Popover>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
        <AgentDeleteDialog
          open={deleting.open}
          name={deleting.name}
          busy={remove.isPending}
          onClose={closeDelete}
          onDelete={confirmDelete}
        />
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
