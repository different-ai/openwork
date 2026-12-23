import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { OPENAI_CYBER_PROGRAM } from "@openwork/types/den/gateway"
import { main } from "../../../../../packages/cli/src/main.ts"
import { processIo } from "../../../../../packages/cli/src/io.ts"
import { bootDen, field, list, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const astra = "gpt-6.3-astra"
const astraModel = { id: astra, name: "Fixture Astra", reasoning: true, reasoning_options: [{ type: "effort", values: ["high", "max"] }] }
const catalog: Record<string, Record<string, unknown>> = { [astra]: astraModel }
const restore = stubPublicModelCatalog(catalog)
delete process.env.DEN_FEATURE_GATEWAY_MODEL_PROFILES
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "self_hosted" } })
const dir = await mkdtemp(join(tmpdir(), "model-profiles-"))
after(async () => { restore(); await den.close(); await rm(dir, { recursive: true, force: true }) })
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const owner = await den.signUp("Profiles Owner")

async function cli(orgId: string, expected: number, ...args: string[]) {
  const lines: string[] = []
  const code = await main(args, {
    ...processIo(), homeDir: dir, interactive: false,
    env: { OPENWORK_API_TOKEN: owner.token, OPENWORK_ORG_ID: orgId, OPENWORK_API_URL: "http://127.0.0.1:8790" },
    fetch: async (url, init) => den.app.request(new Request(url, init)),
    out: (line) => lines.push(line), err: (line) => lines.push(line),
  })
  assert.equal(code, expected, lines.join("\n"))
  return JSON.parse(lines.at(-1) ?? "null")
}

async function apply(orgId: string, blob: unknown) {
  const api = den.as(owner, orgId)
  const root = "/v1/config-blobs/change-requests"
  const submitted = await api("POST", root, { blob, mode: "merge" })
  assert.ok(submitted.status < 300, summary(submitted))
  const path = `${root}/${text(field(submitted.body, "changeRequest", "id"), "request")}`
  await runConfigBlobWorkerOnce()
  const plan = await api("GET", `${path}/plan`)
  const items = list(field(plan.body, "plan", "areas")).flatMap((area) => list(area.items))
  const inputs = items.flatMap((item) => list(item.secrets)).filter((secret) => secret.decision === null)
    .map((secret) => ({ path: secret.path, decision: "value", value: "fixture-destination-only" }))
  const ready = inputs.length ? await api("PUT", `${path}/inputs`, { inputs }) : plan
  const queued = await api("POST", `${path}/apply`, { planHash: field(ready.body, "plan", "planHash") })
  assert.ok(queued.status < 300, `${summary(queued)} ${JSON.stringify(items.map((item) => item.reasons))}`)
  await runConfigBlobWorkerOnce()
  const result = await api("GET", path)
  assert.equal(field(result.body, "changeRequest", "status"), "applied", JSON.stringify(field(result.body, "changeRequest", "errors")))
}

test("CLI profiles export, diff and import with independent grants, options and remapped ids", async () => {
  const source = await den.createOrg(owner, "Profile source")
  const dest = await den.createOrg(owner, "Profile destination")
  assert.equal((await den.setFeature(source.orgId, "gatewayModelProfiles", true)).status, 200)
  assert.equal((await den.setFeature(dest.orgId, "gatewayModelProfiles", true)).status, 200)
  const model = "gpt-6-luna"
  const base = await grantGatewayModels(den, source.owner, source.orgId, [source.owner])
  const api = den.as(owner, source.orgId)
  const inventory = async () => list(field((await api("GET", "/v1/inference-providers?scope=usable")).body, "inferenceProviders"))[0]
  const provider = await inventory()
  const path = `/v1/inference-providers/${provider.id}`
  const name = "Luna Fast"
  const file = join(dir, "profile.json")
  const options = { service_tier: "priority", max_output_tokens: 500, reasoning: { effort: "high" } }
  await writeFile(file, JSON.stringify({ name, model, provider: provider.name, options }))
  const create = ["models", "profiles", "create", "--file", file]
  assert.equal((await cli(source.orgId, 0, ...create, "--dry-run")).dryRun, true)
  assert.equal((await cli(source.orgId, 0, "models", "profiles", "list")).profiles.length, 0)
  const created = await cli(source.orgId, 0, ...create)
  assert.equal((await cli(source.orgId, 0, ...create)).changed, false)
  assert.deepEqual(list((await inventory()).models).map((row) => row.id), [base[model]])
  const grant = await cli(source.orgId, 0, "models", "allow", "--model-profile", name, "--members", owner.email)
  assert.equal(grant.modelGroupId, created.id)
  const usable = list((await inventory()).models)
  assert.equal(usable.length, 2)
  assert.ok(usable.some((row) => row.id === base[model] && row.name === "Fixture Luna"))
  assert.ok(usable.some((row) => row.id !== base[model] && row.name === name && row.upstreamModelId === model && row.modelProfile === true))
  assert.equal(field(usable.find((row) => row.modelProfile), "config", "limit", "output"), 500)
  assert.equal(field(usable.find((row) => !row.modelProfile), "config", "limit", "output"), 1000)
  assert.equal((await api("PATCH", path, { modelIds: [astra] })).status, 409)
  const group = `${path}/model-groups/${created.id}`
  assert.equal((await api("PATCH", group, { allModels: true })).status, 400)
  assert.equal((await api("PATCH", group, { profile: { model, options: { headers: {} } } })).status, 400)
  assert.equal((await api("PATCH", group, { profile: { model, options: { max_output_tokens: 1001 } } })).status, 400)
  assert.equal((await api("POST", `${path}/access-grants`, {
    modelGroupId: created.id, credentialSetId: grant.credentialSetId, audience: { type: "organization" },
  })).status, 409)
  const exported = join(dir, "config.json")
  await cli(source.orgId, 0, "config", "pull", "--areas", "ai-gateway.providers", "--out", exported)
  const raw = await readFile(exported, "utf8")
  assert.ok(!raw.includes("fixture-openai-private-key"))
  const blob = JSON.parse(raw)
  const spec = blob.areas["ai-gateway"].providers.items[0].spec
  assert.deepEqual(spec.modelGroups.map((entry: { name: string }) => entry.name).sort(), ["All Allowed Models", "Assigned models"])
  assert.deepEqual(spec.modelProfiles, [{ id: created.id, name, model, status: "active", options }])
  assert.equal(spec.access.find((entry: { modelProfile?: string }) => entry.modelProfile === created.id)?.audience, "member")
  await cli(source.orgId, 0, "config", "diff", exported)
  await apply(dest.orgId, blob)
  const [copy] = (await cli(dest.orgId, 0, "models", "profiles", "list")).profiles
  assert.notEqual(copy.id, created.id)
  assert.deepEqual(copy.options, options)
  const { grants } = await cli(dest.orgId, 0, "models", "list")
  assert.equal(grants.length, 2)
  assert.ok(grants.every((entry: { audience: { memberId: string } }) => entry.audience.memberId === dest.owner.memberId))
  assert.equal(grants.filter((entry: { modelProfile?: string }) => entry.modelProfile === name).length, 1)
  await cli(dest.orgId, 0, "config", "diff", exported)
  spec.modelProfiles[0].options.max_output_tokens = 250
  for (const set of spec.credentialSets) if (set.credential?.set) set.credential.keep = true
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 2, "config", "diff", exported)
  await apply(dest.orgId, blob)
  const [updated] = (await cli(dest.orgId, 0, "models", "profiles", "list")).profiles
  assert.equal(updated.id, copy.id)
  assert.equal(updated.options.max_output_tokens, 250)
  assert.deepEqual((await cli(dest.orgId, 0, "models", "list")).grants, grants)
  await cli(dest.orgId, 0, "config", "diff", exported)
  const profileGrant = spec.access.find((entry: { modelProfile?: string }) => entry.modelProfile)
  const credentialSet = profileGrant.credentialSet
  profileGrant.credentialSet = "missing"
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 1, "config", "diff", exported)
  profileGrant.credentialSet = credentialSet
  profileGrant.modelGroup = spec.modelGroups[0].id
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 1, "config", "diff", exported)
  delete profileGrant.modelGroup
  spec.modelProfiles[0].options.reasoning.extra = "invalid"
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 1, "config", "diff", exported)
  spec.access = spec.access.filter((entry: { modelProfile?: string }) => !entry.modelProfile)
  delete spec.modelProfiles
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 1, "config", "diff", exported)
  spec.modelProfiles = []
  await apply(dest.orgId, blob)
  assert.equal((await cli(dest.orgId, 0, "models", "profiles", "list")).profiles.length, 0)
  assert.equal((await cli(dest.orgId, 0, "models", "list")).grants.length, 1)
  await writeFile(exported, JSON.stringify(blob))
  await cli(dest.orgId, 0, "config", "diff", exported)
})

test("a restricted profile requires a supported model and a separate direct grant; revocation preserves the base", async () => {
  const { orgId, owner: admin } = await den.createOrg(owner, "Programs")
  const api = den.as(admin, orgId)
  const aliases = await grantGatewayModels(den, admin, orgId, [admin], [astra])
  const inventory = async () => list(field((await api("GET", "/v1/inference-providers?scope=usable")).body, "inferenceProviders"))[0]
  const provider = await inventory()
  const path = `/v1/inference-providers/${provider.id}`
  const file = join(dir, "program.json")
  const name = "Astra scoped"
  const definition = { name, model: astra, provider: provider.name, options: { access_programs: { cyber: OPENAI_CYBER_PROGRAM.id } } }
  await writeFile(file, JSON.stringify(definition))
  const create = ["models", "profiles", "create", "--file", file]
  await cli(orgId, 1, ...create)
  assert.equal((await den.setFeature(orgId, "gatewayModelProfiles", true)).status, 200)
  const { id } = await cli(orgId, 0, ...create)
  const update = ["models", "profiles", "update", "--file", file]
  await writeFile(file, JSON.stringify({ ...definition, options: { ...definition.options, reasoning: { effort: "minimal" } } }))
  await cli(orgId, 1, ...update)
  await writeFile(file, JSON.stringify({ ...definition, options: { ...definition.options, reasoning: { effort: "high" } } }))
  assert.equal((await cli(orgId, 0, ...update)).id, id)
  assert.equal((await api("PATCH", `${path}/model-groups/${id}`, { profile: { model: astra, options: { service_tier: "priority" } } })).status, 409)
  const allow = ["models", "allow", "--model-profile", id]
  await cli(orgId, 1, ...allow, "--everyone")
  const grant = await cli(orgId, 0, ...allow, "--members", admin.email)
  const grantPath = `${path}/access-grants/${grant.grants[0].id}`
  const grants = list(field((await api("GET", `${path}/access-grants`)).body, "accessGrants"))
  assert.equal(grants.find((entry) => entry.modelGroupId === id)?.profile, true)
  assert.equal((await api("PATCH", grantPath, { audience: { type: "organization" } })).status, 400)
  const updated = await api("PATCH", grantPath, { credentialSetId: grant.credentialSetId })
  assert.equal(updated.status, 200, summary(updated))
  assert.equal(field(updated.body, "accessGrant", "profile"), true)
  assert.equal((await api("POST", `${path}/access-grants`, {
    modelGroupId: id, credentialSetId: grant.credentialSetId, audience: { type: "organization" }, profile: true,
  })).status, 400)
  const entries = list((await inventory()).models)
  assert.equal(entries.length, 2)
  assert.equal(field(entries.find((row) => row.modelProfile), "config", "reasoning_options"), undefined)
  assert.ok(Array.isArray(field(entries.find((row) => !row.modelProfile), "config", "reasoning_options")))
  const remove = ["models", "profiles", "delete", id, "--force"]
  await cli(orgId, 1, ...remove)
  assert.equal((await den.setFeature(orgId, "gatewayModelProfiles", false)).status, 200)
  assert.deepEqual(list((await inventory()).models).map((row) => row.id), [aliases[astra]])
  await cli(orgId, 0, "models", "revoke", grant.grants[0].id, "--force")
  await cli(orgId, 0, ...remove)
  assert.equal((await cli(orgId, 0, "models", "profiles", "list")).profiles.length, 0)
  assert.deepEqual(list((await inventory()).models).map((row) => row.id), [aliases[astra]])
})

test("catalog removal suspends a profile and exact restoration does not create ordinary access", async () => {
  const { orgId, owner: admin } = await den.createOrg(owner, "Catalog restore")
  assert.equal((await den.setFeature(orgId, "gatewayModelProfiles", true)).status, 200)
  const api = den.as(admin, orgId)
  const member = await den.newMember(admin, orgId, "Profile Member")
  await grantGatewayModels(den, admin, orgId, [admin], [astra])
  const inventory = async () => list(field((await den.as(member, orgId)("GET", "/v1/inference-providers?scope=usable")).body, "inferenceProviders")).flatMap((row) => list(row.models))
  const [provider] = (await cli(orgId, 0, "models", "list")).providers
  const path = `/v1/inference-providers/${provider.id}`
  const file = join(dir, "catalog.json")
  await writeFile(file, JSON.stringify({ name: "Scoped Fast", model: astra, provider: provider.name, options: { service_tier: "priority" } }))
  const { id } = await cli(orgId, 0, "models", "profiles", "create", "--file", file)
  assert.deepEqual(await inventory(), [])
  const grant = await cli(orgId, 0, "models", "allow", "--model-profile", id, "--members", member.email)
  const [before] = await inventory()
  assert.equal(before.modelProfile, true)
  const routerOptions = async () => {
    const result = await api("GET", "/v1/org/auto-router/options")
    assert.equal(result.status, 200, summary(result))
    return list(field(result.body, "options"))
  }
  assert.deepEqual(field((await routerOptions()).find((row) => row.modelId === astra), "access", "memberIds"), [admin.memberId])
  try {
    delete catalog[astra]
    assert.equal((await api("GET", `${path}/models`)).status, 200)
    assert.deepEqual(await inventory(), [])
    assert.equal((await api("POST", `${path}/access-grants`, {
      modelGroupId: id, profile: true, credentialSetId: grant.credentialSetId, audience: { type: "organization" },
    })).status, 409)
    catalog[astra] = { ...astraModel, status: "deprecated" }
    assert.equal((await api("GET", `${path}/models`)).status, 200)
    assert.deepEqual(await inventory(), [])
  } finally {
    catalog[astra] = astraModel
  }
  assert.equal((await api("GET", `${path}/models`)).status, 200)
  const restored = await inventory()
  assert.equal(restored.length, 1)
  assert.notEqual(restored[0].id, before.id)
  assert.equal(restored[0].modelGroupId, id)
  assert.equal(restored[0].modelProfile, true)
  assert.equal(restored[0].upstreamModelId, astra)
  assert.deepEqual(await routerOptions(), [])
  const defaults = await api("GET", "/v1/org/default-model/options")
  assert.equal(defaults.status, 200, summary(defaults))
  assert.equal(list(field(defaults.body, "options")).some((row) => row.providerId === provider.id), false)
})
