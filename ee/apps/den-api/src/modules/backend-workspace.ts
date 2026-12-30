import type { WorkspaceView } from "@openwork/module-host/backend"
import { permits, workspaceState, workspaceOperation, workspaceData } from "@openwork/types/extension-workspace"
import { z } from "zod"
import type { Principal, Reference } from "./extension-registry.js"
import { db } from "../db.js"
import { signalWorkspaceChange } from "../remote-sessions/work-signal.js"
import { authorize, denied, resource, workspaceAccess, type Resource } from "./workspace-access.js"
import { projection } from "./workspace-records.js"
import { change } from "./workspace-store.js"
import type { WorkspacePolicy } from "./extension-service.js"

const mutationSchema = z.strictObject({ id: z.uuidv4(), expected: z.int().nonnegative(), data: workspaceData })

function view(room: Resource, policy: WorkspacePolicy): WorkspaceView {
  const { collection, actions } = policy
  const permissions = actions.filter(action =>
    (action === "read" || room.allowed("workspace.write")) && permits(room.rules, ["data", collection], action))
  if (permissions.length !== actions.length) denied()
  const rows = permissions.includes("read")
    ? projection(workspaceState.parse(room.space.state), room.rules).rows
      .filter(row => row.collection === collection && !row.parent?.length)
      .map(({ id, revision, data }) => ({ id, revision, data }))
    : []
  return { id: room.scope.workspaceId, installationRevision: room.releaseRevision, collection, permissions, rows, write: policy.write }
}

export async function openWorkspace(principal: Principal, pin: Reference, id: string, policy: WorkspacePolicy, signal: AbortSignal) {
  const snapshot = await db.transaction(async tx => {
    const access = await workspaceAccess(tx, principal, pin, false)
    const room = await resource(tx, access, id, false, false)
    signal.throwIfAborted()
    return view(room, policy)
  })
  async function commit(raw: unknown) {
    const mutation = raw === undefined ? undefined : mutationSchema.parse(raw)
    const scope = await db.transaction(async tx => {
      const access = await workspaceAccess(tx, principal, pin, !!mutation)
      const room = await resource(tx, access, id, !!mutation, false)
      signal.throwIfAborted()
      const current = view(room, policy)
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) denied()
      if (!mutation) return
      if (!policy.write || !current.permissions.includes(mutation.expected ? "update" : "create")) denied()
      if (mutation.expected && !current.rows.some(row => row.id === mutation.id && row.revision === mutation.expected)) denied()
      const put = workspaceOperation.parse({ op: "put", workspaceId: id, collection: policy.collection, ...mutation })
      authorize(room, put)
      await change(tx, room, put)
      signal.throwIfAborted()
      return room.scope
    })
    if (scope) signalWorkspaceChange(scope)
  }
  return { snapshot, commit }
}
