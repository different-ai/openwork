import { fingerprint, parse, Fault } from "../../../packages/module-host/index.mjs"
import { listAll, id, z, check, fields, provide, pack, current, next } from "./contracts.mjs"

const modes = ["chat", "guide", "correct", "voice", "ocr", "embed"]
const cents = z.int().nonnegative().max(100_000_000)
const route = z.strictObject({
  name: id, access: z.enum(["private", "redacted"]), purpose: z.array(z.enum(modes)),
  cents, economy: z.boolean().default(false),
})
const rules = z.strictObject({
  privateOnly: z.boolean(), cap: cents, preferEconomyAt: cents,
  routes: z.array(route).min(1).max(32),
})
const receipt = z.strictObject({
  operation: id, result: z.union([z.string().max(32768), z.array(z.number()).max(4096)]), cents,
})

export function redact(text) {
  const output = text
    .replace(/\[private\][\s\S]*?\[\/private\]/gi, "[removed]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:\d[\s.-]?){9,15}\b/g, "[number]")
  check(!/\[\/?private\]|@/i.test(output), "redaction_failed", "Remove sensitive data before sending.")
  return output
}

function allowed(policy, mode) {
  return policy.routes.filter(route => route.purpose.includes(mode)
    && (!policy.privateOnly || route.access === "private")
    && (!["voice", "ocr"].includes(mode) || route.access === "private"))
}

function reserve(ctx, mode, operation, input) {
  const policy = parse(rules, ctx.rules.gateway)
  const { member, app, actor } = ctx.identity
  const hold = ctx.get("charges", operation)
  const eligible = allowed(policy, mode)
  const budget = ctx.get("budget", member)
  const balance = budget?.value ?? { spent: 0, reserved: 0 }
  if (hold) {
    check(hold.value.hash === fingerprint(input), "changed_input")
    check(eligible.some(r => fingerprint(r) === fingerprint(hold.value.route)), "route_revoked")
    return hold.value.route
  }
  const committed = balance.spent + balance.reserved
  check(eligible.length, "no_destination", "No permitted provider is available.")
  const candidates = eligible.filter(route => committed + route.cents <= policy.cap)
  check(candidates.length, "budget", "This request would exceed the member's hard limit.", 409)
  const preferred = candidates.find(r => r.economy === (committed >= policy.preferEconomyAt)) ?? candidates[0]
  if (preferred.access === "redacted") redact(input.text)
  ctx.put("budget", member, budget?.revision ?? 0, { ...balance, reserved: balance.reserved + preferred.cents })
  ctx.put("charges", operation, 0, { member, app, actor, route: preferred, mode, hash: fingerprint(input), status: "pending" })
  return preferred
}

function settle(ctx, operation, reply) {
  const charge = current(ctx, "charges", operation)
  const { member, route } = charge.value
  check(reply.operation === operation && reply.cents <= route.cents, "invalid_receipt")
  if (charge.value.status === "settled") return
  const balance = current(ctx, "budget", member)
  next(ctx, "charges", charge, { status: "settled", cents: reply.cents })
  next(ctx, "budget", balance, { reserved: balance.value.reserved - route.cents, spent: balance.value.spent + reply.cents })
}

function model(mode) {
  const input = ["voice", "ocr"].includes(mode)
    ? { media: z.string().regex(/^[A-Za-z0-9+/]+=*$/).max(mode === "voice" ? 900_000 : 300_000) }
    : { text: z.string().min(1).max(16_384) }
  return provide("Use " + mode + " with member limits", input, async (ctx, source) => {
    const operation = fingerprint([ctx.identity, ctx.action, ctx.request])
    const route = ctx.atomic(tx => reserve(tx, mode, operation, source))
    const payload = route.access === "redacted" ? { text: redact(source.text) } : source
    const reply = parse(receipt, await ctx.invoke(route.name, { operation, mode, payload, ceiling: route.cents, access: route.access }))
    check(mode === "embed" ? Array.isArray(reply.result) : typeof reply.result === "string", "invalid_receipt")
    ctx.atomic(tx => settle(tx, operation, reply))
    return { result: reply.result, operation, provider: route.name, cents: reply.cents }
  }, { contextOnly: true, only: ctx => {
    const prior = ctx.get("charges", fingerprint([ctx.identity, ctx.action, ctx.request]))
    if (prior) check(allowed(parse(rules, ctx.rules.gateway), mode).some(route => fingerprint(route) === fingerprint(prior.value.route)),
      "route_revoked", "The provider is no longer permitted.")
    return true
  } })
}

export const gateway = pack("gateway", {
  ...Object.fromEntries(modes.map(mode => [mode, model(mode)])),
  usage: fields("Review my usage and reservations", {}, ctx => {
    const member = ctx.identity.member
    const budget = ctx.get("budget", member)?.value ?? { spent: 0, reserved: 0 }
    const charges = listAll(ctx, "charges").filter(row => row.value.member === member).map(({ key, value }) => ({
      operation: key, member, app: value.app, actor: value.actor, provider: value.route.name,
      status: value.status, cents: value.cents, mode: value.mode,
    }))
    return { ...budget, charges }
  }),
})

export function bindModel(host, org, name, { origin, token, access, deduplication }) {
  const url = new URL(origin)
  check(url.origin === origin && (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")), "invalid_endpoint")
  return host.bind(org, "gateway", name, async ({ operation, mode, payload, ceiling, access: requested }, context) => {
    check(access === requested, "route_mismatch")
    if (access === "redacted") check(typeof payload.text === "string" && redact(payload.text) === payload.text, "redaction_required")
    try {
      const response = await fetch(origin + "/v1/" + mode, {
        method: "POST", redirect: "error", signal: AbortSignal.any([context.signal, AbortSignal.timeout(8_000)]),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": operation },
        body: JSON.stringify({ operation, ceiling, ...payload }),
      })
      if (!response.ok) throw new Error()
      return parse(receipt, await response.json())
    } catch { throw new Fault(503, "provider_unavailable", "The provider has not confirmed this request. Check its status before trying again.") }
  }, deduplication ? {
    generation: fingerprint([origin, access, parse(id, deduplication.generation)]),
    retryWindowMs: deduplication.retryWindowMs,
    idempotencyKey: ({ operation }) => operation,
  } : undefined)
}
