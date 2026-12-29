import { fingerprint } from "../../../packages/module-host/index.mjs"
import { z, id, caption, fields, write, pack, check, key, version, cursor, page, current, next, person } from "./contracts.mjs"

const card = z.strictObject({ id, title: caption, state: z.enum(["todo", "doing", "done"]) })
const source = { title: caption, cards: z.array(card).max(300) }
const members = z.array(id).max(100)
const canRead = (ctx, { key }) => {
  const project = current(ctx, "projects", key).value
  return project.owner === ctx.identity.actor || project.members.includes(ctx.identity.actor)
}
const shared = { only: canRead }
function revision(ctx, input) {
  const row = current(ctx, "projects", input.key)
  check(row.revision === input.revision && row.value.digest === input.digest, "stale_revision", "This revision was superseded. Refresh and review the new changes.", 409)
  return row
}
const evidenceInput = { ...version, digest: z.string().length(64) }
const sourceOf = (title, cards) => ({ title, cards, digest: fingerprint({ title, cards }) })

export const projects = pack("projects", {
  create: write("Create a shared project", { ...key, ...source, members }, (ctx, { key, title, cards, members }) => {
    person(ctx)
    return ctx.put("projects", key, 0, {
      ...sourceOf(title, cards), members, owner: ctx.identity.actor, author: ctx.identity.member,
    }, { kind: "created" })
  }),
  open: fields("Open the board with its change history", cursor, (ctx, input) => {
    const result = page(ctx, "projects", input.key, input.cursor)
    const evidence = ctx.get("evidence", input.key)?.value
    return { ...result, evidence: evidence?.revision === result.revision ? evidence : null }
  }, shared),
  edit: write("Save the board at an expected revision", { ...version, ...source }, (ctx, { key, revision, title, cards }) => {
    const prior = current(ctx, "projects", key)
    check(["person", "agent"].includes(ctx.identity.kind), "read_only")
    return ctx.put("projects", key, revision, { ...prior.value, ...sourceOf(title, cards), author: ctx.identity.member }, { kind: "edited" })
  }, shared),
  share: write("Update project members", { ...version, members }, (ctx, { key, revision, members }) => {
    person(ctx)
    const prior = current(ctx, "projects", key)
    return ctx.put("projects", key, revision, { ...prior.value, members }, { kind: "access" })
  }, { only: (ctx, { key }) => current(ctx, "projects", key).value.owner === ctx.identity.actor }),
  tested: write("Attach test results to an exact revision", {
    ...evidenceInput, checks: z.array(z.strictObject({ name: caption, passed: z.boolean() })).min(1).max(32),
  }, (ctx, input) => {
    check(ctx.identity.kind === "service" && ctx.rules.tests?.runners?.includes(ctx.identity.actor), "runner_required")
    const row = revision(ctx, input)
    const required = ctx.rules.tests.required
    check(Array.isArray(required) && required.length && required.every(name => input.checks.some(test => test.name === name)), "missing_tests")
    const previous = ctx.get("evidence", row.key)
    return ctx.put("evidence", row.key, previous?.revision ?? 0,
      { ...input, runner: ctx.identity.actor, testedAt: ctx.now, approvedBy: null })
  }, shared),
  approve: write("Approve independently tested changes", evidenceInput, (ctx, input) => {
    person(ctx)
    const project = revision(ctx, input)
    check(ctx.identity.member !== project.value.author, "independent_review")
    const tested = current(ctx, "evidence", project.key)
    check(tested.value.digest === input.digest && tested.value.revision === input.revision && tested.value.checks.every(test => test.passed),
      "untested", "The latest revision needs passing tests.", 409)
    check(tested.value.runner !== ctx.identity.actor, "independent_review")
    return next(ctx, "evidence", tested, { approvedBy: ctx.identity.actor, reviewedAt: ctx.now })
  }, shared),
})
