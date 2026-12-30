import { operation, check, id, z } from "../../../packages/module-host/index.mjs"
export { z, id, check }
export const rev = z.int().nonnegative()
export const caption = z.string().trim().min(1).max(140)
export const empty = {}
export const key = { key: id }
export const version = { key: id, revision: rev }
export const cursor = { key: id, cursor: rev.default(0) }
export const person = ctx => check(ctx.identity.kind === "person", "human_required", "Open this in your own account.")
export const current = (ctx, collection, key) => {
  const row = ctx.get(collection, key)
  check(row?.value, "not_found", "This item is unavailable.", 404)
  return row
}
export const next = (ctx, collection, row, changes, detail) =>
  ctx.put(collection, row.key, row.revision, { ...row.value, ...changes }, detail)
export const fields = (description, schema, handler, opts = {}) => ({ description, schema, handler, ...opts })
export const write = (...args) => ({ ...fields(...args), effect: "write" })
export const provide = (...args) => ({ ...fields(...args), effect: "provider" })
export function pack(namespace, definitions) {
  const operations = Object.entries(definitions).map(([slug, definition]) => {
    const { description, schema, handler, only, version = 1, ...opts } = definition
    const action = namespace + "." + slug + "@" + version
    return operation(action, description, z.strictObject(schema), handler, {
      visibility: "external", ...opts, authorize: only,
    })
  })
  return { id: namespace, operations }
}
export const publicNames = packages => packages.flatMap(item => item.operations.map(op => op.description.action))
export function page(context, collection, key, cursor) {
  const row = current(context, collection, key)
  const events = context.history(collection, key, cursor)
  return { ...row, events, cursor: events.at(-1)?.cursor ?? cursor }
}

export function listAll(ctx, collection) {
  const rows = []
  for (;;) {
    const page = ctx.list(collection, rows.at(-1)?.key ?? "", 200)
    rows.push(...page)
    if (page.length < 200) return rows
  }
}
