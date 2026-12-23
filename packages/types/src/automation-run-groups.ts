export type AutomationRunGroupInput = {
  runId: string
  automationId: string
  at: number
  settled: boolean
}

export type AutomationRunGroup<Item extends AutomationRunGroupInput> = {
  key: string
  automationId: string
  latest: Item
  earlier: Item[]
}

function compareRunIds(a: AutomationRunGroupInput, b: AutomationRunGroupInput): number {
  return a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0
}

export function groupAutomationRunsByDay<Item extends AutomationRunGroupInput>(
  items: readonly Item[],
  timeZone?: string,
): AutomationRunGroup<Item>[] {
  const dateOptions: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit" }
  let localDate: Intl.DateTimeFormat
  try {
    localDate = new Intl.DateTimeFormat("en-US", { ...dateOptions, timeZone })
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    localDate = new Intl.DateTimeFormat("en-US", dateOptions)
  }

  const uniqueRuns = new Map<string, Item>()
  for (const item of items) {
    const existing = uniqueRuns.get(item.runId)
    if (!existing || (existing.settled && !item.settled)) uniqueRuns.set(item.runId, item)
  }

  const groups = new Map<string, AutomationRunGroup<Item>>()
  const newestFirst = [...uniqueRuns.values()].sort((a, b) => b.at - a.at || compareRunIds(a, b))
  for (const item of newestFirst) {
    const key = item.settled
      ? `day:${item.automationId}:${localDate.format(item.at)}`
      : `run:${item.runId}`
    const group = groups.get(key)
    if (group) {
      group.earlier.push(item)
    } else {
      groups.set(key, { key, automationId: item.automationId, latest: item, earlier: [] })
    }
  }

  return [...groups.values()].sort((a, b) => a.latest.at - b.latest.at || compareRunIds(a.latest, b.latest))
}
