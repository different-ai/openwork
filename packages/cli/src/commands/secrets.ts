import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { api } from "../api.ts"
import type { Session } from "../config.ts"
import {
  confirmDestructive,
  dryRun,
  noArgs,
  oneArg,
  openSession,
  splitList,
  withRecentSignIn,
  type Context,
} from "../context.ts"
import { parseConnectors, parseOrgDetails, type Connector } from "../den.ts"
import { membersByIdOrEmail, teamByIdOrName } from "../directory.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, requiredText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { outputScrubber } from "../scrub.ts"
import { mineOrAnyAgent } from "./agents.ts"

const SECRETS = "/v1/org/secrets"
const MINE = "/v1/org/my-secrets"
const ACTIVITY = "/v1/org/secret-activity"

type SecretType = "mcp_header" | "http_header" | "ssh_key" | "cli_env" | "web_login"
type Rule = "allow" | "ask" | "block"

const KIND: Record<string, string> = {
  cli_env: "command-line secret",
  web_login: "website login",
  mcp_header: "connector header",
  http_header: "API header",
  ssh_key: "SSH key",
}

const RULE_WORDS: Record<string, string> = { allow: "always", ask: "ask each time", block: "never" }

const OUTCOME_WORDS: Record<string, string> = {
  released: "used",
  approval_required: "needed approval",
  blocked: "blocked by a rule",
  not_allowed: "not allowed",
  wrong_target: "wrong command or site",
  wrong_boundary: "cloud only",
  failed: "failed",
}

type SecretSummary = {
  id: string
  name: string
  secretType: string
  executionBoundary: string
  targetConnectionId: string | null
  targetConnectionName: string | null
  targetHost: string | null
  targetCommand: string | null
  headerName: string | null
  envName: string | null
  loginUsername: string | null
  sshPublicKey: string | null
  sshFingerprint: string | null
  secretVersion: number
  lastUsedAt: string | null
  everyone: boolean
  teams: number
  members: number
  agents: number
}

function parseSummary(value: unknown): SecretSummary {
  const blind = field(value, "blindUseSummary")
  return {
    id: text(value, "id"),
    name: text(value, "name"),
    secretType: text(value, "secretType"),
    executionBoundary: text(value, "executionBoundary"),
    targetConnectionId: optionalText(value, "targetConnectionId"),
    targetConnectionName: optionalText(value, "targetConnectionName"),
    targetHost: optionalText(value, "targetHost"),
    targetCommand: optionalText(value, "targetCommand"),
    headerName: optionalText(value, "headerName"),
    envName: optionalText(value, "envName"),
    loginUsername: optionalText(value, "loginUsername"),
    sshPublicKey: optionalText(value, "sshPublicKey"),
    sshFingerprint: optionalText(value, "sshFingerprint"),
    secretVersion: count(value, "secretVersion"),
    lastUsedAt: optionalText(value, "lastUsedAt"),
    everyone: field(blind, "everyone") === true,
    teams: count(blind, "teams"),
    members: count(blind, "members"),
    agents: count(blind, "agents"),
  }
}

type Target = Pick<SecretSummary, "secretType" | "targetHost" | "targetCommand" | "envName" | "loginUsername"> & {
  targetConnectionId?: string | null
  targetConnectionName?: string | null
}

function targetLabel(secret: Target): string {
  if (secret.secretType === "mcp_header") {
    return `mcp:${secret.targetConnectionName ?? secret.targetConnectionId ?? ""}`
  }
  if (secret.secretType === "http_header") return `https://${secret.targetHost ?? ""}`
  if (secret.secretType === "ssh_key") return `ssh://${secret.targetHost ?? ""}`
  if (secret.secretType === "web_login") return `https://${secret.targetHost ?? ""} as ${secret.loginUsername ?? ""}`
  return `${secret.targetCommand ?? ""} as $${secret.envName ?? ""}`
}

function kindLabel(secretType: string): string {
  return KIND[secretType] ?? secretType
}

function whereLabel(boundary: string): string {
  return boundary === "desktop_allowed" ? "people's computers" : "OpenWork Cloud only"
}

function when(value: string | null): string {
  return value ? value.replace("T", " ").slice(0, 16) : "never"
}

function blindUseLabel(secret: SecretSummary): string {
  if (secret.everyone) return "everyone"
  const parts: string[] = []
  if (secret.teams) parts.push(`${secret.teams} ${secret.teams === 1 ? "team" : "teams"}`)
  if (secret.members) parts.push(`${secret.members} ${secret.members === 1 ? "person" : "people"}`)
  if (secret.agents) parts.push(`${secret.agents} ${secret.agents === 1 ? "agent" : "agents"}`)
  return parts.length ? parts.join(", ") : "nobody"
}

function readSecretFile(filePath: string): string {
  let content: string
  try {
    content = readFileSync(filePath, "utf8")
  } catch (error) {
    throw new CliError("file_read_failed", `Could not read secret file "${filePath}": ${error instanceof Error ? error.message : String(error)}`)
  }
  const normalized = content.replace(/\r?\n$/, "")
  if (normalized.trim().length < 4) {
    throw new CliError("invalid_secret", `Secret file "${filePath}" must contain at least 4 characters.`)
  }
  return normalized
}

function secretTypeFromFlags(context: Context): SecretType {
  const clean = context.flags.type?.trim().toLowerCase().replace(/-/g, "_")
  if (clean === undefined) {
    if (context.flags.command && context.flags.site) throw new CliError("usage", "Pass --command for a command-line secret or --site for a website login, not both.")
    if (context.flags.command) return "cli_env"
    if (context.flags.site) return "web_login"
    throw new CliError("usage", "Say what the secret is for: --command <binary> for a command-line secret, or --site <host> --username <name> for a website login.")
  }
  if (clean === "login" || clean === "web_login") return "web_login"
  if (clean === "mcp_header" || clean === "http_header" || clean === "ssh_key" || clean === "cli_env") return clean
  throw new CliError("usage", "Pass --type cli-env, login, mcp-header, http-header, or ssh-key.")
}

function normalizeBoundary(raw: string | undefined): "cloud_only" | "desktop_allowed" | undefined {
  if (raw === undefined) return undefined
  const clean = raw.trim().toLowerCase().replace(/-/g, "_")
  if (clean === "cloud_only" || clean === "desktop_allowed") return clean
  throw new CliError("usage", "Pass --boundary cloud-only or desktop-allowed.")
}

function normalizeRule(raw: string | undefined): Rule {
  const clean = raw?.trim().toLowerCase()
  if (clean === "allow" || clean === "always") return "allow"
  if (clean === "ask") return "ask"
  if (clean === "block" || clean === "never") return "block"
  throw new CliError("usage", "Pass --rule always, ask, or never.")
}

function findConnector(connectors: Connector[], wanted: string): Connector {
  const byId = connectors.find((entry) => entry.id === wanted)
  if (byId) return byId
  const matches = connectors.filter((entry) => entry.name.toLowerCase() === wanted.toLowerCase())
  if (matches.length === 1 && matches[0]) return matches[0]
  throw new CliError(
    matches.length ? "ambiguous_connector" : "unknown_connector",
    matches.length
      ? `${matches.length} connectors are named "${wanted}". Use the id from \`openwork connectors list\`.`
      : `No connector with the id or name "${wanted}". Run \`openwork connectors list\`.`,
  )
}

async function resolveBlindUseTargets(context: Context, session: Session) {
  const everyone = context.flags.everyone
  const teamNames = splitList(context.flags.teams)
  const memberEmails = splitList(context.flags.members)
  const agentWanted = context.flags.agent?.trim()
  if (agentWanted === "") throw new CliError("usage", "--agent needs an agent id or name.")
  if (!everyone && !teamNames.length && !memberEmails.length && !agentWanted) {
    throw new CliError("usage", "Specify at least one target: --everyone, --teams <list>, --members <emails>, or --agent <id-or-name>.")
  }
  if (everyone && (teamNames.length || memberEmails.length || agentWanted)) {
    throw new CliError("usage", "--everyone cannot be combined with --teams, --members, or --agent.")
  }

  let teamIds: string[] = []
  let memberIds: string[] = []
  if (teamNames.length || memberEmails.length) {
    const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
    teamIds = teamNames.map((name) => teamByIdOrName(details, name).id)
    memberIds = membersByIdOrEmail(details, memberEmails).map((m) => m.id)
  }
  const agentIds = agentWanted ? [(await mineOrAnyAgent(context, session, agentWanted)).id] : []
  return { everyone, teamIds, memberIds, agentIds }
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const found = items(await api(context.io, session, "GET", SECRETS), "secrets").map(parseSummary)
  emit(
    context.io,
    context.json,
    { secrets: found },
    found.length
      ? table(
          ["NAME", "KIND", "USED FOR", "WHERE", "WHO CAN USE IT", "LAST USED"],
          found.map((entry) => [
            entry.name,
            kindLabel(entry.secretType),
            targetLabel(entry),
            whereLabel(entry.executionBoundary),
            blindUseLabel(entry),
            when(entry.lastUsedAt),
          ]),
        )
      : "No organization secrets. Store one with `openwork secrets add <name> --command <binary> --file <path>`.",
  )
}

export async function show(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", `${SECRETS}/${encodeURIComponent(wanted)}`)
  const secret = parseSummary(field(answer, "secret"))
  const blindUse = field(answer, "blindUse")
  const teams = items(blindUse, "teams").map((row) => `${text(row, "name")} (${count(row, "members")} members)`)
  const names = new Map<string, string>()
  const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
  for (const team of details.teams) names.set(team.id, `team ${team.name}`)
  for (const member of details.members) names.set(member.id, member.email)
  for (const row of items(blindUse, "teams")) names.set(text(row, "teamId"), `team ${text(row, "name")}`)
  const principals = items(blindUse, "principals").map((row) => {
    const shown = optionalText(row, "email") ?? optionalText(row, "name") ?? text(row, "memberId")
    names.set(text(row, "memberId"), shown)
    const agentId = optionalText(row, "agentId")
    if (agentId) names.set(agentId, `agent ${shown}`)
    return text(row, "kind") === "agent" ? `${shown} (agent)` : shown
  })
  const rules = items(answer, "rules").map((row) => {
    const kind = text(row, "subjectKind")
    return `${kind === "organization" ? "everyone" : (names.get(text(row, "subjectId")) ?? `${kind} ${text(row, "subjectId")}`)}: ${RULE_WORDS[text(row, "rule")] ?? text(row, "rule")}`
  })
  const recent = items(
    await api(context.io, session, "GET", `${ACTIVITY}?secret=${encodeURIComponent(secret.id)}&limit=5`),
    "activity",
  ).map(parseActivity)
  const lines = [
    `${secret.name} (${secret.id})`,
    `Kind:           ${kindLabel(secret.secretType)}`,
    `Used for:       ${targetLabel(secret)}`,
    `Where:          ${whereLabel(secret.executionBoundary)}`,
    `Value:          hidden, version ${secret.secretVersion}`,
    ...(secret.sshFingerprint ? [`SSH fingerprint: ${secret.sshFingerprint}`] : []),
    ...(secret.sshPublicKey ? [`SSH public key: ${secret.sshPublicKey}`] : []),
    `Who can use it: ${secret.everyone ? "everyone" : [...teams, ...principals].join(", ") || "nobody yet (openwork secrets allow)"}`,
    `Approval:       ${rules.length ? rules.join(", ") : "each person decides, asked until they choose always"}`,
    `Last used:      ${when(secret.lastUsedAt)}`,
    ...(recent.length ? ["", "Recent activity:", activityTable(recent)] : []),
  ]
  emit(context.io, context.json, { ...(isRecordLike(answer) ? answer : {}), activity: recent }, lines.join("\n"))
}

export async function add(context: Context): Promise<void> {
  const name = oneArg(context, "a secret name")
  const secretType = secretTypeFromFlags(context)
  const usedOnComputers = secretType === "cli_env" || secretType === "web_login"
  const executionBoundary = normalizeBoundary(context.flags.boundary) ?? (usedOnComputers ? "desktop_allowed" : undefined)
  if (!context.flags.file) {
    throw new CliError("usage", "Put the secret in a file and pass --file <path>. Secret values are never passed on the command line.")
  }
  const secretValue = readSecretFile(context.flags.file)
  let session = await openSession(context)

  let targetConnectionId: string | undefined
  if (secretType === "mcp_header") {
    if (!context.flags.connector) throw new CliError("usage", "mcp-header secrets require --connector <id-or-name>.")
    const connectors = parseConnectors(await api(context.io, session, "GET", "/v1/mcp-connections?scope=manageable"))
    targetConnectionId = findConnector(connectors, context.flags.connector).id
  } else if (secretType === "http_header" || secretType === "ssh_key") {
    if (!context.flags.host) throw new CliError("usage", `${secretType} secrets require --host <hostname>.`)
  } else if (secretType === "web_login") {
    if (!context.flags.site || !context.flags.username) {
      throw new CliError("usage", "A website login needs --site <host> and --username <name>. The password goes in --file.")
    }
  } else if (!context.flags.command) {
    throw new CliError("usage", "A command-line secret needs --command <binary>.")
  }

  const hasAudience =
    context.flags.everyone ||
    Boolean(context.flags.teams) ||
    Boolean(context.flags.members) ||
    context.flags.agent !== undefined
  const allowBlindUse = hasAudience ? await resolveBlindUseTargets(context, session) : undefined
  const defaultRule = context.flags.rule !== undefined ? normalizeRule(context.flags.rule) : undefined

  const metadataBody = {
    name,
    secretType,
    ...(executionBoundary ? { executionBoundary } : {}),
    ...(targetConnectionId ? { targetConnectionId } : {}),
    ...(context.flags.host ? { targetHost: context.flags.host } : {}),
    ...(secretType === "web_login" ? { targetHost: context.flags.site, loginUsername: context.flags.username } : {}),
    ...(context.flags.command ? { targetCommand: context.flags.command } : {}),
    ...(context.flags.header ? { headerName: context.flags.header } : {}),
    ...(context.flags.prefix !== undefined ? { headerPrefix: context.flags.prefix } : {}),
    ...(context.flags.envVar ? { envName: context.flags.envVar } : {}),
    ...(allowBlindUse ? { allowBlindUse } : {}),
    ...(defaultRule ? { defaultRule } : {}),
  }

  if (context.flags.dryRun) {
    emit(
      context.io,
      context.json,
      { dryRun: true, request: { method: "POST", path: SECRETS, body: { ...metadataBody, secretValue: "[redacted]" } } },
      `Would store ${name} (${kindLabel(secretType)}). Its value is never shown again.`,
    )
    return
  }

  const created = await withRecentSignIn(context, session, (current) => {
    session = current
    return api(context.io, current, "POST", SECRETS, { ...metadataBody, secretValue })
  })
  const summary = parseSummary(field(created, "secret"))
  emit(
    context.io,
    context.json,
    created,
    [
      `Stored ${summary.name}, a ${kindLabel(summary.secretType)} for ${targetLabel(summary)}.`,
      `Usable on: ${whereLabel(summary.executionBoundary)}.${summary.executionBoundary === "cloud_only" && usedOnComputers ? " OpenWork Cloud cannot run this kind yet, so nobody can use it until it is stored again with --boundary desktop-allowed." : ""}`,
      `Who can use it: ${blindUseLabel(summary)}.${blindUseLabel(summary) === "nobody" ? ` Allow someone with \`openwork secrets allow ${summary.name} --members <email>\`.` : ""}`,
      ...(summary.sshPublicKey ? [`Public key: ${summary.sshPublicKey}`] : []),
      "The saved value is never shown again, to anyone.",
    ].join("\n"),
  )
}

export async function rotate(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  if (!context.flags.file) {
    throw new CliError("usage", "Put the replacement secret in a file and pass --file <path>.")
  }
  const secretValue = readSecretFile(context.flags.file)
  const session = await openSession(context)
  const path = `${SECRETS}/${encodeURIComponent(wanted)}/value`
  if (context.flags.dryRun) {
    emit(context.io, context.json, { dryRun: true, request: { method: "PUT", path } }, `Would replace the value of secret ${wanted}.`)
    return
  }
  const updated = await withRecentSignIn(context, session, (current) =>
    api(context.io, current, "PUT", path, { secretValue }),
  )
  const summary = parseSummary(field(updated, "secret"))
  emit(context.io, context.json, updated, `Replaced the value of ${summary.name} (now version ${summary.secretVersion}).`)
}

export async function remove(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const path = `${SECRETS}/${encodeURIComponent(wanted)}`
  if (dryRun(context, "DELETE", path)) return
  await confirmDestructive(context, `Remove the secret ${wanted}? Anything allowed blind use stops working at once.`)
  const deleted = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
  emit(context.io, context.json, deleted, `Removed secret ${text(deleted, "name")}.`)
}

export async function allow(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const body = await resolveBlindUseTargets(context, session)
  const path = `${SECRETS}/${encodeURIComponent(wanted)}/blind-use`
  if (dryRun(context, "POST", path, body)) return
  const updated = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, body))
  const summary = parseSummary(field(updated, "secret"))
  emit(
    context.io,
    context.json,
    updated,
    `Allowed blind use of ${summary.name} (${blindUseLabel(summary)}). People and agents can never view, copy, or download the value.`,
  )
}

export async function revoke(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const body = await resolveBlindUseTargets(context, session)
  const path = `${SECRETS}/${encodeURIComponent(wanted)}/blind-use/revoke`
  if (dryRun(context, "POST", path, body)) return
  await confirmDestructive(context, `Revoke blind use of ${wanted}?`)
  const updated = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", path, body))
  const summary = parseSummary(field(updated, "secret"))
  emit(context.io, context.json, updated, `Revoked blind use on ${summary.name}.`)
}

export async function rules(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const teamWanted = context.flags.team?.trim()
  const memberWanted = context.flags.members?.trim()
  const agentWanted = context.flags.agent?.trim()
  const targetsChosen = [context.flags.everyone ? "everyone" : null, teamWanted, memberWanted, agentWanted].filter(Boolean)
  if (targetsChosen.length !== 1) {
    throw new CliError("usage", "Choose exactly one subject: --everyone, --team <id-or-name>, --members <email>, or --agent <id-or-name>.")
  }

  let subjectKind: "organization" | "team" | "member" | "agent" = "organization"
  let subjectId = "everyone"
  if (teamWanted) {
    const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
    subjectKind = "team"
    subjectId = teamByIdOrName(details, teamWanted).id
  } else if (memberWanted) {
    const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
    const [member, ...extra] = membersByIdOrEmail(details, splitList(memberWanted))
    if (!member || extra.length) throw new CliError("usage", "Pass a single member email to --members for a rule.")
    subjectKind = "member"
    subjectId = member.id
  } else if (agentWanted) {
    subjectKind = "agent"
    subjectId = (await mineOrAnyAgent(context, session, agentWanted)).id
  }

  if (context.flags.reset) {
    const path = `${SECRETS}/${encodeURIComponent(wanted)}/rules/${subjectKind}/${encodeURIComponent(subjectId)}`
    if (dryRun(context, "DELETE", path)) return
    const updated = await withRecentSignIn(context, session, (current) => api(context.io, current, "DELETE", path))
    emit(context.io, context.json, updated, `Cleared ${subjectKind} rule on ${wanted}.`)
    return
  }

  const rule = normalizeRule(context.flags.rule)
  const path = `${SECRETS}/${encodeURIComponent(wanted)}/rules`
  const body = { subjectKind, subjectId, rule }
  if (dryRun(context, "PUT", path, body)) return
  const updated = await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", path, body))
  emit(context.io, context.json, updated, `Set ${subjectKind} rule on ${wanted} to ${rule}.`)
}

export async function signSsh(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  if (!context.flags.host || !context.flags.challenge) {
    throw new CliError("usage", "Pass --host <hostname> and --challenge <base64>.")
  }
  const session = await openSession(context)
  const agentId = context.flags.agent ? (await mineOrAnyAgent(context, session, context.flags.agent)).id : undefined
  const approval = context.flags.approval === "once" || context.flags.approval === "always" ? context.flags.approval : undefined
  if (context.flags.approval !== undefined && !approval) {
    throw new CliError("usage", "Pass --approval once or --approval always.")
  }
  const path = `${SECRETS}/${encodeURIComponent(wanted)}/sign-ssh`
  const body = {
    host: context.flags.host,
    challengeBase64: context.flags.challenge,
    surface: "desktop" as const,
    ...(agentId ? { agentId } : {}),
    ...(approval ? { approval } : {}),
  }
  if (dryRun(context, "POST", path, body)) return
  const signed = await api(context.io, session, "POST", path, body)
  emit(context.io, context.json, signed, `Signed SSH challenge in Cloud (${text(signed, "fingerprint")}): ${text(signed, "signatureBase64")}`)
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type Activity = {
  at: string
  secretName: string
  secretType: string
  who: string
  agent: string | null
  surface: string
  target: string
  outcome: string
  approval: string | null
}

function parseActivity(value: unknown): Activity {
  const member = field(value, "member")
  const agent = field(value, "agent")
  return {
    at: text(value, "at"),
    secretName: text(value, "secretName"),
    secretType: text(value, "secretType"),
    who: optionalText(member, "email") ?? optionalText(member, "name") ?? text(member, "id"),
    agent: agent ? (optionalText(agent, "name") ?? text(agent, "id")) : null,
    surface: text(value, "surface"),
    target: text(value, "target"),
    outcome: text(value, "outcome"),
    approval: optionalText(value, "approval"),
  }
}

function activityTable(rows: Activity[]): string {
  return table(
    ["WHEN", "SECRET", "WHO", "FROM", "FOR", "RESULT"],
    rows.map((row) => [
      when(row.at),
      row.secretName,
      row.agent ? `${row.who} (agent ${row.agent})` : row.who,
      row.surface,
      row.target,
      `${OUTCOME_WORDS[row.outcome] ?? row.outcome}${row.outcome === "released" && row.approval ? `, approved ${row.approval}` : ""}`,
    ]),
  )
}

type MySecret = Target & {
  id: string
  name: string
  executionBoundary: string
  effectiveRule: string
  myRule: string | null
  organizationRule: string | null
  canChooseAlways: boolean
  lastUsedAt: string | null
}

function parseMine(value: unknown): MySecret {
  const secret = field(value, "secret")
  const access = field(value, "access")
  return {
    id: text(secret, "id"),
    name: text(secret, "name"),
    secretType: text(secret, "secretType"),
    executionBoundary: text(secret, "executionBoundary"),
    targetHost: optionalText(secret, "targetHost"),
    targetCommand: optionalText(secret, "targetCommand"),
    envName: optionalText(secret, "envName"),
    loginUsername: optionalText(secret, "loginUsername"),
    effectiveRule: text(access, "effectiveRule"),
    myRule: optionalText(access, "myRule"),
    organizationRule: optionalText(access, "organizationRule"),
    canChooseAlways: field(access, "canChooseAlways") === true,
    lastUsedAt: optionalText(value, "lastUsedAt"),
  }
}

function myRuleLabel(secret: MySecret): string {
  const words = RULE_WORDS[secret.effectiveRule] ?? secret.effectiveRule
  if (secret.organizationRule === "ask" || secret.organizationRule === "block") return `${words} (set by your organization)`
  return secret.myRule ? `${words} (your choice)` : words
}

export async function mine(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", MINE)
  const found = items(answer, "secrets").map(parseMine)
  const runnable = found.find((entry) => entry.secretType === "cli_env" && entry.executionBoundary === "desktop_allowed")
  emit(
    context.io,
    context.json,
    answer,
    found.length
      ? [
          table(
            ["NAME", "KIND", "USED FOR", "WHERE", "WHEN YOU USE IT", "YOU LAST USED IT"],
            found.map((entry) => [
              entry.name,
              kindLabel(entry.secretType),
              targetLabel(entry),
              whereLabel(entry.executionBoundary),
              myRuleLabel(entry),
              when(entry.lastUsedAt),
            ]),
          ),
          ...(runnable ? ["", `Run a command with one: openwork secrets run ${runnable.name} -- ${runnable.targetCommand ?? "<command>"} <arguments>`] : []),
          "Change when you are asked: openwork secrets my-rule <name> --rule always|ask|never",
        ].join("\n")
      : "No secrets are shared with you. An admin shares one with `openwork secrets allow <name> --members <your email>`.",
  )
}

export async function myRule(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret name")
  const raw = context.flags.rule?.trim().toLowerCase()
  if (context.flags.reset && raw !== undefined) throw new CliError("usage", "Pass --rule or --reset, not both.")
  const rule = context.flags.reset || raw === "default" ? "default" : normalizeRule(raw)
  const session = await openSession(context)
  const path = `${MINE}/${encodeURIComponent(wanted)}/rule`
  if (dryRun(context, "PUT", path, { rule })) return
  const updated = parseMine(await withRecentSignIn(context, session, (current) => api(context.io, current, "PUT", path, { rule })))
  emit(context.io, context.json, { secret: updated }, `When you use ${updated.name}: ${myRuleLabel(updated)}.`)
}

export async function activity(context: Context): Promise<void> {
  const [wanted, ...extra] = context.args
  if (extra.length) throw new CliError("usage", "Expected at most one secret name.")
  if (context.flags.mine && context.flags.members) throw new CliError("usage", "Pass --mine or --members, not both.")
  const session = await openSession(context)
  const query = new URLSearchParams()
  if (wanted) query.set("secret", wanted)
  if (context.flags.limit) query.set("limit", context.flags.limit)
  if (context.flags.members) {
    const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
    const [member, ...more] = membersByIdOrEmail(details, splitList(context.flags.members))
    if (!member || more.length) throw new CliError("usage", "Pass a single member email to --members.")
    query.set("memberId", member.id)
  }
  const base = context.flags.mine ? `${MINE}/activity` : ACTIVITY
  const answer = await api(context.io, session, "GET", query.size ? `${base}?${query}` : base)
  const rows = items(answer, "activity").map(parseActivity)
  emit(context.io, context.json, answer, rows.length ? activityTable(rows) : "No secret has been used yet.")
}

/** Run one command with a command-line secret in its environment. What the command prints is shown with the value replaced. */
export async function run(context: Context): Promise<number | void> {
  const [wanted, program, ...programArgs] = context.args
  if (!wanted || !program) throw new CliError("usage", "Usage: openwork secrets run <name> -- <command> [arguments]")
  const session = await openSession(context)
  if (session.auth.kind === "apiKey") {
    throw new CliError(
      "person_session_required",
      "A secret is only released to your own sign-in, never to an API key. Unset OPENWORK_API_KEY and run `openwork auth login`.",
    )
  }
  const command = basename(program).replace(/\.exe$/i, "")
  const path = `${MINE}/${encodeURIComponent(wanted)}/use`
  const use = { kind: "cli_env" as const, command }
  const preflight = await api(context.io, session, "POST", path, { use, client: "cli", preflight: true })
  const envName = requiredText(field(preflight, "secret"), "envName")

  if (context.flags.dryRun) {
    emit(
      context.io,
      context.json,
      { dryRun: true, command: [program, ...programArgs], env: envName, decision: text(preflight, "decision") },
      `Would run ${command} with $${envName} set from ${wanted}.`,
    )
    return
  }

  let approval: "once" | undefined
  if (text(preflight, "decision") === "ask" && context.io.interactive) {
    if (!(await context.io.confirm(`Give ${wanted} to ${command} as $${envName}, this once?`))) throw new CliError("aborted", "Not used.")
    approval = "once"
  }

  const released = await api(context.io, session, "POST", path, { use, client: "cli", ...(approval ? { approval } : {}) }).catch((error: unknown) => {
    if (!(error instanceof CliError) || error.code !== "approval_required") throw error
    throw new CliError(
      "approval_required",
      `Using ${wanted} needs your approval and no one is at the terminal. Run this yourself, or choose always with \`openwork secrets my-rule ${wanted} --rule always\`.`,
    )
  })
  const release = field(released, "release")
  const value = requiredText(release, "value")
  try {
    return await context.io.exec(program, programArgs, {
      env: { ...context.io.env, [requiredText(release, "envName")]: value },
      out: outputScrubber([value]),
      err: outputScrubber([value]),
    })
  } catch (error) {
    throw new CliError("command_failed", `Could not start ${program}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
