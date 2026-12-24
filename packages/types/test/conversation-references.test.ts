import assert from "node:assert/strict"
import test from "node:test"
import {
  conversationMentionAtCaret,
  conversationReferencesPrompt,
  filterMemberSessions,
  memberSessionToConversationReference,
  readConversationReferencesPrompt,
  replaceConversationMention,
} from "@openwork/types/conversation-references"
import type { MemberSession } from "@openwork/types/den/remote-sessions"

function sampleSession(overrides: Partial<MemberSession> = {}): MemberSession {
  return {
    key: "session:1",
    computerId: "comp_1",
    computerLabel: "Ben's MacBook Pro",
    workspaceId: "ws_1",
    workspaceName: "openwork-repo",
    sessionId: "ses_1",
    title: "Weekly product sync",
    origin: "local",
    reach: "attachable",
    commandId: null,
    state: "idle",
    waitingFor: null,
    pending: null,
    latestStep: null,
    updatedAt: "2026-11-30T10:00:00.000Z",
    ...overrides,
  }
}

test("conversationReferencesPrompt round-trips and deduplicates references cleanly", () => {
  const refA = memberSessionToConversationReference(sampleSession())
  const refB = memberSessionToConversationReference(sampleSession({
    key: "command:cmd_2",
    sessionId: "ses_2",
    commandId: "cmd_2",
    title: "Q4 hiring plan",
    computerLabel: "Work iMac",
    reach: "reachable",
    origin: "remote",
  }))
  assert.ok(refA && refB)

  const prompt = conversationReferencesPrompt("Compare @Weekly product sync with @Q4 hiring plan", [refA, refB, refA])
  assert.ok(prompt.startsWith("[OpenWork conversation references v1]\n"))
  const parsed = readConversationReferencesPrompt(prompt)
  assert.equal(parsed.text, "Compare @Weekly product sync with @Q4 hiring plan")
  assert.deepEqual(parsed.references, [refA, refB])
})

test("readConversationReferencesPrompt leaves plain and malformed prompts untouched", () => {
  assert.deepEqual(readConversationReferencesPrompt("Just a normal message"), { text: "Just a normal message", references: [] })
  const malformed = "[OpenWork conversation references v1]\nnot-json\n[End OpenWork conversation references]\n\nHello"
  assert.deepEqual(readConversationReferencesPrompt(malformed), { text: malformed, references: [] })
})

test("memberSessionToConversationReference rejects sessions without sessionId or commandId", () => {
  assert.equal(memberSessionToConversationReference(sampleSession({ sessionId: null, commandId: null })), null)
})

test("conversationMentionAtCaret detects @ mentions at start or after whitespace and supports spaces", () => {
  assert.deepEqual(conversationMentionAtCaret("@", 1), { query: "", start: 0, end: 1 })
  assert.deepEqual(conversationMentionAtCaret("Check @weekly report", 20), { query: "weekly report", start: 6, end: 20 })
  assert.equal(conversationMentionAtCaret("email@example.com", 17), null)
  assert.equal(conversationMentionAtCaret("hello @ world", 13), null)
  assert.equal(conversationMentionAtCaret("hello @one\ntwo", 14), null)
})

test("replaceConversationMention swaps only the active @ span and places caret after space", () => {
  const result = replaceConversationMention("Look at @week please", { start: 8, end: 13 }, "Weekly product sync")
  assert.equal(result.text, "Look at @Weekly product sync please")
  assert.equal(result.caret, "Look at @Weekly product sync".length)

  const atEnd = replaceConversationMention("Look at @week", { start: 8, end: 13 }, "Weekly product sync")
  assert.equal(atEnd.text, "Look at @Weekly product sync ")
  assert.equal(atEnd.caret, atEnd.text.length)
})

test("filterMemberSessions matches title, computerLabel, and workspaceName and preserves recency", () => {
  const sessions = [
    sampleSession({ key: "s1", title: "Weekly product sync", computerLabel: "Ben's MacBook Pro", workspaceName: "product" }),
    sampleSession({ key: "s2", title: "Release checklist", computerLabel: "Linux build box", workspaceName: "infra" }),
    sampleSession({ key: "s3", title: "Weekly infra review", computerLabel: "Linux build box", workspaceName: "infra" }),
  ]
  assert.deepEqual(filterMemberSessions(sessions, "").map((s) => s.key), ["s1", "s2", "s3"])
  assert.deepEqual(filterMemberSessions(sessions, "weekly").map((s) => s.key), ["s1", "s3"])
  assert.deepEqual(filterMemberSessions(sessions, "linux weekly").map((s) => s.key), ["s3"])
  assert.deepEqual(filterMemberSessions(sessions, "", { excludeKeys: new Set(["s2"]) }).map((s) => s.key), ["s1", "s3"])
})
