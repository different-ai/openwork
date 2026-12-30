import { z } from "zod"
import { Fault, check, fingerprint, id, name as actionName } from "../protocol.mjs"
import { resourcePermissions } from "../source/resources.mjs"
import { wireName, wireValue } from "../source/wire-client.mjs"

export const protocol = "openwork.backend.v1"
const moduleName = /^[a-z][a-z0-9-]{0,63}$/
const exportName = /^[a-z][a-zA-Z0-9]{0,63}$/
const reserved = new Set(("then await arguments eval break case catch class const continue debugger default delete do else " +
  "enum export extends false finally for function if import in instanceof new null return super switch this throw true " +
  "try typeof var void while with yield implements interface package private protected public static let").split(" "))

function requireShape(ok, path) {
  check(ok, "invalid_descriptor", "Unsupported backend declaration at " + path + ".", 400)
}

function exact(record, keys, path, optional = []) {
  requireShape(record && typeof record === "object" && !Array.isArray(record) &&
    keys.every(k => Object.hasOwn(record, k)) &&
    Object.keys(record).every(k => keys.includes(k) || optional.includes(k)), path)
}

export function actionFor(id, name) {
  requireShape(typeof id === "string" && moduleName.test(id), "id")
  requireShape(typeof name === "string" && exportName.test(name) && wireName(name) && !reserved.has(name), "name")
  const slug = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase()
  const action = "rpc-" + id + "." + slug + "@1"
  requireShape(actionName.safeParse(action).success, "action")
  return action
}

function names(list, accept, path) {
  requireShape(Array.isArray(list) && list.every(k => typeof k === "string" && accept(k)) &&
    new Set(list).size === list.length, path)
  return list.slice().sort()
}

function schemaReader() {
  let count = 0
  function read(value, path, depth = 0) {
    requireShape(++count <= 4096 && depth < 24 && value && typeof value === "object", path)
    if (Object.hasOwn(value, "const")) {
      exact(value, ["const"], path)
      requireShape(value.const === null || ["string", "number", "boolean"].includes(typeof value.const), path)
      return { const: value.const }
    }
    if (Object.hasOwn(value, "anyOf")) {
      exact(value, ["anyOf"], path)
      requireShape(Array.isArray(value.anyOf) && value.anyOf.length >= 2 && value.anyOf.length <= 64, path)
      return { anyOf: value.anyOf.map((item, n) => read(item, path + ".anyOf[" + n + "]", depth + 1)) }
    }
    if (value.type === "array") {
      exact(value, ["type", "items"], path)
      return { type: "array", items: read(value.items, path + ".items", depth + 1) }
    }
    if (value.type === "object") {
      exact(value, ["type", "properties", "additionalProperties"], path, ["required"])
      const keys = value.properties
      requireShape(value.additionalProperties === false && keys && typeof keys === "object" &&
        !Array.isArray(keys) && Object.keys(keys).length <= 128, path)
      const required = names(Object.hasOwn(value, "required") ? value.required : [], k => Object.hasOwn(keys, k), path + ".required")
      const properties = Object.fromEntries(Object.entries(keys).map(([k, v], i) => [
        k, read(v, path + ".properties[" + i + "]", depth + 1),
      ]))
      return { type: "object", properties, required, additionalProperties: false }
    }
    exact(value, ["type"], path)
    requireShape(["null", "string", "number", "integer", "boolean"].includes(value.type), path)
    return { type: value.type }
  }
  return read
}

function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

// The review surface is a closed subset. Silently dropping a check here would
// turn a stricter declaration into a more permissive one on another runtime.
export function parseDescriptor(raw) {
  let spec
  try { spec = wireValue(raw) } catch { throw new Fault(400, "invalid_descriptor", "Expected bounded JSON data.") }
  exact(spec, ["protocol", "id", "revision", "functions"], "backend")
  requireShape(spec.protocol === protocol, "protocol")
  requireShape(id.safeParse(spec.revision).success, "revision")
  requireShape(Array.isArray(spec.functions) && spec.functions.length > 0 && spec.functions.length <= 128, "functions")
  const actions = new Set()
  const schema = schemaReader()
  for (const [i, fn] of spec.functions.entries()) {
    const path = "functions[" + i + "]"
    exact(fn, ["name", "description", "input", "output", "permissions", "tool"], path)
    const action = actionFor(spec.id, fn.name)
    requireShape(!actions.has(action), path + ".name")
    actions.add(action)
    requireShape(typeof fn.description === "string" && fn.description.trim().length &&
      fn.description.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(fn.description), path + ".description")
    fn.input = schema(fn.input, path + ".input")
    requireShape(fn.input.type === "object", path + ".input")
    fn.output = schema(fn.output, path + ".output")
    fn.permissions = names(fn.permissions, key => resourcePermissions.includes(key), path + ".permissions")
    requireShape(typeof fn.tool === "boolean", path + ".tool")
  }
  return freeze(spec)
}

export function reviewDescriptor(raw) {
  const descriptor = parseDescriptor(raw)
  const permissions = [...new Set(descriptor.functions.flatMap(fn => fn.permissions))].sort()
  const actions = descriptor.functions.map(fn => actionFor(descriptor.id, fn.name))
  const tools = descriptor.functions.filter(fn => fn.tool).map(fn => fn.name)
  return freeze({ descriptor, digest: fingerprint(descriptor), permissions, actions, tools })
}

export async function describeBackend(backend, { signal } = {}) {
  signal?.throwIfAborted()
  const result = await backend.describe({ signal })
  signal?.throwIfAborted()
  return reviewDescriptor(result)
}

// Validate the same JSON on both sides of the transport. Bound union work
// independently from payload size, including failed arms of nested anyOf.
export function validated(schema, input, output = false) {
  let budget = 500_000
  function matches(s, v) {
    if (--budget < 0) throw new TypeError()
    if (s.anyOf) return s.anyOf.some(arm => matches(arm, v))
    if (Object.hasOwn(s, "const")) return s.const === v
    switch (s.type) {
      case "null": return v === null
      case "integer": return Number.isSafeInteger(v)
      case "array": return Array.isArray(v) && v.every(item => matches(s.items, item))
      case "object":
        return v !== null && typeof v === "object" && !Array.isArray(v) &&
          s.required.every(k => Object.hasOwn(v, k)) &&
          Object.keys(v).every(k => Object.hasOwn(s.properties, k) && matches(s.properties[k], v[k]))
      default: return typeof v === s.type
    }
  }
  try {
    const value = wireValue(input)
    if (matches(schema, value)) return value
  } catch { /* Return one bounded diagnostic without private data. */ }
  throw output
    ? new Fault(502, "invalid_result", "The backend result did not match its reviewed schema.")
    : new Fault(400, "invalid", "Check the function input.")
}

// Operation registration needs an object for discovery. The host replaces
// this top-level projection with the exact reviewed JSON Schema.
export function operationInput(schema) {
  const keys = Object.keys(schema.properties).map(k => [k, z.unknown().optional()])
  return z.preprocess(value => validated(schema, value), z.strictObject(Object.fromEntries(keys)))
}
