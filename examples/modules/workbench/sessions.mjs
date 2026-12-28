import { randomUUID } from "node:crypto"
import { fingerprint } from "../../../packages/module-host/index.mjs"
import { listAll, z, id, caption, fields, write, pack, check, empty, key, version, cursor, rev, current, next, page, person } from "./contracts.mjs"

const text = z.string().trim().min(1).max(12_000)
const files = z.array(id).max(12).default([])
const own = (ctx, { key }) => {
  const record = current(ctx, "threads", key).value
  return record.owner === ctx.identity.actor || record.participants.includes(ctx.identity.actor)
}
const protectedThread = { only: own }
const active = row => check(row.value.run && row.value.run.status === "working", "inactive", "The run is no longer active.", 409)
const batch = {
  destination: id, items: z.array(z.strictObject({ line: id, cents: z.int().positive().max(1_000_000) })).min(1).max(40),
}
const approval = { ...key, run: id, decision: id, digest: z.string().length(64), ...batch }
function exact(ctx, input, status) {
  const row = current(ctx, "threads", input.key)
  const review = row.value.review
  check(review && review.id === input.decision && row.value.run?.id === input.run && review.digest === input.digest
    && review.status === status, "stale", "The request has changed or was already answered.", 409)
  check(ctx.now < review.expires, "expired", "The approval window has closed.", 409)
  check(review.digest === fingerprint({ key: input.key, run: input.run, decision: input.decision,
    destination: input.destination, items: input.items, expires: review.expires }), "changed", "Review the exact destination and items.", 409)
  return { row, review }
}

export const noAttachments = ({ input, action, rules }) => rules.attachments === "allow" ||
  (rules.attachments === "deny" && action !== "sessions.upload@1" && !input.files?.length)

export const sessions = pack("sessions", {
  create: write("Open a support thread", { ...key, customer: caption, participants: z.array(id).max(32) },
    (ctx, { key, customer, participants }) => ctx.put("threads", key, 0, {
      customer, participants, owner: ctx.identity.actor, run: null, review: null, messages: [],
    }, { kind: "created" })),
  inbox: fields("Group my threads by customer and owner", empty, ctx => {
    const groups = new Map()
    for (const row of listAll(ctx, "threads")) {
      if (!own(ctx, row)) continue
      const { customer, owner, run } = row.value
      const group = JSON.stringify([customer, owner])
      if (!groups.has(group)) groups.set(group, { customer, owner, threads: [] })
      groups.get(group).threads.push({ key: row.key, revision: row.revision, run: run?.id, status: run?.status })
    }
    return [...groups.values()]
  }),
  observe: fields("Open a thread or reconnect", cursor, (ctx, { key, cursor }) => page(ctx, "threads", key, cursor), protectedThread),
  upload: write("Attach a small text document", { ...key, filename: caption, content: text }, (ctx, { key, filename, content }) => {
    const file = randomUUID()
    ctx.put("files", file, 0, { key, filename, content })
    return { file }
  }, { ...protectedThread, policy: "attachments" }),
  submit: write("Send, steer or queue a message", { ...key, via: z.enum(["send", "queue", "steer", "agent", "drop"]), text, files },
    (ctx, { key, via, text, files }) => {
      const row = current(ctx, "threads", key)
      for (const file of files) check(current(ctx, "files", file).value.key === key, "wrong_thread")
      const message = { via, actor: ctx.identity.actor, text, files }
      const previous = row.value.run
      let run = previous
      if (via === "steer" || via === "queue") active(row)
      else {
        check(!previous || previous.status === "done", "running", "A run is already open. Steer or queue instead.", 409)
        run = { id: randomUUID(), status: "working", resumptions: 0 }
      }
      const messages = [...row.value.messages, message]
      const result = next(ctx, "threads", row, { run, messages, ...(run === previous ? {} : { review: null }) },
        { kind: via, run: run.id, index: messages.length - 1 })
      return { run: run.id, revision: result.revision }
    }, { ...protectedThread, policy: "attachments" }),
  propose: write("Request a second person's decision", { ...version, ...batch, lifetime: z.int().min(1).max(300) },
    (ctx, { key, revision, destination, items, lifetime }) => {
      const row = current(ctx, "threads", key)
      check(row.revision === revision && row.value.run && row.value.run.status !== "done", "stale", "Refresh the batch.", 409)
      check(new Set(items.map(item => item.line)).size === items.length, "duplicate_line")
      const run = row.value.run
      const spec = { key, run: run.id, decision: randomUUID(), destination, items, expires: ctx.now + lifetime * 1000 }
      const review = { ...spec, id: spec.decision, digest: fingerprint(spec), status: "pending", author: ctx.identity.member }
      next(ctx, "threads", row, { run: { ...run, status: "waiting" }, review }, { kind: "review", decision: review.id })
      return review
    }, protectedThread),
  pending: fields("See pending decisions on this device", empty, ctx => {
    person(ctx)
    if (!ctx.can("sessions.answer@1")) return []
    return listAll(ctx, "threads").flatMap(row => {
      const review = row.value.review
      return review && review.status === "pending" && review.author !== ctx.identity.member && review.expires > ctx.now
        && own(ctx, row) ? [review] : []
    })
  }),
  answer: write("Approve or decline the displayed request", { ...approval, allow: z.boolean() }, (ctx, input) => {
    person(ctx)
    const { row, review } = exact(ctx, input, "pending")
    check(ctx.identity.member !== review.author, "independent_review", "A different person must review this request.")
    const status = input.allow ? "approved" : "declined"
    const run = { ...row.value.run, status: input.allow ? "working" : "done", resumptions: row.value.run.resumptions + 1 }
    next(ctx, "threads", row, { run, review: { ...review, status, reviewer: ctx.identity.actor } },
      { kind: status, run: run.id, decision: review.id })
    return { status, run: run.id }
  }, protectedThread),
  deliver: write("Apply the approved batch to the local ledger", approval, (ctx, input) => {
    const { row, review } = exact(ctx, input, "approved")
    check(review.reviewer && review.reviewer !== review.author && review.author === ctx.identity.member, "wrong_author")
    ctx.put("deliveries", review.id, 0, { destination: review.destination, items: review.items, reviewer: review.reviewer })
    next(ctx, "threads", row, { run: { ...row.value.run, status: "done" }, review: { ...review, status: "delivered" } },
      { kind: "delivered", decision: review.id })
    return { delivery: review.id, count: review.items.length }
  }, protectedThread),
})

export function decisionInput({ key, run, decision, digest, destination, items }) {
  return { key, run, decision, digest, destination, items }
}
