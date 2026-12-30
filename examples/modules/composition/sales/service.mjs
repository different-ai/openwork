import { randomUUID } from "node:crypto"
import { fingerprint } from "../../../../packages/module-host/index.mjs"
import { pack, fields, write, check, listAll, current, next, version, caption, z } from "../../workbench/contracts.mjs"

const supervisor = ctx => ctx.rules.sales?.reviewers.includes(ctx.identity.member) === true
const own = ctx => ctx.identity.kind === "person"
const visible = (ctx, item) => item.value.member === ctx.identity.member || supervisor(ctx)
const visit = { customer: caption, outcome: z.enum(["Follow up", "Interested", "Declined"]), note: z.string().trim().max(800) }
const receipt = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("sales.log@1"), input: z.strictObject(visit) }),
  z.strictObject({ operation: z.literal("sales.approve@1"), input: z.strictObject(version) }),
])
const receiptKey = (ctx, operation) => fingerprint([ctx.identity.org, ctx.identity.actor, ctx.identity.app, operation, ctx.request])

function recorded(ctx, input, row) {
  ctx.put("receipts", receiptKey(ctx, ctx.action), 0, fingerprint(input))
  return row
}

function confirmed(ctx, { operation, input }) {
  check(ctx.can(operation) && (operation === "sales.log@1" || supervisor(ctx)), "access_denied")
  const saved = ctx.get("receipts", receiptKey(ctx, operation))
  if (!saved) return false
  check(saved.value === fingerprint(input), "request_conflict", "The original request used different values.", 409)
  return true
}

export const sales = pack("sales", {
  board: fields("See visits available to this member", { receipt: receipt.optional() }, (ctx, { receipt }) => ({
    ...(receipt ? { confirmed: confirmed(ctx, receipt) } : {}),
    member: ctx.identity.member, reviewer: supervisor(ctx),
    rows: listAll(ctx, "reports").filter(item => visible(ctx, item))
      .sort((a, b) => b.value.created - a.value.created).slice(0, 100),
  }), { only: own }),
  log: write("Log a customer visit", visit,
    (ctx, input) => recorded(ctx, input, ctx.put("reports", randomUUID(), 0, {
      ...input, member: ctx.identity.member, created: ctx.now, status: "Submitted",
    })), { only: own }),
  approve: write("Approve a submitted visit", version, (ctx, input) => {
    const { key, revision } = input
    const row = current(ctx, "reports", key)
    check(row.revision === revision && row.value.status === "Submitted", "stale_record", "Refresh the board.", 409)
    return recorded(ctx, input, next(ctx, "reports", row, { status: "Approved", reviewer: ctx.identity.member }))
  }, { only: ctx => own(ctx) && supervisor(ctx) }),
})
