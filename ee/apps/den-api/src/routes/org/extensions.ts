import { MAX_REQUEST_BEHAVIORS } from "@openwork-ee/den-db/persistent-approval"
import {
  extensionAudienceChange, extensionCatalog, extensionChange, extensionInvocation, extensionPin,
  extensionSnapshot, extensionSourceCatalog, extensionStatus, MAX_EXTENSION_BYTES, modelBehaviorCatalog,
} from "@openwork/types/extensions"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { orgMemberRoute, paramValidator } from "../../middleware/index.js"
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
    return c.json(result)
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

  app.post("/v1/org/extensions/:id/:revision/:digest/call", describeRoute({
    "x-mcp": false, tags, security, summary: "Call an approved extension function",
    description: "Invoke a permitted function for the signed-in member using the service configured for this installation. The member, release and binding are checked again during execution.",
    responses: { ...failures, ...pinErrors, ...bodyErrors, 200: jsonResponse("Validated function result.", z.object({ result: z.unknown() })) },
  }), orgMemberRoute(), directSession, enabled, paramValidator(pinParams), limitJson(MAX_EXTENSION_BYTES), moduleJson(extensionInvocation), c =>
    respond(c, (principal, signal) => callInstallation(principal, reference(c, c.req.valid("param")), c.req.valid("json"), signal)))
}
