import type { RecordPermissionRecordKind } from "@openwork-ee/den-db/schema"
import { agentRecordKind } from "../personal-agents/record-permissions.js"
import type { RecordKindEntry } from "./types.js"

const RECORD_KINDS: readonly RecordKindEntry[] = [agentRecordKind]

export function recordKindEntry(kind: string): RecordKindEntry | undefined {
  return RECORD_KINDS.find((entry) => entry.kind === kind)
}

export function recordKindEntryForStorage(recordKind: RecordPermissionRecordKind): RecordKindEntry | undefined {
  return RECORD_KINDS.find((entry) => entry.whole === recordKind || Object.values(entry.parts).includes(recordKind))
}

export function storageRecordKind(entry: RecordKindEntry, part: string | undefined): RecordPermissionRecordKind | undefined {
  if (part === undefined) return entry.whole
  return Object.hasOwn(entry.parts, part) ? entry.parts[part] : undefined
}

export function wirePart(entry: RecordKindEntry, recordKind: RecordPermissionRecordKind): string | null {
  if (recordKind === entry.whole) return null
  return Object.entries(entry.parts).find(([, kind]) => kind === recordKind)?.[0] ?? null
}
