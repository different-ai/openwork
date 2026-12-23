import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { OrganizationTable, SlackAssistantIdentityTable, SlackAssistantInstallationTable, WorkbotTeamSettingTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { readOrganizationAutomationSettings } from "@openwork/types/den/automation-settings"
import type { PreferenceMember } from "@openwork/types/den/model-preferences"

const blue = { id: createDenTypeId("team"), name: "Blue" }
const green = { id: createDenTypeId("team"), name: "Green" }
const member: PreferenceMember = {
  organizationId: createDenTypeId("organization"), memberId: createDenTypeId("member"),
  userId: createDenTypeId("user"), email: "member@example.test", teams: [blue],
}
const slack = { id: createDenTypeId("externalMcpConnection"), isSlack: true }
const alsoSlack = { id: createDenTypeId("externalMcpConnection"), isSlack: true }
const bot = { connectionId: slack.id, enabled: true, teamId: "T1", botToken: "fixture-only" }
const scope = { organizationId: member.organizationId, orgMembershipId: member.memberId, teamIds: [blue.id] }
const unverified = { status: "unverified", reason: "experience_eligibility_unverified" }

const rows = new Map<unknown, unknown[]>()
const organizationFeatureEnabled = mock.fn(async (_organizationId: string, _key: string, _options: { userId: string }) => true)
const listExternalMcpConnections = mock.fn(async (_organizationId: string) => [slack])
const listUsableExternalMcpConnections = mock.fn(async (_input: typeof scope & { connectionIds: string[] }) => [slack])
const readConnectedAccountForExternalMcpIdentity = mock.fn(async (_input: { connection: typeof slack; orgMembershipId: string }): Promise<
  { current: true; value: { accessToken: string } | null } | { current: false }
> => ({ current: true, value: { accessToken: "fixture-only" } }))
const cloudAutomationRuntimeForOrganization = mock.fn(() => "headless")
let runnerAvailable = true
let cloudRuntimeEnabled = true
let failedTable: unknown

mock.module(new URL("../src/db.ts", import.meta.url), { exports: { db: { $primary: {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    const read = async () => {
      if (table === failedTable) throw new Error("fixture internal detail")
      return rows.get(table) ?? []
    }
    return { then: (resolve: (result: unknown[]) => unknown, reject: (error: unknown) => unknown) => read().then(resolve, reject), limit: read }
  } }) }),
} } } })
mock.module(new URL("../src/features.ts", import.meta.url), { exports: { organizationFeatureEnabled } })
mock.module(new URL("../src/capability-sources/external-mcp-connections.ts", import.meta.url), { exports: {
  listExternalMcpConnections, listUsableExternalMcpConnections, readConnectedAccountForExternalMcpIdentity,
} })
mock.module(new URL("../src/headless-runner/client.ts", import.meta.url), { exports: { headlessRunnerConfig: () => runnerAvailable ? {} : null } })
mock.module(new URL("../src/slack-assistant/headless.ts", import.meta.url), { exports: { slackRunnerAvailable: () => runnerAvailable } })
mock.module(new URL("../src/slack-assistant/repository.ts", import.meta.url), { exports: { isSlackAssistantConnection: (connection: typeof slack) => connection.isSlack } })
mock.module(new URL("../src/automations/headless-runtime.ts", import.meta.url), { exports: { cloudAutomationRuntimeForOrganization } })
mock.module(new URL("../src/automations/organization-availability.ts", import.meta.url), { exports: {
  headlessAutomationsConfigured: () => runnerAvailable,
  automationAvailabilityFor: ({ metadata, headlessRunnerConfigured }: { metadata: unknown; headlessRunnerConfigured: boolean }) => {
    const settings = readOrganizationAutomationSettings(metadata)
    return { settings, headlessRunnerConfigured, cloud: settings.cloud && headlessRunnerConfigured && cloudRuntimeEnabled }
  },
} })
const { preferenceEligibility } = await import("../src/model-preferences/eligibility.js")

beforeEach(() => {
  rows.clear()
  rows.set(OrganizationTable, [{ metadata: {} }])
  rows.set(SlackAssistantInstallationTable, [bot])
  rows.set(SlackAssistantIdentityTable, [{ id: "link" }])
  runnerAvailable = true
  cloudRuntimeEnabled = true
  failedTable = undefined
  for (const fn of [organizationFeatureEnabled, listExternalMcpConnections, listUsableExternalMcpConnections, readConnectedAccountForExternalMcpIdentity, cloudAutomationRuntimeForOrganization]) fn.mock.resetCalls()
})

test("Workbot uses the team's enable override and a conflict inherits the organization", async () => {
  rows.set(WorkbotTeamSettingTable, [{ teamId: blue.id, settings: { enabled: false } }, { teamId: green.id, settings: { enabled: true } }])
  assert.deepEqual(await preferenceEligibility(member, "workbot"), { status: "off", reason: "workbot_not_enabled" })
  assert.equal(await preferenceEligibility({ ...member, teams: [blue, green] }, "workbot"), null)
  assert.equal(await preferenceEligibility(member, "desktop"), null)
  assert.equal(await preferenceEligibility(member, "slack"), null)
})

test("Workbot doesn't report the organization default when the team read fails", async () => {
  failedTable = WorkbotTeamSettingTable
  assert.deepEqual(await preferenceEligibility(member, "workbot"), unverified)
})

test("Slack checks the member's audience before installation and OAuth setup", async () => {
  listUsableExternalMcpConnections.mock.mockImplementationOnce(async () => [])
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "off", reason: "slack_connector_not_allowed" })
  assert.deepEqual(listExternalMcpConnections.mock.calls[0]?.arguments, [member.organizationId])
  assert.deepEqual(listUsableExternalMcpConnections.mock.calls[0]?.arguments, [{ ...scope, connectionIds: [slack.id] }])
  assert.equal(readConnectedAccountForExternalMcpIdentity.mock.callCount(), 0)
})

test("Slack distinguishes disabled, incomplete installation, missing link and missing OAuth", async () => {
  rows.set(SlackAssistantInstallationTable, [{ ...bot, enabled: false }])
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "off", reason: "slack_assistant_disabled" })
  rows.set(SlackAssistantInstallationTable, [{ ...bot, teamId: null }])
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "setup", reason: "slack_installation_required" })
  rows.set(SlackAssistantInstallationTable, [bot])
  rows.delete(SlackAssistantIdentityTable)
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "setup", reason: "slack_account_link_required" })
  assert.equal(readConnectedAccountForExternalMcpIdentity.mock.callCount(), 0)
  rows.set(SlackAssistantIdentityTable, [{ id: "link" }])
  readConnectedAccountForExternalMcpIdentity.mock.mockImplementationOnce(async () => ({ current: true, value: null }))
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "setup", reason: "slack_account_link_required" })
  assert.deepEqual(readConnectedAccountForExternalMcpIdentity.mock.calls[0]?.arguments, [{ connection: slack, orgMembershipId: member.memberId }])
})

test("Slack reports deployment setup before looking up a member's OAuth account", async () => {
  runnerAvailable = false
  assert.deepEqual(await preferenceEligibility(member, "slack"), { status: "setup", reason: "slack_runner_unavailable" })
  assert.equal(readConnectedAccountForExternalMcpIdentity.mock.callCount(), 0)
})

test("Slack can't verify a changing OAuth identity, but another verified installation can qualify", async () => {
  readConnectedAccountForExternalMcpIdentity.mock.mockImplementationOnce(async () => ({ current: false }))
  assert.deepEqual(await preferenceEligibility(member, "slack"), unverified)
  listExternalMcpConnections.mock.mockImplementationOnce(async () => [slack, alsoSlack])
  listUsableExternalMcpConnections.mock.mockImplementationOnce(async () => [slack, alsoSlack])
  rows.set(SlackAssistantInstallationTable, [bot, { ...bot, connectionId: alsoSlack.id, teamId: "T2" }])
  readConnectedAccountForExternalMcpIdentity.mock.mockImplementationOnce(async () => ({ current: false }))
  assert.equal(await preferenceEligibility(member, "slack"), null)
})

test("agent chat checks the member's feature and runner while Cloud Automations remain independent", async () => {
  organizationFeatureEnabled.mock.mockImplementationOnce(async () => false)
  assert.deepEqual(await preferenceEligibility(member, "agent-chat"), { status: "off", reason: "personal_agents_disabled" })
  assert.deepEqual(organizationFeatureEnabled.mock.calls[0]?.arguments, [member.organizationId, "personalAgents", { userId: member.userId }])
  assert.equal(await preferenceEligibility(member, "routine"), null)
  assert.equal(organizationFeatureEnabled.mock.callCount(), 1)
  runnerAvailable = false
  assert.deepEqual(await preferenceEligibility(member, "agent-chat"), { status: "setup", reason: "agent_chat_runner_unavailable" })
  assert.deepEqual(await preferenceEligibility(member, "routine"), { status: "setup", reason: "routine_runner_unavailable" })
})

test("routine requires organization Cloud policy and an eligible headless deployment", async () => {
  rows.set(OrganizationTable, [{ metadata: { automations: { cloud: false } } }])
  assert.deepEqual(await preferenceEligibility(member, "routine"), { status: "off", reason: "cloud_automations_disabled" })
  assert.equal(await preferenceEligibility(member, "agent-chat"), null)
  rows.set(OrganizationTable, [{ metadata: {} }])
  cloudAutomationRuntimeForOrganization.mock.mockImplementationOnce(() => "web")
  assert.deepEqual(await preferenceEligibility(member, "routine"), { status: "off", reason: "headless_automations_disabled" })
  cloudRuntimeEnabled = false
  assert.deepEqual(await preferenceEligibility(member, "routine"), { status: "off", reason: "headless_automations_disabled" })
})
