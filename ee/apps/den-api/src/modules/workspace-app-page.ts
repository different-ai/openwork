import {
  guestPage, pathOf, permits, workspaceCollectionPath, workspaceOperation, type GuestWrite, type Rules, type WorkspaceState,
} from "@openwork/types/extension-workspace"
import { denied, type Resource, type Tx } from "./workspace-access.js"
import { changeRecord, projection } from "./workspace-records.js"
import { save } from "./workspace-store.js"

export function appPage(name: string, rules: Rules, state: WorkspaceState, writable: boolean) {
  const visible = projection(state, rules).rows
  const rows = visible.map(row => {
    const path = pathOf(row)
    return {
      id: row.id, path, collection: row.collection, revision: row.revision, data: row.data,
      canUpdate: writable && permits(rules, path, "update"),
      canDelete: writable && permits(rules, path, "delete"),
    }
  })
  const candidates = [...rows.map(row => row.path.slice(0, -1)), ...rules.map(rule => rule.path)]
  const creatable = new Map<string, string[]>()
  for (const path of candidates) {
    if (writable && workspaceCollectionPath.safeParse(path).success && permits(rules, path, "create")) {
      creatable.set(JSON.stringify(path), path)
    }
  }
  return guestPage.parse({ name, rows, creatable: [...creatable.values()] })
}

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
  state.pending = null
  await save(tx, room, state)
  return { saved: true as const }
}
