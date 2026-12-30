import { z } from "zod"
import { check, Fault, id, parse } from "../protocol.mjs"
import { wireName, wireValue } from "../source/wire-client.mjs"
import { actionFor, parseDescriptor, protocol, validated } from "./contract.mjs"

const invalid = () => new Fault(400, "invalid_descriptor", "Expected a reviewed TypeScript service with named exports.")

function expect(ok) {
  if (!ok) throw invalid()
}

function exact(value, required, optional = []) {
  expect(value && typeof value === "object" && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key)))
}

function object(fields, parameters = false) {
  expect(Array.isArray(fields) && (parameters ? fields.length <= 16 : fields.length > 0 && fields.length <= 128))
  const properties = {}
  const required = []
  for (const field of fields) {
    exact(field, ["name", "type", "optional"])
    expect(wireName(field.name) && !Object.hasOwn(properties, field.name) && typeof field.optional === "boolean")
    properties[field.name] = schema(field.type)
    if (!field.optional) required.push(field.name)
  }
  return { type: "object", properties, required, additionalProperties: false }
}

function schema(type, result = false) {
  switch (type?.kind) {
    case "string": case "number": case "boolean": case "null":
      exact(type, ["kind"])
      return { type: type.kind }
    case "void":
      exact(type, ["kind"])
      expect(result)
      return { type: "null" }
    case "literal":
      exact(type, ["kind", "value"])
      expect(typeof type.value !== "string" || type.value.length <= 4096)
      return { const: type.value }
    case "object":
      exact(type, ["kind", "fields"])
      return object(type.fields)
    case "array":
      exact(type, ["kind", "items"])
      return { type: "array", items: schema(type.items) }
    case "union":
      exact(type, ["kind", "variants"])
      expect(Array.isArray(type.variants))
      return { anyOf: type.variants.map(variant => schema(variant)) }
    default: throw invalid()
  }
}

const metadata = z.strictObject({
  id, functions: z.array(z.unknown()).min(1).max(64), permissions: z.array(z.string()).max(64),
  name: z.string().trim().min(1).max(90).optional(),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/).optional(),
  entry: z.string().max(280).regex(/\.m?ts$/).optional(),
  files: z.array(z.string().min(1)).optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})

// Read the data in review.json, never the executable server bundle or a legacy default export.
function translate(raw, revision) {
  let service
  try { service = metadata.parse(wireValue(raw)) } catch { throw invalid() }
  const voids = new Set()
  const functions = service.functions.map(fn => {
    exact(fn, ["name", "title", "action", "tool", "parameters", "result"], ["description"])
    expect(fn.action === actionFor(service.id, fn.name))
    expect(typeof fn.title === "string" && fn.title.trim() && !/[\p{Cc}\p{Cf}]/u.test(fn.title))
    expect(!Object.hasOwn(fn, "description") || (fn.tool === true && typeof fn.description === "string"))
    const input = object(fn.parameters, true)
    const output = schema(fn.result, true)
    if (fn.result.kind === "void") voids.add(fn.name)
    // The compiler reviews permissions per service, so a read-sounding name cannot narrow them.
    return {
      name: fn.name, description: fn.description ?? fn.title, input, output,
      permissions: service.permissions, tool: fn.tool,
    }
  })
  return { descriptor: parseDescriptor({ protocol, id: service.id, revision, functions }), voids }
}

export function descriptorFromTypeScript(service, revision) {
  return translate(service, revision).descriptor
}

const invocation = z.strictObject({
  protocol: z.literal(protocol), id, revision: id, name: id, requestId: id,
  input: z.unknown(), permissions: z.array(z.string()),
  actor: z.strictObject({
    organizationId: id, installationId: id, memberId: id, actorId: id, kind: z.enum(["person", "agent"]),
  }).refine(actor => (actor.kind === "person") === (actor.actorId === actor.memberId)),
})

function live(signal) {
  check(!signal?.aborted, "cancelled", "The request was cancelled.", 409)
}

// Operator-only binding. The installing host authenticates and authorizes the actor.
// Never mount invoke as a browser endpoint or infer credentials from function input.
export function typescriptBackend(service, revision, dispatch) {
  check(typeof dispatch === "function", "invalid_backend", "Supply a trusted TypeScript implementation.", 400)
  const { descriptor, voids } = translate(service, revision)
  return Object.freeze({
    async describe({ signal } = {}) {
      live(signal)
      return descriptor
    },
    async invoke(raw, { signal } = {}) {
      live(signal)
      let data
      try { data = wireValue(raw) } catch { throw new Fault(400, "invalid", "Expected a JSON invocation.") }
      const call = parse(invocation, data)
      const fn = descriptor.functions.find(fn => fn.name === call.name)
      check(fn && call.id === descriptor.id && call.revision === descriptor.revision, "review_changed")
      check(call.permissions.length === fn.permissions.length &&
        fn.permissions.every(key => call.permissions.includes(key)), "unapproved_resource")
      if (call.actor.kind === "agent") {
        check(fn.tool && fn.permissions.every(key => key === "identity.read" || key === "storage.read"), "access_denied")
      }
      const input = validated(fn.input, call.input)
      live(signal)
      const cancelled = Promise.withResolvers()
      signal?.addEventListener("abort", cancelled.resolve, { once: true })
      let result
      try {
        const work = dispatch({
          name: fn.name, input, requestId: call.requestId,
          actor: Object.freeze(call.actor), permissions: fn.permissions,
        }, { signal })
        result = signal ? await Promise.race([work, cancelled.promise]) : await work
      } catch {
        live(signal)
        throw new Fault(502, "backend_failed", "The TypeScript backend could not complete the request.")
      } finally {
        signal?.removeEventListener("abort", cancelled.resolve)
      }
      live(signal)
      return validated(fn.output, voids.has(fn.name) && result === undefined ? null : result, true)
    },
  })
}
