import { randomBytes, randomUUID } from "node:crypto"
import { z } from "zod"
import { reviewDescriptor, validated } from "@openwork/module-host/backend"

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const id = z.uuidv4()
const input = z.record(z.string(), z.unknown())
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("invoke"), id, requestId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/), name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/), input }),
  z.strictObject({ op: z.literal("open"), id, channel: slug, mode: z.enum(["watch", "control"]) }),
  z.strictObject({ op: z.literal("next"), id, handle: id }),
  z.strictObject({ op: z.literal("send"), id, handle: id, input }),
  z.strictObject({ op: z.literal("close"), id, handle: id }),
])

export function serveLocalBackend({ port, signal, scope, service, descriptor: raw, descriptorDigest, offers, authorize, reserve, safe, allowSelf = false }) {
  scope = structuredClone(scope)
  offers = structuredClone(offers)
  const descriptor = reviewDescriptor(raw)
  if (descriptor.digest !== descriptorDigest || descriptor.descriptor.id !== scope.provider.id ||
      scope.actor.kind !== "person" || scope.actor.organizationId !== scope.organizationId ||
      (!allowSelf && scope.provider.id === scope.consumer.id) || typeof authorize !== "function" || typeof reserve !== "function" || typeof safe !== "function") throw new Error("Local service unavailable")
  const life = new AbortController()
  const active = AbortSignal.any([life.signal, signal])
  const leases = new Map()
  const requests = new Set()
  let timer

  function renew() {
    clearTimeout(timer)
    timer = setTimeout(close, 30_000)
    timer.unref?.()
  }

  async function check(permission) {
    active.throwIfAborted()
    if (await authorize(structuredClone({ ...scope, permission }), active) !== true) throw new Error("Local service unavailable")
    active.throwIfAborted()
  }
  async function closeLease(handle) {
    const lease = leases.get(handle)
    if (!lease) return
    leases.delete(handle)
    lease.abort.abort()
    await service.channel({ ...lease.base, operation: { op: "close" } }).catch(() => {})
  }
  function close() {
    if (life.signal.aborted) return
    clearTimeout(timer)
    life.abort()
    for (const handle of leases.keys()) void closeLease(handle)
    if (port.removeEventListener) port.removeEventListener("message", receive)
    else port.off("message", receive)
    port.off("close", close)
    port.close()
  }
  async function run(call) {
    if (call.op === "invoke") {
      const fn = descriptor.descriptor.functions.find(entry => entry.name === call.name)
      const selfCall = allowSelf && scope.provider.id === scope.consumer.id
      if (!fn || (!selfCall && !offers.functions?.includes(call.name))) throw new Error("Unavailable")
      const permission = `service.${scope.provider.id}.${call.name}`
      await check(permission)
      const actual = reviewDescriptor(await service.describe({ signal: active }))
      if (actual.digest !== descriptorDigest) throw new Error("Unavailable")
      const input = validated(fn.input, call.input)
      if (await reserve(structuredClone({ ...scope, name: fn.name, requestId: call.requestId, input }), active) !== true) throw new Error("Unavailable")
      await check(permission)
      const output = await service.invoke({ protocol: descriptor.descriptor.protocol, id: descriptor.descriptor.id,
        revision: descriptor.descriptor.revision, name: fn.name, input,
        requestId: call.requestId, permissions: fn.permissions,
        actor: { ...scope.actor, installationId: scope.provider.id, actorId: scope.actor.memberId } }, { signal: active })
      await check(permission)
      const result = validated(fn.output, output, true)
      if (safe(result) !== true) throw new Error("Unavailable")
      return result
    }
    if (call.op === "open") {
      const offer = offers.channels?.find(item => item.id === call.channel)
      if (!offer || (call.mode === "control" && !offer.control) || leases.size >= 16) throw new Error("Unavailable")
      const permission = `channel.${scope.provider.id}.${call.channel}.${call.mode}`
      if (call.mode === "control") await check(`channel.${scope.provider.id}.${call.channel}.watch`)
      await check(permission)
      const actual = reviewDescriptor(await service.describe({ signal: active }))
      if (actual.digest !== descriptorDigest) throw new Error("Unavailable")
      const handle = randomUUID()
      const lease = { base: { protocol: "openwork.channel.v1", provider: scope.provider, consumer: scope.consumer,
        actor: scope.actor, channel: call.channel, mode: call.mode, lease: randomBytes(32).toString("hex") },
        permission, abort: new AbortController(), reading: false, writing: false, sequence: 0 }
      leases.set(handle, lease)
      try {
        const result = await service.channel({ ...lease.base, operation: { op: "open" } }, { signal: active })
        if (!result || result.ok !== true || Object.keys(result).length !== 1) throw new Error("Unavailable")
        if (call.mode === "control") await check(`channel.${scope.provider.id}.${call.channel}.watch`)
        await check(permission)
        return { handle }
      } catch (error) { await closeLease(handle); throw error }
    }
    const lease = leases.get(call.handle)
    if (!lease) throw new Error("Unavailable")
    if (call.op === "close") { await closeLease(call.handle); return { ok: true } }
    const writing = call.op === "send"
    if ((writing && (lease.base.mode !== "control" || lease.writing)) || (!writing && lease.reading)) throw new Error("Unavailable")
    if (writing) lease.writing = true
    else lease.reading = true
    try {
      if (lease.base.mode === "control") await check(`channel.${scope.provider.id}.${lease.base.channel}.watch`)
      await check(lease.permission)
      const operation = writing ? { op: "send", sequence: ++lease.sequence, input: call.input } : { op: "next" }
      const result = await service.channel({ ...lease.base, operation }, { signal: AbortSignal.any([active, lease.abort.signal]) })
      if (lease.base.mode === "control") await check(`channel.${scope.provider.id}.${lease.base.channel}.watch`)
      await check(lease.permission)
      if (writing) {
        if (!result || result.ok !== true || Object.keys(result).length !== 1) throw new Error("Unavailable")
      } else if (!(result instanceof Uint8Array) || !result.length || result.length > 1_048_576) throw new Error("Unavailable")
      if (safe(result) !== true) throw new Error("Unavailable")
      return result
    } catch (error) { await closeLease(call.handle); throw error }
    finally { if (writing) lease.writing = false; else lease.reading = false }
  }
  async function receive(event) {
    let call, added = false
    try {
      if (Buffer.byteLength(JSON.stringify(event.data)) > 1_048_576) throw new Error("Unavailable")
      call = request.parse(event.data)
      if (requests.has(call.id) || requests.size >= 32) throw new Error("Unavailable")
      requests.add(call.id)
      added = true
      renew()
      const result = await run(call)
      active.throwIfAborted()
      port.postMessage({ id: call.id, result })
    } catch {
      if (call && !active.aborted) port.postMessage({ id: call.id, error: "unavailable" })
      else close()
    } finally { if (added) requests.delete(call.id) }
  }
  if (active.aborted) { close(); return close }
  active.addEventListener("abort", close, { once: true })
  port.on("close", close)
  if (port.addEventListener) port.addEventListener("message", receive)
  else port.on("message", receive)
  renew()
  port.start()
  return close
}
