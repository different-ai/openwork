import {
  pathOf, workspaceCollectionPath, workspaceOperation, type GuestWrite, type Rules, type WorkspaceState,
} from "@openwork/types/extension-workspace"
import { denied, type Resource, type Tx } from "./workspace-access.js"
import { changeRecord } from "./workspace-records.js"
import { save } from "./workspace-store.js"

export async function writeGuestRecord(tx: Tx, room: Pick<Resource, "space" | "scope">,
  link: { actor: string; resources: Rules }, state: WorkspaceState, input: GuestWrite) {
  const workspaceId = room.scope.workspaceId
  const current = state.rows.find(row => "id" in input && row.id === input.id)
  if (input.op !== "create" && !current) denied()
  const path = input.op === "create" ? input.path : current && pathOf(current).slice(0, -1)
  if (!path || !workspaceCollectionPath.safeParse(path).success) denied()
  const item = {
    workspaceId, id: current?.id ?? crypto.randomUUID(), collection: path.at(-1), parent: path.slice(1, -1),
    expected: input.op === "create" ? 0 : input.expected,
  }
  const op = workspaceOperation.safeParse(input.op === "delete"
    ? { ...item, op: "remove" } : { ...item, op: "put", data: input.data })
  if (!op.success || (op.data.op !== "put" && op.data.op !== "remove")) denied()
  changeRecord(state, link.resources, "guest_" + link.actor, room.space.revision, op.data)
  await save(tx, room, state)
  return { saved: true as const }
}
