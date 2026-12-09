import assert from "node:assert/strict"
import { test } from "node:test"
import { isTrustedSlackUploadUrl, uploadFilesToSlack } from "../src/slack-uploads/transport.js"
import {
  fakeSlackUploads,
  pngFixtures,
  SLACK_UPLOAD_TEST_CHANNEL,
  SLACK_UPLOAD_TEST_THREAD,
  SLACK_UPLOAD_TEST_TOKEN,
} from "./slack-upload-fixtures.js"

const testUpload = { token: SLACK_UPLOAD_TEST_TOKEN, channelId: SLACK_UPLOAD_TEST_CHANNEL }

function assertSequentialRequests(fake: ReturnType<typeof fakeSlackUploads>, ids: string[]) {
  const apiRequest = (method: string) => ({
    url: `${fake.apiBaseUrl}/${method}`,
    method: "POST",
    authorization: `Bearer ${SLACK_UPLOAD_TEST_TOKEN}`,
  })
  assert.deepEqual(fake.requests, [
    ...ids.flatMap((id) => [
      apiRequest("files.getUploadURLExternal"),
      { url: `${fake.uploadOrigin}/upload/v1/${id}`, method: "POST", authorization: null },
    ]),
    apiRequest("files.completeUploadExternal"),
  ])
}

test("shares a single PNG with the channel and omits unset completion fields", async () => {
  const fake = fakeSlackUploads()
  const [file] = pngFixtures()
  const result = await uploadFilesToSlack({ ...testUpload, files: [file], fetch: fake.fetch })

  assert.equal(fake.prepared.length, 1)
  const { fileId, filename, length } = fake.prepared[0]
  assert.equal(filename, "chart-1.png")
  assert.equal(length, file.bytes.byteLength)
  assert.equal(fake.uploaded.length, 1)
  assert.equal(fake.uploaded[0].sha256, file.sha256)
  assert.deepEqual(fake.uploaded[0].bytes, file.bytes)
  assert.deepEqual(fake.completed.map(({ body }) => body), [{
    channel_id: SLACK_UPLOAD_TEST_CHANNEL,
    files: [{ id: fileId, title: "chart-1.png" }],
  }])
  assert.deepEqual(result, { ok: true, files: [{
    id: fileId,
    name: "chart-1.png",
    size: file.bytes.byteLength,
    permalink: `https://example.slack.com/files/U0TEST/${fileId}`,
  }] })
  assertSequentialRequests(fake, [fileId])
})

test("uploads four PNGs sequentially and completes them together in the requested thread", async () => {
  const fake = fakeSlackUploads()
  const files = pngFixtures()
  const originalFiles = files.map((file) => ({ ...file, bytes: file.bytes.slice() }))
  const initialComment = "Charts for review & discussion."
  const result = await uploadFilesToSlack({
    ...testUpload, files, fetch: fake.fetch, threadTs: SLACK_UPLOAD_TEST_THREAD, initialComment,
  })

  const ids = fake.prepared.map(({ fileId }) => fileId)
  assert.equal(ids.length, 4)
  assert.deepEqual(fake.prepared.map(({ filename, length }) => [filename, length]),
    originalFiles.map(({ name, bytes }) => [name, bytes.byteLength]))
  assert.deepEqual(fake.uploaded.map(({ fileId }) => fileId), ids)
  assert.deepEqual(fake.uploaded.map(({ sha256 }) => sha256), originalFiles.map(({ sha256 }) => sha256))
  assert.deepEqual(fake.uploaded.map(({ bytes }) => bytes), originalFiles.map(({ bytes }) => bytes))
  assertSequentialRequests(fake, ids)
  assert.deepEqual(fake.completed.map(({ body }) => body), [{
    channel_id: SLACK_UPLOAD_TEST_CHANNEL,
    thread_ts: SLACK_UPLOAD_TEST_THREAD,
    initial_comment: initialComment,
    files: originalFiles.map(({ name }, index) => ({ id: ids[index], title: name })),
  }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.files.map(({ id, name, size }) => ({ id, name, size })),
    originalFiles.map(({ name, bytes }, index) => ({ id: ids[index], name, size: bytes.byteLength })))
  assert.deepEqual(files, originalFiles, "upload does not mutate the caller's files or bytes")
})

for (const channelId of ["G0TESTCHAN1", "D0TESTCHAN1"]) {
  test(`passes through the conversation ID ${channelId}`, async () => {
    const fake = fakeSlackUploads()
    const result = await uploadFilesToSlack({ ...testUpload, channelId, files: pngFixtures().slice(0, 1), fetch: fake.fetch })

    assert.equal(result.ok, true)
    assert.equal(fake.completed.length, 1)
    assert.equal(fake.completed[0].body.channel_id, channelId)
  })
}

test("accepts same-origin upload URLs when the Slack API base is injected", async () => {
  const apiBaseUrl = "http://127.0.0.1:9/api"
  const fake = fakeSlackUploads({ apiBaseUrl })
  const result = await uploadFilesToSlack({ ...testUpload, files: pngFixtures().slice(0, 1), fetch: fake.fetch, apiBaseUrl })

  assert.equal(result.ok, true)
  assert.equal(fake.uploaded.length, 1)
  assert.equal(fake.completed.length, 1)
  assertSequentialRequests(fake, [fake.uploaded[0].fileId])
})

test("trusts only HTTPS files.slack.com upload URLs with the default Slack API base", () => {
  const apiBaseUrl = "https://slack.com/api"
  assert.equal(isTrustedSlackUploadUrl("https://files.slack.com/upload/v1/abc", apiBaseUrl), true)
  for (const url of [
    "http://files.slack.com/upload/v1/abc",
    "https://files.slack.com.evil.example/upload/v1/abc",
    "https://evil.example/upload",
    "https://user:pass@files.slack.com/x",
    "https://files.slack.com:8443/x",
    "not a url",
  ]) {
    assert.equal(isTrustedSlackUploadUrl(url, apiBaseUrl), false, url)
  }
})

test("trusts only the injected Slack API origin when using a custom base", () => {
  const apiBaseUrl = "http://127.0.0.1:9/api"
  assert.equal(isTrustedSlackUploadUrl("http://127.0.0.1:9/upload/v1/abc", apiBaseUrl), true)
  assert.equal(isTrustedSlackUploadUrl("https://files.slack.com/upload/v1/abc", apiBaseUrl), false)
})

test("a permalink that is not an https link is left out of the result", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind }) => kind === "complete"
      ? Response.json({ ok: true, files: [{ id: "F0TEST0001", permalink: "javascript:alert(1)" }] })
      : undefined,
  })
  const [file] = pngFixtures()
  const result = await uploadFilesToSlack({
    token: SLACK_UPLOAD_TEST_TOKEN, channelId: SLACK_UPLOAD_TEST_CHANNEL, files: [file], fetch: fake.fetch,
  })
  assert.deepEqual(result, { ok: true, files: [{ id: "F0TEST0001", name: file.name, size: file.bytes.byteLength }] })
})
