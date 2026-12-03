import type { AgentConnectionToolsSnapshot } from "../cache.js"

export type ListedTool = AgentConnectionToolsSnapshot["tools"][number]

export const CONNECTION_TOOLS_FRESH_MS = 10 * 60_000

type SnapshotStore = {
  load(key: string): Promise<AgentConnectionToolsSnapshot | null>
  save(key: string, snapshot: AgentConnectionToolsSnapshot): Promise<void>
}

const refreshing = new Map<string, Promise<ListedTool[]>>()

export async function readConnectionToolsSnapshot(input: {
  key: string
  store: SnapshotStore
  list: () => Promise<ListedTool[]>
  now?: () => number
}): Promise<ListedTool[]> {
  const now = input.now ?? Date.now
  const refresh = () => {
    const pending = refreshing.get(input.key)
    if (pending) return pending
    const started = input.list().then(async (tools) => {
      await input.store.save(input.key, { savedAt: now(), tools })
      return tools
    }).finally(() => refreshing.delete(input.key))
    refreshing.set(input.key, started)
    return started
  }
  const stored = await input.store.load(input.key)
  if (!stored) return refresh()
  if (now() - stored.savedAt >= CONNECTION_TOOLS_FRESH_MS) void refresh().catch(() => {})
  return stored.tools
}
