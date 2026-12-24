import assert from "node:assert/strict"
import { test } from "node:test"
import { createDifferentlyProvider } from "@openwork/sandbox-differently"
import { Computers } from "./computer.js"

test("rollback blocks a new Differently sandbox and still allows an existing computer to reopen and be removed", async () => {
  let enabled = true
  let createRequests = 0
  let sandbox: { id: string; status: string; labels: Record<string, string> } | undefined
  let binding: string | null = null
  const provider = createDifferentlyProvider({
    url: "https://differently.test", apiKey: "project-key", template: "workbot",
    requiredCapabilities: ["exec", "files", "ports.expose"],
  }, {
    fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url))
      const method = init?.method
      if (pathname === "/v1/sandboxes" && method === "GET") {
        const query = searchParams.get("label")
        return Response.json({ items: sandbox && query === `openwork.sandbox.key=${sandbox.labels["openwork.sandbox.key"]}` ? [sandbox] : [] })
      }
      if (pathname === "/v1/sandboxes" && method === "POST") {
        createRequests++
        const request = JSON.parse(String(init?.body))
        assert.equal(request.ttlSeconds, undefined)
        assert.equal(request.placement, undefined)
        sandbox = { id: "sbx_test", status: "running", labels: request.labels }
        return Response.json(sandbox, { status: 202 })
      }
      if (pathname === "/v1/sandboxes/sbx_test/resume" && method === "POST" && sandbox) {
        sandbox.status = "running"
        return Response.json(sandbox)
      }
      if (pathname === "/v1/sandboxes/sbx_test" && method === "DELETE") {
        sandbox = undefined
        return new Response(null, { status: 204 })
      }
      assert.equal(pathname, "/v1/sandboxes/sbx_test")
      assert.equal(method, "GET")
      return sandbox ? Response.json(sandbox) : new Response(null, { status: 404 })
    },
  })
  const computers = () => new Computers({
    provider, idlePauseMs: 1000, keepDays: 1, providerManagedLifecycle: true,
    boundSandboxId: sessionId => sessionId === "conversation-1" ? binding : null,
    onResolved: (_sessionId, box) => { binding = box.ref.ref.sandboxId },
    beforeCreate: async () => { if (!enabled) throw new Error("pilot disabled") },
  }, { readFile: async () => ({ text: "" }) })
  assert.equal((await computers().vm("conversation-1")).ref.ref.sandboxId, "sbx_test")
  assert.equal(binding, "sbx_test")
  assert.ok(sandbox)
  sandbox.status = "paused"
  enabled = false
  const restarted = computers()
  assert.equal((await restarted.vm("conversation-1")).ref.ref.sandboxId, "sbx_test")
  await assert.rejects(restarted.vm("conversation-2"), /pilot disabled/)
  await restarted.delete("conversation-1")
  assert.equal(sandbox, undefined)
  assert.equal(createRequests, 1)
})
