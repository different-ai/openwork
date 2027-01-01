import assert from "node:assert/strict"
import { test } from "node:test"
import { ExtensionWriteReservationsTable } from "@openwork-ee/den-db/schema"
import { actionFor, protocol } from "@openwork/module-host/backend"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceEndpoint, workspaceOperation, workspaceResult } from "@openwork/types/extension-workspace"
import { bootDen, field, summary, text, type Call, type Member } from "./harness.js"

const base = "/v1/org/extensions"
const exchangePath = "/v1/computer-services/exchange"
const id = "workspace-control-fixture"
const name = "checkWorkspace"
const collection = "notes"
const action = actionFor(id, name)
const firstToken = "1".repeat(64)
const nextToken = "2".repeat(64)
const forgedToken = "3".repeat(64)
const savedNote = "fixture workspace data must remain in Den"

async function reviewedRelease(organizationId: string, token: string, revision: string) {
  const verifier = await sha256(`openwork.computer.v1\n${organizationId}\n${id}\n${token}`)
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    format: 1, id, name: "Workspace control", version: `${revision}.0.0`, requiredPermissions: [], permissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.share"],
    client: { abi: 1, code, sha256: await sha256(code) },
    backend: {
      binding: `computer-${verifier.slice(0, 48)}`,
      descriptor: { protocol, id, revision, functions: [{
        name, description: "Check workspace access", tool: false, permissions: [],
        input: {
          type: "object", properties: { workspaceId: { type: "string" }, collection: { const: collection } },
          required: ["workspaceId", "collection"], additionalProperties: false,
        },
        output: { type: "string" },
      }] },
    },
  })
  return { release, approvedDigest: await extensionDigest(release) }
}

function status(response: Call, expected: number) {
  assert.equal(response.status, expected, summary(response))
}

function hostDenied(response: Call) {
  status(response, 401)
  assert.deepEqual(response.body, { error: "unauthorized" })
}

test("an approved computer relays only authorized workspace control calls and loses stale grants", { timeout: 90_000 }, async t => {
  const den = await bootDen({ http: true, env: { DEN_DEPLOYMENT: "self_hosted", GATEWAY_ENABLED: "false", DEN_EXTENSION_BINDINGS_FILE: "" } })
  t.after(() => den.close())
  const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Owner"), "Fixture org")
  const editor = await den.newMember(owner, orgId, "Fixture Editor")
  const viewer = await den.newMember(owner, orgId, "Fixture Viewer")
  const admin = den.as(owner, orgId)
  const member = den.as(editor, orgId)
  const workspaceId = crypto.randomUUID()
  const input = { workspaceId, collection }
  const invocation = { action, request: crypto.randomUUID(), input }
  const initial = await reviewedRelease(orgId, firstToken, "1")
  const upgraded = await reviewedRelease(orgId, nextToken, "2")
  const firstPath = `${base}/${id}/1/${initial.approvedDigest}`
  const nextPath = `${base}/${id}/2/${upgraded.approvedDigest}`
  const install = { ...initial, organizationId: orgId, id, expectedRevision: 0, audience: { mode: "everyone" } }
  const exchange = (token: string | null, digest = initial.approvedDigest, reply?: { id: string; result: string }) =>
    den.request(token, "POST", exchangePath, { body: { organizationId: orgId, extensionId: id, digest, reply } })
  const run = (actor: Member, path = firstPath, args = invocation) => den.as(actor, orgId)("POST", `${path}/call`, args)
  const workspace = async (actor: Member, op: object, path = firstPath) => {
    const operation = workspaceOperation.parse({ workspaceId, ...op })
    const response = await den.as(actor, orgId)("POST", path + workspaceEndpoint(operation), { memberId: actor.memberId, operation })
    status(response, 200)
    return workspaceResult.parse(response.body)
  }
  const sync = async (actor: Member, path = firstPath) => {
    const result = await workspace(actor, { op: "sync", present: false }, path)
    assert.ok(result.kind === "sync" && result.snapshot)
    return result.snapshot
  }
  const setMemberFeature = (key: "openworkModules" | "computers", value: boolean | null) =>
    den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/members/${editor.memberId}/capabilities`, { capabilities: { [key]: value } })
  const claim = async (token: string, digest: string, revision: number) => {
    const response = await exchange(token, digest)
    status(response, 200)
    assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/)
    const job = field(response.body, "job")
    const jobId = text(field(job, "id"), "control job id")
    assert.match(jobId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert.deepEqual(response.body, { job: { id: jobId, call: {
      protocol, id, revision: String(revision), name, requestId: invocation.request, input, permissions: [],
      actor: { organizationId: orgId, installationId: id, memberId: editor.memberId, actorId: editor.memberId, kind: "person" },
      workspace: { id: workspaceId, installationRevision: revision, collection, permissions: ["create"], rows: [], write: false },
    } } })
    for (const secret of [owner.token, editor.token, firstToken, nextToken, savedNote]) assert.ok(!response.text.includes(secret))
    return jobId
  }
  const reply = async (token: string, digest: string, jobId: string, result: string) => {
    const response = await exchange(token, digest, { id: jobId, result })
    status(response, 200)
    assert.deepEqual(response.body, { job: null })
  }

  status(await den.setFeature(orgId, "computers", true), 200)
  status(await den.setFeature(orgId, "openworkModules", false), 200)
  status(await admin("PUT", base, install), 404)
  hostDenied(await exchange(firstToken))
  status(await den.setFeature(orgId, "openworkModules", true), 200)
  status(await member("PUT", base, install), 403)
  hostDenied(await exchange(firstToken))
  status(await admin("PUT", base, { ...install, approvedDigest: upgraded.approvedDigest }), 400)
  status(await admin("PUT", base, install), 200)
  status(await admin("PUT", base, install), 409)
  hostDenied(await exchange(null))
  hostDenied(await exchange(owner.token))
  hostDenied(await exchange(forgedToken))
  status(await member("GET", firstPath), 200)

  await workspace(owner, { op: "create", name: "Fixture workspace" })
  await workspace(owner, { op: "put", collection, id: crypto.randomUUID(), expected: 0, data: { text: savedNote } })
  const rows = (await sync(owner)).rows
  assert.equal(rows.length, 1)
  status(await run(editor), 403)
  for (const { email, role } of [{ email: viewer.email, role: "viewer" }, { email: editor.email, role: "editor" }]) {
    await workspace(owner, { op: "share", role, email, revision: (await sync(owner)).revision })
  }
  status(await run(viewer), 403)
  status(await run(editor, firstPath, { ...invocation, input: { ...input, collection: "other" } }), 400)

  status(await setMemberFeature("openworkModules", false), 200)
  status(await run(editor), 404)
  status(await setMemberFeature("openworkModules", null), 200)
  status(await setMemberFeature("computers", false), 200)
  const [disabled, idle] = await Promise.all([run(editor), exchange(firstToken)])
  assert.ok([403, 502].includes(disabled.status), summary(disabled))
  status(idle, 200)
  assert.deepEqual(idle.body, { job: null })
  status(await setMemberFeature("computers", null), 200)
  status(await den.setFeature(orgId, "computers", false), 200)
  hostDenied(await exchange(firstToken))
  status(await den.setFeature(orgId, "computers", true), 200)

  const firstCall = run(editor)
  const firstJob = await claim(firstToken, initial.approvedDigest, 1)
  hostDenied(await exchange(forgedToken, initial.approvedDigest, { id: firstJob, result: "forged result" }))
  status(await exchange(firstToken, initial.approvedDigest, { id: firstJob, result: firstToken }), 400)
  await reply(firstToken, initial.approvedDigest, firstJob, "approved result")
  const completed = await firstCall
  status(completed, 200)
  assert.deepEqual(completed.body, { result: "approved result" })

  const repeated = run(editor)
  const secondJob = await claim(firstToken, initial.approvedDigest, 1)
  assert.notEqual(secondJob, firstJob)
  await reply(firstToken, initial.approvedDigest, firstJob, "replayed result")
  await reply(firstToken, initial.approvedDigest, secondJob, "fresh result")
  const repeatedResult = await repeated
  status(repeatedResult, 200)
  assert.deepEqual(repeatedResult.body, { result: "fresh result" })
  assert.deepEqual((await sync(owner)).rows, rows)

  const pending = run(editor)
  const pendingJob = await claim(firstToken, initial.approvedDigest, 1)
  await workspace(owner, { op: "revoke", memberId: editor.memberId, revision: (await sync(owner)).revision })
  await reply(firstToken, initial.approvedDigest, pendingJob, "revoked result")
  const revoked = await pending
  status(revoked, 403)
  assert.ok(!revoked.text.includes("revoked result"))

  status(await admin("PUT", base, { ...upgraded, organizationId: orgId, id, expectedRevision: 1, expectedAudienceRevision: 1 }), 200)
  hostDenied(await exchange(firstToken))
  hostDenied(await exchange(firstToken, upgraded.approvedDigest))
  status(await run(editor), 409)
  status(await member("GET", nextPath), 200)
  assert.deepEqual((await sync(owner, nextPath)).rows, rows)
  await workspace(owner, { op: "share", role: "editor", email: editor.email, revision: (await sync(owner, nextPath)).revision }, nextPath)
  const nextCall = run(editor, nextPath)
  const nextJob = await claim(nextToken, upgraded.approvedDigest, 2)
  await reply(nextToken, upgraded.approvedDigest, nextJob, "rotated result")
  const rotated = await nextCall
  status(rotated, 200)
  assert.deepEqual(rotated.body, { result: "rotated result" })

  const { db } = await import("../../src/db.js")
  assert.deepEqual(await db.$primary.select().from(ExtensionWriteReservationsTable), [])
  status(await admin("PUT", base, { organizationId: orgId, id, release: null, approvedDigest: upgraded.approvedDigest, expectedRevision: 2 }), 200)
  hostDenied(await exchange(nextToken, upgraded.approvedDigest))
  status(await run(editor, nextPath), 409)
})
