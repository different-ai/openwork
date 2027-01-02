import assert from "node:assert/strict"
import { readFileSync, writeSync } from "node:fs"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { verifyExtensionRelease } from "@openwork/types/extensions"
import {
  guestOpen, guestRead, pathOf, permits, workspaceEndpoint, workspaceGuestView, workspaceOperation, workspaceResult,
} from "@openwork/types/extension-workspace"
import { scenario } from "../../../../../packages/cli/src/extension-rehearsal.ts"
import { bootDen, type Member } from "./harness.js"
import { gatewayFixtureEnv, stubPublicModelCatalog } from "./gateway-fixture.js"

let step = "setup"
async function verify() {
  const input = JSON.parse(readFileSync(0, "utf8"))
  assert.match(input.digest, /^[0-9a-f]{64}$/)
  const release = await verifyExtensionRelease(input.release, input.digest)
  const { shared, other, edit, workspaceId, resources, expected } = scenario(release, input.fixture)
  assert.ok(!release.backend)
  const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
  const restore = stubPublicModelCatalog()
  try {
    const { owner, orgId } = await den.createOrg(await den.signUp("Workspace owner"), "Local rehearsal")
    const editor = await den.newMember(owner, orgId, "Workspace editor")
    const viewer = await den.newMember(owner, orgId, "Workspace viewer")
    const visitor = await den.signUp("External reviewer")
    const admin = den.as(owner, orgId)
    assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
    step = "install"
    const root = "/v1/org/extensions"
    const id = release.id
    const audience = { mode: "members", members: [owner.memberId, editor.memberId, viewer.memberId] }
    const request = { organizationId: orgId, id, approvedDigest: input.digest, release }
    const installed = await admin("PUT", root, { ...request, expectedRevision: 0, audience })
    assert.deepEqual(installed.body, { revision: 1 })
    const pin = root + "/" + id + "/1/" + input.digest
    assert.equal((await admin("GET", pin)).status, 200)
    const call = (user: Member, operation: object) => den.as(user, orgId)("POST",
      pin + workspaceEndpoint(workspaceOperation.parse(operation)), { memberId: user.memberId, operation })
    const sync = { op: "sync", workspaceId, present: false }
    async function open(member = owner) {
      const result = workspaceResult.parse((await call(member, sync)).body)
      assert.ok(result.kind === "sync" && result.snapshot)
      return result.snapshot
    }
    async function amend(operation: object) {
      const revision = (await open()).revision
      assert.equal((await call(owner, { ...operation, revision, workspaceId })).status, 200)
    }
    step = "members"
    assert.equal((await call(owner, { op: "create", name: "Field notes", workspaceId })).status, 200)
    for (const row of [shared, other]) assert.equal((await call(owner, row)).status, 200)
    await amend({ op: "share", email: editor.email, role: "editor" })
    await amend({ op: "share", email: viewer.email, role: "viewer" })
    for (const [index, member] of [owner, editor, viewer].entries()) {
      const before = await open(member)
      const record = before.rows.find(row => row.id === shared.id)
      const role = expected.roles[index]
      assert.ok(role && record && role.shared)
      assert.equal(before.rows.some(row => row.id === other.id), role.private)
      const result = await call(member, { ...shared, expected: record.revision, data: member === editor ? edit : shared.data })
      assert.equal(result.status, role.edit ? 200 : 403)
    }
    assert.deepEqual((await open()).rows.find(row => row.id === shared.id)?.data, edit)
    step = "guest"
    if (expected.guest === "disabled") {
      const revision = (await open()).revision
      const attempt = { op: "invite", workspaceId, revision, collection: shared.collection, email: visitor.email }
      assert.equal((await call(owner, attempt)).status, 403)
      assert.deepEqual((await open()).guests, [])
    } else {
      const app = expected.guest === "app"
      const invitation = app ? { op: "inviteApp", email: visitor.email, resources, expiresIn: "1d" }
        : { op: "invite", email: visitor.email, collection: shared.collection }
      const preview = workspaceResult.parse((await call(owner, {
        op: "previewGuest", workspaceId, revision: (await open()).revision, invitation,
      })).body)
      assert.ok(preview.kind === "guestPreview")
      assert.deepEqual((await open()).guests, [])
      await amend(invitation)
      const [link] = (await open()).guests
      assert.ok(link)
      const { db } = await import("../../src/db.js")
      await db.update(AuthUserTable).set({ emailVerified: true }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", visitor.userId)))
      const visit = (path: string, body?: object) =>
        den.request(visitor.token, "POST", "/v1/me/extension-shares/" + link.id + "/" + path, { body })
      if (app) {
        const guest = guestOpen.parse((await visit("app")).body)
        assert.equal(guest.program.sha256, release.client?.guest?.sha256)
      }
      const route = app ? "read" : "view"
      const reply = await visit(route)
      const rows = app ? guestRead.parse(reply.body).page?.rows : workspaceGuestView.parse(reply.body).rows
      const role = expected.roles[3]
      assert.ok(role && rows)
      assert.deepEqual(rows.map(({ id, data }) => ({ id, data })), preview.preview.page.rows.map(({ id, data }) => ({ id, data })))
      assert.equal(rows.some(row => row.id === shared.id), role.shared)
      assert.equal(rows.some(row => row.id === other.id), role.private)
      const snapshot = await open()
      for (const row of [other, shared]) {
        const record = snapshot.rows.find(item => item.id === row.id)
        assert.ok(record)
        const response = await visit("change", { op: "update", id: row.id, expected: record.revision, data: shared.data })
        assert.equal(response.status, permits(resources, pathOf(row), "update") ? 200 : 403)
      }
      await amend({ op: "withdraw", id: link.id })
      assert.equal((await visit(route)).status, 403)
    }
    step = "assistant"
    const revision = (await open()).revision
    const question = { op: "send", workspaceId, revision, model: "gwm_unavailable", message: "What was recorded?" }
    assert.equal((await call(owner, question)).status, 403)
    assert.equal((await open()).pending, null)
    step = "revocation"
    await amend({ op: "revoke", memberId: editor.memberId })
    assert.equal((await call(editor, sync)).status, 403)
    assert.equal((await call(editor, { ...shared, id: crypto.randomUUID() })).status, 403)
    step = "recovery"
    const before = await open()
    const wrong = { ...request, approvedDigest: "0".repeat(64), expectedRevision: 1, expectedAudienceRevision: 1 }
    assert.equal((await admin("PUT", root, wrong)).status, 400)
    assert.equal((await admin("GET", pin)).status, 200)
    assert.deepEqual((await open()).rows, before.rows)
    step = "cleanup"
  } finally {
    restore()
    await den.close()
  }
  return input.digest
}

try {
  writeSync(3, await verify())
} catch {
  writeSync(3, step)
  process.exitCode = 1
}
