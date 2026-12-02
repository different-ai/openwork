import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { getRequestError, requestJson } from "../../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../../_lib/org-scope";

export const secretTypeSchema = z.enum(["mcp_header", "http_header", "ssh_key", "cli_env"]);
export type SecretType = z.infer<typeof secretTypeSchema>;

export const secretBoundarySchema = z.enum(["cloud_only", "desktop_allowed"]);
export type SecretBoundary = z.infer<typeof secretBoundarySchema>;

export const secretRuleDecisionSchema = z.enum(["allow", "ask", "block"]);
export type SecretRuleDecision = z.infer<typeof secretRuleDecisionSchema>;

export const secretRuleSubjectKindSchema = z.enum(["organization", "team", "member", "agent"]);
export type SecretRuleSubjectKind = z.infer<typeof secretRuleSubjectKindSchema>;

export const orgSecretSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  secretType: secretTypeSchema,
  executionBoundary: secretBoundarySchema,
  targetConnectionId: z.string().nullable(),
  targetConnectionName: z.string().nullable(),
  targetHost: z.string().nullable(),
  targetCommand: z.string().nullable(),
  headerName: z.string().nullable(),
  headerPrefix: z.string().nullable(),
  envName: z.string().nullable(),
  sshPublicKey: z.string().nullable(),
  sshFingerprint: z.string().nullable(),
  keyProvider: z.string(),
  secretVersion: z.number().int(),
  blindUseSummary: z.object({
    everyone: z.boolean(),
    teams: z.number().int(),
    members: z.number().int(),
    agents: z.number().int(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrgSecretSummary = z.infer<typeof orgSecretSummarySchema>;

export const orgSecretDetailSchema = z.object({
  secret: orgSecretSummarySchema,
  blindUse: z.object({
    everyone: z.boolean(),
    teams: z.array(
      z.object({
        teamId: z.string(),
        name: z.string(),
        members: z.number().int(),
        grantedAt: z.string(),
        grantedByMemberId: z.string(),
      }),
    ),
    principals: z.array(
      z.object({
        memberId: z.string(),
        kind: z.enum(["member", "agent"]),
        name: z.string().nullable(),
        email: z.string().nullable(),
        agentId: z.string().nullable(),
        grantedAt: z.string(),
        grantedByMemberId: z.string(),
      }),
    ),
  }),
  rules: z.array(
    z.object({
      id: z.string(),
      subjectKind: secretRuleSubjectKindSchema,
      subjectId: z.string(),
      rule: secretRuleDecisionSchema,
      updatedAt: z.string(),
    }),
  ),
});
export type OrgSecretDetail = z.infer<typeof orgSecretDetailSchema>;

const secretListSchema = z.object({ secrets: z.array(orgSecretSummarySchema) });
const connectorListSchema = z.object({
  connections: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});
const agentListSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});

const base = "/v1/org/secrets";
const listKey = (orgId: string) => ["org-secrets", orgId] as const;
const detailKey = (orgId: string, secretId: string) => ["org-secret-detail", orgId, secretId] as const;

async function callSecretsApi<T>(
  orgId: string,
  path: string,
  schema: { parse: (input: unknown) => T },
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const { response, payload } = await requestJson(path, {
    method: init.method,
    headers: { [ORG_SCOPE_HEADER]: orgId },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!response.ok) {
    throw getRequestError(payload, response, "Could not complete this secret action.");
  }
  return schema.parse(payload);
}

export function useOrgSecrets(orgId: string) {
  return useQuery({
    queryKey: listKey(orgId),
    queryFn: () => callSecretsApi(orgId, base, secretListSchema),
  });
}

export function useOrgSecretDetail(orgId: string, secretId: string) {
  return useQuery({
    queryKey: detailKey(orgId, secretId),
    queryFn: () => callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}`, orgSecretDetailSchema),
  });
}

export function useManageableConnectorsForSecrets(orgId: string) {
  return useQuery({
    queryKey: ["org-secrets-connectors", orgId],
    queryFn: () => callSecretsApi(orgId, "/v1/mcp-connections?scope=manageable", connectorListSchema),
  });
}

export function useOrgAgentsForSecrets(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["org-secrets-agents", orgId],
    enabled,
    queryFn: () => callSecretsApi(orgId, "/v1/org/personal-agents", agentListSchema),
  });
}

export type CreateSecretPayload = {
  name: string;
  description?: string | null;
  secretType: SecretType;
  executionBoundary: SecretBoundary;
  targetConnectionId?: string;
  targetHost?: string;
  targetCommand?: string;
  headerName?: string;
  envName?: string;
  secretValue: string;
  defaultRule?: SecretRuleDecision;
};

export function useCreateOrgSecret(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSecretPayload) =>
      callSecretsApi(orgId, base, orgSecretDetailSchema, { method: "POST", body }),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, detail.secret.id), detail);
      void queryClient.invalidateQueries({ queryKey: listKey(orgId) });
    },
  });
}

export function useRotateOrgSecret(orgId: string, secretId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (secretValue: string) =>
      callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}/value`, orgSecretDetailSchema, {
        method: "PUT",
        body: { secretValue },
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, secretId), detail);
      void queryClient.invalidateQueries({ queryKey: listKey(orgId) });
    },
  });
}

export function useDeleteOrgSecret(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (secretId: string) =>
      callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}`, z.object({ deleted: z.boolean() }), {
        method: "DELETE",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: listKey(orgId) });
    },
  });
}

export type BlindUsePatch = {
  everyone?: boolean;
  teamIds?: string[];
  memberIds?: string[];
  agentIds?: string[];
};

export function useAllowSecretBlindUse(orgId: string, secretId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BlindUsePatch) =>
      callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}/blind-use`, orgSecretDetailSchema, {
        method: "POST",
        body,
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, secretId), detail);
      void queryClient.invalidateQueries({ queryKey: listKey(orgId) });
    },
  });
}

export function useRevokeSecretBlindUse(orgId: string, secretId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BlindUsePatch) =>
      callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}/blind-use/revoke`, orgSecretDetailSchema, {
        method: "POST",
        body,
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, secretId), detail);
      void queryClient.invalidateQueries({ queryKey: listKey(orgId) });
    },
  });
}

export function useSetSecretRule(orgId: string, secretId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { subjectKind: SecretRuleSubjectKind; subjectId: string; rule: SecretRuleDecision }) =>
      callSecretsApi(orgId, `${base}/${encodeURIComponent(secretId)}/rules`, orgSecretDetailSchema, {
        method: "PUT",
        body,
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, secretId), detail);
    },
  });
}

export function useDeleteSecretRule(orgId: string, secretId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { subjectKind: SecretRuleSubjectKind; subjectId: string }) =>
      callSecretsApi(
        orgId,
        `${base}/${encodeURIComponent(secretId)}/rules/${input.subjectKind}/${encodeURIComponent(input.subjectId)}`,
        orgSecretDetailSchema,
        { method: "DELETE" },
      ),
    onSuccess: (detail) => {
      queryClient.setQueryData(detailKey(orgId, secretId), detail);
    },
  });
}
