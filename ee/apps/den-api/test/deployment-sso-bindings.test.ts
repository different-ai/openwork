import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { test } from "node:test"
import { resolveSsoDeploymentBindings } from "../src/config-blobs/deployment-sso-bindings.js"
import { isImportableEnvName } from "../src/config-blobs/env-secrets.js"

const prefix = "OPENWORK_IMPORT_SSO_TEAM_ONE_"
const secret = `${prefix}CLIENT_SECRET`
const client = `${prefix}CLIENT_ID`
const issuer = `${prefix}ISSUER`
const entryPoint = `${prefix}ENTRY_POINT`
const cert = `${prefix}CERT`
const token = `${prefix}DOMAIN_TOKEN`
const explicit = "OPENWORK_IMPORT_EXPLICIT_CLIENT_SECRET"
const path = "settings.auth-security/team-one/oidc.clientSecret"
const exportPath = "settings.auth-security/connection/oidc.clientSecret"
const values = { [secret]: randomBytes(24).toString("hex"), [explicit]: randomBytes(24).toString("hex") }
const fileIssuer = "https://idp.example.test/file"
const fileEntryPoint = "https://idp.example.test/sso"

function connection<T extends Record<string, unknown>>(key: string | null | undefined, spec: T) {
  return { ...(key === undefined ? {} : { key }), name: "Company SSO", spec: { kind: "sso-connection", issuer: fileIssuer, domains: ["example.test"], enabled: true, ...spec } }
}

function oidcConnection(key: string | null | undefined = "team-one", clientSecret?: unknown) {
  return connection(key, { protocol: "oidc", oidc: { clientId: "from-file", ...(clientSecret === undefined ? {} : { clientSecret }) } })
}

function resolve(items: Parameters<typeof resolveSsoDeploymentBindings>[0]["items"], source: NodeJS.ProcessEnv = {}, used: Array<[string, boolean]> = []) {
  return resolveSsoDeploymentBindings({ items, source, binding(name, required = false) {
    if (!isImportableEnvName(name)) throw new Error(`Invalid binding name: ${name}`)
    if (!required && !Object.hasOwn(source, name)) return false
    if (!source[name]?.trim()) throw new Error(`Missing, empty or disallowed binding: ${name}`)
    used.push([name, required])
    return true
  } })
}

test("an omitted OIDC secret uses its conventional binding or keeps the stored secret", () => {
  for (const [source, decision, unbound] of [[values, { env: secret }, {}], [{}, { keep: true }, { unboundClientSecret: secret }]] as const) {
    const item = oidcConnection()
    const items = [item]
    const result = resolve(items, source)
    assert.deepEqual(item.spec.oidc.clientSecret, { $secret: path, ...decision })
    assert.ok(!Object.hasOwn(item, "key"))
    assert.deepEqual(result, { domainToken: null, domainTokenBinding: token, domainTokenDomains: ["example.test"], ...unbound })
    assert.ok(!JSON.stringify(result).includes(values[secret]))
    assert.ok(!JSON.stringify(items).includes(values[secret]))
  }
})

test("explicit shorthand, env placeholders, keep and unset beat the conventional secret", () => {
  for (const [original, expected, expectedUsed] of [
    [{ env: explicit }, { $secret: path, env: explicit }, [[explicit, true]]],
    [{ $secret: exportPath, env: explicit }, { $secret: exportPath, env: explicit }, [[explicit, true]]],
    [{ $secret: exportPath, keep: true }, { $secret: exportPath, keep: true }, []],
    [{ $secret: exportPath, unset: true }, { $secret: exportPath, unset: true }, []],
  ] as const) {
    const item = oidcConnection("team-one", original)
    const used: Array<[string, boolean]> = []
    const result = resolve([item], values, used)
    assert.deepEqual(used, expectedUsed)
    assert.deepEqual(item.spec.oidc.clientSecret, expected)
    assert.ok(!Object.hasOwn(result, "unboundClientSecret"))
    for (const value of Object.values(values)) {
      assert.ok(!JSON.stringify(result).includes(value))
      assert.ok(!JSON.stringify(item).includes(value))
    }
  }
})

test("a redacted export gets a conventional binding when present but is not an explicit keep", () => {
  const redaction = { $secret: exportPath, set: true }
  const bound = oidcConnection("team-one", redaction)
  const boundResult = resolve([bound], values)
  assert.deepEqual(bound.spec.oidc.clientSecret, { ...redaction, env: secret })
  assert.ok(!Object.hasOwn(boundResult, "unboundClientSecret"))
  const unbound = oidcConnection("team-one", redaction)
  const unboundResult = resolve([unbound])
  assert.equal(unbound.spec.oidc.clientSecret, redaction)
  assert.ok(!Object.hasOwn(unboundResult, "unboundClientSecret"))
})

test("missing explicit and conflicting secret decisions are refused", () => {
  for (const original of [{ env: explicit }, { $secret: exportPath, env: explicit }]) {
    assert.throws(() => resolve([oidcConnection("team-one", original)], { [secret]: values[secret] }), new RegExp(`Missing.*${explicit}`))
  }
  for (const original of [{ env: explicit, keep: true }, { keep: true, unset: true }, { env: explicit, unset: true }]) {
    assert.throws(() => resolve([oidcConnection("team-one", { $secret: exportPath, ...original })], values), /Conflicting/)
  }
})

test("OIDC client ID and issuer overrides preserve connection intent and rediscover endpoints", () => {
  const oidc = {
    clientId: "from-file",
    scopes: ["profile"],
    tokenEndpointAuthentication: "client_secret_post",
    skipDiscovery: true,
    authorizationEndpoint: "https://idp.example.test/authorize",
    tokenEndpoint: "https://idp.example.test/token",
    jwksEndpoint: "https://idp.example.test/jwks",
    userInfoEndpoint: "https://idp.example.test/userinfo",
  }
  const item = connection("team-one", { protocol: "oidc", enabled: false, oidc: { ...oidc } })
  const targetIssuer = "https://idp.example.test/target"
  resolve([item], { [client]: "target-client", [issuer]: targetIssuer })
  assert.deepEqual(item.spec, {
    kind: "sso-connection", protocol: "oidc", issuer: targetIssuer, domains: ["example.test"], enabled: false,
    oidc: {
      ...oidc, clientId: "target-client", clientSecret: { $secret: path, keep: true }, skipDiscovery: false,
      authorizationEndpoint: null, tokenEndpoint: null, jwksEndpoint: null, userInfoEndpoint: null,
    },
  })
  const sameIssuer = connection("team-one", { protocol: "oidc", oidc: { ...oidc } })
  resolve([sameIssuer], { [client]: "target-client" })
  assert.equal(sameIssuer.spec.issuer, fileIssuer)
  assert.deepEqual(sameIssuer.spec.oidc, { ...oidc, clientId: "target-client", clientSecret: { $secret: path, keep: true } })
})

test("SAML applies entity ID, entry point and public certificate overrides", () => {
  const saml = { entryPoint: fileEntryPoint, cert: "file certificate", audience: null }
  const item = connection("team-one", { protocol: "saml", saml })
  const targetIssuer = "https://idp.example.test/entity"
  const targetEntry = "https://idp.example.test/target-sso"
  resolve([item], { [issuer]: targetIssuer, [entryPoint]: targetEntry, [cert]: "target certificate", [client]: "ignored-client" })
  assert.deepEqual(item.spec, {
    kind: "sso-connection", protocol: "saml", issuer: targetIssuer, domains: ["example.test"], enabled: true,
    saml: { entryPoint: targetEntry, cert: "target certificate", audience: null },
  })
})

test("a SAML certificate binding refuses private key text and names the binding", () => {
  for (const marker of ["-----BEGIN PRIVATE KEY-----", "-----BEGIN rsa private key-----"]) {
    const item = connection("team-one", { protocol: "saml", saml: { entryPoint: fileEntryPoint } })
    assert.throws(() => resolve([item], { [cert]: marker }), new RegExp(`${cert}.*not a private key`))
  }
})

test("applicable bindings can create missing or null protocol settings but not without the required field", () => {
  const oidc = connection("team-one", { protocol: "oidc" })
  resolve([oidc], { ...values, [client]: "target-client" })
  assert.deepEqual(oidc.spec, {
    kind: "sso-connection", protocol: "oidc", issuer: fileIssuer, domains: ["example.test"], enabled: true,
    oidc: { clientId: "target-client", clientSecret: { $secret: path, env: secret } },
  })

  const saml = connection("team-one", { protocol: "saml", saml: null })
  resolve([saml], { [entryPoint]: fileEntryPoint, [cert]: "target certificate" })
  assert.deepEqual(saml.spec.saml, { entryPoint: fileEntryPoint, cert: "target certificate" })

  const incompleteOidc = connection("team-one", { protocol: "oidc" })
  const incompleteSaml = connection("team-one", { protocol: "saml" })
  resolve([incompleteOidc], values)
  resolve([incompleteSaml], { [cert]: "target certificate" })
  assert.ok(!Object.hasOwn(incompleteOidc.spec, "oidc"))
  assert.ok(!Object.hasOwn(incompleteSaml.spec, "saml"))
})

test("overrides reject empty or padded values and name the binding", () => {
  for (const [bindingName, item] of [
    [client, () => oidcConnection()],
    [issuer, () => oidcConnection()],
    [entryPoint, () => connection("team-one", { protocol: "saml", saml: { entryPoint: fileEntryPoint } })],
    [cert, () => connection("team-one", { protocol: "saml", saml: { entryPoint: fileEntryPoint } })],
  ] as const) {
    for (const value of ["", "  ", " padded", "padded\n"]) {
      assert.throws(() => resolveSsoDeploymentBindings({ items: [item()], binding: name => name === bindingName, source: { [bindingName]: value } }), new RegExp(bindingName))
    }
  }
})

test("masked bindings and literal client secrets are refused without disclosing values", () => {
  assert.throws(() => resolve([oidcConnection()], { [secret]: "[redacted]" }), new RegExp(`Refusing masked client secret: ${secret}`))
  assert.throws(() => resolve([oidcConnection("team-one", { env: explicit })], { [explicit]: "********" }), new RegExp(`Refusing masked client secret: ${explicit}`))
  assert.throws(() => resolve([oidcConnection("team-one", values[secret])], values), { message: "Use a secret binding, not a literal value." })
})

test("SSO binding keys must be unique after normalization", () => {
  for (const other of ["team-one", "team.one", "team_one", "team.-__one"]) {
    assert.throws(() => resolve([oidcConnection(), oidcConnection(other)], values), /ambiguous SSO binding key: TEAM_ONE/)
  }
  const item = oidcConnection("team.-__one")
  resolve([item], values)
  assert.deepEqual(item.spec.oidc.clientSecret, { $secret: "settings.auth-security/team.-__one/oidc.clientSecret", env: secret })
})

test("unkeyed SSO and non-SSO items are untouched, and bindings never create an item", () => {
  const items = [
    connection(undefined, { protocol: "oidc", oidc: { clientId: "file-client" } }),
    oidcConnection(null, { env: explicit }),
    { key: "team-one", name: "SCIM provisioning", spec: { kind: "scim" } },
  ]
  const original = structuredClone(items)
  const source = { ...values, [client]: "target-client", [token]: "public-dns-token" }
  const unexpectedBinding = () => assert.fail("No bindings should be looked up")
  const empty: typeof items = []
  const noTrust = { domainToken: null, domainTokenBinding: null, domainTokenDomains: [] }
  assert.deepEqual(resolveSsoDeploymentBindings({ items, source, binding: unexpectedBinding }), noTrust)
  assert.deepEqual(resolveSsoDeploymentBindings({ items: empty, source, binding: unexpectedBinding }), noTrust)
  assert.deepEqual(items, original)
  assert.deepEqual(empty, [])
})

test("one keyed connection names the unset domain binding and reports its normalized domains", () => {
  const domains = [" Z.Example.Test ", "a.EXAMPLE.TEST"]
  const item = connection("team.one", { protocol: "saml", domains, saml: { entryPoint: fileEntryPoint } })
  const result = resolve([item, oidcConnection(null)])
  assert.deepEqual(result, { domainToken: null, domainTokenBinding: token, domainTokenDomains: ["a.example.test", "z.example.test"] })
  assert.deepEqual(item.spec.domains, [" Z.Example.Test ", "a.EXAMPLE.TEST"])
})

test("domain token is returned separately and is ambiguous with more than one keyed SSO connection", () => {
  const publicToken = "public-dns-token-for-example.test"
  const item = oidcConnection()
  const items = [item, oidcConnection(null)]
  const source = { ...values, [token]: publicToken }
  const result = resolve(items, source)
  assert.deepEqual(result, { domainToken: publicToken, domainTokenBinding: token, domainTokenDomains: ["example.test"] })
  assert.ok(!JSON.stringify(items).includes(publicToken))
  assert.ok(!JSON.stringify(result).includes(values[secret]))
  for (const connections of [[oidcConnection(), oidcConnection("other")], [oidcConnection("other"), oidcConnection()]]) {
    assert.throws(() => resolve(connections, source), new RegExp(`${token} requires exactly one keyed SSO connection`))
  }
  assert.deepEqual(resolve([oidcConnection(), oidcConnection("other")], values), {
    domainToken: null, domainTokenBinding: null, domainTokenDomains: [],
    unboundClientSecret: "OPENWORK_IMPORT_SSO_OTHER_CLIENT_SECRET",
  })
})
