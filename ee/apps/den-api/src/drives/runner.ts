import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable, PersonalAgentTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { organizationFeatureEnabled } from "../features.js"
import { db } from "../db.js"
import { activeCaller, authorize, enabledConnection, readConnection, type Owner, type Tx } from "./connection.js"
import { download, managedFolder, newEntry, packagePath, removeEntry, rowAt, saveBytes, type Entry } from "./files.js"
import { DriveError, MANAGED_LIMIT } from "./model.js"
import { readBytes } from "./s3.js"

export async function bindAgent(tx: Tx, owner: Owner, agentId: string, name: string) {
  const storage = await readConnection(owner.organizationId, tx)
  if (!storage?.enabled) return
  const caller = await activeCaller(owner, tx)
  if (!await organizationFeatureEnabled(caller.organizationId, "personalDrives", { userId: caller.userId, database: tx })) return
  await tx.insert(DriveEntryTable).values({
    ...newEntry(caller, packagePath("agent", agentId), "agent"), resourceId: agentId,
    title: name.slice(0, 255), preview: "Private chat files and computer outputs",
  })
}

export async function renameAgentFolder(tx: Tx, organizationId: Owner["organizationId"], agentId: string, name: string) {
  await tx.update(DriveEntryTable).set({ title: name.slice(0, 255), updatedAt: new Date() }).where(and(
    eq(DriveEntryTable.organizationId, organizationId), eq(DriveEntryTable.kind, "agent"),
    eq(DriveEntryTable.resourceId, agentId), eq(DriveEntryTable.state, "ready"),
  ))
}

type Person = { organizationId: string; memberId: string; userId: string }

export async function runnerDrive(person: Person, agentId?: string) {
  const caller = {
    organizationId: normalizeDenTypeId("organization", person.organizationId),
    memberId: normalizeDenTypeId("member", person.memberId),
    userId: normalizeDenTypeId("user", person.userId),
  }
  if (!await enabledConnection(caller)) return undefined
  if (!agentId) {
    const folder = await managedFolder(caller, "workbot", caller.memberId, "Workbot", "Chat files and computer outputs")
    return folder.id
  }
  const [agent] = await db.$primary.select({ name: PersonalAgentTable.name }).from(PersonalAgentTable).where(and(
    eq(PersonalAgentTable.id, normalizeDenTypeId("personalAgent", agentId)),
    eq(PersonalAgentTable.organization_id, caller.organizationId), eq(PersonalAgentTable.state, "active"),
  )).limit(1)
  if (!agent) throw new DriveError(404, "This agent is unavailable.")
  return (await managedFolder(caller, "agent", agentId, agent.name, "Private chat files and computer outputs")).id
}

export async function runnerFolder(id: string) {
  const [folder] = await db.$primary.select().from(DriveEntryTable).where(and(
    eq(DriveEntryTable.id, id), eq(DriveEntryTable.state, "ready"), inArray(DriveEntryTable.kind, ["workbot", "agent"]),
  )).limit(1)
  return folder
}

export async function runnerFile(folder: Entry, key: string, operation: string, body: ReadableStream<Uint8Array> | null, name?: string) {
  if (!/^sessions\/[a-zA-Z0-9_-]{1,160}\/fl_[a-f0-9]{32}(?:\.preview\/(?:manifest\.json|page-\d+\.png))?$/.test(key)) {
    throw new DriveError(400, "Invalid session file.")
  }
  await authorize(folder)
  const current = await rowAt(folder, folder.path + "/" + key)
  if (operation === "read") {
    if (!current) return new Response(null, { status: 204 })
    const result = await download(folder, current.id, folder)
    return new Response(result.body, { headers: {
      "cache-control": "no-store", "content-type": "application/octet-stream", "content-length": String(current.sizeBytes),
    } })
  }
  if (operation === "delete") {
    if (current) await removeEntry(folder, current.id, folder)
  } else if (operation === "write") {
    let title = current?.title ?? undefined
    if (name && !key.includes(".preview/")) {
      try { title = decodeURIComponent(name).replace(/[\\/\p{Cc}\p{Bidi_Control}]/gu, "_").slice(0, 255) }
      catch { throw new DriveError(400, "Invalid file name.") }
    }
    const bytes = await readBytes(body, MANAGED_LIMIT)
    await saveBytes(folder, key, bytes, current?.id ?? null, folder, title)
  } else throw new DriveError(400, "Unknown file operation.")
  return new Response(null, { status: 204 })
}
