import { randomUUID } from "node:crypto"
import { check, Fault, id, parse, fingerprint, json, name } from "./protocol.mjs"
import { openStorage, resources } from "./storage.mjs"
import { authority } from "./authority.mjs"
import { providers } from "./providers.mjs"

export function createHost({ filename = ":memory:", clock = Date.now, providerTimeoutMs = 30_000 } = {}) {
  const store = openStorage(filename)
  const { db, transact, audit } = store
  const access = authority(store, clock)
  const registry = new Map()
  const policies = new Map()
  const services = providers(store, clock, providerTimeoutMs)
  let closed = false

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
      services.revalidate()
    }
  }

  function discover(secret, external = true) {
    const { allowed, memberActions, identity, expires } = access.resolve(secret)
    return { identity, expires, operations: allowed.flatMap(action => {
      const op = registry.get(action)
      return op && (!external || op.visibility === "external") && (!op.discover || op.discover(identity, allowed, memberActions))
        ? [structuredClone(op.description)] : []
    }) }
  }

  async function invoke(secret, action, raw, request = randomUUID(), external = false, { signal } = {}, parents = []) {
    check(!closed, "closed")
    check(!signal?.aborted, "cancelled")
    parse(name, action)
    parse(id, request)
    let identity, input, generation, lease
    const op = registry.get(action)
    const report = error => {
      if (!closed && identity) audit(identity, action, request, error instanceof Fault ? error.code : "failed", clock())
      throw error
    }
    try {
      const grant = access.resolve(secret, action, raw, request, actor => { identity = actor })
      generation = grant.generation
      check(op && (!external || op.visibility === "external"), "unavailable", "This operation is unavailable.", 404)
      if (op.discover) check(op.discover(identity, grant.allowed, grant.memberActions), "access_denied")
      input = parse(op.input, raw)
    } catch (error) { report(error) }
    const { org, actor, app } = identity
    const key = [org, actor, app, action, request]
    const revision = op.receiptRevision?.(identity) ?? op.revision
    const hash = generation + ":" + fingerprint(revision ? ["functions:1", revision, input] : input)
    const pinnedRules = new Map()
    function checkReceipt(record) {
      check(record.input.includes(":"), "reconciliation_required", "This request predates authority tracking. Check the original outcome.", 409)
      check(record.input.startsWith(generation + ":"), "grant_retired", "Access changed. Check the original outcome.", 409)
      check(record.input === hash, "request_conflict", "This request used different inputs.", 409)
    }
    let open = true
    function verify() {
      check(!closed, "closed")
      check(open && registry.get(action) === op, "uninstalled")
      const grant = access.resolve(secret, action, raw, request)
      check(grant.generation === generation, "grant_retired")
      for (const [key, rule] of pinnedRules) check(policies.get(key) === rule, "policy_denied")
      return grant
    }
    const primary = { action, request, input, op }
    const calls = []
    const context = (writable, fn, target = primary) => {
      const { settings, allowed, now, expires } = verify()
      lease?.checkLease()
      check(!signal?.aborted, "cancelled")
      const { op, action, input, request } = target
      const enforce = new Set([...(settings.required[action] ?? []), ...(op.policy ? [op.policy] : [])])
      for (const policy of enforce) {
        const rule = policies.get(policy)
        check(rule && rule.evaluate({ actor: identity, action, now, input: structuredClone(input), rules: settings.rules }) === true,
          "policy_denied", "A required organization rule denied this operation.")
        pinnedRules.set(policy, rule)
      }
      let live = true
      const state = resources(db, op.owner, identity, writable, now, () => open && live)
      const ctx = Object.freeze({ ...state, identity, now, request, action, rules: settings.rules,
        can: scope => allowed.includes(scope) && registry.has(scope) })
      try {
        if (op.authorize) check(op.authorize({ ...ctx, put: undefined }, op.contextOnly ? undefined : input) === true, "access_denied")
        return fn(ctx, { settings, allowed, now, expires })
      } finally { live = false }
    }
    function recheck(dependencies) {
      for (const entry of dependencies) {
        const child = registry.get(entry.action)
        check(child && op.dependencies.includes(entry.action), "unavailable")
        const grant = access.resolve(secret, entry.action, entry.input, entry.request)
        check(!child.discover || child.discover(identity, grant.allowed, grant.memberActions), "access_denied")
        const needsInput = (child.authorize && !child.contextOnly) || child.policy || grant.settings.required[entry.action]?.length
        if (needsInput) check(Object.hasOwn(entry, "input"), "policy_denied")
        context(false, () => {}, { ...entry, op: child })
      }
    }
    const replay = () => {
      if (!op.cache) return
      const record = db.prepare("SELECT * FROM results WHERE org=? AND actor=? AND app=? AND operation=? AND request=?").get(...key)
      if (!record) return
      checkReceipt(record)
      const saved = JSON.parse(record.output)
      if (!op.revision) return { value: saved }
      recheck(saved.calls)
      return { value: saved.value }
    }
    const commit = (value, now) => {
      check(value !== undefined && !(value instanceof Promise), "invalid_result", "The operation did not return a result.", 500)
      if (op.cache) db.prepare("INSERT INTO results VALUES(?,?,?,?,?,?,?)").run(...key, hash, json(op.revision ? { value, calls } : value))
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

      const start = transact(() => context(false, (ctx, grant) => {
        const result = replay()
        if (result) return result
        db.prepare("INSERT OR IGNORE INTO intents VALUES(?,?,?,?,?,?)").run(...key, hash)
        const intent = db.prepare("SELECT input FROM intents WHERE org=? AND actor=? AND app=? AND operation=? AND request=?").get(...key)
        checkReceipt(intent)
        const work = services.acquire({ ...grant, key, identity, op, action, request, signal, verify })
        audit(identity, action, request, "started", ctx.now)
        return work
      }))
      if ("value" in start) return start.value
      if (start.wait) {
        await start.wait()
        verify()
        return transact(() => context(false, () => {
          const result = replay()
          check(result, "reconciliation_required", "The original request was not confirmed.", 409)
          return result.value
        }))
      }
      lease = start
      const checkGrant = () => context(false, ctx => ctx.now)
      const finalizers = []
      let pending = 0
      const providerContext = Object.freeze({
        identity, action, request, signal: lease.signal, deadline: lease.deadline,
        invoke: (binding, payload) => lease.invoke(binding, payload, checkGrant),
        atomic: fn => {
          lease.checkLease()
          return transact(() => context(true, ctx => fn(ctx)))
        },
        check: checkGrant,
        beforeCommit(fn) {
          checkGrant()
          check(typeof fn === "function", "invalid_finalizer")
          finalizers.push(fn)
        },
        async call(dependency, input, step) {
          checkGrant()
          check(op.dependencies?.includes(dependency), "undeclared_dependency")
          check(parents.length < 8 && dependency !== action && !parents.includes(dependency), "cyclic_call")
          const key = [action, request, dependency]
          if (step !== undefined) key.push(parse(id, step))
          pending++
          try {
            const child = registry.get(dependency)
            const requestId = fingerprint(key)
            const value = await invoke(secret, dependency, input, requestId, false,
              { signal: lease.signal }, [...parents, action])
            checkGrant()
            if (op.revision) {
              check(registry.get(dependency) === child, "uninstalled")
              const needsInput = (child.authorize && !child.contextOnly) || child.policy || verify().settings.required[dependency]?.length
              calls.push({ action: dependency, request: requestId, ...(needsInput && { input: parse(child.input, input) }) })
            }
            return value
          } finally { pending-- }
        },
      })
      return await lease.run(async () => {
        checkGrant()
        const result = await op.handler(providerContext, input)
        checkGrant()
        check(!pending, "pending_call", "Await all dependent calls before returning.", 409)
        return transact(() => context(true, ctx => {
          recheck(calls)
          for (const fn of finalizers) check(fn(ctx) === undefined, "invalid_finalizer")
          lease.confirm(ctx.now)
          return commit(result, ctx.now)
        }))
      })
    } catch (error) {
      if (lease?.signal.aborted && !closed) {
        try { verify() } catch (reason) { report(reason) }
      }
      report(error)
    } finally {
      open = false
    }
  }

  const update = fn => (...args) => {
    const result = fn(...args)
    services.revalidate()
    return result
  }
  return {
    register, discover, invoke, bind: services.bind, drainAudit: store.drainAudit,
    close() {
      if (closed) return
      closed = true
      services.close()
      store.close()
    },
    configure: update(access.organization), account: update(access.account), install: update(access.install),
    issue: access.issue, revoke: update(access.revoke),
    propose: (...args) => transact(() => access.propose(...args)),
    review: update((...args) => transact(() => access.review(...args))),
    policy(key, rule) {
      parse(id, key)
      check(typeof rule === "function", "invalid_policy")
      const entry = { evaluate: rule }
      policies.set(key, entry)
      services.revalidate()
      return () => {
        if (policies.get(key) === entry) policies.delete(key)
        services.revalidate()
      }
    },
  }
}
