import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronRight, CornerDownRight, MoreHorizontal, Plus, Tag, Trash2 } from "lucide-react";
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
import { projectGroupsHeading, PublicPart } from "@openwork/ui/modules";
import { isSameWorkbenchSession } from "../chat/workbench-store";
import { useSidebarContext } from "./app-sidebar-provider";
import {
  chatGroupIndex, groupMembers, matchSections, readChatGroups, saveGroup, saveSectionLinks, sectionKey,
  type ChatGroup, type ChatGroupControls, type ChatSection, type GroupChat, type GroupEntry,
} from "./chat-groups";
import { useSessionManagementStore, type WorkspaceGroupState } from "./session-management-store";
import type { ParentSideChatIndex } from "./parent-side-chats";
import { sessionSelectionKey, useSessionSelectionStore } from "./session-selection-store";
import { SIDEBAR_HEADER_ICON_BUTTON, SidebarDisclosureChevron } from "./sidebar-lanes";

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
    return { ...index, key, readable: !!saved, sections: matchSections(index.groups) };
  }, [inventory, states, homeId, key, raw, sideChats]);
}

type SectionActions = (source: NonNullable<GroupEntry["project"]>, close: () => void) => ReactNode;

export function ChatGroupsSection({ controls, index, editor, setEditor, renderActions }: {
  renderActions: SectionActions;
  controls: ChatGroupControls;
  index: ReturnType<typeof useChatSections>;
  editor: GroupEntry | ChatSection | null;
  setEditor: (group: GroupEntry | ChatSection | null) => void;
}) {
  const { groups, sections, chats, key, readable } = index;
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const targets = controls.targets?.map(sessionSelectionKey) ?? [];
  const close = () => {
    setEditor(null);
    controls.select(null);
  };
  const create = () => setEditor(newChatGroup(targets));
  const save = (group: GroupEntry | ChatSection, label: string, links: string[]) => {
    if (!update(key, current => "sources" in group
      ? saveSectionLinks(current, group, links)
      : saveGroup(current, { id: group.id, label, links }))) return;
    setCollapsed(false);
    setExpanded(ids => [...new Set([...ids, sectionKey(label)])]);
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
  const edit = (section: ChatSection) => {
    const only = section.sources.length === 1 ? section.sources[0] : undefined;
    setEditor(only && !only.project ? only : section);
  };
  const createButton = (
    <PublicPart path="sidebar.projects.groups.create" value={{
      label: t("chat_groups.new"), Icon: Plus, empty: sections.length === 0, invoke: create,
    }}>
      {({ label, Icon, empty, invoke }) => empty
        ? <SidebarMenuButton onClick={invoke} className="ps-3 text-sm text-muted-foreground"><Icon />{label}</SidebarMenuButton>
        : <button type="button" className={cn("ms-auto", SIDEBAR_HEADER_ICON_BUTTON)} onClick={invoke}
            aria-label={label} title={label}><Icon className="size-3.5" /></button>}
    </PublicPart>
  );
  return <div data-chat-groups className="mt-3">
    {sections.length ? <div className="flex h-6 items-center pe-2 ps-3">
      <PublicPart path="sidebar.projects.groups.heading" value={{
        label: t("chat_groups.title"), Icon: ChevronRight, expanded: !collapsed, count: sections.length, invoke: () => setCollapsed(!collapsed),
      }}>
        {projectGroupsHeading}
      </PublicPart>
      {createButton}
    </div> : createButton}
    {!readable && <p role="alert" className="px-3 text-xs text-destructive">{t("chat_groups.storage_error")}</p>}
    {!collapsed && sections.length > 0 && <SidebarMenu>
      {sections.map(group => {
        const open = expanded.includes(group.key);
        const members = open ? groupMembers(group, chats) : [];
        return <SidebarMenuItem key={group.key}>
          <Collapsible open={open} onOpenChange={next => setExpanded(ids => next ? [...ids, group.key] : ids.filter(id => id !== group.key))}>
            <div className="group/collection flex items-center rounded-md pe-3 hover:bg-sidebar-accent focus-within:bg-sidebar-accent">
              <CollapsibleTrigger render={<SidebarMenuButton className="min-w-0 flex-1 gap-1.5 bg-transparent! ps-3 text-[13px]" />}>
                <PublicPart path="sidebar.projects.groups.item" value={{ expanded: open, sourceCount: group.sources.length }}>
                  <span className="min-w-0 truncate" title={group.label}>{group.label}</span>
                </PublicPart>
                <SidebarDisclosureChevron expanded={open} />
              </CollapsibleTrigger>
              <PublicPart path="sidebar.projects.groups.item.edit" value={{ label: t("chat_groups.edit"), Icon: MoreHorizontal, invoke: () => edit(group) }}>
                {({ label, Icon, invoke }) => <button type="button" className={cn(SIDEBAR_HEADER_ICON_BUTTON, "shrink-0 text-muted-foreground opacity-0 group-hover/collection:opacity-100 group-focus-within/collection:opacity-100 pointer-coarse:opacity-100")} onClick={invoke}
                  aria-label={`${label}: ${group.label}`} title={label}>
                  <Icon className="size-3.5" />
                </button>}
              </PublicPart>
            </div>
            <CollapsibleContent>
              {open && <SectionChats members={members} />}
              {open && !members.length && <PublicPart path="sidebar.projects.groups.item.empty" value={{
                label: t("chat_groups.add_chats"), Icon: Plus, invoke: () => edit(group),
              }}>
                {({ label, Icon, invoke }) => <SidebarMenuButton className="h-7 text-xs text-muted-foreground" onClick={invoke}>
                  <Icon />{label}
                </SidebarMenuButton>}
              </PublicPart>}
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenuItem>;
      })}
    </SidebarMenu>}
    {controls.targets && !editor && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{t("chat_groups.add")}</DialogTitle></DialogHeader>
        <div className="max-h-[50vh] overflow-y-auto">
          {sections.map(group => {
            const missing = targets.filter(id => !group.assigned.has(id) && !group.links.includes(id));
            return <Button key={group.key} variant="ghost" className="w-full justify-start"
              disabled={!missing.length} onClick={() => save(group, group.label, [...group.links, ...missing])}>
              <Tag /><span className="truncate">{group.label}</span>
              {!missing.length && <span className="ms-auto text-xs">{t("chat_groups.added")}</span>}
            </Button>;
          })}
          <Button variant="ghost" className="w-full justify-start" onClick={create}><Plus />{t("chat_groups.new")}</Button>
        </div>
      </DialogContent>
    </Dialog>}
    {editor && <GroupEditor key={"sources" in editor ? "section:" + editor.key : editor.id}
      group={editor} chats={chats} renderActions={renderActions} editPersonal={setEditor}
      close={close} save={(label, links) => save(editor, label, links)}
      remove={!("sources" in editor) && groups.some(group => group.id === editor.id) ? () => remove(editor) : undefined} />}
  </div>;
}

function SectionChats({ members }: { members: GroupChat[] }) {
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
    <span className="ms-auto max-w-[42%] truncate text-xs text-muted-foreground">{chat.project || t("projects.none")}</span>
  </SidebarMenuButton>);
}

function GroupEditor({ group, chats, close, save, remove, renderActions, editPersonal }: {
  group: GroupEntry | ChatSection;
  chats: ReadonlyMap<string, GroupChat>;
  close: () => void;
  save: (label: string, links: string[]) => void;
  remove?: () => void;
  renderActions: SectionActions;
  editPersonal: (group: GroupEntry) => void;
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
      <DialogHeader><DialogTitle>{"sources" in group ? group.label : remove ? t("chat_groups.edit") : t("chat_groups.new")}</DialogTitle></DialogHeader>
      <form className="grid min-w-0 gap-4" onSubmit={event => {
        event.preventDefault();
        if (label.trim()) save(label, [...links]);
      }}>
        {"sources" in group ? <div className="grid max-h-32 gap-1 overflow-y-auto">
          {group.sources.map(source => <div key={source.id} className="flex items-center gap-2 text-sm">
            <span className="me-auto min-w-0 truncate">{source.project?.name ?? t("chat_groups.personal")}</span>
            {source.project ? renderActions(source.project, close) : <Button type="button" variant="ghost" size="xs"
              onClick={() => editPersonal(source)}>{t("chat_groups.edit")}</Button>}
          </div>)}
        </div>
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
          {remove && <Button type="button" variant="ghost" className="me-auto text-destructive" onClick={remove}>
            <Trash2 />{t("chat_groups.remove")}
          </Button>}
          <DialogClose render={<Button type="button" variant="ghost" />}>{t("common.cancel")}</DialogClose>
          <Button type="submit" disabled={!label.trim()}>{remove || "sources" in group ? t("common.save") : t("chat_groups.create")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
