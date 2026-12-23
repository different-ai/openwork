import assert from "node:assert/strict"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { RemoteSessionExecuteInput, RemoteSessionToolResult } from "../src/mcp/remote-session-capabilities.js"
import { createTeamsDesktopRunner } from "../src/teams-assistant/desktop.js"
import type { TeamsActor } from "../src/teams-assistant/identity.js"
import type { TeamsTurn } from "../src/teams-assistant/protocol.js"
import type { TeamsStore } from "../src/teams-assistant/store.js"

const actor: TeamsActor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}
const turn: TeamsTurn = {
  tenantId: "tenant",
  aadId: "sender",
  conversationId: "conversation",
  serviceUrl: "https://example.com",
  rootId: "personal",
  id: "turn",
  text: "/desktop  Summarize today's notes",
  personal: true,
}
const commandId = createDenTypeId("remoteSessionCommand")
const result = (structuredContent: Record<string, unknown>, isError = false): RemoteSessionToolResult => ({
  content: [], structuredContent, isError,
})
const queued = result({ target: "desktop", state: "queued", commandId })
const idle = result({ target: "desktop", state: "delivered", commandId, session: { status: "idle", finalText: "Here are your notes." } })

function fixture(responses: Array<RemoteSessionToolResult | (() => RemoteSessionToolResult)>, waitMs = 0) {
  const checkpoint = new Map<string, string>()
  const calls: RemoteSessionExecuteInput[] = []
  const notices: string[] = []
  const store: TeamsStore = {
    get: async (key) => checkpoint.get(key) ?? null,
    put: async (key, value, ttl) => {
      assert.equal(ttl, 86_400)
      checkpoint.set(key, value)
    },
    enqueue: async () => assert.fail("desktop runs don't enqueue Teams turns"),
    claim: async () => assert.fail("desktop runs don't claim Teams turns"),
    finish: async () => assert.fail("desktop runs don't settle Teams turns"),
    renew: async () => assert.fail("desktop runs don't renew Teams leases"),
    close: () => assert.fail("desktop runs don't close the store"),
  }
  const run = createTeamsDesktopRunner({
    execute: async (request) => {
      calls.push(request)
      const response = responses.shift() ?? assert.fail("unexpected remote session request")
      return typeof response === "function" ? response() : response
    },
    waitMs,
    pollMs: 1,
  })
  const input = { turn, actor, store, progress: async (notice: string) => { notices.push(notice) }, signal: new AbortController().signal }
  return { run, input, calls, notices, checkpoint }
}

test("a shared chat, button action, or non-command can't reach the desktop service", async () => {
  const { run, input, calls, checkpoint } = fixture([])
  assert.match(await run({ ...input, turn: { ...turn, personal: false } }), /private chat/)
  for (const text of ["Please /desktop hello", "/desktopish hello", "/desktop"]) {
    assert.match(await run({ ...input, turn: { ...turn, text } }), /Use \/desktop/)
  }
  assert.match(await run({ ...input, turn: { ...turn, action: { kind: "approve", turnId: turn.id } } }), /Use \/desktop/)
  assert.equal(calls.length, 0)
  assert.equal(checkpoint.size, 0)
})

test("a private command submits only the explicit prompt as the member; replay resumes that receipt", async () => {
  const { run, input, calls, checkpoint } = fixture([queued, idle, idle])
  assert.equal(await run(input), "Here are your notes.")
  assert.equal(await run(input), "Here are your notes.")
  const [key] = checkpoint.keys()
  assert.match(key!, /^desktop:[a-f0-9]{64}$/)
  const scope = { organizationId: actor.organizationId, userId: actor.userId, signal: input.signal }
  assert.deepEqual(calls, [
    { ...scope, action: "create", hasWriteScope: true, body: { target: "desktop", title: "Teams desktop task", prompt: "Summarize today's notes", idempotencyKey: key } },
    { ...scope, action: "read", hasWriteScope: false, body: { commandId } },
    { ...scope, action: "read", hasWriteScope: false, body: { commandId } },
  ])
})

test("the receipt is isolated by member, conversation, and turn", async () => {
  const { run, input, calls, checkpoint } = fixture([queued, idle, queued, idle, queued, idle, queued, idle])
  await run(input)
  await run({ ...input, actor: { ...actor, memberId: createDenTypeId("member") } })
  await run({ ...input, turn: { ...turn, conversationId: "other private conversation" } })
  await run({ ...input, turn: { ...turn, id: "new turn" } })
  assert.equal(calls.filter(({ action }) => action === "create").length, 4)
  assert.equal(checkpoint.size, 4)
})

test("creation and read denials are respected, with no fallback route", async () => {
  const refusal = result({ error: "remote_access_off", message: "Your organization has turned off tasks from other devices." }, true)
  const refused = fixture([refusal])
  assert.match(await refused.run(refused.input), /turned off tasks/)
  assert.equal(refused.calls.length, 1)
  assert.equal(refused.checkpoint.size, 0)

  const revoked = fixture([queued, refusal])
  assert.match(await revoked.run(revoked.input), /turned off tasks/)
  assert.deepEqual(revoked.calls.map(({ action }) => action), ["create", "read"])
})

test("queued, expired and approval states are not reported as finished", async () => {
  for (const [payload, message] of [
    [{ state: "pending", expiresAt: Date.now() + 60_000 }, /queued/],
    [{ state: "pending", expiresAt: 1 }, /expired/],
    [{ state: "delivered", session: { status: "waiting", waitingFor: "permission", finalText: "not the answer" } }, /needs approval.*on your desktop/],
    [{ state: "delivered", session: { status: "error" } }, /stopped with an error/],
  ] as const) {
    const { run, input, calls } = fixture([queued, result({ ...payload, commandId, target: "desktop" })])
    assert.match(await run(input), message)
    assert.deepEqual(calls.map(({ action }) => action), ["create", "read"])
  }
})

test("waits briefly for a running task and reports only authorized final text", async () => {
  const running = result({ commandId, target: "desktop", state: "delivered", session: { status: "running", finalText: "partial" } })
  const { run, input, notices } = fixture([queued, running, idle], 5_000)
  assert.equal(await run(input), "Here are your notes.")
  assert.equal(notices.length, 1)
  assert.match(notices[0]!, /To stop the task itself.*on your desktop/)
})

test("a mismatched receipt cannot expose another task's result", async () => {
  const unexpected = result({
    target: "desktop", state: "delivered", commandId: createDenTypeId("remoteSessionCommand"),
    session: { status: "idle", finalText: "other task's private result" },
  })
  const { run, input } = fixture([queued, unexpected])
  assert.match(await run(input), /^I couldn't check this desktop task\./)
})

test("an abort during submission preserves the receipt but never reads or cancels the desktop task", async () => {
  const stop = new AbortController()
  const aborted = new Error("Teams stopped waiting")
  const { run, input, calls } = fixture([() => { stop.abort(aborted); return queued }, idle])
  await assert.rejects(run({ ...input, signal: stop.signal }), aborted)
  assert.deepEqual(calls.map(({ action }) => action), ["create"])
  assert.equal(await run(input), "Here are your notes.")
  assert.deepEqual(calls.map(({ action }) => action), ["create", "read"])
})
