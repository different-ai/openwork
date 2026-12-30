import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { RemoteSkillDescriptor } from "../src/mcp/marketplace-capabilities.js"
import { cloudChatSkills, createCloudChatSkills } from "../src/remote-sessions/cloud-skills.js"
import { sha256Hex } from "../src/skill-files.js"

const suffix = "00000000000000000000000001"
const actor = {
  organizationId: normalizeDenTypeId("organization", `org_${suffix}`),
  userId: normalizeDenTypeId("user", `usr_${suffix}`),
  memberId: normalizeDenTypeId("member", `om_${suffix}`),
}
const member = { userId: actor.userId, orgMembershipId: actor.memberId, teamIds: [] }
const builtin = { name: "build-an-app", title: "Build an app", description: "Create an artifact", capability: "skill:build-an-app", location: "skill://build-an-app/SKILL.md" }
const skill = { name: "write-brief-abcd", title: "Write Brief", description: "Draft a project brief", capability: "plugin:plugin-a:skill-a", location: "skill://write-brief-abcd/SKILL.md", pluginName: "Editorial" }
const guide = Buffer.from("A supporting guide.")
const binary = Buffer.from([0, 255, 0])
const files = [guide, binary].map((bytes, index) => ({ path: index === 0 ? "references/GUIDE.md" : "image.bin", sha256: sha256Hex(bytes), size: bytes.length }))
const content = "---\nname: old-name\n---\n\nWrite a one-page brief."
const call = (body: unknown) => new Request("http://localhost/v1/internal/cloud-chats/skills", { method: "POST", body: JSON.stringify(body) })
const deps: Parameters<typeof createCloudChatSkills>[0] = {
  resolveMember: async (scope) => { assert.deepEqual(scope, actor); return member },
  builtinSkills: () => [builtin],
  marketplaceSkills: async (access) => { assert.deepEqual(access, { organizationId: actor.organizationId, member }); return [skill] },
  readSource: async ({ organizationId, member: scopedMember, skill: selected }) => {
    assert.equal(organizationId, actor.organizationId)
    assert.equal(scopedMember, member)
    return selected === skill ? { content, files, provenance: "not returned" } : { content: "Builtin instructions" }
  },
  readFile: async (organizationId, entry) => {
    assert.equal(organizationId, actor.organizationId)
    if (entry === files[0]) return guide
    assert.equal(entry, files[1])
    return binary
  },
}

const summary = ({ name, description, capability }: RemoteSkillDescriptor) => ({ name, description, capability })

test("lists authorized skills without reading or exposing source, and filters by query or exact capability", async () => {
  const handle = createCloudChatSkills({ ...deps, readSource: async () => assert.fail("unexpected source read") })
  const response = await handle(actor, call({ action: "list" }))
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.deepEqual(await response.json(), { skills: [summary(builtin), summary(skill)] })
  for (const query of ["editorial brief", skill.capability]) {
    assert.deepEqual(await (await handle(actor, call({ action: "list", query }))).json(), { skills: [summary(skill)] })
  }
  assert.deepEqual(await (await handle(actor, call({ action: "list", query: "missing" }))).json(), { skills: [] })
})

test("resolves only the exact authorized Library skill ID for an update approval", async () => {
  const id = `cob_${suffix}`
  const target = { ...skill, capability: `plugin:plugin-a:${id}` }
  const misleading = { ...skill, description: id }
  const lookup = () => call({ action: "list", query: id })
  const handle = createCloudChatSkills({ ...deps, marketplaceSkills: async () => [misleading, target] })
  assert.deepEqual(await (await handle(actor, lookup())).json(), { skills: [{ ...summary(target), title: target.title }] })
  const unavailable = createCloudChatSkills({ ...deps, marketplaceSkills: async () => [misleading] })
  assert.deepEqual(await (await unavailable(actor, lookup())).json(), { skills: [] })
})

test("the Cloud skill service lists and reads the built-in artifact skill with saved-data guidance", async (t) => {
  const modules = {
    "env": { env: { appMcpServersEnabled: true } },
    "mcp/workflow-service": { newWorkflowLanguage: async () => "ecmascript" },
    "mcp/external-capabilities": { resolveMcpMemberIdentity: deps.resolveMember },
    "mcp/marketplace-capabilities": { listAccessibleMarketplaceSkillDescriptors: async () => [] },
    "mcp-app-storage/index": { artifactStorageSupported: true },
    "skill-file-blobs": { readSkillFileBytes: async () => assert.fail("unexpected file read") },
    "read-routing": { withPrimaryReads: async (run: () => Promise<Response>) => run() },
  }
  for (const [path, exports] of Object.entries(modules)) {
    t.mock.module(new URL(`../src/${path}.ts`, import.meta.url), { exports })
  }
  const list = await cloudChatSkills(actor, call({ action: "list", query: "build-an-app" }))
  assert.equal(list.status, 200)
  assert.ok((await list.json()).skills.some((skill: RemoteSkillDescriptor) => skill.capability === builtin.capability))
  const read = await cloudChatSkills(actor, call({ action: "get", name: "build-an-app" }))
  assert.equal(read.status, 200)
  const result = await read.json()
  assert.equal(result.name, "build-an-app")
  assert.match(result.content, /## Saved data/)
  assert.match(result.content, /storage_write/)
  assert.equal(result.files, undefined)
})

test("reads normalized markdown by exact name or capability, listing only supporting paths and sizes", async () => {
  const handle = createCloudChatSkills(deps)
  for (const name of [skill.name, skill.capability]) {
    const response = await handle(actor, call({ action: "get", name }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      name: skill.name,
      content: `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\nWrite a one-page brief.`,
      files: files.map(({ path, size }) => ({ path, size })),
    })
  }
  const response = await handle(actor, call({ action: "get", name: builtin.capability }))
  assert.equal(response.status, 200)
  assert.match((await response.json()).content, /Builtin instructions$/)
})

test("resolves the member and catalog anew, denying revoked grants and mismatched members", async () => {
  let identity: Awaited<ReturnType<typeof deps.resolveMember>> = member
  let granted = true
  let catalogReads = 0
  let sourceReads = 0
  const handle = createCloudChatSkills({
    ...deps,
    resolveMember: async () => identity,
    marketplaceSkills: async () => { catalogReads++; return granted ? [skill] : [] },
    readSource: async (input) => { sourceReads++; return deps.readSource(input) },
  })
  assert.equal((await handle(actor, call({ action: "get", name: skill.capability }))).status, 200)
  granted = false
  for (const [name, file] of [[skill.name, undefined], [skill.capability, files[0]?.path]]) {
    const response = await handle(actor, call({ action: "get", name, file }))
    assert.equal(response.status, 404)
    assert.equal((await response.json()).error, "unknown_skill")
  }
  identity = { ...member, userId: "different" }
  assert.equal((await handle(actor, call({ action: "list" }))).status, 403)
  identity = null
  assert.equal((await handle(actor, call({ action: "get", name: builtin.capability }))).status, 403)
  assert.equal(catalogReads, 3)
  assert.equal(sourceReads, 1)
})

test("duplicate names require a capability; a blocked read cannot expose connection details or files", async () => {
  const duplicate = { ...skill, capability: "plugin:plugin-b:skill-b" }
  const handle = createCloudChatSkills({
    ...deps,
    marketplaceSkills: async () => [skill, duplicate],
    readSource: async ({ skill: selected }) => {
      assert.equal(selected, duplicate)
      return { blocked: { status: "needs_setup", message: "internal details", action: { connection: "internal" } } }
    },
    readFile: async () => assert.fail("blocked skill cannot read files"),
  })
  assert.equal((await handle(actor, call({ action: "get", name: skill.name }))).status, 404)
  const response = await handle(actor, call({ action: "get", name: duplicate.capability, file: files[0]?.path }))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), {
    error: "skill_needs_setup", message: "A required connection is not ready. Check the skill in the OpenWork Library.",
  })
})

test("only reads paths in the selected skill manifest and never returns binary bytes", async () => {
  const handle = createCloudChatSkills(deps)
  const get = { action: "get", name: skill.capability }
  for (const path of [files[0]?.path, `./${files[0]?.path}`]) {
    const response = await handle(actor, call({ ...get, file: path }))
    assert.deepEqual(await response.json(), { name: skill.name, content: guide.toString() })
  }
  assert.deepEqual(await (await handle(actor, call({ ...get, file: files[1]?.path }))).json(), {
    name: skill.name, content: "This supporting file is binary and cannot be displayed as text.",
  })
  for (const path of ["../GUIDE.md", "references/../GUIDE.md", "/references/GUIDE.md", "references\\GUIDE.md", "references/\u0000.md", "./", "SKILL.md"]) {
    assert.equal((await handle(actor, call({ ...get, file: path }))).status, 400)
  }
  for (const path of ["references/OTHER.md", "references/%2e%2e/GUIDE.md", files[0]?.sha256]) {
    assert.equal((await handle(actor, call({ ...get, file: path }))).status, 404)
  }
  assert.equal((await handle(actor, call({ ...get, file: files[0]?.path, userId: "different" }))).status, 400)
})
