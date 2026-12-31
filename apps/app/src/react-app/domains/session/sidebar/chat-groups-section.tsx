import { Fragment, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronRight, CornerDownRight, MoreHorizontal, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { markFeatureUsed } from "@/app/lib/den";
import type { WorkspaceSessionGroup } from "@/app/types";
import { ActionContextMenu } from "@/components/ui/action-context-menu";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  SidebarGroup, SidebarMenuButton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { projectGroupsHeading, PublicPart } from "@openwork/ui/modules";
import { useSidebarContext } from "./app-sidebar-provider";
import {
  chatGroupIndex, groupMembers, inSection, matchSections, planSectionMove, readChatGroups, restoreSectionLinks,
  saveGroup, saveSectionLinks, sectionKey,
  type ChatGroup, type ChatGroupControls, type ChatSection, type GroupChat, type GroupEntry,
} from "./chat-groups";
import { useSessionManagementStore, type WorkspaceGroupState } from "./session-management-store";
import type { ParentSideChatIndex } from "./parent-side-chats";
import type { FeedEntry } from "./session-feed";
import { SessionDropZone, SessionSectionContext, type DraggedSession } from "./session-reorder";
import { OUTCOME_DOT_NEEDS_ACTION, OUTCOME_DOT_UNREAD } from "./session-row-controls";
import { sessionSelectionKey, useSessionSelectionStore, type SessionSelectionRef } from "./session-selection-store";
import { SIDEBAR_HEADER_ICON_BUTTON, SIDEBAR_SECTION_LABEL, SidebarDisclosureChevron } from "./sidebar-lanes";
import { isNeedsAttentionSessionStatus, MAX_SESSIONS_PREVIEW } from "./utils";

const changed = "openwork:chat-groups";
const HEADING_CONTROL = "shrink-0 opacity-0 group-hover/heading:opacity-100 group-has-focus-visible/heading:opacity-100 pointer-coarse:opacity-100";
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

export function linkCreatedChat(scope: string, sectionId: string, workspaceId: string, sessionId: string) {
  update(`openwork.chat-groups.v1:${scope}`, groups => {
    const group = groups.find(item => item.id === sectionId && !item.id.startsWith("folder:"));
    if (!group) return groups;
    return saveGroup(groups, { ...group, links: [...group.links, sessionSelectionKey({ workspaceId, sessionId })] });
  });
}

export function relinkMovedSession(
  scope: string | undefined,
  from: SessionSelectionRef,
  to: SessionSelectionRef,
) {
  if (!scope) return;
  const key = `openwork.chat-groups.v1:${scope}`;
  const previous = sessionSelectionKey(from);
  const next = sessionSelectionKey(to);
  const saved = readChatGroups(snapshot(key) ?? null);
  if (!saved?.some((group) => group.links.includes(previous))) return;
  update(key, (groups) => groups.map((group) => group.links.includes(previous)
    ? { ...group, links: [...group.links.filter((item) => item !== previous), next] }
    : group));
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

type SectionRows = {
  entries: readonly FeedEntry[];
  renderChat: (entry: FeedEntry) => ReactNode;
  renderSideChat: (chat: GroupChat) => ReactNode;
};

const draggedKey = (session: DraggedSession) => sessionSelectionKey({ workspaceId: session.workspaceId, sessionId: session.id });

function draggedKeys(session: DraggedSession) {
  const key = draggedKey(session);
  const selected = useSessionSelectionStore.getState().selected.map(sessionSelectionKey);
  return selected.length > 1 && selected.includes(key) ? selected : [key];
}

export function moveChats({ key, chats }: Pick<ReturnType<typeof useChatSections>, "key" | "chats">, keys: readonly string[],
  move: { leave: readonly ChatSection[]; join?: ChatSection }, notice: string) {
  const plan = planSectionMove(chats, keys, move);
  const before = readChatGroups(snapshot(key) ?? null) ?? [];
  if (!update(key, plan.links)) return;
  const { assignGroup } = useSessionManagementStore.getState();
  for (const chat of plan.assignments) assignGroup(chat.workspaceId, chat.sessionId, chat.next);
  useSessionSelectionStore.getState().clear();
  if (!plan.left) return;
  toast.success(notice, { id: "chat-section-move", action: { label: t("common.undo"), onClick: () => {
    if (!update(key, saved => restoreSectionLinks(saved, before, keys))) return;
    for (const chat of plan.assignments) assignGroup(chat.workspaceId, chat.sessionId, chat.previous);
  } } });
}

export function RecentChatsDropZone({ index, filed, children }: {
  index: ReturnType<typeof useChatSections>;
  filed: ReadonlySet<string>;
  children: ReactNode;
}) {
  return <SessionDropZone data-recent-chats accepts={session => filed.has(draggedKey(session))}
    onDropSession={session => moveChats(index, draggedKeys(session), { leave: index.sections }, t("chat_groups.moved", { name: t("projects.recent") }))}>
    <PublicPart path="sidebar.projects.recent.drop" value={{ hasFiled: filed.size > 0 }}>
      {children}
    </PublicPart>
  </SessionDropZone>;
}

export function ChatGroupsSection({ controls, index, editor, setEditor, renderActions, ...rows }: SectionRows & {
  renderActions: SectionActions;
  renderDraft: (workspaceId: string, groupId?: string, sectionId?: string) => ReactNode;
  controls: ChatGroupControls;
  index: ReturnType<typeof useChatSections>;
  editor: GroupEntry | ChatSection | null;
  setEditor: (group: GroupEntry | ChatSection | null) => void;
}) {
  const { groups, sections, chats, key, readable } = index;
  const [renaming, setRenaming] = useState<GroupEntry | null>(null);
  const closed = useSessionManagementStore(state => state.collapsedSectionKeys);
  const setClosed = useSessionManagementStore(state => state.setSectionCollapsed);
  const targets = controls.targets?.map(sessionSelectionKey) ?? [];
  const close = () => {
    setEditor(null);
    setRenaming(null);
    controls.select(null);
  };
  const create = () => setEditor(newChatGroup());
  const save = (group: GroupEntry | ChatSection, label: string, links: string[]) => {
    if (!update(key, current => "sources" in group
      ? saveSectionLinks(current, group, links)
      : saveGroup(current, { id: group.id, label, links }))) return;
    setClosed(sectionKey(label), false);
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
  const personalList = ({ sources: [first, ...others] }: ChatSection) => first && !others.length && !first.project ? first : undefined;
  const edit = (section: ChatSection) => setEditor(personalList(section) ?? section);
  const menu = (section: ChatSection): MenuAction[] => {
    const personal = personalList(section);
    if (!personal) return [{ type: "item", id: "edit", label: t("chat_groups.edit"), icon: <Pencil className="size-4" />, onSelect: () => edit(section) }];
    return [
      { type: "item", id: "rename", label: t("chat_groups.rename"), icon: <Pencil className="size-4" />, onSelect: () => setRenaming(personal) },
      { type: "item", id: "add-chats", label: t("chat_groups.add_chats"), icon: <Plus className="size-4" />, onSelect: () => edit(section) },
      { type: "separator" },
      { type: "item", id: "remove", label: t("chat_groups.remove"), icon: <Trash2 className="size-4" />, variant: "destructive", onSelect: () => remove(personal) },
    ];
  };
  const { onCreateTaskInWorkspace } = useSidebarContext();
  const createSection: MenuAction = { type: "item", id: "new-section", label: t("chat_groups.new"), icon: <Plus className="size-4" />, onSelect: create };
  const anyOpen = sections.some(section => !closed.includes(section.key));
  return <div data-chat-groups>
    <SidebarGroup className="items-start px-3 pt-4 empty:hidden">
      {sections.length > 0 && <PublicPart path="sidebar.projects.groups.heading" value={{
        label: "", Icon: ChevronRight, expanded: anyOpen, count: sections.length,
        invoke: () => sections.forEach(section => setClosed(section.key, anyOpen)),
      }}>
        {projectGroupsHeading}
      </PublicPart>}

      {!readable && <p role="alert" className="text-xs text-destructive">{t("chat_groups.storage_error")}</p>}
    </SidebarGroup>
    {sections.map(section => {
      const members = groupMembers(section, chats);
      const project = section.sources.find(source => source.project)?.project;
      const first = members.find(chat => chat.workspaceId !== controls.homeId || chat.groupId) ?? members[0];
      const workspaceId = project?.workspaceId ?? first?.workspaceId ?? controls.homeId;
      const groupId = project?.group.id ?? first?.groupId;
      const sectionId = project ? undefined : section.sources[0]?.id;
      const startChat = () => {
        if (!workspaceId) return;
        setClosed(section.key, false);
        onCreateTaskInWorkspace(workspaceId, groupId, sectionId);
      };
      const open = !closed.includes(section.key);
      const drop = (session: DraggedSession) => {
        setClosed(section.key, false);
        moveChats(index, draggedKeys(session), { leave: sections.filter(item => item.key === session.section), join: section },
          t("chat_groups.moved", { name: section.label }));
      };
      return <SidebarGroup key={section.key} className="pb-0 pt-4">
        <SessionDropZone data-chat-section={section.key} className="rounded-md data-session-drop-target:bg-sidebar-accent" accepts={session => !inSection(section, draggedKey(session))} onDropSession={drop}>
          <Collapsible open={open} onOpenChange={next => setClosed(section.key, !next)}>
            <ActionContextMenu actions={[createSection, { type: "separator" }, ...menu(section)]} render={<div className="group/heading flex h-6 items-center pe-2 ps-3" />}>
              <CollapsibleTrigger className={cn(SIDEBAR_SECTION_LABEL, "flex h-6 min-w-0 flex-1 items-center gap-1 text-start hover:text-foreground")}>
                <PublicPart path="sidebar.projects.groups.item" value={{ expanded: open, sourceCount: section.sources.length }}>
                  <span className="min-w-0 truncate" title={section.label}>{section.label}</span>
                </PublicPart>
                {members.length > 0 && <span className={open ? HEADING_CONTROL : undefined}><SidebarDisclosureChevron expanded={open} /></span>}
                {!open && <SectionAttention chats={members} />}
              </CollapsibleTrigger>
              <PublicPart path="sidebar.projects.groups.item.edit" value={{ label: t("chat_groups.edit"), Icon: MoreHorizontal, invoke: () => edit(section) }}>
                {({ label, Icon, invoke }) => <button type="button" className={cn(SIDEBAR_HEADER_ICON_BUTTON, HEADING_CONTROL)} onClick={invoke}
                  aria-label={`${label}: ${section.label}`} title={label}>
                  <Icon className="size-3.5" />
                </button>}
              </PublicPart>
              <PublicPart path="sidebar.projects.groups.create" value={{ label: t("projects.new_chat"), Icon: Plus, empty: !members.length, invoke: startChat }}>
                {({ label, Icon, invoke }) => <button type="button" className={cn(SIDEBAR_HEADER_ICON_BUTTON, HEADING_CONTROL)}
                  disabled={!workspaceId} onClick={invoke} aria-label={`${label}: ${section.label}`} title={label}><Icon className="size-3.5" /></button>}
              </PublicPart>
            </ActionContextMenu>
            <CollapsibleContent>
              {open && <SessionSectionContext.Provider value={{
                key: section.key,
                contains: session => inSection(section, draggedKey(session)),
                remove: session => moveChats(index, [draggedKey(session)], { leave: [section] }, t("chat_groups.chat_removed", { name: section.label })),
              }}>
                <SidebarMenuSub className="empty:hidden">
                  {project ? section.sources.map(source => source.project && <Fragment key={source.id}>
                    {rows.renderDraft(source.project.workspaceId, source.project.group.id)}
                  </Fragment>) : workspaceId && rows.renderDraft(workspaceId, groupId, sectionId)}
                </SidebarMenuSub>
                {members.length > 0 && <SectionChats section={section} members={members} {...rows} />}
              </SessionSectionContext.Provider>}
            </CollapsibleContent>
          </Collapsible>
          {members.length === 0 && <PublicPart path="sidebar.projects.groups.item.empty" value={{ label: "", Icon: Plus, invoke: () => edit(section) }}>
            {({ label, Icon, invoke }) => label ? <SidebarMenuButton className="h-7 ps-7 pe-3 text-[13px] text-muted-foreground" onClick={invoke}>
              <Icon />{label}
            </SidebarMenuButton> : null}
          </PublicPart>}
        </SessionDropZone>
      </SidebarGroup>;
    })}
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
          {!sections.length && <p className="text-sm text-muted-foreground">{t("chat_groups.none")}</p>}
        </div>
      </DialogContent>
    </Dialog>}
    {editor && (!("sources" in editor) && !groups.some(group => group.id === editor.id)
      ? <SectionName kind="create" close={close} save={label => save(editor, label, editor.links)} />
      : <GroupEditor key={"sources" in editor ? "section:" + editor.key : editor.id}
        group={editor} chats={chats} renderActions={renderActions} editPersonal={setEditor}
        close={close} save={(label, links) => save(editor, label, links)}
        remove={"sources" in editor ? undefined : () => remove(editor)} />)}
    {renaming && <SectionName kind="rename" initial={renaming.label} close={close} save={label => save(renaming, label, renaming.links)} />}
  </div>;
}

function SectionChats({ section, members, entries, renderChat, renderSideChat }: {
  section: ChatSection;
  members: readonly GroupChat[];
  entries: readonly FeedEntry[];
  renderChat: SectionRows["renderChat"];
  renderSideChat: SectionRows["renderSideChat"];
}) {
  const { sideChatDisclosure } = useSidebarContext();
  const [limit, setLimit] = useState(MAX_SESSIONS_PREVIEW);
  const keys = new Set([...section.assigned, ...section.links]);
  const rows = entries.flatMap(entry => {
    const key = sessionSelectionKey({ workspaceId: entry.group.workspace.id, sessionId: entry.session.id });
    return keys.has(key) ? [{ key, row: () => renderChat(entry) }] : [];
  });
  for (const chat of members) {
    if (!chat.parentId) continue;
    const parent = { workspaceId: chat.workspaceId, sessionId: chat.parentId };
    if (keys.has(sessionSelectionKey(parent)) && sideChatDisclosure?.isExpanded(parent.workspaceId, parent.sessionId)) continue;
    rows.push({ key: chat.key, row: () => renderSideChat(chat) });
  }
  return <SidebarMenuSub>
    {rows.slice(0, limit).map(({ key, row }) => <Fragment key={key}>{row()}</Fragment>)}
    {rows.length > limit && <SidebarMenuSubItem>
      <PublicPart path="sidebar.projects.groups.item.showMore" value={{
        label: t("workspace_list.show_more", { count: Math.min(MAX_SESSIONS_PREVIEW, rows.length - limit) }),
        invoke: () => setLimit(limit + MAX_SESSIONS_PREVIEW),
      }}>
        {({ label, invoke }) => <SidebarMenuSubButton render={<button type="button" />} className="h-8 w-full ps-7 text-[13px] text-muted-foreground"
          onClick={invoke}>
          {label}
        </SidebarMenuSubButton>}
      </PublicPart>
    </SidebarMenuSubItem>}
  </SidebarMenuSub>;
}

function SectionAttention({ chats }: { chats: readonly GroupChat[] }) {
  const { sessionStatusById, selectedSessionId } = useSidebarContext();
  const unread = useSessionManagementStore(state => state.unreadIds);
  const waiting = chats.some(chat => isNeedsAttentionSessionStatus(sessionStatusById?.[chat.sessionId]));
  if (!waiting && !chats.some(chat => chat.sessionId !== selectedSessionId && unread.includes(chat.sessionId))) return null;
  const label = waiting ? t("workspace_list.session_needs_attention") : t("workspace_list.session_unread");
  return (
    <PublicPart path="sidebar.projects.groups.attention" value={{ status: waiting ? "needs-you" : "unread" }}>
      <span role="img" data-section-attention aria-label={label} title={label} className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: waiting ? OUTCOME_DOT_NEEDS_ACTION : OUTCOME_DOT_UNREAD }} />
    </PublicPart>
  );
}

function SectionName({ kind, initial = "", close, save }: {
  kind: "create" | "rename";
  initial?: string;
  close: () => void;
  save: (label: string) => void;
}) {
  const submit = useHostSubmit();
  const [name, setName] = useState(initial);
  const creating = kind === "create";
  return <PublicPart path="sidebar.projects.groups.naming" value={{ kind }}>
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent showCloseButton={false} className="lg:max-w-sm">
        <DialogHeader>
          <PublicPart path="sidebar.projects.groups.naming.heading" value={{ kind, title: creating ? t("chat_groups.new") : t("chat_groups.rename") }}>
            {({ title }) => <DialogTitle>{title}</DialogTitle>}
          </PublicPart>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={event => {
          event.preventDefault();
          if (submit.accepts(event) && name.trim()) save(name);
        }}>
          <PublicPart path="sidebar.projects.groups.naming.name" value={{ kind, placeholder: t("chat_groups.name") }}>
            {({ placeholder }) => <Input autoFocus required maxLength={120} value={name} onKeyDown={submit.enter}
              onChange={event => setName(event.target.value)} placeholder={placeholder} aria-label={placeholder} />}
          </PublicPart>
          <DialogFooter className="m-0 border-none bg-transparent p-0">
            <PublicPart path="sidebar.projects.groups.naming.cancel" value={{ kind, label: t("common.cancel") }}>
              {({ label }) => <DialogClose render={<Button type="button" variant="secondary" />}>{label}</DialogClose>}
            </PublicPart>
            <PublicPart path="sidebar.projects.groups.naming.save" value={{
              kind, label: creating ? t("chat_groups.create") : t("common.save"), disabled: !name.trim(),
            }}>
              {({ label, disabled }) => <Button ref={submit.button} type="submit" disabled={disabled}>{label}</Button>}
            </PublicPart>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </PublicPart>;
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
      <DialogHeader><DialogTitle>{"sources" in group ? group.label : t("chat_groups.edit")}</DialogTitle></DialogHeader>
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
          <PublicPart path="sidebar.projects.groups.item.edit.save" value={{ label: t("common.save"), disabled: !label.trim() }}>
            {({ label, disabled }) => <Button type="submit" disabled={disabled}>{label}</Button>}
          </PublicPart>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
