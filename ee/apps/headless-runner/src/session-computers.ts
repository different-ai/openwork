import type { Computers } from "@openwork-ee/headless-computer"
import { connectionError, rememberDifferentlyProject, sessionSandboxScope, type SandboxLinks } from "./sandbox-links.js"
import type { Store } from "./store.js"
import type { SessionComputer } from "./types.js"

type ComputerDefaults = Required<Pick<SessionComputer, "prompt" | "tools" | "toolNames" | "image" | "desktopTools">>
type RoutedComputer = ComputerDefaults & Pick<Computers,
  "has" | "known" | "prewarm" | "release" | "delete" | "pauseIdle" | "run" | "pickUp" | "previewSavedFile"
  | "desktopRun" | "desktopViewer" | "desktopAction" | "browserDemonstration"
>
export type DifferentlyTarget = { computer: RoutedComputer; backend: string; verifyProject(): Promise<void>; verifyTemplate(): Promise<void> }

export function routeSessionComputers(input: {
  store: Pick<Store, "getSession" | "workbotComputerBinding" | "bindWorkbotComputer">
  legacy?: RoutedComputer
  pilot?: DifferentlyTarget & { organizationId: string; enabled(): Promise<boolean> }
  links?: SandboxLinks
  defaults?: ComputerDefaults
}): SessionComputer & { pauseIdle(sessionId: string): Promise<void> } {
  const { store, legacy, links } = input
  const configured = input.pilot
  const pilot = configured && { ...configured, verifyProject: rememberDifferentlyProject(() => configured.verifyProject()) }
  const defaults = legacy ?? pilot?.computer ?? input.defaults
  if (!defaults) throw new Error("No computer provider configured")
  const selections = new Map<string, Promise<RoutedComputer | undefined>>()
  function matchingPilot({ organizationId, use }: ReturnType<typeof sessionSandboxScope>, binding?: string) {
    return pilot && use === "workbot_computer"
      && (pilot.organizationId === organizationId || (organizationId === undefined && binding === pilot.backend)) ? pilot : undefined
  }
  async function existing(id: string) {
    const binding = store.workbotComputerBinding(id)
    if (!binding || binding === "legacy") return legacy
    const scope = sessionSandboxScope(store.getSession(id))
    const { organizationId, use } = scope
    const target = matchingPilot(scope, binding) ?? (organizationId ? (await links?.resolve(organizationId, use, { bound: true }))?.target : undefined)
    if (!target || target.backend !== binding) throw connectionError()
    await target.verifyProject()
    return target.computer
  }
  async function choose(id: string) {
    const session = store.getSession(id)
    if (!session) return undefined
    if (store.workbotComputerBinding(id)) return existing(id)
    const scope = sessionSandboxScope(session)
    const { organizationId, use } = scope
    const configuredPilot = matchingPilot(scope)
    const resolved = configuredPilot || !organizationId ? undefined : await links?.resolve(organizationId, use)
    const target = configuredPilot ?? resolved?.target
    if (!target) {
      if (legacy && pilot && use === "agent_computer" && (organizationId ?? session.differentlyOrganizationId) === pilot.organizationId) {
        store.bindWorkbotComputer(id, "legacy")
        return existing(id)
      }
      return legacy
    }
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
    const scope = sessionSandboxScope(store.getSession(id))
    const { organizationId, use } = scope
    const target = matchingPilot(scope, binding) ?? (organizationId ? links?.lastKnown(organizationId, use)?.target : undefined)
    return target?.backend === binding ? target.computer : undefined
  }
  return {
    prompt: defaults.prompt, tools: defaults.tools, toolNames: defaults.toolNames, image: defaults.image,
    desktopTools: pilot?.computer.desktopTools ?? defaults.desktopTools,
    available: id => {
      const binding = store.workbotComputerBinding(id)
      if (binding === "legacy") return Boolean(legacy)
      if (!binding && legacy) return true
      const scope = sessionSandboxScope(store.getSession(id))
      const { organizationId, use } = scope
      const configuredPilot = matchingPilot(scope, binding ?? undefined)
      if (configuredPilot) return !binding || binding === configuredPilot.backend
      if (!organizationId || !links || (binding && !binding.startsWith("differently:"))) return false
      const known = links.lastKnown(organizationId, use)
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
