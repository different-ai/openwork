import { randomUUID } from "node:crypto"
import { z } from "zod"

const fields = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
const snapshot = z.strictObject({
  id: z.uuidv4(), installationRevision: z.int().positive(), write: z.boolean(),
  collection: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  permissions: z.array(z.enum(["read", "create", "update"])),
  rows: z.array(z.strictObject({ id: z.uuidv4(), revision: z.int().positive(), data: fields })).max(500),
})

export function workspaceContext(raw, signal) {
  const view = raw === undefined ? undefined : snapshot.parse(raw)
  let mutation
  let closed = false
  function check(ok) {
    signal.throwIfAborted()
    if (closed || !ok) throw new Error("Workspace access unavailable.")
  }
  function can(path, action) {
    check(view)
    return path.length === 2 && path[0] === "data" && path[1] === view.collection && view.permissions.includes(action)
  }
  function stage(id, expected, data) {
    check(view.write && !mutation)
    mutation = { id, expected, data: fields.parse(data) }
    return id
  }
  const workspace = Object.freeze({
    open(id) {
      check(view && view.id === id)
      return Object.freeze({
        id, installationRevision: view.installationRevision, can,
        collection(name) {
          check(name === view.collection)
          const path = ["data", name]
          return Object.freeze({
            list() {
              check(can(path, "read"))
              return structuredClone(view.rows)
            },
            create(data) {
              check(can(path, "create"))
              return stage(randomUUID(), 0, data)
            },
            update(row, data) {
              check(can(path, "update") && view.rows.some(item => item.id === row.id && item.revision === row.revision))
              return stage(row.id, row.revision, data)
            },
          })
        },
      })
    },
  })
  return { workspace, close() { closed = true; return mutation } }
}
