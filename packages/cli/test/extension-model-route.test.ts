import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"
import { loadExtension } from "../src/extension-source.ts"
import { harness, ORG } from "./harness.ts"

const sample = join(import.meta.dirname, "../../../examples/modules/persistent-reasoning")
const group = "gmg_" + "1".repeat(26)
const provider = "ipr_" + "2".repeat(26)
const key = "gcs_" + "3".repeat(26)
function admin(sets: string[], mode = "org") {
  return harness({
    env: { OPENWORK_API_TOKEN: "synthetic-token", OPENWORK_ORG_ID: ORG.id },
    routes(call) {
      if (call.path === "/v1/inference-providers") {
        assert.equal(call.method, "GET")
        assert.equal(call.query, "?scope=manageable")
        assert.equal(call.headers.get("x-openwork-org-id"), ORG.id)
        return { body: { inferenceProviders: [{
          id: provider, status: "active", providerId: "openai",
          modelGroups: [{ id: group, modelIds: ["gpt-6.3-astra"], status: "active" }],
          credentialSets: sets.map(id => ({ id, credentialMode: mode, status: "active", configured: true })),
          accessGrants: sets.map((id, i) => ({ id: "grant_" + i, credentialSetId: id, modelGroupId: group })),
        }] } }
      }
    },
  })
}

test("binding a customer-owned route creates a new reviewed digest without changing the organization", async t => {
  const dir = mkdtempSync(join(tmpdir(), "behavior-review-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, "bound.json")
  const raw = await loadExtension(sample)
  const cli = admin([key])
  assert.equal(await cli.run("extensions", "review", sample, "--org", ORG.id, "--provider", "openai", "--out", out, "--json"), 0, cli.err.join(""))
  const { release, digest } = await loadExtension(out)
  const review = JSON.parse(cli.out.join(""))
  assert.equal(review.digest, digest)
  assert.notEqual(digest, raw.digest)
  assert.deepEqual(review.modelRoute, {
    gatewayProviderId: provider, modelGroupId: group, credentialSetId: key,
    endpoint: "https://api.openai.com/v1/responses", modelId: "gpt-6.3-astra",
  })
  assert.deepEqual(release.modelRoute, review.modelRoute)
  assert.deepEqual(review.behaviorPermissions, ["models.request.modify", "sessions.schedule"])
  assert.doesNotMatch(cli.out.join(""), /synthetic-token/)
  assert.equal(await cli.run("extensions", "install", out, "--org", ORG.id, "--approve", raw.digest, "--none"), 1)
  assert.equal(cli.calls.every(call => call.method === "GET"), true)
})

test("never guess between routes or bind a member key", async t => {
  const dir = mkdtempSync(join(tmpdir(), "behavior-selection-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, "chosen.json")
  const args = ["extensions", "review", sample, "--org", ORG.id, "--out", out, "--provider"]
  const second = "gcs_" + "4".repeat(26)
  for (const cli of [admin([]), admin([key], "member"), admin([key, second])]) {
    assert.equal(await cli.run(...args, "openai"), 1)
    assert.equal(cli.calls.every(call => call.method === "GET"), true)
  }
  const cli = admin([key, second])
  assert.equal(await cli.run(...args, "grant_1"), 0, cli.err.join(""))
  assert.equal((await loadExtension(out)).release.modelRoute?.credentialSetId, second)
})

test("why distinguishes assignment from live route eligibility without disclosing the plan", async () => {
  const id = "sample"
  const pin = id + ":1:" + "1".repeat(64)
  const variant = "ow_persist_" + "f".repeat(24)
  const route = { providerID: provider, modelID: "gwm_example" }
  for (const [persistent, expected] of [
    [undefined, /no matching behavior/],
    [{ pin, variant, gateways: [] }, /no matching Gateway route/],
    [{ pin, variant, gateways: [route] }, /1 eligible Gateway route/],
  ] as const) {
    const cli = harness({
      env: { OPENWORK_API_TOKEN: "synthetic-token" },
      routes(call) {
        if (call.path === "/v1/org/extensions/" + id + "/status") {
          return { body: { id, status: "available", client: false, backend: false } }
        }
        if (call.path === "/v1/org/extensions/behaviors") {
          return { body: { organizationId: ORG.id, userId: "tester", memberId: "member", persistent } }
        }
      },
    })
    assert.equal(await cli.run("extensions", "why", id, "--org", ORG.id), 0, cli.err.join(""))
    assert.match(cli.out.join(""), expected)
    assert.ok(!cli.out.join("").includes(pin))
  }
})
