import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { streamSSE } from "hono/streaming"
import {
  REMOTE_SESSION_ACCESS_RUNNER_CAPABILITY,
  REMOTE_SESSION_CONTROL_RUNNER_CAPABILITY,
  REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY,
  REMOTE_SESSION_ONLY_RUNNER_CAPABILITY,
  REMOTE_SESSION_RECOVERY_RUNNER_CAPABILITY,
  automationDesktopRunnerRegistrationSchema,
  automationRunnerNotificationSchema,
  automationRunnerTokenResponseSchema,
  automationRunnerWorkResponseSchema,
  desktopRunnerInventoryResponseSchema,
  desktopRunnerInventorySchema,
  remoteSessionCommandClaimResponseSchema,
  remoteSessionCommandCompleteRequestSchema,
  remoteSessionCommandCompleteResponseSchema,
  remoteSessionCommandSessionReportResponseSchema,
  remoteSessionCommandSessionReportSchema,
  remoteSessionRequestClaimResponseSchema,
  remoteSessionRequestCompleteRequestSchema,
  remoteSessionRequestCompleteResponseSchema,
  remoteSessionRequestPendingResponseSchema,
  runnerSessionReportResponseSchema,
  runnerSessionReportSchema,
} from "@openwork/types/automations"
import { COMPUTER_DISCONNECTED_ERROR } from "@openwork/types/den/remote-devices"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, textResponse } from "../../openapi.js"
import type { AutomationService } from "../../automations/service.js"
import { automationRunnerComputerIds } from "../../automations/repository.js"
import { automationOwnerUserId } from "../../automations/authority.js"
import { automationRunnerAudienceFromRequest, automationRunnerAuth, type AutomationRunnerIdentity } from "../../automations/runner-auth.js"
import { computerDisconnectedBody, dropDisconnectedRunner, findDisconnection, reconnectIfSignedInAgain, signInSessionOf, type SignInSession } from "../../computer-disconnect.js"
import { env } from "../../env.js"
import { organizationFeatureEnabled } from "../../features.js"
import {
  readRemoteSessionAccessPolicy,
  runnerAccessCapabilities,
  storedRunnerSessionReport,
  type RemoteSessionAccessPolicy,
} from "../../remote-sessions/access.js"
import { databaseRemoteSessionCommandStore, RemoteSessionAttachClaimRefusedError, type RemoteSessionCommand, type RemoteSessionCommandStore } from "../../remote-sessions/commands.js"
import { databaseRemoteSessionRequestStore, type RemoteSessionRequestStore } from "../../remote-sessions/requests.js"
import { createRunnerProtocol, runnerRoute, runnerErrorSchema, runnerConflictResponse } from "./protocol.js"
import { sessionRunnerService, type SessionRunnerService } from "./service.js"
import {
  RUNNER_KEEPALIVE_INTERVAL_MS,
  RUNNER_NOTIFICATION_POLL_MAX_MS,
  RUNNER_NOTIFICATION_POLL_MIN_MS,
  RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS,
  capRunnerNotificationPollDelayForKeepalive,
  nextRunnerNotificationPollDelay,
} from "../../automations/runner-notification-poll.js"
import { appLogger } from "../../observability/logger.js"
import { readOrganizationEnginePolicy } from "../engine-policy.js"
import { createSignalWaiter, hasRemoteSessionSignalPubSub, onAutomationRunnerNotification, onRemoteSessionWork } from "../../remote-sessions/work-signal.js"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"

const REMOTE_SESSION_PUSH_HEADER = "x-openwork-remote-session-push"
const REMOTE_SESSION_PUSH_ACTIVE_CHECK_MS = 2_000
const REMOTE_SESSION_PUSH_IDLE_CHECK_MS = 5_000
const REMOTE_SESSION_PUSH_REDIS_CHECK_MS = 60_000
const REMOTE_SESSION_PUSH_ACTIVE_WINDOW_MS = 5 * 60_000
const RUNNER_OWNER_STANDING_CHECK_MS = 30_000

const idParamsSchema = z.object({ id: z.string().min(1).max(160) })
const computerDisconnectedSchema = z.object({ error: z.literal(COMPUTER_DISCONNECTED_ERROR), message: z.string() })

async function refusesDisconnected(runner: { organizationId: string; ownerMemberId: string; runnerId: string }, session: SignInSession | null) {
  const disconnection = await findDisconnection(runner.organizationId, runner.ownerMemberId, runner.runnerId)
  return disconnection !== null && await reconnectIfSignedInAgain(disconnection, session) === "refused"
}

export function registerSessionRunnerRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>,
  options: {
    service?: SessionRunnerService
    automationService?: Pick<AutomationService, "discoverDesktopRunnerWork" | "runnerNotifications">
    commandStore?: RemoteSessionCommandStore
    requestStore?: RemoteSessionRequestStore
    readEnginePolicy?: typeof readOrganizationEnginePolicy
    readSessionAccess?: (identity: { organizationId: string; ownerMemberId: string }) => Promise<RemoteSessionAccessPolicy>
  } = {},
) {
  const service = options.service ?? sessionRunnerService
  const commandStore = options.commandStore ?? databaseRemoteSessionCommandStore
  const requestStore = options.requestStore ?? databaseRemoteSessionRequestStore
  const { authenticateRunner, attributeRunner } = createRunnerProtocol(service)
  const readSessionAccess = options.readSessionAccess
    ?? ((identity: { organizationId: string; ownerMemberId: string }) => readRemoteSessionAccessPolicy(identity.organizationId, { memberId: identity.ownerMemberId }))
  const sessionAccessFor = async (identity: { organizationId: string; ownerMemberId: string; capabilities: readonly string[] }) => {
    const runner = runnerAccessCapabilities(identity.capabilities)
    if (!runner.accessCapable && !runner.choiceCapable) return null
    return readSessionAccess(identity)
  }
  const attachesAllowed = (identity: Parameters<typeof sessionAccessFor>[0], policy: RemoteSessionAccessPolicy | null) =>
    policy !== null && runnerAccessCapabilities(identity.capabilities).accessCapable
  const takesAttaches = async (identity: Parameters<typeof sessionAccessFor>[0]) => attachesAllowed(identity, await sessionAccessFor(identity))
  const toldPolicy = (policy: RemoteSessionAccessPolicy) => ({ ceiling: policy.ceiling, optIn: policy.optIn })

  const describeTokenRoute = (input: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(input)
  const registerTokenRoute = (path: string, sessionOnly: boolean) => app.post(
    path,
    describeTokenRoute({
      tags: sessionOnly ? ["Internal"] : ["Automations"], "x-mcp": false,
      operationId: sessionOnly ? "mintSessionRunnerToken" : "mintAutomationRunnerToken",
      summary: sessionOnly ? "Connect this computer as an interactive session runner" : "Connect this desktop as an Automation runner",
      description: "Mints the existing time-limited runner-only credential. Session runners never execute scheduled Automations. A computer that was disconnected from the organization is refused with 403 computer_disconnected and nothing is registered, unless the request comes with a sign-in made after the disconnect, which connects it again.",
      responses: {
        200: jsonResponse("Runner credential minted.", automationRunnerTokenResponseSchema),
        403: jsonResponse("This computer was disconnected from the organization. Signing in on it again connects it.", computerDisconnectedSchema),
        409: jsonResponse("Runner identity conflict.", invalidRequestSchema),
      },
    }),
    orgMemberRoute(),
    jsonValidator(automationDesktopRunnerRegistrationSchema),
    async (c) => {
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const scope = { organizationId: context.organization.id, ownerMemberId: context.currentMember.id }
      const body = c.req.valid("json")
      const registration = sessionOnly
        ? automationDesktopRunnerRegistrationSchema.parse({ ...body, capabilities: [...new Set([...body.capabilities, REMOTE_SESSION_ONLY_RUNNER_CAPABILITY])] })
        : body
      const session = signInSessionOf(c)
      const runner = { ...scope, runnerId: registration.runnerId }
      if (await refusesDisconnected(runner, session)) return c.json(computerDisconnectedBody, 403)
      try {
        await service.registerDesktopRunner(scope, registration, session?.id ?? null)
      } catch (error) {
        if (error instanceof Error && error.message === "automation_runner_identity_conflict") {
          return c.json({ error: error.message, message: "This desktop runner identity is already registered to a different organization member." }, 409)
        }
        throw error
      }
      if (await refusesDisconnected(runner, session)) {
        await dropDisconnectedRunner(runner)
        return c.json(computerDisconnectedBody, 403)
      }
      return c.json(automationRunnerAuth.issue(
        { ...scope, runnerId: registration.runnerId, capabilities: registration.capabilities },
        automationRunnerAudienceFromRequest(c.req.raw, { trustedOrigins: env.publicProxyTrustedOrigins }),
      ))
    },
  )
  registerTokenRoute("/v1/session-runners/token", true)
  registerTokenRoute("/v1/automation-runners/token", false)

  const pendingRequestItems = async (identity: {
    organizationId: string
    ownerMemberId: string
    runnerId: string
    capabilities: readonly string[]
  }): Promise<Array<{ kind: "remote_session_request"; requestId: string }>> => {
    if (!identity.capabilities.includes(REMOTE_SESSION_CONTROL_RUNNER_CAPABILITY)) return []
    const input = { organizationId: identity.organizationId, ownerMemberId: identity.ownerMemberId,
      runnerId: identity.runnerId, now: Date.now(), limit: 5 }
    const recoverable = identity.capabilities.includes(REMOTE_SESSION_RECOVERY_RUNNER_CAPABILITY)
      ? await requestStore.listRecoverableForRunner(input) : []
    const pending = recoverable.length < 5
      ? await requestStore.listPendingForRunner({ ...input, limit: 5 - recoverable.length }) : []
    return [...recoverable, ...pending].map((request) => ({ kind: "remote_session_request", requestId: request.id }))
  }

  app.get(
    "/v1/automation-runners/events",
    runnerRoute({
      summary: "Stream Automation runner notifications",
      description: "Server-sent events stream that tells a desktop runner when work or cancellations are available. Send Last-Event-ID to resume from a cursor. A desktop runner that sends X-OpenWork-Remote-Session-Push: 1 also hears remote_session_work_available when a remote-session task is queued for it,.",
      responses: {
        200: textResponse("Server-sent event stream (text/event-stream)."),
      },
    }),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      const requestedCursor = Number(c.req.header("Last-Event-ID") ?? "0")
      let cursor = Number.isSafeInteger(requestedCursor) && requestedCursor >= 0 ? requestedCursor : 0
      const wantsPush = c.req.header(REMOTE_SESSION_PUSH_HEADER) === "1"
        && identity.capabilities.includes(REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY)
      let announceAttach = wantsPush && await takesAttaches(identity)
      return streamSSE(c, async (stream) => {
        let lastKeepaliveAt = 0
        let lastOwnerCheckAt = Date.now()
        let notificationPollDelayMs = RUNNER_NOTIFICATION_POLL_MIN_MS
        let lastNotificationCheckAt = 0
        let lastPushCheckAt = 0
        let lastRemoteActivityAt = 0
        let announced = new Set<string>()
        const wantsNotifications = Boolean(options.automationService) && !identity.capabilities.includes(REMOTE_SESSION_ONLY_RUNNER_CAPABILITY)
        let woken = false
        let notificationWoken = wantsNotifications
        let wake: (() => void) | null = null
        const normalizedOrgId = normalizeDenTypeId("organization", identity.organizationId)
        const normalizedOwnerMemberId = normalizeDenTypeId("member", identity.ownerMemberId)
        const unsubscribeWork = wantsPush
          ? onRemoteSessionWork(normalizedOrgId, normalizedOwnerMemberId, () => { woken = true; wake?.() })
          : () => undefined
        const unsubscribeNotifications = wantsNotifications
          ? onAutomationRunnerNotification(normalizedOrgId, normalizedOwnerMemberId, () => { notificationWoken = true; wake?.() })
          : () => undefined
        try {
          while (!stream.aborted) {
            if (Date.now() >= identity.expiresAt) break
            const pubSubReady = hasRemoteSessionSignalPubSub()
            if (Date.now() - lastOwnerCheckAt >= RUNNER_OWNER_STANDING_CHECK_MS) {
              if (await service.runnerStanding(identity) !== "active") break
              announceAttach = wantsPush && await takesAttaches(identity)
              lastOwnerCheckAt = Date.now()
            }
            const notificationMaxMs = pubSubReady ? RUNNER_NOTIFICATION_POLL_REDIS_MAX_MS : RUNNER_NOTIFICATION_POLL_MAX_MS
            let notifications: Awaited<ReturnType<NonNullable<typeof options.automationService>["runnerNotifications"]>> = []
            if (wantsNotifications && options.automationService && (notificationWoken || Date.now() - lastNotificationCheckAt >= notificationPollDelayMs)) {
              notificationWoken = false
              lastNotificationCheckAt = Date.now()
              notifications = await options.automationService.runnerNotifications(identity, cursor)
              notificationPollDelayMs = nextRunnerNotificationPollDelay(notificationPollDelayMs, notifications.length > 0, notificationMaxMs)
            }
            for (const notification of notifications) {
              cursor = notification.id
              const payload = automationRunnerNotificationSchema.parse({
                type: notification.event_type === "work_available" ? "automation_work_available" : "automation_cancellation_available",
                cursor: String(notification.id),
              })
              await stream.writeSSE({ id: payload.cursor, event: payload.type, data: JSON.stringify(payload) })
            }
            let pushed = false
            const pushCheckMs = pubSubReady
              ? REMOTE_SESSION_PUSH_REDIS_CHECK_MS
              : Date.now() - lastRemoteActivityAt < REMOTE_SESSION_PUSH_ACTIVE_WINDOW_MS
                ? REMOTE_SESSION_PUSH_ACTIVE_CHECK_MS
                : REMOTE_SESSION_PUSH_IDLE_CHECK_MS
            if (wantsPush && (woken || Date.now() - lastPushCheckAt >= pushCheckMs)) {
              const now = Date.now()
              woken = false
              lastPushCheckAt = now
              const [pendingCommands, pendingRequests] = await Promise.all([
                commandStore.listPendingForRunner({
                  organizationId: identity.organizationId, ownerMemberId: identity.ownerMemberId,
                  computerIds: automationRunnerComputerIds(identity), now, limit: 5,
                  ...(announceAttach ? { kinds: ["create", "attach"] as const } : {}),
                }),
                pendingRequestItems(identity),
              ])
              const currentIds = [
                ...pendingCommands.map((command) => `cmd:${command.id}`),
                ...pendingRequests.map((request) => `req:${request.requestId}`),
              ]
              if (currentIds.length > 0) lastRemoteActivityAt = now
              const hasFresh = currentIds.some((id) => !announced.has(id))
              announced = new Set(currentIds)
              if (hasFresh) {
                const payload = automationRunnerNotificationSchema.parse({ type: "remote_session_work_available", cursor: String(cursor || 0) })
                await stream.writeSSE({ event: payload.type, data: JSON.stringify(payload) })
                pushed = true
              }
            }
            if (notifications.length === 0 && !pushed && Date.now() - lastKeepaliveAt >= RUNNER_KEEPALIVE_INTERVAL_MS) {
              await stream.writeSSE({ event: "keepalive", data: "{}" })
              lastKeepaliveAt = Date.now()
            }
            const nowAfterWork = Date.now()
            const nextNotificationMs = wantsNotifications
              ? Math.max(0, notificationPollDelayMs - (nowAfterWork - lastNotificationCheckAt))
              : RUNNER_KEEPALIVE_INTERVAL_MS
            let delayMs = capRunnerNotificationPollDelayForKeepalive(nextNotificationMs, nowAfterWork - lastKeepaliveAt)
            if (wantsPush) {
              const nextPushMs = pubSubReady
                ? REMOTE_SESSION_PUSH_REDIS_CHECK_MS
                : nowAfterWork - lastRemoteActivityAt < REMOTE_SESSION_PUSH_ACTIVE_WINDOW_MS
                  ? REMOTE_SESSION_PUSH_ACTIVE_CHECK_MS
                  : REMOTE_SESSION_PUSH_IDLE_CHECK_MS
              delayMs = Math.min(delayMs, Math.max(0, nextPushMs - (nowAfterWork - lastPushCheckAt)))
            }
            if ((wantsPush && woken) || (wantsNotifications && notificationWoken)) continue
            await Promise.race([stream.sleep(delayMs), new Promise<void>((resolve) => { wake = resolve })])
            wake = null
          }
        } finally {
          unsubscribeWork()
          unsubscribeNotifications()
        }
      })
    },
  )

  const heldWorkCalls = new Map<string, number>()
  async function listWithWorkWait<T extends { items: unknown[] }>(
    identity: AutomationRunnerIdentity, waitMs: number, signal: AbortSignal, list: () => Promise<T>, onWait: () => void,
  ): Promise<T> {
    const userId = await automationOwnerUserId(identity)
    if (!userId || !await organizationFeatureEnabled(identity.organizationId, "remoteSessionLiveSync", { userId })) return list()
    const org = normalizeDenTypeId("organization", identity.organizationId)
    const owner = normalizeDenTypeId("member", identity.ownerMemberId)
    const key = `${org}\0${owner}\0${identity.runnerId}`
    const held = heldWorkCalls.get(key) ?? 0
    if (held >= 2) return list()

    let signalled = false
    const waiter = createSignalWaiter((wake) => onRemoteSessionWork(org, owner, () => { signalled = true; wake() }))
    heldWorkCalls.set(key, held + 1)
    try {
      onWait()
      const deadline = Date.now() + waitMs
      let work = await list()
      while (work.items.length === 0 && !signal.aborted) {
        const fallback = !hasRemoteSessionSignalPubSub()
        await waiter.wait(Math.min(3_000, deadline - Date.now()), signal)
        if (signal.aborted) break
        const done = signalled || Date.now() >= deadline
        if (done || fallback || !hasRemoteSessionSignalPubSub()) work = await list()
        if (done) break
      }
      return work
    } finally {
      waiter.dispose()
      const remaining = (heldWorkCalls.get(key) ?? 1) - 1
      if (remaining > 0) heldWorkCalls.set(key, remaining)
      else heldWorkCalls.delete(key)
    }
  }

  const registerWorkRoute = (path: string, includeAutomations: boolean) => app.get(
    path,
    runnerRoute({
      summary: "Discover Automation runner work",
      description: "Returns the runs and remote-session commands currently assignable to this runner. Runners with remote_session_access_v1 or remote_session_choice_v1 also get sessionAccess, the organization's ceiling and whether a computer whose owner has not chosen takes nothing (optIn), for registered runners that support session access or the owner's choice. Only runners with remote_session_access_v1 get attach commands; the organization ceiling and computer owner's choice still constrain access.",
      responses: { 200: jsonResponse("Available work items.", automationRunnerWorkResponseSchema) },
    }),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      try {
        await service.touchDesktopRunner(identity)
      } catch (error) {
        appLogger.warn("session runner presence update failed", { error, organization_id: identity.organizationId, owner_member_id: identity.ownerMemberId })
      }
      const list = async () => {
        const automationItems = includeAutomations && options.automationService
          && !identity.capabilities.includes(REMOTE_SESSION_ONLY_RUNNER_CAPABILITY)
          ? await options.automationService.discoverDesktopRunnerWork(identity) : []
        const requestItems = await pendingRequestItems(identity)
        const items: Array<
          | (typeof automationItems)[number]
          | { kind: "remote_session_create"; commandId: string }
          | { kind: "remote_session_request"; requestId: string }
          | { kind: "remote_session_attach"; commandId: string }
        > = [...requestItems, ...automationItems]
        const sessionAccess = await sessionAccessFor(identity)
        if (identity.capabilities.includes(REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY)) {
          const input = { organizationId: identity.organizationId, ownerMemberId: identity.ownerMemberId,
            runnerId: identity.runnerId, now: Date.now(), limit: 5 }
          const recovers = identity.capabilities.includes(REMOTE_SESSION_RECOVERY_RUNNER_CAPABILITY)
          const recoverable = recovers ? await commandStore.listRecoverableForRunner(input) : []
          const pending = recoverable.length < 5
            ? await commandStore.listPendingForRunner({ ...input, computerIds: automationRunnerComputerIds(identity), limit: 5 - recoverable.length }) : []
          for (const command of [...recoverable, ...pending]) {
            items.push({ kind: "remote_session_create", commandId: command.id })
          }
          if (attachesAllowed(identity, sessionAccess)) {
            const attach = { ...input, kinds: ["attach"] as const }
            const recoverableAttaches = recovers ? await commandStore.listRecoverableForRunner(attach) : []
            const pendingAttaches = recoverableAttaches.length < 5
              ? await commandStore.listPendingForRunner({ ...attach, computerIds: automationRunnerComputerIds(identity), limit: 5 - recoverableAttaches.length }) : []
            for (const command of [...recoverableAttaches, ...pendingAttaches]) {
              items.push({ kind: "remote_session_attach", commandId: command.id })
            }
          }
        }
        return { items, sessionAccess }
      }
      const rawWait = !includeAutomations && c.req.query("waitMs")
      const waitMs = rawWait && /^\d+$/.test(rawWait) ? Math.min(20_000, Number(rawWait)) : 0
      const { items, sessionAccess } = waitMs > 0
        ? await listWithWorkWait(identity, waitMs, c.req.raw.signal, list, () => c.header("X-OpenWork-Work-Wait", "1"))
        : await list()
      const enginePolicy = await (options.readEnginePolicy ?? readOrganizationEnginePolicy)(identity.organizationId, identity.ownerMemberId)
      c.header("Cache-Control", "no-store")
      return c.json(automationRunnerWorkResponseSchema.parse({
        items,
        enginePolicy,
        ...(sessionAccess ? { sessionAccess: toldPolicy(sessionAccess) } : {}),
      }))
    },
  )
  registerWorkRoute("/v1/session-runners/work", false)
  registerWorkRoute("/v1/automation-runner/work", true)

  const registerInventoryRoute = (path: string) => app.put(
    path,
    runnerRoute({
      summary: "Report this desktop's computer, workspaces and models",
      description: "Replaces the runner's latest inventory. Remote-session callers read it through remote-session:targets "
        + "to choose a computer, workspace and model. Desktops send it when they connect and when it changes.",
      responses: {
        200: jsonResponse("The inventory was stored.", desktopRunnerInventoryResponseSchema),
        404: jsonResponse("The runner is not registered; register it again first.", runnerErrorSchema),
      },
    }),
    jsonValidator(desktopRunnerInventorySchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      const stored = await service.saveDesktopRunnerInventory(identity, c.req.valid("json"))
      if (!stored) return c.json({ error: "runner_not_registered" }, 404)
      const enginePolicy = await (options.readEnginePolicy ?? readOrganizationEnginePolicy)(identity.organizationId, identity.ownerMemberId)
      c.header("Cache-Control", "no-store")
      return c.json(desktopRunnerInventoryResponseSchema.parse({ ok: true, updatedAt: Date.now(), enginePolicy }))
    },
  )
  registerInventoryRoute("/v1/session-runners/inventory")
  registerInventoryRoute("/v1/automation-runner/inventory")

  app.put(
    "/v1/session-runners/sessions",
    runnerRoute({
      summary: "Report this computer's session access and sessions",
      description: "Replaces what Den knows about the runner's sessions: the access in force on the computer (off, created or all), whether its owner chose it "
        + "(chosen, from runners with remote_session_choice_v1) and, while access is all, the sessions it has. Only the computer's owner ever sees them. "
        + "Den never keeps more than the organization's ceiling allows: under a ceiling of created it keeps created at most, under off it keeps off, "
        + "and no sessions either way, whatever was sent. From a runner whose owner can choose, Den keeps the access only when chosen is true; until "
        + "then the organization's default applies. From a runner whose owner cannot, Den keeps created at most while remoteTasksOptIn is on, when "
        + "that computer takes nothing whatever it reports. A report kept as anything but all also detaches the attach commands this runner delivered. "
        + "The response carries the current ceiling and opt-in. Requires a registered runner for this "
        + "member with a supported session access or owner-choice capability.",
      responses: {
        200: jsonResponse("The report was stored.", runnerSessionReportResponseSchema),
        403: jsonResponse("The runner registered neither remote_session_access_v1 nor remote_session_choice_v1.", runnerErrorSchema),
        404: jsonResponse("The runner is not registered.", runnerErrorSchema),
      },
    }),
    jsonValidator(runnerSessionReportSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      const runner = runnerAccessCapabilities(identity.capabilities)
      if (!runner.accessCapable && !runner.choiceCapable) return c.json({ error: "runner_capability_missing" }, 403)
      const sessionAccess = await sessionAccessFor(identity)
      if (!sessionAccess) return c.json({ error: "feature_disabled" }, 404)
      const report = storedRunnerSessionReport(runner, c.req.valid("json"), sessionAccess)
      const stored = await service.saveDesktopRunnerSessions(identity, report)
      if (report.access !== "all") {
        await commandStore.detach({
          organizationId: identity.organizationId,
          runner: { ownerMemberId: identity.ownerMemberId, runnerId: identity.runnerId },
          now: Date.now(),
        })
      }
      if (!stored) return c.json({ error: "runner_not_registered" }, 404)
      c.header("Cache-Control", "no-store")
      return c.json(runnerSessionReportResponseSchema.parse({ ok: true, updatedAt: Date.now(), sessionAccess: toldPolicy(sessionAccess) }))
    },
  )

  app.post(
    "/v1/remote-session-commands/:id/claim",
    runnerRoute({
      summary: "Claim a remote-session command",
      responses: {
        200: jsonResponse("The claimed command assignment.", remoteSessionCommandClaimResponseSchema),
        403: jsonResponse("The runner did not register the remote-session capability, or the access capability an attach needs.", runnerErrorSchema),
        404: jsonResponse("The command is an attach and sessions on members' computers are off for this organization.", runnerErrorSchema),
        409: runnerConflictResponse,
      },
    }),
    paramValidator(idParamsSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      if (!identity.capabilities.includes(REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY)) {
        return c.json({ error: "runner_capability_missing" }, 403)
      }
      const claim = {
        commandId: c.req.valid("param").id,
        organizationId: identity.organizationId,
        ownerMemberId: identity.ownerMemberId,
        runnerId: identity.runnerId,
        computerIds: automationRunnerComputerIds(identity),
        now: Date.now(),
        recoverClaimed: identity.capabilities.includes(REMOTE_SESSION_RECOVERY_RUNNER_CAPABILITY),
      }
      let command: RemoteSessionCommand | null
      try {
        command = await commandStore.claim(claim)
      } catch (error) {
        if (!(error instanceof RemoteSessionAttachClaimRefusedError)) throw error
        if (!identity.capabilities.includes(REMOTE_SESSION_ACCESS_RUNNER_CAPABILITY)) {
          return c.json({ error: "runner_capability_missing" }, 403)
        }
        if (!await takesAttaches(identity)) return c.json({ error: "feature_disabled" }, 404)
        command = await commandStore.claim({ ...claim, claimAttach: true })
      }
      if (!command) return c.json({ error: "command_claim_conflict" }, 409)
      return c.json(remoteSessionCommandClaimResponseSchema.parse({
        assignment: command.kind === "attach"
          ? {
            commandId: command.id,
            kind: "remote_session_attach",
            title: command.title,
            prompt: null,
            model: null,
            expiresAt: command.expiresAt,
            workspaceId: command.targetWorkspaceId,
            sessionId: command.targetSessionId,
          }
          : {
            commandId: command.id,
            kind: "remote_session_create",
            title: command.title,
            prompt: command.prompt,
            model: command.model,
            expiresAt: command.expiresAt,
            ...(command.targetWorkspaceId ? { workspaceId: command.targetWorkspaceId } : {}),
          },
      }))
    },
  )

  app.post(
    "/v1/remote-session-commands/:id/complete",
    runnerRoute({
      summary: "Complete a remote-session command",
      responses: {
        200: jsonResponse("The completed command.", remoteSessionCommandCompleteResponseSchema),
        403: jsonResponse("The runner did not register the remote-session capability.", runnerErrorSchema),
        409: runnerConflictResponse,
      },
    }),
    paramValidator(idParamsSchema), jsonValidator(remoteSessionCommandCompleteRequestSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      if (!identity.capabilities.includes(REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY)) {
        return c.json({ error: "runner_capability_missing" }, 403)
      }
      const command = await commandStore.complete({
        commandId: c.req.valid("param").id,
        organizationId: identity.organizationId,
        ownerMemberId: identity.ownerMemberId,
        runnerId: identity.runnerId,
        now: Date.now(),
        ...c.req.valid("json"),
      })
      if (!command) return c.json({ error: "command_complete_conflict" }, 409)
      return c.json(remoteSessionCommandCompleteResponseSchema.parse({
        command: {
          id: command.id,
          status: command.status,
          sessionId: command.sessionId,
          workspaceId: command.workspaceId,
        },
      }))
    },
  )

  app.post(
    "/v1/remote-session-commands/:id/session",
    runnerRoute({
      summary: "Report a delivered remote session's progress",
      responses: {
        200: jsonResponse("The report was recorded.", remoteSessionCommandSessionReportResponseSchema),
        403: jsonResponse("The runner did not register the remote-session capability.", runnerErrorSchema),
        404: jsonResponse("The command does not exist for this runner's member.", runnerErrorSchema),
        409: jsonResponse("The command is retired, the observation is stale, or the update conflicts with its current state.", z.discriminatedUnion("error", [
          z.object({ error: z.literal("command_session_retired") }),
          z.object({ error: z.literal("command_session_stale"), lastObservedAt: z.number().int().nonnegative() }),
          z.object({ error: z.literal("command_session_conflict") }),
        ])),
      },
    }),
    paramValidator(idParamsSchema), jsonValidator(remoteSessionCommandSessionReportSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      if (!identity.capabilities.includes(REMOTE_SESSION_DESKTOP_RUNNER_CAPABILITY)) {
        return c.json({ error: "runner_capability_missing" }, 403)
      }
      const result = await commandStore.report({
        commandId: c.req.valid("param").id,
        organizationId: identity.organizationId,
        ownerMemberId: identity.ownerMemberId,
        runnerId: identity.runnerId,
        ...c.req.valid("json"),
      })
      if (result === "not_found") return c.json({ error: "command_not_found" }, 404)
      if (result === "conflict") return c.json({ error: "command_session_conflict" }, 409)
      if (result === "retired") return c.json({ error: "command_session_retired" }, 409)
      if (typeof result === "object") return c.json({ error: "command_session_stale", lastObservedAt: result.lastObservedAt }, 409)
      return c.json(remoteSessionCommandSessionReportResponseSchema.parse({ ok: true }))
    },
  )

  app.get(
    "/v1/remote-session-requests/pending",
    runnerRoute({
      summary: "List remote-session requests for this runner",
      description: "A read-only poll for read, send, and stop requests addressed to this runner. "
        + "Runners without the remote_session_control_v1 capability always get an empty list.",
      responses: { 200: jsonResponse("Pending requests.", remoteSessionRequestPendingResponseSchema) },
    }),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      return c.json(remoteSessionRequestPendingResponseSchema.parse({ items: await pendingRequestItems(identity) }))
    },
  )

  app.post(
    "/v1/remote-session-requests/:id/claim",
    runnerRoute({
      summary: "Claim a remote-session request",
      responses: {
        200: jsonResponse("The claimed request assignment.", remoteSessionRequestClaimResponseSchema),
        403: jsonResponse("The runner did not register the remote-session control capability.", runnerErrorSchema),
        409: jsonResponse("The request is not addressed to this runner, already claimed, or expired.", runnerErrorSchema),
      },
    }),
    paramValidator(idParamsSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      if (!identity.capabilities.includes(REMOTE_SESSION_CONTROL_RUNNER_CAPABILITY)) {
        return c.json({ error: "runner_capability_missing" }, 403)
      }
      const request = await requestStore.claim({
        requestId: c.req.valid("param").id,
        organizationId: identity.organizationId,
        ownerMemberId: identity.ownerMemberId,
        runnerId: identity.runnerId,
        now: Date.now(),
        recoverClaimed: identity.capabilities.includes(REMOTE_SESSION_RECOVERY_RUNNER_CAPABILITY),
      })
      if (!request) return c.json({ error: "request_claim_conflict" }, 409)
      return c.json(remoteSessionRequestClaimResponseSchema.parse({
        assignment: {
          requestId: request.id,
          kind: "remote_session_request",
          commandId: request.commandId,
          sessionId: request.sessionId,
          workspaceId: request.workspaceId,
          engine: request.engine,
          expiresAt: request.expiresAt,
          action: request.action,
          input: request.input,
        },
      }))
    },
  )

  app.post(
    "/v1/remote-session-requests/:id/complete",
    runnerRoute({
      summary: "Complete a remote-session request",
      responses: {
        200: jsonResponse("The completed request.", remoteSessionRequestCompleteResponseSchema),
        403: jsonResponse("The runner did not register the remote-session control capability.", runnerErrorSchema),
        409: jsonResponse("The request is not claimed by this runner, or the result answers another action.", runnerErrorSchema),
      },
    }),
    paramValidator(idParamsSchema), jsonValidator(remoteSessionRequestCompleteRequestSchema),
    async (c) => {
      const identity = await authenticateRunner(c)
      if (!identity) return c.json({ error: "runner_unauthorized" }, 401)
      const audited = await attributeRunner(c, identity)
      if (!audited.ok) return audited.response
      if (!identity.capabilities.includes(REMOTE_SESSION_CONTROL_RUNNER_CAPABILITY)) {
        return c.json({ error: "runner_capability_missing" }, 403)
      }
      const body = c.req.valid("json")
      const now = Date.now()
      const request = await requestStore.complete({
        requestId: c.req.valid("param").id,
        organizationId: identity.organizationId,
        ownerMemberId: identity.ownerMemberId,
        runnerId: identity.runnerId,
        now,
        ...body,
      })
      if (!request) return c.json({ error: "request_complete_conflict" }, 409)
      return c.json(remoteSessionRequestCompleteResponseSchema.parse({
        request: { id: request.id, status: request.status },
      }))
    },
  )

}
