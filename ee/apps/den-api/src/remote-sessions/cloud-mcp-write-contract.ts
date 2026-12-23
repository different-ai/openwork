import { z } from "zod"
import type { ExternalCapabilityExecuteResult } from "../mcp/external-capabilities.js"

export const cloudWriteFields = {
  write: z.literal(true),
  approval: z.strictObject({ requestId: z.string().regex(/^[\w-]{1,128}$/), approvedAt: z.union([z.iso.datetime(), z.number().int().positive()]) }).optional(),
  idempotencyKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}

const fields = z.object({ ...cloudWriteFields, name: z.string(), schemaDigest: z.string(), arguments: z.record(z.string(), z.unknown()) })
export type CloudConnectorWrite = z.infer<typeof fields>

export const cloudWriteOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal(200), body: z.object({ text: z.string(), truncated: z.boolean().optional(), outcome: z.literal("completed") }) }),
  z.object({ status: z.literal(400), body: z.object({ error: z.literal("invalid_connector_request") }) }),
  z.object({ status: z.literal(403), body: z.object({ error: z.enum(["needs_approval", "not_allowed", "policy_blocked"]), approvalUrl: z.string().optional() }) }),
  z.object({ status: z.literal(409), body: z.object({ error: z.enum(["outcome_unknown", "idempotency_conflict"]) }) }),
  z.object({ status: z.literal(429), body: z.object({ error: z.literal("rate_limited") }) }),
])
export type CloudConnectorWriteOutcome = z.infer<typeof cloudWriteOutcomeSchema>

export const unknownOutcome: CloudConnectorWriteOutcome = { status: 409, body: { error: "outcome_unknown" } }
export const needsApproval: CloudConnectorWriteOutcome = { status: 403, body: { error: "needs_approval" } }
export const invalidRequest: CloudConnectorWriteOutcome = { status: 400, body: { error: "invalid_connector_request" } }
export const notAllowed: CloudConnectorWriteOutcome = { status: 403, body: { error: "not_allowed" } }

export function cloudWriteOutcome(result: ExternalCapabilityExecuteResult): CloudConnectorWriteOutcome {
  if (!result.ok) {
    if (result.error === "outcome_unknown") return unknownOutcome
    if (result.error === "invalid_capability_arguments") return invalidRequest
    if (result.error === "needs_approval") return { status: 403, body: { error: "needs_approval", approvalUrl: result.approvalUrl } }
    return { status: 403, body: { error: result.error === "policy_blocked" ? "policy_blocked" : "not_allowed" } }
  }
  if (result.result.isError) return unknownOutcome
  const text = result.result.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")
  return { status: 200, body: { text: text.slice(0, 24_000), truncated: text.length > 24_000, outcome: "completed" } }
}
