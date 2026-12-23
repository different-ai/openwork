import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

export const chats = "/v1/cloud/chats"
const remote = "/v1/remote-sessions"

export function requireStatus(result, status, operation) {
  assert.equal(result.status, status, `${operation}: ${result.body?.error ?? "unexpected HTTP status"}`)
  return result.body
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`
}

export function managedChats(t) {
  return function chat(as, title) {
    const sessionId = newId("ses")
    const reference = { cloudChat: true, sessionId }
    const bindingPath = `${chats}/${sessionId}/computer`
    const load = async () => requireStatus(await as("POST", `${remote}/read`, { ...reference, limit: 60 }), 200, "read the chat")
    const tools = snapshot => snapshot.messages.flatMap(message => message.parts ?? []).filter(part => part.type === "tool")
    return {
      sessionId, bindingPath, load, tools,
      create: async () => requireStatus(await as("POST", chats, { sessionId, title }), 200, "create the chat"),
      binding: async () => requireStatus(await as("GET", bindingPath), 200, "get the selection"),
      select: async revision => requireStatus(await as("PUT", bindingPath, { computerId: "managed", revision }), 200, "select the Cloud sandbox"),
      file: (path, revision) => as("POST", `${bindingPath}/file`, { path, revision }),
      async turn(prompt, revision) {
        const messageId = newId("msg")
        const started = performance.now()
        requireStatus(await as("POST", `${remote}/send`, { ...reference, messageId, prompt, expectedBindingRevision: revision }), 200, `send "${prompt}"`)
        for (let attempt = 0; attempt < 600; attempt++) {
          t.signal.throwIfAborted()
          const snapshot = await load()
          assert.ok(!(snapshot.pendingItems ?? []).length && !snapshot.pending, "Auto must not ask before an ordinary call in the Cloud sandbox")
          const start = snapshot.messages.findIndex(message => message.id === messageId && message.role === "user")
          const reply = start < 0 ? [] : snapshot.messages.slice(start + 1)
          const { runs } = requireStatus(await as("GET", `${chats}/${sessionId}/runs`), 200, "get run history")
          const run = runs.find(candidate => candidate.messageId === messageId)
          if (snapshot.status === "idle" && reply.length && run && ["completed", "failed", "cancelled"].includes(run.status)) {
            assert.equal(run.status, "completed", `The turn "${prompt}" did not complete: ${JSON.stringify(snapshot.terminalError ?? reply)}`)
            return { reply, run, ms: Math.round(performance.now() - started), calls: reply.flatMap(message => message.parts ?? []).filter(part => part.type === "tool") }
          }
          await delay(100, undefined, { signal: t.signal })
        }
        assert.fail(`The turn "${prompt}" did not settle`)
      },
    }
  }
}
