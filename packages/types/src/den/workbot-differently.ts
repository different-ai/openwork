import { z } from "zod"

/**
 * An organization's own Differently connection for Workbot computers (Den › Manage › Workbot), available while the
 * `workbotDifferently` feature is on. Den keeps one per organization. The project key is write-only: Den encrypts it
 * at rest, hands it only to the headless runner, and tells a browser no more than whether one is saved.
 */

export const WORKBOT_DIFFERENTLY_SCOPES = ["sandboxes:read", "sandboxes:write", "sandboxes:exec"] as const
export const WORKBOT_DIFFERENTLY_CAPABILITIES = ["exec", "files", "ports.expose"] as const

export const workbotDifferentlyPortModeSchema = z.enum(["native", "gateway"])
export type WorkbotDifferentlyPortMode = z.infer<typeof workbotDifferentlyPortModeSchema>

/** What a browser may see of a saved connection. Never carries the key. */
export const workbotDifferentlyConnectionSchema = z.object({
  url: z.string(),
  projectId: z.string(),
  template: z.string(),
  portMode: workbotDifferentlyPortModeSchema,
  contractCommit: z.string().nullable(),
  hasApiKey: z.boolean(),
  updatedAt: z.iso.datetime(),
})
export type WorkbotDifferentlyConnection = z.infer<typeof workbotDifferentlyConnectionSchema>

export const workbotDifferentlyConnectionViewSchema = z.object({
  connection: workbotDifferentlyConnectionSchema.nullable(),
})
export type WorkbotDifferentlyConnectionView = z.infer<typeof workbotDifferentlyConnectionViewSchema>

/**
 * Save and test take the same body. `apiKey` may be left out only while `url` equals the saved connection's address;
 * Den then keeps (save) or uses (test) the saved key, so a key is never sent to an address it was not entered for.
 */
export const workbotDifferentlyConnectionInputSchema = z.strictObject({
  url: z.string().trim().min(1).max(512),
  projectId: z.string().trim().min(1).max(128),
  template: z.string().trim().min(1).max(128),
  portMode: workbotDifferentlyPortModeSchema.default("native"),
  contractCommit: z.string().trim().regex(/^[a-f0-9]{40}$/).nullable().optional(),
  apiKey: z.string().trim().min(1).max(512).optional(),
})
export type WorkbotDifferentlyConnectionInput = z.input<typeof workbotDifferentlyConnectionInputSchema>

export const workbotDifferentlyProblemSchema = z.enum([
  "address_not_allowed",
  "unreachable",
  "key_rejected",
  "operator_key",
  "wrong_project",
  "missing_scopes",
  "template_not_found",
  "no_ready_pool",
])
export type WorkbotDifferentlyProblem = z.infer<typeof workbotDifferentlyProblemSchema>

/**
 * The outcome of one connection test, as plain facts. Checks run in order and stop at the first failure: every field
 * after it is false and `problem` names it. `ok` is true only when all of them hold.
 */
export const workbotDifferentlyTestSchema = z.object({
  ok: z.boolean(),
  reachable: z.boolean(),
  keyAccepted: z.boolean(),
  projectKey: z.boolean(),
  projectMatches: z.boolean(),
  hasScopes: z.boolean(),
  templateFound: z.boolean(),
  poolReady: z.boolean(),
  problem: workbotDifferentlyProblemSchema.nullable(),
})
export type WorkbotDifferentlyTest = z.infer<typeof workbotDifferentlyTestSchema>

/** What the headless runner receives for one organization, on its callback-token route only. Carries the key. */
export const workbotDifferentlyRunnerConnectionSchema = z.object({
  url: z.string(),
  projectId: z.string(),
  template: z.string(),
  portMode: workbotDifferentlyPortModeSchema,
  contractCommit: z.string().optional(),
  apiKey: z.string(),
})
export type WorkbotDifferentlyRunnerConnection = z.infer<typeof workbotDifferentlyRunnerConnectionSchema>

export const workbotDifferentlyRunnerPolicySchema = z.object({
  enabled: z.boolean(),
  portable: z.boolean(),
  connection: workbotDifferentlyRunnerConnectionSchema.optional(),
})
export type WorkbotDifferentlyRunnerPolicy = z.infer<typeof workbotDifferentlyRunnerPolicySchema>
