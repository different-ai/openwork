import assert from "node:assert/strict"
import { test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, ExtensionWorkspaceGuestTable as guests, MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, extensionImpact, extensionRelease, extensionSourceCatalog, sha256 } from "@openwork/types/extensions"
import { workspaceEndpoint, workspaceGuestView, workspaceOperation, workspaceResult } from "@openwork/types/extension-workspace"
import { bootDen, summary, type Member } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, memberGatewayKey, stubPublicModelCatalog } from "./gateway-fixture.js"

test("two people share records and an agent, while a guest sees one collection until access ends", async t => {
  t.after(stubPublicModelCatalog())
  const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud" } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Meeting host"), "Studio")
  const editor = await den.newMember(owner, orgId, "Note taker")
  const viewer = await den.newMember(owner, orgId, "Observer")
  const excluded = await den.newMember(owner, orgId, "Excluded")
  const guest = await den.signUp("Visitor")
  const wrong = await den.signUp("Stranger")
  const foreign = await den.createOrg(await den.signUp("Other host"), "Other")
  const { db } = await import("../../src/db.js")
  async function verify(userId: string, emailVerified: boolean) {
    await db.update(AuthUserTable).set({ emailVerified }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", userId)))
  }
  const root = "/v1/org/extensions"
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    name: "Meetings", id: "meetings", format: 1, version: "1.0.0", permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.presence", "workspace.share", "workspace.guests", "workspace.agent"],
    client: { abi: 1, code, sha256: await sha256(code) },
  })
  const approvedDigest = await extensionDigest(release)
  const audience = { mode: "members", members: [owner.memberId, editor.memberId, viewer.memberId] }
  const install = { organizationId: orgId, expectedRevision: 0, id: release.id, release, approvedDigest, audience }
  const admin = den.as(owner, orgId)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const installed = await admin("PUT", root, install)
  assert.equal(installed.status, 200, summary(installed))
  const url = root + "/meetings/1/" + approvedDigest
  const endpoint = (input: object) => workspaceEndpoint(workspaceOperation.parse(input))
  const call = (member: Member, operation: object, org = orgId) =>
    den.as(member, org)("POST", url + endpoint(operation), { memberId: member.memberId, operation })
  async function ok(member: Member, operation: object) {
    const answer = await call(member, operation)
    assert.equal(answer.status, 200, summary(answer))
    return workspaceResult.parse(answer.body)
  }
  const workspaceId = crypto.randomUUID()
  const sync = { op: "sync", workspaceId, present: true }
  async function open(member: Member) {
    const snapshot = await ok(member, sync)
    assert.ok(snapshot.kind === "sync" && snapshot.snapshot)
    return snapshot.snapshot
  }
  const amend = async (operation: object) => ok(owner, { ...operation, workspaceId, revision: (await open(owner)).revision })
  assert.equal((await call(excluded, { op: "list" })).status, 403)
  assert.equal((await admin("POST", url + "/workspaces/read", { memberId: editor.memberId, operation: { op: "list" } })).status, 403)
  for (const path of ["/workspaces/read", "/workspaces/turns"]) {
    const wrongRoute = await admin("POST", url + path, {
      memberId: owner.memberId, operation: { op: "create", name: "Private", workspaceId },
    })
    assert.equal(wrongRoute.status, 400)
  }
  await ok(owner, { op: "create", name: "Design review", workspaceId })
  const directory = await ok(owner, { op: "people", workspaceId })
  assert.ok(directory.kind === "people")
  assert.deepEqual(new Map(directory.people.map(person => [person.memberId, person.assigned])),
    new Map([[editor.memberId, true], [viewer.memberId, true], [excluded.memberId, false]]))
  assert.equal((await call(editor, { op: "people", workspaceId })).status, 403)
  assert.equal((await call(editor, sync)).status, 403)
  assert.deepEqual(await ok(editor, { op: "list" }), { kind: "index", spaces: [] })
  assert.equal((await den.setFeature(foreign.orgId, "openworkModules", true)).status, 200)
  assert.equal((await den.as(foreign.owner, foreign.orgId)("PUT", root, {
    ...install, organizationId: foreign.orgId, audience: { mode: "everyone" },
  })).status, 200)
  assert.equal((await call(foreign.owner, sync, foreign.orgId)).status, 403)
  for (const email of [foreign.owner.email, excluded.email]) {
    assert.equal((await call(owner, { op: "share", workspaceId, revision: 1, email, role: "editor" })).status, 400)
  }
  await amend({ op: "share", email: editor.email, role: "editor" })
  await amend({ op: "share", email: viewer.email, role: "viewer" })
  await open(viewer)
  const tabs = await Promise.all(Array.from({ length: 6 }, () => open(editor)))
  assert.ok(tabs.every(tab => tab.revision === tabs[0].revision))
  const audiencePath = root + "/meetings/audience"
  const select = (expectedAudienceRevision: number, members: string[]) => admin("PUT", audiencePath, {
    organizationId: orgId, approvedDigest, expectedRevision: 1, expectedAudienceRevision, audience: { mode: "members", members },
  })
  assert.equal((await select(1, [owner.memberId, viewer.memberId])).status, 200)
  assert.equal((await call(editor, sync)).status, 403)
  assert.ok(!(await open(owner)).members.some(member => member.memberId === editor.memberId))
  assert.equal((await select(2, audience.members)).status, 200)
  const membership = eq(MemberTable.id, normalizeDenTypeId("member", viewer.memberId))
  await db.update(MemberTable).set({ joinedAt: null }).where(membership)
  try {
    assert.notEqual((await call(viewer, sync)).status, 200)
    assert.ok(!(await open(owner)).members.some(member => member.memberId === viewer.memberId))
  } finally {
    await db.update(MemberTable).set({ joinedAt: new Date() }).where(membership)
  }
  await open(editor)
  const online = await ok(owner, sync)
  assert.ok(online.kind === "sync" && online.online.includes(editor.memberId) && online.online.includes(viewer.memberId))
  const note = { op: "put", workspaceId, collection: "notes", id: crypto.randomUUID(), expected: 0, data: { text: "Send the deck" } }
  assert.equal((await call(viewer, note)).status, 403)
  const watching = ok(owner, { ...sync, cursor: online.cursor })
  await ok(editor, note)
  const changed = await watching
  assert.ok(changed.kind === "sync" && changed.snapshot && changed.cursor !== online.cursor)
  assert.equal(changed.snapshot.rows[0].id, note.id)
  assert.equal((await call(editor, note)).status, 409)
  const written = (await open(owner)).rows[0]
  assert.equal(written?.by, editor.memberId)
  const update = { ...note, expected: written.revision, data: { text: "Send the deck today" } }
  const race = await Promise.all([call(owner, update), call(editor, update)])
  assert.deepEqual(race.map(item => item.status).sort(), [200, 409])
  await ok(owner, { ...note, id: crypto.randomUUID(), collection: "internal", data: { text: "Internal only" } })
  assert.equal((await call(editor, { op: "share", workspaceId, revision: 3, email: excluded.email, role: "viewer" })).status, 403)
  assert.equal((await call(owner, {
    op: "invite", workspaceId, revision: (await open(owner)).revision, email: excluded.email, collection: "notes",
  })).status, 400)
  const requestLink = { op: "invite", email: guest.email, collection: "notes" }
  const reviewLink = { op: "previewGuest", workspaceId, revision: (await open(owner)).revision, invitation: requestLink }
  assert.equal((await call(editor, reviewLink)).status, 403)
  assert.equal((await call(owner, { ...reviewLink, invitation: { ...requestLink, email: editor.email } })).status, 400)
  const preview = await ok(owner, reviewLink)
  assert.ok(preview.kind === "guestPreview" && preview.preview.mode === "collection")
  assert.equal(preview.preview.email, guest.email)
  assert.equal(preview.preview.sponsor.memberId, owner.memberId)
  assert.equal(preview.preview.revision, reviewLink.revision)
  assert.equal((await open(owner)).guests.length, 0)
  assert.equal(preview.preview.page.rows.length, 1)
  assert.deepEqual(preview.preview.page.creatable, [])
  assert.equal(preview.preview.page.rows[0].canUpdate || preview.preview.page.rows[0].canDelete, false)
  await amend(requestLink)
  const link = (await open(owner)).guests[0]
  assert.ok(link)
  assert.equal((await open(editor)).guests.length, 0)
  const view = (token: string) => den.request(token, "POST", "/v1/me/extension-shares/" + link.id + "/view")
  await verify(guest.userId, false)
  assert.equal((await view(guest.token)).status, 403)
  await verify(guest.userId, true)
  await verify(wrong.userId, true)
  assert.equal((await view(wrong.token)).status, 403)
  const seen = await view(guest.token)
  assert.equal(seen.status, 200, summary(seen))
  assert.deepEqual(workspaceGuestView.parse(seen.body).rows, [{ id: note.id, data: update.data }])
  assert.deepEqual(workspaceGuestView.parse(seen.body).rows, preview.preview.page.rows.map(({ id, data }) => ({ id, data })))
  assert.equal((await call(owner, reviewLink)).status, 409)
  assert.ok(!seen.text.includes("Internal only") && !seen.text.includes(editor.memberId))
  assert.notEqual((await den.as(guest, orgId)("GET", root)).status, 200)
  const liveView = den.request(guest.token, "POST", "/v1/me/extension-shares/" + link.id + "/view?after=" + workspaceGuestView.parse(seen.body).cursor)
  await amend({ op: "withdraw", id: link.id })
  assert.equal((await liveView).status, 403)
  await amend({ op: "invite", email: guest.email, collection: "notes" })
  const nextLink = (await open(owner)).guests[0]
  assert.notEqual(nextLink.id, link.id)
  const readGuest = () => den.request(guest.token, "POST", "/v1/me/extension-shares/" + nextLink.id + "/view")
  assert.equal((await readGuest()).status, 200)
  assert.equal((await select(3, [editor.memberId, viewer.memberId])).status, 200)
  assert.equal((await readGuest()).status, 403)
  assert.equal((await select(4, audience.members)).status, 200)
  assert.equal((await den.setFeature(orgId, "openworkModules", false)).status, 200)
  assert.equal((await readGuest()).status, 403)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  await db.update(guests).set({ expiresAt: new Date(0x6000000000) }).where(eq(guests.id, nextLink.id))
  assert.equal((await readGuest()).status, 403)
  assert.equal((await view(guest.token)).status, 403)

  const aliases = await grantGatewayModels(den, owner, orgId, [editor, owner], ["gpt-6-luna"])
  const model = aliases["gpt-6-luna"]
  const key = await memberGatewayKey(orgId, editor)
  const ownerKey = await memberGatewayKey(orgId, owner)
  assert.notEqual(ownerKey, key)
  let caller = editor
  const original = globalThis.fetch
  let runs = 0
  const pauses = Array.from({ length: 3 }, () => ({
    started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>(),
  }))
  let invalidAssignee = false
  globalThis.fetch = async (resource, options) => {
    if (!String(resource).startsWith(gatewayFixtureEnv.GATEWAY_PUBLIC_BASE_URL + "/api/v1/providers/")) return original(resource, options)
    const expected = caller === owner ? ownerKey : key
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer " + expected)
    const body = String(options?.body)
    assert.ok(body.includes(caller.memberId))
    if (body.includes("Authorized context only")) {
      assert.ok(body.includes("Send the deck today"))
      assert.ok(!body.includes("Internal only") && !body.includes("One action"))
      assert.ok(!body.includes(viewer.memberId))
      return Response.json({ status: "completed", output: [{
        type: "message", content: [{ type: "output_text", text: "The authorized note is visible." }],
      }] })
    }
    if (caller === owner) {
      assert.match(body, /One action/)
      assert.match(body, /Who is following up/)
      assert.ok(!body.includes(key) && !body.includes(ownerKey))
      return Response.json({ status: "completed", output: [{
        type: "message", content: [{ type: "output_text", text: "The note taker will follow up." }],
      }] })
    }
    assert.match(String(options?.body), /Send the deck today/)
    runs++
    const pause = pauses[runs - 2]
    if (pause) {
      pause.started.resolve()
      await pause.finish.promise
    }
    const assignedTo = invalidAssignee ? foreign.owner.memberId : editor.memberId
    const text = JSON.stringify({ reply: "One action", items: [{ text: "Send the deck", assignedTo }] })
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] })
  }
  t.after(() => { globalThis.fetch = original })
  const ask = { op: "send", workspaceId, message: "Find actions", model, collect: "tasks", revision: (await open(owner)).revision }
  assert.equal((await call(viewer, ask)).status, 403)
  for (const path of ["/workspaces/read", "/workspaces"]) {
    const misrouted = await den.as(editor, orgId)("POST", url + path, { memberId: editor.memberId, operation: ask })
    assert.equal(misrouted.status, 400)
  }
  await amend({ op: "share", role: "participant", email: viewer.email })
  const missingGrant = await open(viewer)
  const noModel = await call(viewer, { ...ask, collect: undefined, revision: missingGrant.revision })
  assert.equal(noModel.status, 403, summary(noModel))
  await amend({ op: "share", role: "viewer", email: viewer.email })
  ask.revision = (await open(editor)).revision
  const choices = await ok(editor, { op: "models", workspaceId })
  assert.ok(choices.kind === "models" && choices.models.some(item => item.id === model))
  assert.equal((await call(editor, { ...ask, model: "gwm_unavailable" })).status, 403)
  assert.equal(runs, 0)
  await ok(editor, ask)
  assert.equal((await call(editor, ask)).status, 409)
  assert.equal(runs, 1)
  const after = await open(viewer)
  assert.equal(after.turns[0].by, editor.memberId)
  assert.equal(after.turns[0].reply, "One action")
  assert.equal(after.rows.find(row => row.origin === "agent")?.data.assignedTo, editor.memberId)
  assert.ok(!JSON.stringify(after).includes(key))
  async function interrupt(index: number, change: () => Promise<void>, status: number) {
    const running = call(editor, { ...ask, revision: (await open(editor)).revision })
    await Promise.race([pauses[index].started.promise, running.then(result => assert.fail(summary(result)))])
    try { await change() }
    finally { pauses[index].finish.resolve() }
    assert.equal((await running).status, status)
    assert.equal((await open(owner)).pending, null)
  }
  await interrupt(0, async () => {
    const pending = await open(owner)
    assert.ok(pending.pending)
    assert.equal(pending.pending.by, editor.memberId)
    assert.equal((await call(editor, { ...ask, revision: pending.revision })).status, 409)
    assert.equal(runs, 2)
    const stop = { op: "stop", workspaceId, turnId: pending.pending.id }
    assert.equal((await call(viewer, stop)).status, 403)
    await ok(owner, stop)
    assert.equal((await call(editor, stop)).status, 409)
  }, 409)
  await interrupt(1, async () => {
    await ok(owner, { ...note, id: crypto.randomUUID(), data: { text: "Edited while running" } })
  }, 409)
  await interrupt(2, async () => {
    await amend({ op: "revoke", memberId: editor.memberId })
  }, 403)
  await amend({ op: "share", email: editor.email, role: "participant" })
  const participant = await open(editor)
  assert.equal((await call(editor, { ...ask, revision: participant.revision })).status, 403)
  assert.equal((await call(editor, { ...note, id: crypto.randomUUID() })).status, 403)
  await ok(editor, { ...ask, revision: participant.revision, collect: undefined })
  assert.equal((await open(viewer)).turns.length, 2)
  await amend({ op: "share", email: editor.email, role: "editor" })
  invalidAssignee = true
  assert.equal((await call(editor, { ...ask, revision: (await open(editor)).revision })).status, 502)
  assert.equal((await open(editor)).rows.filter(row => row.origin === "agent").length, 1)
  await amend({ op: "revoke", memberId: editor.memberId })
  assert.equal((await open(owner)).turns.length, 2)
  assert.equal((await call(editor, sync)).status, 403)
  caller = owner
  await amend({ op: "send", message: "Who is following up?", model })
  const continuation = await open(viewer)
  assert.equal(continuation.turns[2].by, owner.memberId)
  assert.equal(continuation.turns[2].reply, "The note taker will follow up.")
  assert.ok(!JSON.stringify(continuation).includes(ownerKey))
  const messages = { path: ["conversation"], access: "viewer" }
  const notesOnly = { path: ["data", "notes"], access: "viewer" }
  await amend({ op: "grant", email: viewer.email, resources: [messages, { path: ["data"], access: "viewer" }] })
  assert.equal((await open(viewer)).turns.length, 0, "prior answers could quote names in the restricted directory")
  await amend({ op: "grant", email: viewer.email, resources: [messages, notesOnly] })
  const restricted = await open(viewer)
  assert.equal(restricted.turns.length, 0)
  assert.ok(!JSON.stringify(restricted).includes("One action"))
  assert.equal((await call(viewer, { op: "models", workspaceId })).status, 403)
  await amend({ op: "agentAccess", resources: [notesOnly] })
  assert.equal((await call(owner, { ...ask, revision: (await open(owner)).revision })).status, 403)
  assert.equal((await open(owner)).pending, null)
  await amend({ op: "send", message: "Authorized context only", model })
  const scoped = await open(viewer)
  assert.equal(scoped.turns.length, 1)
  assert.equal(scoped.turns[0].reply, "The authorized note is visible.")
  await amend({ op: "grant", email: viewer.email, resources: [messages] })
  assert.equal((await open(viewer)).turns.length, 0)
  await amend({ op: "agentAccess", resources: null })
  await amend({ op: "share", role: "viewer", email: viewer.email })
  assert.equal((await den.setFeature(orgId, "openworkModules", false)).status, 200)
  assert.notEqual((await call(owner, sync)).status, 200)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  await amend({ op: "invite", email: guest.email, collection: "notes" })
  const legacy = { ...note, id: crypto.randomUUID(), data: { oldField: "A private older record" } }
  await ok(owner, legacy)
  await ok(owner, { ...note, id: crypto.randomUUID(), collection: "custom", data: { opaque: 1 } })
  const upgradeLink = (await open(owner)).guests[0]
  const workspaceFormats = [{ collection: "notes", fields: [{ name: "text", types: ["string"] }] }]
  const limited = extensionRelease.parse({ ...release, version: "2.0.0", workspacePermissions: ["workspace.read"], workspaceFormats })
  const digest = await extensionDigest(limited)
  const compare = root + "/meetings/impact"
  const candidate = {
    organizationId: orgId, expectedRevision: 1, expectedAudienceRevision: 5,
    previousDigest: approvedDigest, candidateDigest: digest, workspaceFormats,
  }
  assert.equal((await den.as(editor, orgId)("POST", compare, candidate)).status, 403)
  assert.equal((await admin("POST", compare, { ...candidate, organizationId: foreign.orgId })).status, 403)
  for (const change of [{ expectedRevision: 2 }, { expectedAudienceRevision: 4 }, { previousDigest: digest }]) {
    assert.equal((await admin("POST", compare, { ...candidate, ...change })).status, 409)
  }
  const estimate = await admin("POST", compare, candidate)
  assert.equal(estimate.status, 200, summary(estimate))
  const impact = extensionImpact.parse(estimate.body)
  assert.equal(impact.records.incompatible, 1)
  assert.ok(impact.records.compatible > 0)
  assert.ok(impact.records.unchecked > 0)
  assert.deepEqual(impact.invitations, { current: 1, ending: 1, expired: 0, ended: 0 })
  for (const hidden of [legacy.data.oldField, legacy.id, workspaceId, guest.email, upgradeLink.id, code]) {
    assert.ok(!estimate.text.includes(hidden))
  }
  const sameRelease = extensionImpact.parse((await admin("POST", compare, {
    ...candidate, candidateDigest: approvedDigest, workspaceFormats: undefined,
  })).body)
  assert.equal(sameRelease.invitations.ending, 0)
  assert.equal(sameRelease.records.compatible + sameRelease.records.incompatible, 0)
  assert.equal(sameRelease.records.unchecked, impact.records.unchecked + impact.records.compatible + 1)
  assert.notEqual((await admin("PUT", root, {
    ...install, expectedRevision: 1, expectedAudienceRevision: 5, audience: undefined, release: limited, approvedDigest,
  })).status, 200)
  assert.ok((await open(owner)).rows.some(row => row.id === legacy.id))
  assert.equal((await den.request(guest.token, "POST", "/v1/me/extension-shares/" + upgradeLink.id + "/view")).status, 200)
  const result = await admin("PUT", root, {
    ...install, expectedRevision: 1, expectedAudienceRevision: 5, audience: undefined, release: limited, approvedDigest: digest,
  })
  assert.equal(result.status, 200, summary(result))
  assert.equal((await admin("POST", compare, candidate)).status, 409)
  const afterUpdate = extensionImpact.parse((await admin("POST", compare, {
    ...candidate, expectedRevision: 2, previousDigest: digest, candidateDigest: approvedDigest,
  })).body)
  assert.deepEqual(afterUpdate.invitations, { current: 0, ending: 0, expired: 0, ended: 1 })
  const installedAfter = extensionSourceCatalog.parse((await admin("GET", root + "/source")).body)
    .installations.find(item => item.id === release.id)
  assert.ok(installedAfter && installedAfter.audience.mode === "members")
  assert.deepEqual([...installedAfter.audience.members].sort(), [...audience.members].sort())
  assert.equal(installedAfter.audienceRevision, 5)
  assert.equal((await call(owner, sync)).status, 403)
  assert.equal((await den.request(guest.token, "POST", "/v1/me/extension-shares/" + upgradeLink.id + "/view")).status, 403)
  const run = (operation: object) => admin("POST", root + "/meetings/2/" + digest + endpoint(operation), { memberId: owner.memberId, operation })
  const reduced = workspaceResult.parse((await run(sync)).body)
  assert.ok(reduced.kind === "sync" && reduced.snapshot)
  assert.ok(reduced.snapshot.rows.length > 0)
  assert.deepEqual([reduced.online, reduced.snapshot.guests, reduced.snapshot.turns], [[], [], []])
  assert.equal((await run({ op: "create", name: "Try again", workspaceId: crypto.randomUUID() })).status, 403)
  assert.equal((await run(note)).status, 403)
  assert.equal((await run({ op: "models", workspaceId })).status, 403)
  assert.equal((await run({ op: "delete", workspaceId, revision: reduced.revision })).status, 403)
  assert.equal((await admin("PUT", root, {
    ...install, audience: undefined, expectedRevision: 2, expectedAudienceRevision: 5,
  })).status, 200)
  const rollback = (operation: object) => admin("POST", root + "/meetings/3/" + approvedDigest + endpoint(operation), { memberId: owner.memberId, operation })
  const ended = workspaceResult.parse((await rollback({ ...reviewLink, revision: reduced.revision })).body)
  assert.ok(ended.kind === "guestPreview")
  assert.equal(ended.preview.ended, 1)
  assert.equal(ended.preview.replace, undefined)
  assert.ok(ended.preview.page.rows.some(row => row.id === legacy.id && row.data.oldField === legacy.data.oldField))
  await db.update(guests).set({ expiresAt: new Date(0x6000000000) }).where(eq(guests.id, upgradeLink.id))
  const expiredEstimate = extensionImpact.parse((await admin("POST", compare, { ...candidate, expectedRevision: 3 })).body)
  assert.deepEqual(expiredEstimate.invitations, { current: 0, ending: 0, expired: 1, ended: 0 })
  assert.equal((await den.request(guest.token, "POST", "/v1/me/extension-shares/" + upgradeLink.id + "/view")).status, 403)
  assert.equal((await rollback({ op: "delete", workspaceId, revision: reduced.revision })).status, 200)
  assert.equal((await rollback(sync)).status, 403)
})
