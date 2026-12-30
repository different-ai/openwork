/**
 * A GitHub repository's discovery results are saved on its connector target, so
 * the row can be far larger than the memory MySQL sorts with.
 */
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { ConnectorAccountTable, ConnectorInstanceTable, ConnectorMappingTable, ConnectorTargetTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")

const { orgId, owner } = await den.createOrg(await den.signUp("Marketplace Owner"), "Large repository org")
const api = den.as(owner, orgId)
const organizationId = normalizeDenTypeId("organization", orgId)
const createdByOrgMembershipId = normalizeDenTypeId("member", owner.memberId)
const connectorAccountId = createDenTypeId("connectorAccount")
const connectorInstanceId = createDenTypeId("connectorInstance")
const githubDiscoveryCache = { warnings: Array.from({ length: 20_000 }, (_, index) => `skills/skill-${index}/SKILL.md has no description.`) }
const targets = ["first", "second", "third"].map((branch, index) => ({
  id: createDenTypeId("connectorTarget"),
  organizationId,
  connectorInstanceId,
  connectorType: "github" as const,
  remoteId: `acme/${branch}`,
  targetKind: "repository_branch" as const,
  externalTargetRef: branch,
  targetConfigJson: { repositoryFullName: `acme/${branch}`, branch, ref: `refs/heads/${branch}`, githubDiscoveryCache },
  createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
  updatedAt: new Date(Date.UTC(2026, 1, 1 + index)),
}))

const marketplace = await api("POST", "/v1/marketplaces", { name: "Large repository" })
assert.equal(marketplace.status, 201, summary(marketplace))
const marketplaceId = text(field(marketplace.body, "item", "id"), "marketplace")
const plugin = await api("POST", "/v1/plugins", { name: "Imported plugin" })
assert.equal(plugin.status, 201, summary(plugin))
const pluginId = text(field(plugin.body, "item", "id"), "plugin")
const attached = await api("POST", `/v1/marketplaces/${marketplaceId}/plugins`, { pluginId })
assert.equal(attached.status, 201, summary(attached))

await db.insert(ConnectorAccountTable).values({
  id: connectorAccountId, organizationId, connectorType: "github", remoteId: "4242", externalAccountRef: "acme",
  displayName: "acme", createdByOrgMembershipId,
})
await db.insert(ConnectorInstanceTable).values({
  id: connectorInstanceId, organizationId, connectorAccountId, connectorType: "github", remoteId: "acme/first",
  name: "acme/first", createdByOrgMembershipId,
})
for (const target of targets.toReversed()) await db.insert(ConnectorTargetTable).values(target)
await db.insert(ConnectorMappingTable).values({
  id: createDenTypeId("connectorMapping"), organizationId, connectorInstanceId, connectorTargetId: targets[0].id,
  connectorType: "github", mappingKind: "path", selector: "skills/**", objectType: "skill",
  pluginId: normalizeDenTypeId("plugin", pluginId),
})

test("a marketplace opens and names its source when the repository's saved discovery is large", async () => {
  const resolved = await api("GET", `/v1/marketplaces/${marketplaceId}/resolved`)
  assert.equal(resolved.status, 200, summary(resolved))
  assert.deepEqual(field(resolved.body, "item", "source"), {
    connectorAccountId, connectorInstanceId, accountLogin: "acme", repositoryFullName: "acme/first", branch: "first",
  })
})

test("a connector lists its targets newest first when their saved discovery is large", async () => {
  const listed = await api("GET", `/v1/connector-instances/${connectorInstanceId}/targets`)
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual(list(field(listed.body, "items")).map((item) => item.remoteId), ["acme/third", "acme/second", "acme/first"])
})

test("syncing a connector with large saved discovery still reaches the installation check", async () => {
  const synced = await api("POST", `/v1/connector-instances/${connectorInstanceId}/sync-now`)
  assert.equal(synced.status, 403, summary(synced))
  assert.match(synced.text, /not approved for this organization/)
})
