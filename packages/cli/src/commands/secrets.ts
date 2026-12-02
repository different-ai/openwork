import { readFileSync } from "node:fs"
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
import { count, field, items, optionalText, text } from "../json.ts"
import { emit, table } from "../output.ts"
import { mineOrAnyAgent } from "./agents.ts"

const SECRETS = "/v1/org/secrets"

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
  sshPublicKey: string | null
  sshFingerprint: string | null
  secretVersion: number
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
    sshPublicKey: optionalText(value, "sshPublicKey"),
    sshFingerprint: optionalText(value, "sshFingerprint"),
    secretVersion: count(value, "secretVersion"),
    everyone: field(blind, "everyone") === true,
    teams: count(blind, "teams"),
    members: count(blind, "members"),
    agents: count(blind, "agents"),
  }
}

function targetLabel(secret: SecretSummary): string {
  if (secret.secretType === "mcp_header") {
    return `mcp:${secret.targetConnectionName ?? secret.targetConnectionId ?? ""}`
  }
  if (secret.secretType === "http_header") return `https://${secret.targetHost ?? ""}`
  if (secret.secretType === "ssh_key") return `ssh://${secret.targetHost ?? ""}`
  return `cmd:${secret.targetCommand ?? ""}`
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

function normalizeSecretType(raw: string | undefined): "mcp_header" | "http_header" | "ssh_key" | "cli_env" {
  const clean = raw?.trim().toLowerCase().replace(/-/g, "_")
  if (clean === "mcp_header" || clean === "http_header" || clean === "ssh_key" || clean === "cli_env") {
    return clean
  }
  throw new CliError("usage", "Pass --type mcp-header, http-header, ssh-key, or cli-env.")
}

function normalizeBoundary(raw: string | undefined): "cloud_only" | "desktop_allowed" | undefined {
  if (raw === undefined) return undefined
  const clean = raw.trim().toLowerCase().replace(/-/g, "_")
  if (clean === "cloud_only" || clean === "desktop_allowed") return clean
  throw new CliError("usage", "Pass --boundary cloud-only or desktop-allowed.")
}

function normalizeRule(raw: string | undefined): "allow" | "ask" | "block" {
  const clean = raw?.trim().toLowerCase()
  if (clean === "allow" || clean === "ask" || clean === "block") return clean
  throw new CliError("usage", "Pass --rule allow, ask, or block.")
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
          ["ID", "NAME", "TYPE", "LOCKED TARGET", "BOUNDARY", "BLIND USE"],
          found.map((entry) => [
            entry.id,
            entry.name,
            entry.secretType,
            targetLabel(entry),
            entry.executionBoundary,
            blindUseLabel(entry),
          ]),
        )
      : "No organization secrets. Store one with `openwork secrets add <name> --type ... --file <path>`.",
  )
}

export async function show(context: Context): Promise<void> {
  const wanted = oneArg(context, "a secret id or name")
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", `${SECRETS}/${encodeURIComponent(wanted)}`)
  const secret = parseSummary(field(answer, "secret"))
  const blindUse = field(answer, "blindUse")
  const teams = items(blindUse, "teams").map((row) => `${text(row, "name")} (${count(row, "members")} members)`)
  const principals = items(blindUse, "principals").map((row) => {
    const kind = text(row, "kind")
    return `${optionalText(row, "email") ?? optionalText(row, "name") ?? text(row, "memberId")} [${kind}]`
  })
  const rules = items(answer, "rules").map((row) => `${text(row, "subjectKind")}:${text(row, "subjectId")} -> ${text(row, "rule")}`)
  const lines = [
    `${secret.name} (${secret.id})`,
    `Type: ${secret.secretType} · Target: ${targetLabel(secret)} · Boundary: ${secret.executionBoundary} · Version: ${secret.secretVersion}`,
    ...(secret.sshFingerprint ? [`SSH fingerprint: ${secret.sshFingerprint}`] : []),
    ...(secret.sshPublicKey ? [`SSH public key: ${secret.sshPublicKey}`] : []),
    `Allowed blind use (never downloadable): ${secret.everyone ? "everyone" : [...teams, ...principals].join(", ") || "nobody"}`,
    `Rules: ${rules.length ? rules.join(", ") : "default (ask)"}`,
  ]
  emit(context.io, context.json, answer, lines.join("\n"))
}

export async function add(context: Context): Promise<void> {
  const name = oneArg(context, "a secret name")
  const secretType = normalizeSecretType(context.flags.type)
  const executionBoundary = normalizeBoundary(context.flags.boundary)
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
  } else if (!context.flags.command) {
    throw new CliError("usage", "cli-env secrets require --command <binary>.")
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
      `Would store write-only secret ${name} (${secretType}).`,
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
      `Stored write-only secret ${summary.name} (${summary.id}) locked to ${targetLabel(summary)} [${summary.executionBoundary}].`,
      ...(summary.sshPublicKey ? [`Public key: ${summary.sshPublicKey}`] : []),
      "Nobody and no agent can view, copy, or download the saved value.",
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
