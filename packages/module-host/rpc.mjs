const invoke = Symbol.for("@openwork/module-host/rpc/1")

export function withRequest(fn, { signal, requestId }) {
  if (typeof fn?.[invoke] !== "function") throw new TypeError("Use withRequest on an imported server function.")
  const action = Symbol.for("@openwork/module-host/action/1")
  return Object.defineProperty((...args) => fn[invoke](args, { signal, requestId }), action, { value: fn[action] })
}
