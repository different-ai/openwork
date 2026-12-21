import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { format } from "node:util"
import type { SlackUploadResult, SlackUploadTransportInput } from "../src/slack-uploads/contract.js"
import { uploadFilesToSlack } from "../src/slack-uploads/transport.js"
import {
  fakeSlackUploads,
  pngFixtures,
  SLACK_UPLOAD_TEST_CHANNEL,
  SLACK_UPLOAD_TEST_THREAD,
  SLACK_UPLOAD_TEST_TOKEN,
} from "./slack-upload-fixtures.js"

type FakeSlack = ReturnType<typeof fakeSlackUploads>

function prepareCalls(fake: FakeSlack) {
  return fake.requests.filter(({ url }) => url === `${fake.apiBaseUrl}/files.getUploadURLExternal`)
}

function completeCalls(fake: FakeSlack) {
  return fake.requests.filter(({ url }) => url === `${fake.apiBaseUrl}/files.completeUploadExternal`)
}

function byteCalls(fake: FakeSlack) {
  return fake.requests.filter(({ url }) => url.includes("/upload/v1/"))
}

async function uploadFailure(
  fake: FakeSlack,
  overrides: Partial<Pick<SlackUploadTransportInput, "fetch" | "files" | "signal" | "token">> = {},
  extraRedactions: string[] = [],
) {
  const logs: string[] = []
  const spies = (["log", "warn", "error"] as const).map((method) =>
    mock.method(console, method, (...args: unknown[]) => { logs.push(format(...args)) }),
  )
  const token = overrides.token ?? SLACK_UPLOAD_TEST_TOKEN
  let result: SlackUploadResult
  try {
    result = await uploadFilesToSlack({
      apiBaseUrl: fake.apiBaseUrl,
      token,
      channelId: SLACK_UPLOAD_TEST_CHANNEL,
      threadTs: SLACK_UPLOAD_TEST_THREAD,
      files: pngFixtures(),
      fetch: fake.fetch,
      ...overrides,
    })
  } finally {
    for (const spy of spies) spy.mock.restore()
  }
  const serialized = JSON.stringify(result)
  const logged = logs.join("\n")
  const forbidden = [SLACK_UPLOAD_TEST_TOKEN, token, "upload/v1", "files.slack.com", new URL(fake.uploadOrigin).host, ...extraRedactions]
  for (const secret of new Set(forbidden)) {
    assert.equal(serialized.includes(secret), false, "failure result must not expose sensitive data")
    assert.equal(logged.includes(secret), false, "console output must not expose sensitive data")
  }
  assert.equal(result.ok, false)
  return result
}

test("a refusal to prepare the first file stops before any bytes or completion", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind, index }) => kind === "prepare" && index === 0
      ? Response.json({ ok: false, error: "missing_scope" }) : undefined,
  })
  assert.deepEqual(await uploadFailure(fake), {
    ok: false, stage: "prepare", code: "missing_scope", outcome: "not_shared", fileName: "chart-1.png",
  })
  assert.equal(prepareCalls(fake).length, 1)
  assert.equal(byteCalls(fake).length, 0)
  assert.equal(completeCalls(fake).length, 0)
})

test("HTTP 500 on the third byte upload leaves the first two files unshared and skips the fourth", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind, index }) => kind === "bytes" && index === 2 ? new Response(null, { status: 500 }) : undefined,
  })
  assert.deepEqual(await uploadFailure(fake), {
    ok: false, stage: "bytes", code: "http_error", outcome: "not_shared", fileName: "chart-3.png",
  })
  assert.equal(prepareCalls(fake).length, 3)
  assert.deepEqual(fake.prepared.map(({ filename }) => filename), ["chart-1.png", "chart-2.png", "chart-3.png"])
  assert.equal(byteCalls(fake).length, 3)
  assert.deepEqual(fake.uploaded.map(({ sha256 }) => sha256), pngFixtures().slice(0, 2).map(({ sha256 }) => sha256))
  assert.equal(completeCalls(fake).length, 0)
})

test("rate limiting preparation reports Retry-After without retrying", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind }) => kind === "prepare" ? new Response(null, { status: 429, headers: { "Retry-After": "7" } }) : undefined,
  })
  const result = await uploadFailure(fake)
  assert.equal(result.stage, "prepare")
  assert.equal(result.code, "ratelimited")
  assert.equal(result.retryAfterMs, 7000)
  assert.equal(result.outcome, "not_shared")
  assert.equal(prepareCalls(fake).length, 1)
  assert.equal(byteCalls(fake).length, 0)
  assert.equal(completeCalls(fake).length, 0)
})

test("a definite completion refusal leaves all files unshared", async (t) => {
  for (const code of ["channel_not_found", "not_in_channel", "thread_not_found"]) {
    await t.test(code, async () => {
      const fake = fakeSlackUploads({
        intercept: ({ kind }) => kind === "complete" ? Response.json({ ok: false, error: code }) : undefined,
      })
      const result = await uploadFailure(fake)
      assert.equal(result.stage, "complete")
      assert.equal(result.code, code)
      assert.equal(result.outcome, "not_shared")
      assert.equal(fake.uploaded.length, 4)
      assert.equal(completeCalls(fake).length, 1)
    })
  }
})

test("an uncertain completion is never retried", async (t) => {
  const upstreamEcho = `${SLACK_UPLOAD_TEST_TOKEN} https://files.slack.com/upload/v1/F0TEST0001`
  const cases = [
    ["network error", () => { throw new TypeError("fetch failed") }],
    ["HTTP 502 with HTML", () => new Response(`<html>${upstreamEcho}</html>`, {
      status: 502, headers: { "Content-Type": "text/html" },
    })],
    ["HTTP 200 with non-JSON text", () => new Response(upstreamEcho)],
    ["HTTP 400 without a Slack answer", () => new Response("Bad Request", { status: 400 })],
    ["Slack internal_error", () => Response.json({ ok: false, error: "internal_error" })],
    ["Slack fatal_error", () => Response.json({ ok: false, error: "fatal_error" })],
    ["Slack request_timeout", () => Response.json({ ok: false, error: "request_timeout" })],
  ] as const
  for (const [name, reply] of cases) {
    await t.test(name, async () => {
      const fake = fakeSlackUploads({ intercept: ({ kind }) => kind === "complete" ? reply() : undefined })
      const result = await uploadFailure(fake)
      assert.equal(result.stage, "complete")
      assert.equal(result.outcome, "unknown")
      assert.equal(fake.uploaded.length, 4)
      assert.equal(completeCalls(fake).length, 1)
    })
  }
})

test("untrusted upload URLs are refused without making requests to them", async (t) => {
  const cases = [
    ["different HTTPS host", "https://evil.example/upload/v1/F0TEST0001", fakeSlackUploads({ uploadOrigin: "https://evil.example" })],
    ...["http://169.254.169.254/latest", "file:///etc/passwd"].map((url) => [
      new URL(url).protocol, url, fakeSlackUploads({
        intercept: ({ kind }) => kind === "prepare" ? Response.json({ ok: true, upload_url: url, file_id: "F0TEST0001" }) : undefined,
      }),
    ] as const),
  ] as const
  for (const [name, url, fake] of cases) {
    await t.test(name, async () => {
      const destination = new URL(url)
      const result = await uploadFailure(fake, {}, [destination.host || destination.href])
      assert.ok(result.stage === "prepare" || result.stage === "bytes", `unexpected failure stage: ${result.stage}`)
      assert.equal(result.code, "untrusted_upload_url")
      assert.equal(result.outcome, "not_shared")
      assert.equal(fake.requests.some(({ url: requested }) => destination.host
        ? new URL(requested).host === destination.host : requested === destination.href), false)
      assert.equal(fake.requests.length, 1)
      assert.equal(prepareCalls(fake).length, 1)
      assert.equal(fake.uploaded.length, 0)
      assert.equal(completeCalls(fake).length, 0)
    })
  }
})

test("the transport refuses a byte upload redirect and never calls its destination", async () => {
  const location = "https://redirect.example/upload"
  const fake = fakeSlackUploads({
    intercept: ({ kind }) => kind === "bytes" ? new Response(null, { status: 302, headers: { Location: location } }) : undefined,
  })
  const redirectModes: (RequestRedirect | undefined)[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    redirectModes.push(init?.redirect)
    return fake.fetch(input, init)
  }
  const result = await uploadFailure(fake, { fetch }, [new URL(location).host])
  assert.equal(result.stage, "bytes")
  assert.equal(result.outcome, "not_shared")
  assert.equal(prepareCalls(fake).length, 1)
  assert.equal(byteCalls(fake).length, 1)
  assert.deepEqual(redirectModes, ["error", "error"])
  assert.equal(fake.requests.some(({ url }) => new URL(url).host === new URL(location).host), false)
  assert.equal(completeCalls(fake).length, 0)
})

test("a prepare success without an upload URL and file ID is invalid", async () => {
  const fake = fakeSlackUploads({
    intercept: ({ kind }) => kind === "prepare" ? Response.json({ ok: true }) : undefined,
  })
  const result = await uploadFailure(fake)
  assert.equal(result.stage, "prepare")
  assert.equal(result.code, "invalid_response")
  assert.equal(result.outcome, "not_shared")
  assert.equal(byteCalls(fake).length, 0)
  assert.equal(completeCalls(fake).length, 0)
})

test("an already-aborted caller never starts uploading", async () => {
  const fake = fakeSlackUploads()
  const result = await uploadFailure(fake, { signal: AbortSignal.abort() })
  assert.equal(result.code, "aborted")
  assert.equal(result.outcome, "not_shared")
  assert.equal(fake.requests.length, 0)
})

test("an abort during the second byte upload leaves all files unshared", async () => {
  const controller = new AbortController()
  const fake = fakeSlackUploads({
    intercept: ({ kind, index }) => {
      if (kind === "bytes" && index === 1) {
        controller.abort()
        throw new DOMException("Aborted", "AbortError")
      }
    },
  })
  const result = await uploadFailure(fake, { signal: controller.signal })
  assert.equal(result.stage, "bytes")
  assert.equal(result.code, "aborted")
  assert.equal(result.outcome, "not_shared")
  assert.equal(result.fileName, "chart-2.png")
  assert.equal(prepareCalls(fake).length, 2)
  assert.equal(byteCalls(fake).length, 2)
  assert.equal(fake.uploaded.length, 1)
  assert.equal(completeCalls(fake).length, 0)
})

test("invalid file inputs fail before making a request", async (t) => {
  const [file] = pngFixtures()
  for (const [name, files] of [["empty list", []], ["zero-byte file", [{ ...file, bytes: new Uint8Array() }]]] as const) {
    await t.test(name, async () => {
      const fake = fakeSlackUploads()
      const result = await uploadFailure(fake, { files })
      assert.equal(result.code, "invalid_request")
      assert.equal(result.outcome, "not_shared")
      assert.equal(fake.requests.length, 0)
    })
  }
})

test("a sandbox token cannot be used against the real Slack base", async () => {
  const fake = fakeSlackUploads()
  const result = await uploadFailure(fake, { token: "xoxb-open-workplace-test-not-real" })
  assert.equal(result.code, "sandbox_slack_unavailable")
  assert.equal(result.outcome, "not_shared")
  assert.equal(fake.requests.length, 0)
})
