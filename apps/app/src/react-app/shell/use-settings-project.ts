import { useQuery } from "@tanstack/react-query";
import type { ProjectEndpoint } from "./cloud-projects";
import { t } from "@/i18n";
import type { ChatProjects } from "../domains/session/sidebar/chat-projects";
import {
  applySessionGroupServerState,
  beginSessionGroupServerSync,
  useSessionManagementStore,
} from "../domains/session/sidebar/session-management-store";

export type SettingsProject = {
  name: string;
  groupId?: string;
  sharing: "project" | "chats" | null;
  status: "ready" | "loading" | "missing";
  renameGroup: (name: string) => Promise<void>;
};

export function useSettingsProject(input: {
  projects: Pick<ChatProjects, "active" | "homeId">;
  workspace: { id: string; displayNameResolved: string } | null;
  workspacesListed: boolean;
  endpoint: Pick<ProjectEndpoint, "client" | "baseUrl" | "workspaceId"> | null;
  groupId?: string | null;
  sessionId?: string | null;
}): SettingsProject | null {
  const { endpoint, workspace } = input;
  const { active, homeId } = input.projects;
  const isHome = active && workspace !== null && workspace.id === homeId;
  const state = useSessionManagementStore((store) => isHome && homeId ? store.groupsByWorkspace[homeId] : undefined);
  const sessionGroupId = input.sessionId ? state?.assignments[input.sessionId] : undefined;
  const groupId = isHome ? (input.groupId === undefined ? sessionGroupId : input.groupId) || undefined : undefined;
  const label = state?.groups.find((group) => group.id === groupId)?.label;
  const lookup = useQuery({
    queryKey: ["openwork-server", endpoint?.baseUrl, endpoint?.workspaceId, "project-settings", "group", groupId],
    enabled: Boolean(groupId && label === undefined && endpoint?.client),
    retry: false,
    queryFn: async () => {
      if (!homeId || !endpoint?.client) return false;
      const version = beginSessionGroupServerSync(homeId);
      const response = await endpoint.client.getSessionGroups(endpoint.workspaceId);
      applySessionGroupServerState(homeId, response.state, version);
      return response.state.groups.some((group) => group.id === groupId);
    },
  });

  if (!active) return null;
  const found = workspace !== null && (!groupId || label !== undefined);
  const status = found ? "ready" : (workspace ? lookup.isLoading : !input.workspacesListed) ? "loading" : "missing";
  return {
    name: status === "missing" ? t("projects.unavailable") : (groupId ? label : workspace?.displayNameResolved) ?? "",
    groupId,
    sharing: isHome ? groupId ? "project" : "chats" : null,
    status,
    renameGroup: async (name) => {
      if (!homeId || !groupId || !endpoint?.client) throw new Error(t("context_panel.server_disconnected"));
      const response = await endpoint.client.renameSessionGroup(endpoint.workspaceId, groupId, name);
      useSessionManagementStore.getState().replaceWorkspaceGroups(homeId, response.state);
    },
  };
}
