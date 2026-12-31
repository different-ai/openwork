import assert from "node:assert/strict"
import { test } from "node:test"
import { roleRules, workspaceState } from "@openwork/types/extension-workspace"
import { draftInputSchema, resolveSelectionReference, stageAgentDraft } from "../src/modules/workspace-agent-draft.js"

const selection = { workspaceId: crypto.randomUUID(), workspaceRevision: 7, collection: "notes", rowId: crypto.randomUUID(), rowRevision: 3 }
const subject = { actorId: "agent", sessionId: "session", selection }
const chat = { kind: "agent", ...subject } as const
const member = { organizationId: "org", userId: "user", memberId: `om_${"0".repeat(26)}` }
const release = { id: "notebook", digest: "a".repeat(64), revision: 2 }
const action = { name: "suggest", effect: "create-draft", destination: "suggestions", fields: { text: "text", priority: "number", urgent: "boolean" } }
const binding = { ...member, ...subject, release, action: action.name, effect: action.effect, destination: action.destination }
const args = { text: "Clarify heading", priority: 2, urgent: false }
function resource() {
  const state = workspaceState.parse({ rows: [{ id: selection.rowId, revision: 3, collection: "notes", by: member.memberId,
    origin: "member", data: { title: "Heading" } }], pending: null, turns: [], agentRules: [
    { path: ["data", "notes", selection.rowId], access: "viewer" },
    { path: ["data", "suggestions"], access: ["read", "create"] },
  ] })
  return { ...member, extensionId: release.id, releaseRevision: release.revision, digest: release.digest,
    scope: { workspaceId: selection.workspaceId }, space: { revision: 7, state }, rules: roleRules("editor"), ask: true, extract: true }
}

test("typed draft preserves both identities, source and revision without modifying the snapshot", () => {
  const room = resource()
  const schema = draftInputSchema(action)
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(Object.keys(schema.properties ?? {}), Object.keys(args))
  const { state, attribution } = stageAgentDraft(room, chat, action, binding, args)
  assert.equal(room.space.state.rows.length, 1)
  assert.deepEqual(state.rows[0], room.space.state.rows[0])
  assert.deepEqual(state.rows[1], { id: attribution.draftId, by: member.memberId, origin: "agent", revision: 8,
    collection: action.destination, data: { ...args, sourceId: selection.rowId, sourceRevision: 3 } })
  assert.deepEqual(state.sources?.[attribution.draftId], [selection.rowId])
  assert.deepEqual(attribution, { ...binding, draftId: attribution.draftId })
})

test("a consented reference returns only pinned metadata; neither effect authorizes the other", () => {
  const selected = { ...selection, range: { unit: "frame", start: 40, endExclusive: 72 } } as const
  const context = { ...chat, selection: selected }
  const consent = { ...member, ...subject, release, selection: selected, effect: "reference-selection" }
  const write = { ...binding, selection: selected }
  const room = resource()
  assert.deepEqual(resolveSelectionReference({ ...room, extract: false }, context, consent), selected)
  assert.throws(() => resolveSelectionReference(room, context, undefined))
  assert.throws(() => resolveSelectionReference(room, context, write))
  assert.throws(() => stageAgentDraft(room, context, action, consent, args))
  assert.throws(() => stageAgentDraft(room, context, action, binding, args))
  for (const start of [-1, 72, 100, 1.5]) {
    const invalid = { ...selected, range: { ...selected.range, start } }
    assert.throws(() => resolveSelectionReference(room, { ...context, selection: invalid }, { ...consent, selection: invalid }))
  }
  const draft = stageAgentDraft(room, context, action, write, args)
  assert.equal(draft.state.rows[1].data.rangeStart, 40)
  assert.equal(draft.state.rows[1].data.rangeEndExclusive, 72)
  assert.equal(draft.state.rows[1].data.rangeUnit, "frame")
  room.space.state.agentRules = undefined
  assert.throws(() => resolveSelectionReference(room, context, consent))
})

test("no implicit or transferable authority", () => {
  for (const key of ["actorId", "userId", "memberId", "organizationId", "sessionId", "action", "destination"]) {
    assert.throws(() => stageAgentDraft(resource(), chat, action, { ...binding, [key]: "other" }, args))
  }
  for (const grant of [undefined, null, { ...binding, effect: "read" }, { ...binding, release: { ...release, revision: 1 } },
    { ...binding, release: { ...release, digest: "b".repeat(64) } }, { ...binding, release: { ...release, id: "another" } },
    { ...binding, selection: { ...selection, rowId: crypto.randomUUID() } }]) {
    assert.throws(() => stageAgentDraft(resource(), chat, action, grant, args))
  }
  assert.throws(() => stageAgentDraft(resource(), { ...chat, actorId: member.memberId }, action, { ...binding, actorId: member.memberId }, args))
})

test("current role, agent rules and selected project must still permit the draft", () => {
  const room = resource()
  for (const change of [{ ask: false }, { extract: false }, { rules: roleRules("viewer") },
    { scope: { workspaceId: crypto.randomUUID() } }, { space: { ...room.space, revision: 8 } }]) {
    assert.throws(() => stageAgentDraft({ ...room, ...change }, chat, action, binding, args))
  }
  const state = room.space.state
  for (const change of [{ agentRules: undefined }, { agentRules: [{ path: ["data"], access: "viewer" }] },
    { agentRules: [{ path: ["data"], access: "editor" }, { path: ["data", "notes", selection.rowId], access: "none" }] },
    { rows: [] }, { rows: [{ ...state.rows[0], revision: 4 }] }, { sources: { [selection.rowId]: ["people"] } }]) {
    assert.throws(() => stageAgentDraft({ ...room, space: { revision: 7, state: { ...state, ...change } } }, chat, action, binding, args))
  }
})

test("no RPC, shell, scope injection, undeclared or invalid values", () => {
  for (const input of [{}, { ...args, priority: "1" }, { ...args, urgent: null }, { ...args, text: "x".repeat(8193) },
    ...["workspaceId", "sourceId", "actorId", "shell", "rpc", "action", "destination"].map(key => ({ ...args, [key]: "other" }))]) {
    assert.throws(() => stageAgentDraft(resource(), chat, action, binding, input))
  }
  for (const change of [{ effect: "shell" }, { fields: { sourceId: "text" } }, { fields: { constructor: "text" } }, { fields: {} }]) {
    assert.throws(() => draftInputSchema({ ...action, ...change }))
  }
})
