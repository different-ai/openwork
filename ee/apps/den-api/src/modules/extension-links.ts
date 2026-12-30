import { randomUUID } from "node:crypto"
import { actionFor } from "@openwork/module-host/backend"
import { sha256, CHANNEL_FRAME_LIMIT, CHANNEL_FRAME_TYPE, type ChannelRequest, type ServiceInvocation } from "@openwork/types/extensions"
import { z } from "zod"
import { providerBinding } from "./extension-backend.js"
import {
  InstallationError, linkedInstallations, type Principal, type Reference,
} from "./extension-registry.js"

function denied(): never {
  throw new InstallationError(403, "forbidden")
}

async function link(principal: Principal, ref: Reference, request: ChannelRequest | ServiceInvocation, permissions: string[]) {
  const { actor } = principal
  const { provider, memberId } = request
  if (memberId !== actor.memberId || ref.id === provider.id) return denied()
  const pair = await linkedInstallations(principal, ref, provider)
  const { release: consumer } = pair.consumer
  if (!permissions.every(key => consumer.servicePermissions?.includes(key))) return denied()
  const { release } = pair.provider
  const offers = release.backend?.provides
  if (!offers) return denied()
  const binding = (() => {
    try {
      return providerBinding(release, actor.organizationId, provider.digest, { id: ref.id, digest: ref.digest, permissions })
    } catch {
      return denied()
    }
  })()
  async function current() {
    if (!await pair.current() || !binding.current()) return denied()
    return true
  }
  return { binding, current, offers, invoke: pair.invoke }
}

export async function callShared(principal: Principal, ref: Reference, request: ServiceInvocation, signal: AbortSignal) {
  const { provider, name, input, request: id } = request
  const { offers, current, invoke } = await link(principal, ref, request, ["service." + provider.id + "." + name])
  if (!offers.functions?.includes(name)) return denied()
  const action = actionFor(provider.id, name)
  // Keep the provider's input/output schema, actor, cancellation and write reservation.
  return invoke({ action, request: id, input }, signal, current)
}

const ack = z.strictObject({ ok: z.literal(true) })

export async function channelOperation(principal: Principal, ref: Reference, request: ChannelRequest, signal: AbortSignal, stream = false) {
  const { provider, channel, mode, operation } = request
  if (operation.op === "send" && mode !== "control") return denied()
  const key = "channel." + provider.id + "." + channel + "."
  const permissions = [key + "watch", ...(mode === "control" ? [key + "control"] : [])]
  const { offers, binding, current } = await link(principal, ref, request, permissions)
  const offer = offers.channels?.find(entry => entry.id === channel)
  if (!offer || (mode === "control" && !offer.control)) return denied()
  const { organizationId, memberId } = principal.actor
  const id = operation.op === "open" ? randomUUID() : operation.id
  // Den instances are stateless. The provider sees only a scoped opaque lease
  // key. Reusing a browser-side ID in a different session, mode or release misses.
  const identity = (item: Reference) => [item.id, item.revision, item.digest]
  const lease = await sha256(JSON.stringify([
    organizationId, memberId, principal.sessionId, identity(ref), identity(provider), channel, mode, id,
  ]))
  const op = operation.op === "send"
    ? { op: operation.op, sequence: operation.sequence, input: operation.input }
    : { op: operation.op }
  const call = {
    protocol: "openwork.channel.v1", lease, mode, channel, provider, consumer: ref,
    actor: { organizationId, memberId, kind: "person" }, operation: op,
  }
  try {
    if (operation.op === "open") await binding.verify(signal)
    await current()
    signal.throwIfAborted()
    if (stream && operation.op === "next") {
      return frames(signal, current, async active => {
        const data = await binding.service.channel(call, { signal: active })
        if (!(data instanceof Uint8Array) || !data.byteLength || data.byteLength > CHANNEL_FRAME_LIMIT || !binding.safe(data)) return denied()
        return data
      })
    }
    const data = await binding.service.channel(call, { signal })
    await current()
    signal.throwIfAborted()
    if (!binding.safe(data)) return denied()
    if (operation.op === "next") {
      if (!(data instanceof Uint8Array) || !data.byteLength || data.byteLength > CHANNEL_FRAME_LIMIT) throw new Error()
      return new Response(new Uint8Array(data), { headers: {
        "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      } })
    }
    ack.parse(data)
    return operation.op === "open" ? { id } : { ok: true }
  } catch (error) {
    if (error instanceof InstallationError) throw error
    throw new InstallationError(502, "backend_unavailable")
  }
}

// A zero-length final record permits another read on the same lease. EOF
// without that marker means a failure. Never replay control messages.
function frames(signal: AbortSignal, current: () => Promise<boolean>, next: (signal: AbortSignal) => Promise<Uint8Array>) {
  const local = new AbortController()
  const active = AbortSignal.any([signal, local.signal])
  const end = Date.now() + 25_000
  let sent = 0
  let checking = false
  let finished = false
  let timer: ReturnType<typeof setInterval>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      active.addEventListener("abort", () => {
        clearInterval(timer)
        // EOF without a marker withdraws the view. Do not turn a normal
        // navigation or a revoked grant into an upstream HTTP exception.
        if (!finished) controller.close()
        finished = true
      }, { once: true })
      // Recheck even while a provider is slow or the reader is backpressured.
      timer = setInterval(async () => {
        if (checking) return local.abort()
        checking = true
        try {
          if (!await current()) local.abort()
        } catch { local.abort() }
        finally { checking = false }
      }, 1000)
    },
    async pull(controller) {
      try {
        if (Date.now() >= end || sent >= 8 * CHANNEL_FRAME_LIMIT) {
          clearInterval(timer)
          finished = true
          controller.enqueue(new Uint8Array(4))
          controller.close()
          return
        }
        const started = Date.now()
        const frame = await next(active)
        if (!sent) await current()
        active.throwIfAborted()
        const record = new Uint8Array(4 + frame.byteLength)
        new DataView(record.buffer).setUint32(0, frame.byteLength)
        record.set(frame, 4)
        sent += record.byteLength
        controller.enqueue(record)
        // Bound request amplification if a provider produces frames in a tight loop.
        const delay = started + 50 - Date.now()
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      } catch { local.abort() }
    },
    cancel() { finished = true; local.abort() },
  }, { highWaterMark: 0 })
  return new Response(body, { headers: {
    "Content-Type": CHANNEL_FRAME_TYPE, "Cache-Control": "private, no-store, no-transform",
    "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff",
  } })
}
