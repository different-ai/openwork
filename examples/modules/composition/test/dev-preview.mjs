import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { main } from "../../../../packages/cli/src/main.ts"
import { extraFrame } from "./dev-frames.mjs"
import { processIo } from "../../../../packages/cli/src/io.ts"
import { DEFAULT_API_URL, writeStore } from "../../../../packages/cli/src/config.ts"

const { chromium } = createRequire(new URL("../../workbench/package.json", import.meta.url))("playwright-core")
const temp = await mkdtemp(join(tmpdir(), "tested-dev-account-"))
const output = resolve(process.argv[2] || join(temp, "captures"))
await mkdir(output, { recursive: true })
const app = join(temp, "extension")
const user = { id: "user_dev", email: "member@example.test" }
const org = { id: "org_dev", slug: "team" }
const origin = "https://models.openworklabs.com/api/v1/providers/ipr_field"
const key = "ow_gw_synthetic_preview_key"
const secret = "synthetic-preview-account-token"
const provider = {
  id: "ipr_field", name: "Work team", source: "openwork_gateway", status: "active", credentialStatus: "ready",
  providerConfig: { npm: "@openrouter/ai-sdk-provider", api: origin },
  models: ["field", "office"].map(id => ({ id: "gwm_" + id, name: id === "field" ? "Field Notes" : "Office Notes",
    config: { modalities: { output: ["text"] }, limit: { context: 65536, output: 4096 } } })),
}
const variants = { anthropic: "Messages", openai: "Responses", google: "Generate Content" }
const catalog = [provider, ...Object.entries(variants).map(([id, label]) => ({
  ...provider, id: "ipr_" + id, name: label + " team",
  providerConfig: { npm: "@ai-sdk/" + id, api: origin.replace("ipr_field", "ipr_" + id) },
  models: [{ ...provider.models[0], id: "gwm_" + id, name: label + " trial" }],
}))]
const enableTools = process.argv.includes("--tools")
const toolGrant = "handoff.readHandoff"
const toolTrace = { enabled: enableTools, available: [], invoked: 0, read: false, metadataChecks: 0 }
let withdrawn = false
let modulesEnabled = true
const sent = []
const calls = []
const events = []
const approve = Promise.withResolvers()
const errors = []
const clean = text => {
  if (text.includes(key) || text.includes(secret)) throw new Error("A credential escaped.")
}
const io = {
  ...processIo(), interactive: false, homeDir: temp, env: {},
  approveReload: async (digest, signal) => !signal.aborted && await approve.promise === digest,
  out(text) {
    clean(text)
    const data = JSON.parse(text)
    console.log(data.type, data.digest, data.url || "")
    events.push(data)
  },
  err(text) { clean(text); errors.push(text); console.error(text.slice(0, 450)) },
  async fetch(url, { method, body, headers }) {
    const location = new URL(url)
    const auth = new Headers(headers).get("authorization")
    if (url === origin + "/chat/completions") {
      assert.ok(auth === "Bearer " + key)
      assert.equal(method, "POST")
      const payload = JSON.parse(body)
      const native = body.includes("Talk to the team")
      const tools = payload.tools?.map(tool => tool.function?.name).filter(Boolean) ?? []
      const available = tools.filter(name => name.includes("handoff"))
      if (withdrawn && tools.length && native) toolTrace.afterReload = available
      else if (available.length) toolTrace.available = available
      if (native) console.log("offered tools", tools.length, available, payload.messages?.map(m => m.role))
      const fromTool = payload.messages?.find(m => m.role === "tool" && JSON.stringify(m.content).includes("A teal delivery is due tomorrow."))
      if (fromTool) toolTrace.read = true
      const answer = !native ? "The delivery is teal." : withdrawn ? "Only regular tools remain." : fromTool ? "The saved handoff says teal." : "The team agrees."
      const model = payload.model
      const item = { model, stream: !!payload.stream, native }
      sent.push(item)
      console.log("model call", item)
      const frame = { id: "chatcmpl-ow", model, created: Math.floor(Date.now() / 1000) }
      if (!payload.stream) return Response.json({ ...frame, object: "chat.completion",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: answer } }] })
      if (enableTools && available.length && native && !fromTool && !toolTrace.invoked) {
        const name = available[0]
        toolTrace.invoked++
        const deltas = [
          { role: "assistant", tool_calls: [{ index: 0, id: "call_ow_read", type: "function", function: { name, arguments: "" } }] },
          { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ id: "current" }) } }] }, {},
        ]
        const chunks = deltas.map((delta, i) =>
          "data: " + JSON.stringify({ ...frame, object: "chat.completion.chunk", choices: [
            { delta, index: 0, finish_reason: i === 2 ? "tool_calls" : null },
          ] }) + "\n\n")
        return new Response(chunks.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
      }
      const chunks = [{ role: "assistant" }, { content: answer }, {}].map((delta, i) =>
        "data: " + JSON.stringify({ ...frame, object: "chat.completion.chunk", choices: [
          { delta, index: 0, finish_reason: i === 2 ? "stop" : null },
        ] }) + "\n\n")
      return new Response(chunks.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    }
    if (location.origin === new URL(origin).origin) {
      const id = location.pathname.split("/")[4].slice(4)
      const model = "gwm_" + id
      console.log("native protocol", id, location.pathname)
      assert.ok(auth === "Bearer " + key || new Headers(headers).get("x-api-key") === key || new Headers(headers).get("x-goog-api-key") === key)
      sent.push({ model, stream: true, native: true })
      return extraFrame(id, model)
    }
    assert.equal(location.origin, DEFAULT_API_URL)
    assert.equal(method, "GET")
    assert.ok(auth === "Bearer " + secret)
    calls.push(location.pathname)
    const entry = catalog.find(row => location.pathname === "/v1/inference-providers/" + row.id + "/connect")
    if (entry) return Response.json({ inferenceProvider: { ...entry, apiKey: key } })
    switch (location.pathname) {
      case "/v1/me": return Response.json({ user })
      case "/v1/me/orgs": return Response.json({ orgs: [org], activeOrgId: org.id })
      case "/v1/org": return Response.json({
        organization: org, currentMember: { id: "member_dev", userId: user.id }, features: { openworkModules: modulesEnabled },
      })
      case "/v1/inference-providers": return Response.json({ inferenceProviders: catalog })
      default: assert.fail("Unexpected Den request")
    }
  },
}
writeStore(io, { active: "preview", profiles: { preview: {
  user, baseUrl: DEFAULT_API_URL, accessToken: secret, orgId: org.id, orgSlug: org.slug, expiresAt: null,
} } })
const here = dirname(fileURLToPath(import.meta.url))
await mkdir(app)
await cp(resolve(here, "../handoff"), join(app, "handoff"), { recursive: true })
await writeFile(join(app, "deployment.json"), JSON.stringify({
  organizationId: "local", apps: [{ name: "Office", id: "office", version: "1.0.0", modules: ["handoff"] }],
}))
const args = ["dev", app, "--account", "current", "--model", "ipr_field/gwm_field", "--json", ...(enableTools ? ["--grant-tools", toolGrant] : [])]
const button = (page, name) => page.getByRole("button", { name, exact: true })
const event = async type => {
  for (let i = 0; i < 1000; i++) {
    if (errors.length) throw new Error("The preview failed.")
    const found = events.find(row => row.type === type)
    if (found) return found
    await delay(100)
  }
  throw new Error("Missing event " + type)
}
let browser, running, page
async function screen(name) {
  const body = await page.locator("body").innerText()
  clean(body)
  console.log("screen", name, body.slice(-520))
  await page.screenshot({ path: join(output, name + ".png") })
}
try {
  assert.equal(await main([...args, "--once"], io), 0)
  assert.deepEqual(calls, [])
  const { digest } = events.shift()
  modulesEnabled = false
  assert.equal(await main([...args, "--approve", digest], io), 1)
  assert.equal(JSON.parse(errors.shift()).error, "dev_modules_disabled")
  assert.ok(!calls.includes("/v1/inference-providers"))
  assert.equal(sent.length, 0)
  modulesEnabled = true
  running = main([...args, "--approve", digest], io)
  const ready = await event("ready")
  assert.equal(sent.length, 0)
  assert.equal(ready.userId, user.id)
  assert.equal(ready.organizationId, org.id)
  assert.deepEqual(ready.grantedTools, enableTools ? [toolGrant] : [])
  browser = await chromium.launch({ executablePath: process.env.OPENWORK_TEST_CHROMIUM, headless: true, chromiumSandbox: true,
    args: ["--use-mock-keychain", "--disable-background-networking", "--no-first-run"] })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(12_000)
  const failures = []
  page.on("pageerror", err => failures.push(err.name))
  page.on("response", async response => {
    const path = new URL(response.url()).pathname
    if (!response.ok() || !/\/(opencode2\/api\/mcp|mcp)$/.test(path)) return
    const body = await response.text().catch(() => "")
    if (!body) return
    if (/authorization|Bearer |"apiKey"|"token"|127\.0\.0\.1:\d+\/mcp/i.test(body) || body.includes(key) || body.includes(secret)) {
      failures.push("Private credentials in model context metadata")
    }
    toolTrace.metadataChecks++
  })
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (url.protocol.startsWith("http") && !["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort()
    clean(JSON.stringify(route.request().headers()))
    return route.continue()
  })
  await page.goto(ready.url, { waitUntil: "domcontentloaded", timeout: 70_000 })
  await button(page, "Shift handoff").waitFor({ timeout: 40_000 })
  await delay(1600)
  await screen("composer")
  await button(page, "Shift handoff").click()
  await page.getByText("New note", { exact: true }).waitFor()
  await page.getByRole("textbox", { name: /What should/ }).fill("A teal delivery is due tomorrow.")
  await button(page, "Save handoff").click()
  await button(page, "Summarize").click()
  await page.getByText(/The delivery is teal/).waitFor()
  await screen("handoff")
  await button(page, "Back to chat").click()
  await delay(1200)
  await screen("chat")
  await button(page, "Change model").click()
  await page.getByText("Office Notes", { exact: true }).filter({ visible: true }).first().waitFor()
  await screen("picker")
  await page.getByText("Office Notes", { exact: true }).filter({ visible: true }).first().click()
  const composer = page.locator('[data-composer-editor][contenteditable="true"]').first()
  await composer.click()
  await page.keyboard.type("Talk to the team")
  await button(page, "Run task").click()
  await page.getByText(enableTools ? "The saved handoff says teal." : "The team agrees.", { exact: true }).first().waitFor({ timeout: 33_000 })
  assert.equal(toolTrace.available.length, enableTools ? 1 : 0)
  assert.equal(toolTrace.invoked, enableTools ? 1 : 0)
  assert.equal(toolTrace.read, enableTools)
  if (enableTools) {
    const storage = new DatabaseSync(ready.database, { readOnly: true })
    try {
      const rows = storage.prepare("SELECT actor,member,org FROM audit WHERE operation=? AND status='succeeded' AND actor<>member")
        .all("rpc-handoff.read-handoff@1")
      assert.equal(rows.length, 1)
      assert.equal(rows[0].member, user.id)
      assert.equal(rows[0].org, org.id)
      assert.match(rows[0].actor, /^chat-/)
      toolTrace.attributed = true
    } finally { storage.close() }
  }
  await screen("answer")
  assert.ok(sent.some(row => row.model === "gwm_field" && !row.stream))
  assert.ok(sent.some(row => row.model === "gwm_office" && row.stream && row.native))
  const failed = []
  for (const [id, label] of Object.entries(variants)) {
    try {
      await button(page, "Change model").click()
      await page.getByText(label + " trial", { exact: true }).filter({ visible: true }).first().click({ timeout: 4000 })
      await composer.click()
      await page.keyboard.type("Talk to the team via " + label)
      await page.keyboard.press("Enter")
      await page.getByText("Received via " + label + ".", { exact: true }).first().waitFor({ timeout: 10_000 })
      await screen(id)
    } catch {
      await screen(id + "-failure")
      failed.push(id)
      await page.keyboard.press("Escape")
    }
  }
  assert.deepEqual(failed, [])
  const client = join(app, "handoff", "client.tsx")
  const code = await readFile(client, "utf8")
  await writeFile(client, "export const invalid = {")
  await event("invalid")
  await button(page, "Shift handoff").waitFor()
  if (enableTools) {
    const server = join(app, "handoff", "server.ts")
    await writeFile(server, (await readFile(server, "utf8")).replace("* @tool", ""))
  }
  await writeFile(client, code.replaceAll("Shift handoff", "Route notebook"))
  const next = await event("review")
  assert.notEqual(next.digest, digest)
  await button(page, "Shift handoff").waitFor()
  assert.equal(await button(page, "Route notebook").count(), 0)
  approve.resolve(next.digest)
  const applied = await event("reloaded")
  assert.equal(applied.url, ready.url)
  assert.equal(applied.digest, next.digest)
  assert.deepEqual(applied.grantedTools, [])
  assert.equal(applied.database, ready.database)
  await button(page, "Route notebook").waitFor({ timeout: 45_000 })
  await button(page, "Route notebook").click()
  await page.getByText("Saved version 1", { exact: true }).waitFor()
  assert.equal(await page.getByRole("textbox", { name: /What should/ }).inputValue(), "A teal delivery is due tomorrow.")
  await screen("reload")
  if (enableTools) {
    withdrawn = true
    await button(page, "Back to chat").click()
    await button(page, "Change model").click()
    await page.getByText("Office Notes", { exact: true }).filter({ visible: true }).first().click()
    await composer.click()
    await page.keyboard.type("Talk to the team again")
    await page.keyboard.press("Enter")
    await page.getByText("Only regular tools remain.", { exact: true }).first().waitFor({ timeout: 33_000 })
    assert.deepEqual(toolTrace.afterReload, [])
    assert.ok(toolTrace.metadataChecks > 0)
    await screen("withdrawn")
  }
  assert.deepEqual(failures, [])
  // A connected idle session must shut down even when no further call is made.
  const count = sent.length
  modulesEnabled = enableTools ? false : undefined
  const revoked = enableTools ? "dev_modules_disabled" : "dev_modules_unverified"
  assert.equal(await Promise.race([running, delay(25_000, "timeout", { ref: false })]), 1)
  running = undefined
  assert.deepEqual(errors.map(text => JSON.parse(text).error), [revoked])
  assert.equal(sent.length, count)
  await assert.rejects(fetch(ready.url, { signal: AbortSignal.timeout(2500) }))
  await writeFile(join(output, "result.json"), JSON.stringify({ initial: digest, applied: next.digest, sent, calls, failures, toolTrace, revoked }, null, 2))
  console.log("Verified native chat, tools, reviewed reload, durable storage and connected preview shutdown.", revoked)
} catch (error) {
  if (page && !page.isClosed()) await screen("failure").catch(() => {})
  throw error
} finally {
  await browser?.close()
  if (running) {
    process.emit("SIGINT", "SIGINT")
    await running
  }
  await rm(temp, { recursive: true, force: true })
}
