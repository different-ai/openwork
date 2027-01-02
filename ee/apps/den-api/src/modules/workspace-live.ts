import { createHash } from "node:crypto"
import { workspaceResult, type LiveRead, type WorkspaceResult } from "@openwork/types/extension-workspace"
import { countWorkspace, type RoomProvider } from "./workspace-provider.js"
import type { Access } from "./workspace-access.js"

export async function watchWorkspace(
  provider: RoomProvider, access: Access, sessionId: string, live: LiveRead, result: WorkspaceResult, present?: boolean,
): Promise<WorkspaceResult> {
  const { organizationId, extensionId, memberId, sessionUntil, releaseRevision, digest } = access
  const actor = { memberId, sessionId, revision: releaseRevision, digest, until: sessionUntil, audience: "member" as const }
  const scope = { organizationId, extensionId }
  if (result.kind === "index") {
    const session = await provider.subscribe(scope, actor, live)
    return workspaceResult.parse({ ...result, live: session.live })
  }
  if (result.kind !== "sync" || !result.snapshot) throw new Error("Expected an authorized workspace snapshot")
  const { snapshot, revision, cursor } = result
  const session = await provider.subscribe(
    { ...scope, workspaceId: snapshot.id }, actor, live, present === undefined ? undefined : { snapshot, present },
  ).catch(() => undefined)
  if (!session) {
    countWorkspace("fallback")
    return workspaceResult.parse(result)
  }
  const { rows, revision: _, ...metadata } = snapshot
  const layout = createHash("sha256").update(JSON.stringify(metadata)).digest("hex")
  const online = new Set(result.online)
  for (const person of session.activity ?? []) {
    if (person.idle) online.delete(person.memberId)
    else online.add(person.memberId)
  }
  const visible = [...online]
  const onlyHeartbeats = result.online.some(id => !session.activity?.some(item => item.memberId === id))
  const legacyUntil = onlyHeartbeats ? result.legacyUntil : undefined
  const presence = session.activity?.length
    ? createHash("sha256").update(JSON.stringify([visible, session.activity])).digest("hex") : undefined
  const response = { kind: "sync", revision, cursor, online: visible, ...session, layout, presence, legacyUntil }
  const from = live.known?.revision
  if (from && from <= revision && live.known?.layout === layout) {
    const patch = { from, rows: rows.map(row => row.revision > from ? row : { id: row.id, revision: row.revision }) }
    countWorkspace("patch")
    if (presence && live.known.presence === presence) {
      return workspaceResult.parse({ ...response, activity: undefined, online: [], patch: { ...patch, retainPresence: true } })
    }
    return workspaceResult.parse({ ...response, patch })
  }
  countWorkspace("snapshot")
  return workspaceResult.parse({ ...response, snapshot })
}
