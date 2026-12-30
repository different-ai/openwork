import { randomUUID } from "node:crypto"
import { check, Fault, fingerprint, id, json, parse } from "./protocol.mjs"

const uncertain = "The original provider must confirm this request before it can be repeated."
const changed = "The original service binding is no longer active."
const serviceKey = (org, owner, binding) => json([org, owner, binding])

export function providers({ db, transact }, clock, timeout) {
  check(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 300_000, "invalid_lease")
  const services = new Map()
  const active = new Map()
  let revision = 0

  function retire(service) {
    if (!service) return
    for (const task of active.values()) {
      if (task.used.has(service)) task.cancel(new Fault(409, "binding_changed", changed))
    }
  }

  function bind(org, owner, name, handler, options = {}) {
    const key = serviceKey(parse(id, org), parse(id, owner), parse(id, name))
    const { generation = randomUUID(), readOnly, idempotencyKey, retryWindowMs, reconcile } = options
    check(typeof handler === "function" && [readOnly, idempotencyKey, reconcile].every(fn =>
      fn === undefined || typeof fn === "function"), "invalid_binding")
    if (idempotencyKey) check(Number.isSafeInteger(retryWindowMs) && retryWindowMs > 0, "invalid_retry_window")
    const service = { handler, generation: parse(id, generation), readOnly, idempotencyKey, retryWindowMs, reconcile, revision: ++revision }
    const old = services.get(key)
    services.set(key, service)
    retire(old)
    return () => {
      if (services.get(key) !== service) return
      services.delete(key)
      retire(service)
    }
  }

  // The host calls acquire inside the same transaction as the scoped intent.
  function acquire({ key, identity, op, action, request, now, expires, settings, signal: parent, verify }) {
    const invocation = fingerprint(key)
    const other = active.get(invocation)
    if (other) {
      check(other.op === op && op.cache, "request_busy", "This request is still running.", 409)
      return { async wait() {
        if (!parent) return other.finished
        const cancelled = Promise.withResolvers()
        const abort = () => cancelled.reject(new Fault(409, "cancelled", "The request was cancelled."))
        parent.addEventListener("abort", abort, { once: true })
        try { await Promise.race([other.finished, cancelled.promise]) }
        finally { parent.removeEventListener("abort", abort) }
      } }
    }
    const lease = randomUUID()
    const start = revision
    const used = new Set()
    const controller = new AbortController()
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    const shift = settings.hours ? new Date(now).setUTCHours(settings.hours.until, 0, 0, 0) : Infinity
    const deadline = Math.min(now + timeout, expires, shift)
    const expired = () => deadline === expires ? new Fault(401, "invalid_credential", "Sign in again.")
      : deadline === shift ? new Fault(403, "outside_hours", "Access is closed at this time.")
        : new Fault(504, "lease_expired", "The service did not confirm this request in time.")
    const previous = db.prepare("SELECT * FROM provider_dispatches WHERE invocation=? ORDER BY step").all(invocation)
    const sent = new Set()
    let failed = false
    const lookup = binding => {
      const service = services.get(serviceKey(identity.org, op.owner, binding))
      check(service, "binding_missing", "A required service is unavailable.", 503)
      check(service.revision <= start, "binding_changed", changed, 409)
      used.add(service)
      return service
    }
    const canRetry = (row, service, time) => row.deduplication && service.idempotencyKey && time >= row.started &&
      time < Math.min(row.retryUntil, row.started + service.retryWindowMs)
    for (const row of previous) {
      const service = lookup(row.binding)
      check(service.generation === row.generation, "binding_changed", changed, 409)
      check(service.reconcile || canRetry(row, service, now), "reconciliation_required", uncertain, 409)
    }
    const claim = db.prepare(`INSERT INTO provider_leases VALUES (?,?,?) ON CONFLICT(invocation)
      DO UPDATE SET lease=excluded.lease, expires=excluded.expires WHERE provider_leases.expires<=?`)
      .run(invocation, lease, deadline, now)
    check(claim.changes, "request_busy", "This request is still running.", 409)
    const release = () => db.prepare("DELETE FROM provider_leases WHERE invocation=? AND lease=?").run(invocation, lease)
    const reason = () => signal.reason instanceof Fault ? signal.reason : new Fault(409, "cancelled", "The request was cancelled.")
    function checkLease() {
      if (signal.aborted) throw reason()
      check(!failed, "reconciliation_required", uncertain, 409)
      if (clock() >= deadline) throw expired()
      check(db.prepare("SELECT 1 FROM provider_leases WHERE invocation=? AND lease=?").get(invocation, lease),
        "lease_expired", uncertain, 409)
    }

    let step = 0
    let pending = 0
    async function invoke(binding, value, authorize) {
      pending++
      try {
        return await dispatch(binding, value, authorize)
      } catch (error) {
        failed = true
        throw error
      } finally { pending-- }
    }
    async function dispatch(binding, value, authorize) {
      const time = authorize()
      const service = lookup(parse(id, binding))
      const payload = structuredClone(value)
      const context = { ...identity, action, request, now: time, generation: service.generation, signal, deadline }
      let result
      if (service.readOnly?.(structuredClone(payload)) === true) {
        result = await service.handler(payload, Object.freeze(context))
      } else {
        const index = step++
        const hash = fingerprint(payload)
        const key = json([binding, hash])
        check(!sent.has(key), "duplicate_dispatch", uncertain, 409)
        sent.add(key)
        const effectId = fingerprint([invocation, index, binding, service.generation, hash])
        const scope = Object.freeze({ ...context, effectId })
        const upstreamKey = service.idempotencyKey?.(structuredClone(payload), scope)
        const deduplication = upstreamKey == null ? null : fingerprint(parse(id, upstreamKey))
        const row = previous[index]
        if (row) {
          check(binding === row.binding && hash === row.payload && service.generation === row.generation,
            "dispatch_changed", uncertain, 409)
        } else {
          transact(() => {
            authorize()
            db.prepare("INSERT INTO provider_dispatches VALUES(?,?,?,?,?,?,?,?,NULL)").run(invocation,
              index, binding, service.generation, hash, time, deduplication, deduplication ? time + service.retryWindowMs : null)
          })
        }
        if (row && service.reconcile) {
          const receipt = await service.reconcile(payload, scope)
          check(receipt?.effectId === effectId && receipt.state === "committed" && receipt.result !== undefined,
            "reconciliation_required", uncertain, 409)
          result = receipt.result
        } else {
          if (row) check(canRetry(row, service, clock()) && row.deduplication === deduplication,
            "reconciliation_required", uncertain, 409)
          authorize()
          result = await service.handler(payload, scope)
        }
      }
      authorize()
      return result
    }
    function confirm(time) {
      check(!pending && previous.slice(step).every(row => row.confirmed !== null), "reconciliation_required", uncertain, 409)
      db.prepare("UPDATE provider_dispatches SET confirmed=? WHERE invocation=? AND step<? AND confirmed IS NULL")
        .run(time, invocation, step)
    }
    async function run(handler) {
      const cancel = error => controller.abort(error)
      const finished = Promise.withResolvers()
      const task = { op, used, cancel, release, finished: finished.promise, verify }
      active.set(invocation, task)
      const timer = setTimeout(() => cancel(expired()), Math.max(0, deadline - clock()))
      const cancelled = Promise.withResolvers()
      const abort = () => cancelled.reject(reason())
      try {
        checkLease()
        signal.addEventListener("abort", abort, { once: true })
        return await Promise.race([Promise.resolve().then(handler), cancelled.promise])
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
        if (active.delete(invocation)) release()
        cancel(new Fault(409, "closed", "This operation has ended."))
        finished.resolve()
      }
    }
    return { run, checkLease, invoke, confirm, signal, deadline }
  }

  return {
    bind, acquire,
    revalidate() {
      for (const task of active.values()) {
        try { task.verify() } catch (error) { task.cancel(error) }
      }
    },
    close() {
      for (const task of active.values()) {
        task.cancel(new Fault(409, "closed", "This operation has ended."))
        task.release()
      }
      active.clear()
    },
  }
}
