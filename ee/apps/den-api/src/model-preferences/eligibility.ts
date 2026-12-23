import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable, SlackAssistantIdentityTable, SlackAssistantInstallationTable, WorkbotTeamSettingTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Experience, PreferenceMember } from "@openwork/types/den/model-preferences"
import { readWorkbotEnabled, readWorkbotTeamSettings, resolveWorkbotTeamSettings } from "@openwork/types/den/workbot-team-settings"
import { cloudAutomationRuntimeForOrganization } from "../automations/headless-runtime.js"
import { automationAvailabilityFor, headlessAutomationsConfigured } from "../automations/organization-availability.js"
import { listExternalMcpConnections, listUsableExternalMcpConnections, readConnectedAccountForExternalMcpIdentity } from "../capability-sources/external-mcp-connections.js"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { headlessRunnerConfig } from "../headless-runner/client.js"
import { slackRunnerAvailable } from "../slack-assistant/headless.js"
import { isSlackAssistantConnection } from "../slack-assistant/repository.js"

type Ineligible = { status: "off" | "setup" | "unverified"; reason: string }

const unverified: Ineligible = { status: "unverified", reason: "experience_eligibility_unverified" }

function memberScope(member: PreferenceMember) {
  return {
    organizationId: normalizeDenTypeId("organization", member.organizationId),
    orgMembershipId: normalizeDenTypeId("member", member.memberId),
    teamIds: member.teams.map(({ id }) => normalizeDenTypeId("team", id)),
  }
}

async function organizationMetadata(organizationId: ReturnType<typeof memberScope>["organizationId"]) {
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable).where(eq(OrganizationTable.id, organizationId)).limit(1)
  if (!organization) throw new Error("organization_not_found")
  return organization.metadata
}

async function workbotEligibility(member: PreferenceMember): Promise<Ineligible | null> {
  const organizationId = normalizeDenTypeId("organization", member.organizationId)
  const teams = member.teams.map(({ id, name }) => ({ id: normalizeDenTypeId("team", id), name }))
  const [metadata, rows] = await Promise.all([
    organizationMetadata(organizationId),
    teams.length ? db.$primary.select({ teamId: WorkbotTeamSettingTable.teamId, settings: WorkbotTeamSettingTable.settings })
      .from(WorkbotTeamSettingTable).where(and(eq(WorkbotTeamSettingTable.organizationId, organizationId), inArray(WorkbotTeamSettingTable.teamId, teams.map(team => team.id)))) : [],
  ])
  const settingsByTeam = new Map(rows.map(row => [row.teamId, row.settings]))
  const { permitsStandardProcessing } = await import("@openwork/types/den/managed-models-policy")
  if (!permitsStandardProcessing(metadata)) return { status: "off", reason: "workbot_not_enabled" }
  const { enabled } = resolveWorkbotTeamSettings({
    organization: { enabled: readWorkbotEnabled(metadata), name: null, model: null },
    teams: teams.map(({ id, name }) => ({ name, settings: readWorkbotTeamSettings(settingsByTeam.get(id)) })),
  })
  return enabled.value ? null : { status: "off", reason: "workbot_not_enabled" }
}

async function slackEligibility(member: PreferenceMember): Promise<Ineligible | null> {
  const scope = memberScope(member)
  const { organizationId, orgMembershipId } = scope
  const [connections, installations] = await Promise.all([
    listExternalMcpConnections(organizationId),
    db.$primary.select({
      connectionId: SlackAssistantInstallationTable.connectionId,
      enabled: SlackAssistantInstallationTable.enabled,
      botToken: SlackAssistantInstallationTable.botToken,
      teamId: SlackAssistantInstallationTable.teamId,
    }).from(SlackAssistantInstallationTable).where(eq(SlackAssistantInstallationTable.organizationId, organizationId)),
  ])
  const installedByConnection = new Map(installations.map(row => [row.connectionId, row]))
  const slack = connections.filter(connection => isSlackAssistantConnection(connection, installedByConnection.get(connection.id)))
  if (!slack.length) return { status: "setup", reason: "slack_connection_required" }

  const audience = new Set((await listUsableExternalMcpConnections({ ...scope, connectionIds: slack.map(connection => connection.id) })).map(connection => connection.id))
  const allowed = slack.filter(connection => audience.has(connection.id))
  if (!allowed.length) return { status: "off", reason: "slack_connector_not_allowed" }

  const enabled = allowed.flatMap(connection => {
    const installation = installedByConnection.get(connection.id)
    return installation?.enabled ? [{ connection, installation }] : []
  })
  if (!enabled.length) {
    return allowed.some(connection => !installedByConnection.has(connection.id))
      ? { status: "setup", reason: "slack_installation_required" }
      : { status: "off", reason: "slack_assistant_disabled" }
  }
  const installed = enabled.flatMap(({ connection, installation }) => installation.botToken && installation.teamId
    ? [{ connection, teamId: installation.teamId }] : [])
  if (!installed.length) return { status: "setup", reason: "slack_installation_required" }
  if (!slackRunnerAvailable()) return { status: "setup", reason: "slack_runner_unavailable" }

  const checked = await Promise.allSettled(installed.map(async ({ connection, teamId }) => {
    const [identity] = await db.$primary.select({ id: SlackAssistantIdentityTable.id })
      .from(SlackAssistantIdentityTable).where(and(
        eq(SlackAssistantIdentityTable.connectionId, connection.id),
        eq(SlackAssistantIdentityTable.teamId, teamId),
        eq(SlackAssistantIdentityTable.memberId, orgMembershipId),
      )).limit(1)
    if (!identity) return false
    const account = await readConnectedAccountForExternalMcpIdentity({ connection, orgMembershipId })
    if (!account.current) throw new Error("slack_connection_changed")
    return Boolean(account.value?.accessToken)
  }))
  if (checked.some(result => result.status === "fulfilled" && result.value)) return null
  if (checked.some(result => result.status === "rejected")) return unverified
  return { status: "setup", reason: "slack_account_link_required" }
}

export async function preferenceEligibility(member: PreferenceMember, experience: Experience): Promise<Ineligible | null> {
  try {
    switch (experience) {
      case "workbot": return await workbotEligibility(member)
      case "slack": return await slackEligibility(member)
      case "desktop":
        return null
      case "agent-chat":
        if (!await organizationFeatureEnabled(member.organizationId, "personalAgents", { userId: member.userId })) {
          return { status: "off", reason: "personal_agents_disabled" }
        }
        return headlessRunnerConfig() ? null : { status: "setup", reason: "agent_chat_runner_unavailable" }
      case "routine": {
        const metadata = await organizationMetadata(normalizeDenTypeId("organization", member.organizationId))
        const availability = automationAvailabilityFor({ metadata, headlessRunnerConfigured: headlessAutomationsConfigured() })
        if (!availability.settings.cloud) return { status: "off", reason: "cloud_automations_disabled" }
        if (!availability.headlessRunnerConfigured) return { status: "setup", reason: "routine_runner_unavailable" }
        if (!availability.cloud || cloudAutomationRuntimeForOrganization({ metadata }) !== "headless") {
          return { status: "off", reason: "headless_automations_disabled" }
        }
        return null
      }
    }
  } catch {
    return unverified
  }
}
