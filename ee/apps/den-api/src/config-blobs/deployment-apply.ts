import { deploymentBindings } from "./deployment-bindings.js"
import { checkDeploymentSsoActivation, normalizeDeploymentSsoItems, runWithDeploymentSsoTrust } from "./deployment-sso.js"
import { createHash } from "node:crypto"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthAccountTable, AuthUserTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  CONFIG_AREA_KEYS,
  CONFIG_BLOB_FORMAT,
  CONFIG_BLOB_FORMAT_VERSION,
  CONFIG_BLOCKING_FLAGS,
  EMPTY_CONFIG_DECISIONS,
  flattenConfigAreas,
  type ConfigApplyReport,
  type ConfigDecisions,
  type ConfigImportMode,
  type ConfigPlan,
  type ConfigPlanItem,
  type ConfigPlanSummary,
} from "@openwork/types/den/config-blobs"
import { buildPlan } from "./engine/index.js"
import { isPlainObject } from "./engine/util.js"
import { CONFIG_AREAS } from "./registry.js"
import { configSecretEnvPolicy } from "./env-secrets.js"
import { db } from "../db.js"
import { DEPLOYMENT_PRINCIPAL_EMAIL, DEPLOYMENT_PRINCIPAL_NAME } from "../deployment-principal.js"
import { env } from "../env.js"
import { getOrganizationFeatures } from "../features.js"
import { ensureBootstrapMembershipForOrganization, ensureSingletonOrganizationForUser, getSingletonOrganization, roleIncludesOwner } from "../orgs.js"
import { claimHeldChangeRequest } from "./repository.js"
import {
  parseEnvelope,
  ConfigBlobError,
  analyzeClaimedChangeRequest,
  applyClaimedChangeRequest,
  cancelChangeRequest,
  dryRunChangeRequest,
  getChangeRequestDetail,
  getChangeRequestPlan,
  getConfigBlobSettings,
  listChangeRequestSummaries,
  requestApply,
  submitChangeRequest,
  updateDecisions,
  type ConfigCaller,
  type ConfigOrganization,
} from "./service.js"

export type DeploymentApplyStatus = "unchanged" | "planned" | "applied" | "invalid" | "blocked" | "failed"

export type DeploymentApplyBlocker = {
  area: string
  name: string
  why: string
}

export type DeploymentApplyResult = {
  status: DeploymentApplyStatus
  digest: string
  organization: { id: string; slug: string } | null
  mode: ConfigImportMode
  changeRequestId: string | null
  summary: ConfigPlanSummary | null
  blocked: DeploymentApplyBlocker[]
  skipped: DeploymentApplyBlocker[]
  errors: string[]
  warnings: string[]
  report: Pick<ConfigApplyReport, "status" | "counts" | "failure"> | null
}

export type DeploymentApplyInput = {
  contents: string
  mode: ConfigImportMode
  allowDelete: boolean
  dryRun: boolean
  requireComplete?: boolean
  holdMs?: number
}

const DEFAULT_HOLD_MS = 10 * 60 * 1000
const HOLD_MARGIN_MS = 5 * 60 * 1000
const TICK_TO_DELETE = "tick to delete"

export function deploymentConfigDigest(contents: string): string {
  return `sha256:${createHash("sha256").update(contents, "utf8").digest("hex")}`
}

export function deploymentConfigBlob(contents: string): { ok: true; blob: unknown } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch {
    return { ok: false, error: "The config file is not valid JSON." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, error: "The config file must be a JSON object." }
  const file: Record<string, unknown> = { ...parsed }
  if (file.format === undefined) file.format = CONFIG_BLOB_FORMAT
  if (file.formatVersion === undefined) file.formatVersion = CONFIG_BLOB_FORMAT_VERSION
  if (file.scope === undefined) {
    const flat = flattenConfigAreas(file.areas)
    if (flat.errors.length > 0) return { ok: false, error: flat.errors[0] ?? "The config file's areas are not valid." }
    const scope = CONFIG_AREA_KEYS.filter((key) => flat.areas[key] !== undefined)
    if (scope.length === 0) return { ok: false, error: "The config file has no areas." }
    file.scope = scope
  }
  return { ok: true, blob: file }
}

async function ensureDeploymentUser(): Promise<typeof AuthUserTable.$inferSelect.id> {
  const find = async () => (await db.$primary.select({ id: AuthUserTable.id }).from(AuthUserTable).where(eq(AuthUserTable.email, DEPLOYMENT_PRINCIPAL_EMAIL)).limit(1))[0]?.id ?? null
  const existing = await find()
  if (existing) return existing
  const id = createDenTypeId("user")
  try {
    await db.insert(AuthUserTable).values({ id, name: DEPLOYMENT_PRINCIPAL_NAME, email: DEPLOYMENT_PRINCIPAL_EMAIL, emailVerified: false })
    return id
  } catch (error) {
    const raced = await find()
    if (raced) return raced
    throw error
  }
}

async function ensureDeploymentMembership(organizationId: typeof MemberTable.$inferSelect.organizationId, userId: typeof AuthUserTable.$inferSelect.id) {
  const find = async () => (await db.$primary
    .select({ id: MemberTable.id, role: MemberTable.role })
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId), isNull(MemberTable.removedAt)))
    .limit(1))[0] ?? null
  let member = await find()
  if (!member) {
    await ensureBootstrapMembershipForOrganization({ organizationId, userId, role: "owner", email: DEPLOYMENT_PRINCIPAL_EMAIL })
    member = await find()
  }
  if (!member) throw new Error("The deployment identity was removed from the organization. Restore it before applying configuration from the deployment.")
  if (!roleIncludesOwner(member.role)) throw new Error("The deployment identity is no longer an owner.")
  return member.id
}

export async function ensureDeploymentCaller(): Promise<{ org: ConfigOrganization; caller: ConfigCaller }> {
  const userId = await ensureDeploymentUser()
  const [account] = await db.$primary.select({ id: AuthAccountTable.id }).from(AuthAccountTable)
    .where(eq(AuthAccountTable.userId, userId)).limit(1)
  if (account) throw new Error("The deployment identity is linked to a sign-in account. Refusing to apply configuration.")
  let organization = await getSingletonOrganization(db.$primary)
  if (!organization) {
    await ensureSingletonOrganizationForUser(userId, { forceOwner: true })
    organization = await getSingletonOrganization(db.$primary)
  }
  if (!organization) throw new Error("The organization could not be created.")
  const memberId = await ensureDeploymentMembership(organization.id, userId)
  return deploymentContext(organization, userId, memberId)
}

async function deploymentContext(organization: NonNullable<Awaited<ReturnType<typeof getSingletonOrganization>>>, userId: string, memberId: string) {
  return {
    org: { id: organization.id, slug: organization.slug, name: organization.name, features: await getOrganizationFeatures(organization.id) },
    caller: {
      userId,
      memberId,
      apiKeyId: null,
      can: () => true,
      tokenAreas: null,
      authorize: async () => {},
      requireApprovalStepUp: () => {},
    },
  }
}

async function previewDeployment(blob: unknown, mode: ConfigImportMode) {
  const org = await getSingletonOrganization(db.$primary)
  if (!org) {
    const flat = parseEnvelope(blob)
    if (!flat.ok) return { plan: null, errors: flat.errors }
    const result = buildPlan({ areas: CONFIG_AREAS, blobAreas: flat.value.areas, scope: flat.value.blob.scope, mode,
      targetItems: new Map(), deployment: env.features.deployment, features: await getOrganizationFeatures(createDenTypeId("organization")),
      allowEnv: configSecretEnvPolicy(env.features.deployment, env.configBlobs.secretEnvAllowlist) })
    return { plan: result.plan, errors: result.fatalErrors }
  }
  const members = await db.$primary.select({ id: MemberTable.id, userId: MemberTable.userId, role: MemberTable.role, email: AuthUserTable.email })
    .from(MemberTable).innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, org.id), isNull(MemberTable.removedAt)))
  const owner = members.find(m => m.email === DEPLOYMENT_PRINCIPAL_EMAIL) ?? members.find(m => roleIncludesOwner(m.role))
  if (!owner?.userId || !roleIncludesOwner(owner.role)) throw new Error("The organization needs an active owner to plan configuration.")
  const context = await deploymentContext(org, owner.userId, owner.id)
  return dryRunChangeRequest(context.org, context.caller, { blob, mode })
}

function blockingFlags(item: ConfigPlanItem) {
  return item.flags.filter((flag) => CONFIG_BLOCKING_FLAGS.includes(flag))
}

function itemName(item: ConfigPlanItem): string {
  return item.blob?.name ?? item.target?.name ?? item.ref
}

function blockers(plan: ConfigPlan): DeploymentApplyBlocker[] {
  return plan.areas.flatMap((area) => area.items.flatMap((item) => {
    const flags = blockingFlags(item)
    if (flags.length === 0) return []
    const secrets = (item.secrets ?? []).filter((secret) => secret.decision === null && secret.sourceHadValue).map((secret) => `secret ${secret.field} has no value: give it "env" in the file`)
    return [{ area: area.area, name: itemName(item), why: [...flags, ...secrets, ...(item.reasons ?? [])].join("; ") }]
  }))
}

function skips(plan: ConfigPlan): DeploymentApplyBlocker[] {
  return plan.areas.flatMap((area) => area.items.flatMap((item) => (
    item.op === "skip" ? [{ area: area.area, name: itemName(item), why: (item.reasons ?? []).join("; ") || "Skipped by the configuration plan" }] : []
  )))
}

function pendingDeletes(plan: ConfigPlan): ConfigDecisions["deletes"] {
  if (plan.mode !== "mirror") return []
  return plan.areas.flatMap((area) => area.items.flatMap((item) => (
    item.op === "untouched" && item.target && (item.reasons ?? []).some((reason) => reason.includes(TICK_TO_DELETE))
      ? [{ area: area.area, targetId: item.target.id }]
      : []
  )))
}

function changeCount(summary: ConfigPlanSummary): number {
  return summary.create + summary.update + summary.rename + summary.delete
}

function planWarnings(plan: ConfigPlan): string[] {
  return plan.issues.filter((issue) => issue.level !== "info").map((issue) => (issue.area ? `${issue.area}: ${issue.message}` : issue.message))
}

function refusalMessage(error: unknown): string {
  if (error instanceof ConfigBlobError) return error.body.message ?? error.body.error
  return error instanceof Error ? error.message : String(error)
}

async function cancelIfOpen(org: ConfigOrganization, caller: ConfigCaller, id: string): Promise<void> {
  await cancelChangeRequest(org.id, id, caller).catch(() => undefined)
}

async function cancelEarlierDeploymentRequests(org: ConfigOrganization, caller: ConfigCaller): Promise<void> {
  const open = await listChangeRequestSummaries(org.id, caller, "open")
  for (const request of open) {
    if (request.createdBy.memberId === caller.memberId && request.status !== "applying") await cancelIfOpen(org, caller, request.id)
  }
}

export async function applyDeploymentConfig(input: DeploymentApplyInput): Promise<DeploymentApplyResult> {
  const digest = deploymentConfigDigest(input.contents)
  const result: DeploymentApplyResult = { status: "invalid", digest, organization: null, mode: input.mode, changeRequestId: null, summary: null, blocked: [], skipped: [], errors: [], warnings: [], report: null }
  const file = deploymentConfigBlob(input.contents)
  if (!file.ok) return { ...result, errors: [file.error] }

  if (env.orgMode !== "single_org" || env.features.deployment !== "self_hosted") return { ...result, errors: ["Use a self-hosted, single-organization server."] }

  let bindings: ReturnType<typeof deploymentBindings>
  try {
    bindings = deploymentBindings(file.blob, configSecretEnvPolicy(env.features.deployment, env.configBlobs.secretEnvAllowlist))
    await normalizeDeploymentSsoItems(bindings.ssoItems)
  } catch (error) {
    return { ...result, errors: [refusalMessage(error)] }
  }
  return runWithDeploymentSsoTrust(bindings.sso, () => applyResolvedDeploymentConfig(input, result, bindings))
}

/**
 * Before the organization exists no area can check its own items, so the job checks here that
 * every SSO connection it is asked to enable can be enabled, and writes nothing if one cannot.
 */
async function newInstallationSsoCheck(items: ReturnType<typeof deploymentBindings>["ssoItems"]): Promise<{ blocked: DeploymentApplyBlocker[]; warnings: string[] }> {
  if (items.length === 0 || await getSingletonOrganization(db.$primary)) return { blocked: [], warnings: [] }
  const blocked: DeploymentApplyBlocker[] = []
  const warnings: string[] = []
  for (const item of items) {
    const { protocol, saml } = item.spec
    if (protocol === "saml" && !(isPlainObject(saml) && typeof saml.cert === "string" && saml.cert.trim())) {
      blocked.push({ area: "settings.auth-security", name: item.name, why: "Enter the identity provider's signing certificate: saml.cert in the file, or the OPENWORK_IMPORT_SSO_<KEY>_CERT binding." })
    }
  }
  const enabled = items.filter((item) => item.spec.enabled === true)
  for (const [index, item] of enabled.entries()) {
    const { protocol, domains } = item.spec
    const check: Awaited<ReturnType<typeof checkDeploymentSsoActivation>> = index > 0
      ? { ok: false, message: "The deployment enables one SSO connection on a new installation. Set enabled to false on the others." }
      : (protocol !== "oidc" && protocol !== "saml") || !Array.isArray(domains) || !domains.every((domain): domain is string => typeof domain === "string")
        ? { ok: false, message: "The connection needs a protocol and a list of domains." }
        : await checkDeploymentSsoActivation({ organizationSlug: env.singleOrg.slug, spec: { protocol, domains }, existing: null })
    if (check.ok) warnings.push(...check.warnings)
    else blocked.push({ area: "settings.auth-security", name: item.name, why: check.message })
  }
  return { blocked, warnings }
}

/** A connection whose secret was left out of the file needs its environment binding: say which. */
function namedSecretBinding(blocker: DeploymentApplyBlocker, bindings: ReturnType<typeof deploymentBindings>): DeploymentApplyBlocker {
  const name = bindings.sso.unboundClientSecret
  if (!name || blocker.area !== "settings.auth-security" || !blocker.why.includes("oidc.clientSecret")) return blocker
  return { ...blocker, why: `${blocker.why}; set ${name} on the job` }
}

async function applyResolvedDeploymentConfig(input: DeploymentApplyInput, result: DeploymentApplyResult, bindings: ReturnType<typeof deploymentBindings>): Promise<DeploymentApplyResult> {
  let preview: Awaited<ReturnType<typeof dryRunChangeRequest>>
  try {
    preview = await previewDeployment(bindings.blob, input.mode)
    if (preview.plan) bindings.validate(preview.plan)
  } catch (error) {
    return { ...result, errors: [refusalMessage(error)] }
  }
  if (!preview.plan || preview.errors.length > 0) return { ...result, summary: preview.plan?.summary ?? null, errors: preview.errors.length > 0 ? preview.errors : ["The config file could not be planned."] }
  result.summary = preview.plan.summary
  const sources = bindings.used.map(name => `Environment binding: ${name}`)
  result.warnings = [...sources, ...planWarnings(preview.plan)]
  result.skipped = skips(preview.plan)

  if (input.requireComplete && result.skipped.length) return { ...result, status: "blocked", errors: ["Incomplete: requested items would be skipped."] }
  const previewBlockers = blockers(preview.plan).map((blocker) => namedSecretBinding(blocker, bindings))
  if (previewBlockers.length > 0) return { ...result, status: "blocked", blocked: previewBlockers }
  const sso = await newInstallationSsoCheck(bindings.ssoItems)
  if (sso.blocked.length > 0) return { ...result, status: "blocked", blocked: sso.blocked }
  result.warnings = [...result.warnings, ...sso.warnings]
  const previewDeletes = pendingDeletes(preview.plan)
  if (previewDeletes.length > 0 && !input.allowDelete) {
    return {
      ...result,
      status: "blocked",
      blocked: preview.plan.areas.flatMap((area) => area.items
        .filter((item) => previewDeletes.some((entry) => entry.area === area.area && entry.targetId === item.target?.id))
        .map((item) => ({ area: area.area, name: itemName(item), why: "the file leaves it out, so mirror mode would delete it: allow deletes to go ahead, or add it to the file" }))),
    }
  }
  if (changeCount(preview.plan.summary) === 0 && previewDeletes.length === 0) return { ...result, status: "unchanged" }
  if (input.dryRun) return { ...result, status: "planned" }

  const { org, caller } = await ensureDeploymentCaller()
  result.organization = { id: org.id, slug: org.slug }
  const settings = await getConfigBlobSettings(org.id)
  if (settings.requireSecondApprover) {
    return { ...result, status: "blocked", blocked: [{ area: "settings", name: "Require a second approver", why: "this organization requires a second person to approve every config change, so a deployment can't apply one on its own" }] }
  }

  const heldUntil = new Date(Date.now() + (input.holdMs ?? DEFAULT_HOLD_MS) + HOLD_MARGIN_MS)
  await cancelEarlierDeploymentRequests(org, caller)
  let id: string
  try {
    id = (await submitChangeRequest(org, caller, { blob: bindings.blob, mode: input.mode, title: `Deployment config ${result.digest.slice(0, 19)}`, autoApply: false }, { source: "api", heldUntil })).id
  } catch (error) {
    return { ...result, errors: [refusalMessage(error)] }
  }
  result.changeRequestId = id
  const requestId = normalizeDenTypeId("configChangeRequest", id)

  try {
    const analysis = await claimHeldChangeRequest(org.id, requestId, "analysis")
    if (!analysis) throw new Error(`Change request ${id} could not be analyzed by this job.`)
    const analyzed = await analyzeClaimedChangeRequest(analysis)
    let planned = await getChangeRequestPlan(org.id, id, caller)
    if (analyzed !== "needs_review" || !planned.plan) {
      const { changeRequest } = await getChangeRequestDetail(org.id, id, caller)
      await cancelIfOpen(org, caller, id)
      return { ...result, status: "invalid", errors: changeRequest.errors.length > 0 ? changeRequest.errors : [`The change request is ${analyzed ?? "not analyzed"}.`] }
    }
    const deletes = pendingDeletes(planned.plan)
    if (deletes.length && !input.allowDelete) throw new Error("The plan changed and would delete items.")
    if (deletes.length > 0) {
      await updateDecisions(org.id, id, caller, { ...EMPTY_CONFIG_DECISIONS, ...planned.decisions, deletes: [...planned.decisions.deletes, ...deletes] })
      planned = await getChangeRequestPlan(org.id, id, caller)
    }
    if (!planned.plan) throw new Error(`Change request ${id} lost its plan.`)
    result.summary = planned.plan.summary
    bindings.validate(planned.plan)
    result.warnings = [...sources, ...planWarnings(planned.plan)]
    result.skipped = skips(planned.plan)
    if (input.requireComplete && result.skipped.length) throw new Error("Incomplete: requested items would be skipped.")
    const stillBlocked = blockers(planned.plan).map((blocker) => namedSecretBinding(blocker, bindings))
    if (stillBlocked.length > 0) {
      await cancelIfOpen(org, caller, id)
      return { ...result, status: "blocked", blocked: stillBlocked }
    }

    await requestApply(org.id, id, caller, planned.plan.planHash, { heldUntil })
    const applying = await claimHeldChangeRequest(org.id, requestId, "apply")
    if (!applying) {
      await cancelIfOpen(org, caller, id)
      return { ...result, status: "failed", errors: ["Another configuration change is being applied to this organization. Run the job again when it has finished."] }
    }
    const status = await applyClaimedChangeRequest(applying)
    const detail = await getChangeRequestDetail(org.id, id, caller)
    result.report = detail.report ? { status: detail.report.status, counts: detail.report.counts, failure: detail.report.failure } : null
    if (status === "applied") {
      const setup = detail.report?.items.flatMap((item) => item.area === "settings.auth-security" ? item.warnings : []) ?? []
      return { ...result, status: "applied", warnings: [...new Set([...result.warnings, ...(detail.report?.warnings ?? []), ...setup])] }
    }
    await cancelIfOpen(org, caller, id)
    return { ...result, status: "failed", errors: detail.changeRequest.errors.length > 0 ? detail.changeRequest.errors : [`The change request ended as ${status ?? "unknown"}.`] }
  } catch (error) {
    await cancelIfOpen(org, caller, id)
    return { ...result, status: "failed", errors: [refusalMessage(error)] }
  }
}
