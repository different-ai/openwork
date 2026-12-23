import assert from "node:assert/strict"
import { test } from "node:test"
import { renderTeamsRichMessage, teamsRichMessageSchema } from "../src/capability-sources/teams-rich-message.js"

const firstUserId = "11111111-1111-4111-8111-111111111111"
const secondUserId = "22222222-2222-4222-8222-222222222222"
const content = "Release ready."

function html(message: ReturnType<typeof renderTeamsRichMessage>) {
  const { body } = message
  assert.ok(body && typeof body === "object")
  assert.ok("contentType" in body && "content" in body)
  assert.equal(body.contentType, "html")
  assert.equal(typeof body.content, "string")
  return body.content
}

test("Teams rich messages accept content alone and reject unknown fields at every level", () => {
  assert.deepEqual(teamsRichMessageSchema.parse({ content }), { content })
  for (const input of [
    {},
    { content: 123 },
    { content, body: { contentType: "html", content: "Raw Graph payload" } },
    { content, mentions: [{ userId: firstUserId, displayName: "Ada", id: 23 }] },
    { content, links: [{ label: "Checklist", url: "https://example.com/checklist", target: "_blank" }] },
  ]) {
    assert.equal(teamsRichMessageSchema.safeParse(input).success, false, JSON.stringify(input))
  }
})

test("Teams rich messages require GUIDs for mention targets and HTTPS URLs for links", () => {
  for (const userId of ["not-a-guid", "11111111-1111-4111-8111-11111111111g"]) {
    assert.equal(teamsRichMessageSchema.safeParse({ content, mentions: [{ userId, displayName: "Ada" }] }).success, false, userId)
  }
  for (const url of ["http://example.com/checklist", "javascript:alert(1)", "https://", "/checklist"]) {
    assert.equal(teamsRichMessageSchema.safeParse({ content, links: [{ label: "Checklist", url }] }).success, false, url)
  }
})

test("Teams renders heading, content, and link labels as escaped text in the Graph HTML body", () => {
  const message = renderTeamsRichMessage(teamsRichMessageSchema.parse({
    heading: "<Release> & checklist",
    content: 'Review <at id="9">Fake</at> & <b>draft</b>.',
    links: [{ label: "<Open> & review", url: "https://example.com/checklist?phase=1&view=short" }],
  }))
  const body = html(message)
  assert.match(body, /&lt;Release&gt; &amp; checklist/)
  assert.match(body, /&lt;\/at&gt; &amp; &lt;b&gt;draft&lt;\/b&gt;/)
  assert.match(body, /<a\b[^>]*href="https:\/\/example\.com\/checklist\?phase=1&amp;view=short"[^>]*>&lt;Open&gt; &amp; review<\/a>/)
  assert.doesNotMatch(body, /<at\b|<b>draft<\/b>/)
  assert.deepEqual(message.mentions ?? [], [])
})

test("Teams assigns zero-based HTML mention tags that match Graph user identities", () => {
  const mentions = [
    { userId: firstUserId, displayName: "Ada & <Team>" },
    { userId: secondUserId, displayName: "Sam" },
  ]
  const message = renderTeamsRichMessage(teamsRichMessageSchema.parse({ content, mentions }))
  const body = html(message)
  assert.ok(body.includes(content))
  assert.deepEqual(body.match(/<at\b[^>]*>.*?<\/at>/g), [
    '<at id="0">Ada &amp; &lt;Team&gt;</at>',
    '<at id="1">Sam</at>',
  ])
  const graphMentions = message.mentions as Array<{ id: number; mentionText: string; mentioned: { user: { id: string; displayName: string } } }>
  assert.ok(Array.isArray(graphMentions))
  assert.deepEqual(graphMentions.map(({ id, mentionText, mentioned }) => [id, mentionText, mentioned.user.id, mentioned.user.displayName]), [
    [0, mentions[0]!.displayName, firstUserId, mentions[0]!.displayName],
    [1, mentions[1]!.displayName, secondUserId, mentions[1]!.displayName],
  ])
})
