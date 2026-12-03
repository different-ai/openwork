import {
  ORG_SECRET_BOUNDARIES,
  ORG_SECRET_RULE_DECISIONS,
  ORG_SECRET_TYPES,
  ORG_SECRET_USE_OUTCOMES,
  ORG_SECRET_USE_SURFACES,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import {
  jsonValidator,
  orgMemberRoute,
  paramValidator,
  queryValidator,
  requireOrgPermission,
} from "../../middleware/index.js"
import {
  denTypeIdSchema,
  forbiddenSchema,
  invalidRequestSchema,
  jsonResponse,
  notFoundSchema,
  unauthorizedSchema,
} from "../../openapi.js"
import { keysetCursorQuerySchema, nextCursorSchema } from "../../list-pagination.js"
import { ensureFreshPrivilegedSession } from "../../privileged-session.js"
import { readInternalMcpRunAgentId } from "../../session.js"
import { listMyOrgSecrets, listOrgSecretActivity, setMyOrgSecretRule, useOrgSecret } from "../../secrets/use.js"
import type { OrgRouteVariables } from "./shared.js"

const SECRETS_OFF = "Organization secrets are not turned on for this organization."
const mine = "/v1/org/my-secrets"

const describeSecretUseRoute = (options: DescribeRouteOptions & { "x-mcp": boolean }) => describeRoute(options)

const usableSecretSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    secretType: z.enum(ORG_SECRET_TYPES),
    executionBoundary: z.enum(ORG_SECRET_BOUNDARIES),
    targetHost: z.string().nullable(),
    targetCommand: z.string().nullable(),
    headerName: z.string().nullable(),
    envName: z.string().nullable(),
    loginUsername: z.string().nullable(),
  })
  .meta({ ref: "UsableOrganizationSecret" })

const mySecretSchema = z
  .object({
    secret: usableSecretSchema,
    access: z.object({
      effectiveRule: z.enum(ORG_SECRET_RULE_DECISIONS),
      myRule: z.enum(ORG_SECRET_RULE_DECISIONS).nullable(),
      organizationRule: z.enum(ORG_SECRET_RULE_DECISIONS).nullable(),
      canChooseAlways: z.boolean(),
    }),
    lastUsedAt: z.string().datetime().nullable(),
  })
  .meta({ ref: "MyOrganizationSecret" })

const mySecretsResponseSchema = z.object({ secrets: z.array(mySecretSchema) }).meta({ ref: "MyOrganizationSecretsResponse" })

const secretParamsSchema = z.object({ secretId: z.string().trim().min(1).max(128) })

const myRuleBodySchema = z
  .strictObject({ rule: z.enum([...ORG_SECRET_RULE_DECISIONS, "default"]) })
  .meta({ ref: "SetMyOrganizationSecretRuleRequest" })

const useBodySchema = z
  .strictObject({
    use: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("cli_env"), command: z.string().trim().min(1).max(128) }),
      z.strictObject({ kind: z.literal("web_login"), origin: z.string().trim().min(1).max(2048) }),
    ]),
    client: z.enum(["cli", "desktop"]).optional(),
    agentId: denTypeIdSchema("personalAgent").optional(),
    approval: z.enum(["once", "always"]).optional(),
    preflight: z.boolean().optional(),
  })
  .meta({ ref: "UseOrganizationSecretRequest" })

const useResponseSchema = z
  .object({
    secret: usableSecretSchema,
    decision: z.enum(["allow", "ask"]),
    canChooseAlways: z.boolean(),
    release: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("cli_env"), envName: z.string(), value: z.string() }),
        z.object({ kind: z.literal("web_login"), username: z.string(), password: z.string() }),
      ])
      .nullable(),
  })
  .meta({ ref: "UseOrganizationSecretResponse" })

const activityEntrySchema = z
  .object({
    id: z.string(),
    at: z.string().datetime(),
    secretId: z.string(),
    secretName: z.string(),
    secretType: z.string(),
    member: z.object({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() }),
    agent: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
    surface: z.enum(ORG_SECRET_USE_SURFACES),
    target: z.string(),
    outcome: z.enum(ORG_SECRET_USE_OUTCOMES),
    approval: z.string().nullable(),
  })
  .meta({ ref: "OrganizationSecretActivityEntry" })

const activityResponseSchema = z
  .object({ activity: z.array(activityEntrySchema), nextCursor: nextCursorSchema })
  .meta({ ref: "OrganizationSecretActivityResponse" })

const activityQuerySchema = z.object({
  secret: z.string().trim().min(1).max(128).optional(),
  memberId: denTypeIdSchema("member").optional(),
  cursor: keysetCursorQuerySchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

const myActivityQuerySchema = z.object({
  secret: z.string().trim().min(1).max(128).optional(),
  cursor: keysetCursorQuerySchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

const errorSchema = z.object({ error: z.string(), message: z.string().optional() })

const commonErrors = {
  400: jsonResponse("Invalid request.", invalidRequestSchema),
  401: jsonResponse("Sign-in required.", unauthorizedSchema),
  403: jsonResponse("Not allowed, approval required, wrong target, or a person's own sign-in is required.", forbiddenSchema),
  404: jsonResponse("Organization secrets are off or the secret is not available to the caller.", notFoundSchema),
}

const PERSON_SESSION_REQUIRED = {
  error: "person_session_required",
  message: "A secret is only released to a person's own sign-in in the OpenWork app or CLI, never to an agent or an API key.",
} as const

const personSessionOnly: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  if (c.get("session")?.id === "mcp_internal" || c.get("apiKey")) return c.json(PERSON_SESSION_REQUIRED, 403)
  await next()
}

export function registerMyOrgSecretRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    mine,
    describeSecretUseRoute({
      tags: ["Secrets"],
      operationId: "listMyOrganizationSecrets",
      summary: "List the API keys and logins shared with you",
      description:
        "Lists the organization secrets (API keys, website logins, command-line secrets) the caller is allowed to use, by name, with what each is for (its service host, website or program) and whether it is used always, after asking, or never. Use this to find a secret's name before sending a request with it. Never returns a secret value or who else has access.",
      "x-mcp": true,
      responses: { 200: jsonResponse("Secrets the caller may use.", mySecretsResponseSchema), ...commonErrors },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const runAgentId = c.get("session")?.id === "mcp_internal" ? readInternalMcpRunAgentId(c.req.raw.headers) : null
      return c.json({
        secrets: await listMyOrgSecrets(context.organization.id, context.currentMember.id, runAgentId ? normalizeDenTypeId("personalAgent", runAgentId) : null),
      })
    },
  )

  app.get(
    `${mine}/activity`,
    describeSecretUseRoute({
      tags: ["Secrets"],
      operationId: "listMyOrganizationSecretActivity",
      summary: "List the caller's own secret uses",
      description: "Lists the calling member's own uses of organization secrets, newest first: which secret, where it went, and how it ended.",
      "x-mcp": false,
      responses: { 200: jsonResponse("The caller's own secret uses.", activityResponseSchema), ...commonErrors },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    queryValidator(myActivityQuerySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const query = c.req.valid("query")
      const outcome = await listOrgSecretActivity({
        organizationId: context.organization.id,
        secretIdOrName: query.secret,
        memberId: context.currentMember.id,
        limit: query.limit,
        cursor: query.cursor,
      })
      if (!outcome.ok) return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      return c.json({ activity: outcome.activity, nextCursor: outcome.nextCursor })
    },
  )

  app.put(
    `${mine}/:secretId/rule`,
    describeSecretUseRoute({
      tags: ["Secrets"],
      operationId: "setMyOrganizationSecretRule",
      summary: "Choose Always, Ask or Never for the caller's own use of a secret",
      description:
        "Sets the calling member's own rule on a secret they are allowed to use: allow (always), ask, block (never), or default to clear it. Choosing allow needs a recent sign-in and is refused when the organization asks every time.",
      "x-mcp": false,
      responses: {
        200: jsonResponse("The secret with the caller's updated rule.", mySecretSchema),
        ...commonErrors,
        409: jsonResponse("The organization decides this rule.", errorSchema),
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    personSessionOnly,
    paramValidator(secretParamsSchema),
    jsonValidator(myRuleBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const { rule } = c.req.valid("json")
      if (rule === "allow") {
        const fresh = ensureFreshPrivilegedSession(c)
        if (!fresh.ok) return c.json(fresh.response, 403)
      }
      const outcome = await setMyOrgSecretRule({
        organizationId: context.organization.id,
        memberId: context.currentMember.id,
        secretIdOrName: c.req.valid("param").secretId,
        rule: rule === "default" ? null : rule,
      })
      if (!outcome.ok) return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      addAuditRequestResource(c, { type: "org_secret", id: outcome.secret.secret.id })
      return c.json(outcome.secret)
    },
  )

  app.post(
    `${mine}/:secretId/use`,
    describeSecretUseRoute({
      tags: ["Secrets"],
      operationId: "useOrganizationSecret",
      summary: "Release a command-line secret or website login to the caller's OpenWork app or CLI",
      description:
        "For a secret usable on people's computers: checks that the caller is allowed, that the command or the page matches the secret's locked target, and the Allow, Ask or Block rule, then releases the value to the OpenWork app or CLI that runs the command or fills the page. Refuses agents and API keys. With preflight, answers the decision without releasing anything. Every refusal and every release is recorded for the organization.",
      "x-mcp": false,
      responses: {
        200: jsonResponse("The decision, and the released value unless this was a preflight.", useResponseSchema),
        ...commonErrors,
        409: jsonResponse("The secret is of another type or cannot be decrypted here.", errorSchema),
      },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    personSessionOnly,
    paramValidator(secretParamsSchema),
    jsonValidator(useBodySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const body = c.req.valid("json")
      const outcome = await useOrgSecret({
        organizationId: context.organization.id,
        secretIdOrName: c.req.valid("param").secretId,
        actingMemberId: context.currentMember.id,
        agentId: body.agentId,
        surface: body.client ?? "cli",
        use: body.use,
        approval: body.approval,
        preflight: body.preflight,
      })
      if (!outcome.ok) return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      addAuditRequestResource(c, { type: "org_secret", id: outcome.secret.id })
      return c.json({
        secret: outcome.secret,
        decision: outcome.decision,
        canChooseAlways: outcome.canChooseAlways,
        release: outcome.release,
      })
    },
  )

  app.get(
    "/v1/org/secret-activity",
    describeSecretUseRoute({
      tags: ["Secrets"],
      operationId: "listOrganizationSecretActivity",
      summary: "List who used which secret, where, and how it ended",
      description:
        "Lists uses of organization secrets across the organization, newest first, optionally for one secret or one member: the person, the agent if any, the command or site, and whether it was released, needed approval, or was refused. Never returns secret values.",
      "x-mcp": false,
      responses: { 200: jsonResponse("Secret uses.", activityResponseSchema), ...commonErrors },
    }),
    orgMemberRoute(),
    requireFeature("orgSecrets", SECRETS_OFF),
    requireOrgPermission("connections.view"),
    queryValidator(activityQuerySchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const query = c.req.valid("query")
      const outcome = await listOrgSecretActivity({
        organizationId: context.organization.id,
        secretIdOrName: query.secret,
        memberId: query.memberId,
        limit: query.limit,
        cursor: query.cursor,
      })
      if (!outcome.ok) return c.json({ error: outcome.failure.error, message: outcome.failure.message }, outcome.failure.status)
      return c.json({ activity: outcome.activity, nextCursor: outcome.nextCursor })
    },
  )
}
