import type { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"
import { deleteOrganizationScimConnection, getOrganizationScimConnection, getOrganizationScimHealth, getScimBaseUrl, reconcileOrganizationScimDrift, rotateOrganizationScimToken } from "../../scim.js"
import { scimTeamLinkCandidates, ScimAdminTeamRequiresAdmin, ScimTeamLinkConflict, type ScimTeamLink } from "../../scim-team-links.js"
import { setScimGroupMappingMode } from "../../scim-groups.js"
import { db } from "../../db.js"
import { hasEnabledOrganizationSsoConnection } from "../../sso.js"
import { ORGANIZATION_AUDIT_ACTIONS } from "../../audit-events.js"
import { appendDomainChangesAfterCommit, finishLegacyAuditAction } from "../../audit/domain/legacy.js"
import { scimReconciledEvent, scimTokenRotatedEvent } from "../../audit/domain/scim.js"
import { auditChangeCapture, type AuditChangeCapture } from "../../audit/request-capture.js"
import { jsonValidator, orgPermissionRoute } from "../../middleware/index.js"
import { checkEntitlement } from "../../entitlements.js"
import { denTypeIdSchema, enterprisePlanRequiredSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"
import { getFreshPrivilegedSessionRequiredResponse, hasFreshPrivilegedSession, permissionDeniedResponse, permissionFailureHeaders } from "./shared.js"
import { requiresAdminError } from "../../agent-error-envelope.js"
import { ADMIN_GRANT_REQUIRES_ADMIN_MESSAGE } from "../../permissions/role-assignment.js"
import { PermissionRevokedError } from "../../permissions/in-transaction.js"

const invalidRequestSchema = z.object({
  error: z.literal("invalid_request"),
  details: z.array(z.object({
    message: z.string(),
    path: z.array(z.union([z.string(), z.number()])).optional(),
  }).passthrough()),
}).meta({ ref: "ScimInvalidRequestError" })

const unauthorizedSchema = z.object({
  error: z.literal("unauthorized"),
}).meta({ ref: "ScimUnauthorizedError" })

const organizationNotFoundSchema = z.object({
  error: z.literal("organization_not_found"),
}).meta({ ref: "ScimOrganizationNotFoundError" })

const forbiddenSchema = z.object({
  error: z.enum(["forbidden", "reauth"]),
  reason: z.string().optional(),
  message: z.string(),
}).meta({ ref: "ScimForbiddenError" })

const ssoRequiredSchema = z.object({
  error: z.literal("sso_required"),
  message: z.string(),
}).meta({ ref: "ScimSsoRequiredError" })

const teamLinkSchema = z.object({ groupId: denTypeIdSchema("scimGroup"), teamId: denTypeIdSchema("team") })

const scimConnectionSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  organizationId: z.string(),
  groupMappingMode: z.enum(["metadata_only", "create_teams"]),
  linkableTeams: z.array(teamLinkSchema.extend({ name: z.string(), grantsOrganizationAdmin: z.boolean() })).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).meta({ ref: "OrganizationScimConnection" })

const scimHealthSchema = z.object({
  unresolvedFailureCount: z.number().int().nonnegative(),
  lastFailureAt: z.string().datetime().nullable(),
  lastFailureAction: z.string().nullable(),
  lastFailureMessage: z.string().nullable(),
  nextRetryAt: z.string().datetime().nullable(),
  lastSuccessfulSyncAt: z.string().datetime().nullable(),
}).meta({ ref: "OrganizationScimHealth" })

const scimConnectionResponseSchema = z.object({
  baseUrl: z.string().url(),
  ssoReady: z.boolean(),
  connection: scimConnectionSchema.nullable(),
  health: scimHealthSchema,
}).meta({ ref: "OrganizationScimConnectionResponse" })

const rotateScimTokenResponseSchema = z.object({
  baseUrl: z.string().url(),
  ssoReady: z.literal(true),
  connection: scimConnectionSchema,
  scimToken: z.string().min(1),
  health: scimHealthSchema,
}).meta({ ref: "RotateOrganizationScimTokenResponse" })

const scimReconciliationResponseSchema = z.object({
  checked: z.number().int().nonnegative(),
  repaired: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
}).meta({ ref: "OrganizationScimReconciliationResponse" })

const updateScimSettingsSchema = z.object({
  teamLinks: z.array(teamLinkSchema).optional().describe("Empty, matching teams explicitly selected for linking when group synchronization is enabled."),
  groupMappingMode: z.enum(["metadata_only", "create_teams"]),
})

function serializeConnection(connection: NonNullable<Awaited<ReturnType<typeof getOrganizationScimConnection>>>) {
  return {
    id: connection.id,
    providerId: connection.providerId,
    organizationId: connection.organizationId,
    groupMappingMode: connection.groupMappingMode === "create_teams" ? "create_teams" : "metadata_only",
    createdAt: connection.createdAt.toISOString(),
    updatedAt: connection.updatedAt.toISOString(),
  }
}

function serializeHealth(health: Awaited<ReturnType<typeof getOrganizationScimHealth>>) {
  return {
    unresolvedFailureCount: health.unresolvedFailureCount,
    lastFailureAt: health.lastFailureAt?.toISOString() ?? null,
    lastFailureAction: health.lastFailureAction,
    lastFailureMessage: health.lastFailureMessage,
    nextRetryAt: health.nextRetryAt?.toISOString() ?? null,
    lastSuccessfulSyncAt: health.lastSuccessfulSyncAt?.toISOString() ?? null,
  }
}

type ScimConnection = NonNullable<Awaited<ReturnType<typeof getOrganizationScimConnection>>>
type ScimOrganizationPayload = NonNullable<OrgRouteVariables["organizationContext"]>

export async function updateScimGroupMappingMode(input: {
  payload: ScimOrganizationPayload
  connection: ScimConnection
  mode: "metadata_only" | "create_teams"
  teamLinks?: ScimTeamLink[]
  capture: AuditChangeCapture | null
}): Promise<{ ok: true } | { ok: false; permission: PermissionRevokedError["key"] }> {
  const { payload, capture } = input
  let auditEventIds: string[]
  try {
    auditEventIds = await setScimGroupMappingMode({ provider: input.connection, mode: input.mode, teamLinks: input.teamLinks, actorMemberId: payload.currentMember.id }, capture)
  } catch (error) {
    if (!(error instanceof PermissionRevokedError)) throw error
    return { ok: false, permission: error.key }
  }
  await finishLegacyAuditAction(capture, {
    organizationId: payload.organization.id,
    actorUserId: payload.currentMember.userId,
    action: ORGANIZATION_AUDIT_ACTIONS.scimGroupMappingUpdated,
    payload: { groupMappingMode: input.mode },
  }, auditEventIds)
  return { ok: true }
}

export function registerOrgScimRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/scim",
    describeRoute({
      "x-mcp": false,
      tags: ["SCIM"],
      summary: "Get organization SCIM connection",
      description: "Returns the SCIM provisioning base URL, group-to-team mapping mode, and current connector metadata for the selected organization.",
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: "Organization SCIM configuration",
          content: {
            "application/json": {
              schema: resolver(scimConnectionResponseSchema),
            },
          },
        },
        400: {
          description: "Invalid request",
          content: {
            "application/json": {
              schema: resolver(invalidRequestSchema),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: {
            "application/json": {
              schema: resolver(unauthorizedSchema),
            },
          },
        },
        403: {
          description: "The caller needs the View SCIM provisioning permission.",
          content: {
            "application/json": {
              schema: resolver(forbiddenSchema),
            },
          },
        },
        404: {
          description: "Organization not found",
          content: {
            "application/json": {
              schema: resolver(organizationNotFoundSchema),
            },
          },
        },
      },
    }),
    orgPermissionRoute("scim.view"),
    async (c) => {
      const payload = c.get("organizationContext")
      const [connection, health, ssoReady] = await Promise.all([
        getOrganizationScimConnection(payload.organization.id),
        getOrganizationScimHealth(payload.organization.id),
        hasEnabledOrganizationSsoConnection(payload.organization.id),
      ])

      return c.json({
        baseUrl: getScimBaseUrl(),
        ssoReady,
        connection: connection ? {
          ...serializeConnection(connection),
          linkableTeams: c.get("memberPermissions")?.has("scim.manage") && c.get("memberPermissions")?.has("teams.manage")
            ? await scimTeamLinkCandidates(connection) : [],
        } : null,
        health: serializeHealth(health),
      })
    },
  )

  app.post(
    "/v1/scim/token",
    describeRoute({
      "x-mcp": false,
      tags: ["SCIM"],
      summary: "Create or rotate an organization SCIM token",
      description: "Creates the organization SCIM provisioning connector if needed and returns a freshly rotated bearer token.",
      hide: process.env.NODE_ENV === "production",
      security: [{ bearerAuth: [] }],
      responses: {
        201: {
          description: "Organization SCIM token created",
          content: {
            "application/json": {
              schema: resolver(rotateScimTokenResponseSchema),
            },
          },
        },
        400: {
          description: "Invalid request",
          content: {
            "application/json": {
              schema: resolver(invalidRequestSchema),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: {
            "application/json": {
              schema: resolver(unauthorizedSchema),
            },
          },
        },
        403: {
          description: "The caller needs the Manage SCIM provisioning permission and a recent sign-in.",
          content: {
            "application/json": {
              schema: resolver(forbiddenSchema),
            },
          },
        },
        402: {
          description: "SCIM provisioning requires an Enterprise plan.",
          content: {
            "application/json": {
              schema: resolver(enterprisePlanRequiredSchema),
            },
          },
        },
        409: {
          description: "An enabled SSO connection is required before creating or rotating a SCIM token.",
          content: {
            "application/json": {
              schema: resolver(ssoRequiredSchema),
            },
          },
        },
        404: {
          description: "Organization not found",
          content: {
            "application/json": {
              schema: resolver(organizationNotFoundSchema),
            },
          },
        },
      },
    }),
    orgPermissionRoute("scim.manage"),
    async (c) => {
      const payload = c.get("organizationContext")
      const entitlement = checkEntitlement(payload.organization.metadata, "scim")
      if (!entitlement.ok) {
        return c.json(entitlement.response, entitlement.status)
      }
      const ssoReady = await hasEnabledOrganizationSsoConnection(payload.organization.id)
      if (!ssoReady) {
        return c.json({
          error: "sso_required",
          message: "Configure an enabled SSO connection before creating or rotating a SCIM token.",
        }, 409)
      }

      const rotated = await rotateOrganizationScimToken({
        organizationId: payload.organization.id,
        headers: c.req.raw.headers,
      })
      const capture = auditChangeCapture(c)
      const auditEventIds = await appendDomainChangesAfterCommit(capture, "scim_connection.token_rotated", async () => [
        scimTokenRotatedEvent(payload.organization.id, rotated.previous, rotated.connection),
      ])
      const health = await getOrganizationScimHealth(payload.organization.id)

      await finishLegacyAuditAction(capture, {
        organizationId: payload.organization.id,
        actorUserId: payload.currentMember.userId,
        action: ORGANIZATION_AUDIT_ACTIONS.scimTokenRotated,
        payload: {
          scimProviderId: rotated.connection.id,
          providerId: rotated.connection.providerId,
        },
      }, auditEventIds)

      return c.json({
        baseUrl: getScimBaseUrl(),
        ssoReady: true,
        connection: serializeConnection(rotated.connection),
        scimToken: rotated.scimToken,
        health: serializeHealth(health),
      }, 201)
    },
  )

  app.patch(
    "/v1/scim",
    describeRoute({
      "x-mcp": false,
      tags: ["SCIM"],
      summary: "Update organization SCIM settings",
      description: "Controls whether provisioned SCIM Groups remain metadata or create and manage organization teams.",
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: "Organization SCIM settings updated",
          content: { "application/json": { schema: resolver(scimConnectionResponseSchema) } },
        },
        401: { description: "Unauthorized" },
        403: { description: "The caller needs the Manage SCIM provisioning permission and a recent sign-in." },
        404: { description: "SCIM connection not found" },
        409: {
          description: "The selected teams are no longer eligible to link.",
          content: { "application/json": { schema: resolver(z.object({ error: z.literal("team_link_conflict"), message: z.string() })) } },
        },
      },
    }),
    orgPermissionRoute("scim.manage"),
    jsonValidator(updateScimSettingsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      const connection = await getOrganizationScimConnection(payload.organization.id)
      if (!connection) {
        return c.json({ error: "not_found", message: "Create the SCIM connector before enabling group mapping." }, 404)
      }

      const input = c.req.valid("json")
      if (input.teamLinks?.length && (c.get("apiKey") || !hasFreshPrivilegedSession({ session: c.get("session") }))) {
        return c.json(getFreshPrivilegedSessionRequiredResponse(), 403)
      }
      let mappingUpdated
      try {
        mappingUpdated = await updateScimGroupMappingMode({ payload, connection, mode: input.groupMappingMode, teamLinks: input.teamLinks, capture: auditChangeCapture(c) })
      } catch (error) {
        if (error instanceof ScimAdminTeamRequiresAdmin) return c.json({ error: "forbidden", ...requiresAdminError(ADMIN_GRANT_REQUIRES_ADMIN_MESSAGE) }, 403)
        if (error instanceof ScimTeamLinkConflict) return c.json({ error: "team_link_conflict", message: error.message }, 409)
        throw error
      }
      if (!mappingUpdated.ok) {
        const denied = permissionDeniedResponse(mappingUpdated.permission)
        return c.json(denied, 403, permissionFailureHeaders(denied))
      }

      const [updated, health, ssoReady] = await Promise.all([
        getOrganizationScimConnection(payload.organization.id, db.$primary),
        getOrganizationScimHealth(payload.organization.id),
        hasEnabledOrganizationSsoConnection(payload.organization.id),
      ])
      if (!updated) {
        return c.json({ error: "not_found", message: "SCIM connection not found." }, 404)
      }
      return c.json({
        baseUrl: getScimBaseUrl(),
        ssoReady,
        connection: serializeConnection(updated),
        health: serializeHealth(health),
      })
    },
  )

  app.post(
    "/v1/scim/reconcile",
    describeRoute({
      "x-mcp": false,
      tags: ["SCIM"],
      summary: "Run organization SCIM drift reconciliation",
      description: "Checks local SCIM-managed identities for inconsistent organization membership or provider-account state and records unresolved drift for retry or manual review.",
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: "SCIM reconciliation completed.",
          content: {
            "application/json": {
              schema: resolver(scimReconciliationResponseSchema),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: {
            "application/json": {
              schema: resolver(unauthorizedSchema),
            },
          },
        },
        403: {
          description: "The caller needs the Manage SCIM provisioning permission and a recent sign-in.",
          content: {
            "application/json": {
              schema: resolver(forbiddenSchema),
            },
          },
        },
        404: {
          description: "Organization not found",
          content: {
            "application/json": {
              schema: resolver(organizationNotFoundSchema),
            },
          },
        },
      },
    }),
    orgPermissionRoute("scim.manage"),
    async (c) => {
      const payload = c.get("organizationContext")
      const result = await reconcileOrganizationScimDrift(payload.organization.id)
      const capture = auditChangeCapture(c)
      const auditEventIds = await appendDomainChangesAfterCommit(capture, "scim_connection.reconciled", async () => [
        capture ? scimReconciledEvent(capture, await getOrganizationScimConnection(payload.organization.id), result) : null,
      ])
      await finishLegacyAuditAction(capture, {
        organizationId: payload.organization.id,
        actorUserId: payload.currentMember.userId,
        action: ORGANIZATION_AUDIT_ACTIONS.scimReconciliationRun,
        payload: result,
      }, auditEventIds)
      return c.json(result)
    },
  )

  app.delete(
    "/v1/scim",
    describeRoute({
      "x-mcp": false,
      tags: ["SCIM"],
      summary: "Delete an organization SCIM connection",
      description: "Deletes the organization SCIM connection and invalidates the current bearer token.",
      security: [{ bearerAuth: [] }],
      responses: {
        204: {
          description: "Organization SCIM connection deleted",
        },
        400: {
          description: "Invalid request",
          content: {
            "application/json": {
              schema: resolver(invalidRequestSchema),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: {
            "application/json": {
              schema: resolver(unauthorizedSchema),
            },
          },
        },
        403: {
          description: "The caller needs the Manage SCIM provisioning permission and a recent sign-in.",
          content: {
            "application/json": {
              schema: resolver(forbiddenSchema),
            },
          },
        },
        404: {
          description: "Organization not found",
          content: {
            "application/json": {
              schema: resolver(organizationNotFoundSchema),
            },
          },
        },
      },
    }),
    orgPermissionRoute("scim.manage"),
    async (c) => {
      const payload = c.get("organizationContext")
      const capture = auditChangeCapture(c)
      let deleted: Awaited<ReturnType<typeof deleteOrganizationScimConnection>>
      try {
        deleted = await deleteOrganizationScimConnection(payload.organization.id, capture, payload.currentMember.id)
      } catch (error) {
        if (!(error instanceof PermissionRevokedError)) throw error
        const denied = permissionDeniedResponse(error.key)
        return c.json(denied, 403, permissionFailureHeaders(denied))
      }
      if (deleted) {
        await finishLegacyAuditAction(capture, {
          organizationId: payload.organization.id,
          actorUserId: payload.currentMember.userId,
          action: ORGANIZATION_AUDIT_ACTIONS.scimConnectionDeleted,
        }, deleted.auditEventIds)
      }
      return c.body(null, 204)
    },
  )
}
