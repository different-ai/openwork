import { BILLING_PLAN_SOURCES, BILLING_PLAN_TIERS } from "@openwork/types/den/billing-plans"
import { memberSandboxStatusSchema } from "@openwork/types/den/sandbox-organizations"
import { sandboxState } from "../../sandbox-organizations.js"
import { createHash } from "node:crypto"
import { driveConnected } from "../../drives/connection.js"
import { WorkspaceLimitReachedError, recordWorkspaceLimitReached, workspaceLimitReachedSchema } from "../../workspace-create-limit.js"
import { deploymentCapabilitiesSchema } from "@openwork/types/den/deployment-capabilities"
import { permissionKeySchema } from "@openwork/types/den/permissions"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable, SandboxOrganizationTable, ScimProviderTable, SsoConnectionTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { auth } from "../../auth.js"
import { attributeAuditRequest, auditSessionUserAttribution } from "../../audit/request-capture.js"
import { verifyBotProtection } from "../../bot-protection.js"
import { validateBrandIconUrl } from "../../brand-icon-validation.js"
import { cloudHostingAvailable } from "../../capability-sources/cloud-hosting.js"
import { db } from "../../db.js"
import { checkEntitlement, enterpriseSoldByCard, getOrganizationEntitlements, parseOrganizationPlan } from "../../entitlements.js"
import { env } from "../../env.js"
import { clientFeatures, clientFeaturesSchema } from "../../feature-response.js"
import { moduleAccess } from "../../modules/registry.js"
import { deploymentCapabilities } from "../../gateway-deployment.js"
import { automationAvailabilityFor, headlessAutomationsConfigured } from "../../automations/organization-availability.js"
import { cloudComputerSizeMachines } from "../../workers/cloud-runtime.js"
import { cachedOrganizationServiceReadiness } from "../../service-readiness-runtime.js"
import { canManageDeploymentServices, isAdminRouteUserId } from "../../middleware/admin.js"
import { withoutRecoveryEmail } from "../../member-password-recovery.js"
import { findEnterpriseAuthRequirementForEmailDomain, resolveNonSsoSignInMethodForEmail } from "../../enterprise-auth-requirement.js"
import { findDomainSsoRequirement, sessionCanRequireOrganizationSso, ssoSignInUrl } from "../../organization-sso-access.js"
import { organizationRequiresSsoSession } from "@openwork-ee/den-sso"
import { ADMIN_REAUTH_MINUTES, MAX_SESSION_LENGTH_DAYS, organizationSessionLimits, SESSION_LENGTH_HOURS } from "../../session-security-settings.js"
import { shortenMemberSessions } from "../../session-security-lifetime.js"
import { jsonValidator, memberPermissionsForOrganizationContext, orgMemberRoute, orgPermissionRoute, publicRoute, queryValidator, resolveMemberPermissionsMiddleware, resolveMemberTeamsMiddleware, userSessionRoute } from "../../middleware/index.js"
import { sortedPermissionKeys } from "../../permissions/effective.js"
import { denTypeIdSchema, enterprisePlanRequiredSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, singleOrgModeSchema, unauthorizedSchema } from "../../openapi.js"
import { validateInvitationAcceptVerification } from "../../organization-join-verification.js"
import { desktopUpdateModeSchema } from "@openwork/types/den/desktop-policies"
import { roleIncludesPrivileged } from "../../organization-member-guards.js"
import { normalizeOrganizationMetadata } from "../../organization-limits.js"
import { workbotOrigin } from "../../workbot/config.js"
import { isOpenWorkWebAvailableForOrganization } from "../../openwork-web-availability.js"
import { getOpenWorkWebAccess } from "../../stripe-billing.js"
import {
  acceptInvitationForUser,
  createOrganizationForUser,
  getInvitationPreview,
  getSingletonSsoStatus,
  loadOrganizationDirectory,
  normalizeAllowedEmailDomains,
  OrganizationEmailDomainRestrictionError,
  serializeMemberFacingOrganizationMetadata,
  setSessionActiveOrganization,
  type AcceptInvitationForUserResult,
  updateOrganizationSettings,
} from "../../orgs.js"
import { getRequiredUserEmail } from "../../user.js"
import { checkRateLimit } from "../../utils/rate-limit.js"
import type { ResourceActionContext, ResourceOrganizationContext } from "./declarative.js"
import type { OrgRouteVariables } from "./shared.js"
import { requestClientIpKey } from "../../request-client-ip.js"

const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
}).strict()

const updateOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  allowedEmailDomains: z.array(z.string().trim().min(1).max(255)).max(100).nullable().optional(),
  desktopUpdateMode: desktopUpdateModeSchema.optional(),
  allowedDesktopVersions: z.array(z.string().trim().min(1).max(32)).max(200).nullable().optional(),
  requireSso: z.boolean().optional(),
  restrictDomainToSso: z.boolean().optional(),
  sessionLengthHours: z.literal(SESSION_LENGTH_HOURS).optional(),
  maxSessionLengthDays: z.literal(MAX_SESSION_LENGTH_DAYS).optional(),
  adminReauthMinutes: z.literal(ADMIN_REAUTH_MINUTES).optional(),
  brandAppName: z.string().trim().min(1).max(64).nullable().optional(),
  brandLogoUrl: z.string().url().max(2048).nullable().optional(),
  brandIconUrl: z.string().url().max(2048).nullable().optional(),
  brandAccentColor: z.string().trim().min(1).max(32).nullable().optional(),
}).strict().refine((value) => value.name !== undefined || value.allowedEmailDomains !== undefined || value.allowedDesktopVersions !== undefined || value.desktopUpdateMode !== undefined || value.requireSso !== undefined || value.restrictDomainToSso !== undefined || value.sessionLengthHours !== undefined || value.maxSessionLengthDays !== undefined || value.adminReauthMinutes !== undefined || value.brandAppName !== undefined || value.brandLogoUrl !== undefined || value.brandIconUrl !== undefined || value.brandAccentColor !== undefined, {
  message: "Provide at least one organization field to update.",
})

const resolveSsoByEmailQuerySchema = z.object({
  email: z.string().trim().email(),
})

const resolveSsoByEmailResponseSchema = z.object({
  requireSso: z.literal(true),
  method: z.literal("sso"),
  organizationSlug: z.string(),
  signInPath: z.string(),
  signInUrl: z.string().url(),
  ssoRequired: z.boolean().optional(),
}).or(z.object({
  requireSso: z.literal(false),
  method: z.union([z.literal("google"), z.literal("password"), z.literal("signup")]),
  ssoRequired: z.boolean().optional(),
  organizationSlug: z.string().optional(),
  signInPath: z.string().optional(),
  signInUrl: z.string().url().optional(),
})).meta({ ref: "ResolveOrganizationSsoByEmailResponse" })

const botVerificationFailedSchema = z.object({
  error: z.literal("bot_verification_failed"),
  message: z.string(),
}).meta({ ref: "BotVerificationFailedError" })

const rateLimitedSchema = z.object({
  error: z.literal("rate_limited"),
  message: z.string(),
}).meta({ ref: "RateLimitedError" })

const SSO_RESOLVE_IDENTITY_RATE_LIMIT_MAX = 20
const SSO_RESOLVE_RATE_LIMIT_WINDOW_MS = 60_000
const SSO_RESOLVE_DOMAIN_RATE_LIMIT_WINDOW_MS = 600_000
const SSO_RESOLVE_DOMAIN_RATE_LIMIT_MAX = 120
const SSO_RESOLVE_DOMAIN_MISS_RATE_LIMIT_MAX = 30

const singleOrgSsoStatusResponseSchema = z.object({
  configured: z.boolean(),
  contactAdminForPasswordReset: z.boolean().optional(),
  organizationSlug: z.string(),
  signInPath: z.string(),
  signInUrl: z.string().url(),
}).meta({ ref: "SingleOrgSsoStatusResponse" })

const invitationPreviewQuerySchema = z.object({
  id: z.string().trim().min(1).max(255),
})

const acceptInvitationSchema = z.object({
  id: z.string().trim().min(1).max(255),
})

const scimDeprovisionedSchema = z.object({
  error: z.literal("scim_deprovisioned"),
  message: z.string(),
}).meta({ ref: "ScimDeprovisionedError" })

const organizationResponseSchema = z.object({
  organization: z.object({}).passthrough().nullable(),
}).meta({ ref: "OrganizationResponse" })

const organizationOwnerSchema = z.object({
  memberId: denTypeIdSchema("member"),
  userId: denTypeIdSchema("user"),
  name: z.string().nullable(),
  email: z.string().email().nullable(),
  image: z.string().nullable().optional(),
}).meta({ ref: "OrganizationOwner" })

const invitationPreviewResponseSchema = z.object({
  invitation: z.object({
    id: denTypeIdSchema("invitation"),
    email: z.string().email(),
    role: z.string(),
    status: z.enum(["pending", "accepted", "canceled", "expired"]),
    expiresAt: z.string().datetime(),
    createdAt: z.string().datetime(),
  }),
  organization: z.object({
    id: denTypeIdSchema("organization"),
    name: z.string(),
    slug: z.string(),
    allowedEmailDomains: z.array(z.string()).nullable(),
    branding: z.object({
      appName: z.string(),
      logoUrl: z.string().url().nullable(),
      iconUrl: z.string().url().nullable(),
    }),
  }),
}).meta({ ref: "InvitationPreviewResponse" })

const invitationAcceptedResponseSchema = z.object({
  accepted: z.literal(true),
  organizationId: denTypeIdSchema("organization"),
  organizationSlug: z.string().nullable(),
  invitationId: denTypeIdSchema("invitation"),
}).meta({ ref: "InvitationAcceptedResponse" })

const organizationViewQuerySchema = z.object({
  view: z.literal("settings").optional().describe("Omit the directory and owner profile for organization settings."),
})

const organizationContextResponseSchema = z.object({
  organization: z.object({
    owner: organizationOwnerSchema.nullable().optional(),
  }).passthrough(),
  currentMember: z.object({
    permissions: z.array(permissionKeySchema).meta({
      description: "The caller's effective permission keys in this organization, sorted. The owner gets every key; there is no wildcard. Gate UI on these rather than on role names. Older servers omit the field.",
    }),
  }).passthrough(),
  currentMemberTeams: z.array(z.object({}).passthrough()),
  capabilities: z.object({
    personalDrive: z.boolean().optional(),
    auditLogs: z.boolean(),
    gatewayDashboard: z.literal(true).meta({
      deprecated: true,
      description: "Compatibility field, always true. AI Gateway is available to every organization; deployment configuration and authorization still apply.",
    }),
    enterpriseByCard: z.boolean().meta({ description: "Whether this deployment sells the Enterprise plan by card. When false, Enterprise is sold as a contract." }),
  }).passthrough(),
  features: clientFeaturesSchema.meta({ description: "Effective on/off for every OpenWork feature in this organization, plus fixed deprecated client compatibility values. Treat a missing key as off." }),
  canManageDeploymentServices: z.boolean().meta({ description: "Whether this caller may open installation diagnostics: a self-hosted installation administrator (local allowlist), signed in or using an API key they own. Organization ownership and permissions never grant it. False on hosted deployments and when the lookup fails." }),
  deploymentCapabilities: deploymentCapabilitiesSchema,
  entitlements: z.object({ sso: z.boolean(), desktopPolicies: z.boolean(), orgControls: z.boolean(), analytics: z.boolean(), auditLogs: z.boolean(), scim: z.boolean() }),
}).passthrough().meta({ ref: "OrganizationContextResponse" })

const organizationSettingsResponseSchema = organizationContextResponseSchema.extend({
  view: z.literal("settings"),
  orgMode: z.enum(["single_org", "multi_org"]).optional(),
  publicApiUrl: z.string().optional(),
  organization: z.object({
    id: denTypeIdSchema("organization"),
    name: z.string(),
    slug: z.string(),
    metadata: z.string().nullable(),
  }).passthrough(),
  currentMember: organizationContextResponseSchema.shape.currentMember.extend({
    id: denTypeIdSchema("member"),
    userId: denTypeIdSchema("user"),
    role: z.string(),
    isOwner: z.boolean(),
    openworkWeb: z.boolean(),
  }),
  plan: z.object({ tier: z.enum(BILLING_PLAN_TIERS), source: z.enum(BILLING_PLAN_SOURCES) }).passthrough(),
  authMethods: z.object({ sso: z.boolean(), scim: z.boolean() }),
}).meta({ ref: "OrganizationSettingsResponse" })

const userEmailRequiredSchema = z.object({
  error: z.literal("user_email_required"),
}).meta({ ref: "UserEmailRequiredError" })

const invalidEmailDomainSchema = z.object({
  error: z.literal("invalid_email_domain"),
  message: z.string(),
  invalidDomains: z.array(z.string()),
}).meta({ ref: "InvalidEmailDomainError" })

const invalidBrandIconSchema = z.object({
  error: z.literal("invalid_brand_icon"),
  reason: z.string(),
  message: z.string(),
}).meta({ ref: "InvalidBrandIconError" })

const updateOrganizationBadRequestSchema = z.union([
  invalidRequestSchema,
  invalidEmailDomainSchema,
  invalidBrandIconSchema,
]).meta({ ref: "UpdateOrganizationBadRequest" })

const accountEmailDomainNotAllowedSchema = z.object({
  error: z.literal("account_email_domain_not_allowed"),
  message: z.string(),
  emailDomain: z.string().nullable(),
  allowedEmailDomains: z.array(z.string()),
}).meta({ ref: "AccountEmailDomainNotAllowedError" })

const membershipRemovedSchema = z.object({
  error: z.literal("membership_removed"),
  message: z.string(),
}).meta({ ref: "MembershipRemovedError" })

function getStoredSessionId(session: { id?: string | null } | null) {
  if (!session?.id) {
    return null
  }

  try {
    return normalizeDenTypeId("session", session.id)
  } catch {
    return null
  }
}

function sha256Hex(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function normalizeResolveEmail(email: string) {
  return email.trim().toLowerCase()
}

export function ssoResolveRateLimitKeys(headers: Headers, email: string) {
  const normalizedEmail = normalizeResolveEmail(email)
  const domainHash = sha256Hex(normalizedEmail.slice(normalizedEmail.lastIndexOf("@") + 1))
  return {
    ip: `org-sso-resolve:ip:${sha256Hex(requestClientIpKey(headers))}`,
    email: `org-sso-resolve:email:${sha256Hex(normalizedEmail)}`,
    domain: `org-sso-resolve:domain:${domainHash}`,
    domainMiss: `org-sso-resolve:domain-miss:${domainHash}`,
  }
}

async function checkSsoResolveRateLimit(keys: ReturnType<typeof ssoResolveRateLimitKeys>) {
  const now = Date.now()

  for (const key of [keys.ip, keys.email]) {
    const retryAfter = await checkRateLimit(key, SSO_RESOLVE_IDENTITY_RATE_LIMIT_MAX, SSO_RESOLVE_RATE_LIMIT_WINDOW_MS, now)
    if (retryAfter !== null) {
      return retryAfter
    }
  }

  return checkRateLimit(keys.domain, SSO_RESOLVE_DOMAIN_RATE_LIMIT_MAX, SSO_RESOLVE_DOMAIN_RATE_LIMIT_WINDOW_MS, now)
}

function checkSsoResolveMissRateLimit(key: string) {
  return checkRateLimit(key, SSO_RESOLVE_DOMAIN_MISS_RATE_LIMIT_MAX, SSO_RESOLVE_DOMAIN_RATE_LIMIT_WINDOW_MS, Date.now())
}

export async function setRequestActiveOrganization(
  c: {
    get: (key: "session") => { id?: string | null } | null
    req: { raw: Request }
  },
  organizationId: DenTypeId<"organization"> | null,
) {
  try {
    await auth.api.setActiveOrganization({
      body: { organizationId },
      headers: c.req.raw.headers,
    })
    return
  } catch {}

  const sessionId = getStoredSessionId(c.get("session"))
  if (sessionId) {
    await setSessionActiveOrganization(sessionId, organizationId)
  }
}

export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>

export async function updateOrganizationAction(c: ResourceActionContext, payload: ResourceOrganizationContext, input: UpdateOrganizationInput) {

      if (input.desktopUpdateMode !== undefined && !roleIncludesPrivileged(payload.currentMember.role)) {
        return c.json({ error: "forbidden", message: "Only organization admins can change desktop update mode." }, 403)
      }

      const normalizedDomains: { domains: string[] | null | undefined; invalidDomains: string[] } = input.allowedEmailDomains === undefined
        ? { domains: undefined, invalidDomains: [] }
        : normalizeAllowedEmailDomains(input.allowedEmailDomains)

      if (normalizedDomains.invalidDomains.length > 0) {
        return c.json({
          error: "invalid_email_domain",
          message: "Enter valid email domains like company.com.",
          invalidDomains: normalizedDomains.invalidDomains,
        }, 400)
      }

      const changesSessionLimits = input.sessionLengthHours !== undefined || input.maxSessionLengthDays !== undefined

      const currentMetadata = normalizeOrganizationMetadata(payload.organization.metadata).metadata
      const enablesRequireSso = (input.requireSso === true && currentMetadata.requireSso !== true)
        || (input.restrictDomainToSso === true && currentMetadata.restrictDomainToSso !== true)
      const enablesVersionPinning = Array.isArray(input.allowedDesktopVersions) && input.allowedDesktopVersions.length > 0
      if (enablesRequireSso) {
        if (!await sessionCanRequireOrganizationSso({ sessionId: c.get("signInSessionId") ?? null, organizationId: payload.organization.id })) {
          const signInPath = `/sso/${encodeURIComponent(payload.organization.slug)}`
          return c.json({
            error: "sso_session_required",
            message: "Sign in with this organization's SSO first, then return to Settings and save again. SSO has not been made required.",
            signInPath,
            signInUrl: ssoSignInUrl(signInPath),
          }, 409)
        }
      }
      if (enablesRequireSso || enablesVersionPinning) {
        const entitlement = checkEntitlement(payload.organization.metadata, "orgControls")
        if (!entitlement.ok) {
          return c.json(entitlement.response, entitlement.status)
        }
      }

      const enablesBranding = (typeof input.brandAppName === "string") || (typeof input.brandLogoUrl === "string") || (typeof input.brandIconUrl === "string") || (typeof input.brandAccentColor === "string")
      if (enablesBranding) {
        const entitlement = checkEntitlement(payload.organization.metadata, "desktopPolicies")
        if (!entitlement.ok) {
          return c.json(entitlement.response, entitlement.status)
        }
      }

      if (typeof input.brandIconUrl === "string") {
        const brandIconCheck = await validateBrandIconUrl(input.brandIconUrl)
        if (!brandIconCheck.ok) {
          return c.json({
            error: "invalid_brand_icon",
            reason: brandIconCheck.reason,
            message: brandIconCheck.message,
          }, 400)
        }
      }

      const updated = await updateOrganizationSettings({
        organizationId: payload.organization.id,
        name: input.name,
        allowedEmailDomains: normalizedDomains.domains,
        allowedDesktopVersions: input.allowedDesktopVersions,
        desktopUpdateMode: input.desktopUpdateMode,
        requireSso: input.requireSso,
        restrictDomainToSso: input.restrictDomainToSso,
        sessionLengthHours: input.sessionLengthHours,
        maxSessionLengthDays: input.maxSessionLengthDays,
        adminReauthMinutes: input.adminReauthMinutes,
        brandAppName: input.brandAppName,
        brandLogoUrl: input.brandLogoUrl,
        brandIconUrl: input.brandIconUrl,
        brandAccentColor: input.brandAccentColor,
      })

      if (!updated) {
        return c.json({ error: "organization_not_found" }, 404)
      }

      if (changesSessionLimits) {
        await shortenMemberSessions({
          organizationId: payload.organization.id,
          limits: organizationSessionLimits(updated.metadata),
        })
      }

      return c.json({ organization: updated })
}

export function registerOrgCoreRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.post(
    "/v1/org",
    describeRoute({
      tags: ["Organizations"],
      security: [{ bearerAuth: [] }],
      hide: true,
      summary: "Create organization",
      description: "Creates a new organization for the signed-in user. Billing is enforced only when launching shared cloud workspaces.",
      responses: {
        201: jsonResponse("Organization created successfully.", organizationResponseSchema),
        400: jsonResponse("The organization creation request body was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create an organization.", unauthorizedSchema),
        403: jsonResponse("API keys cannot create organizations, or the person reached their workspace limit.", forbiddenSchema.or(workspaceLimitReachedSchema)),
        409: jsonResponse("Organization creation is disabled in single-org mode.", singleOrgModeSchema),
      },
    }),
    userSessionRoute(),
    jsonValidator(createOrganizationSchema),
    async (c) => {
    if (env.orgMode === "single_org") {
      return c.json({
        error: "single_org_mode",
        message: "This deployment is configured for one organization. New organizations cannot be created.",
      }, 409)
    }

    const user = c.get("user")
    const input = c.req.valid("json")

    const userId = normalizeDenTypeId("user", user.id)
    let organizationId: Awaited<ReturnType<typeof createOrganizationForUser>>
    try {
      organizationId = await createOrganizationForUser({ userId, name: input.name, enforceCreateLimit: true })
    } catch (error) {
      if (!(error instanceof WorkspaceLimitReachedError)) throw error
      await recordWorkspaceLimitReached({ requestId: c.get("requestId"), method: "POST", route: "/v1/org", userId })
      return c.json(error.body, 403)
    }

    await setRequestActiveOrganization(c, organizationId)

    const organization = await db.$primary
      .select()
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId))
      .limit(1)

    return c.json({ organization: organization[0] ?? null }, 201)
    },
  )

  app.get(
    "/v1/orgs/invitations/preview",
    describeRoute({
      "x-mcp": true,
      tags: ["Invitations"],
      security: [],
      summary: "Preview organization invitation",
      description: "Returns invitation preview details so a user can inspect an organization invite before accepting it.",
      responses: {
        200: jsonResponse("Invitation preview returned successfully.", invitationPreviewResponseSchema),
        400: jsonResponse("The invitation preview query parameters were invalid.", invalidRequestSchema),
        404: jsonResponse("The invitation could not be found.", notFoundSchema),
      },
    }),
    publicRoute,
    queryValidator(invitationPreviewQuerySchema),
    async (c) => {
    const query = c.req.valid("query")
    const invitation = await getInvitationPreview(query.id)

    if (!invitation) {
      return c.json({ error: "invitation_not_found" }, 404)
    }

    await attributeAuditRequest(c, { organizationId: invitation.organization.id, actor: { type: "unknown", id: null }, principalKey: "unknown:invitation_token" })

    return c.json(invitation)
    },
  )

  app.post(
    "/v1/orgs/invitations/accept",
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "browser_session_only",
      tags: ["Invitations"],
      security: [{ bearerAuth: [] }],
      summary: "Accept organization invitation",
      description: "Accepts an organization invitation for the current signed-in user and switches their active organization to the accepted workspace. Pass the token from the invitation link. An invitation ID is accepted only when the account has verified the invited email address.",
      responses: {
        200: jsonResponse("Invitation accepted successfully.", invitationAcceptedResponseSchema),
        400: jsonResponse("The invitation acceptance request body was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to accept an invitation.", unauthorizedSchema),
        403: jsonResponse("API keys cannot accept invitations, or the deployment requires a verified account email.", forbiddenSchema),
        409: jsonResponse("The account cannot join this organization.", z.union([accountEmailDomainNotAllowedSchema, scimDeprovisionedSchema])),
        410: jsonResponse("The user previously accepted this invitation, but their workspace access was removed.", membershipRemovedSchema),
        404: jsonResponse("The invitation could not be found.", notFoundSchema),
      },
    }),
    userSessionRoute(),
    jsonValidator(acceptInvitationSchema),
    async (c) => {
    const user = c.get("user")
    const input = c.req.valid("json")
    const email = getRequiredUserEmail(user)

    if (!email) {
      return c.json({ error: "user_email_required" }, 400)
    }

    const verification = validateInvitationAcceptVerification({
      emailVerified: user.emailVerified,
      emailVerificationRequired: env.requireEmailVerification,
    })
    if (!verification.ok) {
      return c.json({ error: verification.error, message: verification.message }, 403)
    }

    let accepted: AcceptInvitationForUserResult | null = null
    let auditBlocked: Response | null = null
    try {
      accepted = await acceptInvitationForUser({
        userId: normalizeDenTypeId("user", user.id),
        email,
        emailVerified: user.emailVerified === true,
        invitationId: input.id,
        beforeEffect: async (invitation) => {
          const attribution = auditSessionUserAttribution(user.id)
          if (!attribution) return true
          const audited = await attributeAuditRequest(c, { organizationId: invitation.organizationId, ...attribution })
          if (audited.ok) return true
          auditBlocked = audited.response
          return false
        },
      })
    } catch (error) {
      if (error instanceof OrganizationEmailDomainRestrictionError) {
        return c.json({
          error: "account_email_domain_not_allowed",
          message: error.message,
          emailDomain: error.emailDomain,
          allowedEmailDomains: error.allowedEmailDomains,
        }, 409)
      }
      throw error
    }

    if (!accepted) {
      return c.json({ error: "invitation_not_found" }, 404)
    }

    if (accepted.status === "blocked") {
      return auditBlocked ?? c.json({ error: "audit_unavailable" }, 503)
    }

    if (accepted.status === "membership_removed") {
      return c.json({
        error: "membership_removed",
        message: "Your access to this workspace was removed. Ask a workspace admin for a new invite.",
      }, 410)
    }
    if (accepted.status === "scim_deprovisioned") {
      return c.json({
        error: "scim_deprovisioned",
        message: "This member is managed by your identity provider. Restore their access in the IdP.",
      }, 409)
    }

    await setRequestActiveOrganization(c, accepted.member.organizationId)

    const orgRows = await db
      .select({ slug: OrganizationTable.slug })
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, accepted.member.organizationId))
      .limit(1)

    return c.json({
      accepted: true,
      organizationId: accepted.member.organizationId,
      organizationSlug: orgRows[0]?.slug ?? null,
      invitationId: accepted.invitation.id,
    })
    },
  )

  app.patch(
    "/v1/org",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "Update organization",
      description: "Updates organization fields. Requires the Edit organization settings permission. The slug is immutable to avoid breaking dashboard URLs. Only OpenWork Desktop versions with IT-managed updates support enforce desktopUpdateMode; older versions keep updating themselves.",
      responses: {
        200: jsonResponse("Organization updated successfully.", organizationResponseSchema),
        400: jsonResponse("The organization update request body was invalid, contained malformed email domains, or contained an invalid brand icon URL.", updateOrganizationBadRequestSchema),
        401: jsonResponse("The caller must be signed in to update an organization.", unauthorizedSchema),
        402: jsonResponse("Enabling enforced SSO or desktop version controls requires an Enterprise plan.", enterprisePlanRequiredSchema),
        403: jsonResponse("The caller does not have permission to update the requested organization fields. Changing desktopUpdateMode requires an organization admin.", forbiddenSchema),
        404: jsonResponse("The organization could not be found.", notFoundSchema),
        409: jsonResponse("requiring SSO needs the caller's session to have signed in through this organization's SSO.", z.object({ error: z.literal("sso_session_required"), message: z.string(), signInPath: z.string(), signInUrl: z.string().url() })),
      },
    }),
    orgPermissionRoute("organization.update"),
    jsonValidator(updateOrganizationSchema),
    async (c) => updateOrganizationAction(c, c.get("organizationContext"), c.req.valid("json")),
  )

  app.get(
    "/v1/orgs/sso/singleton",
    describeRoute({
      tags: ["Organizations"],
      security: [],
      hide: true,
      summary: "Resolve singleton organization SSO status",
      description: "Returns whether the singleton organization has SSO configured for single-org deployments.",
      responses: {
        200: jsonResponse("Singleton organization SSO status returned successfully.", singleOrgSsoStatusResponseSchema),
      },
    }),
    publicRoute,
    async (c) => {
      const status = await getSingletonSsoStatus()
      return c.json({
        configured: env.orgMode === "single_org" && status.configured,
        ...(withoutRecoveryEmail() ? { contactAdminForPasswordReset: true } : {}),
        organizationSlug: status.organizationSlug,
        signInPath: status.signInPath,
        signInUrl: new URL(status.signInPath, env.betterAuthTrustedOrigins[0] ?? env.betterAuthUrl).toString(),
      })
    },
  )

  app.get(
    "/v1/orgs/sso/resolve",
    describeRoute({
      tags: ["Organizations"],
      security: [],
      hide: true,
      summary: "Resolve sign-in method by email",
      description: "Returns a uniform sign-in routing envelope. SSO routing is resolved by verified domain; non-SSO routing is protected by bot verification and rate limiting. When the domain's organization has SSO, its sign-in URL is always returned: with requireSso true (method sso) SSO is the only way in; otherwise SSO is one option next to method, and ssoRequired says whether the organization itself only opens from an SSO session.",
      responses: {
        200: jsonResponse("Sign-in resolution returned successfully.", resolveSsoByEmailResponseSchema),
        400: jsonResponse("The SSO resolution query parameters were invalid.", invalidRequestSchema),
        403: jsonResponse("Bot verification failed.", botVerificationFailedSchema),
        429: jsonResponse("Too many SSO resolution attempts.", rateLimitedSchema),
      },
    }),
    publicRoute,
    queryValidator(resolveSsoByEmailQuerySchema),
    async (c) => {
      const query = c.req.valid("query")

      const botProtection = await verifyBotProtection()
      if (!botProtection.ok) {
        return c.json({
          error: "bot_verification_failed",
          message: botProtection.message,
        }, botProtection.status)
      }

      const rateLimitKeys = ssoResolveRateLimitKeys(c.req.raw.headers, query.email)
      const retryAfter = await checkSsoResolveRateLimit(rateLimitKeys)
      if (retryAfter !== null) {
        c.header("Retry-After", String(retryAfter))
        return c.json({
          error: "rate_limited",
          message: "Too many sign-in resolution attempts. Try again later.",
        }, 429)
      }

      const requirement = await findEnterpriseAuthRequirementForEmailDomain(query.email)
      const domainPolicy = requirement ? await findDomainSsoRequirement(query.email) : null
      const permitsNonSsoSignIn = Boolean(domainPolicy?.perOrganization && !domainPolicy.policy.restrictDomainToSso)

      const ssoOption = requirement
        ? {
            ssoRequired: domainPolicy ? organizationRequiresSsoSession(domainPolicy.policy) : true,
            organizationSlug: requirement.organizationSlug,
            signInPath: requirement.signInPath,
            signInUrl: new URL(requirement.signInPath, env.betterAuthTrustedOrigins[0] ?? env.betterAuthUrl).toString(),
          }
        : null

      if (ssoOption && !permitsNonSsoSignIn) {
        return c.json({ requireSso: true, method: "sso", ...ssoOption, ssoRequired: true })
      }

      const method = await resolveNonSsoSignInMethodForEmail(query.email)
      if (method === "signup") {
        const missRetryAfter = await checkSsoResolveMissRateLimit(rateLimitKeys.domainMiss)
        if (missRetryAfter !== null) {
          c.header("Retry-After", String(missRetryAfter))
          return c.json({
            error: "rate_limited",
            message: "Too many sign-in resolution attempts. Try again later.",
          }, 429)
        }
      }

      return c.json({
        requireSso: false,
        method,
        ...(ssoOption ?? {}),
      })
    },
  )

  app.get("/v1/org/sandbox-status", describeRoute({
    "x-mcp": true,
    tags: ["Organizations"], summary: "Get the current organization's sandbox trial status",
    description: "Returns the sandbox lifecycle state for the signed-in member. A null state means the organization has no sandbox notice.",
    responses: {
      200: jsonResponse("Sandbox status for the active organization.", memberSandboxStatusSchema),
      401: jsonResponse("Sign-in required.", unauthorizedSchema),
      404: jsonResponse("Organization unavailable.", notFoundSchema),
    },
  }), orgMemberRoute(), async c => {
    c.header("Cache-Control", "no-store")
    const { organization, features } = c.get("organizationContext")
    if (!features.endedSandboxNotice) return c.json({ state: null })
    const [row] = await db.select({ expiresAt: SandboxOrganizationTable.expiresAt, closedAt: SandboxOrganizationTable.closedAt })
      .from(SandboxOrganizationTable).where(eq(SandboxOrganizationTable.organizationId, organization.id)).limit(1)
    return c.json({ state: row ? sandboxState(row) : null })
  })

  app.get(
    "/v1/org",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "Get active organization",
      description: "Returns the active organization from the current session, including its owner, the current member record, and their team memberships. Invitations are listed only for callers with the Invite people permission; pending people still appear in members. Set view=settings to skip members, teams, invitations and the owner profile while retaining the current member and their teams.",
      responses: {
        200: jsonResponse("Organization context returned successfully.", z.union([organizationContextResponseSchema, organizationSettingsResponseSchema])),
        400: jsonResponse("The requested organization view or scope is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to load organization context.", unauthorizedSchema),
        404: jsonResponse("The organization could not be found.", notFoundSchema),
      },
    }),
    orgMemberRoute(),
    queryValidator(organizationViewQuerySchema),
    resolveMemberTeamsMiddleware,
    resolveMemberPermissionsMiddleware,
    async (c) => {
      const { view } = c.req.valid("query")
      const payload = c.get("organizationContext")

      const memberPermissions = await memberPermissionsForOrganizationContext(payload, c.get("memberTeams"))
      const currentOrganization = payload.organization
      const features = payload.features
      const cloudEnabled = cloudHostingAvailable({ orgMode: env.orgMode, openworkWebEnabled: env.openworkWebEnabled })
        && (await getOpenWorkWebAccess(payload.organization.id)).hasAccess
        && payload.currentMember.openworkWeb
      const [directory, ssoRows, scimRows, openworkModules] = await Promise.all([
        view === "settings" ? null : loadOrganizationDirectory(payload.organization.id),
        db
          .select({ id: SsoConnectionTable.id })
          .from(SsoConnectionTable)
          .where(eq(SsoConnectionTable.organizationId, payload.organization.id))
          .limit(1),
        db
          .select({ id: ScimProviderTable.id })
          .from(ScimProviderTable)
          .where(eq(ScimProviderTable.organizationId, payload.organization.id))
          .limit(1),
        features.openworkModules === true && moduleAccess({
          organizationId: payload.organization.id,
          memberId: payload.currentMember.id,
          userId: payload.currentMember.userId,
        }).catch(() => false),
      ])
      const serviceReadiness = await cachedOrganizationServiceReadiness()
      const mapEnabled = features.deploymentCapabilitiesView && memberPermissions.keys.has("organization.update")
      const automation = mapEnabled ? automationAvailabilityFor({
        metadata: currentOrganization.metadata,
        headlessRunnerConfigured: headlessAutomationsConfigured(),
      }) : undefined
      const session = c.get("session")
      const canCheckServices = mapEnabled && session && !session.organizationScopeId && !c.get("apiKey")
        ? await isAdminRouteUserId(payload.currentMember.userId).catch(() => false) : false
      const showSizes = mapEnabled && memberPermissions.keys.has("computers.view") && env.features.deployment === "cloud"

      const context = {
        ...payload,
        currentMember: {
          ...payload.currentMember,
          permissions: sortedPermissionKeys(memberPermissions.keys),
        },
        organization: {
          ...payload.organization,
          metadata: serializeMemberFacingOrganizationMetadata(payload.organization.metadata),
        },
        currentMemberTeams: c.get("memberTeams") ?? [],
        canManageDeploymentServices: await canManageDeploymentServices({ user: c.get("user"), session: c.get("session"), apiKey: c.get("apiKey") }),
        deploymentCapabilities: {
          ...deploymentCapabilities(),
          deployment: env.features.deployment,
          ...(serviceReadiness ? { serviceReadiness } : {}),
          ...(automation ? { controlMap: {
            canCheckServices,
            automationRuntime: env.automations.runtimeEnabled,
            desktopEnabled: env.automations.enabled,
            runnerConfigured: automation.headlessRunnerConfigured,
            policy: automation.settings,
            ...(showSizes ? { computerSizesConfigured: Object.values(cloudComputerSizeMachines()).some(Boolean) } : {}),
          } } : {}),
        },
        plan: parseOrganizationPlan(currentOrganization.metadata),
        entitlements: getOrganizationEntitlements(currentOrganization.metadata),
        features: clientFeatures({ ...features, openworkModules }),
        capabilities: {
          auditLogs: env.auditVisibilityEnabled,
          gatewayDashboard: true,
          personalDrive: features.personalDrives && await driveConnected(currentOrganization.id),
          orgManagedDashboards: false,
          mcpConnections: true,
          appMcpServers: env.appMcpServersEnabled,
          workflows: true,
          installLinks: true,
          openworkWeb: isOpenWorkWebAvailableForOrganization(payload.organization.metadata),
          workbot: workbotOrigin() !== null,
          enterpriseByCard: enterpriseSoldByCard(),
          ...(cloudEnabled ? { cloud: true } : {}),
        },
        authMethods: {
          sso: Boolean(ssoRows[0]),
          scim: Boolean(scimRows[0]),
        },
      }

      if (!directory) {
        c.header("Cache-Control", "private, no-store")
        return c.json({ ...context, view: "settings", orgMode: env.orgMode, publicApiUrl: env.apiPublicUrl })
      }

      const owner = directory.members.find((member) => member.isOwner)
      const managesInvitations = memberPermissions.keys.has("invitations.manage")
      return c.json({
        ...context,
        ...directory,
        members: managesInvitations ? directory.members : directory.members.map((member) => ({ ...member, inviteId: null })),
        invitations: managesInvitations ? directory.invitations : [],
        organization: {
          ...context.organization,
          owner: owner ? {
            memberId: owner.id,
            userId: owner.user.id,
            name: owner.user.name,
            email: owner.user.email,
            image: owner.user.image,
          } : null,
        },
      })
    },
  )
}
