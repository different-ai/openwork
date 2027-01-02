import { pathOf, permits, workspaceResult, type LiveRead, type WorkspaceOperation, type WorkspaceResult } from "@openwork/types/extension-workspace"
import { countWorkspace, workspaceProvider } from "./workspace-provider.js"
import { watchWorkspace } from "./workspace-live.js"
import { committed, flushWakes } from "./workspace-wakes.js"
import { createSignalWaiter, onWorkspaceChange, signalWorkspaceChange } from "../remote-sessions/work-signal.js"
import { withDeadlockRetry } from "../utils/deadlock-retry.js"
import { db } from "../db.js"
import { type Principal, type Reference } from "./extension-registry.js"
import { authorize, denied, resource, workspaceAccess, type Resource, type Tx } from "./workspace-access.js"
import { choices, send } from "./workspace-agent.js"
import { previewGuest } from "./workspace-invites.js"
import { explainAccess } from "./workspace-explain.js"
import { teamOptions } from "./workspace-teams.js"
import { change, create, directory, index, presenceMs, sync } from "./workspace-store.js"

export async function workspaceRequestFor(
  principal: Principal, ref: Reference, memberId: string, input: WorkspaceOperation, signal: AbortSignal, live?: LiveRead,
): Promise<WorkspaceResult> {
  if (memberId !== principal.actor.memberId) denied()
  const provider = live && workspaceProvider()
  const lock = <T>(write: boolean, run: (tx: Tx, room: Resource) => Promise<T>) => withDeadlockRetry(() => db.transaction(async tx => {
    if (!("workspaceId" in input)) denied()
    const access = await workspaceAccess(tx, principal, ref, write)
    return run(tx, await resource(tx, access, input.workspaceId, write, !provider && input.op === "sync" && input.present))
  }))
  signal.throwIfAborted()
  if (input.op === "list" || input.op === "create") {
    const { result, access } = await withDeadlockRetry(() => db.transaction(async tx => {
      const access = await workspaceAccess(tx, principal, ref, input.op === "create")
      signal.throwIfAborted()
      return { result: workspaceResult.parse(input.op === "list" ? await index(tx, access) : await create(tx, access, input)), access }
    }))
    if (input.op === "create") flushWakes()
    if (input.op === "list" && live && provider) return watchWorkspace(provider, access, principal.sessionId, live, result)
    return result
  }
  const scope = { organizationId: principal.actor.organizationId, extensionId: ref.id, workspaceId: input.workspaceId }
  const changed = () => committed(scope)
  if (input.op === "send") return send(lock, input, signal, changed)
  if (input.op === "sync") {
    if (provider && live) {
      const { result, present, access, activity } = await lock(false, async (tx, room) => {
        signal.throwIfAborted()
        const presence = room.allowed("workspace.presence") && permits(room.rules, ["people"], "read")
        const result = await sync(tx, room, { ...input, cursor: undefined, present: false }, true)
        const editing = live.editing && result.kind === "sync" && result.snapshot?.rows.find(row => row.id === live.editing)
        const allowed = editing && room.allowed("workspace.write") && permits(room.rules, pathOf(editing), "update")
        return {
          result, access: room, present: presence ? input.present : undefined,
          activity: allowed ? live : { ...live, editing: undefined, typing: undefined },
        }
      })
      return watchWorkspace(provider, access, principal.sessionId, activity, result, present)
    }
    const waiter = createSignalWaiter(wake => onWorkspaceChange(scope, wake))
    const read = async () => {
      const { result, joined } = await lock(false, async (tx, room) => {
        signal.throwIfAborted()
        const joined = input.present && room.allowed("workspace.presence") && permits(room.rules, ["people"], "read") &&
          (!room.seenAt || room.seenAt.getTime() <= Date.now() - presenceMs)
        return { joined, result: workspaceResult.parse(await sync(tx, room, input)) }
      })
      if (joined) {
        signalWorkspaceChange(scope)
        void workspaceProvider()?.notify(scope, false).catch(() => countWorkspace("presence_dropped"))
      }
      return result
    }
    try {
      const first = await read()
      if (first.kind !== "sync" || first.snapshot) return first
      await waiter.wait(5000, signal)
      signal.throwIfAborted()
      return await read()
    } finally {
      waiter.dispose()
    }
  }
  if (input.op === "previewGuest") {
    return lock(false, async (tx, room) => workspaceResult.parse(await previewGuest(tx, room, input)))
  }
  if (input.op === "people" || input.op === "teamOptions" || input.op === "explain") {
    return lock(false, async (tx, room) => {
      authorize(room, input)
      if (input.op === "explain") return workspaceResult.parse(await explainAccess(tx, room, input))
      if (input.op === "teamOptions") return workspaceResult.parse({ kind: "teamOptions", teams: await teamOptions(tx, room) })
      return workspaceResult.parse(await directory(tx, room))
    })
  }
  if (input.op === "models") {
    const info = () => lock(false, async (_, room) => { authorize(room, input); return room })
    const result = await choices(await info())
    await info()
    return workspaceResult.parse(result)
  }
  const result = await lock(true, async (tx, room) => {
    authorize(room, input)
    signal.throwIfAborted()
    return workspaceResult.parse(await change(tx, room, input))
  })
  changed()
  return result
}
