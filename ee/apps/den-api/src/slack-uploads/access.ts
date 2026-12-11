import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  getExternalMcpConnection,
  listExternalMcpConnections,
  listUsableExternalMcpConnections,
  readConnectedAccountForExternalMcpIdentity,
  type ExternalMcpConnectionRow,
} from "../capability-sources/external-mcp-connections.js"
import { decideAgentPermission } from "@openwork/types/den/agent-permissions"
import { readAgentPermissionRulesForMember } from "../agent-permissions.js"
import { evaluateToolPolicy } from "../capability-sources/external-mcp-tool-policy.js"
import type { ConnectedAccountRow } from "../capability-sources/oauth-credentials.js"
import { cachedOrganizationFeatureEnabled } from "../features.js"
import { listTeamsForMember } from "../member-teams.js"
import { withPrimaryReads } from "../read-routing.js"
import { isSandboxSlackToken } from "../slack-assistant/protocol.js"
import { getInstallation, isSlackAssistantConnection } from "../slack-assistant/repository.js"
import { sandboxSlackApiBase } from "../slack-assistant/sandbox-api.js"
import { evaluateToolPermission, loadApplicableToolPermissionRules } from "../tool-permissions/evaluate.js"
import { SLACK_UPLOAD_CAPABILITY, SLACK_UPLOAD_SCOPE, type ResolveSlackUploadAccess, type SlackUploadAccess } from "./contract.js"

type ConnectionId = DenTypeId<"externalMcpConnection">
type Member = { organizationId: DenTypeId<"organization">; orgMembershipId: DenTypeId<"member"> }
type SlackConnection = Pick<ExternalMcpConnectionRow, "id" | "toolPolicy"> & { sandbox: boolean }
type Credential = { current: false } | {
  current: true
  value: Pick<ConnectedAccountRow, "accessToken" | "scopes" | "expiresAt" | "credentialHealth"> | null
}

type SlackUploadAccessDependencies<T extends SlackConnection> = {
  listSlackConnections: (input: { organizationId: Member["organizationId"]; connectionId?: ConnectionId }) => Promise<readonly T[]>
  accessibleConnectionIds: (member: Member, connectionIds: ConnectionId[]) => Promise<ReadonlySet<ConnectionId>>
  readAccount: (input: { connection: T; orgMembershipId: Member["orgMembershipId"] }) => Promise<Credential>
  toolPermissionRefusal: (member: Member, connectionId: ConnectionId) => Promise<string | null>
  fileSendsBlocked: (member: Member) => Promise<boolean>
  sandboxApiBase: (connectionId: ConnectionId) => Promise<string | null>
}

const postingTools = [SLACK_UPLOAD_CAPABILITY, "slack_send_message"] as const
const connectMessage = "Connect your Slack account in Your Connections."
const scopeMessage = "Your Slack connection does not allow file uploads yet. Ask an admin to add the files:write permission to the Slack connection, then reconnect Slack."

function needsConnection(message = connectMessage): SlackUploadAccess {
  return { ok: false, status: 409, body: { error: "needs_connection", message } }
}

function policyBlocked(message: string): SlackUploadAccess {
  return { ok: false, status: 403, body: { error: "policy_blocked", message } }
}

export function createSlackUploadAccess<T extends SlackConnection>(deps: SlackUploadAccessDependencies<T>): ResolveSlackUploadAccess {
  return (input) => withPrimaryReads(async () => {
    let member: Member
    let connectionId: ConnectionId | undefined
    try {
      member = {
        organizationId: normalizeDenTypeId("organization", input.organizationId),
        orgMembershipId: normalizeDenTypeId("member", input.orgMembershipId),
      }
      connectionId = input.connectionId === undefined ? undefined : normalizeDenTypeId("externalMcpConnection", input.connectionId)
    } catch {
      return needsConnection()
    }
    const connections = (await deps.listSlackConnections({ organizationId: member.organizationId, connectionId }))
      .filter((connection) => connectionId === undefined || connection.id === connectionId)
    if (!connections.length) return needsConnection()
    const accessible = await deps.accessibleConnectionIds(member, connections.map(({ id }) => id))
    const candidates = connections.filter((connection) => accessible.has(connection.id))
    if (!candidates.length) return needsConnection("You have not been granted access to this Slack connection.")
    if (candidates.length > 1) return needsConnection("You have access to more than one Slack connection. Pass connectionId to choose which one to use.")

    const connection = candidates[0]
    if (await deps.fileSendsBlocked(member)) {
      return policyBlocked("Your organization blocks sending files to connected accounts, so nothing was uploaded to Slack.")
    }
    if (postingTools.some((tool) => evaluateToolPolicy(connection.toolPolicy, tool).blocked)) {
      return policyBlocked("Uploading files to Slack is disabled for your organization.")
    }
    const permissionRefusal = await deps.toolPermissionRefusal(member, connection.id)
    if (permissionRefusal) return policyBlocked(permissionRefusal)

    const credential = await deps.readAccount({ connection, orgMembershipId: member.orgMembershipId })
    const account = credential.current ? credential.value : null
    if (!account?.accessToken || account.credentialHealth?.status === "reconnect_required"
      || (account.expiresAt && account.expiresAt.getTime() <= Date.now())) return needsConnection()
    if (!account.scopes?.some((scope) => scope.split(/[,\s]+/).includes(SLACK_UPLOAD_SCOPE))) return needsConnection(scopeMessage)

    if (!connection.sandbox) return { ok: true, token: account.accessToken, connectionId: connection.id }
    const apiBaseUrl = await deps.sandboxApiBase(connection.id)
    if (!apiBaseUrl) return needsConnection("This sandbox Slack connection is no longer available.")
    return { ok: true, token: account.accessToken, connectionId: connection.id, apiBaseUrl }
  })
}

async function memberTeamIds({ organizationId, orgMembershipId }: Member) {
  const teams = await listTeamsForMember({ organizationId, memberId: orgMembershipId })
  return teams.map(({ id }) => id)
}

const defaultDeps: SlackUploadAccessDependencies<ExternalMcpConnectionRow & SlackConnection> = {
  async listSlackConnections({ organizationId, connectionId }) {
    const rows = connectionId
      ? [await getExternalMcpConnection({ organizationId, connectionId })]
      : await listExternalMcpConnections(organizationId)
    const candidates = await Promise.all(rows.map(async (connection) => {
      if (!connection || connection.kind !== "external_mcp" || connection.authType !== "oauth"
        || connection.credentialMode !== "per_member" || connection.oauthIssuerReviewRequiredAt) return null
      const installation = await getInstallation(connection.id)
      const ownInstallation = installation?.organizationId === organizationId ? installation : null
      return isSlackAssistantConnection(connection, ownInstallation)
        ? { ...connection, sandbox: isSandboxSlackToken(ownInstallation?.botToken) }
        : null
    }))
    return candidates.filter((connection) => connection !== null)
  },
  async accessibleConnectionIds(member, connectionIds) {
    const connections = await listUsableExternalMcpConnections({ ...member, teamIds: await memberTeamIds(member), connectionIds })
    return new Set(connections.map(({ id }) => id))
  },
  readAccount: readConnectedAccountForExternalMcpIdentity,
  async toolPermissionRefusal(member, connectionId) {
    if (!await cachedOrganizationFeatureEnabled(member.organizationId, "toolPermissions")) return null
    const teamIds = await memberTeamIds(member)
    const decisions = await Promise.all(postingTools.map(async (toolName) => {
      const rules = await loadApplicableToolPermissionRules({
        mode: "ordinary", organizationId: member.organizationId, memberId: member.orgMembershipId, teamIds, connectionId, toolName,
      })
      return evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" })
    }))
    if (decisions.includes("block")) return "Uploading files to Slack is blocked by your organization's tool permissions."
    if (decisions.includes("ask")) return "Your organization requires a separate Slack tool approval. Direct file uploads do not support that approval."
    return null
  },
  async fileSendsBlocked({ organizationId, orgMembershipId }) {
    const rules = await readAgentPermissionRulesForMember({ organizationId, orgMemberId: orgMembershipId })
    return decideAgentPermission(rules, "file_send", ["*"]).effect === "deny"
  },
  sandboxApiBase: sandboxSlackApiBase,
}

export const resolveSlackUploadAccess: ResolveSlackUploadAccess = createSlackUploadAccess(defaultDeps)
