import { expect, test } from "bun:test"
import type { CloudChatBinding } from "@openwork/types/den/remote-sessions"
import { createCloudRunStarter } from "../src/react-app/domains/session/chat/use-start-cloud-run"

const emptyBinding: CloudChatBinding = { computerId: null, revision: null, label: null, folder: null }

function fixture() {
  const start = createCloudRunStarter()
  const creates: { sessionId: string; title: string }[] = []
  const sends: Record<string, unknown>[] = []
  const selections: { computerId: string | null; revision: string | null }[] = []
  let reads = 0
  let binding = emptyBinding
  let current = true
  let lostCreate = false
  let lostBinding = false
  let wrongReceipt = false
  let switchedAfterSend = false
  let sendsAccepted = 0
  const messages = new Set<unknown>()
  const client = {
    async createCloudChat(_org: string, chat: { sessionId: string; title: string }) {
      creates.push(chat)
      if (lostCreate) throw new Error("Lost create response")
      return chat
    },
    async getCloudChatBinding() {
      reads++
      return binding
    },
    async setCloudChatBinding(_org: string, _sessionId: string, choice: { computerId: string | null; revision: string | null }) {
      selections.push(choice)
      binding = { ...choice, revision: "revision-a", label: "Laptop", folder: "/shared" }
      if (lostBinding) throw new Error("Lost binding response")
      return binding
    },
    async remoteSessionAction(_org: string, action: string, input: Record<string, unknown>) {
      expect(action).toBe("send")
      sends.push(input)
      if (!messages.has(input.messageId)) {
        messages.add(input.messageId)
        sendsAccepted++
      }
      if (switchedAfterSend) current = false
      return { state: "accepted", sessionId: input.sessionId, messageId: wrongReceipt ? "wrong" : input.messageId }
    },
  }
  return {
    run: (prompt: string, computerId: string | null = null, scope = "member-a") => start({ client, organizationId: "org", scope, draftKey: "draft", isCurrent: () => current }, { prompt, computerId }),
    creates, sends, selections,
    reads: () => reads,
    accepted: () => sendsAccepted,
    loseCreate(value: boolean) { lostCreate = value },
    loseBinding(value: boolean) { lostBinding = value },
    wrongReceipt(value: boolean) { wrongReceipt = value },
    setBinding(value: CloudChatBinding) { binding = value },
    switchAfterSend(value: boolean) { switchedAfterSend = value; current = true },
  }
}

test("starts one Cloud chat and keyed turn without a computer or local settings", async () => {
  const f = fixture()
  const prompt = "A".repeat(150)
  const { sessionId, title } = await f.run(prompt)
  expect(sessionId).toMatch(/^ses_[a-f0-9]{32}$/)
  expect(title).toHaveLength(120)
  expect(f.creates).toEqual([{ sessionId, title }])
  expect(f.sends).toEqual([{ sessionId, cloudChat: true, messageId: expect.stringMatching(/^msg_[a-f0-9]{32}$/), prompt, expectedBindingRevision: null }])
  expect(f.selections).toEqual([])
  expect(f.reads()).toBe(0)
})

test("retry keeps the creation ID if the first result was lost", async () => {
  const f = fixture()
  f.loseCreate(true)
  await expect(f.run("Plan tomorrow")).rejects.toThrow("Lost create response")
  expect(f.sends).toEqual([])
  f.loseCreate(false)
  const result = await f.run("Plan tomorrow")
  expect(f.creates).toEqual([result, result])
  expect(f.accepted()).toBe(1)
})

test("retry reconciles a lost binding response and sends on its exact revision", async () => {
  const f = fixture()
  f.loseBinding(true)
  await expect(f.run("Plan tomorrow", "laptop")).rejects.toThrow("Lost binding response")
  expect(f.sends).toEqual([])
  await f.run("Plan tomorrow", "laptop")
  expect(f.creates).toHaveLength(1)
  expect(f.reads()).toBe(1)
  expect(f.selections).toEqual([{ computerId: "laptop", revision: null }])
  expect(f.sends[0]?.expectedBindingRevision).toBe("revision-a")
})

test("retry does not overwrite a different computer after a lost binding response", async () => {
  const f = fixture()
  f.loseBinding(true)
  await expect(f.run("Plan tomorrow", "laptop")).rejects.toThrow("Lost binding response")
  f.setBinding({ computerId: "studio", revision: "revision-b", label: "Studio", folder: "/shared" })
  await expect(f.run("Plan tomorrow", "laptop")).rejects.toThrow("computer changed")
  expect(f.selections).toHaveLength(1)
  expect(f.sends).toEqual([])
})

test("an unconfirmed turn can be retried only with its original IDs and revision", async () => {
  const f = fixture()
  f.wrongReceipt(true)
  await expect(f.run("Plan tomorrow", "laptop")).rejects.toThrow("Couldn’t confirm your message")
  f.setBinding({ computerId: "studio", revision: "revision-b", label: "Studio", folder: "/shared" })
  f.wrongReceipt(false)
  await f.run("Plan tomorrow", "laptop")
  expect(f.creates).toHaveLength(1)
  expect(f.selections).toHaveLength(1)
  expect(f.sends[0]).toEqual(f.sends[1])
  expect(f.sends[1]?.expectedBindingRevision).toBe("revision-a")
  expect(f.accepted()).toBe(1)
})

test("a different account cannot use the retry IDs or open the original account’s accepted chat", async () => {
  const f = fixture()
  f.switchAfterSend(true)
  await expect(f.run("Plan tomorrow")).rejects.toThrow("account changed")
  f.switchAfterSend(false)
  await f.run("Plan tomorrow", null, "member-b")
  await f.run("Plan tomorrow")
  expect(f.creates).toHaveLength(2)
  expect(f.sends[0]?.messageId).not.toBe(f.sends[1]?.messageId)
  expect(f.sends[0]).toEqual(f.sends[2])
})

test("concurrent submissions on one draft admit only one start", async () => {
  const f = fixture()
  const first = f.run("Plan tomorrow")
  await expect(f.run("Plan tomorrow")).rejects.toThrow("already being sent")
  await first
  expect(f.creates).toHaveLength(1)
  expect(f.sends).toHaveLength(1)
})
