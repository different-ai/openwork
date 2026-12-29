import { and, eq, inArray, sql } from "@openwork-ee/den-db/drizzle"
import { DriveEntryTable as entries } from "@openwork-ee/den-db/schema"
import { z } from "zod"
import { db } from "../db.js"
import { organizationAllowsComputerWork } from "../computers/policy.js"
import { getOpenWorkWebRuntimeAccess } from "../openwork-web-runtime-access.js"
import { fetchPreviewNoRedirect, previewFetch } from "../workers/preview-fetch.js"
import { resolveCloudRuntimeAccess } from "../workers/worker-access.js"
import { workerWorkspaceId } from "../workers/worker-workspace.js"
import type { Caller } from "./connection.js"
import { assetFolder, ready, removeEntry, rowAt, saveBytes } from "./files.js"
import { DriveError, drivePath, hash, PROXY_LIMIT } from "./model.js"
import { readBytes } from "./s3.js"

const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/)
const source = z.object({ path: z.string().max(255), mtimeMs: z.number(), size: z.int().nonnegative() })
export const workspaceChoice = source.extend({ expectedVersion: z.uuid().nullable() })
export const workspaceSelection = workspaceChoice.extend({ workspaceId: identifier })
const changed = () => new DriveError(409, "The workspace or file changed. Refresh the list and try again.")
const offline = () => new DriveError(503, "Open your web workspace and try again.")
const unavailable = () => new DriveError(404, "Workspace unavailable.")
const key = (workspaceId: string, path: string) => "files/" + workspaceId + "/" + path

async function json(response: Response): Promise<unknown> {
  const bytes = await readBytes(response.body, 8 * 1024 ** 2)
  try { return JSON.parse(new TextDecoder().decode(bytes)) } catch { throw offline() }
}

async function connectWeb(caller: Caller, workerId: string) {
  if (!caller.userId || !(await getOpenWorkWebRuntimeAccess(caller.organizationId, { memberId: caller.memberId })).hasAccess
    || !await organizationAllowsComputerWork(caller.organizationId)) throw unavailable()
  const { findMemberCloudWorker, memberCloudComputersAvailable } = await import("../routes/cloud/index.js")
  if (!memberCloudComputersAvailable()) throw unavailable()
  const worker = await findMemberCloudWorker({ orgId: caller.organizationId, userId: caller.userId })
  if (worker?.id !== workerId) throw unavailable()
  const access = await resolveCloudRuntimeAccess({ organizationId: caller.organizationId, userId: caller.userId })
  if (access.status !== "ready" || access.workerId !== workerId) throw offline()
  const { url, clientToken, hostToken } = access
  async function request(path: string, method = "GET") {
    const response = await fetchPreviewNoRedirect(previewFetch(), url + path, {
      method, signal: AbortSignal.timeout(30_000),
      headers: { Authorization: "Bearer " + clientToken, "X-OpenWork-Host-Token": hostToken,
        ...(method === "POST" && { "Content-Type": "application/json" }) },
      ...(method === "POST" && { body: JSON.stringify({ write: false }) }),
    }).catch(() => { throw offline() })
    if (!response.ok) {
      await response.body?.cancel()
      throw response.status === 404 ? changed() : offline()
    }
    return response
  }
  return { request }
}

async function openWorkspace(caller: Caller, workerId: string, connect: typeof connectWeb) {
  const { request } = await connect(caller, workerId)
  const result = identifier.safeParse(workerWorkspaceId(await json(await request("/workspaces"))))
  if (!result.success) throw offline()
  return { workspaceId: result.data, request }
}

async function webFolder(caller: Caller, id: string) {
  const folder = await assetFolder(caller, id)
  if (folder.kind !== "workspace" || !folder.resourceId || folder.resourceId === "cloud-chats") throw unavailable()
  return { ...folder, resourceId: folder.resourceId }
}

function visible(path: string) {
  try { return path.length <= 255 && drivePath(path) === path } catch { return false }
}

type WorkspacePage = { q?: string; cursor?: string; limit?: number }
export async function workspaceFiles(caller: Caller, id: string, page: WorkspacePage, connect = connectWeb) {
  const folder = await webFolder(caller, id)
  const { workspaceId, request } = await openWorkspace(caller, folder.resourceId, connect)
  const opened = z.object({ session: z.object({ id: identifier }) }).safeParse(
    await json(await request("/workspace/" + workspaceId + "/files/sessions", "POST")),
  )
  if (!opened.success) throw offline()
  const session = "/files/sessions/" + opened.data.session.id
  try {
    const response = await request(session + "/catalog/snapshot?includeDirs=false&limit=10000&excludeHeavyDirectories=true")
    const catalog = z.object({
      items: z.array(source.extend({ path: z.string(), kind: z.string() })).max(10000),
      truncated: z.boolean(), incomplete: z.boolean().optional(),
    }).safeParse(await json(response))
    if (!catalog.success) throw offline()
    const search = page.q?.trim().toLowerCase() ?? ""
    const limit = page.limit ?? 100
    const cursor = (path: string) => hash(JSON.stringify([id, workspaceId, search, path]))
    const matches = catalog.data.items.filter(item =>
      item.kind === "file" && visible(item.path) && item.path.toLowerCase().includes(search))
    const start = page.cursor ? matches.findIndex(item => cursor(item.path) === page.cursor) + 1 : 0
    if (page.cursor && !start) throw changed()
    const selected = matches.slice(start, start + limit)
    const last = selected.at(-1)
    const destination = (path: string) => folder.path + "/" + key(workspaceId, path)
    const copies = selected.length ? await db.$primary.select({ id: entries.id, path: entries.path }).from(entries).where(and(
      ready(caller), eq(entries.resourceId, folder.id), eq(entries.kind, "data"), sql`${entries.objectKey} is not null`,
      inArray(entries.pathHash, selected.map(item => hash(destination(item.path)))),
    )) : []
    const versions = new Map(copies.map(row => [row.path, row.id]))
    return {
      workspaceId, incomplete: Boolean(catalog.data.truncated || catalog.data.incomplete),
      nextCursor: last && matches.length > start + limit ? cursor(last.path) : null,
      items: selected.map(({ path, size, mtimeMs }) => ({ path, size, mtimeMs, expectedVersion: versions.get(destination(path)) ?? null })),
    }
  } finally {
    await request(session, "DELETE").then(response => response.body?.cancel()).catch(() => {})
  }
}

export async function saveWorkspaceFile(caller: Caller, id: string, input: z.infer<typeof workspaceSelection>, connect = connectWeb) {
  const path = drivePath(input.path)
  if (input.size > PROXY_LIMIT) throw new DriveError(413, "Choose a file up to 32 MiB.")
  const folder = await webFolder(caller, id)
  const { workspaceId, request } = await openWorkspace(caller, folder.resourceId, connect)
  if (workspaceId !== input.workspaceId) throw changed()
  const relative = key(workspaceId, path)
  const existing = await rowAt(caller, folder.path + "/" + relative)
  if ((existing?.id ?? null) !== input.expectedVersion) throw changed()
  const base = "/workspace/" + workspaceId + "/files/"
  const query = new URLSearchParams({ path, fileScope: "workspace" })
  async function checkSource() {
    const stat = z.object({ kind: z.literal("file"), size: z.literal(input.size), updatedAt: z.literal(input.mtimeMs) })
    if (!stat.safeParse(await json(await request(base + "stat?" + query))).success) throw changed()
  }
  await checkSource()
  const bytes = await readBytes((await request(base + "raw?" + query)).body, PROXY_LIMIT)
  if (bytes.byteLength !== input.size) throw changed()
  await checkSource()
  await saveBytes(caller, relative, bytes, input.expectedVersion, folder, path)
  return { ok: true }
}

export async function removeWorkspaceFile(caller: Caller, id: string, fileId: string) {
  const folder = await webFolder(caller, id)
  await removeEntry(caller, fileId, folder)
  return { ok: true }
}
