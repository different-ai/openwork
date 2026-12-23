import { and, desc, eq, inArray, max } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  MemberTable,
  type OrgSecretBoundary,
  OrgSecretGrantTable,
  type OrgSecretRuleDecision,
  OrgSecretRuleTable,
  OrgSecretTable,
  type OrgSecretType,
  type OrgSecretUseOutcome,
  type OrgSecretUseSurface,
  OrgSecretUseTable,
  PersonalAgentTable,
} from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { keysetAfter, keysetPage, type KeysetCursor } from "../list-pagination.js"
import { orgSecretTableMissing } from "./cleanup.js"
import { recordOrgSecretUse } from "./use-log.js"
import {
  authorizeAndOpenOrgSecret,
  deleteOrgSecretRule,
  evaluateOrgSecretAccess,
  resolveActiveAgentMemberId,
  type FullSecretRow,
  memberTeamIds,
  metadataColumns,
  readFullSecretByIdOrName,
  readSecretMetadataByIdOrName,
  RETIRED_SECRET_TYPE_MESSAGE,
  type SecretServiceError,
  setOrgSecretRule,
  strongestSecretRule,
} from "./service.js"

type OrganizationId = DenTypeId<"organization">
type SecretId = DenTypeId<"orgSecret">
type MemberId = DenTypeId<"member">
type AgentId = DenTypeId<"personalAgent">

export type OrgSecretUseRequest =
  | { kind: "cli_env"; command: string }
  | { kind: "web_login"; origin: string }

export type OrgSecretUseFailure =
  | SecretServiceError
  | { status: 409; error: "rule_set_by_organization"; message: string }

export type UsableOrgSecret = {
  id: SecretId
  name: string
  description: string | null
  secretType: OrgSecretType
  executionBoundary: OrgSecretBoundary
  targetHost: string | null
  targetCommand: string | null
  headerName: string | null
  envName: string | null
  loginUsername: string | null
}

export type OrgSecretRelease =
  | { kind: "cli_env"; envName: string; value: string }
  | { kind: "web_login"; username: string; password: string }

export type MyOrgSecret = {
  secret: UsableOrgSecret
  access: {
    effectiveRule: OrgSecretRuleDecision
    myRule: OrgSecretRuleDecision | null
    organizationRule: OrgSecretRuleDecision | null
    canChooseAlways: boolean
  }
  lastUsedAt: string | null
}

export type OrgSecretActivityEntry = {
  id: DenTypeId<"orgSecretUse">
  at: string
  secretId: SecretId
  secretName: string
  secretType: string
  member: { id: MemberId; name: string | null; email: string | null }
  agent: { id: AgentId; name: string | null } | null
  surface: OrgSecretUseSurface
  target: string
  outcome: OrgSecretUseOutcome
  approval: string | null
}

function usableSecret(row: {
  id: SecretId
  name: string
  description: string | null
  secretType: OrgSecretType
  executionBoundary: OrgSecretBoundary
  targetHost: string | null
  targetCommand: string | null
  headerName: string | null
  envName: string | null
  loginUsername: string | null
}): UsableOrgSecret {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    secretType: row.secretType,
    executionBoundary: row.executionBoundary,
    targetHost: row.targetHost,
    targetCommand: row.targetCommand,
    headerName: row.headerName,
    envName: row.envName,
    loginUsername: row.loginUsername,
  }
}

function usableSecretFromFull(row: FullSecretRow): UsableOrgSecret {
  return usableSecret({
    id: row.id,
    name: row.name,
    description: row.description,
    secretType: row.secret_type,
    executionBoundary: row.execution_boundary,
    targetHost: row.target_host,
    targetCommand: row.target_command,
    headerName: row.header_name,
    envName: row.env_name,
    loginUsername: row.login_username,
  })
}

function checkUseTarget(secret: FullSecretRow, use: OrgSecretUseRequest): { ok: true; target: string } | { ok: false; target: string; message: string } {
  if (use.kind === "cli_env") {
    const command = use.command.trim()
    if (command !== secret.target_command) {
      return {
        ok: false,
        target: command,
        message: `This secret is locked to the command "${secret.target_command ?? ""}" and cannot be given to "${command}".`,
      }
    }
    return { ok: true, target: command }
  }

  let parsed: URL
  try {
    parsed = new URL(use.origin)
  } catch {
    return { ok: false, target: use.origin, message: "The page address is not a valid https:// address." }
  }
  const shown = parsed.origin
  if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username || parsed.password) {
    return { ok: false, target: shown, message: "A website login is only filled on an https:// page on the standard port." }
  }
  if (parsed.hostname.toLowerCase() !== secret.target_host) {
    return {
      ok: false,
      target: shown,
      message: `This login is locked to "${secret.target_host ?? ""}" and cannot be filled on "${parsed.hostname}".`,
    }
  }
  return { ok: true, target: shown }
}

export async function useOrgSecret(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actingMemberId: MemberId
  agentId?: AgentId | null
  surface: "cli" | "desktop"
  use: OrgSecretUseRequest
  approval?: "once" | "always"
  preflight?: boolean
}): Promise<
  | {
      ok: true
      secret: UsableOrgSecret
      decision: "allow" | "ask"
      canChooseAlways: boolean
      release: OrgSecretRelease | null
    }
  | { ok: false; failure: OrgSecretUseFailure }
> {
  const secret = await readFullSecretByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  if (secret.secret_type !== "cli_env" && secret.secret_type !== "web_login") {
    return {
      ok: false,
      failure: {
        status: 409,
        error: "wrong_secret_type",
        message:
          secret.secret_type === "http_header"
            ? `"${secret.name}" is an API key. It never leaves OpenWork Cloud: send a request with it instead.`
            : RETIRED_SECRET_TYPE_MESSAGE,
      },
    }
  }
  if (secret.secret_type !== input.use.kind) {
    return {
      ok: false,
      failure: {
        status: 409,
        error: "wrong_secret_type",
        message:
          secret.secret_type === "cli_env"
            ? `"${secret.name}" is a command-line secret for "${secret.target_command ?? ""}", not a website login.`
            : `"${secret.name}" is a website login for "${secret.target_host ?? ""}", not a command-line secret.`,
      },
    }
  }

  const record = (outcome: OrgSecretUseOutcome, target: string) =>
    recordOrgSecretUse({
      organizationId: input.organizationId,
      secretId: secret.id,
      secretName: secret.name,
      secretType: secret.secret_type,
      memberId: input.actingMemberId,
      agentId: input.agentId,
      surface: input.surface,
      target,
      outcome,
      approval: outcome === "released" ? (input.approval ?? null) : null,
    })

  const target = checkUseTarget(secret, input.use)
  if (!target.ok) {
    await record("wrong_target", target.target)
    return { ok: false, failure: { status: 403, error: "wrong_target", message: target.message } }
  }

  if (secret.execution_boundary !== "desktop_allowed") {
    await record("wrong_boundary", target.target)
    return {
      ok: false,
      failure: {
        status: 403,
        error: "cloud_only_boundary",
        message: "This secret is set to OpenWork Cloud only, and OpenWork Cloud cannot run it yet. An admin can store it again as usable on people's computers.",
      },
    }
  }

  const evaluated = await evaluateOrgSecretAccess({
    organizationId: input.organizationId,
    secretId: secret.id,
    actingMemberId: input.actingMemberId,
    agentId: input.agentId,
  })
  if (!evaluated.ok) {
    await record(evaluated.denial, target.target)
    return { ok: false, failure: evaluated.failure }
  }

  if (evaluated.access.actingIsAgent) {
    await record("not_allowed", target.target)
    return {
      ok: false,
      failure: { status: 403, error: "forbidden", message: "A secret is only released to a person, never to an agent acting on its own." },
    }
  }

  const decision = evaluated.access.effectiveRule
  const canChooseAlways = !evaluated.access.orgOrTeamAsks
  const shown = usableSecretFromFull(secret)
  if (input.preflight) {
    return { ok: true, secret: shown, decision, canChooseAlways, release: null }
  }

  if (decision === "ask" && !input.approval) {
    await record("approval_required", target.target)
    return {
      ok: false,
      failure: {
        status: 403,
        error: "approval_required",
        message: "Using this secret needs the person's approval, once or always.",
      },
    }
  }

  const opened = await authorizeAndOpenOrgSecret({
    organizationId: input.organizationId,
    secret,
    actingMemberId: input.actingMemberId,
    agentId: input.agentId,
    surface: "desktop",
    approval: input.approval,
  })
  if (!opened.ok) {
    await record("failed", target.target)
    return { ok: false, failure: opened.failure }
  }

  await record("released", target.target)
  const release: OrgSecretRelease =
    secret.secret_type === "cli_env"
      ? { kind: "cli_env", envName: secret.env_name ?? "", value: opened.plaintext }
      : { kind: "web_login", username: secret.login_username ?? "", password: opened.plaintext }
  return { ok: true, secret: shown, decision, canChooseAlways, release }
}

export async function grantedSecretIds(organizationId: OrganizationId, memberId: MemberId, teamIds: string[]): Promise<SecretId[]> {
  const grants = await db.$primary
    .select({
      secretId: OrgSecretGrantTable.secret_id,
      orgWide: OrgSecretGrantTable.org_wide,
      teamId: OrgSecretGrantTable.team_id,
      memberId: OrgSecretGrantTable.member_id,
    })
    .from(OrgSecretGrantTable)
    .where(eq(OrgSecretGrantTable.organization_id, organizationId))
  const teams = new Set(teamIds)
  const ids = new Set<SecretId>()
  for (const grant of grants) {
    if (grant.orgWide || grant.memberId === memberId || (grant.teamId && teams.has(grant.teamId))) ids.add(grant.secretId)
  }
  return [...ids]
}

export async function listMyOrgSecrets(organizationId: OrganizationId, memberId: MemberId, runAgentId?: AgentId | null): Promise<MyOrgSecret[]> {
  if (runAgentId) return listAgentOrgSecrets(organizationId, memberId, runAgentId)
  const teamIds = await memberTeamIds(organizationId, memberId)
  const secretIds = await grantedSecretIds(organizationId, memberId, teamIds)
  if (secretIds.length === 0) return []

  const [rows, rules, lastUsed] = await Promise.all([
    db.$primary
      .select(metadataColumns)
      .from(OrgSecretTable)
      .where(and(eq(OrgSecretTable.organization_id, organizationId), inArray(OrgSecretTable.id, secretIds))),
    db.$primary
      .select({
        secretId: OrgSecretRuleTable.secret_id,
        subjectKind: OrgSecretRuleTable.subject_kind,
        subjectId: OrgSecretRuleTable.subject_id,
        rule: OrgSecretRuleTable.rule,
      })
      .from(OrgSecretRuleTable)
      .where(and(eq(OrgSecretRuleTable.organization_id, organizationId), inArray(OrgSecretRuleTable.secret_id, secretIds))),
    myLastUsed(organizationId, memberId, secretIds),
  ])

  const teams = new Set<string>(teamIds)
  return rows
    .filter((row) => row.secretType !== "mcp_header" && row.secretType !== "ssh_key")
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((row) => {
      const own = rules.filter((rule) => rule.secretId === row.id)
      const organizationRules = own
        .filter((rule) => rule.subjectKind === "organization" || (rule.subjectKind === "team" && teams.has(rule.subjectId)))
        .map((rule) => rule.rule)
      const myRule = own.find((rule) => rule.subjectKind === "member" && rule.subjectId === memberId)?.rule ?? null
      const organizationRule = organizationRules.length ? strongestSecretRule(organizationRules) : null
      return {
        secret: usableSecret(row),
        access: {
          effectiveRule: strongestSecretRule([...organizationRules, ...(myRule ? [myRule] : [])]),
          myRule,
          organizationRule,
          canChooseAlways: organizationRule !== "ask" && organizationRule !== "block",
        },
        lastUsedAt: lastUsed.get(row.id)?.toISOString() ?? null,
      }
    })
}

async function listAgentOrgSecrets(organizationId: OrganizationId, actingMemberId: MemberId, agentId: AgentId): Promise<MyOrgSecret[]> {
  const agentMemberId = await resolveActiveAgentMemberId(organizationId, agentId)
  if (!agentMemberId) return []
  const secretIds = await grantedSecretIds(organizationId, agentMemberId, [])
  if (secretIds.length === 0) return []
  const rows = await db.$primary
    .select(metadataColumns)
    .from(OrgSecretTable)
    .where(and(eq(OrgSecretTable.organization_id, organizationId), inArray(OrgSecretTable.id, secretIds)))

  const listed: MyOrgSecret[] = []
  for (const row of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    if (row.secretType === "mcp_header" || row.secretType === "ssh_key") continue
    const evaluated = await evaluateOrgSecretAccess({ organizationId, secretId: row.id, actingMemberId, agentId, agentVerified: true })
    if (!evaluated.ok && evaluated.denial === "not_allowed") continue
    listed.push({
      secret: usableSecret(row),
      access: {
        effectiveRule: evaluated.ok ? evaluated.access.effectiveRule : "block",
        myRule: null,
        organizationRule: null,
        canChooseAlways: false,
      },
      lastUsedAt: null,
    })
  }
  return listed
}

async function myLastUsed(organizationId: OrganizationId, memberId: MemberId, secretIds: SecretId[]): Promise<Map<SecretId, Date>> {
  try {
    const rows = await db.$primary
      .select({ secretId: OrgSecretUseTable.secret_id, lastUsedAt: max(OrgSecretUseTable.created_at) })
      .from(OrgSecretUseTable)
      .where(
        and(
          eq(OrgSecretUseTable.organization_id, organizationId),
          eq(OrgSecretUseTable.member_id, memberId),
          inArray(OrgSecretUseTable.secret_id, secretIds),
          eq(OrgSecretUseTable.outcome, "released"),
        ),
      )
      .groupBy(OrgSecretUseTable.secret_id)
    return new Map(rows.flatMap((row) => (row.lastUsedAt ? [[row.secretId, row.lastUsedAt] as const] : [])))
  } catch (error) {
    if (orgSecretTableMissing(error)) return new Map()
    throw error
  }
}

export async function setMyOrgSecretRule(input: {
  organizationId: OrganizationId
  memberId: MemberId
  secretIdOrName: string
  rule: OrgSecretRuleDecision | null
}): Promise<{ ok: true; secret: MyOrgSecret } | { ok: false; failure: OrgSecretUseFailure }> {
  const notFound = {
    ok: false as const,
    failure: { status: 404 as const, error: "secret_not_found" as const, message: "No secret with that name is available to you." },
  }
  const meta = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!meta) return notFound
  const mine = await listMyOrgSecrets(input.organizationId, input.memberId)
  const current = mine.find((entry) => entry.secret.id === meta.id)
  if (!current) return notFound

  if (input.rule === "allow" && !current.access.canChooseAlways) {
    return {
      ok: false,
      failure: {
        status: 409,
        error: "rule_set_by_organization",
        message:
          current.access.organizationRule === "block"
            ? "Your organization blocks this secret for you."
            : "Your organization asks every time for this secret, so it cannot be set to always.",
      },
    }
  }

  const changed =
    input.rule === null
      ? await deleteOrgSecretRule({
          organizationId: input.organizationId,
          secretIdOrName: meta.id,
          subjectKind: "member",
          subjectId: input.memberId,
        })
      : await setOrgSecretRule({
          organizationId: input.organizationId,
          secretIdOrName: meta.id,
          actorMemberId: input.memberId,
          subjectKind: "member",
          subjectId: input.memberId,
          rule: input.rule,
        })
  if (!changed.ok) return changed

  const updated = (await listMyOrgSecrets(input.organizationId, input.memberId)).find((entry) => entry.secret.id === meta.id)
  if (!updated) return notFound
  return { ok: true, secret: updated }
}

export async function listOrgSecretActivity(input: {
  organizationId: OrganizationId
  secretIdOrName?: string
  memberId?: MemberId
  limit?: number
  cursor?: KeysetCursor
}): Promise<{ ok: true; activity: OrgSecretActivityEntry[]; nextCursor: string | null } | { ok: false; failure: OrgSecretUseFailure }> {
  let secretId: SecretId | null = null
  if (input.secretIdOrName) {
    const meta = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
    if (!meta) {
      return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
    }
    secretId = meta.id
  }
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)

  let rows: Array<{
    id: DenTypeId<"orgSecretUse">
    createdAt: Date
    secretId: SecretId
    secretName: string
    secretType: string
    memberId: MemberId
    agentId: AgentId | null
    surface: OrgSecretUseSurface
    target: string
    outcome: OrgSecretUseOutcome
    approval: string | null
    userName: string | null
    email: string | null
    agentName: string | null
  }> = []
  try {
    rows = await db.$primary
      .select({
        id: OrgSecretUseTable.id,
        createdAt: OrgSecretUseTable.created_at,
        secretId: OrgSecretUseTable.secret_id,
        secretName: OrgSecretUseTable.secret_name,
        secretType: OrgSecretUseTable.secret_type,
        memberId: OrgSecretUseTable.member_id,
        agentId: OrgSecretUseTable.agent_id,
        surface: OrgSecretUseTable.surface,
        target: OrgSecretUseTable.target,
        outcome: OrgSecretUseTable.outcome,
        approval: OrgSecretUseTable.approval,
        userName: AuthUserTable.name,
        email: AuthUserTable.email,
        agentName: PersonalAgentTable.name,
      })
      .from(OrgSecretUseTable)
      .leftJoin(MemberTable, eq(MemberTable.id, OrgSecretUseTable.member_id))
      .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .leftJoin(PersonalAgentTable, eq(PersonalAgentTable.id, OrgSecretUseTable.agent_id))
      .where(
        and(
          eq(OrgSecretUseTable.organization_id, input.organizationId),
          ...(secretId ? [eq(OrgSecretUseTable.secret_id, secretId)] : []),
          ...(input.memberId ? [eq(OrgSecretUseTable.member_id, input.memberId)] : []),
          ...(input.cursor ? [keysetAfter({ at: OrgSecretUseTable.created_at, id: OrgSecretUseTable.id }, input.cursor)] : []),
        ),
      )
      .orderBy(desc(OrgSecretUseTable.created_at), desc(OrgSecretUseTable.id))
      .limit(limit + 1)
  } catch (error) {
    if (!orgSecretTableMissing(error)) throw error
  }

  const page = keysetPage(rows, limit, (row) => ({ at: row.createdAt, id: row.id }))
  return {
    ok: true,
    nextCursor: page.nextCursor,
    activity: page.items.map((row) => ({
      id: row.id,
      at: row.createdAt.toISOString(),
      secretId: row.secretId,
      secretName: row.secretName,
      secretType: row.secretType,
      member: { id: row.memberId, name: row.userName, email: row.email },
      agent: row.agentId ? { id: row.agentId, name: row.agentName } : null,
      surface: row.surface,
      target: row.target,
      outcome: row.outcome,
      approval: row.approval,
    })),
  }
}
