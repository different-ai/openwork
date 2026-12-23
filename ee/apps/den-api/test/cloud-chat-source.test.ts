import assert from "node:assert/strict"
import { test } from "node:test"
import { decide } from "@openwork/computers"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CHAT_SOURCE_ID, type Computer, type ComputerPolicy, type ComputerSandboxScope } from "@openwork/types/den/computers"
import { cloudChatSource, computerCommandSource, sameCloudChatScope, widensCloudChatGrant } from "../src/computers/cloud-chat-source.js"

const targetId = normalizeDenTypeId("remoteDevice", "rdv_00000000000000000000000001")
const owner = "owner"
const target: Computer = { id: targetId, kind: "member_machine", provider: "openwork_desktop", label: "Laptop", ownerMemberId: owner, availability: "online" }
const action = { type: "read", path: "/shared/note.txt" } as const
const scope: ComputerSandboxScope = { surface: "sandbox", folders: ["/shared", "/other"], writableFolders: ["/shared"] }
const narrowed: ComputerSandboxScope = { surface: "sandbox", folders: ["/shared"], writableFolders: [] }

test("Cloud chats is a separate, member-bound command source", () => {
  const source = cloudChatSource(owner)
  assert.deepEqual(source, { id: CLOUD_CHAT_SOURCE_ID, computer: { id: CLOUD_CHAT_SOURCE_ID, kind: "cloud_sandbox", provider: "other", label: "Cloud chats", ownerMemberId: owner, availability: "online" } })
  assert.deepEqual(computerCommandSource(source, owner), { kind: "cloudChats" })
  assert.equal(computerCommandSource(source, "another member"), null)
  assert.equal(computerCommandSource({ id: source.id, computer: target }, owner), null)
  assert.deepEqual(computerCommandSource({ id: targetId, computer: target }, owner), { kind: "desktop", id: targetId })
  assert.deepEqual(computerCommandSource(null, owner), { kind: "workbot" })
})

test("Cloud chats needs an exact grant and cannot use another member's machine", () => {
  const source = cloudChatSource(owner).computer
  const policy: ComputerPolicy = {
    organization: { allowed: true, requireSandboxOnPersonal: true }, owner: { choice: "allow" },
    grants: [{ source: { kind: "workbot" }, targetId, scope }],
  }
  assert.equal(decide(source, target, action, policy).outcome, "refuse")
  policy.grants.push({ source: { kind: "computer", id: CLOUD_CHAT_SOURCE_ID }, targetId, scope })
  assert.equal(decide(source, target, action, policy).outcome, "allow")
  assert.equal(decide(source, { ...target, ownerMemberId: "another member" }, action, policy).outcome, "refuse")
  assert.equal(decide(source, { ...target, kind: "registered_vm" }, action, policy).outcome, "refuse")
})

test("Existing sharing can narrow while new or expanded sharing stays gated", () => {
  assert.equal(widensCloudChatGrant(narrowed, scope, "allow", "allow"), false)
  assert.equal(widensCloudChatGrant(scope, scope, "off", "allow"), false)
  assert.equal(widensCloudChatGrant(scope, scope, "allow", "off"), true)
  assert.equal(widensCloudChatGrant(scope, undefined, "allow", null), true)
  assert.equal(widensCloudChatGrant(scope, narrowed, "allow", "allow"), true)
  assert.equal(widensCloudChatGrant({ ...narrowed, writableFolders: ["/shared"] }, narrowed, "allow", "allow"), true)
})

test("A queued Cloud chat command keeps its exact original sandbox scope", () => {
  assert.equal(sameCloudChatScope(scope, { ...scope }), true)
  assert.equal(sameCloudChatScope(scope, narrowed), false)
  assert.equal(sameCloudChatScope(scope, { ...scope, folders: ["/other", "/shared"] }), false)
  assert.equal(sameCloudChatScope(scope, { ...scope, writableFolders: [] }), false)
  assert.equal(sameCloudChatScope(undefined, scope), false)
})
