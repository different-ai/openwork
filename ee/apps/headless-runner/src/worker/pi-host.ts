import { openDurableObjectSqliteStorage, type DurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import type { PiStorageHost, PiWake } from "../pi/contract.js"
import { SESSION_ID } from "../types.js"

type CellStorage = DurableObjectSqliteStorage & Pick<DurableObjectStorage, "transactionSync">
type CellStorageContext = Pick<DurableObjectState, "abort"> & { storage: CellStorage }

export function piTablePrefix(sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new Error("invalid_session_id")
  return `pi_${Buffer.from(sessionId).toString("hex")}_`
}

export class PiCellStorageQueue {
  private tail = Promise.resolve()

  run<T>(work: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }
}

export function durableObjectPiStorageHost(
  ctx: CellStorageContext,
  onWake: (sessionId: string, wake: PiWake) => void | Promise<void>,
  queue = new PiCellStorageQueue(),
): PiStorageHost {
  const { storage } = ctx
  const adapter: DurableObjectSqliteStorage = {
    sql: storage.sql,
    transaction: (fn) => queue.run(() => storage.transaction(fn)),
  }
  return {
    open: (sessionId) => openDurableObjectSqliteStorage(adapter, { prefix: piTablePrefix(sessionId) }),
    destroy(sessionId) {
      const prefix = piTablePrefix(sessionId)
      return queue.run(() => storage.transactionSync(() => {
        const objects = storage.sql.exec(
          "SELECT type, name FROM sqlite_master WHERE type IN ('index', 'table') AND substr(name, 1, ?) = ? ORDER BY type, name",
          prefix.length, prefix,
        ).toArray()
        for (const { type, name } of objects) {
          if (typeof name !== "string" || !name.startsWith(prefix) || !/^[a-z0-9_]+$/.test(name)) throw new Error("invalid_pi_sqlite_name")
          storage.sql.exec(`DROP ${type === "index" ? "INDEX" : "TABLE"} IF EXISTS "${name}"`).toArray()
        }
      }))
    },
    externalWake: onWake,
    storageFailed: () => ctx.abort("headless_pi_storage_failed"),
  }
}
