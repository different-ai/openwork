import { moduleChange, moduleRun, moduleSet, moduleView } from "@openwork/types/modules"
import type { Hono, MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute, validator } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, requireOrgPermission } from "../../middleware/index.js"
import { ModuleApprovalRequired, runModule, viewOf } from "../../modules/dispatch.js"
import { change, moduleAccess, snapshot, type Actor } from "../../modules/registry.js"
import { jsonResponse } from "../../openapi.js"
import { roleIncludesPrivileged } from "../../organization-member-guards.js"
import { cameThroughConnect } from "../../session.js"
import type { OrgRouteVariables } from "./shared.js"

type ModuleRouteEnv = { Variables: OrgRouteVariables }
const enabled = requireFeature("openworkModules")
const manage = requireOrgPermission("agent_permissions.manage")
const tags = ["Plugins"]
const revision = z.number().int().nonnegative()

const memberView = moduleView
const memberState = z.object({ revision, modules: z.array(memberView) })
const sourceState = z.object({ revision, modules: moduleSet })
const changedState = z.object({ revision })
const runResult = z.object({ text: z.string().max(64 * 1024) })

const directSession: MiddlewareHandler<ModuleRouteEnv> = async (c, next) => {
  c.header("Cache-Control", "no-store")

  if (c.get("apiKey") || !c.get("signInSessionId") || !c.get("session")?.token || cameThroughConnect(c.req.raw.headers)) {
    return c.json({ error: "forbidden" }, 403)
  }
  await next()
}

const administrator: MiddlewareHandler<ModuleRouteEnv> = async (c, next) => {
  const org = c.get("organizationContext")
  if (!org || !roleIncludesPrivileged(org.currentMember.role)) return c.json({ error: "forbidden" }, 403)
  await next()
}

function actor(org: NonNullable<OrgRouteVariables["organizationContext"]>): Actor {
  return { organizationId: org.organization.id, userId: org.currentMember.userId, memberId: org.currentMember.id }
}

function limitJson(maxSize: number) {
  return bodyLimit({ maxSize, onError: c => c.json({ error: "payload_too_large" }, 413) })
}

function moduleJson<T extends z.ZodType>(schema: T) {
  return validator("json", schema, (result, c) => {
    if (!result.success) return c.json({ error: "invalid_request" }, 400)
  })
}

const conflict = jsonResponse("Reload modules and use the current revision.", z.object({ error: z.literal("revision_conflict") }))

export function registerOrgModuleRoutes<T extends ModuleRouteEnv>(app: Hono<T>) {
  app.get("/v1/org/modules", describeRoute({
    "x-mcp": false, tags, summary: "List OpenWork modules",
    description: "Get the installed revision, reviewed client actions and requested scopes, without backend source.",
    responses: { 200: jsonResponse("Current module views.", memberState) },
  }), orgMemberRoute(), directSession, enabled, async c => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    try {
      if (!await moduleAccess(actor(org))) return c.json({ error: "feature_disabled", feature: "openworkModules" }, 404)
      const current = await snapshot(org.organization.id)
      return c.json(memberState.parse({ revision: current.revision, modules: current.modules.map(viewOf) }))
    } catch {
      return c.json({ error: "modules_unavailable" }, 503)
    }
  })

  app.get("/v1/org/modules/source", describeRoute({
    "x-mcp": false, tags, summary: "Read installed OpenWork module source",
    description: "An organization owner or admin with Manage Agent Permissions can review full manifests at the current revision.",
    responses: { 200: jsonResponse("Current installed manifests.", sourceState) },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, async c => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    try {
      if (!await moduleAccess(actor(org), "source")) return c.json({ error: "forbidden" }, 403)
      return c.json(sourceState.parse(await snapshot(org.organization.id)))
    } catch {
      return c.json({ error: "modules_unavailable" }, 503)
    }
  })

  app.put("/v1/org/modules", describeRoute({
    "x-mcp": false, tags, summary: "Publish or remove an OpenWork module",
    description: "An organization owner or admin with Manage Agent Permissions can change one module at the expected revision. A null manifest removes it.",
    responses: { 200: jsonResponse("New revision.", changedState), 409: conflict },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, limitJson(256 * 1024), moduleJson(moduleChange), async c => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    const input = c.req.valid("json")
    addAuditRequestResource(c, { type: "module", id: input.moduleId, relationship: "target" })
    try {
      const result = await change(actor(org), input)
      return result ? c.json(changedState.parse(result)) : c.json({ error: "revision_conflict" }, 409)
    } catch {
      return c.json({ error: "module_change_unavailable" }, 503)
    }
  })

  app.post("/v1/org/modules/run", describeRoute({
    "x-mcp": false, tags, summary: "Run an installed OpenWork module action",
    description: "Run an action at the given revision using only the signed-in member's access. Actions may call models or connectors.",
    responses: { 200: jsonResponse("Action text result.", runResult), 409: conflict,
      428: jsonResponse("Review the requested tool in OpenWork before running again.", z.object({ error: z.literal("needs_approval") })) },
  }), orgMemberRoute(), directSession, enabled, limitJson(128 * 1024), moduleJson(moduleRun), async c => {
    const org = c.get("organizationContext")
    if (!org) return c.json({ error: "organization_not_found" }, 404)
    const input = c.req.valid("json")
    addAuditRequestResource(c, { type: "module", id: input.moduleId, relationship: "target" })
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90_000)])
    try {
      const text = await runModule(actor(org), input, signal)
      signal.throwIfAborted()
      return c.json(runResult.parse({ text }))
    } catch (error) {
      if (signal.aborted) return c.json({ error: "module_run_aborted" }, 504)
      if (!await moduleAccess(actor(org)).catch(() => false)) return c.json({ error: "module_unavailable" }, 403)
      if (error instanceof ModuleApprovalRequired) return c.json({ error: "needs_approval" }, 428)

      const current = await snapshot(org.organization.id).catch(() => null)
      if (current && current.revision !== input.revision) return c.json({ error: "revision_conflict" }, 409)
      return c.json({ error: "module_unavailable" }, 403)
    }
  })
}
