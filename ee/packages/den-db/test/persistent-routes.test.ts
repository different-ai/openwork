import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { persistentGatewayRoute } from "../src/persistent-routes.ts"

const route = {
  organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member"),
  gatewayProviderId: createDenTypeId("inferenceProvider"), credentialSetId: createDenTypeId("gatewayCredentialSet"),
  modelGroupId: createDenTypeId("gatewayModelGroup"), modelId: "gpt-6.3-astra", endpoint: "https://relay.example.com/openai/v1/responses",
}

test("operator approval is current, exact and scoped to the requested account and endpoint", async t => {
  const directory = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), ".routes-"))
  const file = join(directory, "routes.json")
  const prior = process.env.OPENWORK_PERSISTENT_ROUTES_FILE
  t.after(async () => {
    if (prior === undefined) delete process.env.OPENWORK_PERSISTENT_ROUTES_FILE
    else process.env.OPENWORK_PERSISTENT_ROUTES_FILE = prior
    await rm(directory, { recursive: true, force: true })
  })
  delete process.env.OPENWORK_PERSISTENT_ROUTES_FILE
  assert.equal(await persistentGatewayRoute(route), false)
  process.env.OPENWORK_PERSISTENT_ROUTES_FILE = "relative.json"
  assert.equal(await persistentGatewayRoute(route), false)
  process.env.OPENWORK_PERSISTENT_ROUTES_FILE = file
  assert.equal(await persistentGatewayRoute(route), false)
  await writeFile(file, JSON.stringify([route]))
  assert.equal(await persistentGatewayRoute(route), true)
  for (const alternate of [
    { organizationId: createDenTypeId("organization") }, { orgMembershipId: createDenTypeId("member") },
    { gatewayProviderId: createDenTypeId("inferenceProvider") }, { credentialSetId: createDenTypeId("gatewayCredentialSet") },
    { modelGroupId: createDenTypeId("gatewayModelGroup") }, { modelId: "other" }, { endpoint: route.endpoint + "/" },
  ]) assert.equal(await persistentGatewayRoute({ ...route, ...alternate }), false)
  const { orgMembershipId, ...organizationRule } = route
  await writeFile(file, JSON.stringify([organizationRule]))
  assert.equal(await persistentGatewayRoute({ ...organizationRule, orgMembershipId: createDenTypeId("member") }), true)
  for (const rules of [
    [], [organizationRule, route], [{ ...organizationRule, member: orgMembershipId }],
    [{ ...organizationRule, orgMembershipId: null }], [route, {}], { allow: [route] },
  ]) {
    await writeFile(file, JSON.stringify(rules))
    assert.equal(await persistentGatewayRoute(route), false)
  }
  for (const endpoint of ["https://relay.example.com", "http://relay.example.com/responses", "https://user@relay.example.com/responses",
    route.endpoint + "#hash", route.endpoint + "?key=token", "https://*.example.com/responses", "url"]) {
    const malformed = { ...route, endpoint }
    await writeFile(file, JSON.stringify([malformed]))
    assert.equal(await persistentGatewayRoute(malformed), false)
  }
  for (const malformed of ["{", JSON.stringify([route]) + " ".repeat(1_048_576)]) {
    await writeFile(file, malformed)
    assert.equal(await persistentGatewayRoute(route), false)
  }
})
