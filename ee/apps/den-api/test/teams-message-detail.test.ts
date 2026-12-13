import assert from "node:assert/strict"
import { test } from "node:test"
import { extractTeamsMessageDetail, teamsMessageDetailSchema } from "../src/capability-sources/teams-message-detail.js"

const emptyDetail = {
  id: "",
  chatId: null,
  teamId: null,
  channelId: null,
  replyToId: null,
  webUrl: null,
  subject: null,
  content: null,
  contentType: null,
  createdDateTime: null,
  lastModifiedDateTime: null,
  deletedDateTime: null,
  messageType: null,
  fromDisplayName: null,
  fromUserId: null,
  mentions: [],
  reactions: [],
  attachments: [],
}

function assertDetail(input: unknown, expected: unknown) {
  const detail = extractTeamsMessageDetail(input)
  assert.deepEqual(detail, expected)
  assert.deepEqual(teamsMessageDetailSchema.parse(detail), expected)
}

test("extracts a channel reply with its HTML, author, and rich metadata", () => {
  const createdDateTime = "2041-07-03T12:00:00Z"
  const lastModifiedDateTime = "2041-07-03T12:01:00Z"
  const content = '<div>Ready, <at id="0">Sample User</at>?</div>'
  const webUrl = "https://teams.microsoft.com/l/message/channel-fixture/reply-fixture"

  assertDetail({
    id: "reply-fixture",
    channelIdentity: { teamId: "team-fixture", channelId: "channel-fixture" },
    replyToId: "parent-fixture",
    webUrl,
    subject: "Paper planetarium",
    body: { contentType: "html", content },
    createdDateTime,
    lastModifiedDateTime,
    messageType: "message",
    from: { user: { id: "user-fixture", displayName: "Sample User" } },
    mentions: [
      { id: 0, mentionText: "Sample User", mentioned: { user: { id: "user-fixture" } } },
      { id: 1, mentionText: "Workshop", mentioned: { conversation: { id: "channel-fixture" } } },
      { id: 2, mentionText: "Sample Bot", mentioned: { application: { id: "app-fixture" } } },
      { id: 3, mentionText: "Builders", mentioned: { tag: { id: "tag-fixture" } } },
    ],
    reactions: [{
      reactionType: "like",
      displayName: "Like",
      createdDateTime: lastModifiedDateTime,
      user: { user: { id: "reactor-fixture", displayName: "Sample Reactor" } },
    }],
    attachments: [{
      id: "attachment-fixture",
      name: "diagram.pdf",
      contentType: "reference",
      teamsAppId: "app-fixture",
      contentUrl: "https://example.com/diagram.pdf",
      content: "not part of the metadata",
    }],
  }, {
    ...emptyDetail,
    id: "reply-fixture",
    teamId: "team-fixture",
    channelId: "channel-fixture",
    replyToId: "parent-fixture",
    webUrl,
    subject: "Paper planetarium",
    content,
    contentType: "html",
    createdDateTime,
    lastModifiedDateTime,
    messageType: "message",
    fromDisplayName: "Sample User",
    fromUserId: "user-fixture",
    mentions: [
      { id: 0, mentionText: "Sample User", userId: "user-fixture", conversationId: null, applicationId: null, tagId: null },
      { id: 1, mentionText: "Workshop", userId: null, conversationId: "channel-fixture", applicationId: null, tagId: null },
      { id: 2, mentionText: "Sample Bot", userId: null, conversationId: null, applicationId: "app-fixture", tagId: null },
      { id: 3, mentionText: "Builders", userId: null, conversationId: null, applicationId: null, tagId: "tag-fixture" },
    ],
    reactions: [{ reactionType: "like", displayName: "Like", createdDateTime: lastModifiedDateTime, userId: "reactor-fixture", userDisplayName: "Sample Reactor" }],
    attachments: [{ id: "attachment-fixture", name: "diagram.pdf", contentType: "reference", teamsAppId: "app-fixture" }],
  })
})

test("reads the chatMessage resource rather than the search hit envelope", () => {
  const deletedDateTime = "2041-07-03T12:02:00Z"
  assertDetail({
    id: "hit-fixture",
    summary: "Search preview",
    resource: {
      id: "message-fixture",
      chatId: "chat-fixture",
      body: { contentType: "text", content: "" },
      from: { application: { id: "app-fixture", displayName: "Sample Bot" } },
      deletedDateTime,
    },
  }, {
    ...emptyDetail,
    id: "message-fixture",
    chatId: "chat-fixture",
    content: "",
    contentType: "text",
    fromDisplayName: "Sample Bot",
    deletedDateTime,
  })
})

test("normalizes missing and mistyped message fields without coercion", () => {
  for (const input of [undefined, null, 42, "message", [], {}, {
    id: 42,
    chatId: [],
    channelIdentity: { teamId: false, channelId: 1 },
    replyToId: 0,
    webUrl: {},
    subject: true,
    body: { content: {}, contentType: 1 },
    createdDateTime: 5,
    from: { user: { id: 6, displayName: false } },
    mentions: {},
    reactions: "like",
    attachments: null,
  }]) assertDetail(input, emptyDetail)
})

test("drops non-object collection entries and normalizes incomplete metadata", () => {
  assertDetail({
    id: "message-fixture",
    mentions: [null, [], { id: 1.5, mentionText: "Sample User", mentioned: { user: { id: 5 } } }],
    reactions: [true, { reactionType: "like", user: { user: [] } }],
    attachments: ["diagram.pdf", { id: "file-fixture", name: false }],
  }, {
    ...emptyDetail,
    id: "message-fixture",
    mentions: [{ id: null, mentionText: "Sample User", userId: null, conversationId: null, applicationId: null, tagId: null }],
    reactions: [{ reactionType: "like", displayName: null, createdDateTime: null, userId: null, userDisplayName: null }],
    attachments: [{ id: "file-fixture", name: null, contentType: null, teamsAppId: null }],
  })
})

test("the detail schema rejects missing fields and invalid id or metadata types", () => {
  for (const input of [
    {},
    { ...emptyDetail, id: null },
    { ...emptyDetail, chatId: 7 },
    { ...emptyDetail, mentions: [{ id: "0", mentionText: null, userId: null, conversationId: null, applicationId: null, tagId: null }] },
    { ...emptyDetail, reactions: {} },
    { ...emptyDetail, attachments: [{ id: "file-fixture", name: false, contentType: null, teamsAppId: null }] },
  ]) assert.equal(teamsMessageDetailSchema.safeParse(input).success, false)
})
