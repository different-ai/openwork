import type { MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { validator } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { requireOrgPermission } from "../../middleware/index.js"
import type { Actor } from "../../modules/registry.js"
import { forbiddenSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { roleIncludesPrivileged } from "../../organization-member-guards.js"
import { cameThroughConnect } from "../../session.js"
import type { OrgRouteVariables } from "./shared.js"

export type ModuleRouteEnv = { Variables: OrgRouteVariables }
export const enabled = requireFeature("openworkModules")
export const manage = requireOrgPermission("agent_permissions.manage")
export const security = [{ bearerAuth: [] }]
export const moduleErrors = {
  401: jsonResponse("Sign in to continue.", unauthorizedSchema),
  403: jsonResponse("A direct user session and current grants are required.", forbiddenSchema),
  404: jsonResponse("Organization not found or OpenWork modules disabled.", notFoundSchema),
  503: jsonResponse("The installation or its access checks are unavailable.", z.object({ error: z.string() })),
}
export const bodyErrors = {
  400: jsonResponse("The submitted request or release is invalid.", z.object({ error: z.string() })),
  413: jsonResponse("The request exceeds the allowed size.", z.object({ error: z.literal("payload_too_large") })),
}

export const directSession: MiddlewareHandler<ModuleRouteEnv> = async (c, next) => {
  c.header("Cache-Control", "no-store")

  if (c.get("apiKey") || !c.get("signInSessionId") || !c.get("session")?.token || cameThroughConnect(c.req.raw.headers)) {
    return c.json({ error: "forbidden" }, 403)
  }
  await next()
}

export const administrator: MiddlewareHandler<ModuleRouteEnv> = async (c, next) => {
  const org = c.get("organizationContext")
  if (!org || !roleIncludesPrivileged(org.currentMember.role)) return c.json({ error: "forbidden" }, 403)
  await next()
}

export function actor(org: NonNullable<OrgRouteVariables["organizationContext"]>): Actor {
  return { organizationId: org.organization.id, userId: org.currentMember.userId, memberId: org.currentMember.id }
}

export function limitJson(maxSize: number) {
  return bodyLimit({ maxSize, onError: c => c.json({ error: "payload_too_large" }, 413) })
}

export function moduleJson<T extends z.ZodType>(schema: T) {
  return validator("json", schema, (result, c) => {
    if (!result.success) return c.json({ error: "invalid_request" }, 400)
  })
}
