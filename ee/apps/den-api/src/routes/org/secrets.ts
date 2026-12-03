import {
  ORG_SECRET_BOUNDARIES,
  ORG_SECRET_RULE_DECISIONS,
  ORG_SECRET_RULE_SUBJECT_KINDS,
  ORG_SECRET_TYPES,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import {
  jsonValidator,
  orgMemberRoute,
  paramValidator,
  requireOrgPermission,
} from "../../middleware/index.js"
import { refuseMachineSecrets } from "../../middleware/refuse-machine-secrets.js"
import { readInternalMcpRunAgentId } from "../../session.js"
import {
  denTypeIdSchema,
  forbiddenSchema,
  invalidRequestSchema,
  jsonResponse,
  notFoundSchema,
  unauthorizedSchema,
} from "../../openapi.js"
import {
  allowOrgSecretBlindUse,
  brokerHttpRequestWithOrgSecret,
  createOrgSecret,
  deleteOrgSecret,
  deleteOrgSecretRule,
  getOrgSecretDetail,
  listOrgSecrets,
  revokeOrgSecretBlindUse,
  rotateOrgSecretValue,
  setOrgSecretRule,
} from "../../secrets/service.js"
import type { OrgRouteVariables } from "./shared.js"

const SECRETS_OFF = "Organization secrets are not turned on for this organization."
const base = "/v1/org/secrets"

const secretSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    secretType: z.enum(ORG_SECRET_TYPES),
    executionBoundary: z.enum(ORG_SECRET_BOUNDARIES),
    targetHost: z.string().nullable(),
    targetCommand: z.string().nullable(),
    headerName: z.string().nullable(),
    headerPrefix: z.string().nullable(),
    envName: z.string().nullable(),
    loginUsername: z.string().nullable(),
    keyProvider: z.string(),
    secretVersion: z.number().int(),
    lastUsedAt: z.string().datetime().nullable(),
    blindUseSummary: z.object({
      everyone: z.boolean(),
      teams: z.number().int(),
      members: z.number().int(),
      agents: z.number().int(),
    }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .meta({ ref: "OrganizationSecretSummary" })

const blindUseTeamSchema = z
  .object({
    teamId: z.string(),
    name: z.string(),
    members: z.number().int(),
    grantedAt: z.string().datetime(),
    grantedByMemberId: z.string(),
  })
  .meta({ ref: "OrganizationSecretBlindUseTeam" })

const blindUsePrincipalSchema = z
  .object({
    memberId: z.string(),
    kind: z.enum(["member", "agent"]),
    name: z.string().nullable(),
    email: z.string().nullable(),
    agentId: z.string().nullable(),
    grantedAt: z.string().datetime(),
    grantedByMemberId: z.string(),
  })
  .meta({ ref: "OrganizationSecretBlindUsePrincipal" })

const secretRuleSchema = z
  .object({
    id: z.string(),
    subjectKind: z.enum(ORG_SECRET_RULE_SUBJECT_KINDS),
    subjectId: z.string(),
    rule: z.enum(ORG_SECRET_RULE_DECISIONS),
    updatedAt: z.string().datetime(),
  })
  .meta({ ref: "OrganizationSecretRule" })

const secretDetailSchema = z
  .object({
    secret: secretSummarySchema,
    blindUse: z.object({
      everyone: z.boolean(),
      teams: z.array(blindUseTeamSchema),
      principals: z.array(blindUsePrincipalSchema),
    }),
    rules: z.array(secretRuleSchema),
  })
  .meta({ ref: "OrganizationSecretDetailResponse" })

const secretListResponseSchema = z
  .object({
    secrets: z.array(secretSummarySchema),
  })
  .meta({ ref: "OrganizationSecretListResponse" })

const secretParamsSchema = z.object({
  secretId: z.string().trim().min(1).max(128),
})

const blindUseBodySchema = z
  .strictObject({
    everyone: z.boolean().optional(),
    teamIds: z.array(denTypeIdSchema("team")).max(200).optional(),
    memberIds: z.array(denTypeIdSchema("member")).max(500).optional(),
    agentIds: z.array(denTypeIdSchema("personalAgent")).max(200).optional(),
  })
  .meta({ ref: "OrganizationSecretBlindUseRequest" })

const createSecretBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(64),
    description: z.string().trim().max(280).nullable().optional(),
    secretType: z.enum(ORG_SECRET_TYPES),
    executionBoundary: z.enum(ORG_SECRET_BOUNDARIES).optional(),
    targetHost: z.string().trim().max(255).optional(),
    targetCommand: z.string().trim().max(128).optional(),
    headerName: z.string().trim().max(128).optional(),
    headerPrefix: z.string().max(64).optional(),
    envName: z.string().trim().max(64).optional(),
    loginUsername: z.string().trim().max(255).optional(),
    secretValue: z.string().min(4).max(16384),
    allowBlindUse: blindUseBodySchema.optional(),
    defaultRule: z.enum(ORG_SECRET_RULE_DECISIONS).optional(),
  })
  .meta({ ref: "CreateOrganizationSecretRequest" })

const rotateSecretBodySchema = z
  .strictObject({
    secretValue: z.string().min(4).max(16384),
  })
  .meta({ ref: "RotateOrganizationSecretRequest" })

const setRuleBodySchema = z
  .strictObject({
    subjectKind: z.enum(ORG_SECRET_RULE_SUBJECT_KINDS),
    subjectId: z.string().trim().min(1).max(64),
    rule: z.enum(ORG_SECRET_RULE_DECISIONS),
  })
  .meta({ ref: "SetOrganizationSecretRuleRequest" })

const deleteRuleParamsSchema = z.object({
  secretId: z.string().trim().min(1).max(128),
  subjectKind: z.enum(ORG_SECRET_RULE_SUBJECT_KINDS),
  subjectId: z.string().trim().min(1).max(64),
})

const brokerHttpBodySchema = z
  .strictObject({
    url: z.string().trim().min(1).max(2048),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().max(32768).optional(),
    agentId: denTypeIdSchema("personalAgent").optional(),
    client: z.enum(["cli", "desktop"]).optional(),
    approval: z.enum(["once", "always"]).optional(),
  })
  .meta({ ref: "BrokerHttpWithOrganizationSecretRequest" })

const brokerHttpResponseSchema = z
  .object({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
    truncated: z.boolean(),
  })
  .meta({ ref: "BrokerHttpWithOrganizationSecretResponse" })

const deleteSecretResponseSchema = z
  .object({
    deleted: z.literal(true),
    id: z.string(),
    name: z.string(),
  })
  .meta({ ref: "DeleteOrganizationSecretResponse" })

const errorSchema = z.object({ error: z.string(), message: z.string().optional() })
const describeAgentRoute = (options: DescribeRouteOptions & { "x-mcp": true }) => describeRoute(options)

const commonErrors = {
  400: jsonResponse("Invalid request or machine caller attempted to write a secret.", invalidRequestSchema),
  401: jsonResponse("Sign-in required.", unauthorizedSchema),
  403: jsonResponse("Missing permission, recent sign-in, or blind-use authorization.", forbiddenSchema),
  404: jsonResponse("Organization secrets are off or resource not found.", notFoundSchema),
}

export function registerOrgSecretRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    base,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "listOrganizationSecrets",
      summary: "List write-only organization secrets",
      description:
        "Lists the organization's secrets: what each is for, where it is used, who can use it and when it was last used. Never returns secret values.",
      responses: {
        200: jsonResponse("Organization secrets.", secretListResponseSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.view"),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const secrets = await listOrgSecrets(context.organization.id)
      return c.json({ secrets })
    },
  )

  app.post(
    base,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "createOrganizationSecret",
      summary: "Store a write-only organization secret",
      description:
        "Stores an organization secret encrypted with a per-secret envelope key and AES-GCM AAD binding its type, exact target, and execution boundary. Refuses agent and API-key callers.",
      responses: {
        201: jsonResponse("Created secret metadata.", secretDetailSchema),
        ...commonErrors,
        409: jsonResponse("A secret with this name already exists.", errorSchema),
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    refuseMachineSecrets(["secretValue"]),
    requireOrgPermission("connections.manage"),
    jsonValidator(createSecretBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const outcome = await createOrgSecret({
        organizationId: context.organization.id,
        actorMemberId: context.currentMember.id,
        name: body.name,
        description: body.description,
        secretType: body.secretType,
        executionBoundary: body.executionBoundary,
        targetHost: body.targetHost,
        targetCommand: body.targetCommand,
        headerName: body.headerName,
        headerPrefix: body.headerPrefix,
        envName: body.envName,
        loginUsername: body.loginUsername,
        secretValue: body.secretValue,
        allowBlindUse: body.allowBlindUse,
        defaultRule: body.defaultRule,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail, 201)
    },
  )

  app.get(
    `${base}/:secretId`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "getOrganizationSecret",
      summary: "Read metadata, blind-use principals, and rules of one secret",
      description:
        "Returns metadata, who is allowed blind use (everyone, teams, people, agents), and Allow/Ask/Block rules. Never returns secret bytes.",
      responses: {
        200: jsonResponse("Secret detail.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.view"),
    paramValidator(secretParamsSchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const detail = await getOrgSecretDetail(context.organization.id, c.req.valid("param").secretId)
      if (!detail) return c.json({ error: "secret_not_found", message: "Secret not found in this organization." }, 404)
      return c.json(detail)
    },
  )

  app.put(
    `${base}/:secretId/value`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "rotateOrganizationSecretValue",
      summary: "Replace the value of an existing secret",
      description:
        "Replaces a secret's encrypted value under a new version while keeping its locked type, target, and execution boundary intact. Refuses agent and API-key callers.",
      responses: {
        200: jsonResponse("Updated secret metadata.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    refuseMachineSecrets(["secretValue"]),
    requireOrgPermission("connections.manage"),
    paramValidator(secretParamsSchema),
    jsonValidator(rotateSecretBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const outcome = await rotateOrgSecretValue({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        actorMemberId: context.currentMember.id,
        secretValue: c.req.valid("json").secretValue,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail)
    },
  )

  app.delete(
    `${base}/:secretId`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "deleteOrganizationSecret",
      summary: "Remove an organization secret",
      description: "Deletes a secret along with all of its blind-use grants and approval rules.",
      responses: {
        200: jsonResponse("Deleted secret.", deleteSecretResponseSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.manage"),
    paramValidator(secretParamsSchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const outcome = await deleteOrgSecret({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.deletedId })
      return c.json({ deleted: true as const, id: outcome.deletedId, name: outcome.name })
    },
  )

  app.post(
    `${base}/:secretId/blind-use`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "allowOrganizationSecretBlindUse",
      summary: "Allow blind use of a secret for everyone, teams, members, or agents",
      description:
        "Allows listed people, teams, or agents to run with this secret on its locked target without ever viewing, copying, or downloading the value.",
      responses: {
        200: jsonResponse("Updated secret detail.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.manage"),
    paramValidator(secretParamsSchema),
    jsonValidator(blindUseBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const outcome = await allowOrgSecretBlindUse({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        actorMemberId: context.currentMember.id,
        everyone: body.everyone,
        teamIds: body.teamIds,
        memberIds: body.memberIds,
        agentIds: body.agentIds,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail)
    },
  )

  app.post(
    `${base}/:secretId/blind-use/revoke`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "revokeOrganizationSecretBlindUse",
      summary: "Revoke blind use of a secret",
      description: "Ends blind-use access for everyone, specific teams, members, or agents on one secret.",
      responses: {
        200: jsonResponse("Updated secret detail.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.manage"),
    paramValidator(secretParamsSchema),
    jsonValidator(blindUseBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const outcome = await revokeOrgSecretBlindUse({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        everyone: body.everyone,
        teamIds: body.teamIds,
        memberIds: body.memberIds,
        agentIds: body.agentIds,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail)
    },
  )

  app.put(
    `${base}/:secretId/rules`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "setOrganizationSecretRule",
      summary: "Set an Allow, Ask, or Block rule for a secret",
      description:
        "Sets Allow, Ask, or Block on a secret for Everyone, a team, a member, or an agent. Precedence at runtime is Block > Ask > Allow.",
      responses: {
        200: jsonResponse("Updated secret detail.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.manage"),
    paramValidator(secretParamsSchema),
    jsonValidator(setRuleBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const outcome = await setOrgSecretRule({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        actorMemberId: context.currentMember.id,
        subjectKind: body.subjectKind,
        subjectId: body.subjectId,
        rule: body.rule,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail)
    },
  )

  app.delete(
    `${base}/:secretId/rules/:subjectKind/:subjectId`,
    describeRoute({
      "x-mcp": false,
      tags: ["Secrets"],
      operationId: "deleteOrganizationSecretRule",
      summary: "Clear an Allow, Ask, or Block rule on a secret",
      description: "Removes a specific subject rule on a secret so it falls back to inherited rules.",
      responses: {
        200: jsonResponse("Updated secret detail.", secretDetailSchema),
        ...commonErrors,
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.manage"),
    paramValidator(deleteRuleParamsSchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const params = c.req.valid("param")
      const outcome = await deleteOrgSecretRule({
        organizationId: context.organization.id,
        secretIdOrName: params.secretId,
        subjectKind: params.subjectKind,
        subjectId: params.subjectId,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.detail.secret.id })
      return c.json(outcome.detail)
    },
  )

  app.post(
    `${base}/:secretId/http-request`,
    describeAgentRoute({
      tags: ["Secrets"],
      operationId: "sendRequestWithOrganizationSecret",
      "x-mcp": true,
      summary: "Send an HTTPS request with a stored API key, without seeing the key",
      description:
        "Calls a service with an API key stored in the organization's secrets. Name the secret in the path (see the list of secrets shared with you), and give the method, the https address on that key's service, and optional headers and body. OpenWork Cloud adds the key, sends the request without following redirects, and returns the status, a few headers and the body, with the key replaced wherever it appears. The key is never returned. The address must be on the key's exact host. An agent cannot approve the use itself: when the answer is approval_required, tell the person that the secret needs their rule set to always (openwork secrets my-rule <name> --rule always) or an admin to allow it, and do not retry until they have. Every refusal and every use is recorded for the organization.",
      responses: {
        200: jsonResponse("The response, with the key replaced.", brokerHttpResponseSchema),
        ...commonErrors,
        409: jsonResponse("The secret is not an API key, or it cannot be decrypted here.", errorSchema),
        502: jsonResponse("The service could not be reached, or answered with a redirect.", errorSchema),
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    paramValidator(secretParamsSchema),
    jsonValidator(brokerHttpBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const isCloudCaller = c.get("session")?.id === "mcp_internal"
      const isPerson = !isCloudCaller && !c.get("apiKey")
      const runAgentId = isCloudCaller ? readInternalMcpRunAgentId(c.req.raw.headers) : null
      const outcome = await brokerHttpRequestWithOrgSecret({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        actingMemberId: context.currentMember.id,
        agentId: runAgentId ? normalizeDenTypeId("personalAgent", runAgentId) : body.agentId,
        agentVerified: runAgentId !== null,
        client: isCloudCaller ? "cloud" : (body.client ?? "cli"),
        url: body.url,
        method: body.method,
        headers: body.headers,
        body: body.body,
        approval: isPerson ? body.approval : undefined,
      })
      if (!outcome.ok) {
        return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      }
      addAuditRequestResource(c, { type: "org_secret", id: outcome.secretId })
      return c.json({ status: outcome.status, headers: outcome.headers, body: outcome.body, truncated: outcome.truncated })
    },
  )
}
