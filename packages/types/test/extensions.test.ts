import assert from "node:assert/strict"
import { test } from "node:test"
import {
  extensionAssigned, extensionCatalog, extensionChange, extensionDigest, extensionInvocation, extensionRelease,
  MAX_EXTENSION_BYTES, MAX_EXTENSION_CODE_BYTES, sha256, verifyExtensionRelease,
} from "../src/extensions.ts"

const code = 'export default function activate() {return "👋"}'
const source = {
  format: 1, name: "Daily brief", id: "daily-brief", version: "1.0.0",
  permissions: [], requiredPermissions: [],
  client: { abi: 1, code, sha256: await sha256(code) },
}
const release = extensionRelease.parse(source)
const digest = await extensionDigest(release)

test("guide sections are bounded, unique and covered by release approval", async () => {
  const section = { id: "overview", title: "Optional setup", body: "Open the page.\nCheck access.", examples: ["How do I open the page?"] }
  const withGuide = { ...release, guide: { sections: [section] } }
  const signed = await verifyExtensionRelease(withGuide)
  assert.notEqual(await extensionDigest(signed), digest)
  await assert.rejects(verifyExtensionRelease(withGuide, digest))
  await assert.rejects(verifyExtensionRelease(release, await extensionDigest(signed)))
  for (const sections of [[], [section, section], [{ ...section, actions: ["rpc-daily-brief.write@1"] }],
    [{ ...section, body: "Hidden\u202eaction" }], [{ ...section, body: "Leading\u001btext" }],
    [{ ...section, body: "📝".repeat(1100) }], [{ ...section, examples: ["x".repeat(361)] }],
    Array.from({ length: 6 }, (_, i) => ({ ...section, id: "page-" + i, body: "x".repeat(3000) }))]) {
    assert.equal(extensionRelease.safeParse({ ...release, guide: { sections } }).success, false)
  }
})

test("approval covers metadata, permissions, code and the exact backend independently of object key order", async () => {
  const reordered = { client: release.client, ...Object.fromEntries(Object.entries(source).reverse()) }
  assert.deepEqual(await verifyExtensionRelease(reordered, digest), source)
  const renamed = { ...release, name: "Changed" }
  const privileged = { ...release, requiredPermissions: ["agent_permissions.manage"] }
  const differentCode = { ...source, client: { ...source.client, code: code + " " } }
  await assert.rejects(verifyExtensionRelease(renamed, digest), /digest/)
  await assert.rejects(verifyExtensionRelease(privileged, digest), /digest/)
  await assert.rejects(verifyExtensionRelease(differentCode), /bytes/)
  differentCode.client.sha256 = await sha256(differentCode.client.code)
  await assert.rejects(verifyExtensionRelease(differentCode, digest), /digest/)
  const backend = { binding: "notes", descriptor: { id: source.id, functions: ["one", "two"] } }
  const mixed = extensionRelease.parse({ ...source, backend })
  const pinned = await extensionDigest(mixed)
  backend.descriptor.functions.reverse()
  await assert.rejects(verifyExtensionRelease({ ...source, backend }, pinned), /digest/)
  await assert.rejects(verifyExtensionRelease({ ...mixed, backend: { ...backend, binding: "other" } }, pinned), /digest/)
})

test("releases and pins reject unsupported ABI, identity substitution, extra keys and missing grants", async () => {
  for (const shape of [
    { client: undefined }, { client: { ...source.client, abi: 2 } }, { client: { ...source.client, code: "\ud800" } },
    { client: { ...source.client, url: "https://example.invalid" } }, { permissions: ["storage.read"] },
    { backend: { binding: "notes", descriptor: { id: "other" } } }, { token: "not-a-release-field" },
    { version: "latest" }, { id: "Mixed/Case" }, { requiredPermissions: ["fake.permission"] },
    { requiredPermissions: ["agent_permissions.manage", "agent_permissions.manage"] },
  ]) assert.equal(extensionRelease.safeParse({ ...source, ...shape }).success, false)
  const pin = { id: source.id, name: source.name, version: source.version, digest, revision: 1, client: true, actions: [] }
  const member = { organizationId: "org", userId: "user", memberId: "member" }
  assert.equal(extensionCatalog.safeParse({ ...member, installations: [pin, pin] }).success, false)
  const approval = { organizationId: "org", id: source.id, approvedDigest: digest, expectedRevision: 0, audience: { mode: "everyone" } }
  assert.equal(extensionChange.safeParse({ ...approval, release, audience: undefined }).success, false)
  assert.equal(extensionChange.safeParse({ ...approval, release, expectedRevision: 1 }).success, false)
  assert.equal(extensionChange.safeParse({ ...approval, release }).success, true)
  assert.equal(extensionChange.safeParse({ ...approval, release, expectedAudienceRevision: 1 }).success, false)
  const update = { ...approval, release, expectedRevision: 1, audience: undefined }
  assert.equal(extensionChange.safeParse(update).success, false)
  assert.equal(extensionChange.safeParse({ ...update, expectedAudienceRevision: 0 }).success, false)
  assert.equal(extensionChange.safeParse({ ...update, expectedAudienceRevision: 2 }).success, true)
  assert.equal(extensionChange.safeParse({ ...update, release: null }).success, true)
  assert.equal(extensionChange.safeParse({ ...update, release: null, expectedAudienceRevision: 2 }).success, false)
  assert.equal(extensionChange.safeParse({ ...approval, id: "wrong-id", release }).success, false)
  assert.equal(extensionChange.safeParse({ ...approval, release: null }).success, false)
})

test("assignment is explicit and bound to membership IDs", () => {
  const tester = "om_01j00000000000000000000000"
  const other = "om_01j00000000000000000000001"
  for (const raw of [
    undefined, null, [], {}, { mode: "everyone", members: [] }, { mode: "members", members: [] },
    { mode: "members", members: [other] }, { mode: "members", members: [tester, tester] },
    { mode: "members", members: [tester, "invalid"] },
  ]) assert.equal(extensionAssigned(raw, tester), false)
  assert.equal(extensionAssigned({ mode: "members", members: [other, tester] }, tester), true)
  assert.equal(extensionAssigned({ mode: "everyone" }, tester), true)
})

test("bound code and envelope by UTF-8 bytes", async () => {
  const code = "é".repeat(MAX_EXTENSION_CODE_BYTES / 2 + 1)
  await assert.rejects(verifyExtensionRelease({ ...source, client: { abi: 1, code, sha256: await sha256(code) } }), /bytes/)
  const backend = { binding: "brief", descriptor: { id: source.id, field: "a".repeat(MAX_EXTENSION_BYTES) } }
  await assert.rejects(verifyExtensionRelease({ ...source, backend }), /1 MiB/)
})

test("RPC never erases unsafe keys or coerces out-of-domain JSON", () => {
  const request = { action: "rpc-daily-brief.read-brief@1", request: "request_1" }
  for (const input of [
    JSON.parse('{"__proto__":1}'), { params: { constructor: 1 } }, { extra: undefined }, { field: Infinity },
    { value: "\ud800" }, { obj: new Date() }, Array.from({ length: 75 }).reduce(result => ({ result }), {}),
  ]) assert.equal(extensionInvocation.safeParse({ ...request, input }).success, false)
  assert.deepEqual(extensionInvocation.parse({ ...request, input: { value: ["📅", false, null, 0] } }).input.value,
    ["📅", false, null, 0])
})
