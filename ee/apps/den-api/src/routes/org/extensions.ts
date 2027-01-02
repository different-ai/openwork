import { MAX_REQUEST_BEHAVIORS } from "@openwork-ee/den-db/persistent-approval"
import {
  CHANNEL_FRAME_TYPE, channelRequest, serviceInvocation, extensionAudienceChange, extensionCatalog, extensionChange, extensionGuideQuery, extensionGuideResponse, extensionImpact, extensionImpactRequest, extensionInvocation, extensionPin,
  extensionSessionRequest, extensionSessionResult, extensionSnapshot, extensionSourceCatalog, extensionStatus, MAX_EXTENSION_BYTES, modelBehaviorCatalog,
} from "@openwork/types/extensions"
import {
  guestOpen, guestRead, guestWrite, workspaceChange, workspaceGuestResponse, workspaceGuestView, workspaceRead, workspaceResult, workspaceTurn, type LiveRead, type WorkspaceOperation,
} from "@openwork/types/extension-workspace"
import { requireFeature } from "../../features.js"
import { extensionSession } from "../../modules/extension-sessions.js"
import { channelOperation, callShared } from "../../modules/extension-links.js"
import { workspaceRequestFor } from "../../modules/workspaces.js"
import { guestRequest, type GuestOperation } from "../../modules/workspace-guest.js"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource, attributeAuditRequest, auditSessionUserAttribution } from "../../audit/request-capture.js"
import { orgMemberRoute, paramValidator, queryValidator, userSessionRoute } from "../../middleware/index.js"
import {
  callInstallation, changeAudience, changeInstallation, InstallationError, installationImpact, installationStatus, listInstallations, modelBehaviors, readGuide, readInstallation, type Principal,
} from "../../modules/extension-registry.js"
import { jsonResponse } from "../../openapi.js"
import { actor, administrator, bodyErrors, directSession, enabled, limitJson, manage, moduleErrors, moduleJson, security, type ModuleRouteEnv } from "./module-access.js"

const tags = ["Plugins"]

const pinParams = z.object({
  id: extensionPin.shape.id,
  digest: extensionPin.shape.digest,
  revision: z.string().regex(/^[1-9][0-9]{0,9}$/).refine(value => Number(value) <= 0xffff_ffff),
})
const frameParams = z.strictObject({
  provider: pinParams.shape.id, revision: pinParams.shape.revision, digest: pinParams.shape.digest,
  channel: channelRequest.shape.channel, mode: channelRequest.shape.mode, id: z.uuidv4(),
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
const assignmentConflict = jsonResponse(
  "Check the current revision and installation limits. For custom_model_behavior_limit, reduce the number of custom model behaviors assigned per member.",
  z.object({ error: z.string(), message: z.string().optional() }),
)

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
    return result instanceof Response ? result : c.json(result)
  } catch (error) {
    if (signal.aborted) return c.json({ error: "extension_aborted" }, 504)
    if (error instanceof InstallationError) {
      if (error.code === "custom_model_behavior_limit") return c.json({
        error: error.code,
        message: `This change would exceed the limit of ${MAX_REQUEST_BEHAVIORS} custom model behaviors per member. Narrow the audience or remove other behaviors first.`,
      }, 409)
      return c.json({ error: error.code }, error.status)
    }
    return c.json({ error: "extension_unavailable" }, 503)
  }
}

const workspaceResponses = {
  ...failures, ...bodyErrors, 403: jsonResponse("Access denied or a fresh sign-in is required.", z.object({ error: z.string() })),
  409: jsonResponse("The workspace changed or reached a limit.", z.object({ error: z.string() })),
  200: jsonResponse("The authorized workspace response.", workspaceResult),
}

function workspace<T extends ModuleRouteEnv>(
  c: Context<T>, params: z.infer<typeof pinParams>, { memberId, operation, live }: { memberId: string; operation: WorkspaceOperation; live?: LiveRead },
) {
  c.header("Cache-Control", "private, no-store")
  const ref = reference(c, params)
  addAuditRequestResource(c, { type: "workspace_operation", id: operation.op })
  if ("workspaceId" in operation) addAuditRequestResource(c, { type: "extension_workspace", id: operation.workspaceId })
  return respond(c, (principal, signal) => workspaceRequestFor(principal, ref, memberId, operation, signal, live))
}

const link = z.object({ id: z.uuidv4() })
const after = z.object({ after: workspaceGuestView.shape.cursor.optional(), live: z.literal("1").optional(), challenge: z.uuidv4().optional() })
const guestErrors = { 400: pinErrors[400], 401: failures[401], 403: failures[403], 503: failures[503] }

async function guest<T extends ModuleRouteEnv>(c: Context<T>, id: string, input: GuestOperation) {
  c.header("Cache-Control", "private, no-store")
  const sessionId = c.get("signInSessionId")
  const token = c.get("session")?.token
  const userId = c.get("user")?.id
  if (!sessionId || !token || !userId) return c.json({ error: "forbidden" }, 403)
  try {
    const identity = auditSessionUserAttribution(userId)
    if (!identity) return c.json({ error: "forbidden" }, 403)
    return c.json(await guestRequest(id, { userId, sessionId, token }, async scope => {
      const audit = await attributeAuditRequest(c, { organizationId: scope.organizationId, ...identity })
      if (!audit.ok) throw new InstallationError(503, "audit_unavailable")
      addAuditRequestResource(c, { type: "extension_workspace", id: scope.workspaceId, relationship: "target" })
      addAuditRequestResource(c, { type: "extension", id: scope.extensionId })
      if (input.op === "change") {
        addAuditRequestResource(c, { type: "workspace_operation", id: input.change.op })
        if ("id" in input.change) addAuditRequestResource(c, { type: "workspace_record", id: input.change.id })
      }
    }, c.req.raw.signal, input))
  } catch (error) {
    if (error instanceof InstallationError) {
      if (error.status === 403) return c.json({ error: "forbidden" }, 403)
      if (error.status === 409) return c.json({ error: "workspace_changed" }, 409)
    }
    return c.json({ error: "extension_unavailable" }, 503)
  }
}

export function registerOrgExtensionRoutes<T extends ModuleRouteEnv>(app: Hono<T>) {
  app.get("/v1/org/extensions", describeRoute({
    "x-mcp": false, tags, security, summary: "List available OpenWork extensions",
    description: "List approved releases available to the signed-in member, including the exact revision and digest to load.",
    responses: { ...failures, 200: jsonResponse("Available installations.", extensionCatalog) },
  }), orgMemberRoute(), directSession, enabled, c => respond(c, principal => listInstallations(principal)))

  app.get("/v1/org/extensions/guides", describeRoute({
    "x-mcp": false, tags, security, summary: "Read help from an assigned extension",
    description: "List guides, outline one extension or read a single section. A digest pins the lookup to one release. Guide content grants no actions.",
    responses: { ...failures, 400: pinErrors[400], 409: pinErrors[409],
      200: jsonResponse("Guide content from the current assigned release.", extensionGuideResponse) },
  }), orgMemberRoute(), directSession, enabled, queryValidator(extensionGuideQuery), c =>
    respond(c, (principal, signal) => readGuide(principal, c.req.valid("query"), signal)))

  app.get("/v1/org/extensions/behaviors", describeRoute({
    "x-mcp": false, tags, security, summary: "Discover approved model behaviors",
    description: "List installed model behaviors and eligible Gateway routes for the current member. The engine checks direct provider access independently.",
    responses: { ...failures, 200: jsonResponse("Current member and approved routes.", modelBehaviorCatalog) },
  }), orgMemberRoute(), directSession, c => respond(c, (principal, signal) =>
    modelBehaviors(principal, signal, c.req.header("x-openwork-native-gateway") === "1")))

  app.get("/v1/org/extensions/source", describeRoute({
    "x-mcp": false, tags, security, summary: "List installed OpenWork extensions",
    description: "An organization owner or admin with Manage Agent Permissions can review all active installation pins, including unavailable services.",
    responses: { ...failures, 200: jsonResponse("Current installations and assigned audience.", extensionSourceCatalog) },
  }), orgMemberRoute(), directSession, enabled, administrator, c => respond(c, principal => listInstallations(principal, true)))

  const extension = z.object({ id: extensionPin.shape.id })
  app.post("/v1/org/extensions/:id/impact", describeRoute({
    "x-mcp": false, tags, security, summary: "Review an extension update",
    description: "Compare declared record formats with saved workspaces and count guest links for the installed release. This read requires source access and the current audience and installation revisions. No client or service runs.",
    responses: { ...failures, ...bodyErrors, 409: pinErrors[409], 200: jsonResponse("Counts for this installation.", extensionImpact) },
  }), orgMemberRoute(), directSession, enabled, administrator, paramValidator(extension),
  limitJson(128 * 1024), moduleJson(extensionImpactRequest), c => {
    const { id } = c.req.valid("param")
    const request = c.req.valid("json")
    addAuditRequestResource(c, { type: "extension_release", id: request.candidateDigest })
    return respond(c, (principal, signal) => installationImpact(principal, id, request, signal))
  })

  app.get("/v1/org/extensions/:id/status", describeRoute({
    "x-mcp": false, tags, security, summary: "Check my extension access",
    description: "Explain whether this member can use an assigned extension. Unknown and unassigned extensions return the same status.",
    responses: { ...failures, 400: pinErrors[400], 409: pinErrors[409], 200: jsonResponse("This member's access.", extensionStatus) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(extension), c =>
    respond(c, (principal, signal) => installationStatus(principal, c.req.valid("param").id, signal)))

  app.put("/v1/org/extensions/:id/audience", describeRoute({
    "x-mcp": false, tags, security, summary: "Change an extension's audience",
    description: "Set explicit membership IDs or everyone on a reviewed installation. This does not grant feature access or change the release revision.",
    responses: { ...failures, ...bodyErrors, 409: assignmentConflict, 200: jsonResponse("Audience revision.", z.object({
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
    responses: { ...failures, ...bodyErrors, 200: jsonResponse("Installation revision.", z.object({ revision: z.int().positive(), unchanged: z.literal(true).optional() })), 409: assignmentConflict },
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

  app.post("/v1/org/extensions/:id/:revision/:digest/sessions", describeRoute({
    "x-mcp": false, tags, security, summary: "Manage a private Cloud chat, list Computers, or ask an accessible agent",
    description: "A current member can start, find, reopen, send a follow-up to, stop, or read a status summary for a private Cloud chat, list eligible Computers, or list and ask accessible Personal Agents. Status can optionally include the final assistant answer, never the transcript.",
    responses: { ...failures, ...bodyErrors, ...pinErrors, 200: jsonResponse("Cloud chat reference, navigation target, status summary, eligible Computers, accessible Personal Agents, or an agent turn reply, depending on the operation.", extensionSessionResult) },
  }), orgMemberRoute(), directSession, enabled, requireFeature("cloudChats"), paramValidator(pinParams),
  limitJson(640 * 1024), moduleJson(extensionSessionRequest), c => {
    const body = c.req.valid("json")
    const pin = reference(c, c.req.valid("param"))
    addAuditRequestResource(c, { type: "extension_session_operation", id: body.op })
    if (body.op === "ask") addAuditRequestResource(c, { type: "personal_agent", id: body.agentId })
    c.header("Cache-Control", "no-store")
    return respond(c, (principal, signal) => extensionSession(principal, pin, body, signal))
  })

  app.post("/v1/org/extensions/:id/:revision/:digest/service", describeRoute({
    "x-mcp": false, tags, security, summary: "Call a shared extension function",
    description: "Require both installed releases, member assignment and an approved delegation.",
    responses: { ...failures, ...bodyErrors, ...pinErrors, 200: jsonResponse("Verified function result.", z.object({ result: z.unknown() })) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(MAX_EXTENSION_BYTES), moduleJson(serviceInvocation), c => {
    const body = c.req.valid("json")
    c.header("Cache-Control", "private, no-store")
    addAuditRequestResource(c, { type: "extension_provider", id: body.provider.digest })
    addAuditRequestResource(c, { type: "extension_function", id: body.name })
    return respond(c, (principal, signal) => callShared(principal, reference(c, c.req.valid("param")), body, signal))
  })

  app.get("/v1/org/extensions/:id/:revision/:digest/frames", describeRoute({
    "x-mcp": false, tags, security, summary: "Read a live extension channel",
    description: "Read a bounded stream of length-prefixed frames on a session-bound lease. Requires both live grants.",
    responses: { ...failures, ...pinErrors, 200: { description: "Big-endian length-prefixed frames.",
      content: { [CHANNEL_FRAME_TYPE]: { schema: { type: "string", format: "binary" } } } } },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), queryValidator(frameParams), c => {
    const { provider, revision, digest, channel, mode, id } = c.req.valid("query")
    addAuditRequestResource(c, { type: "extension_provider", id: digest })
    addAuditRequestResource(c, { type: "extension_channel", id: [channel, mode, "frames"].join(".") })
    return respond(c, (principal, signal) => channelOperation(principal, reference(c, c.req.valid("param")), {
      memberId: principal.actor.memberId, channel, mode, provider: { id: provider, revision: Number(revision), digest },
      operation: { op: "next", id },
    }, signal, true))
  })

  app.post("/v1/org/extensions/:id/:revision/:digest/channel", describeRoute({
    "x-mcp": false, tags, security, summary: "Open, read, control or close an extension channel",
    description: "Scopes a live channel to the member, session, two releases and approved control mode.",
    responses: { ...failures, ...bodyErrors, ...pinErrors, 200: {
      description: "Channel receipt or one binary frame.",
      content: {
        "application/json": { schema: { type: "object" } },
        "application/octet-stream": { schema: { type: "string", format: "binary" } },
      },
    } },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(32 * 1024), moduleJson(channelRequest), c => {
    const body = c.req.valid("json")
    c.header("Cache-Control", "private, no-store")
    addAuditRequestResource(c, { type: "extension_provider", id: body.provider.digest })
    addAuditRequestResource(c, { type: "extension_channel", id: [body.channel, body.mode, body.operation.op].join(".") })
    return respond(c, (principal, signal) => channelOperation(principal, reference(c, c.req.valid("param")), body, signal))
  })

  app.post("/v1/org/extensions/:id/:revision/:digest/workspaces/read", describeRoute({
    "x-mcp": false, tags, security, summary: "Read a shared extension workspace",
    description: "List workspaces and models, or sync visible records, presence and the conversation. Authorized owners can also check a member's access and preview guest permissions without changing a grant. Set live.v to 1 to request an optional subscription.",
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
    responses: { ...guestErrors, 200: jsonResponse("The shared collection or an unchanged cursor.", workspaceGuestResponse) },
  }), userSessionRoute(), directSession, paramValidator(link), queryValidator(after), c =>
    guest(c, c.req.valid("param").id, { op: "view", ...c.req.valid("query") }))

  app.post("/v1/me/extension-shares/:id/app", describeRoute({
    "x-mcp": false, tags, security, summary: "Open an invited app",
    description: "Return only the reviewed guest entry for a verified external account and an active app grant.",
    responses: { ...guestErrors, 200: jsonResponse("Guest program and checksum.", guestOpen) },
  }), userSessionRoute(), directSession, paramValidator(link), c => guest(c, c.req.valid("param").id, { op: "open" }))

  app.post("/v1/me/extension-shares/:id/read", describeRoute({
    "x-mcp": false, tags, security, summary: "Sync invited app resources",
    description: "Read authorized records and actions without organization membership, a member identity or an installation listing.",
    responses: { ...guestErrors, 200: jsonResponse("Visible records or an unchanged cursor.", guestRead) },
  }), userSessionRoute(), directSession, paramValidator(link), queryValidator(after), c =>
    guest(c, c.req.valid("param").id, { op: "read", ...c.req.valid("query") }))

  app.post("/v1/me/extension-shares/:id/change", describeRoute({
    "x-mcp": false, tags, security, summary: "Edit a granted app resource",
    description: "Create, update or remove a record with the current invitation. Updates and deletes require a matching revision.",
    responses: { ...guestErrors, ...bodyErrors, 409: workspaceResponses[409], 200: jsonResponse("Change saved.", z.object({ saved: z.literal(true) })) },
  }), userSessionRoute(), directSession, paramValidator(link), limitJson(64 * 1024), moduleJson(guestWrite), c =>
    guest(c, c.req.valid("param").id, { op: "change", change: c.req.valid("json") }))

  app.post("/v1/org/extensions/:id/:revision/:digest/call", describeRoute({
    "x-mcp": false, tags, security, summary: "Call an approved extension function",
    description: "Invoke a permitted function for the signed-in member using the service configured for this installation. The member, release and binding are checked again during execution.",
    responses: { ...failures, ...pinErrors, ...bodyErrors, 200: jsonResponse("Validated function result.", z.object({ result: z.unknown() })) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(MAX_EXTENSION_BYTES), moduleJson(extensionInvocation), c =>
    respond(c, (principal, signal) => callInstallation(principal, reference(c, c.req.valid("param")), c.req.valid("json"), signal)))
}
