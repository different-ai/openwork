import type { Services } from "@openwork/ui/modules"

type Visit = { key: string; revision: number; value: { customer: string; outcome: string; note: string; status: string; created: number } }
export type Board = { member: string; reviewer: boolean; rows: Visit[] }
export function readBoard(value: unknown): Board {
  if (!value || typeof value !== "object" || !("member" in value) || typeof value.member !== "string" ||
    !("reviewer" in value) || typeof value.reviewer !== "boolean" || !("rows" in value) || !Array.isArray(value.rows)) {
    throw new Error("The sales service returned an unreadable report.")
  }
  const rows: Visit[] = value.rows.map(({ key, revision, value }) => {
    if (typeof key !== "string" || !Number.isSafeInteger(revision) || !Number.isFinite(value?.created) ||
      ![value.customer, value.outcome, value.note, value.status].every(text => typeof text === "string")) {
      throw new Error("A visit could not be read. Refresh the board.")
    }
    return { key, revision, value }
  })
  return { member: value.member, reviewer: value.reviewer, rows }
}

type Change =
  | { operation: "sales.log@1"; input: { customer: string; outcome: string; note: string } }
  | { operation: "sales.approve@1"; input: { key: string; revision: number } }

export function visitIntent(member: string, change: Change) {
  const snapshot = structuredClone(change)
  Object.freeze(snapshot.input)
  return Object.freeze({ member, requestId: crypto.randomUUID(), change: Object.freeze(snapshot) })
}
export type VisitIntent = ReturnType<typeof visitIntent>

export async function submitVisit(call: Services["call"], intent: VisitIntent, signal: AbortSignal, mode: "send" | "check" | "retry") {
  const { requestId, change } = intent
  async function check() {
    signal.throwIfAborted()
    const value = await call("sales.board@1", { receipt: change }, signal, requestId)
    signal.throwIfAborted()
    if (!value || typeof value !== "object" || !("confirmed" in value) || typeof value.confirmed !== "boolean") {
      throw new Error("Couldn’t verify this visit. Refresh visits to check again.")
    }
    const board = readBoard(value)
    if (board.member !== intent.member) throw new Error("The account changed. Reopen visits for the current account.")
    const stale = change.operation === "sales.approve@1" && !board.rows.some(row =>
      row.key === change.input.key && row.revision === change.input.revision && row.value.status === "Submitted")
    return { board, confirmed: value.confirmed, stale: !value.confirmed && stale }
  }
  if (mode !== "send") {
    const prior = await check()
    if (mode === "check" || prior.confirmed || prior.stale) return prior
  }
  signal.throwIfAborted()
  try {
    await call(change.operation, change.input, signal, requestId)
  } catch {
    signal.throwIfAborted()
  }
  return check()
}
