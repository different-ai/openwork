import { randomUUID } from "node:crypto"
import { pack, fields, write, check, listAll, current, next, version, caption, z } from "../../workbench/contracts.mjs"

const supervisor = ctx => ctx.rules.sales?.reviewers.includes(ctx.identity.member) === true
const own = ctx => ctx.identity.kind === "person"
const visible = (ctx, item) => item.value.member === ctx.identity.member || supervisor(ctx)

export const sales = pack("sales", {
  board: fields("See visits available to this member", {}, ctx => ({
    member: ctx.identity.member, reviewer: supervisor(ctx),
    rows: listAll(ctx, "reports").filter(item => visible(ctx, item))
      .sort((a, b) => b.value.created - a.value.created).slice(0, 100),
  }), { only: own }),
  log: write("Log a customer visit", { customer: caption, outcome: z.enum(["Follow up", "Interested", "Declined"]), note: z.string().trim().max(800) },
    (ctx, input) => ctx.put("reports", randomUUID(), 0, {
      ...input, member: ctx.identity.member, created: ctx.now, status: "Submitted",
    }), { only: own }),
  approve: write("Approve a submitted visit", version, (ctx, { key, revision }) => {
    const row = current(ctx, "reports", key)
    check(row.revision === revision && row.value.status === "Submitted", "stale_record", "Refresh the board.", 409)
    return next(ctx, "reports", row, { status: "Approved", reviewer: ctx.identity.member })
  }, { only: ctx => own(ctx) && supervisor(ctx) }),
})
