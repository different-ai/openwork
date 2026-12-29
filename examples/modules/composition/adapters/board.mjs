import { fingerprint } from "../../../../packages/module-host/index.mjs"
import { pack, provide, check, z, id } from "../../workbench/contracts.mjs"

const column = z.object({ id, name: z.string().trim().min(1).max(100) })
const card = z.object({ id, title: z.string().trim().min(1).max(512), column: id, revision: id })
const snapshot = z.object({ columns: z.array(column).min(1).max(32), cards: z.array(card).max(100) })
const person = ctx => ctx.identity.kind === "person"

async function load(ctx) {
  const parsed = snapshot.safeParse(await ctx.invoke("tracker", { method: "list" }))
  check(parsed.success, "invalid_board")
  const { columns, cards } = parsed.data
  const states = new Set(columns.map(item => item.id))
  check(states.size === columns.length && new Set(cards.map(row => row.id)).size === cards.length
    && cards.every(row => states.has(row.column)), "invalid_board")
  return parsed.data
}

export const board = pack("board", {
  list: provide("Read the configured board", {}, load, { only: person, cache: false }),
  move: provide("Move a card on the configured board", { id, column: id, revision: id }, async (ctx, input) => {
    const { cards, columns } = await load(ctx)
    const row = cards.find(item => item.id === input.id)
    check(row && columns.some(item => item.id === input.column), "unavailable")
    check(row.revision === input.revision && row.column !== input.column, "stale_card", "Refresh this board before moving the card.", 409)
    const key = fingerprint([row.id, row.revision])
    ctx.atomic(tx => {
      check(!tx.get("moves", key), "reconciliation_required", "Check the current state before trying another move.", 409)
      tx.put("moves", key, 0, { request: ctx.request, destination: input.column })
    })
    const moved = card.safeParse(await ctx.invoke("tracker", { method: "move", ...input }))
    check(moved.success && moved.data.id === row.id && moved.data.column === input.column &&
      moved.data.revision !== row.revision, "reconciliation_required", "Refresh this board to check the result.", 409)
    return moved.data
  }, { only: person, requiresRequest: true }),
})

export function installBoard(host, org, actor, adapter) {
  check(typeof adapter.list === "function" && (!adapter.move || typeof adapter.move === "function"), "invalid_board_binding")
  host.register(board)
  host.bind(org, "board", "tracker", ({ method, ...input }, identity) => {
    check(identity.actor === actor && identity.member === actor && identity.kind === "person", "wrong_member")
    if (method === "list") return adapter.list(identity.signal)
    check(method === "move" && adapter.move, "read_only")
    return adapter.move(input, identity.signal)
  }, { readOnly: payload => payload.method === "list" })
  return adapter.move ? ["board.list@1", "board.move@1"] : ["board.list@1"]
}

export function demoBoard({ writable = false } = {}) {
  const columns = [{ id: "ready", name: "Ready" }, { id: "doing", name: "In progress" }, { id: "done", name: "Done" }]
  const cards = [
    ["Sketch the workshop outline", "ready"], ["Reserve the studio", "ready"], ["Choose a cover photo", "doing"],
    ["Prepare the print samples", "doing"], ["Book the proofing slot", "done"],
  ].map(([title, column], index) => ({ id: "task-" + index, title, column, revision: "1" }))
  function move(input, signal) {
    signal.throwIfAborted()
    const row = cards.find(item => item.id === input.id)
    check(row && row.revision === input.revision && columns.some(state => state.id === input.column), "stale_card")
    row.revision = String(Number(row.revision) + 1)
    row.column = input.column
    return structuredClone(row)
  }
  return { list: () => structuredClone({ columns, cards }), ...(writable && { move }) }
}
