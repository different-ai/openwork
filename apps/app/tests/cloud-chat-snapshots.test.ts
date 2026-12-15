import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import * as den from "../src/app/lib/den"
import { dispatchDenSettingsChanged } from "../src/app/lib/den-session-events"
import type { DenSettings } from "../src/app/lib/den-types"
import type { RemoteTranscriptPage } from "../src/lib/remote-session-thread"
import type { CloudChatAddress } from "../src/react-app/domains/session/remote-threads/cloud-chat-snapshots"
import { cloudSessionDraftScope } from "../src/react-app/domains/session/sync/draft-store"
import { publishVerifiedDenIdentity, type VerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context"

const ownsDom = !GlobalRegistrator.isRegistered
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })

const { clearCloudChats, cloudChatEpoch, currentCloudChat, forgetCloudChat, peekCloudChat, rememberCloudChat } =
  await import("../src/react-app/domains/session/remote-threads/cloud-chat-snapshots")

const owner = { principalId: "member_a", organizationId: "org_chat" }
const otherOwner = { ...owner, principalId: "member_b" }
const initialSettings: DenSettings = {
  baseUrl: "https://den.example.test",
  apiBaseUrl: "https://api.example.test",
  authToken: "fixture-session-a",
  activeOrgId: owner.organizationId,
}
let settings = initialSettings

function address(sessionId = "ses_examplechat0000000", identity: VerifiedDenIdentity = owner): CloudChatAddress {
  const scope = cloudSessionDraftScope(identity)
  if (!scope) throw new Error("Invalid test identity")
  return { org: identity.organizationId, scope, sessionId }
}

function page(text = "Here is the launch plan."): RemoteTranscriptPage {
  return {
    title: "Launch plan",
    messages: [{ id: "msg_chat", role: "assistant", text, steps: 0, error: null, createdAt: 1, completedAt: 2, parts: [{ type: "text", text }] }],
    nextCursor: null,
  }
}

function changeSettings(next: DenSettings) {
  settings = next
  dispatchDenSettingsChanged({ settings })
}

const chat = address()
const sibling = address("ses_examplechat0000001")

let restoreSettings: () => void
beforeEach(() => {
  settings = initialSettings
  const read = spyOn(den, "readDenSettings").mockImplementation(() => settings)
  restoreSettings = () => read.mockRestore()
  publishVerifiedDenIdentity(owner)
  clearCloudChats()
})

afterEach(() => {
  publishVerifiedDenIdentity(null)
  clearCloudChats()
  restoreSettings()
})

afterAll(async () => {
  if (ownsDom) await GlobalRegistrator.unregister()
})

test("requires a verified owner and never shares a chat with another member of the same org", () => {
  const sameChatForOtherOwner = address(chat.sessionId, otherOwner)
  expect(currentCloudChat(chat)).toBe(true)
  const epoch = cloudChatEpoch(chat)
  rememberCloudChat(chat, page())
  expect(peekCloudChat(chat)?.page.messages[0]?.text).toBe("Here is the launch plan.")
  expect(cloudChatEpoch(chat)).toBe(epoch)
  expect(currentCloudChat(sameChatForOtherOwner)).toBe(false)

  publishVerifiedDenIdentity(otherOwner)
  expect(currentCloudChat(chat)).toBe(false)
  expect(peekCloudChat(chat)).toBeNull()
  expect(peekCloudChat(sameChatForOtherOwner)).toBeNull()

  publishVerifiedDenIdentity(null)
  expect(currentCloudChat(chat)).toBe(false)
  rememberCloudChat(chat, page("Not verified"))
  publishVerifiedDenIdentity(owner)
  expect(cloudChatEpoch(chat)).not.toBe(epoch)
  expect(peekCloudChat(chat)).toBeNull()
})

const settingsUpdates: [string, Partial<DenSettings>][] = [
  ["Den origin", { baseUrl: "https://other-den.example.test" }],
  ["API origin", { apiBaseUrl: "https://other-api.example.test" }],
  ["login session", { authToken: "fixture-session-b" }],
  ["active org", { activeOrgId: "org_other" }],
]

test.each(settingsUpdates)("revokes the old snapshot and epoch after a %s round trip without reading it", (_label, update) => {
  const epoch = cloudChatEpoch(chat)
  rememberCloudChat(chat, page())
  expect(peekCloudChat(chat)).not.toBeNull()

  changeSettings({ ...initialSettings, ...update })
  changeSettings(initialSettings)

  expect(cloudChatEpoch(chat)).not.toBe(epoch)
  expect(peekCloudChat(chat)).toBeNull()
})

test("an inventory change discards warm transcripts and invalidates in-flight requests", () => {
  const epoch = cloudChatEpoch(chat)
  rememberCloudChat(chat, page())
  window.dispatchEvent(new Event("openwork-cloud-inventory-changed"))
  expect(peekCloudChat(chat)).toBeNull()
  expect(cloudChatEpoch(chat)).not.toBe(epoch)
})

test("a cache hit does not extend the hard 30-second TTL", () => {
  const at = 100_000
  const clock = spyOn(Date, "now").mockReturnValue(at)
  try {
    rememberCloudChat(chat, page(), at)
    expect(peekCloudChat(chat)?.at).toBe(at)
    clock.mockReturnValue(at + 29_999)
    expect(peekCloudChat(chat)?.at).toBe(at)
    clock.mockReturnValue(at + 30_000)
    expect(peekCloudChat(chat)).toBeNull()
  } finally {
    clock.mockRestore()
  }
})

test("keeps eight snapshots and evicts the least recently used chat", () => {
  const chats = Array.from({ length: 9 }, (_, index) => address(`ses_examplechat000000${index}`))
  for (const [index, entry] of chats.slice(0, 8).entries()) rememberCloudChat(entry, page(`chat ${index}`))
  expect(peekCloudChat(chat)?.page.messages[0]?.text).toBe("chat 0")

  const newest = address("ses_examplechat0000008")
  rememberCloudChat(newest, page("chat 8"))

  expect(peekCloudChat(sibling)).toBeNull()
  for (const entry of chats.filter(entry => entry.sessionId !== sibling.sessionId)) {
    expect(peekCloudChat(entry)).not.toBeNull()
  }
})

test("does not retain an oversized transcript verbatim", () => {
  const oversized = "é".repeat(10 * 1024 * 1024)
  rememberCloudChat(chat, page(oversized))
  const cached = peekCloudChat(chat)?.page
  expect(cached?.messages[0]?.text === oversized).toBe(false)
  expect(cached?.messages[0]?.parts.some(part => part.type === "text" && part.text === oversized) ?? false).toBe(false)
})

test("a cached transcript never restores a pending approval or attachment bytes", () => {
  const file = { name: "notes.txt", mime: "text/plain", data: "Zml4dHVyZS1maWxlLWJ5dGVz" }
  const transcript: RemoteTranscriptPage = {
    ...page(),
    messages: [{ id: "msg_file", role: "user", text: "Read the notes", steps: 0, error: null, createdAt: 1, completedAt: null, parts: [], files: [file] }],
    pending: { kind: "permission", requestId: "per_chat", title: "Read notes", detail: "Read the attached file" },
  }
  rememberCloudChat(chat, transcript)

  const cached = peekCloudChat(chat)?.page
  expect(cached?.messages[0]?.text).toBe("Read the notes")
  expect(cached?.pending ?? null).toBeNull()
  expect(JSON.stringify(cached)).not.toContain(file.data)
  expect(transcript.pending?.requestId).toBe("per_chat")
})

test("forget revokes one chat, while clear revokes all addresses including in-flight reads with no snapshot", () => {
  const unread = address("ses_examplechat0000002")
  rememberCloudChat(chat, page())
  rememberCloudChat(sibling, page("The other chat"))
  const chatEpoch = cloudChatEpoch(chat)

  forgetCloudChat(chat)
  expect(peekCloudChat(chat)).toBeNull()
  expect(cloudChatEpoch(chat)).not.toBe(chatEpoch)
  expect(peekCloudChat(sibling)?.page.messages[0]?.text).toBe("The other chat")

  const siblingEpoch = cloudChatEpoch(sibling)
  const unreadEpoch = cloudChatEpoch(unread)
  clearCloudChats()
  expect(peekCloudChat(sibling)).toBeNull()
  expect(cloudChatEpoch(sibling)).not.toBe(siblingEpoch)
  expect(cloudChatEpoch(unread)).not.toBe(unreadEpoch)
})

test("remembering, reading, and evicting a transcript never writes to browser storage", () => {
  const write = spyOn(Storage.prototype, "setItem")
  const remove = spyOn(Storage.prototype, "removeItem")
  const clear = spyOn(Storage.prototype, "clear")
  try {
    rememberCloudChat(chat, page())
    expect(peekCloudChat(chat)).not.toBeNull()
    forgetCloudChat(chat)
    clearCloudChats()
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
  } finally {
    clear.mockRestore()
    remove.mockRestore()
    write.mockRestore()
  }
})
