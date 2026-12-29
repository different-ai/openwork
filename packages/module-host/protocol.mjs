import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"

export class Fault extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function check(ok, code = "forbidden", message = "This action is unavailable.", status = 403) {
  if (!ok) throw new Fault(status, code, message)
}

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/)
export const name = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+@[1-9]\d{0,3}$/).max(112)
export const issueSecret = () => randomBytes(32).toString("base64url")
export const digest = value => createHash("sha256").update(value).digest("hex")
export const json = value => JSON.stringify(value, (_, entry) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1))
    : entry)
export const fingerprint = value => digest(json(value))

export function parse(schema, input) {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const field = result.error.issues[0]?.path.join(".")
  throw new Fault(400, "invalid", field ? "Check the value of " + field + "." : "The request did not match the published schema.")
}

export function operation(action, title, input, handler, options = {}) {
  parse(name, action)
  check(typeof handler === "function" && title?.trim(), "missing_handler")
  const schema = z.toJSONSchema(input, { io: "input" })
  check(schema.type === "object" && schema.additionalProperties === false, "open_input", "Use a closed input object.")
  const effect = options.effect ?? "read"
  check(["read", "write", "provider"].includes(effect), "invalid_effect")
  const visibility = options.visibility ?? "internal"
  check(["internal", "external"].includes(visibility), "invalid_visibility")
  return { description: { action, title, schema, permission: action, effect, visibility,
    ...(options.requiresRequest === true && { requiresRequest: true }) },
    dependencies: z.array(name).max(64).parse(options.dependencies ?? []),
    input, handler, policy: options.policy, authorize: options.authorize, contextOnly: options.contextOnly === true, cache: options.cache !== false, effect, visibility }
}
