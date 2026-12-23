import assert from "node:assert/strict"
import { test } from "node:test"
import {
  handBackStandingChatDesktop,
  openStandingChatDesktopSession,
  viewerStopsTurn,
  type StandingChatDesktopRunner,
} from "../src/personal-agents/standing-chat-desktop-control.js"

type Call = { method: string; args: unknown[] }

function runner(overrides: Partial<StandingChatDesktopRunner> = {}) {
  const calls: Call[] = []
  const client = {
    readSession: async (...args: unknown[]) => {
      calls.push({ method: "readSession", args })
      return { ok: true, value: { status: "busy" } }
    },
    desktopViewer: async (...args: unknown[]) => {
      calls.push({ method: "desktopViewer", args })
      return { ok: true, value: { state: "connected", url: "https://computer.example/vnc/token", expiresAt: 1, paused: true } }
    },
    desktopAction: async (...args: unknown[]) => {
      calls.push({ method: "desktopAction", args })
      return { ok: true, error: "" }
    },
    abort: async (...args: unknown[]) => {
      calls.push({ method: "abort", args })
    },
    ...overrides,
  } as unknown as StandingChatDesktopRunner
  return { client, calls }
}

test("only the first control request after taking over stops the agent's turn", () => {
  assert.equal(viewerStopsTurn({ control: true, takeover: true }), true)
  assert.equal(viewerStopsTurn({ control: true }), false)
  assert.equal(viewerStopsTurn({ control: true, takeover: false }), false)
  assert.equal(viewerStopsTurn({ control: false, takeover: true }), false)
})

test("renewing the control viewer while the person keeps control never stops anything", async () => {
  const { client, calls } = runner()
  const input = { view: "browser" as const, control: true, wake: true, origin: "https://app.example" }
  for (let renewal = 0; renewal < 3; renewal += 1) {
    const result = await openStandingChatDesktopSession(client, "hs_agent_1", "agent-chat:org:member", input)
    assert.equal(result.ok, true)
  }
  assert.deepEqual(calls.map((call) => call.method), ["readSession", "desktopViewer", "readSession", "desktopViewer", "readSession", "desktopViewer"])
  for (const call of calls.filter((entry) => entry.method === "desktopViewer")) {
    assert.deepEqual(call.args, ["hs_agent_1", { view: "browser", control: true, origin: "https://app.example" }])
  }
})

test("a woken paused computer resumes once before the viewer opens", async () => {
  let opened = 0
  const { client, calls } = runner({
    desktopViewer: (async () => {
      opened += 1
      return opened === 1
        ? { ok: true, value: { state: "paused" } }
        : { ok: true, value: { state: "connected", url: "https://computer.example/vnc/token", expiresAt: 1, paused: false } }
    }) as StandingChatDesktopRunner["desktopViewer"],
  })
  const result = await openStandingChatDesktopSession(client, "hs_agent_1", "owner", { view: "computer", control: false, wake: true, origin: "https://app.example" })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.filter((call) => call.method === "desktopAction").map((call) => call.args), [["hs_agent_1", "resume"]])
})

test("sending the next message hands the computer back to the agent", async () => {
  const { client, calls } = runner()
  assert.equal(await handBackStandingChatDesktop(client, "hs_agent_1"), true)
  assert.deepEqual(calls, [{ method: "desktopAction", args: ["hs_agent_1", "continue"] }])
})

test("handing back never blocks or fails the message when the computer can't continue", async () => {
  const refused = runner({ desktopAction: (async () => ({ ok: false, error: "teaching_active" })) as StandingChatDesktopRunner["desktopAction"] })
  assert.equal(await handBackStandingChatDesktop(refused.client, "hs_agent_1"), false)

  const unavailable = runner({ desktopAction: (async () => { throw new Error("desktop_unavailable") }) as StandingChatDesktopRunner["desktopAction"] })
  assert.equal(await handBackStandingChatDesktop(unavailable.client, "hs_agent_1"), false)

  const hanging = runner({ desktopAction: (() => new Promise(() => {})) as StandingChatDesktopRunner["desktopAction"] })
  const started = Date.now()
  assert.equal(await handBackStandingChatDesktop(hanging.client, "hs_agent_1", 20), false)
  assert.ok(Date.now() - started < 1_000)
})
