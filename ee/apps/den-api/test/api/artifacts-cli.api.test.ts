import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectTable, PluginTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted", DEN_APP_MCP_SERVERS_ENABLED: "true", DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { db } = await import("../../src/db.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-artifacts@acme.test"), "Artifacts CLI fixture")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const priya = await den.newMember(dana, orgId, "Priya Nair")
const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)
const asPriya = den.as(priya, orgId)

const northstar = await den.createOrg(await den.signUp("Noor Haddad", "noor-artifacts@northstar.test"), "Northstar artifacts fixture")
const asNoor = den.as(northstar.owner, northstar.orgId)

const feature = "artifactsCli"
const off = "Deploying artifacts from the command line is not turned on for this organization."
const apps = "/v1/mcp-apps"
const REACT = "export default function Artifact() { return <main>Open requests</main> }"
const tracker = { title: "Request tracker", description: "Open requests by team.", textFallback: "Open requests by team.", reactSource: REACT }

type Call = Awaited<ReturnType<typeof asDana>>

function refusal(call: Call) {
  return [call.status, field(call.body, "error")]
}

async function stored(organization: string) {
  const id = normalizeDenTypeId("organization", organization)
  const [plugins, artifacts] = await Promise.all([
    db.$primary.select({ name: PluginTable.name }).from(PluginTable).where(eq(PluginTable.organizationId, id)),
    db.$primary.select({ title: ConfigObjectTable.title }).from(ConfigObjectTable).where(and(eq(ConfigObjectTable.organizationId, id), eq(ConfigObjectTable.objectType, "app"))),
  ])
  return { plugins: plugins.map((row) => row.name).sort(), artifacts: artifacts.map((row) => row.title).sort() }
}

async function listed(as: typeof asDana) {
  const answer = await as("GET", apps)
  assert.equal(answer.status, 200, summary(answer))
  return list(field(answer.body, "apps")).map((app) => String(app.title)).sort()
}

let appId = ""
let pluginId = ""
let revisionId = ""

test("with the feature off the routes do not exist and nothing is stored", async () => {
  const before = await stored(orgId)
  const calls = [
    await asDana("POST", apps, tracker),
    await asDana("PUT", `${apps}/cob_01jz0000000000000000000000`, { ...tracker, expectedRevisionId: "cov_01jz0000000000000000000000" }),
  ]
  for (const call of calls) {
    assert.deepEqual([call.status, field(call.body, "error"), field(call.body, "feature"), field(call.body, "message")], [404, "feature_disabled", feature, off], summary(call))
  }
  assert.deepEqual(await stored(orgId), before)
  assert.deepEqual(await listed(asDana), [])
})

test("deploying publishes a tool-free artifact in a new private Plugin, and refuses anything else", async () => {
  assert.equal((await den.setFeature(orgId, feature, true)).status, 200)
  assert.equal((await den.setFeature(northstar.orgId, feature, true)).status, 200)

  for (const extra of [{ tools: [] }, { storage: { collections: [] } }, { public: true }, { pluginId: "plg_01jz0000000000000000000000" }]) {
    const refused = await asDana("POST", apps, { ...tracker, ...extra })
    assert.equal(refused.status, 400, summary(refused))
  }
  const broken = await asDana("POST", apps, { ...tracker, reactSource: "export default function Artifact() { return <main> }" })
  assert.deepEqual(refusal(broken), [422, "mcp_app_compile_failed"], summary(broken))
  assert.deepEqual((await stored(orgId)).artifacts, [])

  const created = await asDana("POST", apps, tracker)
  assert.equal(created.status, 200, summary(created))
  appId = text(field(created.body, "appId"), "artifact id")
  pluginId = text(field(created.body, "pluginId"), "Plugin id")
  revisionId = text(field(created.body, "revisionId"), "revision id")
  assert.deepEqual([field(created.body, "title"), field(created.body, "tools")], ["Request tracker", []])
  assert.deepEqual(await stored(orgId), { plugins: ["Request tracker"], artifacts: ["Request tracker"] })
  assert.deepEqual(await listed(asDana), ["Request tracker"])

  const again = await asDana("POST", apps, tracker)
  assert.deepEqual(refusal(again), [409, "duplicate_plugin"], summary(again))
  assert.deepEqual((await stored(orgId)).artifacts, ["Request tracker"])
})

test("a member the Plugin is not shared with, and another organization, cannot see or replace it", async () => {
  const replacement = { ...tracker, reactSource: `${REACT}\n`, expectedRevisionId: revisionId }
  assert.deepEqual(await listed(asSam), [])
  assert.deepEqual(await listed(asNoor), [])
  for (const as of [asSam, asPriya, asNoor]) {
    const refused = await as("PUT", `${apps}/${appId}`, replacement)
    assert.ok(refused.status === 403 || refused.status === 404, summary(refused))
  }
  assert.deepEqual(await stored(northstar.orgId), { plugins: [], artifacts: [] })

  const shared = await asDana("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: sam.memberId, role: "viewer" })
  assert.equal(shared.status, 201, summary(shared))
  assert.deepEqual(await listed(asSam), ["Request tracker"])
  assert.deepEqual(await listed(asPriya), [])
  const viewer = await asSam("PUT", `${apps}/${appId}`, replacement)
  assert.equal(viewer.status, 403, summary(viewer))

  const current = await asDana("GET", apps)
  assert.match(text(list(field(current.body, "apps"))[0]?.resourceUri, "resource uri"), new RegExp(`/revisions/${revisionId}/`))
})

test("replacing needs the revision last seen, and sharing the Plugin lets a member open the artifact but not replace it", async () => {
  const stale = await asDana("PUT", `${apps}/${appId}`, { ...tracker, expectedRevisionId: "cov_01jz0000000000000000000000" })
  assert.deepEqual(refusal(stale), [409, "mcp_app_revision_conflict"], summary(stale))

  const replaced = await asDana("PUT", `${apps}/${appId}`, { ...tracker, title: "Request tracker v2", reactSource: `${REACT}\n`, expectedRevisionId: revisionId })
  assert.equal(replaced.status, 200, summary(replaced))
  assert.equal(field(replaced.body, "appId"), appId)
  assert.notEqual(field(replaced.body, "revisionId"), revisionId)
  assert.deepEqual(await listed(asDana), ["Request tracker v2"])

  const editor = await asDana("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: sam.memberId, role: "editor" })
  assert.equal(editor.status, 201, summary(editor))
  const bySam = await asSam("PUT", `${apps}/${appId}`, { ...tracker, expectedRevisionId: text(field(replaced.body, "revisionId"), "revision id") })
  assert.deepEqual(refusal(bySam), [403, "forbidden"], summary(bySam))
  assert.deepEqual(await listed(asSam), ["Request tracker v2"])
})
