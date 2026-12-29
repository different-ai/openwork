import { fingerprint, parse, Fault } from "../../../../packages/module-host/index.mjs"
import { listAll, z, id, provide, fields, pack, check, current, next } from "../contracts.mjs"
import { capabilities, profile, status, ticket } from "./contract.mjs"

const ref = { operation: id }
const closed = ["capacity", "released", "expired"]
const belongs = (ctx, { operation }) => {
  const order = current(ctx, "orders", operation).value
  if (order.actor !== ctx.identity.actor) return false
  providerAccess(ctx, order)
  return true
}

export async function registerFleet(host, org, operator, { provider, origin, credential }) {
  const base = new URL(origin)
  check(base.origin === origin && (base.protocol === "https:" || (base.protocol === "http:" && base.hostname === "127.0.0.1")), "invalid_endpoint")
  const call = async (input, context) => {
    const request = context?.effectId ?? context?.request ?? "describe"
    const deadline = ms => context ? AbortSignal.any([context.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
    try {
      const response = await fetch(origin + "/dispatch", {
        method: "POST", headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json", "Idempotency-Key": request },
        body: JSON.stringify(input), redirect: "error", signal: deadline(4_000),
      })
      check(response.ok, "provider_refused", "The provider rejected this operation.", 409)
      const body = await response.json()
      if (input.method === "describe") {
        const result = parse(capabilities, body)
        check(result.provider === provider, "wrong_provider")
        return result
      }
      check(body.operation === input.body.operation, "wrong_lease")
      if (input.method === "connect") {
        const session = parse(ticket, body)
        if (context.action !== "fleet.preview@1") return { ...session, origin }
        const response = await fetch(origin + "/session", {
          method: "POST", headers: { Authorization: "Bearer " + session.credential },
          redirect: "error", signal: deadline(4500),
        })
        check(response.ok, "preview_unavailable")
        const result = parse(z.strictObject({
          project: id, revision: id, profile, boot: z.int(), device: id, expires: z.int(), operation: id,
          preview: z.strictObject({
            id, instance: id, boot: z.int(), opens: z.int(), name: z.string().max(100), variant: id,
            permissions: z.array(z.string().max(80)).max(64), reason: z.string().max(1000),
          }),
        }), await response.json())
        check(result.operation === session.operation && result.boot === result.preview.boot, "wrong_lease")
        return result
      }
      const result = parse(status, body)
      check(result.org === org && result.actor === context.actor, "wrong_owner")
      return result
    } catch (cause) {
      if (cause instanceof Fault) throw cause
      throw new Fault(503, "unknown_outcome", "The provider did not confirm. Retry to reconcile this request.")
    }
  }
  const catalog = await call({ method: "describe" })
  check(operator.approved.includes(catalog.provider), "unapproved_provider")
  async function dispatch(input, context) {
    if (input.method === "allocate") {
      const { org, actor, operation } = input.body
      const current = await call({ method: "status", body: { org, actor, operation } }, context)
      if (current.state !== "missing") return current
    }
    return call(input, context)
  }
  return host.bind(org, "fleet", provider, dispatch, {
    readOnly: ({ method }) => method === "describe" || method === "status",
    idempotencyKey: ({ method, body }, { effectId }) => {
      if (method === "allocate") return body.operation
      if (["pause", "resume", "restart"].includes(method)) return effectId
      return null
    },
    retryWindowMs: 3_600_000,
  })
}

function routes(ctx) {
  const policy = ctx.rules.fleet
  const routes = policy?.actors?.[ctx.identity.actor]
  check(Array.isArray(routes) && routes.length && routes.every(x => typeof x === "string") &&
    Number.isSafeInteger(policy.budgetCents) && policy.budgetCents >= 0, "no_route")
  return routes
}
function providerAccess(ctx, order) {
  check(order.actor === ctx.identity.actor && routes(ctx).includes(order.provider), "route_revoked")
}
const reference = (order, operation) => ({ operation, org: order.org, actor: order.actor })

function reserve(ctx, operation, spec, provider, inventory) {
  const prior = ctx.get("orders", operation)
  if (prior) {
    providerAccess(ctx, prior.value)
    check(prior.value.digest === fingerprint(spec), "changed_spec", "This revision already has a different requested profile.", 409)
    return prior.value
  }
  check(routes(ctx)[0] === provider && inventory.provider === provider, "route_changed")
  check(spec.seconds <= inventory.maxSeconds &&
    inventory.profiles.some(offered => fingerprint(offered) === fingerprint(spec.profile)), "unsupported_profile")
  if (inventory.previews) check(inventory.previews.some(item => item.project === spec.project && item.revision === spec.revision),
    "unknown_revision", "Choose an available revision.", 409)
  const ceiling = Math.ceil(spec.seconds / 60) * inventory.centsPerMinute
  const ledger = ctx.get("ledger", "usage")
  const usage = ledger?.value ?? { reserved: 0, spent: 0 }
  check(usage.reserved + usage.spent + ceiling <= ctx.rules.fleet.budgetCents, "budget", "Not enough remaining budget.", 409)
  ctx.put("ledger", "usage", ledger?.revision ?? 0, { ...usage, reserved: usage.reserved + ceiling })
  const entry = { ...ctx.identity, ...spec, provider, ceiling, state: "pending", digest: fingerprint(spec) }
  ctx.put("orders", operation, 0, entry)
  return entry
}

function reconcile(ctx, operation, status) {
  const row = current(ctx, "orders", operation)
  providerAccess(ctx, row.value)
  if (closed.includes(row.value.state)) return row.value.status
  check(status.state !== "missing", "unknown_outcome", "Reconcile with the original provider before releasing funds.", 503)
  if (row.value.status?.sequence !== undefined && status.sequence < row.value.status.sequence) return row.value.status
  if (closed.includes(status.state)) {
    const ledger = current(ctx, "ledger", "usage")
    const cost = status.state === "capacity" ? 0 : status.cents
    check(Number.isSafeInteger(cost) && cost >= 0 && cost <= row.value.ceiling, "unverified_cost")
    next(ctx, "ledger", ledger, {
      reserved: ledger.value.reserved - row.value.ceiling, spent: ledger.value.spent + cost,
    })
    if (status.state !== "capacity") ctx.put("usage", operation, 0, {
      member: row.value.member, app: row.value.app, provider: row.value.provider, source: "provider", cents: cost,
    })
  }
  next(ctx, "orders", row, { state: status.state, status })
  return status
}
const transition = (method, title) => provide(title, ref, async (ctx, { operation }) => {
  const order = ctx.atomic(tx => {
    const entry = current(tx, "orders", operation).value
    providerAccess(tx, entry)
    return entry
  })
  if (closed.includes(order.state)) return order.status
  const result = await ctx.invoke(order.provider, { method, body: reference(order, operation) })
  return ctx.atomic(tx => reconcile(tx, operation, result))
}, { only: belongs, cache: method !== "status" })

export const fleet = pack("fleet", {
  catalog: provide("List permitted computer pools", {}, async ctx => {
    const names = ctx.atomic(routes)
    return Promise.all(names.map(provider => ctx.invoke(provider, { method: "describe" })))
  }, { cache: false }),
  obtain: provide("Reserve a preview for this revision", {
    project: id, revision: id, profile, seconds: z.int().min(30).max(3600), after: id.optional(),
  }, async (ctx, spec) => {
    const { org, actor } = ctx.identity
    const intent = [org, actor, spec.project, spec.revision]
    if (spec.after) {
      const prior = ctx.atomic(tx => current(tx, "orders", spec.after).value)
      check(prior.actor === actor && prior.project === spec.project && prior.revision === spec.revision &&
        closed.includes(prior.state), "still_active", "Release this reservation before making another.", 409)
      intent.push(spec.after)
    }
    const operation = fingerprint(intent)
    const previous = ctx.atomic(tx => tx.get("orders", operation)?.value)
    const provider = previous?.provider ?? ctx.atomic(tx => routes(tx)[0])
    const inventory = previous ? null : await ctx.invoke(provider, { method: "describe" })
    const order = ctx.atomic(tx => reserve(tx, operation, spec, provider, inventory))
    if (closed.includes(order.state)) return order.status
    const body = reference(order, operation)
    const { project, revision, profile, seconds } = spec
    const result = await ctx.invoke(provider, order.state === "pending"
      ? { method: "allocate", body: { ...body, project, revision, profile, seconds, ceiling: order.ceiling } }
      : { method: "status", body })
    return ctx.atomic(tx => reconcile(tx, operation, result))
  }, { cache: false }),
  list: fields("Open my existing allocations", {}, ctx => listAll(ctx, "orders").flatMap(({ key, value }) =>
    value.actor === ctx.identity.actor && routes(ctx).includes(value.provider)
      ? [{ operation: key, project: value.project, revision: value.revision, after: value.after, provider: value.provider, state: value.state, profile: value.profile }]
      : [])),
  usage: fields("Read settled computer usage", {}, ctx => listAll(ctx, "usage").filter(row => row.value.member === ctx.identity.member)),
  status: transition("status", "Reconcile the original allocation"),
  pause: transition("pause", "Pause the preview"),
  resume: transition("resume", "Resume the same preview"),
  restart: transition("restart", "Restart the preview"),
  close: transition("release", "Release the preview and reset the computer"),
  cancel: transition("cancel", "Cancel allocation and settle measured use"),
  preview: provide("Open an isolated revision preview", ref, async (ctx, { operation }) => {
    const order = ctx.atomic(tx => {
      const order = current(tx, "orders", operation).value
      providerAccess(tx, order)
      check(order.state === "active" && order.status.expires > tx.now, "inactive")
      return order
    })
    const session = await ctx.invoke(order.provider, { method: "connect", body: reference(order, operation) })
    check(session.revision === order.revision && session.project === order.project && session.boot === order.status.boot, "stale_preview")
    return session
  }, { only: belongs, cache: false }),
  connect: provide("Issue a short-lived connection", ref, async (ctx, { operation }) => {
    const order = ctx.atomic(tx => {
      const order = current(tx, "orders", operation).value
      providerAccess(tx, order)
      check(order.state === "active" && order.status.expires > tx.now, "inactive")
      return order
    })
    return ctx.invoke(order.provider, { method: "connect", body: reference(order, operation) })
  }, { only: belongs, cache: false }),
})
