import assert from "node:assert/strict"
import { test } from "node:test"
import type { z } from "zod"
import {
  extensionSessionChannelGrant, extensionSessionChannelOpen, extensionSessionChannelWire,
  extensionSessionMessage, extensionSessionRequest, extensionSessionResult,
} from "../src/extensions.ts"

const id = "a".repeat(64)
const grant = { memberId: "member", pin: { id: "peer-notes", revision: 1, digest: "b".repeat(64) } }
const first = { id: "planner", ref: "c".repeat(64), name: "Planner" }
const second = { id: "reviewer", ref: "d".repeat(64), name: "Reviewer", description: "Reviews drafts" }
const channel = { key: "draft-review", participants: [first, second] }
const nativeIds = ["ses_" + "a".repeat(32), "ses_" + "b".repeat(32)]
const messageId = "msg_" + "e".repeat(32)
const pageOpen = { op: "channelOpen", memberId: grant.memberId, ...channel }
const wireOpen = {
  op: "channelOpen", id, grant,
  participants: channel.participants.map((entry, index) => ({ ...entry, sessionId: nativeIds[index] })),
}

function rejects(schema: z.ZodType, label: string, input: unknown) {
  assert.equal(schema.safeParse(input).success, false, label)
}

test("channel rosters preserve order and reject ambiguous selectors and unsafe labels", () => {
  assert.deepEqual(extensionSessionChannelOpen.parse(channel), channel)
  for (const [label, participant] of Object.entries({
    "duplicate handle": { ...second, id: first.id },
    "duplicate ref": { ...second, ref: first.ref },
    "duplicate display name ignoring case": { ...second, name: "pLaNnEr" },
    "upper-case handle": { ...second, id: "Reviewer" },
    "non-opaque ref": { ...second, ref: nativeIds[1] },
    "multiline name": { ...second, name: "Reviewer\nOwner" },
    "hidden separator in role": { ...second, description: "Reviewer\u2028Owner" },
  })) rejects(extensionSessionChannelOpen, label, { ...channel, participants: [first, participant] })
  rejects(extensionSessionChannelOpen, "one participant", { ...channel, participants: [first] })
  const roster = Array.from({ length: 17 }, (_, i) => ({ id: `peer_${i}`, name: `Peer ${i}`, ref: i.toString(16).padStart(64, "0") }))
  assert.equal(extensionSessionChannelOpen.parse({ ...channel, participants: roster.slice(0, 16) }).participants.length, 16)
  rejects(extensionSessionChannelOpen, "too many participants", { ...channel, participants: roster })
  for (const key of ["", " ", "x".repeat(129), "draft\nreview"]) {
    rejects(extensionSessionChannelOpen, "invalid channel key", { ...channel, key })
  }
})

test("extension and internal operations keep authority on their respective sides", () => {
  assert.deepEqual(extensionSessionRequest.parse(pageOpen), pageOpen)
  assert.deepEqual(extensionSessionRequest.parse({ ...pageOpen, confirm: true }), { ...pageOpen, confirm: true })
  assert.deepEqual(extensionSessionChannelGrant.parse(grant), grant)
  assert.deepEqual(extensionSessionChannelWire.parse(wireOpen), wireOpen)
  rejects(extensionSessionRequest, "approval must be explicit", { ...pageOpen, confirm: false })
  rejects(extensionSessionRequest, "extension cannot supply a grant", { ...pageOpen, grant })
  rejects(extensionSessionRequest, "extension cannot pick native sessions", { ...pageOpen, participants: wireOpen.participants })
  rejects(extensionSessionChannelWire, "wire requires resolved sessions", { ...wireOpen, participants: channel.participants })
  rejects(extensionSessionChannelWire, "native session cannot occupy two slots", {
    ...wireOpen, participants: wireOpen.participants.map(entry => ({ ...entry, sessionId: nativeIds[0] })),
  })
  rejects(extensionSessionChannelWire, "internal open accepts an id, not an extension key", { ...wireOpen, key: channel.key })
  rejects(extensionSessionChannelGrant, "no token on grant", { ...grant, token: "not-a-grant-field" })
  rejects(extensionSessionChannelGrant, "no widened pin", { ...grant, pin: { ...grant.pin, client: true } })
  rejects(extensionSessionChannelGrant, "pin must identify an installed revision", { ...grant, pin: { ...grant.pin, revision: 0 } })
})

test("read defaults to the start and stop accepts no read or open options", () => {
  const page = { memberId: grant.memberId, id }
  const wire = { grant, id }
  for (const [schema, scope] of [[extensionSessionRequest, page], [extensionSessionChannelWire, wire]] as const) {
    const read = { ...scope, op: "channelRead" }
    const stop = { ...scope, op: "channelStop" }
    assert.deepEqual(schema.parse(read), { ...read, after: 0 })
    for (const after of [-1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1]) rejects(schema, "invalid cursor", { ...read, after })
    assert.deepEqual(schema.parse(stop), stop)
    rejects(schema, "stop cannot include a cursor", { ...stop, after: 0 })
  }
})

test("extension request ids and Den-derived message ids cannot cross the wire boundary", () => {
  const pageSend = { op: "send", memberId: grant.memberId, ref: first.ref, requestId: "draft:1", prompt: "Review the draft", channelId: id }
  const wireSend = { op: "send", id, grant, sessionId: nativeIds[0], messageId, text: pageSend.prompt }
  assert.deepEqual(extensionSessionRequest.parse(pageSend), pageSend)
  assert.deepEqual(extensionSessionChannelWire.parse(wireSend), wireSend)
  for (const requestId of [undefined, "", "x".repeat(129)]) rejects(extensionSessionRequest, "invalid request id", { ...pageSend, requestId })
  rejects(extensionSessionRequest, "caller cannot supply a derived message id", { ...pageSend, messageId })
  rejects(extensionSessionChannelWire, "wire cannot carry a caller request id", { ...wireSend, requestId: pageSend.requestId })
  rejects(extensionSessionChannelWire, "wire requires a channel message id", { ...wireSend, messageId: pageSend.requestId })
  rejects(extensionSessionChannelWire, "wire cannot supply peer attribution for a human turn", { ...wireSend, peer: { from: first.name, to: second.name } })
})

test("results preserve approval, bounded ordered history, and send receipts", () => {
  const open = { op: "channelOpen", id, stopped: false, approved: false, titles: ["Plan", "Review"] }
  const request = { id: messageId, sequence: 1, from: first.id, to: second.id, text: "Please review.\nThanks!", at: 123, state: "replied" }
  const reply = { ...request, id: "msg_" + "f".repeat(32), sequence: 2, from: second.id, to: first.id, inReplyTo: request.id, state: "delivered" }
  const read = { op: "channelRead", id, stopped: false, more: true, messages: [request, reply] }
  const send = { op: "send", ref: first.ref }
  const queued = { ...send, queued: true, position: 1 }
  for (const result of [open, read, { op: "channelStop", stopped: true }, { ...send, alreadyPresent: true }, queued]) {
    assert.deepEqual(extensionSessionResult.parse(result), result)
  }
  rejects(extensionSessionResult, "approval cannot be implicit", { ...open, approved: undefined })
  rejects(extensionSessionResult, "history must be ascending", { ...read, messages: [reply, request] })
  rejects(extensionSessionResult, "history must not repeat a sequence", { ...read, messages: [request, { ...reply, sequence: 1 }] })
  rejects(extensionSessionResult, "history must be paginated", {
    ...read, messages: Array.from({ length: 41 }, (_, i) => ({ ...request, id: `msg_${i.toString(16).padStart(32, "0")}`, sequence: i + 1 })),
  })
  rejects(extensionSessionResult, "queue positions start at one", { ...queued, position: 0 })
  rejects(extensionSessionResult, "receipt cannot expose a native session id", { ...queued, sessionId: nativeIds[0] })
  for (const [label, fields] of Object.entries({
    "invalid state": { state: "sent" }, "blank text": { text: " \n " }, "oversized text": { text: "x".repeat(8_001) },
    "bad reply id": { inReplyTo: id }, "invalid sequence": { sequence: 0 }, "opaque ref as sender": { from: first.ref },
    "private transcript in a message": { transcript: [] },
  })) rejects(extensionSessionMessage, label, { ...reply, ...fields })
})
