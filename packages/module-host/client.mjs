export class OperationError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function connect(origin, credential, transport = fetch) {
  const url = new URL(origin)
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Use a secure service origin.")
  const lifetime = new AbortController()
  async function send(path, data, signal) {
    const combined = AbortSignal.any([lifetime.signal, AbortSignal.timeout(35_000), ...(signal ? [signal] : [])])
    const response = await transport(url.origin + "/v1/" + path, {
      signal: combined, redirect: "error", credentials: "omit", cache: "no-store",
      method: data ? "POST" : "GET",
      headers: { Authorization: "Bearer " + credential, ...(data ? { "Content-Type": "application/json" } : {}) },
      body: data && JSON.stringify(data),
    })
    const value = await response.json()
    combined.throwIfAborted()
    if (!response.ok) throw new OperationError(response.status, value.code, value.message)
    return value
  }
  function call(action, input = {}, { request = crypto.randomUUID(), signal } = {}) {
    return send("call", { action, input, request }, signal)
  }
  function follow(action, input, update, error, { interval = 750, cursor = 0 } = {}) {
    const subscription = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, subscription.signal])
    let timer
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
    const poll = async () => {
      try {
        const page = await call(action, { ...input, cursor }, { signal })
        if (signal.aborted) return
        if (Number.isSafeInteger(page.cursor) && page.cursor >= cursor) cursor = page.cursor
        update(page)
        if (!signal.aborted) timer = setTimeout(poll, interval)
      } catch (reason) { if (!signal.aborted) error(reason) }
    }
    void poll()
    return () => subscription.abort()
  }
  return Object.freeze({ discover: signal => send("actions", undefined, signal), call, follow, close: () => lifetime.abort() })
}
