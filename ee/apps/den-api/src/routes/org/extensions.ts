import {
  extensionAudienceChange, extensionCatalog, extensionChange, extensionInvocation, extensionPin,
  extensionSnapshot, extensionSourceCatalog, extensionStatus, MAX_EXTENSION_BYTES, modelBehaviorCatalog,
} from "@openwork/types/extensions"
import {
  workspaceChange, workspaceGuestResponse, workspaceGuestView, workspaceRead, workspaceResult, workspaceTurn, type WorkspaceOperation,
} from "@openwork/types/extension-workspace"
import { workspaceRequestFor } from "../../modules/workspaces.js"
import { guestView } from "../../modules/workspace-guest.js"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource, attributeAuditRequest, auditSessionUserAttribution } from "../../audit/request-capture.js"
import { orgMemberRoute, paramValidator, queryValidator, userSessionRoute } from "../../middleware/index.js"
import {
  callInstallation, changeAudience, changeInstallation, InstallationError, installationStatus, listInstallations, modelBehaviors, readInstallation, type Principal,
} from "../../modules/extension-registry.js"
import { jsonResponse } from "../../openapi.js"
import { actor, administrator, bodyErrors, directSession, enabled, limitJson, manage, moduleErrors, moduleJson, security, type ModuleRouteEnv } from "./module-access.js"

const tags = ["Plugins"]

const pinParams = z.object({
  id: extensionPin.shape.id,
  digest: extensionPin.shape.digest,
  revision: z.string().regex(/^[1-9][0-9]{0,9}$/).refine(value => Number(value) <= 0xffff_ffff),
})
const failures = {
  ...moduleErrors,
  504: jsonResponse("The extension request was cancelled or timed out.", z.object({ error: z.literal("extension_aborted") })),
}
const pinErrors = {
  400: jsonResponse("Invalid installation reference.", z.object({ error: z.literal("invalid_request") })),
  409: jsonResponse("Check the current revision or reconcile a previously reserved request before continuing.", z.object({ error: z.string() })),
  502: jsonResponse("The approved service could not be verified or did not return a valid response.", z.object({ error: z.literal("backend_unavailable") })),
}

function reference(c: Context, params: z.infer<typeof pinParams>) {
  addAuditRequestResource(c, { type: "extension_release", id: params.digest })
  return { ...params, revision: Number(params.revision) }
}

async function respond<T extends ModuleRouteEnv>(c: Context<T>, operation: (principal: Principal, signal: AbortSignal) => Promise<object>) {
  const org = c.get("organizationContext")
  const sessionId = c.get("signInSessionId")
  const sessionToken = c.get("session")?.token
  if (!org || !sessionId || !sessionToken) return c.json({ error: "forbidden" }, 403)
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(45_000)])
  try {
    const result = await operation({ actor: actor(org), sessionId, sessionToken }, signal)
    signal.throwIfAborted()
    return c.json(result)
  } catch (error) {
    if (signal.aborted) return c.json({ error: "extension_aborted" }, 504)
    if (error instanceof InstallationError) return c.json({ error: error.code }, error.status)
    return c.json({ error: "extension_unavailable" }, 503)
  }
}

const workspaceResponses = {
  ...failures, ...bodyErrors, 403: jsonResponse("Access denied or a fresh sign-in is required.", z.object({ error: z.string() })),
  409: jsonResponse("The workspace changed or reached a limit.", z.object({ error: z.string() })),
  200: jsonResponse("The authorized workspace response.", workspaceResult),
}

function workspace<T extends ModuleRouteEnv>(
  c: Context<T>, params: z.infer<typeof pinParams>, { memberId, operation }: { memberId: string; operation: WorkspaceOperation },
) {
  c.header("Cache-Control", "private, no-store")
  const ref = reference(c, params)
  addAuditRequestResource(c, { type: "workspace_operation", id: operation.op })
  if ("workspaceId" in operation) addAuditRequestResource(c, { type: "extension_workspace", id: operation.workspaceId })
  return respond(c, (principal, signal) => workspaceRequestFor(principal, ref, memberId, operation, signal))
}

export function registerOrgExtensionRoutes<T extends ModuleRouteEnv>(app: Hono<T>) {
  app.get("/v1/org/extensions", describeRoute({
    "x-mcp": false, tags, security, summary: "List available OpenWork extensions",
    description: "List approved releases available to the signed-in member, including the exact revision and digest to load.",
    responses: { ...failures, 200: jsonResponse("Available installations.", extensionCatalog) },
  }), orgMemberRoute(), directSession, enabled, c => respond(c, principal => listInstallations(principal)))

  app.get("/v1/org/extensions/behaviors", describeRoute({
    "x-mcp": false, tags, security, summary: "Discover approved model behaviors",
    description: "List installed model behaviors and eligible Gateway routes for the current member. The engine checks direct provider access independently.",
    responses: { ...failures, 200: jsonResponse("Current member and approved routes.", modelBehaviorCatalog) },
  }), orgMemberRoute(), directSession, enabled, c => respond(c, modelBehaviors))

  app.get("/v1/org/extensions/source", describeRoute({
    "x-mcp": false, tags, security, summary: "List installed OpenWork extensions",
    description: "An organization owner or admin with Manage Agent Permissions can review all active installation pins, including unavailable services.",
    responses: { ...failures, 200: jsonResponse("Current installations and assigned audience.", extensionSourceCatalog) },
  }), orgMemberRoute(), directSession, enabled, administrator, c => respond(c, principal => listInstallations(principal, true)))

  const extension = z.object({ id: extensionPin.shape.id })
  app.get("/v1/org/extensions/:id/status", describeRoute({
    "x-mcp": false, tags, security, summary: "Check my extension access",
    description: "Explain whether this member can use an assigned extension. Unknown and unassigned extensions return the same status.",
    responses: { ...failures, 400: pinErrors[400], 409: pinErrors[409], 200: jsonResponse("This member's access.", extensionStatus) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(extension), c =>
    respond(c, (principal, signal) => installationStatus(principal, c.req.valid("param").id, signal)))

  app.put("/v1/org/extensions/:id/audience", describeRoute({
    "x-mcp": false, tags, security, summary: "Change an extension's audience",
    description: "Set explicit membership IDs or everyone on a reviewed installation. This does not grant feature access or change the release revision.",
    responses: { ...failures, ...bodyErrors, 409: pinErrors[409], 200: jsonResponse("Audience revision.", z.object({
      revision: z.int().positive(), audienceRevision: z.int().positive(), unchanged: z.literal(true).optional(),
    })) },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, paramValidator(extension),
  limitJson(MAX_EXTENSION_BYTES), moduleJson(extensionAudienceChange), c => {
    const id = c.req.valid("param").id
    const input = c.req.valid("json")
    addAuditRequestResource(c, { type: "extension", id, relationship: "target" })
    addAuditRequestResource(c, { type: "extension_release", id: input.approvedDigest })
    return respond(c, (principal, signal) => changeAudience(principal, id, input, signal))
  })

  app.put("/v1/org/extensions", describeRoute({
    "x-mcp": false, tags, security, summary: "Install or withdraw a reviewed OpenWork extension",
    description: "An organization owner or admin with Manage Agent Permissions supplies the reviewed release digest and current revision. Specify an explicit audience with revision zero. Updates require expectedAudienceRevision and retain that audience. For removal, send a null release and the installed digest without an audience revision.",
    responses: { ...failures, ...bodyErrors, 200: jsonResponse("Installation revision.", z.object({ revision: z.int().positive(), unchanged: z.literal(true).optional() })), 409: pinErrors[409] },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, limitJson(2 * MAX_EXTENSION_BYTES), moduleJson(extensionChange), c => {
    const input = c.req.valid("json")
    addAuditRequestResource(c, { type: "extension", id: input.id, relationship: "target" })
    addAuditRequestResource(c, { type: "extension_release", id: input.approvedDigest })
    return respond(c, (principal, signal) => changeInstallation(principal, input, signal))
  })

  app.get("/v1/org/extensions/:id/:revision/:digest", describeRoute({
    "x-mcp": false, tags, security, summary: "Load an approved extension release",
    description: "Read the verified release only if this member still has access and the exact pin remains installed in their organization.",
    responses: { ...failures, ...pinErrors, 200: jsonResponse("Verified installation.", extensionSnapshot) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), c =>
    respond(c, (principal, signal) => readInstallation(principal, reference(c, c.req.valid("param")), signal)))

  app.post("/v1/org/extensions/:id/:revision/:digest/workspaces/read", describeRoute({
    "x-mcp": false, tags, security, summary: "Read a shared extension workspace",
    description: "List available workspaces and models, or sync visible records, presence and the conversation.",
    responses: workspaceResponses,
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(64 * 1024), moduleJson(workspaceRead), c =>
    workspace(c, c.req.valid("param"), c.req.valid("json")))

  app.post("/v1/org/extensions/:id/:revision/:digest/workspaces", describeRoute({
    "x-mcp": false, tags, security, summary: "Change a shared extension workspace",
    description: "Create or delete a workspace, edit versioned records, manage sharing or stop a running turn.",
    responses: workspaceResponses,
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(64 * 1024), moduleJson(workspaceChange), c =>
    workspace(c, c.req.valid("param"), c.req.valid("json")))

  app.post("/v1/org/extensions/:id/:revision/:digest/workspaces/turns", describeRoute({
    "x-mcp": false, tags, security, summary: "Ask a shared workspace agent",
    description: "Run one shared turn using the current member's granted Gateway model.",
    responses: {
      ...workspaceResponses,
      502: jsonResponse("The model did not return an accepted answer.", z.object({ error: z.string() })),
    },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(64 * 1024), moduleJson(workspaceTurn), c =>
    workspace(c, c.req.valid("param"), c.req.valid("json")))

  app.post("/v1/me/extension-shares/:id/view", describeRoute({
    "x-mcp": false, tags, security, summary: "View an extension collection as a guest",
    description: "Bind this invitation to the matching verified account on first view and read only the explicitly shared collection.",
    responses: {
      200: jsonResponse("The shared collection or an unchanged cursor.", workspaceGuestResponse),
      400: pinErrors[400], 401: failures[401], 403: failures[403], 503: failures[503],
    },
  }), userSessionRoute(), directSession, paramValidator(z.object({ id: z.uuidv4() })),
  queryValidator(z.object({ after: workspaceGuestView.shape.cursor.optional() })), async c => {
    c.header("Cache-Control", "private, no-store")
    const sessionId = c.get("signInSessionId")
    const token = c.get("session")?.token
    const userId = c.get("user")?.id
    if (!sessionId || !token || !userId) return c.json({ error: "forbidden" }, 403)
    try {
      const actor = auditSessionUserAttribution(userId)
      if (!actor) return c.json({ error: "forbidden" }, 403)
      return c.json(await guestView(c.req.valid("param").id, { userId, sessionId, token }, async scope => {
        const audit = await attributeAuditRequest(c, { organizationId: scope.organizationId, ...actor })
        if (!audit.ok) throw new InstallationError(503, "audit_unavailable")
        addAuditRequestResource(c, { type: "extension_workspace", id: scope.workspaceId, relationship: "target" })
      }, c.req.raw.signal, c.req.valid("query").after))
    } catch (error) {
      if (error instanceof InstallationError && error.status === 403) return c.json({ error: "forbidden" }, 403)
      return c.json({ error: "extension_unavailable" }, 503)
    }
  })

  app.post("/v1/org/extensions/:id/:revision/:digest/call", describeRoute({
    "x-mcp": false, tags, security, summary: "Call an approved extension function",
    description: "Invoke a permitted function for the signed-in member using the service configured for this installation. The member, release and binding are checked again during execution.",
    responses: { ...failures, ...pinErrors, ...bodyErrors, 200: jsonResponse("Validated function result.", z.object({ result: z.unknown() })) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(MAX_EXTENSION_BYTES), moduleJson(extensionInvocation), c =>
    respond(c, (principal, signal) => callInstallation(principal, reference(c, c.req.valid("param")), c.req.valid("json"), signal)))
}
