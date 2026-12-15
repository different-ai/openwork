import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { fleetConfig, script } from "./bundle.mjs"
import { callbackRelay } from "./relay.mjs"

const bundle = resolve(process.argv[2])
const bucket = process.env.CELL_HOST_BUCKET
if (bucket && !/^s3:\/\/[^/]+\/(?:[^/]+\/)*ci\/cloud-chats-[0-9-]+$/.test(bucket)) throw new Error("Only a disposable chat CI prefix is allowed.")
const tmp = await mkdtemp(join(tmpdir(), "cloud-chat-check-"))
const cli = resolve(import.meta.dirname, "../../../../packages/cell-host/bin/cell-host.mjs")
const key = () => randomBytes(32).toString("hex")
const token = key(), callback = key(), org = `org_${"1".repeat(26)}`, owner = `${org}:usr_${"2".repeat(26)}`
const model = `gwm_${"a".repeat(26)}`
const sessionId = `ses_${randomBytes(16).toString("hex")}`
const messageId = `msg_${randomBytes(16).toString("hex")}`
const expected = `probe-${randomBytes(10).toString("hex")}`
const relay = callbackRelay({ origin: "http://127.0.0.1", token: callback, org, request: async (url, init) => {
  assert.equal(init.headers["x-openwork-chat-owner"], owner)
  assert.ok(init.headers.authorization === `Bearer ${callback}`)
  if (url.endsWith("/computers")) return Response.json({ computers: [] })
  assert.ok(url.endsWith("/chat/completions"))
  const input = await new Response(init.body).json()
  assert.equal(input.model, model)
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: "chatcmpl-test", created: 1, object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  return new Response(event({ role: "assistant", content: expected }) + event({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
} })
const env = { ...process.env, WORKERD_CLUSTER_KEY: key() }
const command = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 120_000 })
const all = []
async function boot(n) {
  const port = 18100 + n, peer = `127.0.0.1:${port + 10}`, address = `127.0.0.1:${port}`
  const args = bucket ? ["node", "--service", script, "--bucket", bucket, "--listen", address, "--cluster-addr", peer] : ["dev", bundle, "--host", "127.0.0.1", "--port", String(port)]
  const proc = spawn(process.execPath, [cli, ...args, "--outbound", "127.0.0.1/32", "--data-dir", join(tmp, bucket ? `peer-${n}` : "standalone")], { env, stdio: ["ignore", "ignore", "inherit"] })
  const exit = once(proc, "exit")
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM")
    const timer = setTimeout(() => proc.kill("SIGKILL"), 13000)
    try { await exit } finally { clearTimeout(timer) }
  }
  all.push(stop)
  const request = (path, body, who = owner) => fetch(`http://${address}${path}`, {
    method: body ? "POST" : "GET", headers: { "x-openwork-chat-owner": who, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: "manual",
  })
  if (bucket) await command("ready", "--cluster-addr", peer, "--url", `http://${address}`, "--timeout-ms", "45000")
  else await eventually(async () => (await request("/health")).ok)
  return { stop, request }
}
async function eventually(check) {
  const start = Date.now()
  do {
    if (await check().catch(() => false)) return
    await delay(500)
  } while (Date.now() - start < 70000)
  throw new Error("The chat check did not settle in time.")
}
const transcript = `/api/session/${sessionId}/message`
async function persisted(node) {
  await eventually(async () => {
    const response = await node.request(`/runs/${sessionId}`)
    if (!response.ok) return false
    const history = await response.json()
    if (history.runs?.length !== 1 || history.runs[0].status !== "completed") return false
    return JSON.stringify(await (await node.request(transcript)).json()).includes(expected)
  })
}
try {
  const config = fleetConfig({ OPENWORK_CHAT_MODEL_ID: model, OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_CELL_TOKEN: token })
  await writeFile(join(bundle, "wrangler.json"), JSON.stringify(config), { mode: 0o600 })
  relay.listen(8789, "127.0.0.1")
  await once(relay, "listening")
  if (bucket) await command("deploy", bundle, "--bucket", bucket, "--json")
  const first = await boot(1)
  assert.equal((await first.request("/computers", undefined, "org_other:usr_other")).status, 401)
  assert.equal((await first.request("/computers")).status, 200)
  const created = await first.request("/api/session", { id: sessionId, title: "Chat storage check" })
  assert.ok(created.ok, `Chat create failed (${created.status})`)
  const input = { id: messageId, text: "Return the fixture reply.", expectedBindingRevision: null }
  const prompt = `/api/session/${sessionId}/prompt`
  const sent = await first.request(prompt, input)
  assert.ok(sent.ok, `Chat submit failed (${sent.status})`)
  await persisted(first)
  console.log("Verified a private chat, Computer lookup and streamed model callback.")
  if (bucket) {
    const second = await boot(2)
    await persisted(second)
    await first.stop()
    await persisted(second)
    await second.stop()
  } else await first.stop()
  const fresh = await boot(3)
  await persisted(fresh)
  assert.equal((await (await fresh.request(prompt, input)).json()).alreadyPresent, true)
  console.log("Recovered the original reply after restart without replaying the turn.")
} finally {
  await Promise.all(all.map(stop => stop()))
  relay.close()
  relay.closeAllConnections()
  await rm(tmp, { recursive: true, force: true })
}
