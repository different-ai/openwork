import assert from "node:assert/strict"
import { test } from "node:test"
import { handleTeamsControl, registerTeamsControl } from "../src/teams-assistant/controls.js"
import type { TeamsActor } from "../src/teams-assistant/identity.js"
import { teamsThreadKey, type TeamsTurn } from "../src/teams-assistant/protocol.js"
import type { TeamsStore } from "../src/teams-assistant/store.js"

const actor = { organizationId: "org", memberId: "member", userId: "user" } satisfies TeamsActor
const turn: TeamsTurn = {
  id: "original-message",
  tenantId: "tenant",
  aadId: "sender",
  conversationId: "conversation",
  serviceUrl: "https://example.com/",
  rootId: "thread-root",
  text: "Run the task",
  personal: false,
}
const callback: TeamsTurn = {
  ...turn,
  id: "button-click",
  rootId: "progress-card",
  text: "",
  action: { kind: "stop", turnId: turn.id },
}
const stopKey = `stop:${teamsThreadKey(turn)}:${turn.id}`

function setup() {
  const entries = new Map<string, { value: string; expiresAt: number }>()
  const writes: Array<{ key: string; value: string; ttlSeconds: number }> = []
  let now = 0
  const store: TeamsStore = {
    async get(key) {
      const entry = entries.get(key)
      return entry && entry.expiresAt > now ? entry.value : null
    },
    async put(key, value, ttlSeconds) {
      entries.set(key, { value, expiresAt: now + ttlSeconds })
      writes.push({ key, value, ttlSeconds })
    },
  }
  return { store, writes, advance: (seconds: number) => { now += seconds } }
}

test("a Stop callback uses the registered thread even if the progress card is the reply target", async () => {
  const { store, writes } = setup()
  await registerTeamsControl(turn, actor, store)
  assert.equal(writes[0]?.ttlSeconds, 3600)

  await handleTeamsControl(callback, actor, store)
  assert.deepEqual(writes.slice(1), [{ key: stopKey, value: "1", ttlSeconds: 3600 }])
})

test("a Stop callback cannot cross the original tenant, Teams sender, conversation, or resolved actor", async () => {
  const { store, writes } = setup()
  await registerTeamsControl(turn, actor, store)

  for (const override of [
    { tenantId: "other" }, { aadId: "other" }, { conversationId: "other" }, { personal: true },
  ]) {
    await handleTeamsControl({ ...callback, ...override }, actor, store)
  }
  for (const override of [{ organizationId: "other" }, { memberId: "other" }, { userId: "other" }]) {
    await handleTeamsControl(callback, { ...actor, ...override }, store)
  }
  assert.equal(writes.length, 1)
})

test("unknown or expired turns and corrupt registrations cannot be stopped", async () => {
  const { store, writes, advance } = setup()
  await registerTeamsControl(turn, actor, store)
  await handleTeamsControl({ ...callback, action: { kind: "stop", turnId: "missing" } }, actor, store)
  assert.equal(writes.length, 1)

  advance(3600)
  await handleTeamsControl(callback, actor, store)
  assert.equal(writes.length, 1)

  await store.put(writes[0]!.key, "not-a-thread-key", 3600)
  await handleTeamsControl(callback, actor, store)
  assert.equal(writes.length, 2)
})

test("missing actions, approve, and deny do not write control markers", async () => {
  const { store, writes } = setup()
  await registerTeamsControl(turn, actor, store)
  await handleTeamsControl(turn, actor, store)
  await registerTeamsControl(callback, actor, store)
  for (const kind of ["approve", "deny"] as const) {
    await handleTeamsControl({ ...callback, action: { kind, turnId: turn.id } }, actor, store)
  }
  assert.equal(writes.length, 1)
})
