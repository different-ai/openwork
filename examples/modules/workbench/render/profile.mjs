import { id, z, rev } from "../contracts.mjs"
import { object, light } from "./lighting.mjs"

export const controls = [
  { key: "diameter", label: "Diameter", unit: "mm", min: 80, max: 220, initial: 124 },
  { key: "height", label: "Height", unit: "mm", min: 65, max: 280, initial: 160 },
  { key: "flutes", label: "Flutes", unit: "count", min: 8, max: 60, initial: 28 },
]
export const dimensions = z.strictObject({
  unit: z.literal("mm"),
  ...Object.fromEntries(controls.map(c => [c.key, z.int().min(c.min).max(c.max)])),
})
export const model = z.strictObject({ dimensions, object, light })
export const profile = z.strictObject({
  contract: z.literal("vessel.render@1"), provider: id, firm: z.boolean(), cents: z.int().nonnegative(),
})
export const stage = z.strictObject({ key: id, revision: rev, digest: z.string().length(64), model })
export const dispatch = z.strictObject({
  operation: id, source: stage, ceiling: z.int().min(0).max(800),
})
export const output = z.strictObject({
  operation: id, digest: z.string().length(64), cents: z.int().nonnegative(), provider: id, png: z.string().base64().max(900_000),
})
