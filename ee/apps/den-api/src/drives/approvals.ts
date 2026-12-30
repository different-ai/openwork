import { randomUUID } from "node:crypto"
import { and, eq, gt, lt } from "@openwork-ee/den-db/drizzle"
import { DriveApprovalTable as requests, McpEventTurnTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { isDuplicateEntry } from "../routes/org/declarative.js"
import { decodeKeysetCursor } from "../list-pagination.js"
import { env } from "../env.js"
import { readInternalMcpPrincipalCredentialId, readInternalMcpRunAgentId } from "../session.js"
import { automationUpdateChangedRows } from "../automations/update-result.js"
import { authorize, type Caller } from "./connection.js"
import { listDrive, mkdir, readFile, rowAt, saveBytes } from "./files.js"
import { DriveError, drivePath, hash, publicItem, TOOL_LIMIT } from "./model.js"

export const toolInput = z.strictObject({
  action: z.enum(["list", "download", "upload", "mkdir"]),
  cursor: z.string().max(200).optional().describe("List only. The nextCursor of the previous page."),
  path: z.string().max(512).describe("Path relative to My Drive. Use an empty string for the root folder."),
  contentBase64: z.base64().max(Math.ceil(TOOL_LIMIT / 3) * 4).optional().describe("File bytes for upload only."),
  expectedVersion: z.uuid().optional().describe("For replacement only, the current file id returned by list."),
  requestId: z.uuid().optional().describe("Set only when retrying the exact request after the member approves it."),
})

const mine = (caller: Caller) => and(eq(requests.organizationId, caller.organizationId), eq(requests.memberId, caller.memberId))
const refused = () => new DriveError(403, "This request expired, was declined, or no longer matches. Ask for access again.")

export async function pendingApprovals(caller: Caller) {
  return db.$primary.select({
    id: requests.id, replacing: requests.replacing, action: requests.action, path: requests.path, sizeBytes: requests.sizeBytes, expiresAt: requests.expiresAt,
  }).from(requests).where(and(mine(caller), eq(requests.state, "pending"), gt(requests.expiresAt, new Date()))).orderBy(requests.expiresAt).limit(50)
}

export async function decide(caller: Caller, id: string, allow: boolean) {
  await authorize(caller)
  const result = await db.update(requests).set({ state: allow ? "allowed" : "denied" })
    .where(and(mine(caller), eq(requests.id, id), eq(requests.state, "pending"), gt(requests.expiresAt, new Date())))
  if (!automationUpdateChangedRows(result)) throw refused()
  return { ok: true }
}

async function callerIdentity(caller: Caller, headers: Headers) {
  const credential = readInternalMcpPrincipalCredentialId(headers)
  if (!credential) throw refused()
  const agent = readInternalMcpRunAgentId(headers)
  if (credential.startsWith("run_token:")) {
    const token = normalizeDenTypeId("oauthAccessToken", credential.slice("run_token:".length))
    const [thread] = await db.$primary.select({ id: McpEventTurnTable.sessionId }).from(McpEventTurnTable).where(and(
      eq(McpEventTurnTable.tokenId, token), eq(McpEventTurnTable.organizationId, caller.organizationId),
      eq(McpEventTurnTable.userId, caller.userId), eq(McpEventTurnTable.memberId, caller.memberId), gt(McpEventTurnTable.expiresAt, new Date()),
    )).limit(1)
    if (thread) return hash(JSON.stringify([agent, "thread", thread.id]))
  }
  return hash(JSON.stringify([agent, credential]))
}

async function prepare(caller: Caller, input: z.infer<typeof toolInput>) {
  const { action, expectedVersion, contentBase64 } = input
  const path = drivePath(input.path, action === "list")
  if ((action === "upload") !== (contentBase64 !== undefined) || (action !== "upload" && expectedVersion)) {
    throw new DriveError(400, "Supply file contents only when uploading.")
  }
  const bytes = new Uint8Array(Buffer.from(contentBase64 ?? "", "base64"))
  if (bytes.length > TOOL_LIMIT) throw new DriveError(413, "Use My Drive to send files larger than 8 MiB.")
  await authorize(caller)
  const cursor = input.cursor ? decodeKeysetCursor(input.cursor) : undefined
  if (input.cursor && (!cursor || action !== "list")) throw new DriveError(400, "Invalid list cursor.")
  const file = action === "download" ? await rowAt(caller, path) : null
  const requestHash = hash(JSON.stringify([action, path, expectedVersion, hash(bytes), file?.id, input.cursor]))
  return { action, path, expectedVersion, bytes, cursor, file, requestHash }
}

async function perform(caller: Caller, operation: Awaited<ReturnType<typeof prepare>>, limit?: number) {
  const { action, path, expectedVersion, bytes, cursor, file } = operation
  if (action === "list") {
    const { items, nextCursor } = await listDrive(caller, path, false, { cursor: cursor ?? undefined, limit })
    return { items, nextCursor }
  }
  if (action === "mkdir") return { item: await mkdir(caller, path) }
  if (action === "upload") return { item: publicItem(await saveBytes(caller, path, bytes, expectedVersion ?? null)) }
  if (!file || file.kind !== "file") throw new DriveError(404, "File not found.")
  if (file.sizeBytes > TOOL_LIMIT) throw new DriveError(413, "Download files larger than 8 MiB from My Drive.")
  return { item: publicItem(file), contentBase64: Buffer.from(await readFile(caller, file)).toString("base64") }
}

export async function useDrive(caller: Caller, headers: Headers, input: z.infer<typeof toolInput>) {
  const operation = await prepare(caller, input)
  const { action, path, expectedVersion, bytes, file, requestHash } = operation
  const { requestId } = input
  const callerHash = await callerIdentity(caller, headers)
  const pending = (id: string) => ({
    status: "approval_required", requestId: id,
    approvalUrl: new URL("/dashboard/drive?" + new URLSearchParams({ org: caller.organizationId, request: id }), env.webUrl).toString(),
    message: `Ask the person to review request ${id.slice(0, 8)} in My Drive. Send them the approval link. Retry the same call with requestId only after approval.`,
  })
  if (!requestId) {
    const id = randomUUID()
    await db.insert(requests).values({
      id, organizationId: caller.organizationId, memberId: caller.memberId, callerHash, path, requestHash, action, replacing: !!expectedVersion,
      sizeBytes: action === "upload" ? bytes.length : file?.sizeBytes ?? 0, state: "pending", expiresAt: new Date(Date.now() + 10 * 60_000),
    })
    return pending(id)
  }
  const match = and(mine(caller), eq(requests.id, requestId), eq(requests.callerHash, callerHash),
    eq(requests.requestHash, requestHash), gt(requests.expiresAt, new Date()))
  const result = await db.update(requests).set({ state: "used" }).where(and(match, eq(requests.state, "allowed")))
  if (!automationUpdateChangedRows(result)) {
    const [waiting] = await db.$primary.select({ id: requests.id }).from(requests).where(and(match, eq(requests.state, "pending"))).limit(1)
    if (waiting) return pending(requestId)
    throw refused()
  }
  return perform(caller, operation)
}

export const CLOUD_FILE_BYTES = 32 * 1024

export async function useApprovedCloudDrive(
  caller: Caller, input: Omit<z.infer<typeof toolInput>, "requestId">, proof: { requestId: string; idempotencyKey: string },
) {
  const operation = await prepare(caller, input.action === "download" ? { ...input, expectedVersion: undefined } : input)
  const { action, path, file, bytes, requestHash } = operation
  if (action === "download" && (!file || file.kind !== "file" || file.id !== input.expectedVersion)) {
    throw new DriveError(403, "List this folder again to get the current file version.")
  }
  const sizeBytes = action === "upload" ? bytes.length : file?.sizeBytes ?? 0
  if (sizeBytes > CLOUD_FILE_BYTES) throw new DriveError(413, "Use My Drive for files larger than 32 KiB.")

  // Claim both the one-time permission and the runner call atomically, before any file access.
  const receipts = [["permission", proof.requestId], ["call", proof.idempotencyKey]].map(key => ({
    id: hash(JSON.stringify(["cloud", caller.organizationId, caller.memberId, ...key])).slice(0, 36),
    organizationId: caller.organizationId, memberId: caller.memberId, callerHash: hash(proof.idempotencyKey),
    requestHash, path, action, sizeBytes, replacing: action === "upload" && !!input.expectedVersion,
    state: "used" as const, expiresAt: new Date(Date.now() + 11 * 60_000),
  }))
  try {
    await db.insert(requests).values(receipts)
  } catch (error) {
    if (isDuplicateEntry(error)) throw refused()
    throw error
  }
  return perform(caller, operation, 20)
}

export async function expireApprovals() {
  await db.delete(requests).where(lt(requests.expiresAt, new Date()))
}
