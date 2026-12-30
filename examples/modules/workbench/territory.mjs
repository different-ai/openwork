import { pack, fields, provide, write, rev, key, id, z, version, check, current } from "./contracts.mjs"
import { files } from "./assets.mjs"

const stops = [
  ["north", "North Gallery", 105, 88, 20, 16 * 60],
  ["warehouse", "Warehouse 12", 257, 136, 25, 17 * 60],
  ["depot", "Canal Depot", 462, 85, 15, 16 * 60 + 20],
  ["garden", "Garden Room", 575, 191, 30, 17 * 60],
  ["market", "West Market", 145, 292, 20, 16 * 60 + 15],
  ["kiln", "Clay Works", 305, 363, 15, 17 * 60],
  ["store", "Harbor Store", 514, 325, 20, 17 * 60],
].map(([id, title, x, y, minutes, closes]) => ({ id, title, x, y, minutes, closes }))
const base = { id: "office", title: "Office", x: 335, y: 242 }
const visit = z.strictObject({ id, arrival: rev, departure: rev })
const plan = z.strictObject({ visits: z.array(visit).max(30), omitted: z.array(id).max(30), conflict: z.string().max(180).optional() })
const travel = (from, to) => Math.ceil((Math.abs(to.x - from.x) + Math.abs(to.y - from.y)) / 28)
const open = (ctx, { key }) => current(ctx, "routes", key).value.owner === ctx.identity.actor
const protect = { only: open }
const latest = (ctx, { key, revision }) => {
  const row = current(ctx, "routes", key)
  check(row.revision === revision, "stale_route", "The selection changed while routing.", 409)
  return row.value
}
const labels = new Map(stops.map(stop => [stop.id, stop]))

export function route({ selected, first, start }) {
  let location = base, minutes = start
  const todo = selected.map(id => labels.get(id))
  const visits = [], omitted = []
  while (todo.length) {
    todo.sort((a, b) => travel(location, a) - travel(location, b) || a.id.localeCompare(b.id))
    const index = visits.length === 0 ? todo.findIndex(stop => stop.id === first) : 0
    if (index < 0) return { conflict: "The pinned first stop is outside this territory.", visits: [], omitted: selected }
    const [stop] = todo.splice(index, 1)
    const arrival = minutes + travel(location, stop)
    const departure = arrival + stop.minutes
    if (departure > stop.closes || departure > 17 * 60) {
      if (stop.id === first) return { conflict: stop.title + " would close before the first visit ends.", visits: [], omitted: selected }
      omitted.push(stop.id)
      continue
    }
    visits.push({ id: stop.id, arrival, departure })
    minutes = departure
    location = stop
  }
  return { visits, omitted }
}

function validate(result, selection) {
  const ids = [...result.visits.map(stop => stop.id), ...result.omitted]
  check(ids.length === selection.selected.length && new Set(ids).size === ids.length && ids.every(id => selection.selected.includes(id)), "invalid_route")
  check(result.conflict ? !result.visits.length : result.visits[0]?.id === selection.first, "lost_pin", "The route did not honor the pinned first stop.", 409)
  let end = selection.start
  for (const visit of result.visits) {
    const stop = labels.get(visit.id)
    check(visit.arrival >= end && visit.departure === visit.arrival + stop.minutes && visit.departure <= stop.closes, "invalid_route")
    end = visit.departure
  }
  return result
}

export const territory = pack("territory", {
  stops: fields("List office and eligible visits", {}, () => ({ base, stops })),
  select: write("Choose a territory and pin the first visit", { ...version, selected: z.array(id).min(1).max(30), first: id,
    start: z.int().min(8 * 60).max(17 * 60) }, (ctx, { key, revision, selected, first, start }) => {
    check(labels.has(first) && selected.every(label => labels.has(label)) && new Set(selected).size === selected.length, "invalid_selection")
    const result = ctx.put("routes", key, revision, { selected, first, start, owner: ctx.identity.actor })
    return { key, revision: result.revision }
  }, { only: (ctx, input) => !ctx.get("routes", input.key) || open(ctx, input) }),
  plan: provide("Plan the remaining day against closing times", version, async (ctx, input) => {
    const selection = ctx.atomic(tx => latest(tx, input))
    const result = validate(plan.parse(await ctx.invoke("route", selection)), selection)
    return ctx.atomic(tx => {
      latest(tx, input)
      const old = tx.get("plans", input.key)
      tx.put("plans", input.key, old?.revision ?? 0, { revision: input.revision, result })
      return { ...input, result }
    })
  }, { ...protect, cache: false }),
  open: fields("Open my last route and current selection", key, (ctx, { key }) => {
    const row = current(ctx, "routes", key)
    const saved = ctx.get("plans", key)
    return { ...row, result: saved?.value.revision === row.revision ? saved.value.result : null }
  }, protect),
})

export function territoryAssets() {
  return files({
    "/territory": "web/territory.html", "/territory.mjs": "web/territory.mjs", "/territory.css": "web/territory.css",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
