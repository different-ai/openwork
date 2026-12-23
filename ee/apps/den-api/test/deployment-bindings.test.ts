import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { test } from "node:test"
import { deploymentBindings } from "../src/config-blobs/deployment-bindings.js"

const prefix = "OPENWORK_IMPORT_PROVIDERS_TEAM_ONE_OAUTH_"
const secret = `${prefix}SECRET`
const client = `${prefix}CLIENT_ID`
const values = { [secret]: randomBytes(24).toString("hex"), [client]: "local-client" }
function provider(key: string, oauthClientSecret?: unknown, keySource = "oidc") {
  return { key, name: "Display", spec: { providerId: "litellm", litellm: { mode: "member", keySource }, credentialSets: [{ oauthClientId: "from-file", ...(oauthClientSecret === undefined ? {} : { oauthClientSecret }) }] } }
}
function input(items: unknown[], scope = ["ai-gateway.providers"]) {
  return { format: "openwork.config-blob", formatVersion: 1, scope, areas: { "ai-gateway": { providers: { specVersion: 1, items } } } }
}
const allow = () => true

test("only selected resources read bindings; normalized provider keys must be unique", () => {
  const ignored = deploymentBindings(input([provider("team-one")], ["members.teams"]), () => false, values)
  assert.deepEqual(ignored.used, [])
  assert.deepEqual(deploymentBindings(input([]), allow, values).used, [])
  for (const other of ["team-one", "team.one", "team_one"]) {
    assert.throws(() => deploymentBindings(input([provider("team-one"), provider(other)]), allow, values), /ambiguous/)
  }
  assert.throws(() => deploymentBindings(input([provider("team-one")]), () => false, values), /disallowed/)
  assert.throws(() => deploymentBindings(input([provider("team-one")]), allow, { [client]: "  " }), /empty/)
})

test("both member OAuth modes resolve exported redactions but respect explicit secret decisions", () => {
  const path = "provider/credential"
  for (const mode of ["entra", "oidc"]) {
    const resolve = (intent?: unknown) => deploymentBindings(input([provider("team-one", intent, mode)]), allow, values)
    for (const intent of [undefined, { $secret: path, set: true }, { $secret: path, set: false }]) {
      const result = resolve(intent)
      assert.deepEqual(result.used, [client, secret])
      assert.ok(!JSON.stringify(result).includes(values[secret]))
      if (intent) assert.ok(JSON.stringify(result.blob).includes(path))
    }
    for (const decision of [{ keep: true }, { unset: true }]) assert.deepEqual(resolve({ $secret: path, ...decision }).used, [client])
    for (const explicit of [{ env: "OPENWORK_IMPORT_MISSING" }, { $secret: path, env: "OPENWORK_IMPORT_MISSING" }]) assert.throws(() => resolve(explicit), /Missing/)
    assert.throws(() => resolve({ env: "DATABASE_URL" }), /Invalid binding/)
    assert.throws(() => resolve(values[secret]), /literal/)
  }
})
