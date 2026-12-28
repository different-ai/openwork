import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, field, list, summary, text } from "./harness.js"

const realFetch = globalThis.fetch
let testsForwarded = 0
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url.endsWith("/api/v1/provider-tests")) {
    testsForwarded += 1
    return Response.json({ ok: true, model: "anthropic.claude-fixture", status: 200, code: null, message: null })
  }
  if (url !== "https://models.openworklabs.com/api.json") return realFetch(input, init)
  return Response.json({ "amazon-bedrock": { id: "amazon-bedrock", name: "Fixture Bedrock", npm: "@ai-sdk/amazon-bedrock", env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
    models: { "anthropic.claude-fixture": { id: "anthropic.claude-fixture", name: "Fixture model", limit: { context: 100000, output: 1000 } } } } })
}
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
after(async () => { globalThis.fetch = realFetch; await den.close() })

const path = "/v1/inference-providers"
let roles = 0
const nextRole = () => `arn:aws:iam::123456789012:role/Inference${++roles}`

async function workspace(name: string, enabled = true) {
  const { db } = await import("../../src/db.js")
  const org = await den.createOrg(await den.signUp(`${name} owner`), `${name} workspace`)
  const id = normalizeDenTypeId("organization", org.orgId)
  if (enabled) assert.equal((await den.setFeature(org.orgId, "gatewayCloudFederation", true)).status, 200)
  const owner = den.as(org.owner, org.orgId)
  const issue = async () => {
    const issued = await owner("POST", `${path}/aws-external-id`)
    assert.equal(issued.status, 201, summary(issued))
    return text(field(issued.body, "externalId"), "external id")
  }
  const body = (roleArn: string, externalId: string) => ({
    name: `${name} Bedrock`, providerId: "amazon-bedrock", modelIds: [], settings: { region: "us-east-1" },
    credential: { kind: "aws_assume_role", secret: JSON.stringify({ roleArn, externalId }) },
  })
  const save = (roleArn: string, externalId: string) => owner("POST", path, body(roleArn, externalId))
  const probe = (roleArn: string, externalId: string) => {
    const { providerId, settings, credential } = body(roleArn, externalId)
    return owner("POST", `${path}/test-connection`, { providerId, settings, credential, model: "anthropic.claude-fixture" })
  }
  return { db, org, id, owner, issue, save, probe }
}
function refused(result: Awaited<ReturnType<Awaited<ReturnType<typeof workspace>>["save"]>>, status: number, code: string) {
  assert.equal(result.status, status, summary(result))
  assert.equal(field(result.body, "error"), code)
}

test("only an external ID that Den issued to this organization can be tested or saved", async () => {
  const [a, b] = [await workspace("Issued A"), await workspace("Issued B")]
  const role = nextRole()
  const issued = await a.issue()
  assert.match(issued, /^owx_[a-z0-9]{32}$/)
  assert.notEqual(await a.issue(), issued)
  const altered = `${issued.slice(0, -1)}${issued.endsWith("a") ? "b" : "a"}`
  for (const externalId of [`owx_${"a".repeat(32)}`, altered, await b.issue()]) {
    refused(await a.save(role, externalId), 400, "external_id_not_issued")
    refused(await a.probe(role, externalId), 400, "external_id_not_issued")
  }
  assert.equal(testsForwarded, 0)
  const tested = await a.probe(role, issued)
  assert.equal(tested.status, 200, summary(tested))
  assert.equal(testsForwarded, 1)
  const saved = await a.save(role, issued)
  assert.equal(saved.status, 201, summary(saved))
  assert.equal(list(field(saved.body, "inferenceProvider", "credentials"))[0]?.externalId, issued)
})

test("issuing an external ID needs the preview and permission to manage providers", async () => {
  const off = await workspace("Preview off", false)
  refused(await off.owner("POST", `${path}/aws-external-id`), 403, "federation_disabled")
  const on = await workspace("Member")
  const member = await den.newMember(on.org.owner, on.org.orgId, "Plain member")
  assert.equal((await den.as(member, on.org.orgId)("POST", `${path}/aws-external-id`)).status, 403)
})

test("one organization owns a role until it stops using it, and can use it more than once", async () => {
  const [a, b] = [await workspace("Role A"), await workspace("Role B")]
  const role = nextRole()
  const first = await a.save(role, await a.issue())
  assert.equal(first.status, 201, summary(first))
  const second = await a.save(role, await a.issue())
  assert.equal(second.status, 201, summary(second))
  const other = await a.save(nextRole(), await a.issue())
  assert.equal(other.status, 201, summary(other))
  for (const spelling of [role, role.replace("Inference", "INFERENCE")]) {
    refused(await b.save(spelling, await b.issue()), 409, "aws_role_in_use")
    refused(await b.probe(spelling, await b.issue()), 409, "aws_role_in_use")
  }
  const remove = (created: typeof first) => a.owner("DELETE", `${path}/${text(field(created.body, "inferenceProvider", "id"), "provider id")}`)
  const removed = await remove(first)
  assert.ok(removed.status < 300, summary(removed))
  refused(await b.save(role, await b.issue()), 409, "aws_role_in_use")
  assert.ok((await remove(second)).status < 300)
  const released = await b.save(role, await b.issue())
  assert.equal(released.status, 201, summary(released))
})

test("a role saved before this rule keeps its external ID and still blocks other organizations", async () => {
  const [a, b] = [await workspace("Earlier A"), await workspace("Earlier B")]
  const role = nextRole()
  const created = await a.save(role, await a.issue())
  assert.equal(created.status, 201, summary(created))
  const externalId = `owx_${"z".repeat(32)}`
  await a.db.update(GatewayProviderCredentialTable).set({ aws_role_key: null, secret: JSON.stringify({ roleArn: role, externalId }) })
    .where(eq(GatewayProviderCredentialTable.organization_id, a.id))
  refused(await b.save(role, await b.issue()), 409, "aws_role_in_use")
  refused(await b.save(nextRole(), externalId), 400, "external_id_not_issued")
  const provider = field(created.body, "inferenceProvider")
  const setPath = `${path}/${text(field(provider, "id"), "provider id")}/credential-sets/${text(list(field(provider, "credentialSets"))[0]?.id, "set id")}`
  const moved = await a.owner("PATCH", setPath, { credential: { kind: "aws_assume_role", secret: JSON.stringify({ roleArn: nextRole(), externalId }) } })
  assert.equal(moved.status, 200, summary(moved))
  const freed = await b.save(role, await b.issue())
  assert.equal(freed.status, 201, summary(freed))
})

test("an operator can approve one organization to share a role, and no one else", async () => {
  const { env } = await import("../../src/env.js")
  const [a, b, c] = [await workspace("Share A"), await workspace("Share B"), await workspace("Share C")]
  const role = nextRole()
  assert.equal((await a.save(role, await a.issue())).status, 201)
  const before = env.gatewaySharedAwsRoles
  env.gatewaySharedAwsRoles = `${b.id}=${role}; ${c.id}=${nextRole()}`
  try {
    const shared = await b.save(role, await b.issue())
    assert.equal(shared.status, 201, summary(shared))
    refused(await b.save(role, await a.issue()), 400, "external_id_not_issued")
    refused(await c.save(role, await c.issue()), 409, "aws_role_in_use")
  } finally { env.gatewaySharedAwsRoles = before }
})

test("two organizations saving the same new role at once cannot both succeed", async () => {
  const [a, b] = [await workspace("Race A"), await workspace("Race B")]
  for (let round = 0; round < 5; round += 1) {
    const role = nextRole()
    const [idA, idB] = [await a.issue(), await b.issue()]
    const results = await Promise.all([a.save(role, idA), b.save(role, idB)])
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409], results.map(summary).join("\n"))
  }
})
