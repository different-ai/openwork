import { attachmentDecisionPath } from "@openwork/types/extension-points"
import { extensionChange, extensionResult, extensionRun, extensionSet, extensionSwitch, extensionTool, extensionViews, revision } from "@openwork/types/extension-manifest"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, requireOrgPermission } from "../../middleware/index.js"
import { decideAttachment } from "../../mods/attachments.js"
import { step } from "../../mods/endpoint.js"
import { runTool } from "../../mods/models.js"
import { replace, runtimeEnabled, snapshot } from "../../mods/registry.js"
import { jsonResponse } from "../../openapi.js"
import { roleIncludesPrivileged } from "../../organization-member-guards.js"
import { cameThroughConnect } from "../../session.js"
import type { OrgRouteVariables } from "./shared.js"

const memberState = z.strictObject({
  organizationId: z.string(), revision, views: extensionViews, tools: z.array(extensionTool),
})
const decision = z.strictObject({
  point: z.literal("attachments.add"), organizationId: z.string(), revision: z.number().int(), decision: z.enum(["pass", "ask", "deny"]),
})
const enabled = requireFeature("extensionRuntime")
const manage = requireOrgPermission("agent_permissions.manage")
const tags = ["Agent Permissions"]
function organization(value: OrgRouteVariables["organizationContext"]) {
  if (!value) throw new Error("Missing organization context")
  return value
}
const actor = (org: NonNullable<OrgRouteVariables["organizationContext"]>) =>
  ({ organizationId: org.organization.id, userId: org.currentMember.userId, memberId: org.currentMember.id })

export function registerExtensions<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(attachmentDecisionPath, describeRoute({
    "x-mcp": false, tags, summary: "Check attachment admission",
    description: "A display hint for this member. Upload routes independently check every operation.",
    responses: { 200: jsonResponse("Current decision.", decision) },
  }), orgMemberRoute(), async c => {
    c.header("Cache-Control", "no-store")
    return c.json(await decideAttachment(actor(organization(c.get("organizationContext"))), c.req.raw.signal))
  })
  app.get("/v1/org/extensions", describeRoute({
    "x-mcp": true, tags, summary: "List installed extension views and model tools",
    description: "Use the returned tool name and current revision when generating an image. A model grant is still required.",
    responses: { 200: jsonResponse("Active contributions.", memberState) },
  }), orgMemberRoute(), enabled, async c => {
    const { organizationId } = actor(organization(c.get("organizationContext")))
    if (!await runtimeEnabled(organizationId)) return c.json({ error: "feature_disabled" }, 404)
    const current = await snapshot(organizationId)
    c.header("Cache-Control", "no-store")
    return c.json(memberState.parse({
      organizationId, revision: current.revision, tools: current.extensions.flatMap(item => item.tools ?? []),
      views: Object.assign({}, ...current.extensions.map(item => item.views)),
    }))
  })
  app.get("/v1/org/extensions/installation", describeRoute({
    "x-mcp": false, tags, summary: "Review installed extensions",
    description: "Return the exact editable organization manifest, including endpoint public keys.",
    responses: { 200: jsonResponse("Installed revision.", z.object({ revision, extensions: extensionSet })) },
  }), orgMemberRoute(), enabled, manage, async c => {
    const org = organization(c.get("organizationContext"))
    if (!roleIncludesPrivileged(org.currentMember.role) || c.get("apiKey") || cameThroughConnect(c.req.raw.headers)) {
      return c.json({ error: "forbidden" }, 403)
    }
    c.header("Cache-Control", "no-store")
    return c.json(await snapshot(org.organization.id))
  })
  app.put("/v1/org/extensions/installation", describeRoute({
    "x-mcp": false, tags, summary: "Replace organization extensions",
    description: "An administrator replaces the reviewed set at an expected revision. An empty set uninstalls it.",
    responses: { 200: jsonResponse("New revision.", z.object({ revision: z.number().int() })) },
  }), orgMemberRoute(), enabled, manage, jsonValidator(extensionChange), async c => {
    const org = organization(c.get("organizationContext"))
    if (!roleIncludesPrivileged(org.currentMember.role) || c.get("apiKey") || cameThroughConnect(c.req.raw.headers)) {
      return c.json({ error: "forbidden" }, 403)
    }
    const { extensions, expectedRevision } = c.req.valid("json")
    if (!await runtimeEnabled(org.organization.id) || (await snapshot(org.organization.id)).revision !== expectedRevision) {
      return c.json({ error: "revision_conflict" }, 409)
    }
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(8000)])
    try {
      for (const item of extensions) {
        if (item.endpoint && await step(actor(org), item, expectedRevision + 1, { point: "pair" }, signal) !== "ready") {
          return c.json({ error: "endpoint_unavailable" }, 409)
        }
      }
      signal.throwIfAborted()
    } catch { return c.json({ error: "endpoint_unavailable" }, 409) }
    const result = await replace(org.organization.id, org.currentMember.id, expectedRevision, extensions)
    return result ? c.json(result) : c.json({ error: "revision_conflict" }, 409)
  })
  app.post("/v1/org/extensions/switch", describeRoute({
    "x-mcp": false, tags, summary: "Read or set one installed switch",
    description: "A signed-in member can read a switch or explicitly request its desired state. Never retry a write automatically.",
    responses: { 200: jsonResponse("Confirmed state.", z.object({ value: z.boolean(), revision })) },
  }), orgMemberRoute(), enabled, jsonValidator(extensionSwitch), async c => {
    if (c.get("apiKey") || cameThroughConnect(c.req.raw.headers)) return c.json({ error: "forbidden" }, 403)
    c.header("Cache-Control", "no-store")
    const who = actor(organization(c.get("organizationContext")))
    const input = c.req.valid("json")
    const current = await snapshot(who.organizationId)
    const item = current.extensions.find(entry => entry.views?.session?.items.some(
      row => "toggle" in row && row.toggle === input.toggle))
    if (!item || current.revision !== input.revision || !await runtimeEnabled(who.organizationId)) {
      return c.json({ error: "extension_unavailable" }, 403)
    }
    const reply = await step(who, item, input.revision, input.value === undefined
      ? { point: "switch.read", toggle: input.toggle }
      : { point: "switch.set", toggle: input.toggle, value: input.value },
    AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(5000)])).catch(() => null)
    if ((reply !== "on" && reply !== "off") || (await snapshot(who.organizationId)).revision !== input.revision
      || !await runtimeEnabled(who.organizationId)) return c.json({ error: "unconfirmed" }, 409)
    return c.json({ revision: input.revision, value: reply === "on" })
  })
  app.post("/v1/org/extensions/run", describeRoute({
    "x-mcp": false, tags, summary: "Run an installed model tool",
    description: "Send an explicit prompt through a reviewed extension using the current member's Gateway access.",
    responses: { 200: jsonResponse("Tool result.", extensionResult) },
  }), orgMemberRoute(), enabled, jsonValidator(extensionRun), async c => {
    if (c.get("apiKey") || cameThroughConnect(c.req.raw.headers)) return c.json({ error: "forbidden" }, 403)
    const result = await runTool(actor(organization(c.get("organizationContext"))), c.req.valid("json"),
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90000)])).catch(() => null)
    c.header("Cache-Control", "no-store")
    return result ? c.json(result) : c.json({ error: "extension_unavailable" }, 403)
  })
  app.post("/v1/org/extensions/images", describeRoute({
    "x-mcp": true, tags, summary: "Generate an image with an installed image tool",
    description: "Select an installed image tool without a backend. Generate one PNG through your allowed Gateway model. The request can incur a model charge.",
    responses: { 200: jsonResponse("Generated PNG and request reference.", extensionResult) },
  }), orgMemberRoute(), enabled, jsonValidator(extensionRun.omit({ wavBase64: true })), async c => {
    if (c.get("apiKey")) return c.json({ error: "forbidden" }, 403)
    const result = await runTool(actor(organization(c.get("organizationContext"))), c.req.valid("json"),
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90000)]), true).catch(() => null)
    c.header("Cache-Control", "no-store")
    return result ? c.json(result) : c.json({ error: "extension_unavailable" }, 403)
  })
}
