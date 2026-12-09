import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createServer, type IncomingHttpHeaders } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock, test, type TestContext } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono } from "hono"
import type { ServerConfig } from "../../../../apps/server/src/types.js"
import type { OrgRouteVariables } from "../src/routes/org/shared.js"
import { SLACK_UPLOAD_ROUTE, type SlackUploadAccess } from "../src/slack-uploads/contract.js"
import {
  fakeSlackUploads,
  pngFixtures,
  sha256,
  SLACK_UPLOAD_TEST_CHANNEL,
  SLACK_UPLOAD_TEST_THREAD,
  SLACK_UPLOAD_TEST_TOKEN,
} from "./slack-upload-fixtures.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_upload_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-upload-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-upload-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { callOpenWorkCloudUploadAction } = await import("../../../../apps/server/src/extensions/cloud-uploads.ts")
const { ApiError } = await import("../../../../apps/server/src/errors.js")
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

const cloudOrigin = "https://cloud.example.test"
const denToken = "test-den-token"
const denAuthorization = `Bearer ${denToken}`
const slackAuthorization = `Bearer ${SLACK_UPLOAD_TEST_TOKEN}`
const preparePath = "/api/files.getUploadURLExternal"
const completePath = "/api/files.completeUploadExternal"
const channelId = SLACK_UPLOAD_TEST_CHANNEL

async function setup(t: TestContext, options: {
  authorization?: string
  enabled?: boolean
  accessRefusal?: Extract<SlackUploadAccess, { ok: false }>
  failure?: "third-bytes" | "lost-completion"
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "slack-upload-e2e-")))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, "workspace")
  const charts = join(workspace, "charts")
  await mkdir(charts, { recursive: true })
  const fixtures = pngFixtures()
  const paths = fixtures.map(({ name }) => join("charts", name))
  await Promise.all(fixtures.map(({ bytes }, index) => writeFile(join(workspace, paths[index]), bytes)))

  const slackRequests: { path: string; method: string; headers: IncomingHttpHeaders; body: Buffer }[] = []
  const adapterErrors: unknown[] = []
  const disconnected = new Error("Simulated lost Slack completion response")
  let fake!: ReturnType<typeof fakeSlackUploads>
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const path = request.url ?? "/"
      const method = request.method ?? "GET"
      slackRequests.push({ path, method, headers: request.headers, body })
      const headers = new Headers()
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        headers.append(request.rawHeaders[index], request.rawHeaders[index + 1])
      }
      const reply = await fake.fetch(new URL(path, fake.uploadOrigin), {
        method, headers, ...(body.length ? { body: new Uint8Array(body) } : {}),
      })
      response.writeHead(reply.status, Object.fromEntries(reply.headers))
      response.end(Buffer.from(await reply.arrayBuffer()))
    } catch (error) {
      if (error !== disconnected) adapterErrors.push(error)
      response.destroy()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    assert.deepEqual(adapterErrors, [])
  })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const slackOrigin = `http://127.0.0.1:${address.port}`
  const apiBaseUrl = `${slackOrigin}/api`
  fake = fakeSlackUploads({
    apiBaseUrl,
    intercept: ({ kind, index }) => {
      if (options.failure === "third-bytes" && kind === "bytes" && index === 2) {
        return new Response("Simulated failed byte upload", { status: 500 })
      }
      if (options.failure === "lost-completion" && kind === "complete") throw disconnected
    },
  })

  const organizationId = createDenTypeId("organization")
  const orgMembershipId = createDenTypeId("member")
  const userId = createDenTypeId("user")
  const createdAt = new Date(0)
  const app = new Hono<{ Variables: OrgRouteVariables }>()
  const denRequests: Request[] = []
  const slackFetches: string[] = []
  const unexpectedUrls: string[] = []
  const blockUrl = (url: string): never => {
    unexpectedUrls.push(url)
    throw new Error(`Unexpected upload endpoint: ${url}`)
  }
  t.after(() => assert.deepEqual(unexpectedUrls, []))
  registerSlackUploadRoutes(app, {
    transportRoute: async (c, next) => {
      if (c.req.header("authorization") !== denAuthorization) return c.json({ error: "unauthorized" }, 401)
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
    interactiveCaller: async () => true,
    markUsed: () => undefined,
    access: async () => options.accessRefusal ?? { ok: true, token: SLACK_UPLOAD_TEST_TOKEN, connectionId: "emc_test", apiBaseUrl },
    upload: (input) => uploadFilesToSlack({
      ...input,
      fetch: async (url, init) => {
        const request = new Request(url, init)
        if (new URL(request.url).origin !== slackOrigin) blockUrl(request.url)
        slackFetches.push(request.url)
        return fetch(request)
      },
    }),
  })
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host",
    approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [], workspaces: [],
    authorizedRoots: [workspace], readOnly: false, startedAt: 0, tokenSource: "generated",
    hostTokenSource: "generated", logFormat: "json", logRequests: false,
  }
  const upload = (args: Record<string, unknown> = {}) => callOpenWorkCloudUploadAction(
    config, "slack_upload_files", { channelId, paths, ...args }, { directory: workspace }, {
      approvedInChat: true,
      readCloudMcp: async () => ({
        url: `${cloudOrigin}/mcp/agent`, headers: { Authorization: options.authorization ?? denAuthorization },
      }),
      fetchImpl: async (url, init) => {
        if (url !== `${cloudOrigin}${SLACK_UPLOAD_ROUTE}`) blockUrl(url)
        const request = new Request(url, init)
        denRequests.push(request)
        return app.fetch(request)
      },
    },
  )
  return { root, workspace, paths, upload, fake, denRequests, slackRequests, slackFetches, slackOrigin }
}

test("desktop uploads four workspace PNGs in order to one Slack thread message", async (t) => {
  const { workspace, paths, upload, fake, denRequests, slackRequests, slackFetches, slackOrigin } = await setup(t)
  const threadTs = SLACK_UPLOAD_TEST_THREAD
  const initialComment = "Here are the four charts."
  const onDisk = await Promise.all(paths.map((path) => readFile(join(workspace, path))))
  const result = await upload({ threadTs, initialComment })
  const ids = ["F0TEST0001", "F0TEST0002", "F0TEST0003", "F0TEST0004"]
  const names = pngFixtures().map(({ name }) => name)
  assert.deepEqual(fake.prepared, names.map((filename, index) => ({
    fileId: ids[index], filename, length: onDisk[index].length, authorization: slackAuthorization,
  })))
  const requestOrder = [...ids.flatMap((id) => [preparePath, `/upload/v1/${id}`]), completePath]
  assert.deepEqual(slackRequests.map(({ method, path }) => ({ method, path })), requestOrder.map((path) => ({ method: "POST", path })))
  const received = slackRequests.filter(({ path }) => path.startsWith("/upload/v1/"))
  assert.deepEqual(received.map(({ body }) => sha256(body)), onDisk.map(sha256))
  assert.deepEqual(fake.completed, [{
    authorization: slackAuthorization,
    body: {
      files: ids.map((id, index) => ({ id, title: names[index] })),
      channel_id: channelId, thread_ts: threadTs, initial_comment: initialComment,
    },
  }])
  assert.deepEqual(result, {
    ok: true, channelId, threadTs,
    files: ids.map((id, index) => ({
      id, name: names[index], size: onDisk[index].length, permalink: `https://example.slack.com/files/U0TEST/${id}`,
    })),
  })
  assert.ok(!JSON.stringify(result).includes(workspace))
  assert.deepEqual(denRequests.map(({ url, headers }) => ({ url, authorization: headers.get("authorization") })), [
    { url: `${cloudOrigin}${SLACK_UPLOAD_ROUTE}`, authorization: denAuthorization },
  ])
  assert.deepEqual(slackFetches, requestOrder.map((path) => `${slackOrigin}${path}`))
  for (const { path, headers, body } of slackRequests) {
    const isApi = path.startsWith("/api/")
    assert.equal(headers.authorization, isApi ? slackAuthorization : undefined)
    const headerText = JSON.stringify(headers)
    assert.ok(!headerText.includes(denToken) && !body.includes(denToken))
    assert.ok(!body.includes(SLACK_UPLOAD_TEST_TOKEN))
    if (!isApi) assert.ok(!headerText.includes(SLACK_UPLOAD_TEST_TOKEN))
  }
})

test("desktop uploads one PNG to a channel without sending thread_ts", async (t) => {
  const { workspace, paths, upload, fake } = await setup(t)
  const result = await upload({ paths: paths.slice(0, 1) })
  assert.equal(fake.completed.length, 1)
  assert.equal(fake.completed[0].body.channel_id, channelId)
  assert.ok(!Object.hasOwn(fake.completed[0].body, "thread_ts"))
  assert.equal(fake.uploaded.length, 1)
  assert.equal(fake.uploaded[0].sha256, sha256(await readFile(join(workspace, paths[0]))))
  assert.deepEqual(result, {
    ok: true, channelId, files: [{
      id: "F0TEST0001", name: "chart-1.png", size: fake.uploaded[0].bytes.length,
      permalink: "https://example.slack.com/files/U0TEST/F0TEST0001",
    }],
  })
})

test("Den rejects the wrong bearer without contacting Slack", async (t) => {
  const { upload, denRequests, slackRequests } = await setup(t, { authorization: "Bearer wrong-den-token" })
  await assert.rejects(upload(), { status: 401, code: "cloud_upload_failed", details: { upstreamCode: "unauthorized" } })
  assert.equal(denRequests.length, 1)
  assert.deepEqual(slackRequests, [])
})

test("desktop reports a disabled feature without contacting Slack", async (t) => {
  const { upload, denRequests, slackRequests } = await setup(t, { enabled: false })
  await assert.rejects(upload(), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.code, "slack_uploads_unavailable")
    return true
  })
  assert.equal(denRequests.length, 1)
  assert.deepEqual(slackRequests, [])
})

test("desktop preserves Den's needs_connection message without contacting Slack", async (t) => {
  const message = "Connect a Slack account with permission to upload files."
  const { upload, denRequests, slackRequests } = await setup(t, {
    accessRefusal: { ok: false, status: 409, body: { error: "needs_connection", message } },
  })
  await assert.rejects(upload(), { status: 409, message, details: { upstreamCode: "needs_connection" } })
  assert.equal(denRequests.length, 1)
  assert.deepEqual(slackRequests, [])
})

test("desktop rejects a file outside the workspace before contacting Den or Slack", async (t) => {
  const { root, upload, denRequests, slackRequests } = await setup(t)
  const outside = join(root, "outside.png")
  await writeFile(outside, pngFixtures()[0].bytes)
  await assert.rejects(upload({ paths: [outside] }), { code: "file_not_found" })
  assert.deepEqual(denRequests, [])
  assert.deepEqual(slackRequests, [])
})

test("a 500 on the third byte upload posts nothing and never attempts completion", async (t) => {
  const { upload, fake, slackRequests } = await setup(t, { failure: "third-bytes" })
  await assert.rejects(upload(), { status: 502, message: /nothing was posted/i })
  assert.deepEqual(slackRequests.map(({ path }) => path), [
    preparePath, "/upload/v1/F0TEST0001", preparePath, "/upload/v1/F0TEST0002", preparePath, "/upload/v1/F0TEST0003",
  ])
  assert.equal(fake.uploaded.length, 2)
  assert.deepEqual(fake.completed, [])
})

test("a dropped Slack completion socket reports an unknown outcome without retrying", async (t) => {
  const { upload, fake, slackRequests } = await setup(t, { failure: "lost-completion" })
  await assert.rejects(upload(), {
    status: 502,
    message: /files may already be in (?:Slack|the channel)/i,
    details: { upstreamCode: "slack_api_error", outcome: "unknown", retryable: false },
  })
  assert.equal(fake.uploaded.length, 4)
  assert.equal(slackRequests.filter(({ path }) => path === completePath).length, 1)
})
