import type { ClientApp, Decisions } from "./contract"
import type { Composition } from "./resolve"

export type Edit = { item: string; enabled: boolean } | { feature: string; enabled: boolean } | { target: string; owner: string | null } | { restore: true }

export function resolveExclusive<T extends { owner: string }>(active: readonly T[], requested?: string) {
  const chosen = requested ? active.find(item => item.owner === requested) : active.length === 1 ? active[0] : undefined
  return { chosen, conflict: active.length > 1 && !chosen && requested !== "openwork" }
}

export function defaultsFor(app: ClientApp): Decisions {
  return { disabled: [...(app.defaults?.disabled ?? [])].sort(), choose: { ...app.defaults?.choose } }
}

export function propose(report: Composition["report"], current: Decisions, edit: Edit): Decisions {
  const disabled = new Set(current.disabled)
  const choose = { ...current.choose }
  if ("restore" in edit) return { disabled: report.features.map(feature => feature.id).sort(), choose: {} }
  if ("item" in edit) {
    if (!report.items.some(item => item.id === edit.item)) throw new Error("No such item in this app.")
    if (edit.enabled) disabled.delete(edit.item)
    else disabled.add(edit.item)
  } else if ("feature" in edit) {
    if (!report.features.some(item => item.id === edit.feature)) throw new Error("No such feature in this app.")
    if (edit.enabled) disabled.delete(edit.feature)
    else {
      disabled.add(edit.feature)
      for (const [target, owner] of Object.entries(choose)) if (owner === edit.feature) delete choose[target]
    }
  } else {
    const choice = report.choices.find(item => item.target === edit.target)
    if (!choice) throw new Error("There are no changes for this property.")
    if (edit.owner === null) delete choose[edit.target]
    else {
      if (edit.owner !== "openwork" && !choice.candidates.some(item => item.visible && item.owner === edit.owner)) {
        throw new Error("Choose an active source for this property.")
      }
      choose[edit.target] = edit.owner
    }
  }
  return { disabled: [...disabled].sort(), choose }
}

export function startOnce(action: NonNullable<Composition["microphone"]["action"]>, start: (maxSeconds?: number) => void, confirm: (message: string) => boolean) {
  let accepted = false, live = true
  let limit: number | undefined
  try {
    action({
      start(options) {
        if (!live || accepted) return
        if (options && (!Number.isInteger(options.maxSeconds) || options.maxSeconds < 1 || options.maxSeconds > 30)) {
          throw new Error("Choose a whole number of seconds between 1 and 30.")
        }
        accepted = true
        limit = options?.maxSeconds
      },
      confirm: message => live && confirm(message),
    })
  } finally { live = false }
  if (accepted) start(limit)
}
