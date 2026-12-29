const invoke = Symbol.for("@openwork/module-host/rpc/1")

export function withRequest(fn, { signal, requestId }) {
  if (typeof fn?.[invoke] !== "function") throw new TypeError("Use withRequest on an imported server function.")
  return (...args) => fn[invoke](args, { signal, requestId })
}
