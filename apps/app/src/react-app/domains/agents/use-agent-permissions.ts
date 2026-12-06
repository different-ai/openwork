import type {
  PersonalAgentAccess,
  PersonalAgentDetail,
  PersonalAgentRequest,
  PersonalAgentRequestDecision,
  PersonalAgentToolCatalog,
  PersonalAgentToolPolicy,
} from "@openwork/types/den/personal-agents";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { t } from "@/i18n";

import type { AgentScope, AgentsRuntime } from "./agents-runtime";
import { agentListKey, agentRequestsKey, agentsQueryRoot } from "./use-agents";

type ToolChoice = { connectionId: string; toolName: string; access: PersonalAgentAccess; connectionOff?: boolean };
type ConnectionChoice = { connectionId: string; enabled: boolean };
type SettingsChange = { tool: ToolChoice } | { connection: ConnectionChoice } | { monthlyBudgetMicros: number | null };

export function nextAgentConnectionPolicy(policy: PersonalAgentToolPolicy, { connectionId, enabled }: ConnectionChoice): PersonalAgentToolPolicy {
  return {
    ...policy,
    connections: { ...policy.connections, [connectionId]: enabled ? "allow" : "block" },
  };
}

export function nextAgentToolPolicy(policy: PersonalAgentToolPolicy, { connectionId, toolName, access, connectionOff }: ToolChoice): PersonalAgentToolPolicy {
  const onlyChosen = policy.connections[connectionId] === "ask";
  if (connectionOff && (onlyChosen || access !== "block")) {
    const kept = Object.entries(policy.tools[connectionId] ?? {}).filter(([name, rule]) => name !== toolName && (onlyChosen || rule === "block"));
    const tools = Object.fromEntries([...kept, [toolName, access]]);
    return {
      connections: { ...policy.connections, [connectionId]: Object.values(tools).some((rule) => rule !== "block") ? "ask" : "block" },
      tools: { ...policy.tools, [connectionId]: tools },
    };
  }
  return {
    ...policy,
    tools: {
      ...policy.tools,
      [connectionId]: { ...policy.tools[connectionId], [toolName]: access },
    },
  };
}

export function catalogAfterToolChoice(catalog: PersonalAgentToolCatalog, { connectionId, toolName, access }: ToolChoice): PersonalAgentToolCatalog {
  return {
    ...catalog,
    connections: catalog.connections.map((connection) => connection.connectionId !== connectionId ? connection : {
      ...connection,
      onlyChosenTools: connection.blocked ? connection.tools.some((tool) => tool.name === toolName ? access !== "block"
        : connection.onlyChosenTools && tool.chosen !== null && tool.chosen !== "block") : connection.onlyChosenTools,
      tools: connection.tools.map((tool) => tool.name === toolName ? { ...tool, access, chosen: access }
        : connection.blocked && !connection.onlyChosenTools && access !== "block" && tool.chosen !== "block" ? { ...tool, chosen: null } : tool),
    }),
  };
}

function accessWhenOn(tool: PersonalAgentToolCatalog["connections"][number]["tools"][number]): PersonalAgentAccess {
  if (tool.lockedByOrganization || tool.chosen === "block") return "block";
  if (tool.chosen === "ask" || tool.organizationRule === "ask") return "ask";
  return tool.chosen ?? tool.organizationRule ?? (tool.write ? "ask" : "allow");
}

export function catalogAfterConnectionChoice(catalog: PersonalAgentToolCatalog, { connectionId, enabled }: ConnectionChoice): PersonalAgentToolCatalog {
  return {
    ...catalog,
    connections: catalog.connections.map((connection) => connection.connectionId !== connectionId ? connection : {
      ...connection,
      blocked: !enabled,
      onlyChosenTools: false,
      tools: connection.tools.map((tool) => ({ ...tool, access: enabled ? accessWhenOn(tool) : "block" })),
    }),
  };
}

export function catalogAfterSkillChoice(catalog: PersonalAgentToolCatalog, skillId: string, granted: boolean): PersonalAgentToolCatalog {
  return {
    ...catalog,
    skills: (catalog.skills ?? []).map((skill) => skill.id === skillId ? { ...skill, granted } : skill),
  };
}

export function agentToolsKey(scope: AgentScope, agentId: string) {
  return [...agentsQueryRoot(scope), "tools", agentId] as const;
}

export function useAgentToolsQuery(runtime: AgentsRuntime | null, agentId: string, enabled = true) {
  return useQuery({
    queryKey: runtime ? agentToolsKey(runtime, agentId) : ["agents", "tools", "unavailable"],
    queryFn: runtime ? () => runtime.client.getPersonalAgentTools(runtime.organizationId, agentId) : skipToken,
    enabled: enabled && runtime !== null,
  });
}

export function useShareAgentLogin(runtime: AgentsRuntime, agentId: string) {
  const { client, organizationId } = runtime;
  const queryClient = useQueryClient();
  const key = agentToolsKey(runtime, agentId);
  return useMutation({
    mutationFn: ({ connectionId, shared }: { connectionId: string; shared: boolean }) => client.setPersonalAgentSharedLogin(organizationId, agentId, connectionId, shared),
    onSuccess: async (catalog) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, catalog);
    },
    onError: () => toast.error(t("agents.permissions_save_failed")),
  });
}

export function useToggleAgentSkill(runtime: AgentsRuntime, agentId: string) {
  const { client, organizationId } = runtime;
  const queryClient = useQueryClient();
  const key = agentToolsKey(runtime, agentId);
  return useMutation({
    mutationKey: [...key, "skill"],
    scope: { id: `${key.join(":")}:skill` },
    mutationFn: ({ skillId, granted }: { skillId: string; granted: boolean }) => client.setPersonalAgentSkill(organizationId, agentId, skillId, granted),
    onMutate: ({ skillId, granted }) => {
      void queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<PersonalAgentToolCatalog>(key);
      queryClient.setQueryData<PersonalAgentToolCatalog>(key, (catalog) => catalog ? catalogAfterSkillChoice(catalog, skillId, granted) : catalog);
      return previous;
    },
    onSuccess: async (catalog) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, catalog);
    },
    onError: (_error, _change, previous) => {
      if (previous) queryClient.setQueryData(key, previous);
      toast.error(t("agents.permissions_save_failed"));
    },
  });
}

export function useSaveAgentSettings(runtime: AgentsRuntime, agent: PersonalAgentDetail) {
  const { client, organizationId } = runtime;
  const queryClient = useQueryClient();
  const agentId = agent.agent.id;
  const toolsKey = agentToolsKey(runtime, agentId);
  const listKey = agentListKey(runtime);
  return useMutation({
    mutationKey: [...toolsKey, "save"],
    scope: { id: toolsKey.join(":") },
    mutationFn: (change: SettingsChange) => {
      if ("monthlyBudgetMicros" in change) return client.updatePersonalAgent(organizationId, agentId, change);
      const latestAgent = queryClient.getQueryData<PersonalAgentDetail[]>(listKey)?.find((item) => item.agent.id === agentId);
      const policy = (latestAgent ?? agent).revision.toolPolicy;
      return client.updatePersonalAgent(organizationId, agentId, {
        toolPolicy: "connection" in change
          ? nextAgentConnectionPolicy(policy, change.connection)
          : nextAgentToolPolicy(policy, change.tool),
      });
    },
    onMutate: async (change) => {
      if ("monthlyBudgetMicros" in change || agent.role !== "owner") return;
      await queryClient.cancelQueries({ queryKey: toolsKey });
      const previous = queryClient.getQueryData<PersonalAgentToolCatalog>(toolsKey);
      queryClient.setQueryData<PersonalAgentToolCatalog>(toolsKey, (catalog) => catalog && ("connection" in change
        ? catalogAfterConnectionChoice(catalog, change.connection)
        : catalogAfterToolChoice(catalog, change.tool)));
      return previous;
    },
    onSuccess: (updated, _change, previous) => {
      if ("request" in updated) {
        if (previous) queryClient.setQueryData(toolsKey, previous);
        return;
      }
      queryClient.setQueryData<PersonalAgentDetail[]>(listKey, (items) => items?.map((item) => item.agent.id === agentId ? updated : item));
    },
    onError: (_error, _change, previous) => {
      if (previous) queryClient.setQueryData(toolsKey, previous);
      toast.error(t("agents.permissions_save_failed"));
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) }); },
  });
}

type ToolDecision = Exclude<PersonalAgentRequestDecision, "approve">;

export function useDecideAgentToolRequest(runtime: AgentsRuntime, agentId: string, requestId: string, onDecision?: (request: PersonalAgentRequest, choice: ToolDecision) => void) {
  const { client, organizationId } = runtime;
  const queryClient = useQueryClient();
  const requestsKey = agentRequestsKey(runtime, agentId);
  return useMutation({
    mutationKey: [...requestsKey, "decide-tool", requestId],
    mutationFn: (decision: ToolDecision) => client.decidePersonalAgentRequest(organizationId, agentId, requestId, decision),
    onSuccess: async (updated, choice) => {
      await queryClient.cancelQueries({ queryKey: requestsKey });
      queryClient.setQueryData<PersonalAgentRequest[]>(requestsKey, (items) => items?.map((item) => item.id === updated.id ? updated : item));
      onDecision?.(updated, choice);
    },
    onError: () => toast.error(t("agents.permission_ask_save_failed")),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) }); },
  });
}
