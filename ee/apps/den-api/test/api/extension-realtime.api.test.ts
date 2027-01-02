import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { AuthUserTable, ExtensionWorkspaceMemberTable as members } from "@openwork-ee/den-db/schema"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { guestRead, applyWorkspacePatch, workspaceResult, type LiveRead } from "@openwork/types/extension-workspace"
import { bootDen, startFakeHttpServer, type Member } from "./harness.js"
import { control, sign, ticket, validate } from "../../src/modules/workspace-ticket.js"

test("Den signs only an authorized scope and projects nested decision changes before sending a patch", async t => {
  const key = randomBytes(32).toString("hex")
  const viewer = randomUUID()
  const people: { viewer: string; subject?: string; idle: boolean; editing?: string }[] = []
  const service = await startFakeHttpServer((req, _body, res) => {
    const input = validate(key, req.headers.authorization?.slice(7) ?? "", control)
    assert.ok(input)
    res.writeHead(input.op === "invalidate" ? 204 : 200, { "content-type": "application/json" })
    res.end(input.op === "roster" ? JSON.stringify(people) : undefined)
  })
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", OPENWORK_WORKSPACE_ROOM_URL: service.url, OPENWORK_WORKSPACE_ROOM_KEY: key } })
  const { stopWakes } = await import("../../src/modules/workspace-wakes.js")
  t.after(async () => { await stopWakes(); await den.close(); await service.close() })
  const { db } = await import("../../src/db.js")
  const { owner, orgId } = await den.createOrg(await den.signUp("Host"), "Team")
  const editor = await den.newMember(owner, orgId, "Editor")
  const outside = await den.newMember(owner, orgId, "Outside")
  const code = "export default () => ({features:{}})"
  const release = extensionRelease.parse({
    id: "approvals", version: "1.0.0", name: "Approvals", format: 1, permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.share", "workspace.presence", "workspace.guests", "workspace.app"],
    client: { abi: 1, code, sha256: await sha256(code), guest: { abi: 1, code, sha256: await sha256(code) } },
  })
  const digest = await extensionDigest(release)
  const root = "/v1/org/extensions"
  const audience = { mode: "members", members: [owner.memberId, editor.memberId] }
  const admin = den.as(owner, orgId)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  assert.equal((await admin("PUT", root, {
    organizationId: orgId, expectedRevision: 0, id: release.id, release, approvedDigest: digest, audience,
  })).status, 200)
  const workspaceId = randomUUID()
  const url = root + "/approvals/1/" + digest + "/workspaces"
  const write = (operation: object, user = owner) => den.as(user, orgId)("POST", url, {
    memberId: user.memberId, operation: { workspaceId, ...operation },
  })
  const read = (user: Member, live: LiveRead = { v: 1 }, space: string = workspaceId, memberId = user.memberId) =>
    den.as(user, orgId)("POST", url + "/read", { memberId, operation: { op: "sync", workspaceId: space, present: true }, live })
  const watch = async (user: Member, live: LiveRead = { v: 1 }) => {
    const call = await read(user, live)
    assert.equal(call.status, 200)
    const result = workspaceResult.parse(call.body)
    assert.ok(result.kind === "sync" && result.live && result.layout, "missing V1 subscription")
    const grant = validate(key, result.live.proof, ticket)
    assert.ok(grant && grant.challenge === live.challenge && grant.audience === "member")
    assert.ok(!JSON.stringify(grant).includes(user.memberId) && !call.text.includes(user.token))
    assert.equal(new URL(result.live.url).search, "")
    return { result, grant, known: { revision: result.revision, layout: result.layout, presence: result.presence } }
  }
  assert.equal((await write({ op: "create", name: "Reviews" })).status, 200)
  assert.equal((await read(editor)).status, 403)
  assert.equal((await read(outside)).status, 403)
  assert.equal((await read(owner, { v: 1 }, viewer)).status, 403)
  assert.equal((await read(owner, { v: 1 }, workspaceId, editor.memberId)).status, 403)
  const share = { op: "share", revision: 1, email: editor.email, role: "editor" }
  assert.equal((await write(share)).status, 200)
  const item = { op: "put", id: randomUUID(), collection: "requests", parent: ["teams", "design"], expected: 0, data: { status: "pending" } }
  const privateNote = { ...item, id: randomUUID(), collection: "costs", data: { text: "private" } }
  assert.equal((await write(item)).status, 200)
  assert.equal((await write(privateNote)).status, 200)
  const { dbQueryCounter } = await import("../../src/observability/db-query-count.js")
  const observe = dbQueryCounter.logQuery
  let lockedReads = 0
  dbQueryCounter.logQuery = (query, params) => {
    if (/from .(member|extension_installations|extension_workspace|extension_workspace_member). .*for share/i.test(query)) lockedReads++
    observe(query, params)
  }
  const before = await watch(editor).finally(() => { dbQueryCounter.logQuery = observe })
  assert.equal(lockedReads, 2, "the direct reader needs one locked installation check and one locked resource check")
  assert.ok(before.result.snapshot)
  const challenge = randomUUID()
  const connection = randomUUID()
  const viewing = await watch(owner, { v: 1, connection, challenge, editing: privateNote.id, typing: true })
  assert.ok(viewing.grant.presence?.editing)
  assert.ok(viewing.result.online.includes(owner.memberId), "a newly joined participant sees their own seat immediately")
  people.push({ viewer: viewing.grant.viewer, subject: viewing.grant.subject, idle: false, editing: viewing.grant.presence.editing })
  const blur = await watch(owner, { v: 1, connection })
  assert.deepEqual(blur.result.activity, [{ memberId: owner.memberId, idle: false }], "exclude the current tab's outdated hint")
  const otherTab = await watch(owner, { v: 1, connection: randomUUID(), challenge })
  assert.notEqual(otherTab.grant.subject, viewing.grant.subject)
  assert.equal(otherTab.grant.viewer, viewing.grant.viewer)
  assert.equal(otherTab.result.activity?.[0].editing, privateNote.id, "the other tab is still editing")
  people.push({ viewer: viewing.grant.viewer, idle: true, subject: otherTab.grant.subject })
  assert.notEqual(viewing.grant.subject, before.grant.subject)
  assert.equal(viewing.grant.topic, before.grant.topic)
  const decision = { ...item, expected: 3, data: { status: "approved" } }
  const race = await Promise.all([write(decision, editor), write(decision)])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  const after = await watch(editor, { v: 1, known: before.known, challenge })
  assert.equal(after.result.snapshot, undefined)
  assert.ok(after.result.patch)
  assert.deepEqual(after.result.activity, [
    { memberId: owner.memberId, idle: false, editing: privateNote.id, typing: false },
    { memberId: editor.memberId, idle: false },
  ])
  assert.ok(after.result.presence)
  const unchanged = await watch(editor, { v: 1, known: after.known, challenge })
  assert.equal(unchanged.result.patch?.retainPresence, true)
  assert.equal(unchanged.result.presence, after.result.presence)
  assert.deepEqual(unchanged.result.online, [])
  assert.equal(unchanged.result.activity, undefined)
  people[0].idle = true
  const changed = await watch(editor, { v: 1, known: after.known, challenge })
  assert.notEqual(changed.result.presence, after.result.presence)
  assert.equal(changed.result.patch?.retainPresence, undefined)
  assert.deepEqual(changed.result.online, [editor.memberId])
  people[0].idle = false
  const merged = applyWorkspacePatch(before.result.snapshot, after.result.revision, after.result.patch)
  assert.equal(merged?.rows[0].data.status, "approved")
  assert.ok(!JSON.stringify(after.result.patch).includes("private"))
  assert.equal((await write({
    op: "grant", revision: 5, email: editor.email, resources: [
      { path: ["data", "teams", "design", "requests"], access: "viewer" }, { path: ["people"], access: "viewer" },
    ],
  })).status, 200)
  const limited = await watch(editor, { v: 1, known: after.known, editing: privateNote.id })
  assert.equal(limited.result.patch, undefined)
  assert.deepEqual(limited.result.snapshot?.rows.map(row => row.id), [item.id])
  assert.ok(!JSON.stringify(limited.result).includes(privateNote.id))
  assert.deepEqual(limited.result.activity, [{ memberId: owner.memberId, idle: false }])
  assert.equal(limited.grant.presence?.editing, undefined)
  assert.equal((await watch(editor, { v: 1, editing: item.id })).grant.presence?.editing, undefined)
  assert.equal((await write({ ...decision, expected: 5 }, editor)).status, 403)
  const recovered = await watch(editor, { v: 1, known: { ...limited.known, revision: 99 } })
  assert.ok(recovered.result.snapshot)
  const rows = await db.select().from(members).where(eq(members.workspaceId, workspaceId))
  assert.ok(rows.every(row => !row.seenAt))
  const legacy = await admin("POST", url + "/read", { memberId: owner.memberId, operation: { op: "sync", workspaceId, present: false } })
  assert.equal(legacy.status, 200)
  assert.ok(!("live" in workspaceResult.parse(legacy.body)))
  people.length = 0
  const pulse = await admin("POST", url + "/read", { memberId: owner.memberId, operation: { op: "sync", workspaceId, present: true } })
  assert.equal(pulse.status, 200)
  assert.ok(!("legacyUntil" in workspaceResult.parse(pulse.body)))
  // MySQL may round a timestamp with no fractional seconds up to the next second.
  await db.update(members).set({ seenAt: new Date(Math.ceil(Date.now() / 1000) * 1000 + 1000) }).where(eq(members.memberId, owner.memberId))
  const mixed = await watch(editor, { v: 1, challenge })
  assert.ok(mixed.result.online.includes(owner.memberId))
  assert.ok(mixed.result.legacyUntil && mixed.result.legacyUntil <= Date.now() + 30_000,
    "expected heartbeat remaining <= 30s, got " + (Number(mixed.result.legacyUntil) - Date.now()) + "ms")
  await db.update(members).set({ seenAt: new Date(Date.now() - 35_000) }).where(eq(members.memberId, owner.memberId))
  const quiet = await watch(editor, { v: 1, challenge, known: mixed.known })
  assert.ok(!quiet.result.online.includes(owner.memberId))
  assert.equal(quiet.result.legacyUntil, undefined)
  assert.ok(!quiet.result.patch?.retainPresence)
  assert.equal((await write({ op: "revoke", revision: 6, memberId: editor.memberId })).status, 200)
  assert.equal((await read(editor, { v: 1, challenge })).status, 403)
  assert.equal(validate(key, sign(key, before.grant), control), null)
  const guest = await den.signUp("Visitor")
  await db.update(AuthUserTable).set({ emailVerified: true }).where(eq(AuthUserTable.id, normalizeDenTypeId("user", guest.userId)))
  assert.equal((await write({
    op: "inviteApp", revision: 7, email: guest.email, expiresIn: "7d",
    resources: [{ path: ["data", "teams", "design", "requests"], access: "viewer" }],
  })).status, 200)
  const link = (await watch(owner)).result.snapshot!.guests[0]
  const path = "/v1/me/extension-shares/" + link.id + "/read?live=1"
  const openGuest = (suffix = "", member = guest) => den.request(member.token, "POST", path + suffix)
  assert.equal((await openGuest("", outside)).status, 403)
  const first = guestRead.parse((await openGuest()).body)
  assert.deepEqual(first.page?.rows.map(row => row.id), [item.id])
  assert.ok(first.live?.until && first.live.until <= Date.parse(link.expiresAt))
  const proof = validate(key, first.live.proof, ticket)
  assert.ok(proof && proof.audience === "guest" && proof.presence === undefined)
  assert.notEqual(proof.subject, viewing.grant.subject)
  const next = guestRead.parse((await openGuest("&after=" + first.cursor + "&challenge=" + challenge)).body)
  assert.ok(!next.page && next.live)
  assert.equal(validate(key, next.live.proof, ticket)?.challenge, challenge)
  assert.equal((await write({ op: "withdraw", revision: 8, id: link.id })).status, 200)
  assert.equal((await openGuest("&challenge=" + randomUUID())).status, 403)

  const replacement = extensionRelease.parse({ ...release, version: "2.0.0" })
  const replacementDigest = await extensionDigest(replacement)
  assert.equal((await admin("PUT", root, {
    organizationId: orgId, id: replacement.id, release: replacement, approvedDigest: replacementDigest,
    expectedRevision: 1, expectedAudienceRevision: 1,
  })).status, 200)
  const stale = await read(owner, { v: 1, challenge })
  assert.equal(stale.status, 403)
  assert.deepEqual(stale.body, { error: "workspace_update_required" })
  assert.deepEqual((await read(outside)).body, { error: "workspace_denied" })
  const newReader = await admin("POST", root + "/approvals/2/" + replacementDigest + "/workspaces/read", {
    memberId: owner.memberId, operation: { op: "sync", workspaceId, present: true }, live: { v: 1 },
  })
  assert.equal(newReader.status, 200)
  const renewed = workspaceResult.parse(newReader.body)
  assert.ok(renewed.kind === "sync" && renewed.live && renewed.snapshot)
  const bound = validate(key, renewed.live.proof, ticket)
  assert.ok(bound && bound.subject !== viewing.grant.subject && bound.room === viewing.grant.room)
  assert.equal(renewed.snapshot.rows.find(row => row.id === item.id)?.data.status, "approved")
})
