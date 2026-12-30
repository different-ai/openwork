import { and, eq, inArray, isNull, isNotNull, or, sql } from "@openwork-ee/den-db/drizzle"
import { readFeatures } from "@openwork-ee/den-db/organization-features"
import { AutomationRunnerTable, ComputerDisconnectionTable, RemoteDeviceTable } from "@openwork-ee/den-db/schema"
import { typeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { Hono, type Env, type MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { createMiddleware } from "hono/factory"
import { validator } from "hono/validator"
import { describeRoute } from "hono-openapi"
import type { ZodType, output } from "zod"
import { addAuditRequestResource, attributeAuditRequest, auditServiceAttribution } from "../audit/request-capture.js"
import { enrollment, pairSchema, enrollSchema } from "../computers/terminal-enrollment.js"
import { approvalSchema, approveHost, changeHost, changeSchema, enrollableSources, proofPattern, refreshHost, registrations, resolveSources, verifiedHost, type VerifiedHost } from "../computers/headless.js"
import { deviceDisconnectionJoin } from "../computer-disconnect.js"
import { runnerComputer } from "../computers/store.js"
import { nativeChatAllowed, terminalAllowed } from "../computers/terminal-policy.js"
import { chatExchange, clientExchange, hostExchange, isLive, RelayError, type RelayState } from "../computers/terminal-relay.js"
import { terminalChatSchema, terminalClientSchema, terminalHostSchema } from "../computers/terminal-schema.js"
import { terminalStore } from "../computers/terminal-store.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { orgMemberRoute, type OrganizationContextVariables } from "../middleware/index.js"
import { primaryReadsMiddleware } from "../read-routing.js"
import { recordRemoteDeviceEvent } from "../remote-device-events.js"
import type { AuthContextVariables } from "../session.js"
import { authorizeComputerRunner, type ComputerRunnerEnv } from "./computer-runners/authorize.js"

const path = "/v1/computer-terminals"
const chatPath = `${path}/chat`
const internalOperation = { hide: true, "x-mcp": false }
const describeTerminalRoute = describeRoute(internalOperation)
type Runner = ComputerRunnerEnv["Variables"]["computerRunner"]
type Actor = Pick<Runner, "organizationId" | "memberId" | "userId">
type DeviceId = DenTypeId<"remoteDevice">
type Machine = NonNullable<Awaited<ReturnType<typeof enrollment.lookup>>>
type TerminalEnv = { Variables: AuthContextVariables & Partial<OrganizationContextVariables> & ComputerRunnerEnv["Variables"] & {
  terminalActor: Actor; machine: Machine; machineSecret: string; enrolled: VerifiedHost
} }
type TerminalActivity = "open" | "close" | "stop" | "chat_grant" | "chat_revoke" | "chat_run" | "chat_cancel"

const failures: Record<number, { error: string; message: string } | undefined> = {
  400: { error: "invalid_request", message: "The terminal request was invalid." },
  401: { error: "unauthorized", message: "Sign in to OpenWork to use computer terminals." },
  403: { error: "forbidden", message: "Access to this terminal was refused." },
  404: { error: "not_found", message: "Computer terminals are not available." },
  409: { error: "terminal_conflict", message: "This request conflicts with the current terminal session." },
  410: { error: "terminal_gone", message: "This computer is no longer sharing a terminal." },
  429: { error: "terminal_queue_full", message: "The terminal command queue is full." },
}
const unavailable = { error: "terminal_unavailable", message: "Computer terminals are temporarily unavailable." }

function terminalFailure(status: number, message?: string, error?: string) {
  const fallback = failures[status] ?? unavailable
  return Response.json({ error: error ?? fallback.error, message: message ?? fallback.message }, {
    status, headers: { "Cache-Control": "no-store" },
  })
}

export const computerTerminalResponses: MiddlewareHandler = async (c, next) => {
  if (c.req.path !== path && !c.req.path.startsWith(`${path}/`)) return next()
  if (c.req.url.includes("?")) return terminalFailure(400)
  await next()
  c.header("Cache-Control", "no-store")
  const response = c.res
  if (response.status < 400) return

  const failure = await response.clone().json().catch(() => null)
  const fallback = failures[response.status] ?? unavailable
  c.header("Content-Length", undefined)
  const headers = new Headers(response.headers)
  headers.set("Content-Type", "application/json")
  c.res = Response.json({
    error: typeof failure?.error === "string" ? failure.error : fallback.error,
    message: typeof failure?.message === "string" ? failure.message : fallback.message,
  }, { status: response.status, headers })
}

const limitBody = bodyLimit({ maxSize: 128 * 1024, onError: () => terminalFailure(400) })
function validateTerminalJson<T>(schema: ZodType<T>) {
  return validator("json", (value) => {
    const result = schema.safeParse(value)
    return result.success ? result.data : terminalFailure(400)
  })
}

const requireSignIn = createMiddleware<TerminalEnv>(async (c, next) => {
  if (!c.get("user")?.id) return terminalFailure(401)
  if (c.get("apiKey") || !c.get("signInSessionId") || !c.get("session")?.token) {
    return terminalFailure(403, "Use a signed-in member session for computer terminals.")
  }
  await next()
})

async function ownedTerminalDevices(actor: Actor, computerIds?: DeviceId[]) {
  const device = RemoteDeviceTable
  const runner = AutomationRunnerTable
  return db.$primary.select({ id: device.id, label: device.label, platform: device.platform, lastSeenAt: device.lastSeenAt }).from(device)
    .leftJoin(runner, and(
      eq(runner.id, device.externalId),
      eq(runner.organization_id, device.organizationId),
      eq(runner.owner_member_id, device.ownerMemberId),
    ))
    .leftJoin(ComputerDisconnectionTable, deviceDisconnectionJoin)
    .where(and(
      eq(device.organizationId, actor.organizationId), eq(device.ownerMemberId, actor.memberId),
      eq(device.kind, "desktop"), eq(device.provider, "openwork_desktop"),
      or(isNotNull(runner.id), eq(device.externalId, sql`concat('terminal:', ${device.id})`)),
      isNull(device.removedAt), isNull(ComputerDisconnectionTable.id),
      computerIds === undefined ? undefined : inArray(device.id, computerIds),
    ))
}

function relayKey({ organizationId, memberId }: Actor, computerId: DeviceId) {
  return `${organizationId}:${memberId}:${computerId}`
}

function liveChatGrant(state: RelayState | null, now: number) {
  if (!isLive(state, now) || state.chat?.revoked) return undefined
  return state.chat
}

type TerminalRouteDependencies = {
  enrollment: typeof enrollment
  authorizeRunner: MiddlewareHandler<ComputerRunnerEnv>
  resolveMember: ReturnType<typeof orgMemberRoute>
  flags: (actor: Actor) => Promise<{ computers: boolean; computerTerminals: boolean }>
  policy: typeof terminalAllowed
  chatPolicy: typeof nativeChatAllowed
  ownedDevices: typeof ownedTerminalDevices
  runnerDevice: (runner: Runner, sync: boolean) => Promise<{ id: DeviceId } | null>
  activity: (actor: Actor, deviceId: DeviceId, action: TerminalActivity) => Promise<void>
  store: Pick<typeof terminalStore, "read" | "update">
}

const defaults: TerminalRouteDependencies = {
  enrollment,
  authorizeRunner: authorizeComputerRunner(false),
  resolveMember: orgMemberRoute(),
  flags: ({ organizationId, userId }) => readFeatures(db.$primary, organizationId, env.features, { userId }),
  policy: terminalAllowed,
  chatPolicy: nativeChatAllowed,
  ownedDevices: ownedTerminalDevices,
  runnerDevice: runnerComputer,
  activity: (actor, deviceId, action) => recordRemoteDeviceEvent(db.$primary, {
    organizationId: actor.organizationId, deviceId, actorId: actor.memberId, now: new Date(),
    actor: action === "stop" || action === "chat_grant" || action === "chat_revoke" ? "device" : "member",
    type: action === "open" ? "viewer_opened" : "state_changed",
    message: {
      open: "Opened the native terminal viewer",
      close: "Requested to end the native terminal",
      stop: "Stopped sharing the native terminal",
      chat_grant: "Allowed native terminal commands from another computer",
      chat_revoke: "Stopped allowing native terminal commands from another computer",
      chat_run: "Requested to run a native terminal command from chat",
      chat_cancel: "Requested to cancel a native terminal command from chat",
    }[action],
  }),
  store: terminalStore,
}

async function relayResponse(exchange: () => Promise<Response>) {
  try {
    return await exchange()
  } catch (error) {
    return error instanceof RelayError
      ? terminalFailure(error.status, error.message)
      : terminalFailure(503)
  }
}

export function registerComputerTerminalRoutes<T extends Env>(app: Hono<T>, overrides: Partial<TerminalRouteDependencies> = {}) {
  const deps = { ...defaults, ...overrides }
  const routes = new Hono<TerminalEnv>()

  function requireAccess(actorOf: (c: Parameters<MiddlewareHandler<TerminalEnv>>[0]) => Actor | undefined) {
    return createMiddleware<TerminalEnv>(async (c, next) => {
      const actor = actorOf(c)
      if (!actor) return terminalFailure(404)
      const { computers, computerTerminals } = await deps.flags(actor)
      if (!computers || !computerTerminals) return terminalFailure(404, undefined, "feature_disabled")
      if (!await deps.policy(actor.organizationId)) {
        return terminalFailure(403, "Your organization does not allow native computer terminals.")
      }
      c.set("terminalActor", actor)
      await next()
    })
  }

  const memberAccess = requireAccess((c) => {
    const context = c.get("organizationContext")
    if (!context) return undefined
    const { organization, currentMember } = context
    return { organizationId: organization.id, memberId: currentMember.id, userId: currentMember.userId }
  })
  const memberAuth = [requireSignIn, primaryReadsMiddleware, deps.resolveMember, memberAccess] as const
  const ownerAuth = [requireSignIn, primaryReadsMiddleware, deps.resolveMember, createMiddleware<TerminalEnv>(async (c, next) => {
    const context = c.get("organizationContext")
    if (!context) return terminalFailure(403)
    const { organization, currentMember } = context
    c.set("terminalActor", { organizationId: organization.id, memberId: currentMember.id, userId: currentMember.userId })
    await next()
  })] as const
  routes.get(`${path}/registrations`, describeTerminalRoute, ...ownerAuth, async c => {
    const owner = c.get("terminalActor")
    return c.json({ ...await enrollableSources(owner), computers: await registrations(owner), organizationId: owner.organizationId })
  })
  routes.post(`${path}/approve`, describeTerminalRoute, ...ownerAuth, limitBody, validateTerminalJson(approvalSchema), async c => {
    const approved = await approveHost(c.get("terminalActor"), c.req.valid("json"))
    return approved ? c.json({ approved }) : terminalFailure(403)
  })
  routes.post(`${path}/manage`, describeTerminalRoute, ...ownerAuth, limitBody, validateTerminalJson(changeSchema), async c => {
    const input = c.req.valid("json")
    if (!await changeHost(c.get("terminalActor"), input)) return terminalFailure(403)
    addAuditRequestResource(c, { type: "remote_device", id: input.deviceId })
    return c.json({ ok: true })
  })
  const enrolledAuth = createMiddleware<TerminalEnv>(async (c, next) => {
    const proof = proofPattern.exec(c.req.header("authorization") ?? "")?.[1]
    const host = proof && await verifiedHost(proof)
    if (!host) return terminalFailure(401)
    const { grant } = host
    const audited = await attributeAuditRequest(c, {
      organizationId: grant.organizationId,
      ...auditServiceAttribution("terminal-host", grant.deviceId ?? grant.installId, { memberId: grant.memberId }),
    })
    if (!audited.ok) return audited.response
    c.set("enrolled", host)
    c.set("terminalActor", host.runner)
    await next()
  })
  routes.post(`${path}/refresh`, describeTerminalRoute, primaryReadsMiddleware, enrolledAuth, async c => {
    const host = c.get("enrolled")
    const mode = c.req.header("x-openwork-activate")
    const { deviceId, label, sources, except, sandbox } = host.grant
    if (mode === "status") return c.json({ deviceId, label, sources, except, sandbox })
    if (mode === "release" && deviceId) {
      return await changeHost(host.runner, { action: "unenroll", deviceId }) ? c.json({ ok: true }) : terminalFailure(403)
    }
    const result = await refreshHost(host, mode === "yes")
    return result ? c.json(result) : terminalFailure(403)
  })
  const runnerAccess = requireAccess((c) => c.get("computerRunner"))
  const runnerAuth = [primaryReadsMiddleware, deps.authorizeRunner, runnerAccess] as const
  async function requireNativeChatAccess(runner: Actor) {
    if (!await deps.chatPolicy(runner)) throw new RelayError(403, "Your organization requires OpenWork Sandbox for chat commands.")
  }

  async function ownsChatPair(actor: Actor, sourceId: DeviceId, targetId: DeviceId) {
    if (sourceId === targetId) return false
    const devices = await deps.ownedDevices(actor, [sourceId, targetId])
    return devices.some(({ id }) => id === sourceId) && devices.some(({ id }) => id === targetId)
  }

  function machineAuth(purpose: "pair" | "host") {
    return createMiddleware<TerminalEnv>(async (c, next) => {
      const header = c.req.header("authorization") ?? ""
      const secret = (purpose === "pair" ? /^Pair ([0-9a-f]{32})$/ : /^Machine ([0-9a-f]{64})$/).exec(header)?.[1]
      if (!secret) return terminalFailure(401)
      const machine = await deps.enrollment.lookup(purpose, secret)
      if (!machine) return terminalFailure(401)
      const audited = await attributeAuditRequest(c, {
        organizationId: machine.organizationId,
        ...auditServiceAttribution("terminal-host", machine.deviceId, { memberId: machine.memberId }),
      })
      if (!audited.ok) return audited.response
      c.set("machine", machine)
      c.set("machineSecret", secret)
      await next()
    })
  }
  const machineAccess = requireAccess(c => c.get("machine"))
  routes.post(`${path}/pair`, describeTerminalRoute, ...memberAuth, limitBody, validateTerminalJson(pairSchema),
    c => relayResponse(async () => {
      const actor = c.get("terminalActor")
      const input = c.req.valid("json")
      if (input.sourceId) {
        await requireNativeChatAccess(actor)
        if (!(await deps.ownedDevices(actor, [input.sourceId])).length) return terminalFailure(403)
      }
      return c.json(await deps.enrollment.issue(actor, input))
    }))

  routes.post(`${path}/enroll`, describeTerminalRoute, primaryReadsMiddleware, machineAuth("pair"), machineAccess,
    limitBody, validateTerminalJson(enrollSchema), c => relayResponse(async () => {
      const grant = c.get("machine")
      let sourceName: string | undefined
      if (grant.sourceId) {
        await requireNativeChatAccess(grant)
        const source = (await deps.ownedDevices(grant, [grant.sourceId])).find(device => device.id === grant.sourceId)
        if (!source) return terminalFailure(403)
        sourceName = source.label
      }
      const renew = c.req.header("X-OpenWork-Terminal-Lifetime") === "while-running"
      const result = await deps.enrollment.redeem(c.get("machineSecret"), grant, c.req.valid("json").platform, renew)
      if (!result) return terminalFailure(401)
      addAuditRequestResource(c, { type: "remote_device", id: grant.deviceId })
      return c.json({ ...result, sourceName })
    }))

  routes.get(path, describeTerminalRoute, ...memberAuth, (c) => relayResponse(async () => {
    const actor = c.get("terminalActor")
    const pairing = c.req.header("X-OpenWork-Pairing-Device")
    if (pairing !== undefined) {
      const id = typeId.schema("remoteDevice").safeParse(pairing)
      if (!id.success) return terminalFailure(400)
      const state = await deps.store.read(relayKey(actor, id.data))
      const now = Date.now()
      if (!isLive(state, now) || !(await deps.ownedDevices(actor, [id.data])).some(d => d.id === id.data)) {
        return c.json({ connected: false })
      }
      const grant = liveChatGrant(state, now)
      const sourceId = grant && await deps.chatPolicy(actor) && await ownsChatPair(actor, grant.sourceId, id.data)
        ? grant.sourceId : null
      return c.json({ connected: true, computerId: id.data, sourceId })
    }
    const devices = await deps.ownedDevices(actor)
    const states = await Promise.all(devices.map(({ id }) => deps.store.read(relayKey(actor, id))))
    const now = Date.now()
    return c.json({ computers: devices.flatMap(({ id, label, platform }, index) =>
      isLive(states[index], now) ? [{ id, label, platform: platform ?? "unknown" }] : [],
    ) })
  }))

  routes.get(chatPath, describeTerminalRoute, ...runnerAuth, (c) => relayResponse(async () => {
    const runner = c.get("computerRunner")
    await requireNativeChatAccess(runner)
    const source = await deps.runnerDevice(runner, false)
    if (!source) return terminalFailure(403)
    const devices = await deps.ownedDevices(runner)
    if (!devices.some(({ id }) => id === source.id)) return terminalFailure(403)
    addAuditRequestResource(c, { type: "remote_device", id: source.id })
    const targets = devices.filter(({ id }) => id !== source.id)
    const states = await Promise.all(targets.map(async ({ id }) => {
      const key = relayKey(runner, id)
      return await deps.store.read(key) ?? await deps.store.read(`${key}:${source.id}`)
    }))
    const enrolled = states.some(s => s?.chat?.enrollmentRevision) ? await registrations(runner) : []
    const now = Date.now()
    return c.json({ computers: targets.flatMap(({ id, label, platform }, index) => {
      const grant = liveChatGrant(states[index], now)
      if (grant?.enrollmentRevision && !enrolled.some(d => d.id === id && d.revision === grant.enrollmentRevision)) return []
      return grant?.sourceId === source.id
        ? [{ id, label, platform: platform ?? "unknown", grantId: grant.grantId,
            ...(grant.extended && c.req.header("X-OpenWork-Native-Jobs") === "2" ? { extended: true } : {}) }]
        : []
    }) })
  }))

  routes.post(chatPath, describeTerminalRoute, ...runnerAuth, limitBody, validateTerminalJson(terminalChatSchema),
    (c) => relayResponse(async () => {
      const runner = c.get("computerRunner")
      const request = c.req.valid("json")
      await requireNativeChatAccess(runner)
      const source = await deps.runnerDevice(runner, false)
      if (!source || !await ownsChatPair(runner, source.id, request.computerId)) return terminalFailure(403)
      addAuditRequestResource(c, { type: "remote_device", id: request.computerId, relationship: "target" })
      addAuditRequestResource(c, { type: "remote_device", id: source.id })
      const key = relayKey(runner, request.computerId)
      const channel = await deps.store.read(`${key}:${source.id}`)
      if (channel && !(await registrations(runner)).some(d => d.id === request.computerId && d.revision === channel.chat?.enrollmentRevision)) return terminalFailure(403)
      const { response, activity } = await deps.store.update(channel ? `${key}:${source.id}` : key, (state) => {
        const { state: updated, ...result } = chatExchange(state, source.id, request, Date.now())
        return { state: updated, response: result }
      })
      if (activity) await deps.activity(runner, request.computerId, activity)
      return c.json(response)
    }),
  )

  function exchangeHost(c: Parameters<MiddlewareHandler<TerminalEnv>>[0], request: output<typeof terminalHostSchema>, grant?: Machine) {
    return relayResponse(async () => {
      const runner = c.get("terminalActor")
      const pairedDevice = grant ? (await deps.ownedDevices(grant, [grant.deviceId]))[0] : undefined
      const device = grant ? pairedDevice : await deps.runnerDevice(c.get("computerRunner"), true)
      if (!device) return terminalFailure(403)
      if (request.chat) {
        if (grant && grant.sourceId !== request.chat.sourceId) return terminalFailure(403)
        await requireNativeChatAccess(runner)
        if (!await ownsChatPair(runner, request.chat.sourceId, device.id)) return terminalFailure(403)
        addAuditRequestResource(c, { type: "remote_device", id: request.chat.sourceId })
      }
      addAuditRequestResource(c, { type: "remote_device", id: device.id, relationship: "target" })
      const key = relayKey(runner, device.id)
      const { response, activity } = await deps.store.update(c.get("enrolled") && request.chat ? `${key}:${request.chat.sourceId}` : key, (state) => {
        const now = Date.now()
        const host = request.chat && c.req.header("X-OpenWork-Native-Jobs") === "2"
          ? { ...request, chat: { ...request.chat, extended: true as const } } : request
        const revision = c.get("enrolled")?.grant.revision
        const next = hostExchange(revision && state?.chat?.enrollmentRevision !== revision ? null : state, host, now)
        if (revision && next.state?.chat) next.state.chat.enrollmentRevision = revision
        const previousGrant = liveChatGrant(state, now)?.grantId
        const currentGrant = liveChatGrant(next.state, now)?.grantId
        const activity: TerminalActivity | undefined = state && request.stop ? "stop"
          : previousGrant === currentGrant ? undefined
          : currentGrant ? "chat_grant" : "chat_revoke"
        return { state: next.state, response: { response: next.response, activity } }
      })
      if (activity) await deps.activity(runner, device.id, activity)
      if (grant && (request.stop || !pairedDevice?.lastSeenAt || Date.now() - pairedDevice.lastSeenAt.getTime() >= 30_000)) {
        await deps.enrollment.heartbeat(grant, c.get("machineSecret"), !!request.stop)
      }
      return c.json({ computerId: device.id, ...response })
    })
  }
  routes.post(`${path}/host`, describeTerminalRoute, ...runnerAuth,
    limitBody, validateTerminalJson(terminalHostSchema), c => exchangeHost(c, c.req.valid("json")))
  routes.post(`${path}/channel`, describeTerminalRoute, primaryReadsMiddleware, enrolledAuth, runnerAccessForHost(),
    limitBody, validateTerminalJson(terminalHostSchema), c => {
      const { grant } = c.get("enrolled")
      const request = c.req.valid("json")
      if (!request.chat || !grant.deviceId || !resolveSources(grant, [request.chat.sourceId], false).native.length) return terminalFailure(403)
      return exchangeHost(c, request)
    })
  function runnerAccessForHost() {
    return createMiddleware<TerminalEnv>(async (c, next) => {
      const { runner } = c.get("enrolled")
      if (!await deps.policy(runner.organizationId)) return terminalFailure(403)
      c.set("computerRunner", runner)
      await next()
    })
  }
  routes.post(`${path}/machine`, describeTerminalRoute, primaryReadsMiddleware, machineAuth("host"), machineAccess,
    limitBody, validateTerminalJson(terminalHostSchema), c => exchangeHost(c, c.req.valid("json"), c.get("machine")))

  routes.post(`${path}/client`, describeTerminalRoute, ...memberAuth, limitBody, validateTerminalJson(terminalClientSchema),
    (c) => relayResponse(async () => {
      const actor = c.get("terminalActor")
      const request = c.req.valid("json")
      const [device] = await deps.ownedDevices(actor, [request.computerId])
      if (!device) return terminalFailure(403)
      const response = await deps.store.update(relayKey(actor, device.id), (state) => clientExchange(state, request, Date.now()))
      if (request.action === "open" || request.action === "close") await deps.activity(actor, device.id, request.action)
      return c.json(response)
    }),
  )

  app.route("/", routes)
}
