import { COMPUTER_RECENT_ACTIVITY_MS, pickerComputerSchema, type PickerComputer } from "@openwork/types/computer-picker"

export type PickerComputerType =
  | "this_computer" | "mac" | "windows" | "linux" | "desktop"
  | "daytona" | "freestyle" | "mac_sandbox" | "workbot" | "cloud" | "local_sandbox"

export function pickerComputerType({ kind, provider, platform }: Pick<PickerComputer, "kind" | "provider" | "platform">): PickerComputerType {
  switch (kind) {
    case "this_computer": return "this_computer"
    case "local_sandbox": return "local_sandbox"
    case "desktop":
      switch (platform) {
        case "darwin": return "mac"
        case "win32": return "windows"
        case "linux": return "linux"
        case null: return "desktop"
      }
    case "cloud_sandbox":
      switch (provider) {
        case "daytona": return "daytona"
        case "freestyle": return "freestyle"
        case "mac_host": return "mac_sandbox"
        case "workbot": return "workbot"
        default: return "cloud"
      }
  }
}

function timestamp(value: string | null): number | null {
  if (value === null || !pickerComputerSchema.shape.lastActiveAt.safeParse(value).success) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function latestActivity(activeAt: number | null, interactedAt: number | null): number | null {
  if (activeAt === null) return interactedAt
  if (interactedAt === null) return activeAt
  return Math.max(activeAt, interactedAt)
}

export function pickerComputerActivityAt(computer: Pick<PickerComputer, "lastActiveAt" | "lastInteractedAt">): number | null {
  return latestActivity(timestamp(computer.lastActiveAt), timestamp(computer.lastInteractedAt))
}

function newestFirst(a: number | null, b: number | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return b - a
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function groupPickerComputers<T extends PickerComputer>(
  computers: readonly T[],
  now: number,
  cutoffMs = COMPUTER_RECENT_ACTIVITY_MS,
): { recent: T[]; inactive: T[] } {
  const rows = computers.map((computer) => ({
    computer,
    name: computer.name.toLowerCase(),
    activeAt: timestamp(computer.lastActiveAt),
    interactedAt: timestamp(computer.lastInteractedAt),
  }))
  rows.sort((a, b) => newestFirst(a.interactedAt, b.interactedAt)
    || newestFirst(a.activeAt, b.activeAt)
    || Number(b.computer.kind === "this_computer") - Number(a.computer.kind === "this_computer")
    || compareText(a.name, b.name)
    || compareText(a.computer.id, b.computer.id))

  const recent: T[] = []
  const inactive: T[] = []
  for (const { computer, activeAt, interactedAt } of rows) {
    const activityAt = latestActivity(activeAt, interactedAt)
    if (activityAt !== null && now - activityAt <= cutoffMs) recent.push(computer)
    else inactive.push(computer)
  }
  return { recent, inactive }
}

export type PickerComputerDifferentiator = {
  type: PickerComputerType
  host: string | null
  lastActiveAt: string | null
  idSuffix: string | null
}

function addToGroup<T>(groups: Map<string, T[]>, key: string, value: T) {
  const group = groups.get(key)
  if (group) group.push(value)
  else groups.set(key, [value])
}

export function pickerComputerIdSuffix(id: string, peers: readonly Pick<PickerComputer, "id">[]): string {
  for (let length = 4; length < id.length; length += 1) {
    const tail = id.slice(-length)
    if (!peers.some((peer) => peer.id !== id && peer.id.endsWith(tail))) return tail
  }
  return id
}

export function pickerComputerDifferentiators(computers: readonly PickerComputer[]): Map<string, PickerComputerDifferentiator> {
  const byName = new Map<string, PickerComputer[]>()
  for (const computer of computers) addToGroup(byName, computer.name.trim().toLowerCase(), computer)

  const result = new Map<string, PickerComputerDifferentiator>()
  for (const namesakes of byName.values()) {
    if (namesakes.length < 2) continue
    const byTypeAndHost = new Map<string, PickerComputer[]>()
    for (const computer of namesakes) {
      const type = pickerComputerType(computer)
      addToGroup(byTypeAndHost, JSON.stringify([type, computer.host?.trim().toLowerCase() ?? null]), computer)
    }

    for (const peers of byTypeAndHost.values()) {
      const shared = peers.length > 1
      const minutes = new Set(shared ? peers.map(({ lastActiveAt }) => {
        const ms = timestamp(lastActiveAt)
        return ms === null ? null : Math.floor(ms / 60_000)
      }) : [])
      const useLastActiveAt = shared && !minutes.has(null) && minutes.size === peers.length
      for (const computer of peers) {
        result.set(computer.id, {
          type: pickerComputerType(computer),
          host: computer.host,
          lastActiveAt: useLastActiveAt ? computer.lastActiveAt : null,
          idSuffix: shared && !useLastActiveAt ? pickerComputerIdSuffix(computer.id, peers) : null,
        })
      }
    }
  }
  return result
}
