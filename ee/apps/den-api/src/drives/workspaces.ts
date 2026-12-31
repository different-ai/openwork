import { randomUUID } from "node:crypto"
import { and, eq, lt } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable as entries } from "@openwork-ee/den-db/schema"
import type { CloudChatFile } from "@openwork/types/den/remote-sessions"
import { automationUpdateChangedRows } from "../automations/update-result.js"
import { db } from "../db.js"
import { chatCellRequest } from "../remote-sessions/chat-cell.js"
import { activeCaller, authorize, enabledConnection, type Caller } from "./connection.js"
import { managedFolder, newEntry, ready, rowAt, saveBytes, type Entry } from "./files.js"
import { hash, PROXY_LIMIT } from "./model.js"
import { readBytes } from "./s3.js"

export async function webWorkspace(caller: Caller, workerId: string, name: string) {
  if (!await enabledConnection(caller)) return
  return managedFolder(caller, "workspace", workerId, name || "Web workspace", "OpenWork Web")
}

export async function cloudWorkspace(caller: Caller) {
  if (!await enabledConnection(caller)) return
  return managedFolder(caller, "workspace", "cloud-chats", "Cloud chats", "Files sent in your chats")
}

type Uploads = { sessionId: string; messageId: string; files?: CloudChatFile[] }

export async function queueCloudFiles(caller: Caller, input: Uploads) {
  if (!input.files?.length) return
  const folder = await cloudWorkspace(caller)
  if (!folder) return
  const files = input.files
  await db.transaction(async tx => {
    await authorize(caller, tx)
    for (const [index, file] of files.entries()) {
      const source = "/files/" + input.sessionId + "/" + input.messageId + "/" + index
      const path = folder.path + "/attachments/" + hash(source)
      if (await rowAt(caller, path, tx) || await rowAt(caller, path + ".queued", tx)) continue
      await tx.insert(entries).values({
        ...newEntry(caller, path + ".queued", "data"), preview: source, resourceId: folder.id,
        title: file.name, syncToken: randomUUID(), syncAt: new Date(),
      })
    }
  })
}

async function copyAttachment(row: Entry, read: typeof chatCellRequest) {
  if (!row.preview || !row.resourceId || !row.title || !row.path.endsWith(".queued")) return
  const caller = await activeCaller(row)
  await authorize(caller)
  const [folder] = await db.$primary.select().from(entries).where(and(ready(caller), eq(entries.id, row.resourceId),
    eq(entries.kind, "workspace"), eq(entries.resourceId, "cloud-chats"))).limit(1)
  if (!folder) return
  const name = "attachments/" + hash(row.preview)
  if (await rowAt(caller, folder.path + "/" + name)) return
  const response = await read(caller, row.preview)
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404) return
    throw new Error("Cloud attachment unavailable")
  }
  const bytes = await readBytes(response.body, PROXY_LIMIT)
  await saveBytes(caller, name, bytes, null, folder, row.title)
}

export async function syncCloudFiles(read = chatCellRequest, limit = 10) {
  const due = await db.$primary.select().from(entries).where(and(
    eq(entries.state, "ready"), eq(entries.kind, "data"), lt(entries.syncAt, new Date()),
  )).orderBy(entries.syncAt).limit(limit)
  for (const row of due) {
    if (!row.syncToken) continue
    const match = and(eq(entries.id, row.id), eq(entries.syncToken, row.syncToken))
    const claimed = await db.update(entries).set({ syncAt: new Date(Date.now() + 120_000) }).where(and(match, lt(entries.syncAt, new Date())))
    if (!automationUpdateChangedRows(claimed)) continue
    try {
      await copyAttachment(row, read)
      await db.delete(entries).where(match)
    } catch {
      await db.update(entries).set({ syncAt: new Date(Date.now() + 60_000) }).where(match)
    }
  }
}
