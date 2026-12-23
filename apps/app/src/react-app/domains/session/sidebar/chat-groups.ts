import { getDisplaySessionTitle } from "@/app/lib/session-title";
import type { WorkspaceSessionGroup } from "@/app/types";
import { projectForChat, projectGroup, projectKey, projectLabel } from "./chat-projects";
import type { ParentSideChatIndex } from "./parent-side-chats";
import type { SessionGroupDefinition, WorkspaceGroupState } from "./session-management-store";
import { sessionSelectionKey, type SessionSelectionRef } from "./session-selection-store";
import { getRootSessions, isSessionArchived, workspaceLabel } from "./utils";

export type ChatGroup = { id: string; label: string; links: string[] };
export type GroupEntry = ChatGroup & {
  folder?: string;
  source?: { workspaceId: string; group: SessionGroupDefinition };
  assigned: Set<string>;
};
export type GroupChat = SessionSelectionRef & { key: string; title: string; location: string; parentId?: string; project?: string };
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
    .map(group => ({ ...group, assigned: new Set() }));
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
        const entry = { id, label: group.label, folder, source: { workspaceId, group },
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
      if (groupId && !parentId) local.get(groupId)?.assigned.add(key);
      chats.set(key, { ...ref, key, parentId, title: getDisplaySessionTitle(session.title),
        project: projectForChat(workspace, homeId, groupId),
        location: projectLabel(workspaceId, homeId, folder, state, groupId) });
    }
  }
  return { groups, chats };
}

export function groupMembers(group: GroupEntry, chats: ReadonlyMap<string, GroupChat>) {
  return Array.from(new Set([...group.assigned, ...group.links])).flatMap(key => chats.get(key) ?? []);
}

export type ProjectSection = { group: GroupEntry; members: GroupChat[]; allMembers: GroupChat[] };

export function projectSections({ groups, chats }: ReturnType<typeof chatGroupIndex>) {
  const byProject = new Map<string, ProjectSection[]>();
  function append(key: string, group: GroupEntry, members: GroupChat[], allMembers: GroupChat[]) {
    const sections = byProject.get(key) ?? [];
    sections.push({ group, members, allMembers });
    byProject.set(key, sections);
  }
  for (const group of groups) {
    if (!group.source) continue;
    const key = projectKey(group.source.workspaceId);
    const all = groupMembers(group, chats);
    append(key, group, all.filter(chat => chat.project === key), all);
  }
  for (const group of groups) {
    if (group.source) continue;
    const members = new Map<string, GroupChat[]>();
    const all = groupMembers(group, chats);
    for (const chat of all) {
      if (!chat.project) continue;
      const rows = members.get(chat.project) ?? [];
      rows.push(chat);
      members.set(chat.project, rows);
    }
    for (const [key, rows] of members) append(key, group, rows, all);
  }
  return byProject;
}

export function saveGroup(groups: readonly ChatGroup[], group: ChatGroup) {
  const { id, label, links } = group;
  const next = { id, label: id.startsWith("folder:") ? "" : label.trim(), links: [...new Set(links)] };
  return groups.some(item => item.id === id)
    ? groups.map(item => item.id === id ? next : item)
    : [...groups, next];
}
