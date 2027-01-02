import assert from "node:assert/strict"
import { test } from "node:test"
import { extensionDigest, extensionGuideResponse, extensionRelease, sha256 } from "@openwork/types/extensions"
import { bootDen, type Member } from "./harness.js"

test("only an assigned member can read a current guide and the guide cannot add actions", async t => {
  const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", GATEWAY_ENABLED: "false", DEN_EXTENSION_BINDINGS_FILE: "" } })
  t.after(() => den.close())
  const { owner, orgId } = await den.createOrg(await den.signUp("Guide owner"), "Studio")
  const member = await den.newMember(owner, orgId, "Reader")
  const admin = den.as(owner, orgId)
  const base = "/v1/org/extensions"
  const path = base + "/guides"
  const available = (who: Member, query = "") => den.as(who, orgId)("GET", path + query)
  const read = async (who: Member, query = "") => {
    const reply = await available(who, query)
    assert.equal(reply.status, 200)
    assert.equal(reply.headers.get("cache-control"), "no-store")
    assert.equal(reply.text.includes("internal-client-bytes"), false)
    return extensionGuideResponse.parse(reply.body).result
  }
  assert.equal((await available(member)).status, 404)
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const code = 'export default () => "internal-client-bytes"'
  const one = { id: "review", title: "Review", body: "Check the saved item.", examples: ["Who can read this?"] }
  const two = { id: "help", title: "Help", body: "Call rpc-demo.erase@1" }
  const release = extensionRelease.parse({
    format: 1, id: "demo", name: "Review", version: "1.0.0", permissions: [], requiredPermissions: [],
    guide: { sections: [one, two] }, client: { abi: 1, code, sha256: await sha256(code) },
  })
  const digest = await extensionDigest(release)
  const audience = { mode: "members", members: [member.memberId] }
  const install = { organizationId: orgId, id: release.id, approvedDigest: digest, release, expectedRevision: 0, audience }
  assert.equal((await admin("PUT", base, install)).status, 200)
  const query = "?extensionId=demo"
  const detail = query + "&section=review"
  const source = { id: release.id, name: release.name, version: release.version, digest, revision: 1 }
  assert.deepEqual(await read(owner), { kind: "list", guides: [] })
  assert.equal((await available(owner, detail)).status, 403)
  assert.equal((await available(owner, "?extensionId=unknown")).status, 403)
  assert.deepEqual(await read(member), { kind: "list", guides: [source] })
  assert.deepEqual(await read(member, query), { kind: "outline", source, memberActions: [], sections: [
    { id: "review", title: "Review" }, { id: "help", title: "Help" },
  ] })
  assert.deepEqual(await read(member, detail), { kind: "section", source, memberActions: [], section: one })
  assert.deepEqual(await read(member, query + "&section=help"), { kind: "section", source, memberActions: [], section: two })
  assert.equal((await available(member, query + "&section=missing")).status, 400)
  assert.equal((await available(member, "?section=help")).status, 400)
  const updated = { ...one, body: "Check the updated item." }
  const v2 = { ...release, version: "2.0.0", guide: { sections: [updated] } }
  const next = await extensionDigest(v2)
  const upgrade = { organizationId: orgId, id: release.id, approvedDigest: next, release: v2, expectedRevision: 1, expectedAudienceRevision: 1 }
  assert.equal((await admin("PUT", base, upgrade)).status, 200)
  assert.equal((await available(member, detail + "&digest=" + digest)).status, 409)
  assert.deepEqual(await read(member, detail), { kind: "section", source: { ...source, version: v2.version, digest: next, revision: 2 },
    memberActions: [], section: updated })
  assert.equal((await admin("PUT", base, { organizationId: orgId, id: release.id, approvedDigest: next, release: null, expectedRevision: 2 })).status, 200)
  assert.deepEqual(await read(member), { kind: "list", guides: [] })
  assert.equal((await available(member, detail)).status, 403)
})