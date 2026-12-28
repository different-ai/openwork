import { fingerprint } from "../../../../packages/module-host/index.mjs"
import { listAll, pack, fields, write, provide, z, id, rev, check, person, current, next } from "../contracts.mjs"

export const rooms = [
  { id: "living", name: "Living room", area: "lounge", device: "Reading lamp" },
  { id: "kitchen", name: "Kitchen", area: "kitchen", device: "Island lights" },
  { id: "studio", name: "Studio", area: "studio", device: "Desk light" },
  { id: "hall", name: "Entrance", area: "hall", device: "Porch light" },
]
const device = z.enum(rooms.map(item => item.id))
const change = { device, on: z.boolean() }
const allowed = (ctx, { device }) => ctx.rules.home?.[ctx.identity.actor]?.includes(device) === true
const owned = ctx => ctx.identity.member
const available = ctx => rooms.filter(room => allowed(ctx, { device: room.id }))
function validateTimer(tx, input) {
  if (tx.identity.kind !== "service") {
    check(["person", "agent"].includes(tx.identity.kind) && !input.alarm, "routine_only")
    return
  }
  check(input.alarm, "routine_required")
  const { value } = current(tx, "alarms", input.alarm)
  check(value.member === owned(tx) && value.device === input.device && value.on === input.on &&
    value.at <= tx.now && tx.now < value.at + 60_000 && tx.request === input.alarm && !value.done, "not_due")
}
export const home = pack("home", {
  layout: fields("Read my floor plan and routines", {}, ctx => ({
    rooms: available(ctx), now: ctx.now,
    alarms: listAll(ctx, "alarms").filter(row => row.value.member === owned(ctx) && allowed(ctx, row.value) && !row.value.done &&
      row.value.at + 60_000 > ctx.now),
  })),
  read: provide("Read actual switch state", { device }, (ctx, input) => ctx.invoke("device", input), { only: allowed, cache: false }),
  history: fields("Read device history", { device }, (ctx, { device }) =>
    ctx.get("devices", device)?.value.history ?? [], { only: allowed }),
  schedule: write("Set a one-time lighting routine", { ...change, after: z.int().min(1).max(86_400) }, (ctx, { after, device, on }) => {
    person(ctx)
    const alarm = fingerprint([ctx.identity.org, ctx.identity.actor, ctx.identity.app, ctx.request])
    return ctx.put("alarms", alarm, 0, { member: owned(ctx), at: ctx.now + after * 1000, device, on, done: false })
  }, { only: allowed }),
  cancel: write("Cancel a lighting routine", { alarm: id }, (ctx, { alarm }) => {
    person(ctx)
    const row = current(ctx, "alarms", alarm)
    check(!row.value.done && row.value.member === owned(ctx) && allowed(ctx, row.value) && row.value.at > ctx.now, "already_due")
    next(ctx, "alarms", row, { done: true })
    return { cancelled: true }
  }),
  switch: provide("Set a light and confirm its physical state", { ...change, alarm: id.optional() }, async (ctx, input) => {
    const { device, on } = input
    const operation = fingerprint([ctx.identity.org, ctx.identity.actor, ctx.identity.app, ctx.request])
    ctx.atomic(tx => validateTimer(tx, input))
    const before = await ctx.invoke("device", { device })
    ctx.atomic(tx => validateTimer(tx, input))
    const actual = await ctx.invoke("device", { device, change: { expected: before.revision, operation, on } })
    return ctx.atomic(tx => {
      const prior = tx.get("devices", device)
      const entries = prior?.value.history ?? []
      if (!entries.some(item => item.operation === operation)) {
        const event = { ...actual, actor: tx.identity.actor, kind: tx.identity.kind, when: tx.now }
        const history = [...entries, event].sort((a, b) => b.revision - a.revision).slice(0, 100)
        tx.put("devices", device, prior?.revision ?? 0, { history }, { kind: "confirmed", operation })
        if (input.alarm) next(tx, "alarms", current(tx, "alarms", input.alarm), { done: true })
      }
      return actual
    })
  }, { only: allowed }),
})

export async function wakeHome(client) {
  const { alarms, now } = await client.call("home.layout@1")
  const completed = []
  for (const alarm of alarms) {
    if (alarm.value.at > now) continue
    const { device, on } = alarm.value
    completed.push(await client.call("home.switch@1", { device, on, alarm: alarm.key }, { request: alarm.key }))
  }
  return completed
}
