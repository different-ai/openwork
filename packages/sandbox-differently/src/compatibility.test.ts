import assert from "node:assert/strict"
import { test } from "node:test"
import type { SandboxHandle } from "@openwork/sandbox"
import { createDifferentlyProvider, verifyDifferentlyTemplate } from "./index.js"

const connection = { url: "https://differently.example", apiKey: "project-key" }
const handle: SandboxHandle = {
  ref: { providerId: "differently", ref: { sandboxId: "sbx_workbot" } },
  state: "running", region: null, observedAt: 0,
}

test("published template and capability inventory excludes pools without the template image", async () => {
  const fetch: typeof globalThis.fetch = async (url, init) => {
    assert.deepEqual(init?.headers, { Authorization: "Bearer project-key" })
    if (String(url).endsWith("/v1/templates")) {
      return Response.json({ items: [{ name: "workbot", images: { azure: "workbot-linux" } }] })
    }
    assert.ok(String(url).endsWith("/v1/capabilities"))
    return Response.json({ items: [
      { pool: "gcp", enabled: true, health: "healthy", capabilities: ["exec", "ports.expose"] },
      { pool: "azure", enabled: true, health: "healthy", capabilities: ["exec"] },
    ] })
  }
  const options = { ...connection, template: "workbot" }
  await verifyDifferentlyTemplate({ ...options, requiredCapabilities: ["exec"] }, { fetch })
  await assert.rejects(verifyDifferentlyTemplate({ ...options, requiredCapabilities: ["exec", "ports.expose"] }, { fetch }), /azure: ports.expose/)
})

test("published port contract receives only the port", async () => {
  const provider = createDifferentlyProvider(connection, {
    fetch: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { port: 6080 })
      return Response.json({ port: 6080, url: "https://browser.example" })
    },
  })
  assert.deepEqual(await provider.endpoint(handle, 6080, { ttlSeconds: 75 }), {
    url: "https://browser.example", expiresAt: null, kind: "stable",
  })
})

test("gateway port contract reports the expiration and requests a link again on reopen", async () => {
  let now = Date.parse("2026-12-01T00:00:00Z")
  let requests = 0
  const provider = createDifferentlyProvider({ ...connection, portMode: "gateway" }, {
    now: () => now,
    fetch: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { port: 6080, mode: "gateway", ttlSeconds: 75 })
      return Response.json({
        url: `https://browser.example/?grant=${++requests}`, expiresAt: new Date(now + 75_000).toISOString(),
      })
    },
  })
  const first = await provider.endpoint(handle, 6080, { ttlSeconds: 75 })
  assert.equal(first.kind, "signed-expiring")
  assert.equal(first.expiresAt?.getTime(), now + 75_000)
  now += 76_000
  const reopened = await provider.endpoint(handle, 6080, { ttlSeconds: 75 })
  assert.equal(reopened.expiresAt?.getTime(), now + 75_000)
  assert.notEqual(reopened.url, first.url)
})

test("an ambiguous create retries identically and adopts the published 200 replay", async () => {
  const requests: Array<{ headers: HeadersInit | undefined; body: BodyInit | null | undefined }> = []
  const provider = createDifferentlyProvider(connection, {
    fetch: async (_url, init) => {
      requests.push({ headers: init?.headers, body: init?.body })
      if (requests.length === 1) throw new DOMException("Request timed out", "TimeoutError")
      return Response.json({ id: "sbx_workbot", status: "running" })
    },
  })
  const created = await provider.create({
    idempotencyKey: "workbot-1", image: null, labels: {}, env: {}, storage: [], exposePorts: [],
  }, { timeoutMs: 1000 })
  assert.deepEqual(created.ref, handle.ref)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(new Headers(requests[0]?.headers).get("Idempotency-Key"), "workbot-1")
})

test("create sends workload intent and leaves placement and sleep policy to Differently", async () => {
  const provider = createDifferentlyProvider({
    ...connection,
    template: "workbot",
    requiredCapabilities: ["exec", "files", "ports.expose"],
  }, {
    fetch: async (url, init) => {
      assert.equal(url, "https://differently.example/v1/sandboxes")
      assert.equal(init?.method, "POST")
      assert.deepEqual(JSON.parse(String(init.body)), {
        template: "workbot",
        capabilities: ["exec", "files", "ports.expose"],
        env: {},
        labels: { "openwork.sandbox.key": "workbot-1" },
      })
      return Response.json({ id: "sbx_workbot", status: "running" }, { status: 201 })
    },
  })
  const created = await provider.create({
    idempotencyKey: "workbot-1", image: null, labels: {}, env: {}, storage: [], exposePorts: [],
  }, { timeoutMs: 1000 })
  assert.deepEqual(created.ref, handle.ref)
})

test("create preserves Differently's placement refusal for the caller", async () => {
  let attempts = 0
  const provider = createDifferentlyProvider(connection, {
    fetch: async () => {
      attempts++
      return Response.json({ error: { code: "no_eligible_pool", message: "No allowed pool supports ports.expose" } }, { status: 422 })
    },
  })
  await assert.rejects(provider.create({
    idempotencyKey: "workbot-1", image: null, labels: {}, env: {}, storage: [], exposePorts: [],
  }, { timeoutMs: 1000 }), { code: "capacity", message: "No allowed pool supports ports.expose" })
  assert.equal(attempts, 1)
})

test("standalone sandbox creation sends caller metadata only when supplied by the compatible runner", async () => {
  const metadata = { openwork: { orgId: "org_test", userId: "usr_test", conversationId: "hs_wb_test" } }
  for (const attrs of [undefined, metadata]) {
    const provider = createDifferentlyProvider(connection, {
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        assert.deepEqual(body.metadata, attrs)
        assert.equal(Object.hasOwn(body, "metadata"), attrs !== undefined)
        return Response.json({ id: "sbx_workbot", status: "running" }, { status: 202 })
      },
    })
    await provider.create({
      idempotencyKey: "workbot-1", image: null, labels: {}, env: {}, storage: [], exposePorts: [], metadata: attrs,
    }, { timeoutMs: 1000 })
  }
})

test("sleep prefers native pause, and falls back to disk-preserving stop only when pause is unsupported", async () => {
  for (const refusal of [undefined, "unsupported_operation", "invalid_state"]) {
    const calls: string[] = []
    let status = "running"
    const provider = createDifferentlyProvider(connection, {
      fetch: async (url, init) => {
        const operation = new URL(String(url)).pathname.split("/").at(-1) ?? ""
        calls.push(operation)
        if (operation === "pause") {
          if (refusal) return Response.json({ error: { code: refusal } }, { status: 422 })
          status = "paused"
        }
        if (operation === "stop") status = "stopped"
        if (operation === "resume" || operation === "start") status = "running"
        if (init?.method === "POST") return new Response(null, { status: 204 })
        return Response.json({ id: "sbx_test", status })
      },
    })
    const sleep = provider.blocks?.pause
    assert.ok(sleep)
    if (refusal === "invalid_state") {
      await assert.rejects(sleep(handle, { timeoutMs: 1000 }), { code: "invalid_state" })
      assert.deepEqual(calls, ["pause"])
      continue
    }
    await sleep(handle, { timeoutMs: 1000 })
    await provider.start(handle, { timeoutMs: 1000 })
    assert.deepEqual(calls.filter(value => ["pause", "stop", "resume", "start"].includes(value)),
      refusal ? ["pause", "stop", "start"] : ["pause", "resume"])
    assert.equal(status, "running")
  }
})
