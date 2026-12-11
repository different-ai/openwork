import assert from "node:assert/strict"
import { test } from "node:test"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_upload_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-upload-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-upload-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { compareCapabilityMatches } = await import("../src/mcp/search.js")
const { searchSlackSendAsBotCapability } = await import("../src/mcp/slack-send-as-bot.js")
const {
  searchSlackUploadFilesCapability,
  slackUploadFilesPreflight,
  slackUploadFilesPreflightSchema,
  SLACK_UPLOAD_FILES_SUMMARY,
} = await import("../src/mcp/slack-upload-files.js")

const uploadQueries = [
  "slack upload",
  "upload file to slack",
  "slack attachment",
  "attach png to slack thread",
  "share screenshots in slack channel",
  "upload 4 images to a slack thread",
  "slack_upload_files",
]

for (const query of uploadQueries) {
  test(`discovers Slack file upload for ${JSON.stringify(query)}`, () => {
    const matches = searchSlackUploadFilesCapability(query, { enabled: true })
    assert.equal(matches.length, 1)
    const [match] = matches
    assert.ok(match)
    assert.equal(match.name, "slack_upload_files")
    assert.equal(match.readOnly, false)
    assert.equal(match.kind, "slack_upload_files")
    assert.match(match.hint ?? "", /\bopenwork_slack_upload\b/)
    assert.partialDeepStrictEqual(match.argumentsSchema, { required: ["channelId", "paths"] })
  })

  test(`does not discover Slack file upload when disabled for ${JSON.stringify(query)}`, () => {
    assert.deepEqual(searchSlackUploadFilesCapability(query, { enabled: false }), [])
  })
}

for (const query of [
  "send slack message",
  "post a message in slack",
  "slack dm me",
  "notify me on slack",
  "search slack",
  "read slack channel",
  "upload to google drive",
  "upload file",
  "attach file to gmail draft",
  "",
]) {
  test(`does not discover Slack file upload for ${JSON.stringify(query)}`, () => {
    assert.deepEqual(searchSlackUploadFilesCapability(query, { enabled: true }), [])
  })
}

for (const query of ["send slack message to channel", "dm me on slack", "notify me on slack"]) {
  test(`keeps text-only Slack discovery for ${JSON.stringify(query)}`, () => {
    assert.ok(searchSlackSendAsBotCapability(query).some((match) => match.name === "slack_send_as_bot"))
    assert.deepEqual(searchSlackUploadFilesCapability(query, { enabled: true }), [])
  })
}

test("reports upload and bot scores for a Slack upload search", (t) => {
  const query = "slack upload"
  const [upload] = searchSlackUploadFilesCapability(query, { enabled: true })
  const [bot] = searchSlackSendAsBotCapability(query)
  assert.ok(upload)
  assert.ok(bot)
  assert.equal(upload.name, "slack_upload_files")
  assert.equal(bot.name, "slack_send_as_bot")
  t.diagnostic(`${upload.name}: ${upload.score}; ${bot.name}: ${bot.score}`)
})

for (const [query, expectedFirst] of [
  ["upload file to slack", "slack_upload_files"],
  ["send slack message", "slack_send_as_bot"],
] as const) {
  test(`ranks ${expectedFirst} first for ${JSON.stringify(query)}`, () => {
    const matches = [
      ...searchSlackSendAsBotCapability(query),
      ...searchSlackUploadFilesCapability(query, { enabled: true }),
    ].sort(compareCapabilityMatches)
    assert.equal(matches[0]?.name, expectedFirst)
  })
}

test("catalog preflight directs the agent to the desktop without uploading", () => {
  const preflight = slackUploadFilesPreflightSchema.parse(slackUploadFilesPreflight)
  assert.equal(preflight.uploaded, false)
  assert.match(preflight.message, /nothing was uploaded/i)
  assert.match(preflight.message, /\bopenwork_slack_upload\b/)
})

test("catalog summary explains desktop inputs, approval, and the file-bytes boundary", () => {
  assert.match(SLACK_UPLOAD_FILES_SUMMARY, /\bopenwork_slack_upload\b/)
  assert.match(SLACK_UPLOAD_FILES_SUMMARY, /\bchannelId\b/)
  assert.match(SLACK_UPLOAD_FILES_SUMMARY, /\bapprov\w*\b/i)
  assert.match(SLACK_UPLOAD_FILES_SUMMARY, /cannot receive file bytes/i)
})

test("upload arguments schema excludes URL inputs", () => {
  const [match] = searchSlackUploadFilesCapability("slack_upload_files", { enabled: true })
  const schema = match?.argumentsSchema as { additionalProperties?: unknown; properties?: Record<string, unknown> } | undefined
  assert.ok(schema)
  assert.equal(schema.additionalProperties, false)
  assert.ok(schema.properties)
  assert.deepEqual(Object.keys(schema.properties).filter((key) => /url/i.test(key)), [])
})
