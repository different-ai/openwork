import { z } from "zod"
import { maxItems, wireName, wireValue } from "./wire-client.mjs"

function object(fields) {
  const shape = {}
  for (const { name, type, optional } of fields) {
    if (!wireName(name) || Object.hasOwn(shape, name)) throw new TypeError("Invalid or duplicate RPC field.")
    const value = schema(type)
    shape[name] = optional ? value.optional() : value
  }
  return z.strictObject(shape)
}

function schema(type) {
  switch (type.kind) {
    case "string": return z.string()
    case "number": return z.number()
    case "boolean": return z.boolean()
    case "null": return z.null()
    case "literal":
      if (typeof type.value === "string" || typeof type.value === "boolean" || Number.isFinite(type.value) ||
        type.value === null) return z.literal(type.value)
      break
    case "array": return z.array(schema(type.items)).max(maxItems)
    case "object": return object(type.fields)
    case "union":
      if (type.variants.length >= 2) return z.union(type.variants.map(schema))
  }
  throw new TypeError("Unsupported RPC type.")
}

// Reject invalid payloads before Zod reads properties or builds a separate
// diagnostic for every failed union branch in every row of a large array.
// Preprocessing preserves the closed schema exposed by z.toJSONSchema.
function checked(type) {
  return z.preprocess((value, ctx) => {
    try {
      return wireValue(value, type)
    } catch {
      ctx.addIssue({ code: "custom", message: "Expected bounded JSON matching the RPC signature." })
      return z.NEVER
    }
  }, schema(type))
}

export function schemas({ parameters, result }) {
  return {
    input: checked({ kind: "object", fields: parameters }),
    output: checked(result.kind === "void" ? { kind: "null" } : result),
  }
}
