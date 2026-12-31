import { createHash, verify } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const pin = z.strictObject({ id: name, revision: z.int().positive(), digest: hash })
const subject = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/)
const scope = z.strictObject({
  actor: z.strictObject({ kind: z.literal("person"), organizationId: subject, memberId: subject }),
  provider: pin, consumer: pin, deviceId: subject, helper: name, sha256: hash,
})

function requireAccess(ok) {
  if (!ok) throw new Error("Device preview unavailable")
}

export function deviceSignaturePayload(binding) {
  const { provider, helper, sha256 } = scope.parse(binding)
  return Buffer.from(JSON.stringify(["openwork.device-preview.v1", provider, helper, process.platform, process.arch, sha256]))
}

export function createDevicePreview({ binding, publisher, signature, artifact, approve, authorized, startStandby, signal }) {
  const target = scope.parse(binding)
  requireAccess(target.provider.id !== target.consumer.id && publisher.type === "public" && publisher.asymmetricKeyType === "ed25519")
  requireAccess(artifact instanceof Uint8Array && artifact.byteLength > 0 && artifact.byteLength <= 16 * 1024 * 1024)
  const bytes = Buffer.from(artifact)
  requireAccess(createHash("sha256").update(bytes).digest("hex") === target.sha256 &&
    verify(null, deviceSignaturePayload(target), publisher, signature))
  const lifetime = new AbortController()
  const active = AbortSignal.any([signal, lifetime.signal])
  let status = "inactive"
  let device, preview

  function stop() {
    lifetime.abort()
    status = "stopped"
  }
  active.addEventListener("abort", stop, { once: true })
  active.throwIfAborted()

  async function check(effect) {
    active.throwIfAborted()
    try {
      requireAccess(await authorized(structuredClone(target), effect) === true)
      active.throwIfAborted()
    } catch (error) {
      stop()
      throw error
    }
  }

  async function activate() {
    requireAccess(status === "inactive")
    status = "activating"
    try {
      await check("standby")
      requireAccess(await approve(structuredClone(target), "standby") === true)
      await check("standby")
      active.throwIfAborted()
      device = await startStandby(bytes, active)
      requireAccess(typeof device?.next === "function" && device.closed instanceof Promise)
      device.closed.then(stop, stop)
      await check("standby")
      active.throwIfAborted()
      status = "standby"
    } catch (error) {
      stop()
      throw error
    }
  }

  async function allowPreview() {
    requireAccess(status === "standby")
    const session = new AbortController()
    preview = session
    status = "requesting-preview"
    try {
      await check("watch")
      session.signal.throwIfAborted()
      requireAccess(await approve(structuredClone(target), "watch") === true)
      await check("watch")
      session.signal.throwIfAborted()
      status = "ready"
    } catch (error) {
      if (preview === session) endPreview()
      throw error
    }
  }

  function endPreview() {
    if (!preview) return
    const prior = preview
    preview = undefined
    if (!active.aborted) status = "standby"
    prior.abort()
  }

  async function channel({ actor, provider, consumer, mode, signal: lease }) {
    requireAccess(mode === "watch" && status === "ready" && isDeepStrictEqual(actor, target.actor) &&
      isDeepStrictEqual(provider, target.provider) && isDeepStrictEqual(consumer, target.consumer))
    const session = preview
    const viewing = AbortSignal.any([active, lease, session.signal])
    viewing.throwIfAborted()
    status = "watching"
    viewing.addEventListener("abort", () => { if (preview === session) endPreview() }, { once: true })
    await check("watch")
    viewing.throwIfAborted()
    return {
      signal: viewing,
      async next(request) {
        const frame = AbortSignal.any([viewing, request])
        try {
          await check("watch")
          frame.throwIfAborted()
          const data = await device.next(frame, viewing)
          await check("watch")
          frame.throwIfAborted()
          requireAccess(data instanceof Uint8Array && data.byteLength > 0 && data.byteLength <= 1_048_576)
          return Uint8Array.from(data)
        } catch (error) {
          if (preview === session) endPreview()
          throw error
        }
      },
    }
  }

  return Object.freeze({ activate, allowPreview, endPreview, channel, stop, status: () => status,
    binding: () => structuredClone(target), signal: active })
}
