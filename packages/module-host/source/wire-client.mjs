// Shared by the generated browser proxy and the host before either serializes a value.
export const maxItems = 10_000
const maxBytes = 1_048_576

export function wireName(key) {
  return typeof key === "string" && key.length > 0 && key.length <= 128 && !/[\u0000-\u001f]/.test(key) &&
    !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON"
}

function requireValid(ok) {
  if (!ok) throw new TypeError("Invalid RPC value.")
}

function data(value, key) {
  const field = Object.getOwnPropertyDescriptor(value, key)
  requireValid(field?.enumerable && Object.hasOwn(field, "value"))
  return field.value
}

function arrayLength(value) {
  requireValid(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype)
  const length = value.length
  requireValid(length <= maxItems && Reflect.ownKeys(value).length === length + 1)
  return length
}

// Only copy own data properties. JSON.stringify alone would run getters and
// toJSON, coerce non-finite numbers and silently discard undefined or hidden keys.
export function wireValue(value, type) {
  const ancestors = new Set()
  let nodes = 0
  let text = 0
  function copy(item) {
    requireValid(++nodes <= 100_000 && ancestors.size <= 64)
    if (item === null || typeof item === "boolean") return item
    if (typeof item === "string") {
      text += item.length
      requireValid(text <= maxBytes)
      return item
    }
    if (typeof item === "number") {
      requireValid(Number.isFinite(item))
      return item === 0 ? 0 : item
    }
    requireValid(typeof item === "object" && !ancestors.has(item))
    ancestors.add(item)
    let result
    if (Array.isArray(item)) {
      const length = arrayLength(item)
      result = []
      for (let i = 0; i < length; i++) result.push(copy(data(item, i)))
    } else {
      const prototype = Object.getPrototypeOf(item)
      requireValid(prototype === null || prototype === Object.prototype)
      result = {}
      for (const key of Reflect.ownKeys(item)) {
        requireValid(wireName(key))
        text += key.length
        requireValid(text <= maxBytes)
        result[key] = copy(data(item, key))
      }
    }
    ancestors.delete(item)
    return result
  }
  const result = copy(value)
  if (type) requireValid(matches(type, result))
  requireValid(new TextEncoder().encode(JSON.stringify(result)).length <= maxBytes)
  return result
}

function matches(type, value) {
  switch (type.kind) {
    case "string": case "number": case "boolean": return typeof value === type.kind
    case "null": return value === null
    case "literal": return value === type.value
    case "union": return type.variants.some(variant => matches(variant, value))
    case "array": return Array.isArray(value) && value.every(item => matches(type.items, item))
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false
      let remaining = Object.keys(value).length
      for (const field of type.fields) {
        if (!Object.hasOwn(value, field.name)) {
          if (!field.optional) return false
          continue
        }
        if (!matches(field.type, value[field.name])) return false
        remaining--
      }
      return remaining === 0
    }
    default: return false
  }
}

export function encode({ parameters }, args) {
  try {
    const length = arrayLength(args)
    requireValid(length <= parameters.length)
    const input = {}
    for (const [index, field] of parameters.entries()) {
      requireValid(wireName(field.name))
      const value = index < length ? data(args, index) : undefined
      if (value === undefined && field.optional) continue
      input[field.name] = value
    }
    return wireValue(input, { kind: "object", fields: parameters })
  } catch {
    throw new TypeError("The arguments do not match the RPC signature.")
  }
}

export function decode({ result }, value) {
  try {
    if (result.kind === "void" && value === null) return undefined
    return wireValue(value, result)
  } catch {
    throw new TypeError("The result does not match the RPC signature.")
  }
}
