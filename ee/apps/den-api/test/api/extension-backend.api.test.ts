import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { serve } from "@hono/node-server"
import { eq } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installations, ExtensionWriteReservationsTable as reservations, MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { actionFor, protocol, reviewDescriptor } from "@openwork/module-host/backend"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { bootDen, field, list, summary, type Call } from "./harness.js"

const base = "/v1/org/extensions"
const id = "meeting-store"
const token = "fixture-service-credential"
const output = "fixture-private-result"
const input = { name: "fixture-private-input" }
const descriptor = {
  protocol, id, revision: "1",
  functions: ["lookup", "save"].map(name => ({
    name, description: `${name} a meeting`, tool: false,
    input: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
    output: { type: "string" }, permissions: [name === "lookup" ? "storage.read" : "storage.write"],
  })),
}

function status(response: Call, expected: number) {
  assert.equal(response.status, expected, summary(response))
  assert.ok(!response.text.includes(token))
}

test("self-hosted service pins, authorization during requests and durable write reservations", async t => {
  const directory = await mkdtemp(join(tmpdir(), "den-extension-test-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, "bindings.json")
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: "self_hosted", GATEWAY_ENABLED: "false", DEN_EXTENSION_BINDINGS_FILE: file,
    DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true", LINEAR_API_KEY: "", LINEAR_COMPLIANCE_TEAM_ID: "",
  } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Service Owner"), "Service team")
  const admin = den.as(owner, orgId)
  const member = await den.newMember(owner, orgId, "Service Member")
  const user = den.as(member, orgId)
  const grant = (openworkModules: boolean | null) =>
    den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/members/${member.memberId}/capabilities`, { capabilities: { openworkModules } })

  const received: unknown[] = []
  let descriptions = 0
  let available = true
  let revision = descriptor.revision
  let beforeResponse: ((path: string) => Promise<void>) | undefined
  const server = serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (request.headers.get("authorization") !== `Bearer ${token}` || request.headers.has("cookie")) return new Response(null, { status: 401 })
      if (request.method === "GET" && pathname === "/v1/describe") {
        descriptions++
        if (!available) return Response.json({ error: token }, { status: 503 })
        await beforeResponse?.(pathname)
        return Response.json({ ...descriptor, revision })
      }
      if (request.method !== "POST" || pathname !== "/v1/invoke") return new Response(null, { status: 404 })
      const body: unknown = await request.json()
      received.push(body)
      await beforeResponse?.(pathname)
      const requestId = field(body, "requestId")
      if (requestId === "uncertain") return Response.json({ error: token }, { status: 503 })
      return Response.json({ requestId, result: output })
    },
  })
  await once(server, "listening")
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const origin = `http://127.0.0.1:${address.port}`
  const review = reviewDescriptor(descriptor)
  const binding = {
    organizationId: orgId, extensionId: id, binding: "notebook", origin, token, descriptorDigest: review.digest,
    functions: ["lookup", "save"], permissions: review.permissions, reads: ["lookup"], requiredPermissions: [],
  }
  const configure = (bindings: unknown[]) => writeFile(file, JSON.stringify(bindings), { mode: 0o600 })
  await configure([binding])
  const release = extensionRelease.parse({
    id, format: 1, name: "Meeting store", version: "1.0.0", permissions: review.permissions,
    requiredPermissions: [], backend: { binding: binding.binding, descriptor },
  })
  const install = { audience: { mode: "members", members: [member.memberId] }, organizationId: orgId, id, release, approvedDigest: await extensionDigest(release), expectedRevision: 0 }
  const path = `${base}/${id}/1/${install.approvedDigest}`
  const run = `${path}/call`
  const read = { action: actionFor(id, "lookup"), input, request: "reusable-read" }
  const write = { action: actionFor(id, "save"), input, request: "unique-write" }
  status(await admin("PUT", base, install), 404)
  assert.equal(descriptions, 0)
  status(await den.setFeature(orgId, "openworkModules", true), 200)
  status(await admin("PUT", base, install), 200)
  status(await admin("PUT", base, install), 409)
  const catalog = await user("GET", base)
  status(catalog, 200)
  assert.ok(!catalog.text.includes(origin))
  const [pin] = list(field(catalog.body, "installations"))
  assert.equal(pin?.client, false)
  assert.deepEqual(pin?.actions, [read.action, write.action])
  assert.equal(descriptions, 1)
  const invalid = await user("POST", run, { ...write, input: { name: 7 } })
  status(invalid, 400)
  assert.deepEqual(invalid.body, { error: "invalid_request" })
  assert.equal(descriptions, 1)
  assert.equal(received.length, 0)
  assert.deepEqual((await user("GET", base)).body, catalog.body)
  const saved = await user("POST", run, read)
  status(saved, 200)
  assert.deepEqual(saved.body, { result: output })
  assert.equal(descriptions, 2)
  assert.deepEqual(received[0], {
    protocol, id, revision: "1", input, name: "lookup", requestId: read.request, permissions: ["storage.read"],
    actor: { organizationId: orgId, installationId: id, memberId: member.memberId, actorId: member.memberId, kind: "person" },
  })
  status(await user("POST", run, read), 200)
  assert.equal(received.length, 2)
  const race = await Promise.all([user("POST", run, write), user("POST", run, write)])
  assert.deepEqual(race.map(response => response.status).sort(), [200, 409])
  assert.deepEqual(race.find(response => response.status === 409)?.body, { error: "request_already_reserved" })
  assert.equal(received.length, 3)
  const audience = (expectedAudienceRevision: number, members: string[], expectedRevision = 1, approvedDigest = install.approvedDigest) =>
    admin("PUT", `${base}/${id}/audience`, {
      organizationId: orgId, expectedRevision, approvedDigest, expectedAudienceRevision, audience: { mode: "members", members },
    })
  status(await admin("POST", run, write), 403)
  assert.equal(received.length, 3)
  status(await audience(1, [owner.memberId, member.memberId]), 200)
  status(await admin("POST", run, write), 200)
  const uncertain = { ...write, request: "uncertain" }
  status(await user("POST", run, uncertain), 502)
  status(await user("POST", run, uncertain), 409)
  assert.equal(received.length, 5)

  const code = "export default function reviewedNotebook() {}"
  const mixed = { ...release, version: "2.0.0", client: { abi: 1, code, sha256: await sha256(code) } } as const
  const updated = {
    ...install, audience: undefined, release: mixed, approvedDigest: await extensionDigest(mixed),
    expectedRevision: 1, expectedAudienceRevision: 5,
  }
  const mixedPath = `${base}/${id}/2/${updated.approvedDigest}`
  const { db } = await import("../../src/db.js")
  const second = await den.newMember(owner, orgId, "Second Service Owner")
  await db.update(MemberTable).set({ role: "owner" }).where(eq(MemberTable.id, normalizeDenTypeId("member", second.memberId)))
  const otherAdmin = den.as(second, orgId)
  status(await audience(2, []), 200)
  const paused = { ...updated, expectedAudienceRevision: 3 }
  beforeResponse = async path => {
    assert.equal(path, "/v1/describe")
    status(await otherAdmin("PUT", `${base}/${id}/audience`, {
      organizationId: orgId, expectedRevision: 1, expectedAudienceRevision: 3,
      approvedDigest: install.approvedDigest, audience: { mode: "everyone" },
    }), 200)
  }
  status(await admin("PUT", base, paused), 409)
  beforeResponse = undefined
  const [stillInstalled] = list(field((await admin("GET", `${base}/source`)).body, "installations"))
  assert.equal(stillInstalled?.digest, install.approvedDigest)
  assert.equal(stillInstalled?.audienceRevision, 4)
  status(await user("GET", mixedPath), 409)
  const checks = descriptions
  status(await admin("PUT", base, paused), 409)
  assert.equal(descriptions, checks)
  status(await audience(4, [owner.memberId, member.memberId]), 200)
  status(await admin("PUT", base, updated), 200)
  status(await user("POST", run, read), 409)
  status(await user("GET", mixedPath), 200)
  available = false
  const offline = await user("GET", mixedPath)
  status(offline, 502)
  assert.ok(!offline.text.includes(code))
  status(await user("POST", `${mixedPath}/call`, read), 502)
  available = true
  revision = "2"
  status(await user("GET", mixedPath), 502)
  status(await user("POST", `${mixedPath}/call`, read), 502)
  assert.equal(received.length, 5)
  revision = descriptor.revision
  beforeResponse = async path => { if (path === "/v1/describe") status(await grant(false), 200) }
  const revokedLoad = await user("GET", mixedPath)
  status(revokedLoad, 403)
  assert.ok(!revokedLoad.text.includes(code))
  status(await grant(null), 200)
  beforeResponse = async path => { if (path === "/v1/invoke") status(await grant(false), 200) }
  const revoked = await user("POST", `${mixedPath}/call`, read)
  status(revoked, 403)
  assert.ok(!revoked.text.includes(output))
  assert.equal(received.length, 6)
  beforeResponse = undefined
  status(await grant(null), 200)
  const why = `${base}/${id}/status`
  assert.equal(field((await user("GET", why)).body, "status"), "available")
  beforeResponse = async path => {
    if (path === "/v1/invoke") status(await audience(5, [owner.memberId], 2, updated.approvedDigest), 200)
  }
  const removed = await user("POST", `${mixedPath}/call`, read)
  status(removed, 403)
  assert.ok(!removed.text.includes(output))
  beforeResponse = undefined
  assert.equal(field((await user("GET", why)).body, "status"), "not_assigned")
  status(await user("GET", mixedPath), 403)
  status(await user("POST", `${mixedPath}/call`, read), 403)
  assert.equal(received.length, 7)
  status(await admin("GET", mixedPath), 200)
  status(await audience(6, [member.memberId], 2, updated.approvedDigest), 200)
  await configure([])
  assert.equal(field((await user("GET", why)).body, "status"), "service_unavailable")
  assert.deepEqual(field((await user("GET", base)).body, "installations"), [])
  status(await user("GET", mixedPath), 403)
  status(await user("POST", `${mixedPath}/call`, read), 403)
  const source = await admin("GET", `${base}/source`)
  assert.equal(list(field(source.body, "installations"))[0]?.digest, updated.approvedDigest)
  status(await admin("PUT", base, { ...updated, expectedRevision: 2, expectedAudienceRevision: undefined, release: null }), 200)
  await configure([binding])
  beforeResponse = async () => status(await den.setFeature(orgId, "openworkModules", false), 200)
  status(await admin("PUT", base, install), 403)
  beforeResponse = undefined
  status(await den.setFeature(orgId, "openworkModules", true), 200)
  assert.deepEqual(field((await admin("GET", `${base}/source`)).body, "installations"), [])
  status(await admin("PUT", base, install), 200)
  status(await user("POST", `${base}/${id}/4/${install.approvedDigest}/call`, write), 409)
  assert.equal(received.length, 7)

  const stored = await db.$primary.select().from(reservations)
  assert.equal(stored.length, 3)
  const evidence = JSON.stringify(stored) + await den.auditStorageText()
  for (const secret of [input.name, write.request, output, token, member.token, "reviewedNotebook"]) {
    assert.ok(!evidence.includes(secret))
  }
  status(await admin("DELETE", "/v1/org", { confirmation: "Service team" }), 200)
  assert.deepEqual(await db.$primary.select().from(installations), [])
  assert.deepEqual(await db.$primary.select().from(reservations), [])
})
