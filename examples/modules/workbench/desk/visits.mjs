import { randomUUID } from "node:crypto"
import { files } from "../assets.mjs"
import { z, id, pack, fields, write, current, next, check, listAll, version } from "../contracts.mjs"

const device = ctx => ctx.rules.desk?.devices?.includes(ctx.identity.app) === true
const staff = ctx => ctx.identity.kind === "person" && ctx.rules.desk?.staff?.includes(ctx.identity.actor) === true
const unit = z.int().min(0).max(1000)
const stroke = z.array(z.tuple([unit, unit])).min(2).max(300)
const publicFields = ({ key, revision, value }) => ({
  key, revision, label: value.label, arrived: value.arrived, signed: Boolean(value.drawing), receivedBy: value.receivedBy,
})

export const visits = pack("visits", {
  welcome: fields("Display the approved front desk", {}, ctx => ({
    brand: ctx.rules.desk.brand, location: ctx.rules.desk.location,
  }), { only: device }),
  arrive: write("Ask for help in the local arrivals queue", {}, ctx => {
    const { actor, app } = ctx.identity
    const last = ctx.get("bells", app)
    check(!last || last.value.until <= ctx.now, "already_called", "Staff were alerted recently. Please wait a moment.", 429)
    ctx.put("bells", app, last?.revision ?? 0, { until: ctx.now + 15_000 })
    const expires = ctx.now + 90_000
    const row = ctx.put("visits", randomUUID(), 0, {
      label: ctx.rules.desk.location, app, actor, arrived: ctx.now, expires, receivedBy: null,
    })
    return { key: row.key, revision: row.revision, expires }
  }, { only: device }),
  sign: write("Store an optional drawn check-in mark", { ...version, drawing: z.array(stroke).min(1).max(24) },
    (ctx, { key, revision, drawing }) => {
      const row = current(ctx, "visits", key)
      check(row.revision === revision && !row.value.drawing && !row.value.receivedBy && ctx.now < row.value.expires,
        "visit_closed", "This check-in has closed.", 409)
      next(ctx, "visits", row, { drawing, signedAt: ctx.now })
      return { received: true }
    }, { only: (ctx, { key }) => {
      const { value } = current(ctx, "visits", key)
      return device(ctx) && value.actor === ctx.identity.actor && value.app === ctx.identity.app
    } }),
  queue: fields("List arrivals without the drawings", {}, ctx => listAll(ctx, "visits").map(publicFields)
    .sort((a, b) => b.arrived - a.arrived).slice(0, 100), { only: staff }),
  open: fields("View one receipt at its exact revision", version, (ctx, { key, revision }) => {
    const row = current(ctx, "visits", key)
    check(revision === row.revision, "changed", "The check-in changed. Open the latest version.", 409)
    return { ...publicFields(row), drawing: row.value.drawing, signedAt: row.value.signedAt }
  }, { only: staff }),
  receive: write("Acknowledge a visitor once", version, (ctx, { key, revision }) => {
    const row = current(ctx, "visits", key)
    check(revision === row.revision && !row.value.receivedBy, "changed", "The check-in has already changed.", 409)
    return publicFields(next(ctx, "visits", row, { receivedBy: ctx.identity.actor }))
  }, { only: staff }),
})

export const deskAssets = () => files({
  "/frontdesk": "desk/frontdesk.html", "/arrivals": "desk/arrivals.html",
  "/frontdesk.mjs": "desk/frontdesk.mjs", "/arrivals.mjs": "desk/arrivals.mjs", "/ink.mjs": "desk/ink.mjs",
  "/desk.css": "desk/desk.css", "/access.mjs": "web/access.mjs", "/base.css": "web/base.css",
  "/client.mjs": "../../../packages/module-host/client.mjs",
})
