import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  ConfigObjectTable, ConnectorAccountTable, ConnectorInstanceAccessGrantTable, ConnectorInstanceTable,
  ConnectorMappingTable, ConnectorSourceBindingTable, ConnectorTargetTable, MemberTable, OrganizationTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary, text } from "./harness.js"

const orgId = createDenTypeId("organization")
const installationId = 98765001
const den = await bootDen({ env: {
  GITHUB_CONNECTOR_INSTALLATION_BINDINGS: JSON.stringify([{ installationId, organizationId: orgId }]),
  GITHUB_CONNECTOR_API_BASE: "",
} })
after(() => den.close())

const rawSourceText = "---\nname: writing-check\ndescription: Check the draft.\n---\n\nCheck the draft."

test("the skill read returns the current source only to viewers of both an active approved connector and the skill", async () => {
  const { db } = await import("../../src/db.js")
  const ownerSession = await den.signUp("Demo Owner")
  const viewer = await den.signUp("Demo Viewer")
  const ownerId = createDenTypeId("member")
  const viewerId = createDenTypeId("member")
  await db.insert(OrganizationTable).values({ id: orgId, name: "Source fixture", slug: "source-fixture" })
  await db.insert(MemberTable).values([
    { id: ownerId, organizationId: orgId, userId: normalizeDenTypeId("user", ownerSession.userId), role: "owner" },
    { id: viewerId, organizationId: orgId, userId: normalizeDenTypeId("user", viewer.userId), role: "member" },
  ])
  const owner = den.as(ownerSession, orgId)
  const member = den.as(viewer, orgId)
  const plugin = await owner("POST", "/v1/plugins", { name: "Display plugin", sourceRepositoryUrl: "https://github.com/example-org/display-plugin" })
  assert.equal(plugin.status, 201, summary(plugin))
  const pluginId = text(field(plugin.body, "item", "id"), "plugin id")
  assert.equal(field(plugin.body, "item", "sourceRepositoryUrl"), "https://github.com/example-org/display-plugin")
  const skill = await owner("POST", "/v1/config-objects", { type: "skill", sourceMode: "cloud", input: { rawSourceText } })
  assert.equal(skill.status, 201, summary(skill))
  const skillId = normalizeDenTypeId("configObject", text(field(skill.body, "item", "id"), "skill id"))
  const detail = `/v1/config-objects/${skillId}`
  const baseline = await owner("GET", detail)
  assert.equal(baseline.status, 200, summary(baseline))
  assert.equal(field(baseline.body, "item", "currentSource"), undefined)

  const accountId = createDenTypeId("connectorAccount")
  const instanceId = createDenTypeId("connectorInstance")
  const targetId = createDenTypeId("connectorTarget")
  const mappingId = createDenTypeId("connectorMapping")
  const bindingId = createDenTypeId("connectorSourceBinding")
  const grantId = createDenTypeId("connectorInstanceAccessGrant")
  const path = "skills/Brand café/SKILL.md"
  const branch = "docs/current"
  const repo = "example-org/source-kit"
  const originalConfig = { repositoryFullName: repo, repositoryId: 41, branch, ref: `refs/heads/${branch}` }
  await db.insert(ConnectorAccountTable).values({ id: accountId, organizationId: orgId, connectorType: "github", remoteId: String(installationId), displayName: "Example GitHub", createdByOrgMembershipId: ownerId })
  await db.insert(ConnectorInstanceTable).values({ id: instanceId, organizationId: orgId, connectorAccountId: accountId, connectorType: "github", name: "Actual connection", createdByOrgMembershipId: ownerId })
  await db.insert(ConnectorTargetTable).values({ id: targetId, organizationId: orgId, connectorInstanceId: instanceId, connectorType: "github", remoteId: repo, targetKind: "repository_branch", externalTargetRef: branch, targetConfigJson: originalConfig })
  await db.insert(ConnectorMappingTable).values({ id: mappingId, organizationId: orgId, connectorInstanceId: instanceId, connectorTargetId: targetId, connectorType: "github", mappingKind: "path", selector: "skills/**", objectType: "skill" })
  await db.update(ConfigObjectTable).set({ sourceMode: "connector", connectorInstanceId: instanceId, currentRelativePath: path }).where(eq(ConfigObjectTable.id, skillId))
  const binding = { id: bindingId, organizationId: orgId, configObjectId: skillId, connectorInstanceId: instanceId, connectorTargetId: targetId, connectorMappingId: mappingId, connectorType: "github" as const, externalLocator: path, externalStableRef: path }
  await db.insert(ConnectorSourceBindingTable).values(binding)
  const attached = await owner("POST", `/v1/plugins/${pluginId}/config-objects`, { configObjectId: skillId })
  assert.equal(attached.status, 201, summary(attached))
  assert.equal(field(attached.body, "item", "connectorMappingId"), null)

  const expected = { provider: "github", repositoryOwner: "example-org", repositoryName: "source-kit", repositoryUrl: `https://github.com/${repo}`, branch, path, webUrl: `https://github.com/${repo}/blob/docs%2Fcurrent/skills/Brand%20caf%C3%A9/SKILL.md` }
  const readAs = async (call: typeof owner) => {
    const result = await call("GET", detail)
    assert.equal(result.status, 200, summary(result))
    return field(result.body, "item", "currentSource")
  }
  const assertOwnerSource = async () => assert.deepEqual(await readAs(owner), expected)
  await assertOwnerSource()
  try {
    process.env.GITHUB_CONNECTOR_API_BASE = "https://github.enterprise.example.test/api/v3"
    assert.equal(await readAs(owner), undefined, "the same repository name on another GitHub host is not a public GitHub source")
    process.env.GITHUB_CONNECTOR_API_BASE = "https://api.github.com/"
    await assertOwnerSource()
  } finally {
    process.env.GITHUB_CONNECTOR_API_BASE = ""
  }
  const connectorGrant = { id: grantId, organizationId: orgId, connectorInstanceId: instanceId, orgMembershipId: viewerId, role: "viewer" as const, createdByOrgMembershipId: ownerId }
  await db.insert(ConnectorInstanceAccessGrantTable).values(connectorGrant)
  assert.ok((await member("GET", detail)).status >= 400, "connector viewer alone cannot read the skill")
  await db.delete(ConnectorInstanceAccessGrantTable).where(eq(ConnectorInstanceAccessGrantTable.id, grantId))
  const shared = await owner("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: viewerId, role: "viewer" })
  assert.equal(shared.status, 201, summary(shared))
  const skillOnly = await member("GET", detail)
  assert.equal(skillOnly.status, 200, summary(skillOnly))
  assert.equal(field(skillOnly.body, "item", "currentSource"), undefined)
  assert.equal(field(skillOnly.body, "item", "currentRelativePath"), path, "preserve the pre-existing response field")
  assert.equal(skillOnly.text.includes(repo), false)
  await db.insert(ConnectorInstanceAccessGrantTable).values(connectorGrant)
  assert.deepEqual(await readAs(member), expected)
  await db.update(ConnectorInstanceAccessGrantTable).set({ removedAt: new Date() }).where(eq(ConnectorInstanceAccessGrantTable.id, grantId))
  assert.equal(await readAs(member), undefined, "a removed viewer grant does not disclose the source")

  const teamId = normalizeDenTypeId("team", await den.createTeam(ownerSession, orgId, "Connector viewers", [viewerId]))
  const teamGrant = { ...connectorGrant, id: createDenTypeId("connectorInstanceAccessGrant"), orgMembershipId: null, teamId }
  await db.insert(ConnectorInstanceAccessGrantTable).values(teamGrant)
  assert.deepEqual(await readAs(member), expected, "a team viewer grant authorizes the source")
  await db.update(ConnectorInstanceAccessGrantTable).set({ removedAt: new Date() }).where(eq(ConnectorInstanceAccessGrantTable.id, teamGrant.id))
  assert.equal(await readAs(member), undefined)

  const orgGrant = { ...connectorGrant, id: createDenTypeId("connectorInstanceAccessGrant"), orgMembershipId: null, orgWide: true }
  await db.insert(ConnectorInstanceAccessGrantTable).values(orgGrant)
  assert.deepEqual(await readAs(member), expected, "an organization-wide viewer grant authorizes the source")
  await db.update(ConnectorInstanceAccessGrantTable).set({ removedAt: new Date() }).where(eq(ConnectorInstanceAccessGrantTable.id, orgGrant.id))
  assert.equal(await readAs(member), undefined)

  await db.update(ConnectorInstanceTable).set({ status: "disabled" }).where(eq(ConnectorInstanceTable.id, instanceId))
  assert.equal(await readAs(owner), undefined)
  await db.update(ConnectorInstanceTable).set({ status: "active" }).where(eq(ConnectorInstanceTable.id, instanceId))
  await assertOwnerSource()
  await db.update(ConnectorAccountTable).set({ status: "disconnected" }).where(eq(ConnectorAccountTable.id, accountId))
  assert.equal(await readAs(owner), undefined)
  await db.update(ConnectorAccountTable).set({ status: "active", remoteId: String(installationId + 1) }).where(eq(ConnectorAccountTable.id, accountId))
  assert.equal(await readAs(owner), undefined, "an active but unapproved installation does not disclose the source")
  await db.update(ConnectorAccountTable).set({ remoteId: String(installationId) }).where(eq(ConnectorAccountTable.id, accountId))
  await assertOwnerSource()
  await db.update(ConnectorTargetTable).set({ targetConfigJson: { ...originalConfig, status: "disabled" } }).where(eq(ConnectorTargetTable.id, targetId))
  assert.equal(await readAs(owner), undefined)
  await db.update(ConnectorTargetTable).set({ targetConfigJson: originalConfig }).where(eq(ConnectorTargetTable.id, targetId))

  await db.delete(ConnectorSourceBindingTable).where(eq(ConnectorSourceBindingTable.id, bindingId))
  assert.equal(await readAs(owner), undefined)
  await db.insert(ConnectorSourceBindingTable).values(binding)
  await assertOwnerSource()
  await db.delete(ConnectorTargetTable).where(eq(ConnectorTargetTable.id, targetId))
  assert.equal(await readAs(owner), undefined, "a dangling binding is not an address")
  const renamed = "example-org/renamed-kit"
  await db.insert(ConnectorTargetTable).values({ id: targetId, organizationId: orgId, connectorInstanceId: instanceId, connectorType: "github", remoteId: renamed, targetKind: "repository_branch", externalTargetRef: branch, targetConfigJson: { ...originalConfig, repositoryFullName: renamed } })
  assert.deepEqual(await readAs(owner), { ...expected, repositoryName: "renamed-kit", repositoryUrl: `https://github.com/${renamed}`, webUrl: `https://github.com/${renamed}/blob/docs%2Fcurrent/skills/Brand%20caf%C3%A9/SKILL.md` })
  await db.update(ConnectorSourceBindingTable).set({ externalLocator: "../SKILL.md" }).where(eq(ConnectorSourceBindingTable.id, bindingId))
  const branchRoot = await readAs(owner)
  assert.equal(field(branchRoot, "path"), undefined)
  assert.equal(field(branchRoot, "webUrl"), `https://github.com/${renamed}/tree/docs%2Fcurrent`)
})
