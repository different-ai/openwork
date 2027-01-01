import { and, eq, inArray, isNotNull } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable as credentials } from "@openwork-ee/den-db/schema"

type Credential = typeof credentials.$inferSelect
export type CredentialSnapshot = ReadonlyMap<Credential["id"], Credential["health_problem"]>
type Listener = { snapshot: () => CredentialSnapshot; changed: () => void }

async function readProblems(ids: Credential["id"][]) {
  const { db } = await import("../db.js")
  return db.$primary.select({ id: credentials.id, problem: credentials.health_problem })
    .from(credentials).where(and(inArray(credentials.id, ids), eq(credentials.status, "active"), isNotNull(credentials.health_problem)))
}

export function credentialHealthWatch(read = readProblems) {
  const listeners = new Set<Listener>()
  let timer: ReturnType<typeof setInterval> | undefined
  let checking = false
  async function check() {
    if (checking) return
    checking = true
    try {
      const snapshots = new Map(Array.from(listeners, listener => [listener, listener.snapshot()] as const))
      const ids = [...new Set(Array.from(snapshots.values()).flatMap(snapshot => [...snapshot.keys()]))]
      const current = new Map<Credential["id"], Credential["health_problem"]>()
      for (let offset = 0; offset < ids.length; offset += 500) {
        const rows = await read(ids.slice(offset, offset + 500))
        for (const row of rows) current.set(row.id, row.problem)
      }
      for (const [listener, snapshot] of snapshots) {
        if (!listeners.has(listener) || listener.snapshot() !== snapshot) continue
        for (const [id, problem] of snapshot) {
          if (problem === (current.get(id) ?? null)) continue
          listener.changed()
          break
        }
      }
    } finally {
      checking = false
    }
  }
  function subscribe(listener: Listener) {
    listeners.add(listener)
    if (!timer) {
      timer = setInterval(() => void check().catch(() => {}), 5_000)
      timer.unref?.()
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        clearInterval(timer)
        timer = undefined
      }
    }
  }
  return { subscribe, check }
}

export const gatewayHealthWatch = credentialHealthWatch()
