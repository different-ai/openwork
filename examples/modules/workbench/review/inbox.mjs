import { fingerprint, name } from "../../../../packages/module-host/index.mjs"
import { listAll, z, id, caption, fields, write, pack, check, key, current, next, person } from "../contracts.mjs"

const field = z.enum(["id", "caption", "seconds", "count"])
const types = { id, caption, seconds: z.number().nonnegative().max(86_400), count: z.int().nonnegative().max(1_000_000) }
const publication = {
  action: name.regex(/^intake\.[a-z][a-z0-9-]{1,40}@[1-9]\d{0,2}$/),
  title: caption,
  fields: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,25}$/), field),
  permission: name, effect: z.literal("request"),
}
const service = ctx => ctx.identity.kind === "service"
const approved = (ctx, spec) => ctx.rules.api?.approved?.includes(fingerprint(spec)) && spec.action === spec.permission
const publicationKey = action => action.replace("intake.", "").replace("@", ":")

export const recordingAPI = {
  action: "intake.recording@1", title: "Request a recording review", permission: "intake.recording@1", effect: "request",
  fields: { asset: "id", title: "caption", start: "seconds", end: "seconds" },
}

export const inbox = pack("intake", {
  publish: write("Publish a reviewed request operation", publication, (ctx, spec) => {
    const key = publicationKey(spec.action)
    check(approved(ctx, spec), "unreviewed", "This schema needs review before publication.")
    ctx.put("publications", key, 0, spec)
    return { action: spec.action, permission: spec.permission }
  }),
  catalog: fields("Load published intake schemas", {}, ctx => listAll(ctx, "publications").map(row => row.value)
    .filter(spec => approved(ctx, spec)), { only: service, visibility: "internal" }),
  pending: fields("Read unprocessed recordings", {}, ctx => listAll(ctx, "events")
    .filter(row => row.value.state === "queued" && row.value.operation === recordingAPI.action)
    .map(({ key }) => key), { only: service }),
  index: write("Add a recording to the review queue", key, (ctx, { key }) => {
    const event = current(ctx, "events", key)
    check(event.value.operation === recordingAPI.action, "wrong_operation")
    if (event.value.state === "indexed") return { key }
    const data = event.value.data
    check(data.start < data.end, "invalid_range")
    ctx.put("reviews", key, 0, { ...data, state: "needs-review", submittedBy: event.value.actor })
    next(ctx, "events", event, { state: "indexed" })
    return { key }
  }, { only: service }),
  queue: fields("Review recordings", {}, ctx => listAll(ctx, "reviews")),
  accept: write("Select a recording for the presentation", key, (ctx, { key }) => {
    person(ctx)
    const row = current(ctx, "reviews", key)
    check(row.value.state === "needs-review", "already_reviewed", "This recording has already been reviewed.", 409)
    check(row.value.submittedBy !== ctx.identity.actor, "independent_review")
    return next(ctx, "reviews", row, { state: "ready", reviewedBy: ctx.identity.actor })
  }),
})

function compile(spec) {
  const shape = Object.fromEntries(Object.entries(spec.fields).map(([field, type]) => [field, types[type]]))
  const [slug, version] = spec.action.slice("intake.".length).split("@")
  const definition = write(spec.title, { event: id, data: z.strictObject(shape) }, (ctx, { event, data }) => {
    if (spec.action === recordingAPI.action) check(data.start < data.end, "invalid_range", "Choose an end time after the start.", 400)
    const content = { operation: spec.action, actor: ctx.identity.actor, data }
    const hash = fingerprint(content)
    const existing = ctx.get("events", event)
    if (existing) check(existing.value.hash === hash, "event_conflict", "This event has already been delivered with a different payload.", 409)
    else ctx.put("events", event, 0, { ...content, hash, state: "queued" })
    return { event, status: "received" }
  }, {
    only: ctx => approved(ctx, spec) && fingerprint(current(ctx, "publications", publicationKey(spec.action)).value) === fingerprint(spec),
  })
  return pack("intake", { [slug]: { ...definition, version } })
}

export function registry(host, credential) {
  const live = new Map()
  return async () => {
    const reviewed = await host.invoke(credential, "intake.catalog@1", {})
    for (const spec of reviewed) {
      if (!live.has(spec.action)) live.set(spec.action, host.register(compile(spec)))
    }
    for (const [action, remove] of live) if (!reviewed.some(spec => spec.action === action)) {
      remove()
      live.delete(action)
    }
    return reviewed.length
  }
}
