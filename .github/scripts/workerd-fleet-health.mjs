// Read leases twice: workerd does not report memory-pressure decisions, resident cells or waiting cells.
// Render supplies memory and restart events. The worker's /health is separate from cluster readiness.
import { setTimeout as sleep } from "node:timers/promises"
import { highestPerInstance } from "./celld-fleet-health.mjs"
import { checkS3, fleetBucket, host, origin, render, required, serviceId } from "./workerd-ops.mjs"

export function assess({ before, after, elapsed, stop, now, memory, limit, restarts, healthy }) {
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    !Number.isFinite(limit) ||
    limit <= 0 ||
    !memory.length ||
    !Number.isSafeInteger(restarts) ||
    restarts < 0
  )
    throw Error("Missing fleet observations")
  const previous = new Map(before.map((n) => [n.id, n]))
  const fresh = after.filter((n) => n.expires > now)
  const draining = fresh.filter((n) => n.draining)
  const alerts = []
  if (fresh.length - draining.length < 2) alerts.push("fewer than two fresh serving nodes")
  if (
    after.some(
      (n) =>
        previous.get(n.id)?.fresh && !n.draining && n.expires <= now + 5000 && previous.get(n.id).expires >= n.expires,
    )
  )
    alerts.push("lease nearing or past expiry without renewal")
  if (elapsed > stop && draining.some((n) => previous.get(n.id)?.draining))
    alerts.push("draining longer than the stop timeout")
  if (!healthy) alerts.push("application health failed")
  if (memory.some((n) => n.memoryBytes >= limit * 0.85)) alerts.push("instance peak memory at or above 85% of limit")
  if (restarts) alerts.push("Render reported a service restart in the last 20 minutes")
  return { fresh: fresh.length, expired: after.length - fresh.length, draining: draining.length, restarts, alerts }
}
export async function monitor() {
  checkS3()
  const bucket = required("CELL_HOST_BUCKET")
  fleetBucket(required("FLEET"), bucket)
  const service = serviceId("RENDER_SERVICE_ID"),
    url = origin(required("FLEET_URL"))
  const stop = Number(process.env.STOP_TIMEOUT_MS || "8000")
  if (!Number.isSafeInteger(stop) || stop < 1 || stop > 300000) throw Error("Invalid stop timeout")
  const nodes = async () => JSON.parse(await host("nodes", "--bucket", bucket, "--json"))
  const before = await nodes(),
    start = Date.now()
  await sleep(Math.max(stop + 100, 5000))
  const after = await nodes(),
    now = Date.now()
  const range = { startTime: new Date(now - 20 * 60000).toISOString(), endTime: new Date(now).toISOString() }
  const metrics = { ...range, resource: service, resolutionSeconds: 300 }
  const [usage, limits, events, healthy] = await Promise.all([
    render("metrics/memory", metrics),
    render("metrics/memory-limit", metrics),
    render(`services/${service}/events`, { ...range, type: "server_restarted", limit: 100 }),
    fetch(url + "/health", { redirect: "error", signal: AbortSignal.timeout(10000) })
      .then(async (r) => r.ok && (await r.json()).ok === true)
      .catch(() => false),
  ])
  if (!Array.isArray(events) || events.some((e) => e.event?.type !== "server_restarted"))
    throw Error("Invalid Render events response")
  return assess({
    before,
    after,
    elapsed: now - start,
    stop,
    now,
    memory: highestPerInstance(usage),
    limit: limits?.[0]?.values?.at(-1)?.value,
    restarts: events.length,
    healthy,
  })
}
if (import.meta.main) {
  const result = await monitor()
  console.log(
    `${result.fresh} fresh leases (${result.draining} draining), ${result.expired} expired. ${result.restarts} restart events (capped at 100).`,
  )
  for (const alert of result.alerts) console.error(alert)
  if (result.alerts.length) process.exitCode = 1
}
