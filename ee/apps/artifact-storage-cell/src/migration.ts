// The marker travels with the verified snapshot. A staged copy stays read-only
// until Den has committed the binding, including across process restarts.
export const markerKey = "artifact-host-migration-v1"
type Phase = "frozen" | "released" | "active" | "retired" | "discarded"
type Marker = { attempt: number; phase: Phase }
export type MigrationAction = "freeze" | "release" | "activate" | "retire" | "discard"

export function readMarker(value: unknown): Marker | undefined {
  if (value === undefined) return undefined
  const m = value as Marker
  if (!m || !Number.isSafeInteger(m.attempt) || m.attempt <= 0 ||
      !["frozen", "released", "active", "retired", "discarded"].includes(m.phase)) {
    throw new Error("Invalid migration marker")
  }
  return m
}

export function readOnly(marker?: Marker) {
  return marker?.phase === "frozen" || marker?.phase === "retired" || marker?.phase === "discarded"
}

export function nextMarker(current: Marker | undefined, action: MigrationAction, attempt: number): Marker | null {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || (current && attempt < current.attempt)) return null
  const phase = ({ freeze: "frozen", release: "released", activate: "active", retire: "retired", discard: "discarded" } as const)[action]
  if (current?.phase === phase && current.attempt === attempt) return current
  if (current?.phase === "active" || current?.phase === "retired") return null
  if (action === "activate" || action === "retire") {
    if (current?.phase !== "frozen" || current.attempt !== attempt) return null
  }
  if (action === "freeze" && current && current.attempt >= attempt) return null
  return { attempt, phase }
}

// Return whether replacing an earlier migration's staging copy is permitted.
// A fresh destination still passes the transfer library's empty-cell check.
export function importMode(current: Marker | undefined, snapshot: unknown, attempt: number): "empty" | "replace" | "reject" {
  const source = readMarker(snapshot)
  if (!source || source.phase !== "frozen" || source.attempt !== attempt) return "reject"
  if (!current) return "empty"
  if (current.phase === "frozen" && current.attempt <= attempt) return "replace"
  if (current.phase === "discarded" && current.attempt < attempt) return "replace"
  return "reject"
}
