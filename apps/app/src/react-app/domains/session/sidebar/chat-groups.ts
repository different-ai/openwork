import { getDisplaySessionTitle } from "@/app/lib/session-title";
import type { WorkspaceSessionGroup } from "@/app/types";
import { projectGroup, projectLabel } from "./chat-projects";
import type { ParentSideChatIndex } from "./parent-side-chats";
import type { SessionGroupDefinition, WorkspaceGroupState } from "./session-management-store";
import { sessionSelectionKey, type SessionSelectionRef } from "./session-selection-store";
import { getRootSessions, isSessionArchived, workspaceLabel, type SessionListItem } from "./utils";

export type ChatGroup = { id: string; label: string; links: string[] };
export type GroupEntry = ChatGroup & {
  project?: { name: string; workspaceId: string; group: SessionGroupDefinition };
  assigned: Set<string>;
};
export type GroupChat = SessionSelectionRef & {
  key: string;
  title: string;
  location: string;
  parentId?: string;
  project: string;
  session: SessionListItem;
  groupId?: string;
};
export type ChatGroupControls = {
  scope: string;
  homeId?: string;
  targets: readonly SessionSelectionRef[] | null;
  select: (targets: readonly SessionSelectionRef[] | null) => void;
};

export function readChatGroups(raw: string | null): ChatGroup[] | null {
  if (raw === null) return [];
  try {
    const items: unknown = JSON.parse(raw);
    if (Array.isArray(items) && items.every(item => item && typeof item.id === "string"
      && typeof item.label === "string" && Array.isArray(item.links)
      && item.links.every((key: unknown) => typeof key === "string"))) return items;
  } catch {
    return null;
  }
  return null;
}

export function chatGroupIndex(
  inventory: readonly WorkspaceSessionGroup[],
  states: Readonly<Record<string, WorkspaceGroupState>>,
  homeId: string | undefined,
  saved: readonly ChatGroup[],
  sideChats?: ParentSideChatIndex,
) {
  const groups: GroupEntry[] = saved.filter(group => !group.id.startsWith("folder:"))
    .map(({ id, label, links }) => ({ id, label, links, assigned: new Set<string>() }));
  const extras = new Map(saved.map(group => [group.id, group.links]));
  const chats = new Map<string, GroupChat>();
  for (const { workspace, sessions } of inventory) {
    const workspaceId = workspace.id;
    const state = states[workspaceId];
    const parents = sideChats?.byWorkspace.get(workspaceId)?.parentById;
    const folder = workspaceLabel(workspace);
    const local = new Map<string, GroupEntry>();
    if (workspaceId !== homeId && !workspace.chatHome) {
      for (const group of state?.groups ?? []) {
        const id = `folder:${JSON.stringify([workspaceId, group.id])}`;
        const entry = { id, label: group.label, project: { name: folder, workspaceId, group },
          links: extras.get(id) ?? [], assigned: new Set<string>() };
        local.set(group.id, entry);
        groups.push(entry);
      }
    }
    for (const session of getRootSessions(sessions)) {
      if (isSessionArchived(session)) continue;
      const ref = { workspaceId, sessionId: session.id };
      const key = sessionSelectionKey(ref);
      const groupId = projectGroup(state, parents, session.id);
      const parentId = parents?.get(session.id);
      const owner = groupId && !parentId ? local.get(groupId) : undefined;
      owner?.assigned.add(key);
      const location = projectLabel(workspaceId, homeId, folder, state, groupId);
      chats.set(key, { ...ref, key, parentId, session, groupId: workspaceId === homeId || owner ? groupId : undefined, title: getDisplaySessionTitle(session.title),
        project: workspaceId === homeId ? location : folder, location });
    }
  }
  return { groups, chats };
}

export function groupMembers(group: Pick<GroupEntry, "assigned" | "links">, chats: ReadonlyMap<string, GroupChat>) {
  return Array.from(new Set([...group.assigned, ...group.links])).flatMap(key => chats.get(key) ?? []);
}

export type ChatSection = {
  key: string;
  label: string;
  sources: GroupEntry[];
  assigned: Set<string>;
  links: string[];
};

export const sectionKey = (label: string) => label.trim().normalize("NFC").toLowerCase();

export function matchSections(groups: readonly GroupEntry[]) {
  const sections = new Map<string, ChatSection>();
  for (const group of groups) {
    const key = sectionKey(group.label);
    let section = sections.get(key);
    if (!section) {
      section = { key, label: group.label.trim(), sources: [], assigned: new Set(), links: [] };
      sections.set(key, section);
    }
    section.sources.push(group);
    for (const chat of group.assigned) section.assigned.add(chat);
    section.links.push(...group.links);
  }
  return [...sections.values()];
}

export function saveSectionLinks(current: ChatGroup[], section: ChatSection, links: readonly string[]) {
  const original = new Set(section.links);
  const next = new Set(links);
  const sourceIds = new Set(section.sources.map(group => group.id));
  const removed = new Set(section.links.filter(key => !next.has(key) && !section.assigned.has(key)));
  const updated = removed.size ? current.map(group => sourceIds.has(group.id)
    ? { ...group, links: group.links.filter(key => !removed.has(key)) }
    : group) : current;
  const added = links.filter(key => !original.has(key) && !section.assigned.has(key));
  if (!added.length) return updated;
  const personal = updated.find(group => !group.id.startsWith("folder:") && sectionKey(group.label) === section.key);
  const target = personal ?? (section.sources.length === 1 ? section.sources[0] : undefined);
  const id = target?.id ?? crypto.randomUUID();
  const previous = updated.find(group => group.id === id);
  return saveGroup(updated, { id, label: target?.label ?? section.label, links: [...(previous?.links ?? []), ...added] });
}

export function saveGroup(groups: readonly ChatGroup[], group: ChatGroup) {
  const { id, label, links } = group;
  const next = { id, label: id.startsWith("folder:") ? "" : label.trim(), links: [...new Set(links)] };
  return groups.some(item => item.id === id)
    ? groups.map(item => item.id === id ? next : item)
    : [...groups, next];
}

export const inSection = (section: Pick<ChatSection, "assigned" | "links">, key: string) =>
  section.assigned.has(key) || section.links.includes(key);

export function sectionChatKeys(sections: readonly ChatSection[]) {
  return new Set(sections.flatMap(section => [...section.assigned, ...section.links]));
}

export type SectionAssignment = SessionSelectionRef & { previous: string | null; next: string | null };

export function planSectionMove(chats: ReadonlyMap<string, GroupChat>, keys: readonly string[], { leave, join }: {
  leave: readonly ChatSection[];
  join?: ChatSection;
}) {
  const leaving = leave.filter(section => section.key !== join?.key);
  const assignments: SectionAssignment[] = [];
  const linked: string[] = [];
  for (const key of keys) {
    const chat = chats.get(key);
    if (!chat) continue;
    const { workspaceId, sessionId, groupId: previous = null } = chat;
    const released = leaving.some(section => section.assigned.has(key));
    const group = join && !chat.parentId && (!previous || released)
      ? join.sources.find(source => source.project?.workspaceId === workspaceId)?.project?.group.id : undefined;
    const next = group ?? (released ? null : previous);
    if (next !== previous) assignments.push({ workspaceId, sessionId, previous, next });
    if (join && !group && !join.assigned.has(key)) linked.push(key);
  }
  const moved = new Set(keys);
  const sources = new Set(leaving.flatMap(section => section.sources.map(source => source.id)));
  return {
    assignments,
    left: leaving.some(section => keys.some(key => inSection(section, key))),
    links: (saved: ChatGroup[]) => {
      const kept = saved.map(group => sources.has(group.id) ? { ...group, links: group.links.filter(key => !moved.has(key)) } : group);
      return join && linked.length ? saveSectionLinks(kept, join, [...join.links, ...linked]) : kept;
    },
  };
}

export function restoreSectionLinks(current: readonly ChatGroup[], before: readonly ChatGroup[], keys: readonly string[]) {
  const moved = new Set(keys);
  const previous = new Map(before.map(group => [group.id, group.links.filter(key => moved.has(key))]));
  return current.flatMap(group => {
    const links = [...group.links.filter(key => !moved.has(key)), ...previous.get(group.id) ?? []];
    return !links.length && group.links.length && !previous.has(group.id) ? [] : [{ ...group, links }];
  });
}
