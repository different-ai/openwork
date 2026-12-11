import { createHash } from "node:crypto"
import { z } from "zod"
import { workbotDifferentlyRunnerPolicySchema } from "@openwork/types/den/workbot-differently"
import type { Computers } from "@openwork-ee/headless-computer"
import type { DenCallbackConfig, DifferentlyComputerConfig } from "./config.js"
import type { DifferentlyConnections } from "./differently-connections.js"
import type { Store } from "./store.js"
import type { SessionComputer } from "./types.js"

export class DifferentlyComputerError extends Error {
  constructor(readonly code: "differently_disabled" | "differently_connection" | "differently_workspace_pending" | "differently_workspace_failed" | "differently_workspace_create_unknown", message: string) {
    super(message)
  }
}

const connectionError = () => new DifferentlyComputerError("differently_connection", "Ask your OpenWork admin to verify the Differently project key, template and pool capabilities.")

const requiredCapabilities = ["exec", "files", "ports.expose"]
export const differentlyFlagsSchema = workbotDifferentlyRunnerPolicySchema.pick({ enabled: true, portable: true }).extend({ portable: z.boolean().default(false) })
const callerResponse = z.object({ projectId: z.string(), operator: z.boolean().optional(), scopes: z.array(z.string()) })

export async function fetchDifferentlyPolicy(config: DenCallbackConfig, organizationId: string, send: typeof fetch) {
  const url = new URL(`/v1/headless/workbot-differently/${encodeURIComponent(organizationId)}`, config.denApiUrl)
  const response = await send(url, {
    headers: { Authorization: `Bearer ${config.callbackToken}` },
    redirect: "error", signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) return null
  const body: unknown = await response.json()
  return body
}

export function differentlyPolicy(
  config: DifferentlyComputerConfig,
  send: typeof fetch = fetch,
  readRollout = async () => {
    const parsed = differentlyFlagsSchema.safeParse(await fetchDifferentlyPolicy(config, config.organizationId, send))
    return parsed.success ? parsed.data : null
  },
) {
  const backend = "differently:" + createHash("sha256").update(JSON.stringify([config.organizationId, config.url, config.projectId])).digest("hex")
  const enabled = async () => (await readRollout())?.enabled === true
  const portable = async () => {
    const policy = await readRollout()
    return policy?.enabled === true && policy.portable
  }
  async function allowCreate() {
    if (!await enabled().catch(() => false)) {
      throw new DifferentlyComputerError("differently_disabled", "New Differently computers are turned off. Ask your OpenWork admin to check the pilot rollout.")
    }
  }
  async function verifyProject() {
    const response = await send(`${config.url}/v1/me`, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      redirect: "error", signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw connectionError()
    const caller = callerResponse.safeParse(await response.json())
    if (!caller.success || caller.data.operator || caller.data.projectId !== config.projectId
      || !["sandboxes:read", "sandboxes:write", "sandboxes:exec"].every(scope => caller.data.scopes.includes(scope))) {
      throw connectionError()
    }
  }
  return { backend, enabled, portable, allowCreate, verifyProject, requiredCapabilities }
}

type ComputerDefaults = Required<Pick<SessionComputer, "prompt" | "tools" | "toolNames" | "image" | "desktopTools">>
export type WorkbotComputer = ComputerDefaults & Pick<Computers,
  "has" | "known" | "prewarm" | "release" | "delete" | "pauseIdle" | "run" | "pickUp" | "previewSavedFile"
  | "desktopRun" | "desktopViewer" | "desktopAction" | "browserDemonstration"
>
export type DifferentlyTarget = { computer: WorkbotComputer; backend: string; verifyProject(): Promise<void>; verifyTemplate(): Promise<void> }

export function rememberDifferentlyProject(check: () => Promise<void>) {
  let pending: Promise<void> | undefined
  return () => {
    pending ??= check().catch(() => {
      pending = undefined
      throw connectionError()
    })
    return pending
  }
}

export function routeWorkbotComputers(input: {
  store: Pick<Store, "getSession" | "workbotComputerBinding" | "bindWorkbotComputer">
  legacy?: WorkbotComputer
  pilot?: DifferentlyTarget & { organizationId: string; enabled(): Promise<boolean> }
  connections?: DifferentlyConnections
  defaults?: ComputerDefaults
}): SessionComputer & { pauseIdle(sessionId: string): Promise<void> } {
  const { store, legacy, connections } = input
  const configured = input.pilot
  const pilot = configured && { ...configured, verifyProject: rememberDifferentlyProject(() => configured.verifyProject()) }
  const defaults = legacy ?? pilot?.computer ?? input.defaults
  if (!defaults) throw new Error("No Workbot computer provider configured")
  const selections = new Map<string, Promise<WorkbotComputer | undefined>>()
  function matchingPilot(organizationId: string | undefined, binding?: string) {
    return pilot && (pilot.organizationId === organizationId || (organizationId === undefined && binding === pilot.backend)) ? pilot : undefined
  }
  async function existing(id: string) {
    const binding = store.workbotComputerBinding(id)
    if (!binding || binding === "legacy") return legacy
    const organizationId = store.getSession(id)?.differentlyOrganizationId
    const target = matchingPilot(organizationId, binding) ?? (organizationId ? (await connections?.resolve(organizationId, { bound: true }))?.target : undefined)
    if (!target || target.backend !== binding) throw connectionError()
    await target.verifyProject()
    return target.computer
  }
  async function choose(id: string) {
    const session = store.getSession(id)
    if (!session) return undefined
    if (store.workbotComputerBinding(id)) return existing(id)
    const organizationId = session.differentlyOrganizationId
    const configuredPilot = matchingPilot(organizationId)
    if (session.profile === "agent_chat" || !session.owner?.startsWith("wb:")) {
      if (legacy && configuredPilot) store.bindWorkbotComputer(id, "legacy")
      return legacy
    }
    const resolved = configuredPilot || !organizationId ? undefined : await connections?.resolve(organizationId)
    const target = configuredPilot ?? resolved?.target
    if (!target) return legacy
    const enabled = configuredPilot ? await configuredPilot.enabled().catch(() => false) : resolved?.enabled
    if (!enabled || (legacy && await legacy.has(id))) {
      if (legacy) {
        store.bindWorkbotComputer(id, "legacy")
        return existing(id)
      }
      return undefined
    }
    try {
      await target.verifyProject()
      await target.verifyTemplate()
    } catch {
      throw connectionError()
    }
    return store.bindWorkbotComputer(id, target.backend) === target.backend ? target.computer : existing(id)
  }
  function select(id: string) {
    const pending = selections.get(id)
    if (pending) return pending
    const next = choose(id).finally(() => selections.delete(id))
    selections.set(id, next)
    return next
  }
  async function requireComputer(id: string) {
    const computer = await select(id)
    if (!computer) throw connectionError()
    return computer
  }
  function current(id: string) {
    const binding = store.workbotComputerBinding(id)
    if (!binding || binding === "legacy") return legacy
    const organizationId = store.getSession(id)?.differentlyOrganizationId
    const target = matchingPilot(organizationId, binding) ?? (organizationId ? connections?.lastKnown(organizationId)?.target : undefined)
    return target?.backend === binding ? target.computer : undefined
  }
  return {
    prompt: defaults.prompt, tools: defaults.tools, toolNames: defaults.toolNames, image: defaults.image,
    desktopTools: pilot?.computer.desktopTools ?? defaults.desktopTools,
    available: id => {
      const binding = store.workbotComputerBinding(id)
      if (binding === "legacy") return Boolean(legacy)
      if (!binding && legacy) return true
      const organizationId = store.getSession(id)?.differentlyOrganizationId
      const configuredPilot = matchingPilot(organizationId, binding ?? undefined)
      if (configuredPilot) return !binding || binding === configuredPilot.backend
      if (!organizationId || !connections || (binding && !binding.startsWith("differently:"))) return false
      const known = connections.lastKnown(organizationId)
      return known === undefined || (known !== null && (!binding || binding === known.target.backend))
    },
    known: id => current(id)?.known(id) ?? false,
    prewarm: id => { void select(id).then(computer => computer?.prewarm(id)).catch(() => undefined) },
    release: id => current(id)?.release(id),
    delete: async id => { await (await existing(id))?.delete(id) },
    pauseIdle: async id => { if (!store.workbotComputerBinding(id)?.startsWith("differently:")) await legacy?.pauseIdle(id) },
    run: async (id, name, args, key) => (await requireComputer(id)).run(id, name, args, key),
    pickUp: async (id, name, args, key) => await (await existing(id))?.pickUp(id, name, args, key) ?? null,
    previewSavedFile: async (id, fileId) => { await (await existing(id))?.previewSavedFile(id, fileId) },
    desktopRun: async (id, args, signal, policy) => (await requireComputer(id)).desktopRun(id, args, signal, policy),
    desktopViewer: async (id, args) => (await requireComputer(id)).desktopViewer(id, args),
    desktopAction: async (id, action) => (await requireComputer(id)).desktopAction(id, action),
    browserDemonstration: async (id, command) => (await requireComputer(id)).browserDemonstration(id, command),
  }
}
