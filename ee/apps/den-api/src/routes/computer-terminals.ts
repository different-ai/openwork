import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { readFeatures } from "@openwork-ee/den-db/organization-features"
import { AutomationRunnerTable, ComputerDisconnectionTable, RemoteDeviceTable } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { Hono, type Env, type MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { createMiddleware } from "hono/factory"
import { validator } from "hono/validator"
import { describeRoute } from "hono-openapi"
import type { ZodType } from "zod"
import { deviceDisconnectionJoin } from "../computer-disconnect.js"
import { runnerComputer } from "../computers/store.js"
import { terminalAllowed } from "../computers/terminal-policy.js"
import { clientExchange, hostExchange, isLive, RelayError } from "../computers/terminal-relay.js"
import { terminalClientSchema, terminalHostSchema } from "../computers/terminal-schema.js"
import { terminalStore } from "../computers/terminal-store.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { orgMemberRoute, type OrganizationContextVariables } from "../middleware/index.js"
import { primaryReadsMiddleware } from "../read-routing.js"
import { recordRemoteDeviceEvent } from "../remote-device-events.js"
import type { AuthContextVariables } from "../session.js"
import { authorizeComputerRunner, type ComputerRunnerEnv } from "./computer-runners/authorize.js"

const path = "/v1/computer-terminals"
const internalOperation = { hide: true, "x-mcp": false }
const describeTerminalRoute = describeRoute(internalOperation)
type Runner = ComputerRunnerEnv["Variables"]["computerRunner"]
type Actor = Pick<Runner, "organizationId" | "memberId" | "userId">
type DeviceId = DenTypeId<"remoteDevice">
type TerminalEnv = { Variables: AuthContextVariables & Partial<OrganizationContextVariables> & ComputerRunnerEnv["Variables"] & { terminalActor: Actor } }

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
  if (c.req.path !== path && c.req.path !== `${path}/host` && c.req.path !== `${path}/client`) return next()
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

async function ownedTerminalDevices(actor: Actor, computerId?: DeviceId) {
  const device = RemoteDeviceTable
  const runner = AutomationRunnerTable
  return db.$primary.select({ id: device.id, label: device.label, platform: device.platform }).from(device)
    .innerJoin(runner, and(
      eq(runner.id, device.externalId),
      eq(runner.organization_id, device.organizationId),
      eq(runner.owner_member_id, device.ownerMemberId),
    ))
    .leftJoin(ComputerDisconnectionTable, deviceDisconnectionJoin)
    .where(and(
      eq(device.organizationId, actor.organizationId), eq(device.ownerMemberId, actor.memberId),
      eq(device.kind, "desktop"), eq(device.provider, "openwork_desktop"),
      isNull(device.removedAt), isNull(ComputerDisconnectionTable.id),
      computerId === undefined ? undefined : eq(device.id, computerId),
    ))
}

function relayKey({ organizationId, memberId }: Actor, computerId: DeviceId) {
  return `${organizationId}:${memberId}:${computerId}`
}

type TerminalRouteDependencies = {
  authorizeRunner: MiddlewareHandler<ComputerRunnerEnv>
  resolveMember: ReturnType<typeof orgMemberRoute>
  flags: (actor: Actor) => Promise<{ computers: boolean; computerTerminals: boolean }>
  policy: typeof terminalAllowed
  ownedDevices: typeof ownedTerminalDevices
  runnerDevice: (runner: Runner, sync: boolean) => Promise<{ id: DeviceId } | null>
  activity: (actor: Actor, deviceId: DeviceId, action: "open" | "close" | "stop") => Promise<void>
  store: Pick<typeof terminalStore, "read" | "update">
}

const defaults: TerminalRouteDependencies = {
  authorizeRunner: authorizeComputerRunner(false),
  resolveMember: orgMemberRoute(),
  flags: ({ organizationId, userId }) => readFeatures(db.$primary, organizationId, env.features, { userId }),
  policy: terminalAllowed,
  ownedDevices: ownedTerminalDevices,
  runnerDevice: runnerComputer,
  activity: (actor, deviceId, action) => recordRemoteDeviceEvent(db.$primary, {
    organizationId: actor.organizationId, deviceId, actorId: actor.memberId, now: new Date(),
    actor: action === "stop" ? "device" : "member",
    type: action === "open" ? "viewer_opened" : "state_changed",
    message: { open: "Opened the native terminal viewer", close: "Requested to end the native terminal", stop: "Stopped sharing the native terminal" }[action],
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
  const runnerAccess = requireAccess((c) => c.get("computerRunner"))

  routes.get(path, describeTerminalRoute, ...memberAuth, (c) => relayResponse(async () => {
    const actor = c.get("terminalActor")
    const devices = await deps.ownedDevices(actor)
    const states = await Promise.all(devices.map(({ id }) => deps.store.read(relayKey(actor, id))))
    const now = Date.now()
    return c.json({ computers: devices.flatMap(({ id, label, platform }, index) =>
      isLive(states[index], now) ? [{ id, label, platform: platform ?? "unknown" }] : [],
    ) })
  }))

  routes.post(`${path}/host`, describeTerminalRoute, primaryReadsMiddleware, deps.authorizeRunner, runnerAccess,
    limitBody, validateTerminalJson(terminalHostSchema), (c) => relayResponse(async () => {
      const runner = c.get("computerRunner")
      const device = await deps.runnerDevice(runner, true)
      if (!device) return terminalFailure(403)
      const request = c.req.valid("json")
      const { response, stopped } = await deps.store.update(relayKey(runner, device.id), (state) => {
        const next = hostExchange(state, request, Date.now())
        return { state: next.state, response: { response: next.response, stopped: Boolean(state && request.stop) } }
      })
      if (stopped) await deps.activity(runner, device.id, "stop")
      return c.json({ computerId: device.id, ...response })
    }),
  )

  routes.post(`${path}/client`, describeTerminalRoute, ...memberAuth, limitBody, validateTerminalJson(terminalClientSchema),
    (c) => relayResponse(async () => {
      const actor = c.get("terminalActor")
      const request = c.req.valid("json")
      const [device] = await deps.ownedDevices(actor, request.computerId)
      if (!device) return terminalFailure(403)
      const response = await deps.store.update(relayKey(actor, device.id), (state) => clientExchange(state, request, Date.now()))
      if (request.action === "open" || request.action === "close") await deps.activity(actor, device.id, request.action)
      return c.json(response)
    }),
  )

  app.route("/", routes)
}
