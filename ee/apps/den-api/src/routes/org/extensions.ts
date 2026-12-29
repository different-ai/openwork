import {
  extensionCatalog, extensionChange, extensionInvocation, extensionPin, extensionSnapshot, MAX_EXTENSION_BYTES,
} from "@openwork/types/extensions"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { orgMemberRoute, paramValidator } from "../../middleware/index.js"
import {
  callInstallation, changeInstallation, InstallationError, listInstallations, readInstallation, type Principal,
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

export function registerOrgExtensionRoutes<T extends ModuleRouteEnv>(app: Hono<T>) {
  app.get("/v1/org/extensions", describeRoute({
    "x-mcp": false, tags, security, summary: "List available OpenWork extensions",
    description: "List approved releases available to the signed-in member, including the exact revision and digest to load.",
    responses: { ...failures, 200: jsonResponse("Available installations.", extensionCatalog) },
  }), orgMemberRoute(), directSession, enabled, c => respond(c, principal => listInstallations(principal)))

  app.get("/v1/org/extensions/source", describeRoute({
    "x-mcp": false, tags, security, summary: "List installed OpenWork extensions",
    description: "An organization owner or admin with Manage Agent Permissions can review all active installation pins, including unavailable services.",
    responses: { ...failures, 200: jsonResponse("Current installations.", extensionCatalog) },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, c => respond(c, principal => listInstallations(principal, true)))

  app.put("/v1/org/extensions", describeRoute({
    "x-mcp": false, tags, security, summary: "Install or withdraw a reviewed OpenWork extension",
    description: "An organization owner or admin with Manage Agent Permissions supplies the reviewed release digest and current revision. Use zero for a new installation and a null release with the installed digest for removal.",
    responses: { ...failures, ...bodyErrors, 200: jsonResponse("New revision.", z.object({ revision: z.int().positive() })), 409: pinErrors[409] },
  }), orgMemberRoute(), directSession, enabled, administrator, manage, limitJson(MAX_EXTENSION_BYTES + 4096), moduleJson(extensionChange), c => {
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
