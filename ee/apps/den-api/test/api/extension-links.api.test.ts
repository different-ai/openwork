import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { serve } from "@hono/node-server"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createProvider, protocol, reviewDescriptor } from "@openwork/module-host/backend"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { bootDen, field, summary, type Call } from "./harness.js"

const root = "/v1/org/extensions"
const token = "provider-test-credential"
const descriptor = {
  protocol, id: "browser-lab", revision: "v1",
  functions: ["title", "save", "internal"].map(name => ({
    name, description: "Tab " + name, tool: false, permissions: [],
    input: { type: "object", properties: {}, required: [], additionalProperties: false },
    output: { type: "string" },
  })),
}
const watch = "channel.browser-lab.screen.watch"
const control = "channel.browser-lab.screen.control"
const permissions = ["service.browser-lab.title", "service.browser-lab.save", "service.browser-lab.internal", watch, control]

function expect(response: Call, status = 200) {
  assert.equal(response.status, status, summary(response))
  assert.ok(!response.text.includes(token))
  return response.body
}

test("a channel, shared function and Cloud chat computer require two pins or an explicit agent grant", async t => {
  const dir = await mkdtemp(join(tmpdir(), "extension-link-"))
  const file = join(dir, "bindings.json")
  t.after(() => rm(dir, { recursive: true, force: true }))
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: "cloud", DEN_EXTENSION_BINDINGS_FILE: file, DEN_OPENWORK_WEB_ENABLED: "true",
    DEN_AUDIT_CAPTURE_ENABLED: "true", LINEAR_API_KEY: "", LINEAR_COMPLIANCE_TEAM_ID: "",
  } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Browser Admin"), "Browser team")
  const member = await den.newMember(owner, orgId, "Pilot")
  const excluded = await den.newMember(owner, orgId, "Excluded")
  const other = await den.createOrg(owner, "Other team")
  const admin = den.as(owner, orgId)
  const user = den.as(member, orgId)
  const org = "/v1/admin/organizations/" + orgId
  let writes = 0, inputs = 0, tools = 0
  let beforeResult: (() => Promise<void>) | undefined
  const provider = createProvider({
    descriptor, token, organizationId: orgId,
    functions: {
      async title(_, { actor }) {
        assert.equal(actor.memberId, member.memberId)
        await beforeResult?.()
        return "Guide"
      },
      save() { return String(++writes) }, internal() { return "unpublished" },
    },
    channels: {
      async screen({ actor, mode, consumer }) {
        assert.equal(actor.memberId, member.memberId)
        assert.equal(consumer.id, "viewer")
        return {
          async next() { await beforeResult?.(); return new TextEncoder().encode("frame") },
          send() { assert.equal(mode, "control"); inputs++ },
        }
      },
    },
    machines: {
      async tab({ actor, operation }) {
        assert.equal(actor.kind, "agent")
        assert.equal(actor.memberId, member.memberId)
        tools++
        return operation.op === "execute" ? { output: "Guide", truncated: false } : new TextEncoder().encode("Page")
      },
    },
  })
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: provider.fetch })
  await once(server, "listening")
  t.after(async () => {
    provider.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const code = "export default () => ({ features: {} })"
  const shared = { format: 1, version: "1.0.0", requiredPermissions: [], permissions: [] }
  const service = extensionRelease.parse({ ...shared, name: "Browser Lab", id: descriptor.id,
    backend: { binding: "chromium", descriptor, provides: {
      functions: ["title", "save"], channels: [{ id: "screen", control: true }],
      machines: [{ id: "tab", label: "Pilot tab", tools: ["read"] }],
    } },
  })
  const viewer = extensionRelease.parse({ ...shared, name: "Viewer", id: "viewer",
    client: { abi: 1, code, sha256: await sha256(code) }, servicePermissions: permissions,
  })
  const target = { id: service.id, digest: await extensionDigest(service), revision: 1 }
  const digest = await extensionDigest(viewer)
  const consumer = { id: viewer.id, digest, permissions }
  const binding = {
    organizationId: orgId, extensionId: service.id, binding: service.backend?.binding, token,
    origin: "http://127.0.0.1:" + address.port, descriptorDigest: reviewDescriptor(descriptor).digest,
    functions: descriptor.functions.map(fn => fn.name), reads: ["title"], permissions: [], requiredPermissions: [],
  }
  const publication = { digest: target.digest, consumers: [consumer], machines: ["tab"] }
  const configure = async (grant?: object) => writeFile(file, JSON.stringify([{ ...binding, publication: grant }]))
  await configure()
  const audience = { mode: "members", members: [member.memberId] }
  expect(await den.setFeature(orgId, "openworkModules", true))
  for (const release of [viewer, service]) expect(await admin("PUT", root, {
    organizationId: orgId, id: release.id, release, approvedDigest: await extensionDigest(release), expectedRevision: 0, audience,
  }))
  const path = root + "/viewer/1/" + digest
  const endpoint = { provider: target, memberId: member.memberId }
  const title = { ...endpoint, name: "title", input: {}, request: "read-title" }
  const call = (body: object = {}) => user("POST", path + "/service", { ...title, ...body })
  const channel = (op: string, mode = "watch", fields: object = {}) =>
    user("POST", path + "/channel", { ...endpoint, channel: "screen", mode, operation: { op, ...fields } })

  expect(await call(), 403)
  expect(await channel("open"), 403)
  await configure({ ...publication, consumers: [{ ...consumer, digest: "b".repeat(64) }] })
  expect(await call(), 403)
  await configure({ ...publication, consumers: [{ ...consumer, permissions: [watch] }] })
  expect(await channel("open", "control"), 403)
  expect(await call(), 403)
  await configure(publication)
  expect(await call({ provider: { ...target, revision: 2 } }), 409)
  expect(await call({ name: "internal" }), 403)
  expect(await call({ input: { unexpected: 1 } }), 400)
  expect(await call({ memberId: excluded.memberId }), 403)
  expect(await den.as(excluded, orgId)("POST", path + "/service", { ...title, memberId: excluded.memberId }), 403)
  expect(await admin("POST", path + "/service", { ...title, memberId: owner.memberId }), 403)
  expect(await den.as(other.owner, other.orgId)("POST", path + "/service", { ...title, memberId: other.owner.memberId }), 404)
  assert.equal(field(expect(await call()), "result"), "Guide")
  const save = { name: "save", request: "unique" }
  expect(await call(save))
  expect(await call(save), 409)
  assert.equal(writes, 1)
  const watchId = field(expect(await channel("open")), "id")
  const send = { id: watchId, sequence: 1, input: { key: "A" } }
  expect(await channel("send", "watch", send), 403)
  expect(await channel("send", "control", send), 502)
  const id = field(expect(await channel("open", "control")), "id")
  const frame = await channel("next", "control", { id })
  expect(frame)
  assert.equal(frame.headers.get("content-type"), "application/octet-stream")
  assert.equal(frame.text, "frame")
  expect(await channel("send", "control", { ...send, id }))
  expect(await channel("send", "control", { ...send, id }), 502)
  assert.equal(inputs, 1)
  expect(await channel("close", "control", { id }))
  expect(await channel("next", "control", { id }), 502)
  const grant = async (openworkModules: boolean) => {
    expect(await den.asPlatformAdmin("PUT", org + "/members/" + member.memberId + "/capabilities", { capabilities: { openworkModules } }))
  }
  beforeResult = () => grant(false)
  expect(await channel("next", "watch", { id: watchId }), 403)
  expect(await call(), 404)
  await grant(true)
  beforeResult = () => configure()
  assert.ok((await call()).status >= 400)
  beforeResult = undefined
  await configure(publication)

  // Exercise the same directory and dispatch that back the Cloud chat picker.
  expect(await den.setFeature(orgId, "cloudChats", true))
  expect(await den.asPlatformAdmin("PUT", org + "/openwork-web-access", { enabled: true, reason: "Testing a computer" }))
  expect(await admin("POST", "/v1/members/" + member.memberId + "/openwork-web", { enabled: true }))
  const { listChatComputers, dispatchChatComputer } = await import("../../src/computers/cloud-chat-dispatch.js")
  const actor = {
    organizationId: normalizeDenTypeId("organization", orgId), memberId: normalizeDenTypeId("member", member.memberId),
    userId: normalizeDenTypeId("user", member.userId),
  }
  const list = async () => (await listChatComputers(actor)).computers.find(item => item.label === "Pilot tab (browser-lab)")
  const computer = await list()
  assert.ok(computer)
  assert.match(computer.id, /_ext$/)
  const execute = (tool: string, input: object) => dispatchChatComputer(actor, {
    computerId: computer.id, folder: "/shared", sessionId: "ses_proof", callId: "call", revision: "v1", call: { tool, input },
  })
  const read = () => execute("read", { path: "/shared/page.txt" })
  assert.equal((await read()).output, "Guide")
  await assert.rejects(execute("shell", { command: "echo denied", cwd: "/shared" }))
  await assert.rejects(execute("read", { path: "/private/page" }))
  assert.equal(tools, 1)
  await configure({ ...publication, machines: [] })
  assert.equal(await list(), undefined)
  await assert.rejects(read())
  await configure(publication)
  await grant(false)
  assert.equal(await list(), undefined)
  await grant(true)
  const revoke = (id: string, approvedDigest: string) => admin("PUT", root + "/" + id + "/audience", {
    organizationId: orgId, approvedDigest, expectedRevision: 1, expectedAudienceRevision: 1,
    audience: { mode: "members", members: [] },
  })
  expect(await revoke(viewer.id, digest))
  expect(await channel("next", "watch", { id: watchId }), 403)
  expect(await call(), 403)
  assert.equal((await list())?.id, computer.id)
  expect(await revoke(service.id, target.digest))
  assert.equal(await list(), undefined)
  await assert.rejects(read())
})
