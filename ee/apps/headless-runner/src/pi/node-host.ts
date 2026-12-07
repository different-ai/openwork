import { mkdir, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { MemoryStorage } from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { SESSION_ID } from "../types.js"
import type { PiStorageHost } from "./contract.js"

class SessionMemoryStorage extends MemoryStorage {
  override async close() {}
}

export function nodePiStorageHost(dbPath: string): PiStorageHost {
  const directory = join(dirname(dbPath), "pi")
  const memory = new Map<string, SessionMemoryStorage>()
  const fileOf = (sessionId: string) => {
    if (!SESSION_ID.test(sessionId)) throw new Error("invalid_session_id")
    return join(directory, `${Buffer.from(sessionId).toString("hex")}.sqlite`)
  }
  return {
    async open(sessionId) {
      const file = fileOf(sessionId)
      if (dbPath === ":memory:") {
        const storage = memory.get(sessionId) ?? new SessionMemoryStorage()
        memory.set(sessionId, storage)
        return storage
      }
      await mkdir(directory, { recursive: true })
      return openNodeSqliteStorage(file)
    },
    async destroy(sessionId) {
      const file = fileOf(sessionId)
      if (dbPath === ":memory:") {
        memory.delete(sessionId)
        return
      }
      for (const suffix of ["-wal", "-shm", ""]) await rm(`${file}${suffix}`, { force: true })
    },
  }
}
