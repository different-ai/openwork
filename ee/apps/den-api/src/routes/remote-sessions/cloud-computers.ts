import {
  availableWebWorkspace,
  type CloudChatComputers,
  chatWorkspaceFileRequestSchema,
  isWebChatComputer,
  cloudChatBindingSchema,
  cloudChatSandboxIdSchema,
  cloudChatComputersSchema,
  cloudChatSharedFileRequestSchema,
  cloudChatSharedFileSchema,
  cloudChatSelectionSchema,
  cloudChatSessionIdSchema,
} from "@openwork/types/den/remote-sessions"
import type { Hono } from "hono"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { canUseCloudComputer, ChatComputerFailure, listChatComputers, managedWorkspace, readDesktopFile } from "../../computers/cloud-chat-dispatch.js"
import { webComputerFiles, WorkspaceFileError } from "../../computers/chat-workspace-files.js"
import { chatSandboxes } from "../../computers/chat-sandboxes.js"
import { MANAGED_COMPUTER_ID, MANAGED_FILE_OPEN_LIMIT, ManagedSandboxFailure, configuredManagedSandbox } from "../../computers/managed-sandbox.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { appLogger } from "../../observability/logger.js"
import { binaryResponse, invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import { getCloudChatAccess, openWorkWebAccessRequiredPayload } from "../../openwork-web-runtime-access.js"
import type { OrganizationContext } from "../../orgs.js"
import { chatCellRequest, hostedChatAddress } from "../../remote-sessions/chat-cell.js"
import { resolveCloudActor } from "../../remote-sessions/cloud-actor.js"
import { skillFileMimeType } from "../../skill-files.js"
import { workbotOrigin } from "../../workbot/config.js"
import { resolveMemberWorkbotSettings } from "../../workbot/team-settings.js"

const computersRoute = "/v1/cloud/chats/computers"
const paramsSchema = z.object({ sessionId: cloudChatSessionIdSchema })
const fileTargetSchema = z.object({ computerId: z.string().min(1).max(512), path: z.string().min(1).max(2048) })
const fileOpenMegabytes = MANAGED_FILE_OPEN_LIMIT / (1024 * 1024)
const errorSchema = z.object({
  error: z.string().min(1).max(100),
  message: z.string().max(500).optional(),
  retryable: z.boolean().optional(),
}).meta({ ref: "CloudChatComputerError" })
const commonResponses = {
  400: jsonResponse("The request or selection was invalid.", z.union([invalidRequestSchema, errorSchema])),
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("Web access or the required Computer permission is missing.", errorSchema),
  404: jsonResponse("The chat or Computer was not found, or the feature is off.", errorSchema),
  409: jsonResponse("The selection changed, or the chat or Computer is not ready.", errorSchema),
  503: jsonResponse("The Computer service could not be reached.", errorSchema),
}

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)

function json(payload: unknown, status: number) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } })
}

function unavailable() {
  return json({ error: "cloud_chat_unavailable", message: "Couldn’t reach Computers for Cloud chats. Try again.", retryable: true }, 503)
}

const clientClosed = () => new Response(null, { status: 499, statusText: "Client Closed Request", headers: { "Cache-Control": "no-store" } })

function hostedComputerDirectory() {
  const url = URL.parse(process.env.OPENWORK_CHAT_CELL_URL?.trim() ?? "")
  return hostedChatAddress(url)
}

async function canUseWorkbotComputer({ organization, currentMember }: OrganizationContext) {
  if (!workbotOrigin()) return false
  const settings = await resolveMemberWorkbotSettings({
    organizationId: organization.id, memberId: currentMember.id, userId: currentMember.userId, requireTeamLookup: true,
  })
  return settings.enabled
}

function computerAccess({ organization, currentMember }: OrganizationContext) {
  return canUseCloudComputer({ organizationId: organization.id, userId: currentMember.userId, memberId: currentMember.id })
}

async function listComputers(context: OrganizationContext | undefined, signal: AbortSignal) {
  if (signal.aborted) return clientClosed()
  if (!context) return json({ error: "organization_not_found" }, 404)
  const organizationId = context.organization.id
  const userId = context.currentMember.userId
  const logFailure = (error_code: string) => appLogger.warn("cloud_chat_computers_failed", {
    route: computersRoute, error_code, organization_id: organizationId,
  })
  const directory = async (computers: CloudChatComputers["computers"]) => {
    const allowed = computers.some(availableWebWorkspace) && await canUseWorkbotComputer(context).catch(() => {
      logFailure("workbot_access_unavailable")
      return false
    })
    if (signal.aborted) return clientClosed()
    return json({ computers: computers.map(({ workspaceFiles: _ignored, ...computer }) =>
      allowed && availableWebWorkspace(computer) ? { ...computer, workspaceFiles: true } : computer) }, 200)
  }

  try {
    const access = await getCloudChatAccess(organizationId, { userId })
    if (signal.aborted) return clientClosed()
    if (!access.hasAccess) return json(openWorkWebAccessRequiredPayload(), 403)
    if (!await computerAccess(context)) {
      const resolution = await resolveCloudActor(organizationId, userId, true)
      if (!("actor" in resolution)) return json(resolution.payload, resolution.status)
      const owned = await listChatComputers(resolution.actor, false)
      return directory(owned.computers.filter(row => isDenTypeId("remoteDevice", row.id)))
    }
  } catch {
    if (signal.aborted) return clientClosed()
    logFailure("web_access_unavailable")
    return unavailable()
  }

  const response = await chatCellRequest({ organizationId, userId }, "/computers", { signal }).catch(() => null)
  if (signal.aborted) return clientClosed()
  if (response?.ok) {
    const parsed = cloudChatComputersSchema.safeParse(await response.json().catch(() => null))
    if (signal.aborted) return clientClosed()
    if (parsed.success) return directory(parsed.data.computers)
    logFailure("invalid_cell_directory")
    return unavailable()
  }
  if (response && response.status >= 400 && response.status < 500) {
    const headers = new Headers({ "Cache-Control": "no-store" })
    const contentType = response.headers.get("Content-Type")
    if (contentType) headers.set("Content-Type", contentType)
    return new Response(response.body, { status: response.status, headers })
  }

  logFailure("cell_unavailable")
  if ((response && response.status !== 503) || !hostedComputerDirectory()) return unavailable()
  try {
    const resolution = await resolveCloudActor(organizationId, userId, true)
    if (signal.aborted) return clientClosed()
    if (!("actor" in resolution)) return json(resolution.payload, resolution.status)
    const fallback = await listChatComputers(resolution.actor, true)
    if (signal.aborted) return clientClosed()
    const { computers } = cloudChatComputersSchema.parse(fallback)
    return directory(computers.map(({ startsWhenNeeded, ...computer }) => ({
      ...computer,
      ...(startsWhenNeeded === true ? { startsWhenNeeded } : {}),
    })))
  } catch {
    if (signal.aborted) return clientClosed()
    logFailure("den_directory_unavailable")
    return unavailable()
  }
}

async function ask<T>(context: OrganizationContext | undefined, path: string, schema: z.ZodType<T>, init: RequestInit): Promise<{ data: T } | { refused: Response }> {
  if (!context) return { refused: json({ error: "organization_not_found" }, 404) }
  const organizationId = context.organization.id
  const userId = context.currentMember.userId
  const access = await getCloudChatAccess(organizationId, { userId })
  if (!access.hasAccess) return { refused: json(openWorkWebAccessRequiredPayload(), 403) }

  try {
    const response = await chatCellRequest({ organizationId, userId }, path, init)
    if (response.ok) {
      const parsed = schema.safeParse(await response.json())
      return parsed.success ? { data: parsed.data } : { refused: unavailable() }
    }
    if (response.status === 400 || response.status === 403 || response.status === 404 || response.status === 409) {
      const parsed = errorSchema.safeParse(await response.json().catch(() => null))
      if (parsed.success) return { refused: json(parsed.data, response.status) }
      if (response.status === 404) return { refused: json({ error: "not_found" }, 404) }
    }
    return { refused: unavailable() }
  } catch (error) {
    if (init.signal?.aborted) throw error
    return { refused: unavailable() }
  }
}

async function run(context: OrganizationContext | undefined, path: string, schema: z.ZodType, init: RequestInit) {
  const result = await ask(context, path, schema, init)
  return "data" in result ? json(result.data, 200) : result.refused
}

async function fileBytes(context: OrganizationContext | undefined, sessionId: string, body: z.infer<typeof cloudChatSharedFileRequestSchema>, signal: AbortSignal) {
  const located = await ask(context, `/binding/${encodeURIComponent(sessionId)}/file/target`, fileTargetSchema, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  })
  if (!context || "refused" in located) return "refused" in located ? located.refused : json({ error: "organization_not_found" }, 404)
  const { computerId, path } = located.data
  const desktop = isDenTypeId("remoteDevice", computerId)
  if (!desktop && computerId !== MANAGED_COMPUTER_ID && !cloudChatSandboxIdSchema.safeParse(computerId).success) {
    return json({ error: "file_bytes_unsupported", message: "This file type can’t be opened from this computer yet." }, 409)
  }
  const { organization, currentMember } = context
  const actor = { organizationId: organization.id, userId: currentMember.userId, memberId: currentMember.id }
  try {
    const managed = computerId === MANAGED_COMPUTER_ID ? configuredManagedSandbox() : null
    if (!managed && computerId === MANAGED_COMPUTER_ID) return json({ error: "computer_not_allowed", message: "The selected Computer is not authorized for Cloud chats." }, 403)
    let bytes: Uint8Array<ArrayBuffer>
    if (desktop) {
      const binding = () => ask(context, `/binding/${encodeURIComponent(sessionId)}`, cloudChatBindingSchema, { signal })
      const current = await binding()
      if ("refused" in current) return current.refused
      const changed = () => json({ error: "binding_changed", message: "The Computer selection changed. Refresh and try again." }, 409)
      if (current.data.computerId !== computerId || current.data.revision !== body.revision || !current.data.folder) return changed()
      bytes = await readDesktopFile(actor, computerId, current.data.folder, path, signal)
      const latest = await binding()
      if ("refused" in latest) return latest.refused
      if (latest.data.computerId !== computerId || latest.data.revision !== body.revision || latest.data.folder !== current.data.folder) return changed()
    } else {
      if (!await canUseCloudComputer(actor)) return json(openWorkWebAccessRequiredPayload(), 403)
      bytes = managed ? await managed.readFile({ workspace: managedWorkspace(actor), path })
        : await chatSandboxes.readFile(actor, computerId, path, signal)
      const latest = await ask(context, `/binding/${encodeURIComponent(sessionId)}`, cloudChatBindingSchema, { signal })
      if ("refused" in latest) return latest.refused
      if (!await canUseCloudComputer(actor)) return json(openWorkWebAccessRequiredPayload(), 403)
      if (latest.data.computerId !== computerId || latest.data.revision !== body.revision) {
        return json({ error: "binding_changed", message: "The selected computer changed. Reopen the file and try again." }, 409)
      }
    }
    return new Response(bytes, { status: 200, headers: {
      "Cache-Control": "no-store",
      "Content-Type": skillFileMimeType(path, false),
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    } })
  } catch (error) {
    if (signal.aborted) throw error
    if ((error instanceof ManagedSandboxFailure || error instanceof ChatComputerFailure) && (error.status === 403 || error.status === 409)) {
      return json({ error: error.code, message: error.message }, error.status)
    }
    return unavailable()
  }
}

async function workspaceFiles(context: OrganizationContext | undefined, sessionId: string, input: z.infer<typeof chatWorkspaceFileRequestSchema>, signal: AbortSignal) {
  if (!context) return json({ error: "organization_not_found" }, 404)
  const binding = () => ask(context, `/binding/${encodeURIComponent(sessionId)}`, cloudChatBindingSchema, { signal })
  const initial = await binding()
  if ("refused" in initial) return initial.refused
  const { computerId, folder } = initial.data
  const changed = () => new WorkspaceFileError(409, "The selected computer changed. Reopen the file and try again.")
  try {
    if (!computerId || !isWebChatComputer(computerId) || folder !== "/shared" || initial.data.revision !== input.revision) throw changed()
    const { organization, currentMember } = context
    const actor = { organizationId: organization.id, userId: currentMember.userId, memberId: currentMember.id }
    const requireComputer = async () => {
      if (!await computerAccess(context) || !await canUseWorkbotComputer(context)) throw new WorkspaceFileError(403, "Working folder access requires Workbot computer access.")
    }
    await requireComputer()
    const target = await chatSandboxes.workspace(actor, computerId, signal)
    const check = async () => {
      const [latest] = await Promise.all([binding(), requireComputer()])
      if ("refused" in latest || latest.data.computerId !== computerId || latest.data.revision !== input.revision || latest.data.folder !== folder) throw changed()
    }
    await check()
    const attachment = (messageId: string, index: number) => chatCellRequest(
      { organizationId: actor.organizationId, userId: actor.userId },
      `/files/${sessionId}/${messageId}/${index}`, { signal })
    const result = await webComputerFiles({ target, check, signal, attachment }, input)
    return json(result, 200)
  } catch (error) {
    if (signal.aborted) return clientClosed()
    if (error instanceof WorkspaceFileError) return json({ error: "workspace_file_refused", message: error.message }, error.status)
    if (error instanceof ManagedSandboxFailure) return json({ error: error.code, message: error.message }, error.status)
    return unavailable()
  }
}

export function registerCloudComputerRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(app: Hono<T>) {
  app.get(
    computersRoute,
    describeMemberRoute({
      tags: ["Cloud"], summary: "List Computers available to the member's Cloud chats", "x-mcp": false,
      description: "Returns the member's authorized Computers, current availability and shared folders. Only an available Web computer with Workbot computer access offers workspaceFiles.",
      responses: { 200: jsonResponse("Available Computers.", cloudChatComputersSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"),
    (c) => listComputers(c.get("organizationContext"), c.req.raw.signal),
  )

  app.get(
    "/v1/cloud/chats/:sessionId/computer",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Get the Computer selected for a Cloud chat", "x-mcp": false,
      description: "Returns the Computer and revision for the next turn, or an empty selection if no Computer is bound.",
      responses: { 200: jsonResponse("The current selection.", cloudChatBindingSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema),
    (c) => run(c.get("organizationContext"), `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}`, cloudChatBindingSchema, { signal: c.req.raw.signal }),
  )

  app.put(
    "/v1/cloud/chats/:sessionId/computer",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Select or clear the Computer for a Cloud chat", "x-mcp": false,
      description: "Pass the current selection’s revision, or null if it has never been set.",
      responses: { 200: jsonResponse("The updated selection.", cloudChatBindingSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(cloudChatSelectionSchema),
    async (c) => {
      const context = c.get("organizationContext")
      const selection = c.req.valid("json")
      if (context && selection.computerId !== null && !isDenTypeId("remoteDevice", selection.computerId)
        && !await computerAccess(context)) return json(openWorkWebAccessRequiredPayload(), 403)
      return run(context, `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}`, cloudChatBindingSchema, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection),
        signal: c.req.raw.signal,
      })
    },
  )

  app.post(
    "/v1/cloud/chats/:sessionId/computer/workspace",
    describeMemberRoute({ hide: true, "x-mcp": false }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(chatWorkspaceFileRequestSchema),
    (c) => workspaceFiles(c.get("organizationContext"), c.req.valid("param").sessionId, c.req.valid("json"), c.req.raw.signal),
  )

  app.post(
    "/v1/cloud/chats/:sessionId/computer/file",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Read a text file from the Cloud chat's selected Computer", "x-mcp": false,
      description: "Returns a UTF-8 text file from the folder shared with this chat so the member can preview it. Pass the current selection’s revision.",
      responses: { 200: jsonResponse("The file path and contents.", cloudChatSharedFileSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(cloudChatSharedFileRequestSchema),
    async (c) => {
      const context = c.get("organizationContext")
      const binding = `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}`
      const input = c.req.valid("json")
      const signal = c.req.raw.signal
      if (context && !await computerAccess(context)) {
        const selected = await ask(context, binding, cloudChatBindingSchema, { signal })
        if ("refused" in selected) return selected.refused
        if (!isDenTypeId("remoteDevice", selected.data.computerId) || selected.data.revision !== input.revision) {
          return json(openWorkWebAccessRequiredPayload(), 403)
        }
      }
      return run(context, `${binding}/file`, cloudChatSharedFileSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      })
    },
  )

  app.post(
    "/v1/cloud/chats/:sessionId/computer/file/bytes",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Download a file from the Cloud chat's selected Computer", "x-mcp": false,
      description: `Returns one file up to ${fileOpenMegabytes} MB from the selected Cloud or Desktop sandbox for preview or download. Pass the current selection’s revision.`,
      responses: {
        200: binaryResponse("The file bytes, with a content type chosen from the file name. This response is not cached.", ["application/octet-stream"]),
        ...commonResponses,
      },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(cloudChatSharedFileRequestSchema),
    (c) => fileBytes(c.get("organizationContext"), c.req.valid("param").sessionId, c.req.valid("json"), c.req.raw.signal),
  )
}
