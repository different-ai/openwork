import { afterEach, expect, test } from "bun:test"
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter"
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter"
import { getMessageStopped } from "../src/components/chat/utils"

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

test("a reply the engine recorded as stopped is marked stopped, without becoming an error", async () => {
  const reply = (id: string, error?: { type: string; message?: string }) => ({
    id, type: "assistant", sessionID: "ses_fixture", time: { created: 2, completed: 3 }, ...(error ? { error } : {}),
    content: [{ type: "text", id: `${id}_text`, text: "Partial answer" }],
  })
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async () => Response.json({ data: [
    { id: "msg_user", type: "user", sessionID: "ses_fixture", time: { created: 1 }, text: "Go" },
    reply("msg_done"), reply("msg_stopped", { type: "aborted", message: "Aborted" }),
  ] }) })
  const client = createClientV2("http://localhost/w/ws/opencode2", "/workspace", {})
  const result = await client.session.messages({ sessionID: "ses_fixture" })
  const messages = snapshotToUIMessages({ messages: result.data ?? [] })
  expect(messages.map(message => [message.id, getMessageStopped(message)])).toEqual([
    ["msg_user", false], ["msg_done", false], ["msg_stopped", true],
  ])
})
