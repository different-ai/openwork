import { z } from "zod"

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
  .refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON")
const kind = z.enum(["string", "number", "boolean", "null"])
const field = z.strictObject({
  name, types: z.array(kind).min(1).max(4).refine(values => new Set(values).size === values.length),
  optional: z.boolean().optional(), nonBlank: z.boolean().optional(),
}).refine(spec => !spec.nonBlank || spec.types.includes("string"))
const format = z.strictObject({
  collection: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  fields: z.array(field).min(1).max(24).refine(fields => new Set(fields.map(item => item.name)).size === fields.length),
})
export const workspaceFormats = z.array(format).min(1).max(32)
  .refine(items => new Set(items.map(item => item.collection)).size === items.length)
export type WorkspaceFormats = z.infer<typeof workspaceFormats>

export function recordCompatibility(formats: WorkspaceFormats | undefined, collection: string, data: Record<string, unknown>) {
  const entry = formats?.find(rule => rule.collection === collection)
  if (!entry) return "unchecked"
  for (const field of entry.fields) {
    if (!Object.hasOwn(data, field.name)) {
      if (field.optional) continue
      return "incompatible"
    }
    const value = data[field.name]
    if (typeof value === "string" && field.nonBlank && !value.trim()) return "incompatible"
    if (!field.types.some(type => type === (value === null ? "null" : typeof value))) return "incompatible"
  }
  return "compatible"
}
