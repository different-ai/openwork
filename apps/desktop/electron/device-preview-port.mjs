import { isDeepStrictEqual } from "node:util"

export function serveDevicePreview({ port, host, signal, sessionId, request, authorize, safeFrame }) {
  const binding = host.binding()
  const { actor, consumer, provider } = binding
  const channel = "preview"
  const expected = { memberId: actor.memberId, provider, channel, mode: "watch", operation: { op: "open" } }
  const permission = `channel.${provider.id}.${channel}.watch`
  const lease = new AbortController()
  const active = AbortSignal.any([lease.signal, signal, host.signal])
  let view, timer, busy = false

  function close() {
    if (lease.signal.aborted) return
    clearTimeout(timer)
    lease.abort()
    if (port.removeEventListener) port.removeEventListener("message", receive)
    else port.off("message", receive)
    port.off("close", close)
    port.close()
  }
  function renew() {
    clearTimeout(timer)
    timer = setTimeout(close, 30_000)
    timer.unref?.()
  }
  async function current() {
    active.throwIfAborted()
    const allowed = await authorize({ ...structuredClone(binding), sessionId, channel, permission }, active)
    active.throwIfAborted()
    if (allowed !== true) throw new Error("Preview unavailable")
  }
  async function receive({ data }) {
    if (busy || data !== (view ? "next" : "open")) return close()
    busy = true
    renew()
    try {
      await current()
      if (!view) {
        view = await host.channel({ actor, provider, consumer, mode: "watch", signal: active })
        view.signal.throwIfAborted()
        view.signal.addEventListener("abort", close, { once: true })
        await current()
        port.postMessage("ready")
      } else {
        const bytes = await view.next(active)
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 1_048_576 || safeFrame(bytes) !== true) return close()
        await current()
        port.postMessage(bytes)
      }
    } catch { close() }
    finally { busy = false }
  }
  if (active.aborted || typeof sessionId !== "string" || !sessionId.trim() || !isDeepStrictEqual(request, expected) ||
    typeof authorize !== "function" || typeof safeFrame !== "function") {
    close()
    return
  }
  active.addEventListener("abort", close, { once: true })
  port.on("close", close)
  if (port.addEventListener) port.addEventListener("message", receive)
  else port.on("message", receive)
  renew()
  port.start()
  return close
}
