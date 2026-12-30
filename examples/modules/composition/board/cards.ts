import type { ComponentServices } from "@openwork/ui/modules"

const listCards = "board.list@1"
const moveCard = "board.move@1"

export type Card = { id: string; title: string; column: string; revision: string }
export type Move = { card: Card; column: string }
type Column = { id: string; name: string; cards: Card[] }
export type Board = { columns: Column[]; editable: boolean; message: string }

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function card(value: unknown): value is Card {
  return !!value && typeof value === "object" &&
    "id" in value && text(value.id) && "title" in value && text(value.title) &&
    "column" in value && text(value.column) && "revision" in value && text(value.revision)
}

function readColumns(value: unknown) {
  if (!value || typeof value !== "object" || !("columns" in value) || !Array.isArray(value.columns)
    || !("cards" in value) || !Array.isArray(value.cards)) throw new Error("Invalid board")
  const columns = new Map<string, Column>()
  const ids = new Set<string>()
  for (const column of value.columns) {
    if (!column || !text(column.id) || !text(column.name) || columns.has(column.id)) throw new Error("Invalid column")
    columns.set(column.id, { id: column.id, name: column.name, cards: [] })
  }
  for (const item of value.cards) {
    if (!card(item) || ids.has(item.id)) throw new Error("Invalid card")
    const column = columns.get(item.column)
    if (!column) throw new Error("Unknown column")
    column.cards.push(item)
    ids.add(item.id)
  }
  return columns
}

export async function syncBoard(services: ComponentServices, lifetime: AbortSignal, move?: Move): Promise<Board | null> {
  const signal = () => {
    lifetime.throwIfAborted()
    return AbortSignal.any([lifetime, AbortSignal.timeout(10_000)])
  }
  let access = await services.discover(signal())
  if (!access.includes(listCards)) return null
  let receipt: unknown
  if (move && access.includes(moveCard)) {
    const { id, revision } = move.card
    const input = { id, revision, column: move.column }
    try {
      receipt = await services.call(moveCard, input, signal(), crypto.randomUUID())
    } catch {
      // A lost reply may follow a committed move. Reconcile by reading, never by resending.
      lifetime.throwIfAborted()
    }
    access = await services.discover(signal())
    if (!access.includes(listCards)) return null
  }
  const columns = readColumns(await services.call(listCards, {}, signal()))
  const latest = await services.discover(signal())
  if (!latest.includes(listCards)) return null
  const editable = latest.includes(moveCard)
  let message = ""
  if (move) {
    const target = columns.get(move.column)
    const current = target?.cards.find(item => item.id === move.card.id)
    const confirmed = card(receipt) && receipt.id === current?.id && receipt.column === move.column &&
      receipt.revision === current.revision && receipt.revision !== move.card.revision
    if (target && current) message = confirmed ? "Moved to " + target.name + "." : "The card is now in " + target.name + "."
    else if (editable) message = "The move wasn’t confirmed. The latest board is shown."
  }
  return { columns: [...columns.values()], editable, message }
}
