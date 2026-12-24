import assert from "node:assert/strict"
import { test } from "node:test"
import { nodeSqlite } from "../src/node-sqlite.js"
import { Runner } from "../src/runner.js"
import { denSiteLoginsClient, turnSiteLogins } from "../src/site-logins.js"
import { Store } from "../src/store.js"
import type { SessionComputer } from "../src/types.js"

const config = { denApiUrl: "https://den.acme.test", callbackToken: "callback-token-fixture" }
const mcpToken = "turn-token-fixture"
const release = { sessionId: "hs_acme", origin: "https://crm.acme.test", publicKey: "a".repeat(42) + "A" }
const meta = { name: "crm-login", username: "dana@acme.test", version: 3 }
const listed = { logins: [{ ...meta, origin: release.origin, usable: true }] }
const sealed = { sealed: "c2VhbGVk", logins: [{ ...meta, label: "crm-login: password for dana@acme.test" }], waiting: [{ name: "other-login" }] }

test("Den requests carry only the documented fields, reject redirects and use separate timeouts", async t => {
  const timeout = t.mock.method(AbortSignal, "timeout")
  const seen: Array<{ url: string; request?: RequestInit }> = []
  const source = denSiteLoginsClient(config, async (url, request) => {
    seen.push({ url: String(url), request })
    return Response.json(seen.length === 1 ? listed : sealed)
  })?.(mcpToken)
  assert.ok(source)
  assert.deepEqual(await source.list(), { ok: true, ...listed })
  assert.deepEqual(await source.release(release), { ok: true, ...sealed })
  assert.deepEqual(seen.map(entry => [entry.url, entry.request?.method, entry.request?.redirect, entry.request?.headers, entry.request?.body]), [
    [`${config.denApiUrl}/v1/headless/site-logins/list`, "POST", "error", { authorization: `Bearer ${config.callbackToken}`, "content-type": "application/json" }, JSON.stringify({ mcpToken })],
    [`${config.denApiUrl}/v1/headless/site-logins/release`, "POST", "error", { authorization: `Bearer ${config.callbackToken}`, "content-type": "application/json" }, JSON.stringify({ mcpToken, ...release })],
  ])
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[2_000], [5_000]])
  assert.ok(seen.every(entry => entry.request?.signal instanceof AbortSignal))
})

test("both Den routes map every documented status and code without returning server messages", async () => {
  const failures = [
    [400, "invalid_request"], [401, "unauthorized"], [403, "token_invalid"], [403, "read_only"],
    [403, "agent_unavailable"], [404, "not_found"], [404, "feature_disabled"],
  ] as const
  for (const [status, code] of failures) {
    const source = denSiteLoginsClient(config, async () => Response.json({ error: code, message: "Never relay this" }, { status }))?.(mcpToken)
    assert.ok(source)
    const mapped = { ok: false, status, code }
    assert.deepEqual(await source.list(), mapped)
    assert.deepEqual(await source.release(release), mapped)
  }
})

test("Den client discards unknown payloads, statuses, and network or timeout error details", async () => {
  const bad = denSiteLoginsClient(config, async url => Response.json(
    String(url).endsWith("/list") ? { logins: [{ ...listed.logins[0], value: "unexpected" }] } : { ...sealed, waiting: [{ name: "other-login", username: "unexpected" }] },
  ))?.(mcpToken)
  assert.ok(bad)
  const invalid = { ok: false, code: "invalid_response", status: 200 }
  assert.deepEqual(await bad.list(), invalid)
  assert.deepEqual(await bad.release(release), invalid)
  const unrecognized = denSiteLoginsClient(config, async () => Response.json({ error: "not_found" }, { status: 500 }))?.(mcpToken)
  assert.deepEqual(await unrecognized?.list(), { ok: false, code: "den_http_error", status: 500 })
  const dropped = denSiteLoginsClient(config, async () => { throw new DOMException("Internal detail", "TimeoutError") })?.(mcpToken)
  assert.deepEqual(await dropped?.list(), { ok: false, code: "den_unreachable" })
  assert.deepEqual(await dropped?.release(release), { ok: false, code: "den_unreachable" })
})

test("read-only and tokenless turns do not construct a source, nor does a runtime without Den callback config", () => {
  const create = () => assert.fail("No site login source should be constructed")
  assert.equal(turnSiteLogins(create, { mcpToken, readOnly: true }), undefined)
  assert.equal(turnSiteLogins(create, {}), undefined)
  assert.equal(turnSiteLogins(denSiteLoginsClient(undefined), { mcpToken }), undefined)
})

for (const [scenario, callbackConfigured, credentials, offered, called] of [
  ["with callback config and a writable turn token", true, { mcpToken }, true, true],
  ["without a turn token", true, {}, false, true],
  ["without callback config", false, { mcpToken }, false, true],
  ["on a read-only turn", true, { mcpToken, readOnly: true }, false, false],
] as const) {
  test(`Runner forwards desktop policy ${scenario}`, async t => {
    const store = new Store(nodeSqlite(":memory:"))
    t.after(() => store.close())
    store.putSession(release.sessionId, { computer: true, desktop: true, browserRecovery: true })
    const tool = { name: "desktop", description: "Browse", inputSchema: {} }
    const sent: unknown[] = []
    const client = denSiteLoginsClient(callbackConfigured ? config : undefined, async (_url, init) => {
      assert.equal(typeof init?.body, "string")
      sent.push(JSON.parse(String(init?.body)))
      return Response.json(listed)
    })
    const desktopCalls: Array<{ browserRecovery: boolean | undefined; siteLogins: boolean }> = []
    const computer: SessionComputer = {
      image: "fake", prompt: "", tools: [], toolNames: new Set(), desktopTools: [tool],
      known: () => true, prewarm: () => {}, release: () => {}, delete: async () => {}, previewSavedFile: async () => {},
      run: async () => assert.fail("Not a shell operation"),
      async desktopRun(_sessionId, _input, _signal, policy) {
        desktopCalls.push({ browserRecovery: policy?.browserRecovery, siteLogins: !!policy?.siteLogins })
        await policy?.siteLogins?.list()
        return { output: "Observed", isError: false }
      },
    }
    let completed = 0
    const runner = new Runner({
      store, computer, siteLogins: client, defaultModel: "fake", defaultModelApiKey: "fake",
      limits: { maxConcurrentTurns: 1, maxSteps: 3, turnTimeoutMs: Infinity, credentialRefreshMs: 0, contextCharBudget: 100_000 },
      model: { complete: async () => ({
        text: "Done", usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        toolCalls: completed++ === 0 ? [{ id: "observe", name: "desktop", input: { view: "browser", operation: "observe", args: {} } }] : [],
      }) },
    })
    const messageId = "login"
    assert.ok(runner.send({ sessionId: release.sessionId, messageId, prompt: "Check the site", credentials }).ok)
    await runner.idle()
    assert.equal(store.getTurn(release.sessionId, messageId)?.status, "completed")
    assert.deepEqual(desktopCalls, called ? [{ browserRecovery: true, siteLogins: offered }] : [])
    assert.deepEqual(sent, offered ? [{ mcpToken }] : [])
  })
}
