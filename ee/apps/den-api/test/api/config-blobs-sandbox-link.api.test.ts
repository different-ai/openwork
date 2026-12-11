import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  CONFIG_BLOB_FORMAT,
  CONFIG_BLOB_FORMAT_VERSION,
  configBlobSchema,
  flattenConfigAreas,
  nestConfigAreas,
  type ConfigBlob,
  type ConfigBlobItem,
  type ConfigPlan,
  type ConfigSecretInput,
} from "@openwork/types/den/config-blobs"
import { SANDBOX_USES, sandboxLinkViewSchema } from "@openwork/types/den/sandbox-link"
import { bootDen, field, isRecord, list, text, type Call } from "./harness.js"

const area = "settings.sandbox-link"
const name = "Where sandboxes run"
const adminPath = "/v1/org/sandbox-link"
const requests = "/v1/config-blobs/change-requests"
const keyName = "OPENWORK_IMPORT_SANDBOX_KEY"
const missingKeyName = "OPENWORK_IMPORT_MISSING_SANDBOX_KEY"
const secretPath = `${area}/organization/apiKey`
const settings = { url: "https://differently.example", projectId: "prj_example", template: "workbot-desktop", portMode: "native", contractCommit: null }
const envKey = randomBytes(24).toString("hex")
const enteredKey = randomBytes(24).toString("hex")
const deniedKey = randomBytes(24).toString("hex")
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "self_hosted",
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: `${keyName},${missingKeyName}`,
  [keyName]: envKey,
  [missingKeyName]: "",
  DEN_SANDBOX_LINK_URL: "",
  DEN_SANDBOX_LINK_PROJECT_ID: "",
  DEN_SANDBOX_LINK_TEMPLATE: "",
  DEN_SANDBOX_LINK_API_KEY: "",
  DEN_SANDBOX_LINK_PORT_MODE: "",
  DEN_SANDBOX_LINK_CONTRACT_COMMIT: "",
} })
after(() => den.close())

const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const { resolveSandboxLink } = await import("../../src/sandbox-link/resolver.js")
const { client, db } = await import("../../src/db.js")
const { ConfigBlobExportTable } = await import("@openwork-ee/den-db/schema")
const { eq, and } = await import("@openwork-ee/den-db/drizzle")

type Api = ReturnType<typeof den.as>

function noKey(value: string) {
  for (const key of [envKey, enteredKey, deniedKey]) assert.equal(value.includes(key), false, "no plaintext project key")
}

async function expect(call: Promise<Call>, status: number): Promise<Call> {
  const result = await call
  noKey(result.text)
  assert.equal(result.status, status, `HTTP ${result.status}: ${result.text}`)
  return result
}

async function workspace(label: string, enabled = true) {
  const org = await den.createOrg(await den.signUp(`${label} Owner`), label)
  await expect(den.setFeature(org.orgId, "sandboxLink", enabled), 200)
  return { ...org, api: den.as(org.owner, org.orgId) }
}

function document(spec?: Record<string, unknown>): ConfigBlob {
  return {
    format: CONFIG_BLOB_FORMAT,
    formatVersion: CONFIG_BLOB_FORMAT_VERSION,
    scope: [area],
    areas: nestConfigAreas({ [area]: { specVersion: 1, items: spec ? [{ name, spec }] : [] } }),
  }
}

function exportedItems(blob: unknown): ConfigBlobItem[] {
  const parsed = configBlobSchema.parse(blob)
  const { areas, errors } = flattenConfigAreas(parsed.areas)
  assert.deepEqual(errors, [])
  const exported = areas[area]
  assert.ok(exported)
  return exported.items
}

async function exportOf(api: Api) {
  return (await expect(api("GET", `/v1/config-blobs/export?areas=${area}`), 200)).body
}

async function upload(api: Api, blob: unknown, mode: "merge" | "mirror" = "merge") {
  const uploaded = await expect(api("POST", requests, { blob, mode }), 202)
  const id = text(field(uploaded.body, "changeRequest", "id"), "change request id")
  return { id, settled: await drive(api, id) }
}

async function drive(api: Api, id: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await runConfigBlobWorkerOnce()
    const current = (await expect(api("GET", `${requests}/${id}`), 200)).body
    const status = text(field(current, "changeRequest", "status"), "change request status")
    if (!["uploaded", "analyzing", "queued", "applying", "stale"].includes(status)) return current
  }
  throw new Error("The configuration change did not finish.")
}

function readPlan(body: unknown): ConfigPlan {
  const plan = field(body, "plan")
  assert.ok(isRecord(plan) && typeof plan.planHash === "string" && Array.isArray(plan.areas))
  return JSON.parse(JSON.stringify(plan))
}

async function getPlan(api: Api, id: string) {
  return readPlan((await expect(api("GET", `${requests}/${id}/plan`), 200)).body)
}

function plannedItem(plan: ConfigPlan) {
  const items = plan.areas.find((entry) => entry.area === area)?.items
  assert.equal(items?.length, 1)
  const item = items?.[0]
  assert.ok(item)
  return item
}

async function enterSecrets(api: Api, id: string, inputs: ConfigSecretInput[]) {
  return readPlan((await expect(api("PUT", `${requests}/${id}/inputs`, { inputs }), 200)).body)
}

async function apply(api: Api, id: string, plan: ConfigPlan, expected: "applied" | "failed" = "applied") {
  assert.equal(plan.summary.blocking, 0)
  const queued = await expect(api("POST", `${requests}/${id}/apply`, { planHash: plan.planHash }), 200)
  assert.equal(field(queued.body, "changeRequest", "status"), "queued")
  const settled = await drive(api, id)
  assert.equal(field(settled, "changeRequest", "status"), expected, JSON.stringify(settled))
  return settled
}

async function rawRow(organizationId: string) {
  if (!("getConnection" in client)) throw new Error("Expected the test MySQL pool.")
  const [rows] = await client.query("SELECT encrypted_api_key, managed_by FROM organization_sandbox_link WHERE organization_id = ?", [organizationId])
  return list(rows)[0]
}

function ciphertext(row: unknown) {
  const stored = text(field(row, "encrypted_api_key"), "stored encrypted key")
  noKey(stored)
  assert.equal(stored.startsWith("enc:v1:"), true)
  return stored
}

async function adminView(api: Api) {
  return sandboxLinkViewSchema.parse((await expect(api("GET", adminPath), 200)).body)
}

test("an admin link exports only a placeholder and an unedited round trip does not take ownership", async () => {
  const { api, orgId } = await workspace("Admin export")
  await expect(api("PUT", adminPath, { ...settings, apiKey: enteredKey }), 200)
  const before = await adminView(api)
  const exported = await exportOf(api)
  const placeholder = { $secret: `${area}/${orgId}/apiKey`, set: true }
  const [item] = exportedItems(exported)
  assert.equal(item?.id, orgId)
  assert.equal(item?.name, name)
  assert.deepEqual(item?.spec, { ...settings, apiKey: placeholder })
  assert.deepEqual(field(exported, "secrets"), [{ path: placeholder.$secret, area, itemId: orgId, itemName: name, field: "apiKey", set: true }])
  const hash = text(field(exported, "baseHash"), "export hash")
  const [stored] = await db.$primary.select({ blob: ConfigBlobExportTable.blob }).from(ConfigBlobExportTable)
    .where(and(eq(ConfigBlobExportTable.organizationId, normalizeDenTypeId("organization", orgId)), eq(ConfigBlobExportTable.baseHash, hash)))
  assert.ok(stored)
  noKey(JSON.stringify(stored.blob))
  assert.deepEqual(exportedItems(stored.blob)[0]?.spec.apiKey, placeholder)
  const { id } = await upload(api, exported)
  const plan = await getPlan(api, id)
  assert.equal(plannedItem(plan).op, "unchanged")
  assert.equal(plan.summary.update, 0)
  const settled = await apply(api, id, plan)
  assert.deepEqual(list(field(settled, "runs"))[0]?.items, [])
  assert.equal(before.managedBy, "admin")
  assert.deepEqual(await adminView(api), before)
})

test("the example creates a config link from an environment reference and only config can change it", async () => {
  const { api, orgId } = await workspace("Config lifecycle")
  assert.deepEqual(exportedItems(await exportOf(api)), [])
  const file = new URL("../../../../../examples/declarative-org/sandbox-link.config.json", import.meta.url)
  const example: unknown = JSON.parse(await readFile(file, "utf8"))
  const { id } = await upload(api, example)
  const plan = await getPlan(api, id)
  assert.equal(plannedItem(plan).op, "create")
  assert.equal(plannedItem(plan).secrets?.[0]?.decision, "env")
  await apply(api, id, plan)

  const first = await rawRow(orgId)
  const stored = ciphertext(first)
  assert.equal(field(first, "managed_by"), "config")
  const view = await adminView(api)
  assert.equal(view.source, "organization")
  assert.equal(view.managedBy, "config")
  assert.equal(view.editable, false)
  assert.deepEqual(view.link, { ...settings, hasApiKey: true, updatedAt: view.link?.updatedAt })
  for (const response of [await expect(api("PUT", adminPath, { ...settings, apiKey: deniedKey }), 409), await expect(api("DELETE", adminPath), 409)]) {
    assert.equal(field(response.body, "error"), "managed_by_config")
  }

  const admin = await workspace("Admin precedence")
  await expect(admin.api("PUT", adminPath, { ...settings, apiKey: envKey }), 200)
  for (const use of SANDBOX_USES) {
    const { managedBy: configManager, link: configLink, ...configDecision } = await resolveSandboxLink(orgId, use, { includeSecret: true })
    const { managedBy: adminManager, link: adminLink, ...adminDecision } = await resolveSandboxLink(admin.orgId, use, { includeSecret: true })
    assert.equal(configManager, "config")
    assert.equal(adminManager, "admin")
    assert.deepEqual(configDecision, adminDecision)
    assert.equal(configDecision.source, "organization")
    const supported = use === "agent_computer" || use === "workbot_computer"
    if (supported) {
      assert.equal(configLink?.apiKey === envKey, true)
      assert.equal(adminLink?.apiKey === envKey, true)
      assert.equal(configLink?.url, settings.url)
      assert.equal(configLink?.projectId, settings.projectId)
      assert.equal(configLink?.template, settings.template)
    } else {
      assert.equal(configLink === undefined && adminLink === undefined, true)
    }
  }

  const kept = await upload(api, document({ ...settings, url: `${settings.url}///`, template: "example-next", apiKey: { $secret: secretPath, keep: true } }))
  const keepPlan = await getPlan(api, kept.id)
  assert.equal(plannedItem(keepPlan).op, "update")
  assert.deepEqual(plannedItem(keepPlan).fields.map((change) => change.path), ["template"])
  await apply(api, kept.id, keepPlan)
  assert.equal((await adminView(api)).link?.template, "example-next")
  assert.equal(ciphertext(await rawRow(orgId)) === stored, true, "the encrypted key was left in place")

  const moved = await upload(api, document({ ...settings, url: `${settings.url}/another`, apiKey: { $secret: secretPath, keep: true } }))
  const movePlan = await getPlan(api, moved.id)
  assert.equal(movePlan.summary.blocking, 1)
  assert.ok(plannedItem(movePlan).reasons?.includes("Provide a new project key when changing the sandbox address."))
  const refused = await expect(api("POST", `${requests}/${moved.id}/apply`, { planHash: movePlan.planHash }), 409)
  assert.equal(field(refused.body, "error"), "plan_blocked")
  assert.equal((await adminView(api)).link?.url, settings.url)
  assert.equal(ciphertext(await rawRow(orgId)) === stored, true)

  const rotated = await enterSecrets(api, moved.id, [{ path: secretPath, decision: "value", value: enteredKey }])
  assert.equal(plannedItem(rotated).secrets?.[0]?.decision, "value")
  await apply(api, moved.id, rotated)
  assert.equal((await adminView(api)).link?.url, `${settings.url}/another`)
  assert.equal(ciphertext(await rawRow(orgId)) !== stored, true, "changing the address stored a new key")
  assert.equal((await resolveSandboxLink(orgId, "agent_computer", { includeSecret: true })).link?.apiKey === enteredKey, true)

  const removal = await upload(api, document(), "mirror")
  assert.equal(plannedItem(await getPlan(api, removal.id)).op, "untouched")
  const deletePlan = readPlan((await expect(api("PUT", `${requests}/${removal.id}/decisions`, { deletes: [{ area, targetId: orgId }] }), 200)).body)
  assert.equal(plannedItem(deletePlan).op, "delete")
  await apply(api, removal.id, deletePlan)
  assert.equal(await rawRow(orgId), undefined)
  const removed = await adminView(api)
  assert.equal(removed.source, "none")
  assert.equal(removed.managedBy, null)
  assert.equal(removed.editable, true)
  assert.equal(removed.link, null)
  await expect(api("PUT", adminPath, { ...settings, apiKey: enteredKey }), 200)
  assert.equal((await adminView(api)).managedBy, "admin")
  await expect(api("DELETE", adminPath), 200)
  noKey(await den.auditStorageText())
})

test("invalid addresses, missing keys and inline keys cannot create a link", async () => {
  const { api, orgId } = await workspace("Preflight")
  for (const { spec, message } of [
    { spec: { ...settings, apiKey: { $secret: secretPath, set: true } }, message: "Provide a project key for this address." },
    { spec: { ...settings, apiKey: { $secret: secretPath, keep: true } }, message: "Provide a project key for this address." },
    { spec: { ...settings, apiKey: { $secret: secretPath, unset: true } }, message: "Provide a project key for this address." },
    { spec: { ...settings, url: `${settings.url}?query=1`, apiKey: { $secret: secretPath, env: keyName } }, message: "Enter an allowed HTTPS address without credentials, a query, or a fragment." },
  ]) {
    const { id } = await upload(api, document(spec))
    const plan = await getPlan(api, id)
    assert.equal(plan.summary.blocking, 1)
    assert.ok(plannedItem(plan).reasons?.includes(message))
    const refused = await expect(api("POST", `${requests}/${id}/apply`, { planHash: plan.planHash }), 409)
    assert.equal(field(refused.body, "error"), "plan_blocked")
    assert.equal(await rawRow(orgId), undefined)
  }
  const missing = await upload(api, document({ ...settings, apiKey: { $secret: secretPath, env: missingKeyName } }))
  const missingResult = await apply(api, missing.id, await getPlan(api, missing.id), "failed")
  assert.match(JSON.stringify(field(missingResult, "changeRequest", "errors")), /Nothing was applied:.*not allowed or not set on this server/)
  assert.equal(await rawRow(orgId), undefined)

  const inline = await upload(api, document({ ...settings, apiKey: deniedKey }))
  assert.equal(field(inline.settled, "changeRequest", "status"), "invalid")
  assert.match(JSON.stringify(field(inline.settled, "changeRequest", "errors")), /a secret value was pasted into apiKey; use the inputs step instead/)
  const embedded = await upload(api, document({ ...settings, apiKey: { $secret: secretPath, value: deniedKey } }))
  assert.equal(field(embedded.settled, "changeRequest", "status"), "invalid")
  assert.match(JSON.stringify(field(embedded.settled, "changeRequest", "errors")), /apiKey must be a secret placeholder/)
  await getPlan(api, embedded.id)
  assert.equal(await rawRow(orgId), undefined)
})

test("the config area cannot export or import when the feature is off", async () => {
  const { api, orgId } = await workspace("Feature off", false)
  const listed = await expect(api("GET", "/v1/config-blobs/areas"), 200)
  const definition = list(field(listed.body, "areas")).find((entry) => entry.key === area)
  assert.ok(definition)
  assert.equal(definition.supported, false)
  assert.equal(definition.canExport, false)
  assert.equal(definition.canImport, false)
  assert.match(text(definition.unsupportedReason, "unsupported reason"), /sandboxLink.*off/)
  const denied = await expect(api("GET", `/v1/config-blobs/export?areas=${area}`), 403)
  assert.equal(field(denied.body, "error"), "nothing_to_export")
  const change = await upload(api, document({ ...settings, apiKey: { $secret: secretPath, env: keyName } }))
  const plan = await getPlan(api, change.id)
  assert.equal(plannedItem(plan).op, "skip")
  assert.match(plannedItem(plan).reasons?.join(" ") ?? "", /sandboxLink.*off/)
  await apply(api, change.id, plan)
  assert.equal(await rawRow(orgId), undefined)
})
