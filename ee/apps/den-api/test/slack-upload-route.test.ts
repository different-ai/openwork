import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono } from "hono"
import type { OrgRouteVariables } from "../src/routes/org/shared.js"
import {
  SLACK_UPLOAD_MAX_BYTES,
  SLACK_UPLOAD_MAX_FILES,
  SLACK_UPLOAD_ROUTE,
  slackUploadResponseSchema,
  type ResolveSlackUploadAccess,
  type SlackUploadAccess,
  type SlackUploadFile,
} from "../src/slack-uploads/contract.js"
import {
  fakeSlackUploads,
  pngFixtures,
  SLACK_UPLOAD_TEST_CHANNEL,
  SLACK_UPLOAD_TEST_THREAD,
  SLACK_UPLOAD_TEST_TOKEN,
} from "./slack-upload-fixtures.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_upload_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-upload-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-upload-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { db } = await import("../src/db.js")
const authResourceLookup = mock.method(db.$primary, "select", () => ({
  from: () => ({ where: async () => [{ id: "test-oauth-resource" }] }),
}))
try {
  const { auth } = await import("../src/auth.js")
  await auth.$context
} finally {
  authResourceLookup.mock.restore()
}
const { registerSlackUploadRoutes } = await import("../src/routes/org/slack-uploads.js")
const { uploadFilesToSlack } = await import("../src/slack-uploads/transport.js")

const fixtures = pngFixtures()
const [png] = fixtures
const destination = { channelId: SLACK_UPLOAD_TEST_CHANNEL }
const connectionId = "emc_TestSlack123"
const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const userId = createDenTypeId("user")
const createdAt = new Date(0)

function assertNoSecrets(text: string) {
  assert.equal(text.includes(SLACK_UPLOAD_TEST_TOKEN), false, "must not expose the Slack token")
  assert.equal(text.includes("files.slack.com"), false, "must not expose the Slack upload URL")
}

function route(options: {
  fake?: ReturnType<typeof fakeSlackUploads>
  enabled?: boolean
  interactive?: boolean
  access?: SlackUploadAccess
} = {}) {
  const fake = options.fake ?? fakeSlackUploads()
  const accessCalls: Parameters<ResolveSlackUploadAccess>[0][] = []
  const used: (readonly string[])[] = []
  const app = new Hono<{ Variables: OrgRouteVariables }>()
  app.onError((error) => {
    assertNoSecrets(error.stack ?? String(error))
    throw error
  })
  registerSlackUploadRoutes(app, {
    transportRoute: async (c, next) => {
      c.set("organizationContext", {
        organization: {
          id: organizationId, name: "Test organization", slug: "test", logo: null,
          allowedEmailDomains: null, metadata: null, createdAt, updatedAt: createdAt,
        },
        features: {} as NonNullable<OrgRouteVariables["organizationContext"]>["features"],
        currentMember: {
          id: orgMembershipId, userId, role: "member", directRole: "member", adminTeams: [],
          createdAt, joinedAt: createdAt, isOwner: false, openworkWeb: false,
        },
      })
      await next()
    },
    featureEnabled: async () => options.enabled ?? true,
    interactiveCaller: async () => options.interactive ?? true,
    markUsed: (input) => { used.push(input.keys) },
    access: async (input) => {
      accessCalls.push(input)
      return options.access ?? { ok: true, token: SLACK_UPLOAD_TEST_TOKEN, connectionId }
    },
    upload: (input) => uploadFilesToSlack({ ...input, fetch: fake.fetch }),
  })
  return {
    fake,
    accessCalls,
    used,
    post: async (form: FormData) => {
      const response = await app.request(SLACK_UPLOAD_ROUTE, { method: "POST", body: form })
      const text = await response.text()
      assertNoSecrets(text)
      return { status: response.status, body: JSON.parse(text) }
    },
  }
}

function formWith(files: readonly SlackUploadFile[], payload: string | null = JSON.stringify(destination)) {
  const form = new FormData()
  if (payload !== null) form.set("payload", payload)
  for (const file of files) {
    form.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.contentType }), file.name)
  }
  return form
}

test("posts one PNG to a Slack channel with the exact file bytes", async () => {
  const { post, fake } = route()
  const reply = await post(formWith([png]))

  assert.equal(reply.status, 200)
  const body = slackUploadResponseSchema.parse(reply.body)
  assert.equal(body.channelId, destination.channelId)
  assert.equal(body.threadTs, undefined)
  assert.equal(fake.prepared.length, 1)
  const [{ fileId }] = fake.prepared
  assert.deepEqual(body.files, [{
    id: fileId, name: png.name, size: png.bytes.byteLength,
    permalink: `https://example.slack.com/files/U0TEST/${fileId}`,
  }])
  assert.deepEqual(fake.uploaded.map((file) => file.sha256), [png.sha256])
  assert.equal(fake.completed.length, 1)
  assert.equal(fake.completed[0].body.channel_id, destination.channelId)
  assert.equal(Object.hasOwn(fake.completed[0].body, "thread_ts"), false)
})

test("posts four PNGs to an existing Slack thread in one completion", async () => {
  const { post, fake } = route()
  const initialComment = "Here are the four charts."
  const threadTs = SLACK_UPLOAD_TEST_THREAD
  const reply = await post(formWith(fixtures, JSON.stringify({ ...destination, threadTs, initialComment })))

  assert.equal(reply.status, 200)
  const body = slackUploadResponseSchema.parse(reply.body)
  assert.equal(body.channelId, destination.channelId)
  assert.equal(body.threadTs, threadTs)
  assert.deepEqual(body.files.map((file) => file.id), fake.prepared.map((file) => file.fileId))
  assert.deepEqual(fake.uploaded.map((file) => file.sha256), fixtures.map((file) => file.sha256))
  assert.deepEqual(fake.prepared.map((file) => file.authorization), fixtures.map(() => `Bearer ${SLACK_UPLOAD_TEST_TOKEN}`))
  assert.deepEqual(fake.uploaded.map((file) => file.authorization), fixtures.map(() => null))
  assert.deepEqual(fake.completed, [{
    authorization: `Bearer ${SLACK_UPLOAD_TEST_TOKEN}`,
    body: {
      files: fake.prepared.map((file) => ({ id: file.fileId, title: file.filename })),
      channel_id: destination.channelId,
      thread_ts: threadTs,
      initial_comment: initialComment,
    },
  }])
})

test("a run without a person at the desktop is refused before access or Slack calls", async () => {
  const { post, fake, accessCalls, used } = route({ interactive: false })
  const response = await post(formWith([png]))
  assert.equal(response.status, 403)
  assert.equal(response.body.error, "policy_blocked")
  assert.match(response.body.message, /nothing was uploaded/)
  assert.deepEqual(accessCalls, [])
  assert.deepEqual(fake.requests, [])
  assert.deepEqual(used, [])
})

test("feature off refuses the upload before access or Slack calls", async () => {
  const { post, fake, accessCalls } = route({ enabled: false })
  const reply = await post(formWith([png]))

  assert.equal(reply.status, 404)
  assert.deepEqual(reply.body, { error: "feature_disabled" })
  assert.deepEqual(accessCalls, [])
  assert.deepEqual(fake.requests, [])
})

for (const [status, error, message] of [
  [409, "needs_connection", "Connect a Slack account with permission to upload files."],
  [403, "policy_blocked", "Your organization blocked this connection."],
] as const) {
  test(`passes through ${status} ${error} without calling Slack`, async () => {
    const body = { error, message }
    const { post, fake, accessCalls } = route({ access: { ok: false, status, body } })
    const reply = await post(formWith([png]))

    assert.equal(reply.status, status)
    assert.deepEqual(reply.body, body)
    assert.equal(accessCalls.length, 1)
    assert.deepEqual(fake.requests, [])
  })
}

const invalidForms: [string, () => FormData, number?][] = [
  ["no files", () => formWith([])],
  ["eleven files", () => formWith(Array.from({ length: SLACK_UPLOAD_MAX_FILES + 1 }, () => png))],
  ["an empty file", () => formWith([{ ...png, bytes: new Uint8Array() }])],
  ["missing payload", () => formWith([png], null)],
  ["payload that is not JSON", () => formWith([png], "{")],
  ["a channel name instead of an ID", () => formWith([png], JSON.stringify({ channelId: "#general" }))],
  ["a bad thread timestamp", () => formWith([png], JSON.stringify({ ...destination, threadTs: "not-a-ts" }))],
  ["an unknown payload key", () => formWith([png], JSON.stringify({ ...destination, unexpected: true }))],
  ["an unexpected multipart field", () => {
    const form = formWith([png])
    form.set("unexpected", "extra")
    return form
  }],
  ["files totaling more than 4 MiB", () => formWith([{ ...png, bytes: Buffer.alloc(SLACK_UPLOAD_MAX_BYTES + 1) }]), 413],
]

for (const [label, form, otherStatus] of invalidForms) {
  test(`rejects ${label} without calling Slack`, async () => {
    const { post, fake } = route()
    const reply = await post(form())

    assert.ok(reply.status === 400 || reply.status === otherStatus, `expected invalid request, got ${reply.status}`)
    assert.equal(reply.body.error, "invalid_request")
    assert.equal(typeof reply.body.message, "string")
    assert.deepEqual(fake.requests, [])
  })
}

test("passes the requested connection and authenticated member to access", async () => {
  const { post, fake, accessCalls } = route()
  const selectedConnectionId = "emc_ExplicitSlack456"
  const reply = await post(formWith([png], JSON.stringify({ ...destination, connectionId: selectedConnectionId })))

  assert.equal(reply.status, 200)
  assert.equal(slackUploadResponseSchema.parse(reply.body).files[0].id, fake.prepared[0].fileId)
  assert.deepEqual(accessCalls, [{ organizationId, orgMembershipId, userId, connectionId: selectedConnectionId }])
  assert.equal(fake.completed.length, 1)
})

test("a third-file byte failure posts nothing and does not call completion", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind, index, url }) => kind === "bytes" && index === 2
      ? new Response(`Upload failed for ${SLACK_UPLOAD_TEST_TOKEN} at ${url}`, { status: 500 })
      : undefined,
  })
  const { post } = route({ fake })
  const reply = await post(formWith(fixtures))

  assert.equal(reply.status, 502)
  assert.equal(reply.body.error, "slack_api_error")
  assert.match(reply.body.message, /nothing was posted/i)
  assert.equal(fake.prepared.length, 3)
  assert.deepEqual(fake.uploaded.map((file) => file.sha256), fixtures.slice(0, 2).map((file) => file.sha256))
  assert.equal(fake.requests.filter(({ url }) => url.startsWith(`${fake.uploadOrigin}/`)).length, 3)
  assert.equal(fake.requests.filter(({ url }) => url.endsWith("/files.completeUploadExternal")).length, 0)
  assert.deepEqual(fake.completed, [])
})

test("a lost completion response reports an unknown outcome without retrying or leaking credentials", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind }) => {
      if (kind === "complete") throw new Error(`Connection lost: ${SLACK_UPLOAD_TEST_TOKEN} https://files.slack.com/upload/v1/F0TEST0001`)
    },
  })
  const { post } = route({ fake })
  const reply = await post(formWith([png]))

  assert.equal(reply.status, 502)
  assert.equal(reply.body.error, "slack_api_error")
  assert.equal(reply.body.outcome, "unknown")
  assert.equal(reply.body.retryable, false)
  assert.deepEqual(fake.uploaded.map((file) => file.sha256), [png.sha256])
  assert.equal(fake.requests.filter(({ url }) => url.endsWith("/files.completeUploadExternal")).length, 1)
})

test("sends only a plain basename for a multipart filename with path separators and line breaks", async () => {
  const { post, fake } = route()
  const reply = await post(formWith([{ ...png, name: "../../etc/passwd\n.png" }]))

  assert.equal(reply.status, 200)
  assert.equal(fake.prepared.length, 1)
  const { filename, fileId } = fake.prepared[0]
  assert.match(filename, /^passwd *\.png$/)
  assert.doesNotMatch(filename, /[/\\\p{Cc}\p{Cf}]/u)
  assert.deepEqual(fake.completed[0].body.files, [{ id: fileId, title: filename }])
  assert.equal(slackUploadResponseSchema.parse(reply.body).files[0].name, filename)
})
