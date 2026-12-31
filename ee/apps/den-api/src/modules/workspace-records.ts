import {
  pathOf, permits, samePath, type Rules, type WorkspaceOperation, type WorkspaceState,
} from "@openwork/types/extension-workspace"
import { conflict, denied } from "./workspace-access.js"

type RecordChange = Extract<WorkspaceOperation, { op: "put" | "remove" }>
type Row = WorkspaceState["rows"][number]

export function projection(state: WorkspaceState, rules: Rules, forAgent = false) {
  const mayRead = (row: Row) => permits(rules, pathOf(row), "read") &&
    (!forAgent || !state.agentRules || permits(state.agentRules, pathOf(row), "read"))
  const permitted = new Set(state.rows.filter(mayRead).map(row => row.id))
  if (permits(rules, ["people"], "read") &&
    (!forAgent || !state.agentRules || permits(state.agentRules, ["people"], "read"))) permitted.add("people")
  const canReadSources = (id: string) => (state.sources?.[id] ?? []).every(source => permitted.has(source))
  const rows = state.rows.filter(row => permitted.has(row.id) && (canReadSources(row.id) ||
    (!forAgent && rules.some(rule => samePath(rule.path, pathOf(row))))))
  const turns = state.turns.filter(turn => canReadSources(turn.id))
  const pending = state.pending && canReadSources(state.pending.id) && Date.parse(state.pending.expiresAt) > Date.now()
    ? state.pending : null
  return { rows, turns, pending }
}

export function forgetUnusedSources(state: WorkspaceState) {
  if (!state.sources) return
  const keep = new Set([...state.turns, ...state.rows, ...(state.pending ? [state.pending] : [])].map(item => item.id))
  for (const key of Object.keys(state.sources)) if (!keep.has(key)) delete state.sources[key]
}

export function changeRecord(state: WorkspaceState, rules: Rules, by: string, revision: number, input: RecordChange) {
  const index = state.rows.findIndex(row => row.id === input.id)
  const previous = state.rows[index]
  const path = pathOf(input)
  if (input.op === "put" && input.expected === 0) {
    if (!permits(rules, path.slice(0, -1), "create") || !permits(rules, path, "create")) denied()
    if (previous || state.retired?.includes(input.id) || state.sources?.[input.id]) conflict()
  } else {
    if (!previous || !samePath(pathOf(previous), path) ||
      !permits(rules, path, input.op === "remove" ? "delete" : "update") ||
      !projection(state, rules).rows.includes(previous)) denied()
    if (input.expected !== previous.revision) conflict()
  }
  if (state.pending) {
    // Sources include dependencies of generated rows and earlier turns.
    const sources = state.sources?.[state.pending.id]
    if (!sources || sources.includes(input.id)) state.pending = null
  }
  if (input.op === "remove") {
    state.rows.splice(index, 1)
    ;(state.retired ??= []).push(input.id)
    return
  }
  const next: Row = {
    id: input.id, by, revision: revision + 1, collection: input.collection, data: input.data,
    origin: by.startsWith("guest_") ? "guest" : "member",
    ...(input.parent?.length && { parent: input.parent }),
  }
  if (previous) state.rows[index] = next
  else state.rows.push(next)
}
