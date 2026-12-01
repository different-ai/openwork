import {
  REMOTE_DEVICE_AVAILABILITIES,
  REMOTE_DEVICE_KINDS,
  REMOTE_DEVICE_PROVIDERS,
  organizationComputerDetailResponseSchema,
  organizationComputerDisconnectResponseSchema,
  organizationComputerListResponseSchema,
  organizationComputerInstanceDetailResponseSchema,
} from "@openwork/types/den/remote-devices"
import { COMPUTER_SIZES, computerSizeSchema, computerSizesResponseSchema } from "@openwork/types/den/computer-sizes"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { organizationFeatureEnabled, requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission } from "../../middleware/index.js"
import { denTypeIdSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { signInSessionOf } from "../../computer-disconnect.js"
import { MAX_COMPUTER_SETUP_MEMBERS, setUpMemberCloudComputers } from "../../organization-computer-setup.js"
import { stopOrganizationCloudComputer } from "../../organization-computer-stop.js"
import { cloudComputerSizeMachines } from "../../workers/cloud-runtime.js"
import { openWorkWebAccessRequiredPayload } from "../../openwork-web-runtime-access.js"
import { disconnectOrganizationComputer, listOrganizationComputerRecords, readOrganizationComputerRecord, removeOrganizationComputer } from "../../remote-devices.js"
import { readOrganizationComputerInstance } from "../../organization-computer-instances.js"
import { remoteDeviceFailure } from "./remote-devices.js"
import { hasPermission, type OrgRouteVariables } from "./shared.js"

const base = "/v1/org/computers"
const errors = {
  400: jsonResponse("Invalid filter or id.", invalidRequestSchema),
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("View team computers permission required.", forbiddenSchema),
  404: jsonResponse("Computer not found, or Devices is off.", notFoundSchema),
}
const listQuerySchema = z.object({
  search: z.string().max(160).optional(),
  kind: z.enum(REMOTE_DEVICE_KINDS).optional(),
  provider: z.enum(REMOTE_DEVICE_PROVIDERS).optional(),
  availability: z.enum(REMOTE_DEVICE_AVAILABILITIES).optional(),
  stale: z.string().max(16).optional(),
  page: z.string().regex(/^[1-9]\d{0,8}$/).optional(),
  instancePage: z.string().regex(/^[1-9]\d{0,8}$/).optional(),
  instanceDestination: z.enum(["local", "cloud"]).optional(),
  instanceStatus: z.enum(["provisioning", "healthy", "failed", "stopped"]).optional(),
  instanceProvider: z.string().max(64).optional(),
})
const deviceParamsSchema = z.object({ deviceId: denTypeIdSchema("remoteDevice") })
const instanceParamsSchema = z.object({ instanceId: denTypeIdSchema("worker") })
const describeComputerRead = (options: DescribeRouteOptions & { "x-mcp": true }) => describeRoute(options)
const errorSchema = z.object({ error: z.string(), message: z.string() })
const changeErrors = {
  ...errors,
  403: jsonResponse("Disconnect team computers permission and a recent sign-in required.", forbiddenSchema),
}

const setupBodySchema = z.object({
  memberIds: z.array(denTypeIdSchema("member")).min(1).max(MAX_COMPUTER_SETUP_MEMBERS),
  size: computerSizeSchema.optional(),
}).meta({ ref: "OrganizationComputerSetupRequest" })
const setupPersonSchema = { memberId: z.string(), name: z.string(), email: z.string() }
const setupResponseSchema = z.object({
  results: z.array(z.discriminatedUnion("result", [
    z.object({ ...setupPersonSchema, result: z.enum(["created", "exists"]), computerId: z.string(), status: z.string(), size: computerSizeSchema.nullable().optional() }),
    z.object({ ...setupPersonSchema, result: z.literal("skipped"), reason: z.literal("no_openwork_web") }),
    z.object({ memberId: z.string(), result: z.enum(["not_joined", "not_found"]) }),
  ])),
}).meta({ ref: "OrganizationComputerSetupResponse" })

const stopResponseSchema = z.object({
  result: z.enum(["stopped", "already_stopped"]),
  computer: z.object({ id: z.string(), name: z.string(), status: z.literal("stopped"), ownerMemberId: z.string().nullable() }),
}).meta({ ref: "OrganizationComputerStopResponse" })
const stopRefusals = {
  provisioning: { status: 409, error: "computer_starting", message: "This computer is starting up or changing state. Try again in a moment." },
  failed: { status: 409, error: "computer_not_running", message: "This computer failed to start, so there is nothing to stop." },
  busy: { status: 409, error: "computer_busy", message: "This computer is in the middle of work. Try again when it has finished." },
  not_stopped: { status: 502, error: "stop_failed", message: "The computer could not be stopped. It is still running; try again." },
  cloud_unavailable: { status: 404, error: "cloud_not_found", message: "This deployment has no cloud computers." },
  not_found: { status: 404, error: "not_found", message: "Cloud computer not found." },
} as const

export function registerOrgComputerRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.post(base, describeRoute({
    tags: ["Devices"], operationId: "setUpOrganizationComputers",
    summary: "Set up cloud computers for members",
    description: `Creates the cloud computer of each listed member who has none, so it is ready before they first use it. Takes up to ${MAX_COMPUTER_SETUP_MEMBERS} members of the current organization and answers one result per member: created, exists, skipped (the member has no OpenWork Web; this never turns it on), not_joined (invited, and has not accepted yet) or not_found. A member keeps exactly one cloud computer, so repeating the call is safe. With Computer sizes on, \`size\` chooses small, medium or large for the computers this call creates; a computer that already exists is reported as exists with the size it has and is never resized, and a size this deployment has not set up is refused with 409 size_unavailable before anything is created.`,
    responses: {
      200: jsonResponse("One result per member.", setupResponseSchema),
      400: jsonResponse("Invalid member ids, or too many of them.", invalidRequestSchema),
      401: jsonResponse("Sign in required.", unauthorizedSchema),
      403: jsonResponse("Set up cloud computers permission and a recent sign-in required, or the organization has no OpenWork Web.", errorSchema),
      404: jsonResponse("Admin computer setup is off, a size was sent while Computer sizes is off, or this deployment has no cloud computers.", notFoundSchema),
      409: jsonResponse("This deployment has not set up the requested size. Nothing was created.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("adminComputerSetup"), requireOrgPermission("computers.create"), jsonValidator(setupBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const body = c.req.valid("json")
    const sizesEnabled = await organizationFeatureEnabled(context.organization.id, "computerSizes")
    if (body.size && !sizesEnabled) {
      return c.json({ error: "feature_disabled", feature: "computerSizes", message: "Computer sizes are not turned on for this organization." }, 404)
    }
    const outcome = await setUpMemberCloudComputers({
      organizationId: context.organization.id,
      memberIds: body.memberIds,
      ...(sizesEnabled ? { size: body.size ?? null } : {}),
    })
    if (!outcome.ok) {
      if (outcome.reason === "size_unavailable") {
        return c.json({ error: "size_unavailable", message: `This deployment has not set up the ${outcome.size} size. No computer was created.` }, 409)
      }
      return outcome.reason === "cloud_unavailable"
        ? c.json({ error: "cloud_not_found", message: "This deployment has no cloud computers." }, 404)
        : c.json(openWorkWebAccessRequiredPayload(), 403)
    }
    for (const entry of outcome.results) {
      if (entry.result === "created") addAuditRequestResource(c, { type: "member", id: entry.memberId })
    }
    return c.json({ results: outcome.results })
  })
  app.get(base, describeComputerRead({
    tags: ["Devices"], operationId: "listOrganizationComputers", "x-mcp": true,
    summary: "List team computers",
    description: "Read-only computer inventory for the current organization, including all members and shared registered devices. Includes owners, type, provider, versions, state, last contact and reported readiness. Desktops nobody has heard from for 30 days are left out and counted in `staleHidden` unless `stale=include`; a disconnected desktop stays listed for 30 days after it was disconnected. `total` and paging count what is listed, and `online` how many of those answered in the last ten minutes. Retained runner-only registrations are imported within this organization, even when stale. Registrations already pruned by runner retention cannot be recovered. `canDisconnect` and `canRemove` say what the caller may do with computers.disconnect. `remoteAccess` on a desktop that takes tasks from other devices says what they may do there under its owner's own policy, whether the owner chose it, and why when something else decides it. Devices and registered local/cloud worker instances are independently paged, 50 per page. `search` applies to both; kind/provider/availability/page filter devices; instanceDestination/instanceStatus/instanceProvider/instancePage filter registered instances. Never deployment-wide totals, credentials, files, screen content or conversation titles. Requires Devices and computers.view; does not grant control of computers.",
    responses: { 200: jsonResponse("Team computers returned.", organizationComputerListResponseSchema), ...errors },
  }), orgMemberRoute(), requireOrgPermission("computers.view"), queryValidator(listQuerySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const query = c.req.valid("query")
    return c.json(await listOrganizationComputerRecords({
      organizationId: context.organization.id,
      search: query.search, kind: query.kind, provider: query.provider, availability: query.availability,
      includeStale: query.stale === "include",
      page: query.page ? Number(query.page) : 1,
      instancePage: query.instancePage ? Number(query.instancePage) : 1,
      instanceDestination: query.instanceDestination, instanceStatus: query.instanceStatus, instanceProvider: query.instanceProvider,
      includeSize: await organizationFeatureEnabled(context.organization.id, "computerSizes"),
    }, { canDisconnect: await hasPermission(c, "computers.disconnect") }))
  })
  app.get(`${base}/sizes`, describeRoute({
    tags: ["Devices"], operationId: "listOrganizationComputerSizes",
    summary: "List cloud computer sizes",
    description: "The sizes a cloud computer can be created with, and for each whether this deployment has set it up. A size that is not available is refused at creation. The cpu, memory and disk numbers are given only where the deployment states them; a size that is defined by a prepared image reports them as null. Requires Computer sizes and computers.view.",
    responses: {
      200: jsonResponse("Sizes returned.", computerSizesResponseSchema),
      401: jsonResponse("Sign in required.", unauthorizedSchema),
      403: jsonResponse("View team computers permission required.", forbiddenSchema),
      404: jsonResponse("Computer sizes is off.", notFoundSchema),
    },
  }), orgMemberRoute(), requireFeature("computerSizes", "Computer sizes are not turned on for this organization."), requireOrgPermission("computers.view"), async (c) => {
    c.header("Cache-Control", "no-store")
    const machines = cloudComputerSizeMachines()
    return c.json({
      sizes: COMPUTER_SIZES.map((size) => {
        const resources = machines[size]?.resources
        return {
          size,
          available: Boolean(machines[size]),
          cpu: resources?.cpu ?? null,
          memoryGb: resources?.memoryGb ?? null,
          diskGb: resources?.diskGb ?? null,
        }
      }),
    })
  })
  app.get(`${base}/instances/:instanceId`, describeComputerRead({
    tags: ["Devices"], operationId: "getOrganizationComputerInstance", "x-mcp": true,
    summary: "Get registered OpenWork instance inventory",
    description: "A registered local or cloud worker host in the current organization. Reported status and heartbeat only, never inferred OS or online state. No endpoints, tokens, provider reference blobs or workspace paths. Requires Devices and computers.view.",
    responses: { 200: jsonResponse("Registered instance returned.", organizationComputerInstanceDetailResponseSchema), ...errors },
  }), orgMemberRoute(), requireOrgPermission("computers.view"), paramValidator(instanceParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const detail = await readOrganizationComputerInstance(context.organization.id, c.req.valid("param").instanceId, {
      includeSize: await organizationFeatureEnabled(context.organization.id, "computerSizes"),
    })
    return detail ? c.json(detail) : c.json({ error: "not_found", message: "Instance not found." }, 404)
  })
  app.post(`${base}/instances/:instanceId/stop`, describeRoute({
    tags: ["Devices"], operationId: "stopOrganizationCloudComputer",
    summary: "Stop a member's cloud computer",
    description: "Stops a cloud computer of the current organization that is running. Its files are saved first, and it starts again by itself the next time its owner, or work sent to it, needs it. Answers stopped, or already_stopped when it was not running, so repeating the call is safe. A computer that is still starting answers 409 computer_starting, one that failed to start 409 computer_not_running, and one in the middle of work 409 computer_busy. Desktops and other registered instances answer 404. Requires adminComputerStop and computers.disconnect with a recent sign-in. Grants no access to the computer.",
    responses: {
      200: jsonResponse("The computer, now stopped.", stopResponseSchema),
      400: jsonResponse("Invalid id.", invalidRequestSchema),
      401: jsonResponse("Sign in required.", unauthorizedSchema),
      403: jsonResponse("Disconnect team computers permission and a recent sign-in required.", forbiddenSchema),
      404: jsonResponse("Cloud computer not found, or stopping cloud computers is off.", notFoundSchema),
      409: jsonResponse("The computer is starting, failed to start, or is busy.", errorSchema),
      502: jsonResponse("The computer could not be stopped.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("adminComputerStop", "Stopping cloud computers is not turned on for this organization."), requireOrgPermission("computers.disconnect"), paramValidator(instanceParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const outcome = await stopOrganizationCloudComputer({ organizationId: context.organization.id, instanceId: c.req.valid("param").instanceId })
    if (!outcome.ok) {
      const refusal = stopRefusals[outcome.reason]
      return c.json({ error: refusal.error, message: refusal.message }, refusal.status)
    }
    if (outcome.computer.ownerMemberId) addAuditRequestResource(c, { type: "member", id: outcome.computer.ownerMemberId })
    return c.json({ result: outcome.result, computer: outcome.computer })
  })
  app.get(`${base}/:deviceId`, describeComputerRead({
    tags: ["Devices"], operationId: "getOrganizationComputer", "x-mcp": true,
    summary: "Get team computer inventory details",
    description: "One computer in the current organization, its reported OS, architecture, adapters, readiness, versions, fixed events, runner capabilities and workspace count. Owner feature state is resolved only within this organization. No credentials, workspace paths, screen content or conversation titles. Requires Devices and computers.view.",
    responses: { 200: jsonResponse("Team computer returned.", organizationComputerDetailResponseSchema), ...errors },
  }), orgMemberRoute(), requireOrgPermission("computers.view"), paramValidator(deviceParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const detail = await readOrganizationComputerRecord(context.organization.id, c.req.valid("param").deviceId, { canDisconnect: await hasPermission(c, "computers.disconnect") })
    return detail ? c.json(detail) : c.json({ error: "not_found", message: "Computer not found." }, 404)
  })
  app.post(`${base}/:deviceId/disconnect`, describeRoute({
    tags: ["Devices"], operationId: "disconnectOrganizationComputer",
    summary: "Disconnect a member's computer",
    description: "Disconnects a current member's signed-in desktop from the organization. Den stops accepting that install as the member's computer at once: it gets no runner credential, takes no remote tasks, shares no sessions and its reports are refused with 403 computer_disconnected; work that was going through it is failed. Where Den knows the sign-in the desktop uses and it is not the one making this request, that sign-in is ended too (`signedOut`), so OpenWork there is signed out. The computer stays in the team list as disconnected; signing in on it again connects it again. Repeating the call changes nothing. A computer that never signs in, or whose owner is no longer a member (it is already refused; remove it instead), answers 409 not_disconnectable. Requires Devices and computers.disconnect with a recent sign-in. Grants no access to the computer.",
    responses: {
      200: jsonResponse("The computer, now disconnected, and whether its sign-in was ended.", organizationComputerDisconnectResponseSchema),
      ...changeErrors,
      409: jsonResponse("This computer cannot be disconnected.", errorSchema),
    },
  }), orgMemberRoute(), requireOrgPermission("computers.disconnect"), paramValidator(deviceParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    try {
      const { device, signedOut, ownerMemberId } = await disconnectOrganizationComputer(
        { organizationId: context.organization.id, memberId: context.currentMember.id },
        c.req.valid("param").deviceId,
        { sessionId: signInSessionOf(c)?.id ?? null },
      )
      addAuditRequestResource(c, { type: "member", id: ownerMemberId })
      return c.json({ device, signedOut })
    } catch (error) {
      const failed = remoteDeviceFailure(error)
      return c.json(failed.body, failed.status)
    }
  })
  app.delete(`${base}/:deviceId`, describeRoute({
    tags: ["Devices"], operationId: "removeOrganizationComputer",
    summary: "Remove a computer from the team list",
    description: "Takes a computer off the team list when its `canRemove` is true: its owner is no longer a member, it is disconnected, it was registered by hand, or it is a desktop nobody has heard from for 30 days. A connected desktop of a current member answers 409 disconnect_first, because it would report itself back. Nothing is stopped or deleted at a provider, and a disconnected desktop stays disconnected. Requires Devices and computers.disconnect with a recent sign-in.",
    responses: {
      204: { description: "Removed." },
      ...changeErrors,
      409: jsonResponse("The computer is connected; disconnect it first.", errorSchema),
    },
  }), orgMemberRoute(), requireOrgPermission("computers.disconnect"), paramValidator(deviceParamsSchema), async (c) => {
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    try {
      await removeOrganizationComputer({ organizationId: context.organization.id, memberId: context.currentMember.id }, c.req.valid("param").deviceId)
      return c.body(null, 204)
    } catch (error) {
      const failed = remoteDeviceFailure(error)
      return c.json(failed.body, failed.status)
    }
  })
}
