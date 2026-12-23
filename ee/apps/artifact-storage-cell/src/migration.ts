import { z } from "zod"

export const markerKey = "artifact-host-migration-v1"
const marker = z.object({
  attempt: z.number().int().positive(),
  phase: z.enum(["frozen", "released", "active", "retired", "discarded"]),
})
type Marker = z.infer<typeof marker>
export const migrationAction = z.enum(["freeze", "release", "activate", "retire", "discard"])
type MigrationAction = z.infer<typeof migrationAction>

export function readMarker(value: unknown): Marker | undefined {
  return value === undefined ? undefined : marker.parse(value)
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

export function importMode(current: Marker | undefined, snapshot: unknown, attempt: number): "empty" | "replace" | "reject" {
  const source = readMarker(snapshot)
  if (!source || source.phase !== "frozen" || source.attempt !== attempt) return "reject"
  if (!current) return "empty"
  if (current.phase === "frozen" && current.attempt <= attempt) return "replace"
  if (current.phase === "discarded" && current.attempt < attempt) return "replace"
  return "reject"
}
