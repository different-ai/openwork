import assert from "node:assert/strict"
import { test } from "node:test"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, ExtensionWorkspaceGuestTable as guests, MemberTable, TeamTable, TeamMemberTable, ExtensionInstallationsTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { workspaceEndpoint, guestOpen, guestRead, workspaceOperation, workspaceResult } from "@openwork/types/extension-workspace"
import { bootDen, summary, type Member } from "./harness.js"
import { gatewayFixtureEnv, stubPublicModelCatalog } from "./gateway-fixture.js"

test("an invited app and team can change only their own resources, without organization-wide access", async t => {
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
  const page = "document.title = 'Guest page'"
  const release = extensionRelease.parse({
    name: "Meetings", id: "meetings", format: 1, version: "1.0.0", permissions: [], requiredPermissions: [],
    workspacePermissions: ["workspace.read", "workspace.write", "workspace.presence", "workspace.share", "workspace.guests", "workspace.app", "workspace.agent"],
    client: { abi: 1, code, sha256: await sha256(code), guest: { abi: 1, code: page, sha256: await sha256(page) } },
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
  await ok(owner, { op: "create", name: "Review", workspaceId })
  const otherId = crypto.randomUUID()
  await ok(owner, { op: "create", name: "Secret", workspaceId: otherId })
  const parent = ["projects", "launch"]
  const files = ["data", ...parent, "documents"]
  const doc = { op: "put", workspaceId, id: crypto.randomUUID(), collection: "documents", parent, expected: 0, data: { text: "Brief" } }
  const privateDoc = { ...doc, id: crypto.randomUUID(), data: { text: "Confidential" } }
  const outside = { ...doc, id: crypto.randomUUID(), parent: ["projects", "internal"], data: { text: "Unavailable" } }
  for (const item of [doc, privateDoc, outside]) await ok(owner, item)
  const only = [{ path: [...files, doc.id], access: ["read", "update"] }]
  const partial = [{ path: ["data", ...parent], access: "editor" }, { path: [...files, privateDoc.id], access: "none" }]
  const limited = { op: "grant", email: editor.email, resources: partial }
  await amend(limited)
  const inspection = async (target: Member, recordId?: string) => ({
    op: "explain", workspaceId, revision: (await open(owner)).revision, target: target.memberId, recordId,
  })
  async function explain(target: Member, recordId?: string) {
    const result = await ok(owner, await inspection(target, recordId))
    assert.ok(result.kind === "access")
    return result.report
  }
  assert.equal((await call(editor, await inspection(viewer))).status, 403)
  assert.equal((await call(editor, { op: "teamOptions", workspaceId })).status, 403)
  assert.equal((await call(owner, await inspection(foreign.owner))).status, 400)
  assert.equal((await call(owner, await inspection(editor, crypto.randomUUID()))).status, 409)
  assert.equal((await explain(excluded)).source, "unassigned")
  assert.equal((await explain(viewer)).source, "none")
  assert.equal((await explain(editor, privateDoc.id)).read, 0)
  const details = await explain(editor)
  assert.deepEqual([details.source, details.total, details.read, details.update, details.remove, details.ask, details.assistant],
    ["direct", 3, 1, 1, 1, false, 0])
  const member = await open(editor)
  assert.equal(member.role, "limited")
  assert.deepEqual(member.rows.map(row => row.id), [doc.id])
  assert.deepEqual([member.members, member.guests, member.turns], [[], [], []])
  assert.equal((await call(editor, { ...sync, workspaceId: otherId })).status, 403)
  assert.equal((await call(editor, { ...doc, expected: member.rows[0].revision, parent: ["projects", "internal"] })).status, 403)
  assert.equal((await call(editor, { ...privateDoc, expected: 3 })).status, 403)
  assert.equal((await call(editor, { ...outside, id: crypto.randomUUID() })).status, 403)
  assert.equal((await call(editor, { op: "models", workspaceId })).status, 403)
  await ok(editor, { ...doc, expected: member.rows[0].revision, data: { text: "First pass" } })

  const teamId = createDenTypeId("team")
  const otherTeam = createDenTypeId("team")
  const membershipId = createDenTypeId("teamMember")
  await db.insert(TeamTable).values([
    { id: teamId, organizationId: normalizeDenTypeId("organization", orgId), name: "Design" },
    { id: otherTeam, organizationId: normalizeDenTypeId("organization", foreign.orgId), name: "Other" },
  ])
  const add = () => db.insert(TeamMemberTable).values({
    id: membershipId, teamId, orgMembershipId: normalizeDenTypeId("member", viewer.memberId),
  })
  await add()
  const group = { op: "team", teamId, resources: [...only, { path: ["people"], access: "viewer" }] }
  assert.equal((await call(owner, { ...group, teamId: otherTeam, workspaceId, revision: (await open(owner)).revision })).status, 403)
  await amend(group)
  assert.equal((await open(viewer)).rows.length, 1)
  const options = await ok(owner, { op: "teamOptions", workspaceId })
  assert.ok(options.kind === "teamOptions")
  assert.ok(options.teams?.some(team => team.teamId === teamId && team.name === "Design"))
  assert.ok(!options.teams?.some(team => team.teamId === otherTeam))
  const inherited = await explain(viewer, doc.id)
  assert.deepEqual([inherited.source, inherited.teams, inherited.read, inherited.update, inherited.remove],
    ["teams", ["Design"], 1, 1, 0])
  const reviewTeam = createDenTypeId("team")
  await db.insert(TeamTable).values({ id: reviewTeam, organizationId: normalizeDenTypeId("organization", orgId), name: "Review" })
  await db.insert(TeamMemberTable).values({
    id: createDenTypeId("teamMember"), teamId: reviewTeam, orgMembershipId: normalizeDenTypeId("member", viewer.memberId),
  })
  const old = await inspection(viewer, doc.id)
  await amend({ op: "team", teamId: reviewTeam, resources: [{ path: [...files, doc.id], access: "viewer" }] })
  assert.equal((await call(owner, old)).status, 409)
  const overlap = await explain(viewer, doc.id)
  assert.deepEqual([...overlap.teams].sort(), ["Design", "Review"])
  assert.deepEqual([overlap.read, overlap.update, overlap.remove], [1, 0, 0])
  assert.equal((await call(viewer, { ...doc, expected: (await open(viewer)).rows[0].revision })).status, 403)
  await amend({ op: "team", teamId: reviewTeam, resources: null })
  const heartbeat = await ok(viewer, { ...sync, present: true })
  assert.ok(heartbeat.kind === "sync" && heartbeat.online.includes(viewer.memberId))
  const listing = await ok(viewer, { op: "list" })
  assert.ok(listing.kind === "index" && listing.spaces.length === 1)
  await db.delete(TeamMemberTable).where(eq(TeamMemberTable.id, membershipId))
  assert.equal((await call(viewer, sync)).status, 403)
  assert.deepEqual(await ok(viewer, { op: "list" }), { kind: "index", spaces: [] })
  assert.ok(!(await open(owner)).members.some(row => row.memberId === viewer.memberId))
  await add()
  await amend({ op: "revoke", memberId: viewer.memberId })
  assert.equal((await explain(viewer)).source, "blocked")
  assert.equal((await call(viewer, sync)).status, 403)
  assert.deepEqual(await ok(viewer, { op: "list" }), { kind: "index", spaces: [] })
  await amend({ op: "share", email: viewer.email, role: "viewer" })
  assert.equal((await open(viewer)).rows.length, 3)
  const direct = await explain(viewer)
  assert.deepEqual([direct.source, direct.teams, direct.role, direct.read, direct.update, direct.ask],
    ["direct", ["Design"], "viewer", 3, 0, false])
  await amend({ op: "agentAccess", resources: [{ path: [...files, doc.id], access: "viewer" }] })
  const agent = await explain(owner)
  assert.deepEqual([agent.read, agent.assistant, agent.ask, agent.assistantPeople], [3, 1, true, false])
  assert.equal((await explain(owner, privateDoc.id)).assistant, 0)
  await amend({ op: "agentAccess", resources: null })
  await amend({ ...group, resources: null })

  const invite = { op: "inviteApp", email: guest.email, resources: only, expiresIn: "30d" }
  async function previewGuest(invitation: object) {
    const result = await ok(owner, { op: "previewGuest", workspaceId, revision: (await open(owner)).revision, invitation })
    assert.ok(result.kind === "guestPreview")
    return result.preview
  }
  const preview = await previewGuest(invite)
  assert.equal(preview.mode, "app")
  assert.equal(preview.sponsor.memberId, owner.memberId)
  assert.equal(preview.page.rows[0].canUpdate, true)
  assert.equal(preview.page.rows[0].canDelete, false)
  assert.equal(preview.page.rows.length, 1)
  assert.equal((await open(owner)).guests.length, 0)
  assert.equal(!!preview.replace, false)
  assert.ok(!JSON.stringify(preview).includes("Confidential"))
  assert.equal((await call(editor, { ...invite, workspaceId, revision: (await open(owner)).revision })).status, 403)
  assert.equal((await call(owner, { ...invite, email: excluded.email, workspaceId, revision: (await open(owner)).revision })).status, 400)
  for (const resources of [[], [...only, ...only], [{ path: [], access: "editor" }],
    [{ path: ["agent"], access: "participant" }], [{ path: files, access: ["delete"] }]]) {
    assert.equal(workspaceOperation.safeParse({ ...invite, resources, workspaceId, revision: 1 }).success, false)
  }
  await amend(invite)
  const link = (await open(owner)).guests[0]
  assert.ok(link && link.url.endsWith("/shared-app?id=" + link.id))
  assert.ok(Date.parse(link.expiresAt) > Date.now() + 29 * 86400_000)
  let id = link.id
  const access = (path: string, body?: object, token = guest.token) =>
    den.request(token, "POST", "/v1/me/extension-shares/" + id + "/" + path, { body })
  const read = async () => {
    const response = await access("read")
    assert.equal(response.status, 200, summary(response))
    const state = guestRead.parse(response.body)
    assert.ok(state.page)
    return state.page
  }
  await verify(guest.userId, false)
  assert.equal((await access("app")).status, 403)
  await verify(guest.userId, true)
  await verify(wrong.userId, true)
  assert.equal((await access("app", undefined, wrong.token)).status, 403)
  const program = await access("app")
  assert.deepEqual(await read(), preview.page)
  const replace = await previewGuest(invite)
  assert.equal(replace.replace, link.id)
  assert.equal((await call(owner, { ...invite, workspaceId, revision: replace.revision })).status, 409)
  assert.equal((await call(owner, { ...invite, workspaceId, revision: replace.revision, replace: crypto.randomUUID() })).status, 409)
  assert.equal((await access("read")).status, 200)
  assert.equal(program.status, 200, summary(program))
  assert.equal(guestOpen.parse(program.body).program.code, page)
  assert.ok(!program.text.includes(code) && !program.text.includes(owner.email))
  assert.equal((await access("view")).status, 403)
  assert.notEqual((await den.as(guest, orgId)("GET", root)).status, 200)
  const membership = async () => db.select({ id: MemberTable.id }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, normalizeDenTypeId("organization", orgId)),
    eq(MemberTable.userId, normalizeDenTypeId("user", guest.userId))))
  assert.deepEqual(await membership(), [])
  const visible = await read()
  assert.equal(visible.rows.length, 1)
  assert.deepEqual(visible.rows[0].data, { text: "First pass" })
  assert.equal(visible.rows[0].canDelete, false)
  assert.equal(visible.rows[0].canUpdate, true)
  assert.ok(!JSON.stringify(visible).includes(editor.memberId))
  const edit = { op: "update", id: doc.id, expected: visible.rows[0].revision, data: { text: "Second pass" } }
  const create = { op: "create", path: files, data: { text: "Another file" } }
  assert.equal((await access("change", { ...edit, id: privateDoc.id })).status, 403)
  assert.equal((await access("change", { ...edit, id: outside.id })).status, 403)
  assert.equal((await access("change", { ...edit, workspaceId: otherId })).status, 400)
  assert.equal((await access("change", { ...edit, op: "send" })).status, 400)
  assert.equal((await access("change", { op: "delete", expected: edit.expected, id: edit.id })).status, 403)
  assert.equal((await access("change", edit, wrong.token)).status, 403)
  assert.equal((await access("change", create)).status, 403)
  const race = await Promise.all([access("change", edit), access("change", edit)])
  assert.deepEqual(race.map(item => item.status).sort(), [200, 409])
  const changed = (await open(owner)).rows[0]
  assert.equal(changed.origin, "guest")
  assert.ok(changed.by.startsWith("guest_") && !changed.by.includes(link.id))
  assert.deepEqual(changed.data, edit.data)
  const changedGrant = { op: "guestAccess", id, resources: [{ path: files, access: "viewer" }] }
  const newScope = await previewGuest(changedGrant)
  assert.equal(newScope.expiresAt, link.expiresAt)
  assert.equal(newScope.page.rows.length, 2)
  assert.equal((await read()).rows.length, 1)
  await amend(changedGrant)
  assert.deepEqual(await read(), newScope.page)
  assert.equal((await read()).rows.length, 2)
  assert.equal((await access("change", { ...edit, expected: changed.revision })).status, 403)
  await amend({ op: "guestAccess", id, resources: partial })
  const broader = await previewGuest({ op: "guestAccess", id, resources: partial })
  assert.deepEqual(await read(), broader.page)
  assert.ok(broader.page.creatable.some(item => JSON.stringify(item) === JSON.stringify(files)))
  assert.equal((await access("change", create)).status, 200)
  const added = (await read()).rows.find(row => row.data.text === "Another file")
  assert.ok(added)
  assert.equal((await access("change", { op: "delete", id: added.id, expected: added.revision })).status, 200)
  assert.equal((await call(owner, { ...doc, id: added.id })).status, 409)
  const note = { op: "put", workspaceId, id: crypto.randomUUID(), collection: "notes", expected: 0, data: { text: "Blue cover" } }
  const task = { ...note, id: crypto.randomUUID(), collection: "tasks", data: { text: "Send the proof", assignedTo: null, done: false } }
  await ok(owner, note)
  await ok(owner, task)
  const split = { op: "guestAccess", id, resources: [
    { path: ["data", "notes", note.id], access: ["read", "update"] },
    { path: ["data", "tasks", task.id], access: "viewer" },
  ] }
  const mixed = await previewGuest(split)
  assert.deepEqual(mixed.page.rows.map(row => row.data), [note.data, task.data])
  assert.deepEqual(mixed.page.rows.map(row => row.canUpdate), [true, false])
  assert.deepEqual(mixed.page.creatable, [])
  await amend(split)
  assert.deepEqual(await read(), mixed.page)
  const write = { op: "update", id: note.id, expected: mixed.page.rows[0].revision, data: { text: "Green cover" } }
  assert.equal((await access("change", { ...write, id: task.id, expected: mixed.page.rows[1].revision })).status, 403)
  assert.equal((await access("change", write)).status, 200)
  await ok(owner, { ...note, id: crypto.randomUUID(), data: { text: "Private follow-up" } })
  assert.deepEqual((await read()).rows.map(row => row.data), [write.data, task.data])
  await amend({ ...split, resources: [{ path: ["data", "notes"], access: "viewer" }] })
  assert.equal((await read()).rows.length, 2)
  await ok(owner, { ...note, id: crypto.randomUUID(), data: { text: "New note" } })
  assert.equal((await read()).rows.length, 3)
  await den.setFeature(orgId, "openworkModules", false)
  for (const path of ["app", "read", "change"]) assert.equal((await access(path, path === "change" ? edit : undefined)).status, 403)
  await den.setFeature(orgId, "openworkModules", true)
  const watch = access("read?after=" + guestRead.parse((await access("read")).body).cursor)
  await amend({ op: "withdraw", id })
  assert.equal((await watch).status, 403)
  await amend(invite)
  const next = (await open(owner)).guests[0]
  assert.notEqual(next.id, id)
  assert.equal((await access("app")).status, 403)
  id = next.id
  const renewed = await previewGuest(invite)
  assert.equal(renewed.replace, id)
  await amend({ ...invite, replace: renewed.replace })
  assert.equal((await access("app")).status, 403)
  id = (await open(owner)).guests[0].id
  assert.notEqual(id, renewed.replace)
  assert.equal((await access("app")).status, 200)
  await db.update(guests).set({ expiresAt: new Date(0x6000000000) }).where(eq(guests.id, id))
  assert.equal((await access("app")).status, 403)
  await amend(invite)
  id = (await open(owner)).guests[0].id
  const audiencePath = root + "/meetings/audience"
  const select = (expectedAudienceRevision: number, members: string[]) => admin("PUT", audiencePath, {
    organizationId: orgId, approvedDigest, expectedRevision: 1, expectedAudienceRevision, audience: { mode: "members", members },
  })
  assert.equal((await select(1, [editor.memberId])).status, 200)
  assert.equal((await access("app")).status, 403)
  assert.equal((await select(2, audience.members)).status, 200)
  assert.equal((await access("app")).status, 200)
  await amend({ ...invite, email: wrong.email })
  const external = (await open(owner)).guests.find(entry => entry.email === wrong.email)
  assert.ok(external)
  const viewExternal = () => den.request(wrong.token, "POST", "/v1/me/extension-shares/" + external.id + "/read")
  assert.equal((await viewExternal()).status, 200)
  await den.join(owner, orgId, wrong)
  assert.equal((await viewExternal()).status, 403)
  const invitation = { op: "guestAccess", id: external.id, resources: only }
  const current = { workspaceId, revision: (await open(owner)).revision }
  assert.equal((await call(owner, { ...current, op: "previewGuest", invitation })).status, 400)
  assert.equal((await call(owner, { ...current, ...invitation })).status, 400)
  await amend({ op: "withdraw", id: external.id })
  await db.update(ExtensionInstallationsTable).set({ client: { ...release.client, guest: { ...release.client?.guest, code: "wrong" } } })
    .where(and(eq(ExtensionInstallationsTable.organizationId, normalizeDenTypeId("organization", orgId)),
      eq(ExtensionInstallationsTable.extensionId, release.id)))
  for (const path of ["app", "read", "change"]) {
    assert.equal((await access(path, path === "change" ? edit : undefined)).status, 403)
  }
  assert.deepEqual(await membership(), [])
})
