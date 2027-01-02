import { and, eq, gt, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, AuthUserTable, InvitationTable, MemberTable, OrganizationTable, RateLimitTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { MANAGED_OPENCODE_CONFIG_APPLIED_HEADER, MANAGED_OPENCODE_CONFIG_CAPABILITY_HEADER, MANAGED_OPENCODE_CONFIG_RESTORED_HEADER } from "@openwork/types/den/managed-opencode-config"
import { AGENT_MCP_SKILLS_CAPABILITY_HEADER, AGENT_PRIVATE_VALUES_CAPABILITY_HEADER, PRIVATE_INPUT_ONLY_HEADER, AGENT_SANDBOX_MODES_CAPABILITY_HEADER, AGENT_SANDBOX_ONLY_CAPABILITY_HEADER, agentPermissionRulesForClient } from "@openwork/types/den/agent-permissions"
import { BILLING_PLAN_TIERS } from "@openwork/types/den/billing-plans"
import { PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER } from "@openwork/types/den/private-value-layers"
import { PRIVATE_VALUE_EVENTS_ROUTE, PRIVATE_VALUE_FILLS_ROUTE, privateValueEventReportSchema, privateValueFillReportResponseSchema, privateValueFillReportSchema } from "@openwork/types/den/private-value-fills"
import { desktopConfigSchema } from "@openwork/types/den/desktop-policies"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { OPENWORK_DOWNLOAD_URL } from "../../CONSTS.js"
import { recordProfileUpdated } from "../../audit/domain/account.js"
import { privateValueChangeEvent, privateValueFillEvent } from "../../audit/domain/private-values.js"
import { recordSessionOrganizationEntered } from "../../audit/domain/sessions.js"
import { auditText } from "../../audit/domain/snapshot.js"
import { appendAuditChanges, auditChangeCapture } from "../../audit/request-capture.js"
import { cache } from "../../cache.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { automationAvailabilityFor, headlessAutomationsConfigured } from "../../automations/organization-availability.js"
import { authenticatedRoute, jsonValidator, ORGANIZATION_BOUND_SESSION_MESSAGE, orgMemberRoute, userSessionRoute, type OrganizationContextVariables, type UserOrganizationsContext } from "../../middleware/index.js"
import { denTypeIdSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, ssoRequiredSchema, unauthorizedSchema } from "../../openapi.js"
import { normalizeOrganizationMetadata } from "../../organization-limits.js"
import { resolveUserOrganizations, setSessionActiveOrganization, type UserOrgSummary } from "../../orgs.js"
import type { AuthContextVariables } from "../../session.js"
import { calculateDesktopPolicyForOrgMember } from "../../desktop-policies.js"
import { readAgentPermissionRulesForMember, readPrivateValueLayersForMember, withLegacyPrivateValueRules } from "../../agent-permissions.js"
import { recordManagedOpencodeConfigDelivery, resolveManagedOpencodeConfigForMember, withoutManagedOpencodeConfigActions } from "../../managed-opencode-configs.js"
import { desktopChatDefaults, desktopConfigDefaultModel, updatePersonalChatModel } from "../../default-model.js"
import { personalChatModelSchema } from "@openwork/types/den/default-model"
import { listTeamsForMember } from "../../member-teams.js"
import { readPromptsForMember } from "../../prompts.js"
import { memberPromptsSchema } from "@openwork/types/den/prompts"
import { requireFeature } from "../../features.js"
import { DenEmailSendError, sendEmail } from "../../utils/email/send-email.js"
import { findSsoAccessBlock, listMemberSsoSignIns, ssoRequiredErrorBody, ssoSignInUrl } from "../../organization-sso-access.js"
import { registerMeConnectedAppsRoutes } from "./connected-apps.js"
import { registerMeActivationRoutes } from "./activation.js"
import { registerMeAgentRoutes } from "./agent.js"
import { registerMeFeatureIntroRoutes } from "./feature-intros.js"
import { registerMePersonalSkillsRoutes } from "./personal-skills.js"

const describeDesktopRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)

const DOWNLOAD_LINK_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
const DOWNLOAD_LINK_RATE_LIMIT_MAX = 5

const meResponseSchema = z.object({
  user: z.object({}).passthrough(),
  session: z.object({}).passthrough(),
}).meta({ ref: "CurrentUserResponse" })

const meOrganizationsResponseSchema = z.object({
  orgs: z.array(z.object({
    id: denTypeIdSchema("organization"),
    planTier: z.enum(BILLING_PLAN_TIERS),
    isSandbox: z.boolean(),
    isActive: z.boolean(),
  }).passthrough()),
  activeOrgId: denTypeIdSchema("organization").nullable(),
  activeOrgSlug: z.string().nullable(),
}).meta({ ref: "CurrentUserOrganizationsResponse" })

const meInvitationsResponseSchema = z.object({
  invitations: z.array(z.object({
    id: denTypeIdSchema("invitation"),
    organization: z.object({ id: denTypeIdSchema("organization"), name: z.string() }),
    role: z.string(),
    expiresAt: z.string().datetime(),
  })),
}).meta({ ref: "CurrentUserInvitationsResponse" })

const meSsoSignInResponseSchema = z.object({
  organizations: z.array(z.object({
    organizationId: denTypeIdSchema("organization"),
    organizationSlug: z.string(),
    organizationName: z.string(),
    signInPath: z.string(),
    signInUrl: z.string().url(),
    ssoOnly: z.boolean(),
  })),
}).meta({ ref: "CurrentUserSsoSignInResponse" })

const meDesktopConfigResponseSchema = desktopConfigSchema.meta({
  ref: "CurrentUserDesktopConfigResponse",
})

const sendDownloadLinkResponseSchema = z.object({
  ok: z.literal(true),
}).meta({ ref: "SendDownloadLinkResponse" })

const sendDownloadLinkRateLimitSchema = z.object({
  error: z.literal("rate_limited"),
  message: z.string(),
}).meta({ ref: "SendDownloadLinkRateLimitError" })

const sendDownloadLinkEmailFailedSchema = z.object({
  error: z.literal("download_link_email_failed"),
  reason: z.enum(["email_not_configured", "resend_rejected", "resend_network", "nodemailer_rejected"]),
  message: z.string(),
}).meta({ ref: "SendDownloadLinkEmailFailedError" })

const updateProfileSchema = z.object({
  firstName: z.string().trim().max(120),
  lastName: z.string().trim().max(120),
}).refine((value) => value.firstName.length > 0 || value.lastName.length > 0, {
  message: "Enter a first or last name.",
})

const updateProfileResponseSchema = z.object({
  user: z.object({}).passthrough(),
}).meta({ ref: "UpdateCurrentUserProfileResponse" })

const keepBoundSessionOrganization: MiddlewareHandler<{ Variables: AuthContextVariables }> = async (c, next) => {
  const user = c.get("user")
  const boundOrganizationId = c.get("session")?.organizationScopeId
  if (!user?.id || !boundOrganizationId) {
    return next()
  }

  const requested = setActiveOrganizationSchema.safeParse(await c.req.json().catch(() => null))
  const resolved = await resolveUserOrganizations({ activeOrganizationId: boundOrganizationId, userId: normalizeDenTypeId("user", user.id) })
  const bound = resolved.orgs.find((org) => org.id === boundOrganizationId)
  const named = requested.success && bound
    && (requested.data.organizationId ? requested.data.organizationId === bound.id : requested.data.organizationSlug === bound.slug)
  if (!bound || !named) {
    return c.json({ error: "forbidden", message: ORGANIZATION_BOUND_SESSION_MESSAGE }, 403)
  }
  return c.json({ activeOrgId: bound.id, activeOrgSlug: bound.slug })
}

const setActiveOrganizationSchema = z.object({
  organizationId: denTypeIdSchema("organization").optional(),
  organizationSlug: z.string().trim().min(1).max(255).optional(),
}).refine((value) => value.organizationId !== undefined || value.organizationSlug !== undefined, {
  message: "Provide an organization id or slug.",
})

const activeOrganizationResponseSchema = z.object({
  activeOrgId: denTypeIdSchema("organization"),
  activeOrgSlug: z.string().nullable(),
}).meta({ ref: "ActiveOrganizationResponse" })

export function getAllowedSingleOrgActiveOrganization(input: {
  orgs: Pick<UserOrgSummary, "id" | "slug">[]
  requestedOrgId: string | null
  requestedOrgSlug?: string
}) {
  const singletonOrg = input.orgs[0] ?? null
  if (!singletonOrg) {
    return null
  }

  if (input.requestedOrgId) {
    return input.requestedOrgId === singletonOrg.id ? singletonOrg : null
  }

  if (input.requestedOrgSlug) {
    return input.requestedOrgSlug === singletonOrg.slug ? singletonOrg : null
  }

  return singletonOrg
}

function normalizeAuthProvider(providerId: string) {
  const normalized = providerId.trim().toLowerCase()
  if (normalized === "credential" || normalized === "email-password") {
    return "email"
  }
  if (normalized.startsWith("openwork-sso-")) {
    return "sso"
  }
  if (normalized.startsWith("openwork-scim-")) {
    return "scim"
  }
  return normalized || "unknown"
}

function normalizeNamePart(value: string) {
  return value.replace(/\s+/g, " ").trim()
}

async function checkDownloadLinkRateLimit(userId: string, now: number) {
  const key = `me:send-download-link:${userId}`
  const [row] = await db.$primary
    .select({ id: RateLimitTable.id, count: RateLimitTable.count, lastRequest: RateLimitTable.lastRequest })
    .from(RateLimitTable)
    .where(eq(RateLimitTable.key, key))
    .limit(1)

  if (row && now - row.lastRequest <= DOWNLOAD_LINK_RATE_LIMIT_WINDOW_MS && row.count >= DOWNLOAD_LINK_RATE_LIMIT_MAX) {
    return Math.max(1, Math.ceil((DOWNLOAD_LINK_RATE_LIMIT_WINDOW_MS - (now - row.lastRequest)) / 1000))
  }

  if (!row) {
    await db.insert(RateLimitTable).values({
      id: createDenTypeId("rateLimit"),
      key,
      count: 1,
      lastRequest: now,
    })
    return null
  }

  await db
    .update(RateLimitTable)
    .set({ count: now - row.lastRequest > DOWNLOAD_LINK_RATE_LIMIT_WINDOW_MS ? 1 : row.count + 1, lastRequest: now })
    .where(eq(RateLimitTable.id, row.id))

  return null
}

export function registerMeRoutes<T extends { Variables: AuthContextVariables & Partial<UserOrganizationsContext> & Partial<OrganizationContextVariables> }>(app: Hono<T>) {
  registerMeConnectedAppsRoutes(app)
  registerMeActivationRoutes(app)
  registerMeAgentRoutes(app)
  registerMeFeatureIntroRoutes(app)
  registerMePersonalSkillsRoutes(app)

  app.get(
    "/v1/me",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "Get current user",
      description: "Returns the currently authenticated user and active session details for the caller.",
      responses: {
        200: jsonResponse("Current user and session returned successfully.", meResponseSchema),
        401: jsonResponse("The caller must be signed in to read profile data.", unauthorizedSchema),
      },
    }),
    authenticatedRoute(),
    async (c) => {
    const user = c.get("user")
    if (!user) {
      return c.json({ error: "unauthorized" }, 401)
    }

    const accounts = await db
      .select({ providerId: AuthAccountTable.providerId })
      .from(AuthAccountTable)
      .where(eq(AuthAccountTable.userId, normalizeDenTypeId("user", user.id)))

    const authProviders = [...new Set(accounts.map((account) => normalizeAuthProvider(account.providerId)))].sort()

    return c.json({
      user: {
        ...user,
        authProviders,
      },
      session: c.get("session"),
    })
    },
  )

  app.get(
    "/v1/me/orgs",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "List current user's organizations",
      description: "Lists the organizations visible to the current user and marks which organization is currently active.",
      responses: {
        200: jsonResponse("Current user organizations returned successfully.", meOrganizationsResponseSchema),
        401: jsonResponse("The caller must be authenticated.", unauthorizedSchema),
      },
    }),
    orgMemberRoute({ useUserOrganizations: true }),
    (c) => {
    const orgs: UserOrganizationsContext["userOrganizations"] = c.get("userOrganizations") ?? []

    return c.json({
      orgs: orgs.map((org) => ({
        ...org,
        isActive: org.id === c.get("activeOrganizationId"),
      })),
      activeOrgId: c.get("activeOrganizationId") ?? null,
      activeOrgSlug: c.get("activeOrganizationSlug") ?? null,
    })
    },
  )

  app.get(
    "/v1/me/sso-sign-in",
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "browser_session_only",
      tags: ["Users"],
      summary: "List current user's organization SSO sign-ins",
      description: "Lists the signed-in person's organizations that have ready SSO (enabled connection on a verified domain), with each organization's SSO sign-in URL and whether only SSO may sign in there. Used to confirm identity before sensitive changes; unlike the sign-in page's email preflight it includes SSO that is offered but not required.",
      responses: {
        200: jsonResponse("Organization SSO sign-ins returned successfully.", meSsoSignInResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    userSessionRoute(),
    async (c) => {
      const user = c.get("user")
      const organizations = await listMemberSsoSignIns(user.id)
      return c.json({
        organizations: organizations.map((organization) => ({
          ...organization,
          signInUrl: ssoSignInUrl(organization.signInPath),
        })),
      })
    },
  )

  app.get(
    "/v1/me/invitations",
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "browser_session_only",
      tags: ["Users"],
      summary: "List current user's pending invitations",
      description: "Lists unexpired invitations sent to the signed-in person's verified email for organizations they have not joined yet. Always empty for an unverified email, whatever the deployment's verification setting. Accept one with POST /v1/orgs/invitations/accept.",
      responses: {
        200: jsonResponse("Pending invitations returned successfully.", meInvitationsResponseSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    userSessionRoute(),
    async (c) => {
    const user = c.get("user")
    const email = user.email?.trim().toLowerCase()
    if (!email || user.emailVerified !== true) return c.json({ invitations: [] })

    const userId = normalizeDenTypeId("user", user.id)
    const rows = await db
      .select({ id: InvitationTable.id, organizationId: InvitationTable.organizationId, organizationName: OrganizationTable.name, role: InvitationTable.role, expiresAt: InvitationTable.expiresAt })
      .from(InvitationTable)
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, InvitationTable.organizationId))
      .leftJoin(MemberTable, and(eq(MemberTable.organizationId, InvitationTable.organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
      .where(and(
        eq(InvitationTable.status, "pending"),
        gt(InvitationTable.expiresAt, new Date()),
        sql`lower(${InvitationTable.email}) = ${email}`,
        isNull(MemberTable.id),
      ))
      .limit(20)

    return c.json({
      invitations: rows.map((row) => ({
        id: row.id,
        organization: { id: row.organizationId, name: row.organizationName },
        role: row.role,
        expiresAt: row.expiresAt.toISOString(),
      })),
    })
    },
  )

  app.post(
    "/v1/me/send-download-link",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "Send current user the OpenWork desktop download link",
      description: "Emails the authenticated user a link to download the OpenWork desktop app.",
      responses: {
        200: jsonResponse("Download link email sent successfully.", sendDownloadLinkResponseSchema),
        400: jsonResponse("The signed-in account is missing an email address.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to request a download link.", unauthorizedSchema),
        429: jsonResponse("The user has requested too many download links recently.", sendDownloadLinkRateLimitSchema),
        502: jsonResponse("The download link email provider rejected or failed to deliver the email.", sendDownloadLinkEmailFailedSchema),
      },
    }),
    authenticatedRoute(),
    async (c) => {
      const user = c.get("user")
      const email = user.email?.trim()
      if (!email) {
        return c.json({ error: "user_email_required", message: "This account does not have an email address." }, 400)
      }

      const retryAfter = await checkDownloadLinkRateLimit(user.id, Date.now())
      if (retryAfter !== null) {
        c.header("Retry-After", String(retryAfter))
        return c.json({ error: "rate_limited", message: "Too many download link emails. Try again later." }, 429)
      }

      const { orgs } = await resolveUserOrganizations({ userId: normalizeDenTypeId("user", user.id), reader: db.$primary })
      const downloadUrl = orgs.length > 0 ? new URL("/install", env.betterAuthUrl).toString() : OPENWORK_DOWNLOAD_URL

      try {
        await sendEmail({
          to: email,
          template: "downloadLink",
          props: { downloadUrl },
        })
      } catch (error) {
        if (error instanceof DenEmailSendError) {
          return c.json({
            error: "download_link_email_failed",
            reason: error.reason,
            message:
              error.reason === "email_not_configured"
                ? "The download email provider is not configured on this deployment."
                : error.reason === "resend_network"
                  ? "Could not reach the download email provider. Try again later."
                  : `The download email provider rejected the send${error.detail ? `: ${error.detail}` : "."}`,
          }, 502)
        }

        throw error
      }

      return c.json({ ok: true })
    },
  )

  app.patch(
    "/v1/me/profile",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "Update current user profile",
      description: "Updates the signed-in user's display name.",
      responses: {
        200: jsonResponse("Current user profile updated successfully.", updateProfileResponseSchema),
        400: jsonResponse("The profile update request body was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update profile data.", unauthorizedSchema),
      },
    }),
    authenticatedRoute(),
    jsonValidator(updateProfileSchema),
    async (c) => {
      const user = c.get("user")
      const input = c.req.valid("json")
      const firstName = normalizeNamePart(input.firstName)
      const lastName = normalizeNamePart(input.lastName)
      const name = [firstName, lastName].filter((part) => part.length > 0).join(" ")
      const updatedAt = new Date()

      await db
        .update(AuthUserTable)
        .set({ name, updatedAt })
        .where(eq(AuthUserTable.id, normalizeDenTypeId("user", user.id)))
      await cache.auth.deleteSessionsForUser(normalizeDenTypeId("user", user.id))
      await recordProfileUpdated({ userId: user.id, before: user.name, after: name })

      return c.json({
        user: {
          ...user,
          name,
          updatedAt,
        },
      })
    },
  )

  app.post(
    "/v1/me/active-organization",
    describeRoute({
      tags: ["Users"],
      security: [{ bearerAuth: [] }],
      hide: true,
      summary: "Set active organization for current session",
      description: "Updates the current database-backed session's active organization. This is used by desktop bearer-token sessions that cannot call Better Auth's cookie-backed organization endpoint.",
      responses: {
        200: jsonResponse("Active organization updated successfully.", activeOrganizationResponseSchema),
        400: jsonResponse("The active organization request body was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update active organization.", unauthorizedSchema),
        403: jsonResponse("The caller cannot switch this kind of session, or the organization requires SSO and this session did not sign in through it (sso_required).", forbiddenSchema.or(ssoRequiredSchema)),
      },
    }),
    keepBoundSessionOrganization,
    userSessionRoute(),
    jsonValidator(setActiveOrganizationSchema),
    async (c) => {
      const user = c.get("user")
      const session = c.get("session")
      const input = c.req.valid("json")

      const requestedOrgId = input.organizationId ?? null
      const resolved = await resolveUserOrganizations({
        activeOrganizationId: requestedOrgId,
        userId: normalizeDenTypeId("user", user.id),
      })
      const activeOrg = env.orgMode === "single_org"
        ? getAllowedSingleOrgActiveOrganization({
            orgs: resolved.orgs,
            requestedOrgId,
            requestedOrgSlug: input.organizationSlug,
          })
        : requestedOrgId
          ? resolved.orgs.find((org) => org.id === requestedOrgId) ?? null
          : resolved.orgs.find((org) => org.slug === input.organizationSlug) ?? null
      if (!activeOrg) {
        return c.json({ error: "forbidden", message: "You do not have access to this organization." }, 403)
      }

      const sessionId = normalizeDenTypeId("session", session.id)
      const ssoBlock = await findSsoAccessBlock({ sessionId, organizationId: activeOrg.id })
      if (ssoBlock) {
        return c.json(ssoRequiredErrorBody(ssoBlock), 403)
      }
      await setSessionActiveOrganization(sessionId, activeOrg.id)
      c.set("session", { ...session, activeOrganizationId: activeOrg.id })
      if (session.activeOrganizationId !== activeOrg.id) {
        await recordSessionOrganizationEntered({ userId: user.id, organizationId: activeOrg.id, sessionId })
      }

      return c.json({ activeOrgId: activeOrg.id, activeOrgSlug: activeOrg.slug })
    },
  )

  app.get(
    "/v1/me/prompts",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "Get current user's prompts",
      description: "Returns the system prompts that apply to the caller in their active organization, in the order desktops append them to OpenWork's instructions: prompts for everyone, then each of the caller's teams' prompts by team name, then prompts assigned to the caller. Desktops read it with their provider sync.",
      responses: {
        200: jsonResponse("Current user prompts returned successfully.", memberPromptsSchema),
        401: jsonResponse("The caller must be signed in to read their prompts.", unauthorizedSchema),
      },
    }),
    orgMemberRoute(),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      c.header("Cache-Control", "no-store")
      return c.json({ prompts: await readPromptsForMember({ organizationId: organization.id, memberId: currentMember.id }) })
    },
  )

  app.post(
    PRIVATE_VALUE_FILLS_ROUTE,
    describeDesktopRoute({
      tags: ["Users"],
      operationId: "reportPrivateValueFill",
      "x-mcp": false,
      summary: "Report a private-value use outcome",
      description: "Records in the organization audit log that the signed-in person's desktop used a private value: where it went, which field, where it came from and whether it worked. The desktop may also name the secret, the deciding layer and whether the decision was automatic. The value itself is never sent. Available only when private values are on for the organization.",
      responses: {
        200: jsonResponse("Whether the outcome was recorded in the organization audit log.", privateValueFillReportResponseSchema),
        400: jsonResponse("The fill report was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to report a fill.", unauthorizedSchema),
        404: jsonResponse("The organization is unavailable or private-value fills are off.", z.object({ error: z.enum(["organization_not_found", "feature_disabled"]), feature: z.string().optional() })),
      },
    }),
    orgMemberRoute(),
    requireFeature("privateValues"),
    jsonValidator(privateValueFillReportSchema.refine(({ id }) => auditText(id) === id, { path: ["id"], message: "Invalid report identifier." })),
    async (c) => {
      const capture = auditChangeCapture(c)
      if (!capture) return c.json({ recorded: false })
      const { organization } = c.get("organizationContext")
      const event = privateValueFillEvent(organization.id, c.req.valid("json"))
      if (!event) return c.json({ recorded: false })
      const ids = await db.transaction((tx) => appendAuditChanges(tx, capture, [event]))
      return c.json({ recorded: ids.length > 0 })
    },
  )

  app.post(
    PRIVATE_VALUE_EVENTS_ROUTE,
    describeDesktopRoute({
      tags: ["Users"],
      operationId: "reportPrivateValueChoice",
      "x-mcp": false,
      summary: "Report a private-value choice",
      description: "Records the signed-in person's desktop choice about private values, including approvals, remembered sources, terminal access, hands-off mode, ask preferences and access requests. Reports contain only the kind and optional site, program name, field, secret label and setting; never a value, command arguments, a URL path or a request body. Available only when private values are on for the organization.",
      responses: {
        200: jsonResponse("Whether the choice was recorded in the organization audit log.", privateValueFillReportResponseSchema),
        400: jsonResponse("The report was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to report a choice.", unauthorizedSchema),
        404: jsonResponse("The organization is unavailable or private values are off.", z.object({ error: z.enum(["organization_not_found", "feature_disabled"]), feature: z.string().optional() })),
      },
    }),
    orgMemberRoute(),
    requireFeature("privateValues"),
    jsonValidator(privateValueEventReportSchema.refine(({ id }) => auditText(id) === id, { path: ["id"], message: "Invalid report identifier." })),
    async (c) => {
      const capture = auditChangeCapture(c)
      if (!capture) return c.json({ recorded: false })
      const { organization } = c.get("organizationContext")
      const event = privateValueChangeEvent(organization.id, c.req.valid("json"))
      if (!event) return c.json({ recorded: false })
      const ids = await db.transaction((tx) => appendAuditChanges(tx, capture, [event]))
      return c.json({ recorded: ids.length > 0 })
    },
  )

  app.put(
    "/v1/me/chat-model",
    describeDesktopRoute({
      "x-mcp": false,
      tags: ["Users"],
      summary: "Set my default chat model",
      description: "Select an accessible model for new chats in the active organization. Pass null to use the team or Everyone default. Existing chats are unchanged.",
      responses: {
        200: jsonResponse("Saved personal chat model.", personalChatModelSchema),
        400: jsonResponse("Invalid or unavailable model.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("Everyone's starting model is locked or this membership is no longer active.", forbiddenSchema),
        404: jsonResponse("Chat model defaults are off.", z.object({ error: z.string() })),
      },
    }),
    orgMemberRoute(),
    requireFeature("chatModelDefaults"),
    jsonValidator(personalChatModelSchema),
    async c => {
      const { organization, currentMember } = c.get("organizationContext")
      const { model } = c.req.valid("json")
      const status = await updatePersonalChatModel({
        organizationId: organization.id, memberId: currentMember.id, userId: currentMember.userId,
      }, model)
      if (status === "locked") return c.json({ error: "default_model_locked" }, 403)
      if (status === "forbidden") return c.json({ error: "forbidden" }, 403)
      if (status === "unknown_model") return c.json({ error: "unknown_model" }, 400)
      return c.json({ model })
    },
  )

  app.get(
    "/v1/me/desktop-config",
    describeRoute({
      "x-mcp": true,
      tags: ["Users"],
      summary: "Get current user's desktop config",
      description: "Returns the authenticated desktop app restrictions for the caller's active organization, including the organization-scoped desktop update mode and the caller's agent permissions as ordered OpenCode permission rules and the model new chats start with (defaultModel, applied by OpenCode v2 desktops only) when the organization has chosen one the caller can use. Computer use, Mac app scripting and outside-folder rules follow the organization's agent permission settings. X-OpenWork-Browser-Upload-Permissions: 1 clients receive browserUploadPermissions with the verified organization and member scope, and the organization's browser_upload rules. Older clients receive a conservative website block when an active managed upload rule cannot be enforced. X-OpenWork-Sandbox-Only: 1 clients receive the organization's host_execution rule (sandbox-only when it denies); other clients receive blocks for commands, file edits, outside folders, computer use, local MCP servers and websites while it is required, whether or not the sandbox rollout is on. Clients that send X-OpenWork-Sandbox-Modes: 1 also receive sandbox_opt_out rules for the Use OpenWork Sandbox requirement. Clients that send X-OpenWork-Mcp-Skill-Permissions: 1 also receive mcp_skill rules for skills from MCP servers. When private values are enabled, clients that send X-OpenWork-Private-Value-Permissions: 1 receive conservative agent permission rules, or privateValueLayers when they also send X-OpenWork-Private-Value-Layers: 1.",
      responses: {
        200: jsonResponse("Current user desktop config returned successfully.", meDesktopConfigResponseSchema),
        401: jsonResponse("The caller must be signed in to read desktop config.", unauthorizedSchema),
      },
    }),
    orgMemberRoute(),
    async (c) => {
      const { organization, currentMember, features } = c.get("organizationContext")
      const metadata = normalizeOrganizationMetadata(organization.metadata).metadata
      const memberTeams = await listTeamsForMember({ organizationId: organization.id, memberId: currentMember.id })
      const supportsPrivateValues = c.req.header(AGENT_PRIVATE_VALUES_CAPABILITY_HEADER) === "1" && features.privateValues === true
      const supportsLayers = supportsPrivateValues && c.req.header(PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER) === "1"
      const memberPolicy = { organizationId: organization.id, orgMemberId: currentMember.id, teams: memberTeams, includePrivateValueRules: supportsPrivateValues }
      const [desktopPolicy, rules, modelDefaults, privateValueLayers] = await Promise.all([
        calculateDesktopPolicyForOrgMember({
          organizationId: organization.id,
          orgMemberId: currentMember.id,
          memberRole: currentMember.directRole,
          teamIds: memberTeams.map((team) => team.id),
          adminViaTeam: currentMember.adminTeams.length > 0,
        }),
        readAgentPermissionRulesForMember(memberPolicy),
        features.chatModelDefaults ? desktopChatDefaults({
          organizationId: organization.id, memberId: currentMember.id, userId: currentMember.userId,
        }) : desktopConfigDefaultModel({
          organizationId: organization.id,
          memberId: currentMember.id,
          userId: currentMember.userId,
          teams: memberTeams,
          verifiedActiveMember: true,
        }).then(defaultModel => defaultModel ? { defaultModel } : {}),
        supportsPrivateValues ? readPrivateValueLayersForMember({ ...memberPolicy, organization: organization.name }) : null,
      ])
      const supportsBrowserUploads = c.req.header("X-OpenWork-Browser-Upload-Permissions") === "1"
      const supportsFileSends = c.req.header("X-OpenWork-File-Send-Permissions") === "1"
      const supportsSandboxOnly = c.req.header(AGENT_SANDBOX_ONLY_CAPABILITY_HEADER) === "1"
      const supportsSandboxModes = c.req.header(AGENT_SANDBOX_MODES_CAPABILITY_HEADER) === "1"
      const managedConfig = features.managedOpencodeConfig === true && c.req.header(MANAGED_OPENCODE_CONFIG_CAPABILITY_HEADER) === "1"
        ? await resolveManagedOpencodeConfigForMember({ organizationId: organization.id, memberId: currentMember.id, teams: memberTeams })
        : null
      const managedConfigLocked = managedConfig !== null && managedConfig.locked
      if (managedConfig) {
        const applied = c.req.header(MANAGED_OPENCODE_CONFIG_APPLIED_HEADER)
        await recordManagedOpencodeConfigDelivery({
          organizationId: organization.id,
          memberId: currentMember.id,
          config: managedConfig,
          appliedHash: applied && /^[a-f0-9]{64}$/.test(applied) ? applied : null,
          restored: managedConfigLocked && c.req.header(MANAGED_OPENCODE_CONFIG_RESTORED_HEADER) === managedConfig.hash,
        })
      }
      const supportsMcpSkills = c.req.header(AGENT_MCP_SKILLS_CAPABILITY_HEADER) === "1"
      const clientRules = agentPermissionRulesForClient(managedConfig ? withoutManagedOpencodeConfigActions(rules) : rules, { browserUploads: supportsBrowserUploads, fileSends: supportsFileSends, sandboxOnly: supportsSandboxOnly, sandboxModes: supportsSandboxModes, privateValues: supportsPrivateValues, privateInputOnly: c.req.header(PRIVATE_INPUT_ONLY_HEADER) === "1", mcpSkills: supportsMcpSkills })
      const agentPermissions = { rules: privateValueLayers && !supportsLayers ? withLegacyPrivateValueRules(clientRules, privateValueLayers) : clientRules }
      const automations = automationAvailabilityFor({
        metadata: organization.metadata,
        headlessRunnerConfigured: headlessAutomationsConfigured(),
      })

      return c.json({
        ...desktopPolicy,
        desktopUpdatePolicy: { mode: metadata.desktopUpdateMode === "managed" ? "managed" : "in_app", organizationId: organization.id, memberId: currentMember.id },
        computerSharingIdentity: { organizationId: organization.id, memberId: currentMember.id, principalId: currentMember.userId },
        allowLocalModels: desktopPolicy.allowLocalModels,
        automationsEnabled: env.automations.enabled && (automations.desktop || automations.cloud),
        desktopAutomationsEnabled: automations.desktop,
        cloudAutomationsEnabled: automations.cloud,
        dashboardEnabled: env.dashboardsEnabled,
        connectEnabled: true,
        liveProviderSync: true,
        nativeAffordanceCodeMode: true,
        opencodeV2Only: features.opencodeV2Only,
        localProviderMirror: true,
        removeOpencodeZen: true,
        agentPermissions,
        ...(supportsLayers && privateValueLayers ? { privateValueLayers } : {}),
        ...(managedConfig ? { managedOpencodeConfig: { name: managedConfig.name, hash: managedConfig.hash, version: managedConfig.version, source: managedConfig.source, config: managedConfig.config, ...(managedConfigLocked ? { locked: true } : {}) } } : {}),
        ...(supportsBrowserUploads ? { browserUploadPermissions: { enabled: true, organizationId: organization.id, memberId: currentMember.id } } : {}),
        ...(supportsFileSends ? { fileSendPermissions: { enabled: true, organizationId: organization.id, memberId: currentMember.id } } : {}),
        ...modelDefaults,
        ...(Array.isArray(metadata.allowedDesktopVersions)
          ? { allowedDesktopVersions: metadata.allowedDesktopVersions }
          : {}),
        ...(typeof metadata.brandAppName === "string"
          ? { brandAppName: metadata.brandAppName }
          : {}),
        ...(typeof metadata.brandLogoUrl === "string"
          ? { brandLogoUrl: metadata.brandLogoUrl }
          : {}),
        ...(typeof metadata.brandIconUrl === "string"
          ? { brandIconUrl: metadata.brandIconUrl }
          : {}),
        ...(typeof metadata.brandAccentColor === "string"
          ? { brandAccentColor: metadata.brandAccentColor }
          : {}),
      })
    },
  )
}
