import { useMemo, useState, useSyncExternalStore } from "react";
import { CornerDownRight, MoreHorizontal, Plus, Tag, Trash2 } from "lucide-react";
import { markFeatureUsed } from "@/app/lib/den";
import type { WorkspaceSessionGroup } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { isSameWorkbenchSession } from "../chat/workbench-store";
import { useSidebarContext } from "./app-sidebar-provider";
import {
  chatGroupIndex, groupMembers, projectSections, readChatGroups, saveGroup,
  type ChatGroup, type ChatGroupControls, type GroupChat, type GroupEntry,
} from "./chat-groups";
import { useSessionManagementStore, type WorkspaceGroupState } from "./session-management-store";
import type { ParentSideChatIndex } from "./parent-side-chats";
import { sessionSelectionKey, useSessionSelectionStore } from "./session-selection-store";
import { SIDEBAR_HEADER_ICON_BUTTON, SIDEBAR_SECTION_LABEL, SidebarDisclosureChevron } from "./sidebar-lanes";

const changed = "openwork:chat-groups";
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

function snapshot(key: string) {
  try { return localStorage.getItem(key); }
  catch { return undefined; }
}

function update(key: string, change: (groups: ChatGroup[]) => ChatGroup[]) {
  try {
    const groups = readChatGroups(localStorage.getItem(key));
    if (!groups) throw new Error();
    localStorage.setItem(key, JSON.stringify(change(groups)));
  } catch {
    toast.error(t("chat_groups.storage_error"));
    return false;
  }
  window.dispatchEvent(new Event(changed));
  markFeatureUsed("chatAndProjects");
  return true;
}

export function newChatGroup(links: string[] = []): GroupEntry {
  return { id: crypto.randomUUID(), label: "", links, assigned: new Set() };
}

export function useChatSections(
  scope: string | undefined,
  inventory: readonly WorkspaceSessionGroup[],
  states: Record<string, WorkspaceGroupState>,
  homeId?: string,
  sideChats?: ParentSideChatIndex,
) {
  const key = `openwork.chat-groups.v1:${scope}`;
  const raw = useSyncExternalStore(subscribe, () => scope ? snapshot(key) : null, () => null);
  return useMemo(() => {
    const saved = raw === undefined ? null : readChatGroups(raw);
    const index = chatGroupIndex(inventory, states, homeId, saved ?? [], sideChats);
    return { ...index, key, readable: !!saved, byProject: projectSections(index) };
  }, [inventory, states, homeId, key, raw, sideChats]);
}

export function ChatGroupsSection({ controls, index, editor, setEditor }: {
  controls: ChatGroupControls;
  index: ReturnType<typeof useChatSections>;
  editor: GroupEntry | null;
  setEditor: (group: GroupEntry | null) => void;
}) {
  const { groups, chats, key, readable } = index;
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const targets = controls.targets?.map(sessionSelectionKey) ?? [];
  const close = () => {
    setEditor(null);
    controls.select(null);
  };
  const create = () => setEditor(newChatGroup(targets));
  const save = (group: ChatGroup) => {
    if (!update(key, current => saveGroup(current, group))) return;
    setCollapsed(false);
    setExpanded(ids => [...new Set([...ids, group.id])]);
    if (controls.targets) useSessionSelectionStore.getState().clear();
    close();
  };
  const remove = (group: GroupEntry) => {
    if (!update(key, current => current.filter(item => item.id !== group.id))) return;
    close();
    toast.success(t("chat_groups.removed", { name: group.label }), {
      action: { label: t("common.undo"), onClick: () => { update(key, current => saveGroup(current, group)); } },
    });
  };
  return <div data-chat-groups className="mt-3">
    {groups.length ? <div className="flex h-6 items-center pe-2 ps-3">
      <button type="button" className={cn(SIDEBAR_SECTION_LABEL, "flex items-center gap-1 hover:text-foreground")}
        aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        {t("chat_groups.title")}
        <SidebarDisclosureChevron expanded={!collapsed} />
      </button>
      <button type="button" className={cn("ms-auto", SIDEBAR_HEADER_ICON_BUTTON)} onClick={create}
        aria-label={t("chat_groups.new")} title={t("chat_groups.new")}><Plus className="size-3.5" /></button>
    </div> : <SidebarMenuButton onClick={create} className="ps-3 text-sm text-muted-foreground">
      <Plus />{t("chat_groups.new")}
    </SidebarMenuButton>}
    {!readable && <p role="alert" className="px-3 text-xs text-destructive">{t("chat_groups.storage_error")}</p>}
    {!collapsed && groups.length > 0 && <SidebarMenu>
      {groups.map(group => {
        const open = expanded.includes(group.id);
        const members = open ? groupMembers(group, chats) : [];
        return <SidebarMenuItem key={group.id}>
          <Collapsible open={open} onOpenChange={next => setExpanded(ids => next ? [...ids, group.id] : ids.filter(id => id !== group.id))}>
            <div className="group/collection flex items-center rounded-md pe-3 hover:bg-sidebar-accent focus-within:bg-sidebar-accent">
              <CollapsibleTrigger render={<SidebarMenuButton className="min-w-0 flex-1 gap-1.5 bg-transparent! ps-3 text-[13px]" />}>
                <span className="min-w-0 truncate" title={[group.label, group.folder].filter(Boolean).join(" · ")}>{group.label}</span>
                <SidebarDisclosureChevron expanded={open} />
                {group.folder && <span className="ms-auto max-w-[45%] truncate text-xs text-muted-foreground">{group.folder}</span>}
              </CollapsibleTrigger>
              <button type="button" className={cn(SIDEBAR_HEADER_ICON_BUTTON, "shrink-0 text-muted-foreground opacity-0 group-hover/collection:opacity-100 group-focus-within/collection:opacity-100 pointer-coarse:opacity-100")} onClick={() => setEditor(group)}
                aria-label={`${t("chat_groups.edit")}: ${group.label}`} title={t("chat_groups.edit")}>
                <MoreHorizontal className="size-3.5" />
              </button>
            </div>
            <CollapsibleContent>
              {open && <SectionChats members={members} showLocation />}
              {!members.length && <SidebarMenuButton className="h-7 text-xs text-muted-foreground" onClick={() => setEditor(group)}>
                <Plus />{t("chat_groups.add_chats")}
              </SidebarMenuButton>}
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenuItem>;
      })}
    </SidebarMenu>}
    {controls.targets && !editor && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{t("chat_groups.add")}</DialogTitle></DialogHeader>
        <div className="max-h-[50vh] overflow-y-auto">
          {groups.map(group => {
            const missing = targets.filter(id => !group.assigned.has(id) && !group.links.includes(id));
            return <Button key={group.id} variant="ghost" className="w-full justify-start"
              disabled={!missing.length} onClick={() => save({ ...group, links: [...group.links, ...missing] })}>
              <Tag /><span className="truncate">{group.label}</span>
              {group.folder && <span className="truncate text-xs text-muted-foreground">{group.folder}</span>}
              {!missing.length && <span className="ms-auto text-xs">{t("chat_groups.added")}</span>}
            </Button>;
          })}
          <Button variant="ghost" className="w-full justify-start" onClick={create}><Plus />{t("chat_groups.new")}</Button>
        </div>
      </DialogContent>
    </Dialog>}
    {editor && <GroupEditor group={editor} chats={chats} existing={groups.some(item => item.id === editor.id)}
      close={close} save={save} remove={() => remove(editor)} />}
  </div>;
}

export function SectionChats({ members, showLocation }: { members: GroupChat[]; showLocation?: boolean }) {
  const ctx = useSidebarContext();
  const focused = members.find(chat => isSameWorkbenchSession(ctx.sideChatDisclosure?.focusedPane, chat));
  return members.map(chat => <SidebarMenuButton key={chat.key} className="ps-3 text-[13px]" title={[chat.title, chat.location].filter(Boolean).join(" · ")}
    isActive={focused ? chat === focused : ctx.selectedWorkspaceId === chat.workspaceId && ctx.selectedSessionId === chat.sessionId}
    onClick={() => {
      useSessionSelectionStore.getState().clear();
      useSessionManagementStore.getState().clearUnread(chat.sessionId);
      if (chat.parentId && ctx.sideChatDisclosure) {
        ctx.sideChatDisclosure.onOpen(chat.workspaceId, chat.parentId, { id: chat.sessionId, title: chat.title });
      } else ctx.onOpenSession(chat.workspaceId, chat.sessionId);
    }}>
    <span className={cn("min-w-0 truncate", chat.parentId && "ps-5")}>{chat.title}</span>
    {showLocation && chat.location && <span className="ms-auto max-w-[42%] truncate text-xs text-muted-foreground">{chat.location}</span>}
  </SidebarMenuButton>);
}

function GroupEditor({ group, existing, chats, close, save, remove }: {
  group: GroupEntry;
  existing: boolean;
  chats: ReadonlyMap<string, GroupChat>;
  close: () => void;
  save: (next: ChatGroup) => void;
  remove: () => void;
}) {
  const [label, setLabel] = useState(group.label);
  const [links, setLinks] = useState(new Set(group.links));
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    const original = new Set([...group.links, ...group.assigned]);
    return Array.from(chats.values()).filter(chat => `${chat.title} ${chat.location}`.toLowerCase().includes(term))
      .sort((a, b) => Number(original.has(b.key)) - Number(original.has(a.key)));
  }, [chats, group, query]);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader><DialogTitle>{existing ? t("chat_groups.edit") : t("chat_groups.new")}</DialogTitle></DialogHeader>
      <form className="grid min-w-0 gap-4" onSubmit={event => {
        event.preventDefault();
        if (label.trim()) save({ id: group.id, label, links: [...links] });
      }}>
        {group.folder ? <p className="text-sm">{t("chat_groups.linked", { name: group.label, folder: group.folder })}</p>
          : <Input autoFocus required maxLength={120} value={label} onChange={event => setLabel(event.target.value)}
            placeholder={t("chat_groups.name")} aria-label={t("chat_groups.name")} />}
        {chats.size > 0 && <div className="grid min-w-0 gap-2">
          <Input type="search" placeholder={t("chat_groups.find")} aria-label={t("chat_groups.find")}
            value={query} onChange={event => { setQuery(event.target.value); setLimit(100); }} />
          <div className="max-h-[38vh] overflow-y-auto">
            {matches.slice(0, limit).map(chat => <label key={chat.key} className="flex items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-accent">
              <Checkbox checked={group.assigned.has(chat.key) || links.has(chat.key)} disabled={group.assigned.has(chat.key)}
                onCheckedChange={checked => {
                  const next = new Set(links);
                  if (checked) next.add(chat.key);
                  else next.delete(chat.key);
                  setLinks(next);
                }} />
              {chat.parentId && <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              {chat.location && <span className="max-w-[40%] truncate text-xs text-muted-foreground" title={chat.location}>{chat.location}</span>}
            </label>)}
            {matches.length > limit && <Button type="button" variant="ghost" onClick={() => setLimit(limit + 100)}>{t("text_activity.show_more")}</Button>}
            {!matches.length && <p className="p-2 text-sm text-muted-foreground">{t("session.palette_no_matches")}</p>}
          </div>
        </div>}
        <DialogFooter>
          {existing && !group.folder && <Button type="button" variant="ghost" className="me-auto text-destructive" onClick={remove}>
            <Trash2 />{t("chat_groups.remove")}
          </Button>}
          <DialogClose render={<Button type="button" variant="ghost" />}>{t("common.cancel")}</DialogClose>
          <Button type="submit" disabled={!label.trim()}>{existing ? t("common.save") : t("chat_groups.create")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
