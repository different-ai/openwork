import { createHash } from "node:crypto"
import { z } from "zod"
import type { Computers } from "@openwork-ee/headless-computer"
import type { DifferentlyComputerConfig } from "./config.js"
import type { Store } from "./store.js"
import type { SessionComputer } from "./types.js"

export class DifferentlyComputerError extends Error {
  constructor(readonly code: "differently_disabled" | "differently_connection" | "differently_workspace_pending" | "differently_workspace_failed" | "differently_workspace_create_unknown", message: string) {
    super(message)
  }
}

const connectionError = () => new DifferentlyComputerError("differently_connection", "Ask your OpenWork admin to verify the Differently project key, template and pool capabilities.")

const requiredCapabilities = ["exec", "files", "ports.expose"]
const flagResponse = z.object({ enabled: z.boolean(), portable: z.boolean().default(false) })
const callerResponse = z.object({ projectId: z.string(), operator: z.boolean().optional(), scopes: z.array(z.string()) })

export function differentlyPolicy(config: DifferentlyComputerConfig, send: typeof fetch = fetch) {
  const backend = "differently:" + createHash("sha256").update(JSON.stringify([config.organizationId, config.url, config.projectId])).digest("hex")
  async function readPolicy() {
    const url = new URL(`/v1/headless/workbot-differently/${encodeURIComponent(config.organizationId)}`, config.denApiUrl)
    const response = await send(url, {
      headers: { Authorization: `Bearer ${config.callbackToken}` },
      redirect: "error", signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return null
    const parsed = flagResponse.safeParse(await response.json())
    return parsed.success ? parsed.data : null
  }
  const enabled = async () => (await readPolicy())?.enabled === true
  const portable = async () => {
    const policy = await readPolicy()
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

type WorkbotComputer = Pick<Computers,
  "prompt" | "tools" | "toolNames" | "image" | "desktopTools" | "has" | "known" | "prewarm" | "release" | "delete"
  | "pauseIdle" | "run" | "pickUp" | "previewSavedFile" | "desktopRun" | "desktopViewer" | "desktopAction" | "browserDemonstration"
>

export function routeWorkbotComputers(input: {
  store: Pick<Store, "getSession" | "workbotComputerBinding" | "bindWorkbotComputer">
  legacy?: WorkbotComputer
  pilot?: { computer: WorkbotComputer; backend: string; organizationId: string; enabled(): Promise<boolean>; verifyProject(): Promise<void>; verifyTemplate(): Promise<void> }
}): SessionComputer & { pauseIdle(sessionId: string): Promise<void> } {
  const { store, legacy, pilot } = input
  const defaults = legacy ?? pilot?.computer
  if (!defaults) throw new Error("No Workbot computer provider configured")
  const selections = new Map<string, Promise<WorkbotComputer | undefined>>()
  let projectCheck: Promise<void> | undefined
  const verifyProject = () => {
    if (!pilot) throw connectionError()
    projectCheck ??= pilot.verifyProject().catch(() => {
      projectCheck = undefined
      throw connectionError()
    })
    return projectCheck
  }
  const chosen = (binding: string | null) => binding === pilot?.backend ? pilot?.computer : binding === "legacy" ? legacy : undefined
  async function existing(id: string) {
    const binding = store.workbotComputerBinding(id)
    if (!binding) return legacy
    const backend = chosen(binding)
    if (binding !== "legacy") {
      if (!backend) throw connectionError()
      await verifyProject()
    }
    return backend
  }
  async function choose(id: string) {
    const session = store.getSession(id)
    if (!session) return undefined
    if (store.workbotComputerBinding(id)) return existing(id)
    if (!pilot || session.profile === "agent_chat" || !session.owner?.startsWith("wb:")
      || session.differentlyOrganizationId !== pilot.organizationId || !await pilot.enabled().catch(() => false)) {
      if (legacy && pilot && session.differentlyOrganizationId === pilot.organizationId) store.bindWorkbotComputer(id, "legacy")
      return legacy
    }
    if (legacy && await legacy.has(id)) {
      store.bindWorkbotComputer(id, "legacy")
      return existing(id)
    }
    try {
      await verifyProject()
      await pilot.verifyTemplate()
    } catch {
      throw connectionError()
    }
    store.bindWorkbotComputer(id, pilot.backend)
    return existing(id)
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
    return binding ? chosen(binding) : legacy
  }
  return {
    prompt: defaults.prompt, tools: defaults.tools, toolNames: defaults.toolNames, image: defaults.image,
    desktopTools: pilot?.computer.desktopTools ?? defaults.desktopTools,
    available: id => {
      const binding = store.workbotComputerBinding(id)
      if (binding) return Boolean(chosen(binding))
      return Boolean(legacy || (pilot && store.getSession(id)?.differentlyOrganizationId === pilot.organizationId))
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
