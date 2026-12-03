import { Buffer } from "node:buffer"
import { isIP } from "node:net"
import { and, asc, count, eq, inArray, isNull, max } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  ExternalMcpConnectionTable,
  MemberTable,
  type OrgSecretBoundary,
  OrgSecretGrantTable,
  type OrgSecretRuleDecision,
  type OrgSecretRuleSubjectKind,
  OrgSecretRuleTable,
  OrgSecretTable,
  type OrgSecretType,
  OrgSecretUseTable,
  PersonalAgentTable,
  TeamMemberTable,
  TeamTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createGuardedFetch, createRealmSafeFetch } from "../capability-sources/url-guard.js"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { ensurePersonalAgentMember } from "../personal-agents/agent-member.js"
import { orgSecretTableMissing } from "./cleanup.js"
import { recordOrgSecretUse } from "./use-log.js"
import {
  SecretBrokerDecryptUnavailableError,
  SecretIntegrityError,
  type SecretKeyProvider,
  type SecretKeyRing,
  openOrgSecretValue,
  parseSshPrivateKey,
  scrubSecretValueFromText,
  sealOrgSecretValue,
  signSshChallenge,
} from "./crypto.js"

type OrganizationId = DenTypeId<"organization">
type SecretId = DenTypeId<"orgSecret">
type MemberId = DenTypeId<"member">
type TeamId = DenTypeId<"team">
type AgentId = DenTypeId<"personalAgent">
type ConnectionId = DenTypeId<"externalMcpConnection">

export const SECRET_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-_]{0,62}[a-z0-9])?$/
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,128}$/
const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/
const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/
const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "proxy-authorization",
  "cookie",
])

const FORBIDDEN_COMMANDS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "cmd",
  "powershell",
  "pwsh",
  "node",
  "nodejs",
  "deno",
  "bun",
  "python",
  "python2",
  "python3",
  "ruby",
  "perl",
  "php",
  "lua",
  "awk",
  "sed",
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "env",
  "printenv",
  "cat",
  "echo",
  "printf",
])

const FORBIDDEN_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "PWD",
  "TMPDIR",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSH_AUTH_SOCK",
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "DEN_DB_ENCRYPTION_KEY",
])

const FORBIDDEN_ENV_PREFIXES = ["LD_", "DYLD_", "DEN_", "OPENWORK_IMPORT_"]
const ALLOWED_RESPONSE_HEADERS = new Set(["content-type", "retry-after", "www-authenticate", "x-request-id"])
const MAX_HTTP_RESPONSE_BYTES = 65_536

let customKeyRingForTest: SecretKeyRing | null = null
let customHttpFetchForTest: typeof fetch | null = null

export function setSecretKeyRingForTest(keys: SecretKeyRing | null) {
  customKeyRingForTest = keys
}

export function setSecretHttpFetchForTest(fn: typeof fetch | null) {
  customHttpFetchForTest = fn
}

function activeKeyRing(): SecretKeyRing | undefined {
  return customKeyRingForTest ?? undefined
}

export function targetKeyForSecret(row: {
  secretType: OrgSecretType
  targetConnectionId: string | null
  targetHost: string | null
  targetCommand: string | null
  loginUsername?: string | null
}): string {
  if (row.secretType === "mcp_header") return `mcp:${row.targetConnectionId ?? ""}`
  if (row.secretType === "http_header") return `http:${row.targetHost ?? ""}`
  if (row.secretType === "ssh_key") return `ssh:${row.targetHost ?? ""}`
  if (row.secretType === "web_login") return `web:${row.targetHost ?? ""}:${row.loginUsername ?? ""}`
  return `cli:${row.targetCommand ?? ""}`
}

export function validateSecretTargetHost(input: string): { ok: true; host: string } | { ok: false; message: string } {
  const host = input.trim().toLowerCase()
  if (!host) return { ok: false, message: "A target hostname is required." }
  if (host.includes("*") || host.includes("/") || host.includes(":") || host.includes("@")) {
    return { ok: false, message: "Target host must be an exact hostname with no wildcards, scheme, port, or path." }
  }
  if (isIP(host) !== 0) {
    return { ok: false, message: "Target host must be a DNS hostname, not an IP address." }
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, message: "Local and internal metadata hostnames cannot be secret targets." }
  }
  if (!HOSTNAME_PATTERN.test(host)) {
    return { ok: false, message: "Target host must be a valid DNS hostname such as api.example.com." }
  }
  return { ok: true, host }
}

export function validateSecretCommand(input: string): { ok: true; command: string } | { ok: false; message: string } {
  const command = input.trim()
  if (!COMMAND_NAME_PATTERN.test(command)) {
    return { ok: false, message: "Target command must be a bare binary name (lowercase letters, digits, ., _, -)." }
  }
  if (FORBIDDEN_COMMANDS.has(command.toLowerCase())) {
    return { ok: false, message: `Command "${command}" is a general shell, interpreter, or network utility and cannot hold a secret.` }
  }
  return { ok: true, command }
}

export function validateSecretHeaderName(input: string | undefined): { ok: true; headerName: string } | { ok: false; message: string } {
  const headerName = (input?.trim() || "Authorization")
  if (!HEADER_NAME_PATTERN.test(headerName) || FORBIDDEN_HEADER_NAMES.has(headerName.toLowerCase())) {
    return { ok: false, message: `Header "${headerName}" is not allowed for secret injection.` }
  }
  return { ok: true, headerName }
}

export function validateSecretLoginUsername(input: string | undefined): { ok: true; username: string } | { ok: false; message: string } {
  const username = (input ?? "").trim()
  if (!username || username.length > 255 || /[\u0000-\u001f\u007f]/.test(username)) {
    return { ok: false, message: "A website login needs a username or email of 1-255 characters on one line." }
  }
  return { ok: true, username }
}

export function validateSecretEnvName(input: string): { ok: true; envName: string } | { ok: false; message: string } {
  const envName = input.trim()
  if (!ENV_NAME_PATTERN.test(envName)) {
    return { ok: false, message: "Environment variable name must be UPPER_SNAKE_CASE (1-64 chars)." }
  }
  if (FORBIDDEN_ENV_EXACT.has(envName) || FORBIDDEN_ENV_PREFIXES.some((prefix) => envName.startsWith(prefix))) {
    return { ok: false, message: `Environment variable "${envName}" is reserved and cannot be used.` }
  }
  return { ok: true, envName }
}

export const metadataColumns = {
  id: OrgSecretTable.id,
  organizationId: OrgSecretTable.organization_id,
  name: OrgSecretTable.name,
  description: OrgSecretTable.description,
  secretType: OrgSecretTable.secret_type,
  executionBoundary: OrgSecretTable.execution_boundary,
  targetConnectionId: OrgSecretTable.target_connection_id,
  targetHost: OrgSecretTable.target_host,
  targetCommand: OrgSecretTable.target_command,
  headerName: OrgSecretTable.header_name,
  headerPrefix: OrgSecretTable.header_prefix,
  envName: OrgSecretTable.env_name,
  loginUsername: OrgSecretTable.login_username,
  sshPublicKey: OrgSecretTable.ssh_public_key,
  sshFingerprint: OrgSecretTable.ssh_fingerprint,
  keyProvider: OrgSecretTable.key_provider,
  secretVersion: OrgSecretTable.secret_version,
  createdByMemberId: OrgSecretTable.created_by_member_id,
  updatedByMemberId: OrgSecretTable.updated_by_member_id,
  createdAt: OrgSecretTable.created_at,
  updatedAt: OrgSecretTable.updated_at,
}

export type SecretMetadataRow = {
  id: SecretId
  organizationId: OrganizationId
  name: string
  description: string | null
  secretType: OrgSecretType
  executionBoundary: OrgSecretBoundary
  targetConnectionId: ConnectionId | null
  targetHost: string | null
  targetCommand: string | null
  headerName: string | null
  headerPrefix: string | null
  envName: string | null
  loginUsername: string | null
  sshPublicKey: string | null
  sshFingerprint: string | null
  keyProvider: string
  secretVersion: number
  createdByMemberId: MemberId
  updatedByMemberId: MemberId
  createdAt: Date
  updatedAt: Date
}

export type OrgSecretSummary = {
  id: SecretId
  name: string
  description: string | null
  secretType: OrgSecretType
  executionBoundary: OrgSecretBoundary
  targetConnectionId: ConnectionId | null
  targetConnectionName: string | null
  targetHost: string | null
  targetCommand: string | null
  headerName: string | null
  headerPrefix: string | null
  envName: string | null
  loginUsername: string | null
  sshPublicKey: string | null
  sshFingerprint: string | null
  keyProvider: string
  secretVersion: number
  lastUsedAt: string | null
  blindUseSummary: {
    everyone: boolean
    teams: number
    members: number
    agents: number
  }
  createdAt: string
  updatedAt: string
}

export type OrgSecretBlindUseMember = {
  memberId: MemberId
  kind: "member" | "agent"
  name: string | null
  email: string | null
  agentId: AgentId | null
  grantedAt: string
  grantedByMemberId: MemberId
}

export type OrgSecretBlindUseTeam = {
  teamId: TeamId
  name: string
  members: number
  grantedAt: string
  grantedByMemberId: MemberId
}

export type OrgSecretRuleView = {
  id: DenTypeId<"orgSecretRule">
  subjectKind: OrgSecretRuleSubjectKind
  subjectId: string
  rule: OrgSecretRuleDecision
  updatedAt: string
}

export type OrgSecretDetail = {
  secret: OrgSecretSummary
  blindUse: {
    everyone: boolean
    teams: OrgSecretBlindUseTeam[]
    principals: OrgSecretBlindUseMember[]
  }
  rules: OrgSecretRuleView[]
}

function duplicateEntry(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  if ("errno" in error && error.errno === 1062) return true
  if ("code" in error && error.code === "ER_DUP_ENTRY") return true
  if ("message" in error && typeof error.message === "string" && error.message.includes("Duplicate entry")) return true
  return ("cause" in error && duplicateEntry(error.cause)) || false
}

export async function connectionNamesMap(organizationId: OrganizationId, ids: ConnectionId[]): Promise<Map<ConnectionId, string>> {
  if (ids.length === 0) return new Map()
  const rows = await db.$primary
    .select({ id: ExternalMcpConnectionTable.id, name: ExternalMcpConnectionTable.name })
    .from(ExternalMcpConnectionTable)
    .where(and(eq(ExternalMcpConnectionTable.organizationId, organizationId), inArray(ExternalMcpConnectionTable.id, ids)))
  return new Map(rows.map((row) => [row.id, row.name]))
}

export async function blindUseCountsMap(organizationId: OrganizationId, secretIds: SecretId[]) {
  const result = new Map<SecretId, { everyone: boolean; teams: number; members: number; agents: number }>()
  for (const id of secretIds) result.set(id, { everyone: false, teams: 0, members: 0, agents: 0 })
  if (secretIds.length === 0) return result

  const grants = await db.$primary
    .select({
      secretId: OrgSecretGrantTable.secret_id,
      orgWide: OrgSecretGrantTable.org_wide,
      teamId: OrgSecretGrantTable.team_id,
      memberId: OrgSecretGrantTable.member_id,
      sourceKey: OrgSecretGrantTable.source_key,
    })
    .from(OrgSecretGrantTable)
    .where(and(eq(OrgSecretGrantTable.organization_id, organizationId), inArray(OrgSecretGrantTable.secret_id, secretIds)))

  for (const grant of grants) {
    const entry = result.get(grant.secretId)
    if (!entry) continue
    if (grant.orgWide) entry.everyone = true
    else if (grant.teamId) entry.teams += 1
    else if (grant.memberId) {
      if (grant.sourceKey === "agent") entry.agents += 1
      else entry.members += 1
    }
  }
  return result
}

async function lastUsedMap(organizationId: OrganizationId, secretIds: SecretId[]): Promise<Map<SecretId, Date>> {
  if (secretIds.length === 0) return new Map()
  try {
    const rows = await db.$primary
      .select({ secretId: OrgSecretUseTable.secret_id, lastUsedAt: max(OrgSecretUseTable.created_at) })
      .from(OrgSecretUseTable)
      .where(
        and(
          eq(OrgSecretUseTable.organization_id, organizationId),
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

export function toSummary(
  row: SecretMetadataRow,
  connectionNames: Map<ConnectionId, string>,
  counts: { everyone: boolean; teams: number; members: number; agents: number },
  lastUsedAt: Date | null = null,
): OrgSecretSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    secretType: row.secretType,
    executionBoundary: row.executionBoundary,
    targetConnectionId: row.targetConnectionId,
    targetConnectionName: row.targetConnectionId ? (connectionNames.get(row.targetConnectionId) ?? null) : null,
    targetHost: row.targetHost,
    targetCommand: row.targetCommand,
    headerName: row.headerName,
    headerPrefix: row.headerPrefix,
    envName: row.envName,
    loginUsername: row.loginUsername,
    sshPublicKey: row.sshPublicKey,
    sshFingerprint: row.sshFingerprint,
    keyProvider: row.keyProvider,
    secretVersion: row.secretVersion,
    lastUsedAt: lastUsedAt ? lastUsedAt.toISOString() : null,
    blindUseSummary: counts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listOrgSecrets(organizationId: OrganizationId): Promise<OrgSecretSummary[]> {
  const rows = await db.$primary
    .select(metadataColumns)
    .from(OrgSecretTable)
    .where(eq(OrgSecretTable.organization_id, organizationId))
    .orderBy(asc(OrgSecretTable.name), asc(OrgSecretTable.id))

  const connIds = rows.flatMap((row) => (row.targetConnectionId ? [row.targetConnectionId] : []))
  const ids = rows.map((row) => row.id)
  const [connNames, counts, lastUsed] = await Promise.all([
    connectionNamesMap(organizationId, connIds),
    blindUseCountsMap(organizationId, ids),
    lastUsedMap(organizationId, ids),
  ])
  return rows.map((row) =>
    toSummary(
      row,
      connNames,
      counts.get(row.id) ?? { everyone: false, teams: 0, members: 0, agents: 0 },
      lastUsed.get(row.id) ?? null,
    ),
  )
}

export async function readSecretMetadataByIdOrName(
  organizationId: OrganizationId,
  idOrName: string,
): Promise<SecretMetadataRow | null> {
  const trimmed = idOrName.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("sec_")) {
    try {
      const normalized = normalizeDenTypeId("orgSecret", trimmed)
      const [byId] = await db.$primary
        .select(metadataColumns)
        .from(OrgSecretTable)
        .where(and(eq(OrgSecretTable.organization_id, organizationId), eq(OrgSecretTable.id, normalized)))
        .limit(1)
      if (byId) return byId
    } catch {
      void trimmed
    }
  }
  const [byName] = await db.$primary
    .select(metadataColumns)
    .from(OrgSecretTable)
    .where(and(eq(OrgSecretTable.organization_id, organizationId), eq(OrgSecretTable.name, trimmed.toLowerCase())))
    .limit(1)
  return byName ?? null
}

async function readBlindUseDetails(organizationId: OrganizationId, secretId: SecretId) {
  const rawGrants = await db.$primary
    .select({
      orgWide: OrgSecretGrantTable.org_wide,
      teamId: OrgSecretGrantTable.team_id,
      memberId: OrgSecretGrantTable.member_id,
      createdAt: OrgSecretGrantTable.created_at,
      createdByMemberId: OrgSecretGrantTable.created_by_member_id,
    })
    .from(OrgSecretGrantTable)
    .where(and(eq(OrgSecretGrantTable.organization_id, organizationId), eq(OrgSecretGrantTable.secret_id, secretId)))

  const everyone = rawGrants.some((row) => row.orgWide)
  const teamGrantRows = await db.$primary
    .select({
      teamId: OrgSecretGrantTable.team_id,
      name: TeamTable.name,
      grantedAt: OrgSecretGrantTable.created_at,
      grantedByMemberId: OrgSecretGrantTable.created_by_member_id,
    })
    .from(OrgSecretGrantTable)
    .innerJoin(
      TeamTable,
      and(eq(TeamTable.id, OrgSecretGrantTable.team_id), eq(TeamTable.organizationId, organizationId)),
    )
    .where(and(eq(OrgSecretGrantTable.organization_id, organizationId), eq(OrgSecretGrantTable.secret_id, secretId)))
    .orderBy(asc(TeamTable.name), asc(OrgSecretGrantTable.id))

  const teamIds = teamGrantRows.flatMap((row) => (row.teamId ? [row.teamId] : []))
  const teamMemberCounts =
    teamIds.length === 0
      ? []
      : await db.$primary
          .select({ teamId: TeamMemberTable.teamId, members: count() })
          .from(TeamMemberTable)
          .innerJoin(
            MemberTable,
            and(
              eq(MemberTable.id, TeamMemberTable.orgMembershipId),
              eq(MemberTable.organizationId, organizationId),
              isNull(MemberTable.removedAt),
              eq(MemberTable.isSetupAgent, false),
            ),
          )
          .where(inArray(TeamMemberTable.teamId, teamIds))
          .groupBy(TeamMemberTable.teamId)
  const teamCountsMap = new Map(teamMemberCounts.map((row) => [row.teamId, Number(row.members)]))

  const teams: OrgSecretBlindUseTeam[] = teamGrantRows.flatMap((row) =>
    row.teamId
      ? [
          {
            teamId: row.teamId,
            name: row.name,
            members: teamCountsMap.get(row.teamId) ?? 0,
            grantedAt: row.grantedAt.toISOString(),
            grantedByMemberId: row.grantedByMemberId,
          },
        ]
      : [],
  )

  const principalRows = await db.$primary
    .select({
      memberId: OrgSecretGrantTable.member_id,
      sponsorMemberId: MemberTable.sponsorMemberId,
      userName: AuthUserTable.name,
      email: AuthUserTable.email,
      agentId: PersonalAgentTable.id,
      agentName: PersonalAgentTable.name,
      agentState: PersonalAgentTable.state,
      grantedAt: OrgSecretGrantTable.created_at,
      grantedByMemberId: OrgSecretGrantTable.created_by_member_id,
    })
    .from(OrgSecretGrantTable)
    .innerJoin(
      MemberTable,
      and(
        eq(MemberTable.id, OrgSecretGrantTable.member_id),
        eq(MemberTable.organizationId, organizationId),
        isNull(MemberTable.removedAt),
        eq(MemberTable.isSetupAgent, false),
      ),
    )
    .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .leftJoin(
      PersonalAgentTable,
      and(eq(PersonalAgentTable.member_id, MemberTable.id), eq(PersonalAgentTable.organization_id, organizationId)),
    )
    .where(and(eq(OrgSecretGrantTable.organization_id, organizationId), eq(OrgSecretGrantTable.secret_id, secretId)))
    .orderBy(asc(OrgSecretGrantTable.created_at), asc(OrgSecretGrantTable.id))

  const principals: OrgSecretBlindUseMember[] = principalRows.flatMap((row) => {
    if (!row.memberId) return []
    const isAgent = row.sponsorMemberId !== null
    if (isAgent && row.agentState !== "active") return []
    return [
      {
        memberId: row.memberId,
        kind: isAgent ? "agent" : "member",
        name: isAgent ? row.agentName : row.userName,
        email: isAgent ? null : row.email,
        agentId: isAgent ? row.agentId : null,
        grantedAt: row.grantedAt.toISOString(),
        grantedByMemberId: row.grantedByMemberId,
      },
    ]
  })

  return { everyone, teams, principals }
}

async function readSecretRules(organizationId: OrganizationId, secretId: SecretId): Promise<OrgSecretRuleView[]> {
  const rows = await db.$primary
    .select({
      id: OrgSecretRuleTable.id,
      subjectKind: OrgSecretRuleTable.subject_kind,
      subjectId: OrgSecretRuleTable.subject_id,
      rule: OrgSecretRuleTable.rule,
      updatedAt: OrgSecretRuleTable.updated_at,
    })
    .from(OrgSecretRuleTable)
    .where(and(eq(OrgSecretRuleTable.organization_id, organizationId), eq(OrgSecretRuleTable.secret_id, secretId)))
    .orderBy(asc(OrgSecretRuleTable.subject_kind), asc(OrgSecretRuleTable.subject_id))

  return rows.map((row) => ({
    id: row.id,
    subjectKind: row.subjectKind,
    subjectId: row.subjectId,
    rule: row.rule,
    updatedAt: row.updatedAt.toISOString(),
  }))
}

export async function getOrgSecretDetail(
  organizationId: OrganizationId,
  idOrName: string,
): Promise<OrgSecretDetail | null> {
  const row = await readSecretMetadataByIdOrName(organizationId, idOrName)
  if (!row) return null
  const [connNames, counts, blindUse, rules, lastUsed] = await Promise.all([
    connectionNamesMap(organizationId, row.targetConnectionId ? [row.targetConnectionId] : []),
    blindUseCountsMap(organizationId, [row.id]),
    readBlindUseDetails(organizationId, row.id),
    readSecretRules(organizationId, row.id),
    lastUsedMap(organizationId, [row.id]),
  ])
  return {
    secret: toSummary(
      row,
      connNames,
      counts.get(row.id) ?? { everyone: false, teams: 0, members: 0, agents: 0 },
      lastUsed.get(row.id) ?? null,
    ),
    blindUse,
    rules,
  }
}

export type CreateOrgSecretInput = {
  organizationId: OrganizationId
  actorMemberId: MemberId
  name: string
  description?: string | null
  secretType: OrgSecretType
  executionBoundary?: OrgSecretBoundary
  targetConnectionId?: ConnectionId
  targetHost?: string
  targetCommand?: string
  headerName?: string
  headerPrefix?: string
  envName?: string
  loginUsername?: string
  secretValue: string
  allowBlindUse?: {
    everyone?: boolean
    teamIds?: TeamId[]
    memberIds?: MemberId[]
    agentIds?: AgentId[]
  }
  defaultRule?: OrgSecretRuleDecision
}

export type SecretServiceError =
  | { status: 400; error: "invalid_request"; message: string }
  | { status: 403; error: "forbidden" | "approval_required" | "cloud_only_boundary"; message: string }
  | { status: 404; error: "secret_not_found" | "connection_not_found" | "team_not_found" | "member_not_found" | "agent_not_found"; message: string }
  | { status: 409; error: "duplicate_secret" | "wrong_secret_type" | "cli_env_requires_sealed_runner" | "broker_decrypt_unavailable" | "secret_integrity_failed"; message: string }

export async function createOrgSecret(
  input: CreateOrgSecretInput,
): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const name = input.name.trim().toLowerCase()
  if (!SECRET_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      failure: {
        status: 400,
        error: "invalid_request",
        message: "Secret name must be 1-64 lowercase letters, digits, hyphens, or underscores.",
      },
    }
  }
  const secretValue = input.secretValue
  if (!secretValue || secretValue.trim().length < 4 || Buffer.byteLength(secretValue, "utf8") > 16_384) {
    return {
      ok: false,
      failure: { status: 400, error: "invalid_request", message: "Secret value must be between 4 bytes and 16 KB." },
    }
  }

  let executionBoundary: OrgSecretBoundary = input.executionBoundary ?? "cloud_only"
  let targetConnectionId: ConnectionId | null = null
  let targetHost: string | null = null
  let targetCommand: string | null = null
  let headerName: string | null = null
  let headerPrefix: string | null = null
  let envName: string | null = null
  let loginUsername: string | null = null
  let sshPublicKey: string | null = null
  let sshFingerprint: string | null = null

  if (input.secretType === "mcp_header") {
    if (input.executionBoundary === "desktop_allowed") {
      return {
        ok: false,
        failure: {
          status: 400,
          error: "invalid_request",
          message: "MCP header secrets always stay in OpenWork Cloud (cloud_only).",
        },
      }
    }
    executionBoundary = "cloud_only"
    if (!input.targetConnectionId) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "targetConnectionId is required for mcp_header secrets." } }
    }
    const [conn] = await db.$primary
      .select({ id: ExternalMcpConnectionTable.id })
      .from(ExternalMcpConnectionTable)
      .where(
        and(
          eq(ExternalMcpConnectionTable.organizationId, input.organizationId),
          eq(ExternalMcpConnectionTable.id, input.targetConnectionId),
        ),
      )
      .limit(1)
    if (!conn) {
      return { ok: false, failure: { status: 404, error: "connection_not_found", message: "Connector not found in this organization." } }
    }
    targetConnectionId = conn.id
    const checkedHeader = validateSecretHeaderName(input.headerName)
    if (!checkedHeader.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedHeader.message } }
    headerName = checkedHeader.headerName
    headerPrefix = input.headerPrefix ?? (headerName.toLowerCase() === "authorization" ? "Bearer " : "")
  } else if (input.secretType === "http_header") {
    if (!input.targetHost) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "targetHost is required for http_header secrets." } }
    }
    const checkedHost = validateSecretTargetHost(input.targetHost)
    if (!checkedHost.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedHost.message } }
    targetHost = checkedHost.host
    const checkedHeader = validateSecretHeaderName(input.headerName)
    if (!checkedHeader.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedHeader.message } }
    headerName = checkedHeader.headerName
    headerPrefix = input.headerPrefix ?? (headerName.toLowerCase() === "authorization" ? "Bearer " : "")
    if (input.envName) {
      const checkedEnv = validateSecretEnvName(input.envName)
      if (!checkedEnv.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedEnv.message } }
      envName = checkedEnv.envName
    }
  } else if (input.secretType === "ssh_key") {
    if (!input.targetHost) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "targetHost is required for ssh_key secrets." } }
    }
    const checkedHost = validateSecretTargetHost(input.targetHost)
    if (!checkedHost.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedHost.message } }
    targetHost = checkedHost.host
    try {
      const parsedKey = parseSshPrivateKey(secretValue)
      sshPublicKey = parsedKey.publicKey
      sshFingerprint = parsedKey.fingerprint
    } catch (error) {
      return {
        ok: false,
        failure: {
          status: 400,
          error: "invalid_request",
          message: error instanceof Error ? error.message : "Invalid SSH private key.",
        },
      }
    }
  } else if (input.secretType === "web_login") {
    if (!input.targetHost) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "targetHost is required for web_login secrets." } }
    }
    const checkedHost = validateSecretTargetHost(input.targetHost)
    if (!checkedHost.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedHost.message } }
    targetHost = checkedHost.host
    const checkedUsername = validateSecretLoginUsername(input.loginUsername)
    if (!checkedUsername.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedUsername.message } }
    loginUsername = checkedUsername.username
    if (/[\r\n]/.test(secretValue)) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "A website password must be on one line." } }
    }
  } else {
    if (!input.targetCommand) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: "targetCommand is required for cli_env secrets." } }
    }
    const checkedCmd = validateSecretCommand(input.targetCommand)
    if (!checkedCmd.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedCmd.message } }
    targetCommand = checkedCmd.command
    const checkedEnv = validateSecretEnvName(input.envName ?? name.toUpperCase().replace(/-/g, "_"))
    if (!checkedEnv.ok) return { ok: false, failure: { status: 400, error: "invalid_request", message: checkedEnv.message } }
    envName = checkedEnv.envName
  }

  const secretId = createDenTypeId("orgSecret")
  const version = 1
  const targetKey = targetKeyForSecret({ secretType: input.secretType, targetConnectionId, targetHost, targetCommand, loginUsername })
  const sealed = sealOrgSecretValue(
    secretValue,
    {
      organizationId: input.organizationId,
      secretId,
      version,
      secretType: input.secretType,
      targetKey,
      executionBoundary,
    },
    activeKeyRing(),
  )

  try {
    await db.insert(OrgSecretTable).values({
      id: secretId,
      organization_id: input.organizationId,
      name,
      description: input.description?.trim() || null,
      secret_type: input.secretType,
      execution_boundary: executionBoundary,
      target_connection_id: targetConnectionId,
      target_host: targetHost,
      target_command: targetCommand,
      header_name: headerName,
      header_prefix: headerPrefix,
      env_name: envName,
      login_username: loginUsername,
      ssh_public_key: sshPublicKey,
      ssh_fingerprint: sshFingerprint,
      key_provider: sealed.keyProvider,
      wrapped_dek: sealed.wrappedDek,
      iv: sealed.iv,
      auth_tag: sealed.authTag,
      ciphertext: sealed.ciphertext,
      secret_version: version,
      created_by_member_id: input.actorMemberId,
      updated_by_member_id: input.actorMemberId,
    })
  } catch (error) {
    if (duplicateEntry(error)) {
      return {
        ok: false,
        failure: { status: 409, error: "duplicate_secret", message: `A secret named "${name}" already exists in this organization.` },
      }
    }
    throw error
  }

  if (input.allowBlindUse) {
    const allowed = await allowOrgSecretBlindUse({
      organizationId: input.organizationId,
      secretIdOrName: secretId,
      actorMemberId: input.actorMemberId,
      everyone: input.allowBlindUse.everyone,
      teamIds: input.allowBlindUse.teamIds,
      memberIds: input.allowBlindUse.memberIds,
      agentIds: input.allowBlindUse.agentIds,
    })
    if (!allowed.ok) return allowed
  }

  if (input.defaultRule) {
    const ruled = await setOrgSecretRule({
      organizationId: input.organizationId,
      secretIdOrName: secretId,
      actorMemberId: input.actorMemberId,
      subjectKind: "organization",
      subjectId: "everyone",
      rule: input.defaultRule,
    })
    if (!ruled.ok) return ruled
  }

  const detail = await getOrgSecretDetail(input.organizationId, secretId)
  if (!detail) throw new Error("Created secret could not be loaded")
  return { ok: true, detail }
}

export async function rotateOrgSecretValue(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actorMemberId: MemberId
  secretValue: string
}): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const existing = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!existing) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  const secretValue = input.secretValue
  if (!secretValue || secretValue.trim().length < 4 || Buffer.byteLength(secretValue, "utf8") > 16_384) {
    return {
      ok: false,
      failure: { status: 400, error: "invalid_request", message: "Secret value must be between 4 bytes and 16 KB." },
    }
  }

  let sshPublicKey = existing.sshPublicKey
  let sshFingerprint = existing.sshFingerprint
  if (existing.secretType === "ssh_key") {
    try {
      const parsed = parseSshPrivateKey(secretValue)
      sshPublicKey = parsed.publicKey
      sshFingerprint = parsed.fingerprint
    } catch (error) {
      return {
        ok: false,
        failure: { status: 400, error: "invalid_request", message: error instanceof Error ? error.message : "Invalid SSH private key." },
      }
    }
  }

  const nextVersion = existing.secretVersion + 1
  const targetKey = targetKeyForSecret(existing)
  const sealed = sealOrgSecretValue(
    secretValue,
    {
      organizationId: input.organizationId,
      secretId: existing.id,
      version: nextVersion,
      secretType: existing.secretType,
      targetKey,
      executionBoundary: existing.executionBoundary,
    },
    activeKeyRing(),
  )

  await db
    .update(OrgSecretTable)
    .set({
      ssh_public_key: sshPublicKey,
      ssh_fingerprint: sshFingerprint,
      key_provider: sealed.keyProvider,
      wrapped_dek: sealed.wrappedDek,
      iv: sealed.iv,
      auth_tag: sealed.authTag,
      ciphertext: sealed.ciphertext,
      secret_version: nextVersion,
      updated_by_member_id: input.actorMemberId,
    })
    .where(and(eq(OrgSecretTable.organization_id, input.organizationId), eq(OrgSecretTable.id, existing.id)))

  const detail = await getOrgSecretDetail(input.organizationId, existing.id)
  if (!detail) throw new Error("Rotated secret could not be loaded")
  return { ok: true, detail }
}

export async function deleteOrgSecret(input: {
  organizationId: OrganizationId
  secretIdOrName: string
}): Promise<{ ok: true; deletedId: SecretId; name: string } | { ok: false; failure: SecretServiceError }> {
  const existing = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!existing) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  await db.transaction(async (tx) => {
    await tx
      .delete(OrgSecretRuleTable)
      .where(and(eq(OrgSecretRuleTable.organization_id, input.organizationId), eq(OrgSecretRuleTable.secret_id, existing.id)))
    await tx
      .delete(OrgSecretGrantTable)
      .where(and(eq(OrgSecretGrantTable.organization_id, input.organizationId), eq(OrgSecretGrantTable.secret_id, existing.id)))
    await tx
      .delete(OrgSecretTable)
      .where(and(eq(OrgSecretTable.organization_id, input.organizationId), eq(OrgSecretTable.id, existing.id)))
  })
  return { ok: true, deletedId: existing.id, name: existing.name }
}

async function resolveActiveHumanMember(organizationId: OrganizationId, memberId: MemberId): Promise<boolean> {
  const [found] = await db.$primary
    .select({ id: MemberTable.id })
    .from(MemberTable)
    .where(
      and(
        eq(MemberTable.organizationId, organizationId),
        eq(MemberTable.id, memberId),
        isNull(MemberTable.removedAt),
        eq(MemberTable.isSetupAgent, false),
        isNull(MemberTable.sponsorMemberId),
      ),
    )
    .limit(1)
  return Boolean(found)
}

async function resolveActiveAgentMemberId(organizationId: OrganizationId, agentId: AgentId): Promise<MemberId | null> {
  const [agent] = await db.$primary
    .select({ id: PersonalAgentTable.id, state: PersonalAgentTable.state })
    .from(PersonalAgentTable)
    .where(and(eq(PersonalAgentTable.id, agentId), eq(PersonalAgentTable.organization_id, organizationId)))
    .limit(1)
  if (!agent || agent.state !== "active") return null
  const ensured = await ensurePersonalAgentMember(organizationId, agent.id)
  return ensured?.memberId ?? null
}

export async function allowOrgSecretBlindUse(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actorMemberId: MemberId
  everyone?: boolean
  teamIds?: TeamId[]
  memberIds?: MemberId[]
  agentIds?: AgentId[]
}): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const secret = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }

  const teamIds = [...new Set(input.teamIds ?? [])]
  for (const teamId of teamIds) {
    const [team] = await db.$primary
      .select({ id: TeamTable.id })
      .from(TeamTable)
      .where(and(eq(TeamTable.organizationId, input.organizationId), eq(TeamTable.id, teamId)))
      .limit(1)
    if (!team) {
      return { ok: false, failure: { status: 404, error: "team_not_found", message: "Team not found in this organization." } }
    }
  }

  const memberIds = [...new Set(input.memberIds ?? [])]
  for (const memberId of memberIds) {
    if (!(await resolveActiveHumanMember(input.organizationId, memberId))) {
      return { ok: false, failure: { status: 404, error: "member_not_found", message: "Member not found in this organization." } }
    }
  }

  const agentMemberIds: MemberId[] = []
  for (const agentId of [...new Set(input.agentIds ?? [])]) {
    const agentMemberId = await resolveActiveAgentMemberId(input.organizationId, agentId)
    if (!agentMemberId) {
      return { ok: false, failure: { status: 404, error: "agent_not_found", message: "Agent not found in this organization." } }
    }
    agentMemberIds.push(agentMemberId)
  }

  const existing = await db.$primary
    .select({
      orgWide: OrgSecretGrantTable.org_wide,
      teamId: OrgSecretGrantTable.team_id,
      memberId: OrgSecretGrantTable.member_id,
    })
    .from(OrgSecretGrantTable)
    .where(and(eq(OrgSecretGrantTable.organization_id, input.organizationId), eq(OrgSecretGrantTable.secret_id, secret.id)))

  const hasOrgWide = existing.some((row) => row.orgWide)
  const heldTeams = new Set(existing.flatMap((row) => (row.teamId ? [row.teamId] : [])))
  const heldMembers = new Set(existing.flatMap((row) => (row.memberId ? [row.memberId] : [])))

  const toInsert: (typeof OrgSecretGrantTable.$inferInsert)[] = []
  if (input.everyone && !hasOrgWide) {
    toInsert.push({
      id: createDenTypeId("orgSecretGrant"),
      organization_id: input.organizationId,
      secret_id: secret.id,
      org_wide: true,
      source_key: "direct",
      created_by_member_id: input.actorMemberId,
    })
  }
  for (const teamId of teamIds) {
    if (!heldTeams.has(teamId)) {
      toInsert.push({
        id: createDenTypeId("orgSecretGrant"),
        organization_id: input.organizationId,
        secret_id: secret.id,
        org_wide: false,
        team_id: teamId,
        source_key: "direct",
        created_by_member_id: input.actorMemberId,
      })
    }
  }
  for (const memberId of memberIds) {
    if (!heldMembers.has(memberId)) {
      toInsert.push({
        id: createDenTypeId("orgSecretGrant"),
        organization_id: input.organizationId,
        secret_id: secret.id,
        org_wide: false,
        member_id: memberId,
        source_key: "direct",
        created_by_member_id: input.actorMemberId,
      })
    }
  }
  for (const agentMemberId of agentMemberIds) {
    if (!heldMembers.has(agentMemberId)) {
      toInsert.push({
        id: createDenTypeId("orgSecretGrant"),
        organization_id: input.organizationId,
        secret_id: secret.id,
        org_wide: false,
        member_id: agentMemberId,
        source_key: "agent",
        created_by_member_id: input.actorMemberId,
      })
    }
  }

  if (toInsert.length > 0) {
    await db.insert(OrgSecretGrantTable).values(toInsert)
  }

  const detail = await getOrgSecretDetail(input.organizationId, secret.id)
  if (!detail) throw new Error("Secret could not be loaded after updating blind-use access")
  return { ok: true, detail }
}

export async function revokeOrgSecretBlindUse(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  everyone?: boolean
  teamIds?: TeamId[]
  memberIds?: MemberId[]
  agentIds?: AgentId[]
}): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const secret = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }

  const agentMemberIds: MemberId[] = []
  for (const agentId of input.agentIds ?? []) {
    const [agent] = await db.$primary
      .select({ memberId: PersonalAgentTable.member_id })
      .from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.organization_id, input.organizationId), eq(PersonalAgentTable.id, agentId)))
      .limit(1)
    if (agent?.memberId) agentMemberIds.push(agent.memberId)
  }

  if (input.everyone) {
    await db
      .delete(OrgSecretGrantTable)
      .where(
        and(
          eq(OrgSecretGrantTable.organization_id, input.organizationId),
          eq(OrgSecretGrantTable.secret_id, secret.id),
          eq(OrgSecretGrantTable.org_wide, true),
        ),
      )
  }
  const allTeams = [...new Set(input.teamIds ?? [])]
  if (allTeams.length > 0) {
    await db
      .delete(OrgSecretGrantTable)
      .where(
        and(
          eq(OrgSecretGrantTable.organization_id, input.organizationId),
          eq(OrgSecretGrantTable.secret_id, secret.id),
          inArray(OrgSecretGrantTable.team_id, allTeams),
        ),
      )
  }
  const allMembers = [...new Set([...(input.memberIds ?? []), ...agentMemberIds])]
  if (allMembers.length > 0) {
    await db
      .delete(OrgSecretGrantTable)
      .where(
        and(
          eq(OrgSecretGrantTable.organization_id, input.organizationId),
          eq(OrgSecretGrantTable.secret_id, secret.id),
          inArray(OrgSecretGrantTable.member_id, allMembers),
        ),
      )
  }

  const detail = await getOrgSecretDetail(input.organizationId, secret.id)
  if (!detail) throw new Error("Secret could not be loaded after revoking blind-use access")
  return { ok: true, detail }
}

export async function setOrgSecretRule(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actorMemberId: MemberId
  subjectKind: OrgSecretRuleSubjectKind
  subjectId: string
  rule: OrgSecretRuleDecision
}): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const secret = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }

  let normalizedSubjectId = input.subjectId.trim()
  if (input.subjectKind === "organization") {
    normalizedSubjectId = "everyone"
  } else if (input.subjectKind === "team") {
    const teamId = normalizeDenTypeId("team", normalizedSubjectId)
    const [team] = await db.$primary
      .select({ id: TeamTable.id })
      .from(TeamTable)
      .where(and(eq(TeamTable.organizationId, input.organizationId), eq(TeamTable.id, teamId)))
      .limit(1)
    if (!team) return { ok: false, failure: { status: 404, error: "team_not_found", message: "Team not found in this organization." } }
    normalizedSubjectId = team.id
  } else if (input.subjectKind === "member") {
    const memberId = normalizeDenTypeId("member", normalizedSubjectId)
    if (!(await resolveActiveHumanMember(input.organizationId, memberId))) {
      return { ok: false, failure: { status: 404, error: "member_not_found", message: "Member not found in this organization." } }
    }
    normalizedSubjectId = memberId
  } else {
    const agentId = normalizeDenTypeId("personalAgent", normalizedSubjectId)
    const [agent] = await db.$primary
      .select({ id: PersonalAgentTable.id })
      .from(PersonalAgentTable)
      .where(and(eq(PersonalAgentTable.organization_id, input.organizationId), eq(PersonalAgentTable.id, agentId)))
      .limit(1)
    if (!agent) return { ok: false, failure: { status: 404, error: "agent_not_found", message: "Agent not found in this organization." } }
    normalizedSubjectId = agent.id
  }

  const [existing] = await db.$primary
    .select({ id: OrgSecretRuleTable.id })
    .from(OrgSecretRuleTable)
    .where(
      and(
        eq(OrgSecretRuleTable.organization_id, input.organizationId),
        eq(OrgSecretRuleTable.secret_id, secret.id),
        eq(OrgSecretRuleTable.subject_kind, input.subjectKind),
        eq(OrgSecretRuleTable.subject_id, normalizedSubjectId),
      ),
    )
    .limit(1)

  if (existing) {
    await db
      .update(OrgSecretRuleTable)
      .set({ rule: input.rule, updated_by_member_id: input.actorMemberId })
      .where(eq(OrgSecretRuleTable.id, existing.id))
  } else {
    await db.insert(OrgSecretRuleTable).values({
      id: createDenTypeId("orgSecretRule"),
      organization_id: input.organizationId,
      secret_id: secret.id,
      subject_kind: input.subjectKind,
      subject_id: normalizedSubjectId,
      rule: input.rule,
      updated_by_member_id: input.actorMemberId,
    })
  }

  const detail = await getOrgSecretDetail(input.organizationId, secret.id)
  if (!detail) throw new Error("Secret could not be loaded after setting rule")
  return { ok: true, detail }
}

export async function deleteOrgSecretRule(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  subjectKind: OrgSecretRuleSubjectKind
  subjectId: string
}): Promise<{ ok: true; detail: OrgSecretDetail } | { ok: false; failure: SecretServiceError }> {
  const secret = await readSecretMetadataByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  const normalizedSubjectId = input.subjectKind === "organization" ? "everyone" : input.subjectId.trim()
  await db
    .delete(OrgSecretRuleTable)
    .where(
      and(
        eq(OrgSecretRuleTable.organization_id, input.organizationId),
        eq(OrgSecretRuleTable.secret_id, secret.id),
        eq(OrgSecretRuleTable.subject_kind, input.subjectKind),
        eq(OrgSecretRuleTable.subject_id, normalizedSubjectId),
      ),
    )
  const detail = await getOrgSecretDetail(input.organizationId, secret.id)
  if (!detail) throw new Error("Secret could not be loaded after deleting rule")
  return { ok: true, detail }
}

export type FullSecretRow = typeof OrgSecretTable.$inferSelect

export async function memberTeamIds(organizationId: OrganizationId, memberId: MemberId): Promise<TeamId[]> {
  const rows = await db.$primary
    .select({ teamId: TeamMemberTable.teamId })
    .from(TeamMemberTable)
    .innerJoin(
      TeamTable,
      and(eq(TeamTable.id, TeamMemberTable.teamId), eq(TeamTable.organizationId, organizationId)),
    )
    .where(eq(TeamMemberTable.orgMembershipId, memberId))
  return rows.map((row) => row.teamId)
}

export type OrgSecretAccess = {
  effectiveRule: "allow" | "ask"
  orgOrTeamAsks: boolean
  effectiveAgentId: AgentId | null
  actingIsAgent: boolean
}

export function strongestSecretRule(rules: OrgSecretRuleDecision[]): OrgSecretRuleDecision {
  if (rules.includes("block")) return "block"
  if (rules.includes("ask")) return "ask"
  if (rules.includes("allow")) return "allow"
  return "ask"
}

export async function evaluateOrgSecretAccess(input: {
  organizationId: OrganizationId
  secretId: SecretId
  actingMemberId: MemberId
  agentId?: AgentId | null
}): Promise<
  | { ok: true; access: OrgSecretAccess }
  | { ok: false; denial: "not_allowed" | "blocked"; failure: SecretServiceError }
> {
  const [actingMember] = await db.$primary
    .select({
      id: MemberTable.id,
      sponsorMemberId: MemberTable.sponsorMemberId,
      removedAt: MemberTable.removedAt,
      isSetupAgent: MemberTable.isSetupAgent,
    })
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, input.organizationId), eq(MemberTable.id, input.actingMemberId)))
    .limit(1)
  if (!actingMember || actingMember.removedAt !== null || actingMember.isSetupAgent) {
    return { ok: false, denial: "not_allowed", failure: { status: 403, error: "forbidden", message: "Member is not active in this organization." } }
  }

  let effectiveAgentId: AgentId | null = input.agentId ?? null
  let agentMemberId: MemberId | null = null
  if (actingMember.sponsorMemberId !== null && !effectiveAgentId) {
    const [agentByMember] = await db.$primary
      .select({ id: PersonalAgentTable.id, state: PersonalAgentTable.state })
      .from(PersonalAgentTable)
      .where(
        and(
          eq(PersonalAgentTable.organization_id, input.organizationId),
          eq(PersonalAgentTable.member_id, actingMember.id),
        ),
      )
      .limit(1)
    if (!agentByMember || agentByMember.state !== "active") {
      return { ok: false, denial: "not_allowed", failure: { status: 403, error: "forbidden", message: "Agent is not active." } }
    }
    effectiveAgentId = agentByMember.id
    agentMemberId = actingMember.id
  } else if (effectiveAgentId) {
    const [agent] = await db.$primary
      .select({ id: PersonalAgentTable.id, memberId: PersonalAgentTable.member_id, state: PersonalAgentTable.state })
      .from(PersonalAgentTable)
      .where(
        and(eq(PersonalAgentTable.organization_id, input.organizationId), eq(PersonalAgentTable.id, effectiveAgentId)),
      )
      .limit(1)
    if (!agent || agent.state !== "active" || !agent.memberId) {
      return { ok: false, denial: "not_allowed", failure: { status: 403, error: "forbidden", message: "This secret is not shared with that agent." } }
    }
    agentMemberId = agent.memberId
  }

  const callerTeams = await memberTeamIds(input.organizationId, input.actingMemberId)
  const grants = await db.$primary
    .select({
      orgWide: OrgSecretGrantTable.org_wide,
      teamId: OrgSecretGrantTable.team_id,
      memberId: OrgSecretGrantTable.member_id,
    })
    .from(OrgSecretGrantTable)
    .where(
      and(eq(OrgSecretGrantTable.organization_id, input.organizationId), eq(OrgSecretGrantTable.secret_id, input.secretId)),
    )

  const orgWide = grants.some((grant) => grant.orgWide)
  const teamSet = new Set(grants.flatMap((grant) => (grant.teamId ? [grant.teamId] : [])))
  const memberSet = new Set(grants.flatMap((grant) => (grant.memberId ? [grant.memberId] : [])))

  const actingAllowed =
    orgWide ||
    memberSet.has(input.actingMemberId) ||
    callerTeams.some((teamId) => teamSet.has(teamId))

  if (!actingAllowed) {
    return {
      ok: false,
      denial: "not_allowed",
      failure: { status: 403, error: "forbidden", message: "This secret is not shared with you." },
    }
  }

  if (effectiveAgentId && agentMemberId && actingMember.id !== agentMemberId) {
    const agentAllowed = orgWide || memberSet.has(agentMemberId)
    if (!agentAllowed) {
      return {
        ok: false,
        denial: "not_allowed",
        failure: {
          status: 403,
          error: "forbidden",
          message: "This secret is not shared with that agent. Both the person and the agent must be allowed.",
        },
      }
    }
  }

  const ruleRows = await db.$primary
    .select({
      subjectKind: OrgSecretRuleTable.subject_kind,
      subjectId: OrgSecretRuleTable.subject_id,
      rule: OrgSecretRuleTable.rule,
    })
    .from(OrgSecretRuleTable)
    .where(
      and(eq(OrgSecretRuleTable.organization_id, input.organizationId), eq(OrgSecretRuleTable.secret_id, input.secretId)),
    )

  const matchingRules = ruleRows.filter((row) => {
    if (row.subjectKind === "organization") return true
    if (row.subjectKind === "team") return callerTeams.some((id) => id === row.subjectId)
    if (row.subjectKind === "member") return row.subjectId === input.actingMemberId
    if (row.subjectKind === "agent") return effectiveAgentId !== null && row.subjectId === effectiveAgentId
    return false
  })

  const orgOrTeamAsks = matchingRules.some(
    (row) => (row.subjectKind === "organization" || row.subjectKind === "team") && row.rule === "ask",
  )

  const effectiveRule = strongestSecretRule(matchingRules.map((row) => row.rule))
  if (effectiveRule === "block") {
    return {
      ok: false,
      denial: "blocked",
      failure: { status: 403, error: "forbidden", message: "This secret is blocked by an organization, team, member, or agent rule." },
    }
  }
  return {
    ok: true,
    access: {
      effectiveRule,
      orgOrTeamAsks,
      effectiveAgentId,
      actingIsAgent: actingMember.sponsorMemberId !== null,
    },
  }
}

export async function authorizeAndOpenOrgSecret(input: {
  organizationId: OrganizationId
  secret: FullSecretRow
  actingMemberId: MemberId
  agentId?: AgentId | null
  surface: "cloud" | "desktop"
  approval?: "once" | "always"
}): Promise<{ ok: true; plaintext: string; effectiveRule: OrgSecretRuleDecision } | { ok: false; failure: SecretServiceError }> {
  if (input.secret.execution_boundary === "cloud_only" && input.surface === "desktop" && input.secret.secret_type !== "ssh_key") {
    return {
      ok: false,
      failure: {
        status: 403,
        error: "cloud_only_boundary",
        message: "This secret is restricted to Cloud and sandboxes only and cannot be used from a local desktop session.",
      },
    }
  }

  const evaluated = await evaluateOrgSecretAccess({
    organizationId: input.organizationId,
    secretId: input.secret.id,
    actingMemberId: input.actingMemberId,
    agentId: input.agentId,
  })
  if (!evaluated.ok) return { ok: false, failure: evaluated.failure }
  const { effectiveRule, orgOrTeamAsks, effectiveAgentId, actingIsAgent } = evaluated.access

  if (effectiveRule === "ask") {
    if (!input.approval) {
      return {
        ok: false,
        failure: {
          status: 403,
          error: "approval_required",
          message: "Using this secret requires interactive approval (once or always).",
        },
      }
    }
    if (input.approval === "always" && !orgOrTeamAsks && !actingIsAgent) {
      await setOrgSecretRule({
        organizationId: input.organizationId,
        secretIdOrName: input.secret.id,
        actorMemberId: input.actingMemberId,
        subjectKind: effectiveAgentId ? "agent" : "member",
        subjectId: effectiveAgentId ?? input.actingMemberId,
        rule: "allow",
      })
    }
  }

  const targetKey = targetKeyForSecret({
    secretType: input.secret.secret_type,
    targetConnectionId: input.secret.target_connection_id,
    targetHost: input.secret.target_host,
    targetCommand: input.secret.target_command,
    loginUsername: input.secret.login_username,
  })

  const keyProvider: SecretKeyProvider =
    input.secret.key_provider === "rsa_oaep_v1" ? "rsa_oaep_v1" : "local_hkdf_v1"

  try {
    const plaintext = openOrgSecretValue(
      {
        keyProvider,
        wrappedDek: input.secret.wrapped_dek,
        iv: input.secret.iv,
        authTag: input.secret.auth_tag,
        ciphertext: input.secret.ciphertext,
      },
      {
        organizationId: input.organizationId,
        secretId: input.secret.id,
        version: input.secret.secret_version,
        secretType: input.secret.secret_type,
        targetKey,
        executionBoundary: input.secret.execution_boundary,
      },
      activeKeyRing(),
    )
    return { ok: true, plaintext, effectiveRule }
  } catch (error) {
    if (error instanceof SecretBrokerDecryptUnavailableError) {
      return {
        ok: false,
        failure: { status: 409, error: "broker_decrypt_unavailable", message: error.message },
      }
    }
    if (error instanceof SecretIntegrityError) {
      return {
        ok: false,
        failure: { status: 409, error: "secret_integrity_failed", message: error.message },
      }
    }
    throw error
  }
}

export async function readFullSecretByIdOrName(organizationId: OrganizationId, idOrName: string): Promise<FullSecretRow | null> {
  const meta = await readSecretMetadataByIdOrName(organizationId, idOrName)
  if (!meta) return null
  const [full] = await db.$primary
    .select()
    .from(OrgSecretTable)
    .where(and(eq(OrgSecretTable.organization_id, organizationId), eq(OrgSecretTable.id, meta.id)))
    .limit(1)
  return full ?? null
}

export async function resolveMcpConnectionOrgSecretHeaders(input: {
  organizationId: OrganizationId
  connectionId: ConnectionId
  memberId?: MemberId
  agentId?: AgentId | null
}): Promise<Array<{ name: string; value: string }>> {
  if (!input.memberId) return []
  const enabled = await organizationFeatureEnabled(input.organizationId, "orgSecrets")
  if (!enabled) return []

  let secrets: FullSecretRow[] = []
  try {
    secrets = await db.$primary
      .select()
      .from(OrgSecretTable)
      .where(
        and(
          eq(OrgSecretTable.organization_id, input.organizationId),
          eq(OrgSecretTable.secret_type, "mcp_header"),
          eq(OrgSecretTable.target_connection_id, input.connectionId),
        ),
      )
      .orderBy(asc(OrgSecretTable.created_at), asc(OrgSecretTable.id))
  } catch (error) {
    if (orgSecretTableMissing(error)) return []
    throw error
  }

  const headers: Array<{ name: string; value: string }> = []
  for (const secret of secrets) {
    const opened = await authorizeAndOpenOrgSecret({
      organizationId: input.organizationId,
      secret,
      actingMemberId: input.memberId,
      agentId: input.agentId,
      surface: "cloud",
    })
    if (!opened.ok) continue
    const name = secret.header_name ?? "Authorization"
    const prefix = secret.header_prefix ?? ""
    headers.push({ name, value: `${prefix}${opened.plaintext}` })
  }
  return headers
}

export async function signSshChallengeWithOrgSecret(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actingMemberId: MemberId
  agentId?: AgentId | null
  surface: "cloud" | "desktop"
  host: string
  challengeBase64: string
  approval?: "once" | "always"
}): Promise<
  | {
      ok: true
      secretId: SecretId
      signatureBase64: string
      algorithm: string
      publicKey: string
      fingerprint: string
    }
  | { ok: false; failure: SecretServiceError }
> {
  const secret = await readFullSecretByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  if (secret.secret_type === "cli_env") {
    return {
      ok: false,
      failure: { status: 409, error: "cli_env_requires_sealed_runner", message: "cli_env secrets cannot sign SSH challenges." },
    }
  }
  if (secret.secret_type !== "ssh_key") {
    return {
      ok: false,
      failure: { status: 409, error: "wrong_secret_type", message: "Only ssh_key secrets can sign SSH challenges." },
    }
  }
  if (input.surface === "desktop" && secret.execution_boundary === "cloud_only") {
    return {
      ok: false,
      failure: {
        status: 403,
        error: "cloud_only_boundary",
        message: "This SSH secret is restricted to Cloud sandboxes only.",
      },
    }
  }
  if (input.host.trim().toLowerCase() !== secret.target_host) {
    return {
      ok: false,
      failure: {
        status: 403,
        error: "forbidden",
        message: `This SSH secret is locked to host "${secret.target_host ?? ""}" and refuses to sign for "${input.host}".`,
      },
    }
  }

  const challenge = Buffer.from(input.challengeBase64, "base64")
  if (challenge.length === 0 || challenge.length > 4096) {
    return {
      ok: false,
      failure: { status: 400, error: "invalid_request", message: "SSH challenge must be between 1 and 4096 bytes." },
    }
  }

  const opened = await authorizeAndOpenOrgSecret({
    organizationId: input.organizationId,
    secret,
    actingMemberId: input.actingMemberId,
    agentId: input.agentId,
    surface: input.surface,
    approval: input.approval,
  })
  if (!opened.ok) return opened

  await recordOrgSecretUse({
    organizationId: input.organizationId,
    secretId: secret.id,
    secretName: secret.name,
    secretType: secret.secret_type,
    memberId: input.actingMemberId,
    agentId: input.agentId,
    surface: input.surface,
    target: `ssh://${secret.target_host ?? ""}`,
    outcome: "released",
    approval: input.approval ?? null,
  })
  const signed = signSshChallenge(opened.plaintext, challenge)
  return {
    ok: true,
    secretId: secret.id,
    signatureBase64: signed.signatureBase64,
    algorithm: signed.algorithm,
    publicKey: signed.publicKey,
    fingerprint: signed.fingerprint,
  }
}

export async function brokerHttpRequestWithOrgSecret(input: {
  organizationId: OrganizationId
  secretIdOrName: string
  actingMemberId: MemberId
  agentId?: AgentId | null
  surface: "cloud" | "desktop"
  url: string
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  headers?: Record<string, string>
  body?: string
  approval?: "once" | "always"
}): Promise<
  | {
      ok: true
      secretId: SecretId
      status: number
      headers: Record<string, string>
      body: string
    }
  | { ok: false; failure: SecretServiceError }
> {
  const secret = await readFullSecretByIdOrName(input.organizationId, input.secretIdOrName)
  if (!secret) {
    return { ok: false, failure: { status: 404, error: "secret_not_found", message: "Secret not found in this organization." } }
  }
  if (secret.secret_type === "cli_env") {
    return {
      ok: false,
      failure: {
        status: 409,
        error: "cli_env_requires_sealed_runner",
        message: "cli_env secrets require a sealed host subprocess and cannot be sent over HTTP.",
      },
    }
  }
  if (secret.secret_type !== "http_header") {
    return {
      ok: false,
      failure: { status: 409, error: "wrong_secret_type", message: "Only http_header secrets can broker HTTP requests." },
    }
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(input.url)
  } catch {
    return { ok: false, failure: { status: 400, error: "invalid_request", message: "Invalid HTTPS request URL." } }
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) {
    return {
      ok: false,
      failure: { status: 400, error: "invalid_request", message: "Brokered requests require an https:// URL without embedded credentials." },
    }
  }
  if (parsedUrl.hostname.toLowerCase() !== secret.target_host) {
    return {
      ok: false,
      failure: {
        status: 403,
        error: "forbidden",
        message: `This secret is locked to "${secret.target_host ?? ""}" and refuses requests to "${parsedUrl.hostname}".`,
      },
    }
  }
  if (input.url.includes("{{SECRET}}")) {
    return {
      ok: false,
      failure: { status: 400, error: "invalid_request", message: "Secrets cannot be placed in the URL." },
    }
  }

  const opened = await authorizeAndOpenOrgSecret({
    organizationId: input.organizationId,
    secret,
    actingMemberId: input.actingMemberId,
    agentId: input.agentId,
    surface: input.surface,
    approval: input.approval,
  })
  if (!opened.ok) return opened

  await recordOrgSecretUse({
    organizationId: input.organizationId,
    secretId: secret.id,
    secretName: secret.name,
    secretType: secret.secret_type,
    memberId: input.actingMemberId,
    agentId: input.agentId,
    surface: input.surface,
    target: parsedUrl.origin,
    outcome: "released",
    approval: input.approval ?? null,
  })
  const outboundHeaders = new Headers()
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const checked = validateSecretHeaderName(k)
    if (!checked.ok) {
      return { ok: false, failure: { status: 400, error: "invalid_request", message: checked.message } }
    }
    outboundHeaders.set(checked.headerName, v.split("{{SECRET}}").join(opened.plaintext))
  }
  const secretHeaderName = secret.header_name ?? "Authorization"
  if (!outboundHeaders.has(secretHeaderName)) {
    outboundHeaders.set(secretHeaderName, `${secret.header_prefix ?? ""}${opened.plaintext}`)
  }

  const renderedBody = input.body !== undefined ? input.body.split("{{SECRET}}").join(opened.plaintext) : undefined
  const fetchFn = customHttpFetchForTest ?? (env.allowPrivateMcpUrls ? createRealmSafeFetch() : createGuardedFetch())

  const response = await fetchFn(parsedUrl.toString(), {
    method: input.method,
    headers: outboundHeaders,
    body: input.method === "GET" ? undefined : renderedBody,
    redirect: "error",
  })

  const rawBuffer = Buffer.from(await response.arrayBuffer())
  const clipped = rawBuffer.subarray(0, MAX_HTTP_RESPONSE_BYTES).toString("utf8")
  const scrubbedBody = scrubSecretValueFromText(clipped, opened.plaintext)

  const safeHeaders: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    if (ALLOWED_RESPONSE_HEADERS.has(key.toLowerCase())) {
      safeHeaders[key.toLowerCase()] = scrubSecretValueFromText(value, opened.plaintext)
    }
  })

  return {
    ok: true,
    secretId: secret.id,
    status: response.status,
    headers: safeHeaders,
    body: scrubbedBody,
  }
}
