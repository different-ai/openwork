import { guestPage, inSharedCollection, pathOf, permits, workspaceCollectionPath, type Rules, type WorkspaceState } from "@openwork/types/extension-workspace"
import { projection } from "./workspace-records.js"

export function collectionPage(name: string, collection: string, state: WorkspaceState) {
  const rows = projection(state, [{ path: ["data", collection], access: "viewer" }]).rows
    .filter(row => inSharedCollection(row, collection))
    .map(row => ({
      id: row.id, revision: row.revision, path: pathOf(row), collection, data: row.data,
      canUpdate: false, canDelete: false,
    }))
  return guestPage.parse({ name, rows, creatable: [] })
}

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
