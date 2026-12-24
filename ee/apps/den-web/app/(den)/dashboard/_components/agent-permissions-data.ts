"use client";

import {
  AGENT_MCP_SKILLS_CAPABILITY_HEADER,
  AGENT_PRIVATE_VALUES_CAPABILITY_HEADER,
  AGENT_SANDBOX_MODES_CAPABILITY_HEADER,
  AGENT_SANDBOX_ONLY_CAPABILITY_HEADER,
  normalizeAgentPermissionSettings,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions";
import { normalizePrivateValueRules, PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER, type PrivateValueRule } from "@openwork/types/den/private-value-layers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { getErrorMessage, getRequestError, requestJson } from "../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";

const AGENT_PERMISSIONS_PATH = "/v1/agent-permissions";

export type AgentPermissionScopeId = string;
export const EVERYONE_SCOPE: AgentPermissionScopeId = "everyone";

export type AgentPermissionDraft = {
  settings: AgentPermissionSettings;
  privateValueRules: PrivateValueRule[];
};

export type AgentPermissionPolicy = AgentPermissionDraft & {
  scopeId: AgentPermissionScopeId;
  teamId: string | null;
  name: string;
  memberCount: number | null;
  updatedAt: string | null;
};

export type AgentPermissionPolicies = {
  everyone: AgentPermissionPolicy;
  teams: AgentPermissionPolicy[];
  canEdit: boolean;
};

const policySchema = z.object({
  teamId: z.string().nullable(),
  name: z.string(),
  memberCount: z.number().int().nullable(),
  settings: z.unknown(),
  privateValueRules: z.unknown().optional(),
  updatedAt: z.string().nullable(),
});

const listSchema = z.object({
  everyone: policySchema,
  teams: z.array(policySchema),
  canEdit: z.boolean(),
});

function capabilityHeaders(orgId: string) {
  return {
    [ORG_SCOPE_HEADER]: orgId,
    "X-OpenWork-Browser-Upload-Permissions": "1",
    "X-OpenWork-File-Send-Permissions": "1",
    [AGENT_SANDBOX_ONLY_CAPABILITY_HEADER]: "1",
    [AGENT_SANDBOX_MODES_CAPABILITY_HEADER]: "1",
    [AGENT_PRIVATE_VALUES_CAPABILITY_HEADER]: "1",
    [PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER]: "1",
    [AGENT_MCP_SKILLS_CAPABILITY_HEADER]: "1",
  };
}

function toPolicy(policy: z.infer<typeof policySchema>): AgentPermissionPolicy {
  return {
    scopeId: policy.teamId ?? EVERYONE_SCOPE,
    teamId: policy.teamId,
    name: policy.name,
    memberCount: policy.memberCount,
    settings: normalizeAgentPermissionSettings(policy.settings),
    privateValueRules: normalizePrivateValueRules(policy.privateValueRules),
    updatedAt: policy.updatedAt,
  };
}

export function agentPermissionsQueryKey(orgId: string): string[] {
  return ["agent-permissions", orgId];
}

export function useAgentPermissions(orgId: string, enabled = true) {
  return useQuery({
    queryKey: agentPermissionsQueryKey(orgId),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<AgentPermissionPolicies> => {
      const { response, payload } = await requestJson(
        AGENT_PERMISSIONS_PATH,
        { method: "GET", headers: capabilityHeaders(orgId), cache: "no-store", signal },
        15000,
      );
      if (!response.ok) {
        throw new Error(getErrorMessage(payload, `Couldn't load agent permissions (${response.status}).`));
      }
      const parsed = listSchema.safeParse(payload);
      if (!parsed.success) throw new Error("Agent permissions returned an unexpected response.");
      return {
        everyone: toPolicy(parsed.data.everyone),
        teams: parsed.data.teams.map(toPolicy),
        canEdit: parsed.data.canEdit,
      };
    },
  });
}

function scopePath(scopeId: AgentPermissionScopeId): string {
  return scopeId === EVERYONE_SCOPE
    ? `${AGENT_PERMISSIONS_PATH}/everyone`
    : `${AGENT_PERMISSIONS_PATH}/teams/${encodeURIComponent(scopeId)}`;
}

const unsupportedRulesField = z.object({
  error: z.literal("invalid_request"),
  details: z.tuple([z.object({ code: z.literal("unrecognized_keys"), path: z.tuple([]), keys: z.tuple([z.literal("privateValueRules")]) })]),
});

export function useSaveAgentPermissions(orgId: string) {
  const queryClient = useQueryClient();
  const { runReauthableAction } = useOrgDashboard();
  return useMutation({
    mutationKey: [...agentPermissionsQueryKey(orgId), "save"],
    retry: false,
    mutationFn: async (changes: (AgentPermissionDraft & { scopeId: AgentPermissionScopeId })[]) => {
      await runReauthableAction("save-agent-permissions", async () => {
        for (const change of changes) {
          const put = (body: { settings: AgentPermissionSettings; privateValueRules?: PrivateValueRule[] }) => requestJson(scopePath(change.scopeId), {
            method: "PUT", headers: { ...capabilityHeaders(orgId), "content-type": "application/json" }, body: JSON.stringify(body),
          }, 15000);
          let { response, payload } = await put({ settings: change.settings, privateValueRules: change.privateValueRules });
          if (response.status === 400 && unsupportedRulesField.safeParse(payload).success) {
            const cached = queryClient.getQueryData<AgentPermissionPolicies>(agentPermissionsQueryKey(orgId));
            const prior = change.scopeId === EVERYONE_SCOPE ? cached?.everyone : cached?.teams.find((team) => team.scopeId === change.scopeId);
            if (change.privateValueRules.length || prior?.privateValueRules.length) throw new Error("This server can't save private value rules yet. Update it and try again.");
            ({ response, payload } = await put({ settings: change.settings }));
          }
          if (!response.ok) throw getRequestError(payload, response, `Couldn't save agent permissions (${response.status}).`);
        }
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: agentPermissionsQueryKey(orgId) }),
  });
}

export function useRemoveTeamAgentPermissions(orgId: string, teamId: string) {
  const queryClient = useQueryClient();
  const { runReauthableAction } = useOrgDashboard();
  return useMutation({
    mutationKey: [...agentPermissionsQueryKey(orgId), "remove", teamId],
    retry: false,
    mutationFn: async () => {
      await runReauthableAction("remove-team-agent-permissions", async () => {
        const { response, payload } = await requestJson(
          scopePath(teamId),
          { method: "DELETE", headers: capabilityHeaders(orgId) },
          15000,
        );
        if (!response.ok) throw getRequestError(payload, response, `Couldn't remove these agent permissions (${response.status}).`);
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: agentPermissionsQueryKey(orgId) }),
  });
}

export function hasTeamRecord(policy: AgentPermissionPolicy): boolean {
  return policy.scopeId !== EVERYONE_SCOPE && policy.updatedAt !== null;
}

export function teamOverrideSummary(policy: AgentPermissionPolicy | undefined): string | null {
  if (!policy || !hasTeamRecord(policy)) return null;
  const count = Object.keys(normalizeAgentPermissionSettings(policy.settings)).length + policy.privateValueRules.length;
  if (count === 0) return null;
  return `${count} ${count === 1 ? "change" : "changes"}`;
}
