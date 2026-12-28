import { randomUUID } from "node:crypto"
import { check, Fault, id, parse, fingerprint, json, name } from "./protocol.mjs"
import { openStorage, resources } from "./storage.mjs"
import { authority } from "./authority.mjs"

export function createHost({ filename = ":memory:", clock = Date.now } = {}) {
  const store = openStorage(filename)
  const { db, transact, audit } = store
  const access = authority(store, clock)
  const registry = new Map()
  const policies = new Map()
  const services = new Map()

  function register(pack) {
    const owner = parse(id, pack.id)
    const entries = pack.operations
    check(entries.length > 0, "no_operations")
    const names = entries.map(op => op.description.action)
    check(new Set(names).size === entries.length && names.every(action => action.startsWith(owner + ".") && !registry.has(action)), "ambiguous")
    const installed = entries.map(op => ({ ...op, owner }))
    for (const op of installed) registry.set(op.description.action, op)
    return () => {
      for (const op of installed) {
        if (registry.get(op.description.action) === op) registry.delete(op.description.action)
      }
    }
  }

  function discover(secret, external = true) {
    const { allowed, identity, expires } = access.resolve(secret)
    return { identity, expires, operations: allowed.flatMap(action => {
      const op = registry.get(action)
      return op && (!external || op.visibility === "external") ? [structuredClone(op.description)] : []
    }) }
  }

  async function invoke(secret, action, raw, request = randomUUID(), external = false, parents = []) {
    parse(name, action)
    parse(id, request)
    let identity, input
    const op = registry.get(action)
    const report = error => {
      if (identity) audit(identity, action, request, error instanceof Fault ? error.code : "failed", clock())
      throw error
    }
    try {
      access.resolve(secret, action, raw, request, actor => { identity = actor })
      check(op && (!external || op.visibility === "external"), "unavailable", "This operation is unavailable.", 404)
      input = parse(op.input, raw)
    } catch (error) { report(error) }
    const { org, actor, app } = identity
    const key = [org, actor, app, action, request]
    const hash = fingerprint(input)
    let open = true
    function authorize() {
      check(open && registry.get(action) === op, "uninstalled")
      const { settings, allowed, now } = access.resolve(secret, action, raw, request)
      const enforce = new Set([...(settings.required[action] ?? []), ...(op.policy ? [op.policy] : [])])
      for (const policy of enforce) {
        const rule = policies.get(policy)
        check(rule && rule({ actor: identity, action, now, input: structuredClone(input), rules: settings.rules }) === true,
          "policy_denied", "A required organization rule denied this operation.")
      }
      return { settings, allowed, now }
    }
    const context = (writable, fn) => {
      const { settings, allowed, now } = authorize()
      let live = true
      const state = resources(db, op.owner, identity, writable, now, () => open && live)
      const ctx = Object.freeze({ ...state, identity, now, request, action, rules: settings.rules,
        can: scope => allowed.includes(scope) && registry.has(scope) })
      try {
        if (op.authorize) check(op.authorize({ ...ctx, put: undefined }, input) === true, "access_denied")
        return fn(ctx)
      } finally { live = false }
    }
    const replay = () => {
      if (!op.cache) return
      const record = db.prepare("SELECT * FROM results WHERE org=? AND actor=? AND app=? AND operation=? AND request=?").get(...key)
      if (!record) return
      check(record.input === hash, "request_conflict", "Use a new request ID after changing an input.", 409)
      return { value: JSON.parse(record.output) }
    }
    const commit = (value, now) => {
      check(value !== undefined && !(value instanceof Promise), "invalid_result", "The operation did not return a result.", 500)
      if (op.cache) db.prepare("INSERT INTO results VALUES(?,?,?,?,?,?,?)").run(...key, hash, json(value))
      audit(identity, action, request, "succeeded", now)
      return value
    }
    try {
      if (op.effect !== "provider") return transact(() => context(op.effect === "write", ctx => {
        if (op.effect === "write") {
          const result = replay()
          if (result) return result.value
          return commit(op.handler(ctx, input), ctx.now)
        }
        const result = op.handler(ctx, input)
        audit(identity, action, request, "read", ctx.now)
        return result
      }))

      const start = transact(() => context(false, ctx => {
        const result = replay()
        if (result) return result
        db.prepare("INSERT OR IGNORE INTO intents VALUES(?,?,?,?,?,?)").run(...key, hash)
        const intent = db.prepare("SELECT input FROM intents WHERE org=? AND actor=? AND app=? AND operation=? AND request=?").get(...key)
        check(intent.input === hash, "request_conflict", "Retry with the original input or start a new request.", 409)
        audit(identity, action, request, "started", ctx.now)
      }))
      if (start) return start.value
      const invokeProvider = (binding, payload) => {
        const now = context(false, ctx => ctx.now)
        const service = services.get(json([org, op.owner, binding]))
        check(service, "binding_missing", "A required service is unavailable.", 503)
        return service(structuredClone(payload), Object.freeze({ ...identity, action, request, now }))
      }
      const checkpoint = fn => transact(() => context(true, fn))
      const result = await op.handler(Object.freeze({
        identity, action, request, invoke: invokeProvider, atomic: checkpoint, check: () => authorize().now,
        async call(dependency, input) {
          authorize()
          check(op.dependencies?.includes(dependency), "undeclared_dependency")
          check(parents.length < 8 && dependency !== action && !parents.includes(dependency), "cyclic_call")
          const value = await invoke(secret, dependency, input, fingerprint([action, request, dependency]), false, [...parents, action])
          authorize()
          return value
        },
      }), input)
      return transact(() => context(true, ctx => replay()?.value ?? commit(result, ctx.now)))
    } catch (error) { report(error) } finally {
      open = false
    }
  }

  return {
    register, discover, invoke, close: store.close, drainAudit: store.drainAudit,
    configure: access.organization, account: access.account, install: access.install,
    issue: access.issue, revoke: access.revoke,
    propose: (...args) => transact(() => access.propose(...args)),
    review: (...args) => transact(() => access.review(...args)),
    policy(key, rule) {
      parse(id, key)
      policies.set(key, rule)
      return () => { if (policies.get(key) === rule) policies.delete(key) }
    },
    bind(org, owner, name, provider) {
      const key = json([parse(id, org), parse(id, owner), parse(id, name)])
      services.set(key, provider)
      return () => { if (services.get(key) === provider) services.delete(key) }
    },
  }
}
