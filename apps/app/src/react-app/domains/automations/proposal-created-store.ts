import { z } from "zod"

export type ProposalCreatedKey = { organizationId: string; sessionId: string; toolCallId: string }

const STORAGE_KEY = "openwork.react.automationProposalCreated.v1"
const MAX_ENTRIES = 200
const idSchema = z.string().refine(id => id.trim().length > 0)
const keySchema = z.tuple([idSchema, idSchema, idSchema])
const entrySchema = z.tuple([keySchema, idSchema])
const entriesSchema = z.array(entrySchema).max(MAX_ENTRIES)
type Entry = z.infer<typeof entrySchema>

let entries = new Map<string, Entry>()
const pending = new Set<string>()

function proposalKey({ organizationId, sessionId, toolCallId }: ProposalCreatedKey): Entry[0] {
  return [organizationId, sessionId, toolCallId]
}

function remember(target: Map<string, Entry>, key: string, entry: Entry) {
  target.delete(key)
  target.set(key, entry)
}

function trimEntries() {
  for (const key of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) break
    entries.delete(key)
    pending.delete(key)
  }
}

function parseEntries(raw: string | null): Entry[] {
  if (raw === null) return []
  try {
    const parsed = entriesSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

function refreshFromStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    const storage = window.localStorage
    const latest = new Map<string, Entry>()
    for (const entry of parseEntries(storage.getItem(STORAGE_KEY))) {
      remember(latest, JSON.stringify(entry[0]), entry)
    }
    for (const [key, entry] of entries) {
      if (pending.has(key)) remember(latest, key, entry)
    }
    entries = latest
    trimEntries()
    return storage
  } catch {
    return null
  }
}

export function readProposalCreated(key: ProposalCreatedKey): string | null {
  const tuple = keySchema.safeParse(proposalKey(key))
  if (!tuple.success) return null
  refreshFromStorage()
  return entries.get(JSON.stringify(tuple.data))?.[1] ?? null
}

export function writeProposalCreated(key: ProposalCreatedKey, automationId: string): void {
  const entry = entrySchema.safeParse([proposalKey(key), automationId])
  if (!entry.success) return
  const storage = refreshFromStorage()
  const serializedKey = JSON.stringify(entry.data[0])
  remember(entries, serializedKey, entry.data)
  pending.add(serializedKey)
  trimEntries()
  try {
    if (storage) {
      storage.setItem(STORAGE_KEY, JSON.stringify([...entries.values()]))
      pending.clear()
    }
  } catch {}
}
