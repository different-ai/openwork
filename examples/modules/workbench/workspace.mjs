import { name, fingerprint } from "../../../packages/module-host/index.mjs"
import { pack, z, fields, write, person, rev, check } from "./contracts.mjs"

const viewId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const placement = z.strictObject({ view: viewId, requires: z.array(name).min(1).max(32) })
const recipe = z.strictObject({
  format: z.literal("workspace.recipe@1"), start: viewId.nullable(), layout: z.enum(["tiles", "rows"]),
  tools: z.array(placement).min(1).max(32),
})
const binding = ctx => fingerprint([ctx.identity.actor, ctx.identity.app])
const catalog = ctx => z.array(placement).max(64).parse(ctx.rules.views ?? [])
const permitted = (ctx, tool) => tool.requires.every(scope => ctx.can(scope))
const station = ctx => ctx.rules.startup?.[ctx.identity.app]
const resolve = ctx => {
  const row = ctx.get("preferences", binding(ctx))
  const available = catalog(ctx).filter(tool => permitted(ctx, tool))
  const fixed = station(ctx)
  if (fixed) {
    const tools = available.filter(item => item.view === fixed)
    return { revision: 0, start: tools[0]?.view ?? null, layout: "tiles", tools, available: tools, managed: true }
  }
  const tools = row ? row.value.views.flatMap(view => available.filter(item => item.view === view)) : available
  const start = tools.some(item => item.view === row?.value.start) ? row.value.start : null
  return { revision: row?.revision ?? 0, start, layout: row?.value.layout ?? "tiles", tools, available }
}
function compatible(ctx, spec) {
  const views = new Set(spec.tools.map(tool => tool.view))
  check(views.size === spec.tools.length && (!spec.start || views.has(spec.start)), "invalid_layout")
  const installed = catalog(ctx)
  for (const tool of spec.tools) {
    const match = installed.find(item => item.view === tool.view)
    check(match && permitted(ctx, match) && fingerprint([...match.requires].sort()) === fingerprint([...tool.requires].sort()),
      "missing_requirement", "This account lacks a required tool or version. Nothing was installed.")
  }
}
function update(ctx, revision, layout, views, start) {
  person(ctx)
  check(!station(ctx), "managed_device", "A manager sets up this device.")
  const preferences = ctx.put("preferences", binding(ctx), revision, { layout, views, start })
  return { revision: preferences.revision, ...preferences.value }
}
export const workspace = pack("workspace", {
  open: fields("Read the launcher for this person and client", {}, ctx => ({ ...resolve(ctx), actor: ctx.identity.actor })),
  start: write("Choose a startup view on this client", { view: viewId.nullable() }, (ctx, { view }) => {
    const active = resolve(ctx)
    check(!view || active.available.some(tool => tool.view === view), "view_forbidden")
    const selected = active.tools.map(tool => tool.view)
    if (view && !selected.includes(view)) selected.push(view)
    return update(ctx, active.revision, active.layout, selected, view)
  }),
  export: fields("Export the view layout and operation requirements", {}, ctx => {
    const { layout, tools, start } = resolve(ctx)
    return recipe.parse({ format: "workspace.recipe@1", start, tools, layout })
  }),
  inspect: fields("Check a portable recipe with my permissions", { recipe }, (ctx, input) => {
    compatible(ctx, input.recipe)
    const active = resolve(ctx)
    return { ...input.recipe, revision: active.revision, actor: ctx.identity.actor }
  }),
  install: write("Install this layout in my own account", { recipe, revision: rev }, (ctx, input) => {
    compatible(ctx, input.recipe)
    const { layout, tools, start } = input.recipe
    return update(ctx, input.revision, layout, tools.map(tool => tool.view), start)
  }),
  restore: write("Restore the trusted launcher and all eligible apps", {}, ctx => {
    const { revision, available } = resolve(ctx)
    return update(ctx, revision, "tiles", available.map(tool => tool.view), null)
  }),
})
