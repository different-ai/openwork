import assert from "node:assert/strict"
import { test } from "node:test"
import { extractTeamsSearchResults, teamsSearchResultsSchema } from "../src/capability-sources/teams-search.js"

const chatMessageType = "#microsoft.graph.chatMessage"

function searchPage(hits: unknown[], moreResultsAvailable: unknown = false) {
  return { value: [{ hitsContainers: [{ hits, moreResultsAvailable }] }] }
}

test("Teams search unwraps and normalizes chat and channel messages in Graph order", () => {
  const json = {
    value: [
      { hitsContainers: [{ hits: [{
        hitId: "search-hit-chat",
        summary: "Search snippet, not the message body",
        resource: {
          "@odata.type": chatMessageType,
          id: "chat-message",
          chatId: "fixture-chat",
          body: { contentType: "html", content: "<p>Bring the cardboard moon.</p>" },
          from: { user: { id: "fixture-user", displayName: "Paper Astronomer" } },
        },
      }] }] },
      { hitsContainers: [{ hits: [] }, { hits: [{
        hitId: "channel-reply",
        resource: {
          "@odata.type": chatMessageType,
          channelIdentity: { teamId: "fixture-team", channelId: "fixture-channel" },
          replyToId: "channel-parent",
          webUrl: "https://teams.microsoft.com/l/message/fixture-channel/channel-reply",
        },
      }] }] },
    ],
  }

  const result = extractTeamsSearchResults(json, 0, 25)
  assert.deepEqual(result.messages.map(({ id, chatId, teamId, channelId, replyToId }) => ({ id, chatId, teamId, channelId, replyToId })), [
    { id: "chat-message", chatId: "fixture-chat", teamId: null, channelId: null, replyToId: null },
    { id: "channel-reply", chatId: null, teamId: "fixture-team", channelId: "fixture-channel", replyToId: "channel-parent" },
  ])
  assert.equal(result.messages[0]?.content, "<p>Bring the cardboard moon.</p>")
  assert.equal(result.messages[0]?.summary, "Search snippet, not the message body")
  assert.equal(result.messages[0]?.contentType, "html")
  assert.equal(result.messages[0]?.fromDisplayName, "Paper Astronomer")
  assert.equal(result.messages[0]?.fromUserId, "fixture-user")
  assert.equal(result.messages[1]?.webUrl, "https://teams.microsoft.com/l/message/fixture-channel/channel-reply")
  assert.deepEqual(teamsSearchResultsSchema.parse(result), result)
  assert.equal(Object.hasOwn(result, "nextFrom"), false)
})

test("Teams search skips malformed hits and advances by the requested size, not the number of valid hits", () => {
  const json = searchPage([
    null,
    { hitId: "no-resource" },
    { hitId: "invalid-resource", resource: [] },
    { resource: { "@odata.type": chatMessageType, id: "  " } },
    { hitId: 123, resource: { id: 456 } },
    { hitId: "not-a-message", resource: { "@odata.type": "#microsoft.graph.driveItem", id: "file" } },
    { resource: { id: "valid-message" } },
  ], true)

  const result = extractTeamsSearchResults(json, 20, 10)
  assert.deepEqual(result.messages.map(({ id }) => id), ["valid-message"])
  assert.equal(result.nextFrom, 30)
  assert.deepEqual(teamsSearchResultsSchema.parse(result), result)
})

test("Teams search returns an empty page for malformed envelopes and does not page past empty hits", () => {
  for (const json of [null, [], { value: {} }, { value: [null, { hitsContainers: [false, { hits: {} }] }] }]) {
    assert.deepEqual(extractTeamsSearchResults(json, 10, 10), { messages: [] })
  }
  assert.deepEqual(extractTeamsSearchResults(searchPage([], true), 10, 10), { messages: [] })
})

test("Teams search requires a true continuation flag and an advancing safe offset", () => {
  const hits = [{ resource: { id: "fixture-message" } }]
  const terminal = extractTeamsSearchResults(searchPage(hits), 20, 10)
  assert.equal(terminal.messages.length, 1)
  assert.equal(Object.hasOwn(terminal, "nextFrom"), false)
  assert.deepEqual(extractTeamsSearchResults(searchPage(hits, "true"), 20, 10), terminal)
  assert.deepEqual(extractTeamsSearchResults(searchPage(hits, true), 20, 0), terminal)
  assert.deepEqual(extractTeamsSearchResults(searchPage(hits, true), Number.MAX_SAFE_INTEGER, 1), terminal)
})

test("Teams search result schema requires message details and a nonnegative integer cursor when present", () => {
  assert.equal(teamsSearchResultsSchema.safeParse({ messages: [] }).success, true)
  for (const result of [
    {},
    { messages: [{ id: "incomplete-detail" }] },
    { messages: [], nextFrom: -1 },
    { messages: [], nextFrom: 1.5 },
    { messages: [], nextFrom: "20" },
    { messages: [], nextFrom: null },
  ]) {
    assert.equal(teamsSearchResultsSchema.safeParse(result).success, false)
  }
})
