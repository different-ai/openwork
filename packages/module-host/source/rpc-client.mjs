import { encode, decode } from "./wire-client.mjs"

export function remote(call, signature) {
  async function dispatch(args, { signal, requestId = crypto.randomUUID() } = {}) {
    if (typeof call !== "function") throw new Error("This app has no OpenWork service connection.")
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/.test(requestId) || typeof requestId !== "string") {
      throw new TypeError("Use a valid OpenWork request ID.")
    }
    signal?.throwIfAborted()
    const input = encode(signature, args)
    const result = await call(signature.action, input, signal, requestId)
    signal?.throwIfAborted()
    return decode(signature, result)
  }
  return Object.defineProperties((...args) => dispatch(args), {
    [Symbol.for("@openwork/module-host/rpc/1")]: { value: dispatch },
    [Symbol.for("@openwork/module-host/action/1")]: { value: signature.action },
  })
}
