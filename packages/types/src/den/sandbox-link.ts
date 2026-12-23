import { z } from "zod"

/**
 * An organization's sandbox link: the one place that says where OpenWork runs sandboxes for that organization
 * (its own Differently server). Every consumer that opens a sandbox for an organization asks the same question,
 * "which backend does this organization use for this kind of work, and why", and `decideSandboxBackend` is the one
 * rule that answers it. The project key is write-only: Den encrypts it at rest, hands it only to the headless runner,
 * and tells a browser no more than whether one is saved.
 */

export const SANDBOX_LINK_SCOPES = ["sandboxes:read", "sandboxes:write", "sandboxes:exec"] as const
export const SANDBOX_LINK_CAPABILITIES = ["exec", "files", "ports.expose"] as const

/** The kinds of work that open a sandbox for an organization. */
export const SANDBOX_USES = ["workbot_computer", "agent_computer", "cloud_computer", "registered_tool"] as const
export const sandboxUseSchema = z.enum(SANDBOX_USES)
export type SandboxUse = z.infer<typeof sandboxUseSchema>

/** The uses the headless runner asks Den about. */
export const SANDBOX_RUNNER_USES = ["workbot_computer", "agent_computer"] as const
export const sandboxRunnerUseSchema = z.enum(SANDBOX_RUNNER_USES)
export type SandboxRunnerUse = z.infer<typeof sandboxRunnerUseSchema>

/**
 * What a Differently server can do for each use today. A use with a non-empty `missing` list stays on its built-in
 * provider however the link is configured; the list names what the Differently adapter would need first.
 */
export const SANDBOX_USE_SUPPORT: Readonly<Record<SandboxUse, { missing: readonly string[] }>> = {
  workbot_computer: { missing: [] },
  agent_computer: { missing: [] },
  cloud_computer: { missing: ["volumes", "detached_exec", "lifecycle_auto_pause"] },
  registered_tool: { missing: ["cloud_computer", "differently_executor"] },
}

export const sandboxLinkPortModeSchema = z.enum(["native", "gateway"])
export type SandboxLinkPortMode = z.infer<typeof sandboxLinkPortModeSchema>

export const sandboxLinkSourceSchema = z.enum(["organization", "deployment", "none"])
export type SandboxLinkSource = z.infer<typeof sandboxLinkSourceSchema>

/** Who writes an organization's own link: an admin (UI, API or CLI) or configuration as code. */
export const sandboxLinkManagerSchema = z.enum(["admin", "config"])
export type SandboxLinkManager = z.infer<typeof sandboxLinkManagerSchema>

export const sandboxBackendSchema = z.enum(["differently", "builtin"])
export type SandboxBackend = z.infer<typeof sandboxBackendSchema>

export const sandboxDecisionReasonSchema = z.enum(["not_configured", "not_supported", "feature_off"])
export type SandboxDecisionReason = z.infer<typeof sandboxDecisionReasonSchema>

/** What a browser may see of a link. Never carries the key. */
export const sandboxLinkSchema = z.object({
  url: z.string(),
  projectId: z.string(),
  template: z.string(),
  portMode: sandboxLinkPortModeSchema,
  contractCommit: z.string().nullable(),
  hasApiKey: z.boolean(),
  updatedAt: z.iso.datetime().nullable(),
})
export type SandboxLink = z.infer<typeof sandboxLinkSchema>

export const sandboxUseStatusSchema = z.object({
  use: sandboxUseSchema,
  backend: sandboxBackendSchema,
  reason: sandboxDecisionReasonSchema.nullable(),
  missing: z.array(z.string()),
})
export type SandboxUseStatus = z.infer<typeof sandboxUseStatusSchema>

/**
 * The admin view. `link` is the organization's own link, or the deployment default it inherits (shown without a key,
 * and only where the deployment shares it). `editable` is false while configuration as code manages the link.
 */
export const sandboxLinkViewSchema = z.object({
  link: sandboxLinkSchema.nullable(),
  source: sandboxLinkSourceSchema,
  managedBy: sandboxLinkManagerSchema.nullable(),
  editable: z.boolean(),
  uses: z.array(sandboxUseStatusSchema),
})
export type SandboxLinkView = z.infer<typeof sandboxLinkViewSchema>

/**
 * Save and test take the same body. `apiKey` may be left out only while `url` equals the saved link's address;
 * Den then keeps (save) or uses (test) the saved key, so a key is never sent to an address it was not entered for.
 */
export const sandboxLinkInputSchema = z.strictObject({
  url: z.string().trim().min(1).max(512),
  projectId: z.string().trim().min(1).max(128),
  template: z.string().trim().min(1).max(128),
  portMode: sandboxLinkPortModeSchema.default("native"),
  contractCommit: z.string().trim().regex(/^[a-f0-9]{40}$/).nullable().optional(),
  apiKey: z.string().trim().min(1).max(512).optional(),
})
export type SandboxLinkInput = z.input<typeof sandboxLinkInputSchema>

export const sandboxLinkProblemSchema = z.enum([
  "address_not_allowed",
  "unreachable",
  "key_rejected",
  "operator_key",
  "wrong_project",
  "missing_scopes",
  "template_not_found",
  "no_ready_pool",
])
export type SandboxLinkProblem = z.infer<typeof sandboxLinkProblemSchema>

/**
 * The outcome of one connection test, as plain facts. Checks run in order and stop at the first failure: every field
 * after it is false and `problem` names it. `ok` is true only when all of them hold.
 */
export const sandboxLinkTestSchema = z.object({
  ok: z.boolean(),
  reachable: z.boolean(),
  keyAccepted: z.boolean(),
  projectKey: z.boolean(),
  projectMatches: z.boolean(),
  hasScopes: z.boolean(),
  templateFound: z.boolean(),
  poolReady: z.boolean(),
  problem: sandboxLinkProblemSchema.nullable(),
})
export type SandboxLinkTest = z.infer<typeof sandboxLinkTestSchema>

/** The link as the headless runner receives it, on its callback-token route only. Carries the key. */
export const sandboxRunnerLinkSchema = z.object({
  url: z.string(),
  projectId: z.string(),
  template: z.string(),
  portMode: sandboxLinkPortModeSchema,
  contractCommit: z.string().optional(),
  apiKey: z.string(),
})
export type SandboxRunnerLink = z.infer<typeof sandboxRunnerLinkSchema>

/**
 * Den's answer to the runner for one organization and use. `link` is present whenever one resolves, even with
 * `enabled` false, so sandboxes already opened there can still be reopened and removed.
 */
export const sandboxRunnerDecisionSchema = z.object({
  use: sandboxRunnerUseSchema,
  backend: sandboxBackendSchema,
  enabled: z.boolean(),
  portable: z.boolean(),
  source: sandboxLinkSourceSchema,
  reason: sandboxDecisionReasonSchema.nullable(),
  link: sandboxRunnerLinkSchema.optional(),
})
export type SandboxRunnerDecision = z.infer<typeof sandboxRunnerDecisionSchema>

export type SandboxDecision = {
  use: SandboxUse
  backend: SandboxBackend
  enabled: boolean
  source: SandboxLinkSource
  reason: SandboxDecisionReason | null
  missing: readonly string[]
}

/**
 * The one precedence rule. A use Differently cannot serve stays on the built-in provider. Otherwise the
 * organization's own link wins over the deployment default, which wins over the built-in provider. `gateOn` is the
 * consumer's feature flag: with it off the link is still named as the source, so existing sandboxes stay reachable,
 * but nothing new is opened there.
 */
export function decideSandboxBackend(input: {
  use: SandboxUse
  organizationLink: boolean
  deploymentLink: boolean
  gateOn: boolean
}): SandboxDecision {
  const missing = SANDBOX_USE_SUPPORT[input.use].missing
  const source: SandboxLinkSource = input.organizationLink ? "organization" : input.deploymentLink ? "deployment" : "none"
  if (missing.length > 0) return { use: input.use, backend: "builtin", enabled: false, source, reason: "not_supported", missing }
  if (source === "none") return { use: input.use, backend: "builtin", enabled: false, source, reason: "not_configured", missing }
  if (!input.gateOn) return { use: input.use, backend: "builtin", enabled: false, source, reason: "feature_off", missing }
  return { use: input.use, backend: "differently", enabled: true, source, reason: null, missing }
}
