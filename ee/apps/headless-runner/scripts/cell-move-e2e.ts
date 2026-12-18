import assert from "node:assert/strict"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { z } from "zod"

const app = join(import.meta.dirname, "..")
const bin = (name: string) => join(app, "node_modules/.bin", name)
const exec = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), "cell-move-e2e-"))
const children: ChildProcess[] = []
const pass = (message: string) => process.stdout.write(`PASS ${message}\n`)
const secret = () => randomBytes(32).toString("hex")
const sourceKind = process.env.CELLD_BIN ? "celld" : "workerd"

if (!process.env.WORKERD_BIN) {
  console.error("SKIP set WORKERD_BIN (and CELLD_BIN for a celld source) to run the cell move rehearsal")
  process.exit(2)
}

async function freePort() {
  const probe = createNetServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const address = probe.address()
  assert.ok(address && typeof address === "object")
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return address.port
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 60_000) {
  const start = Date.now()
  while (!(await check())) {
    assert.ok(Date.now() - start < ms, `timed out waiting for ${what}`)
    await sleep(100)
  }
}

const held: ServerResponse[] = []
let modelCalls = 0
let sourceRetained = false
const reply = (res: ServerResponse, delta: object, finish: string) =>
  res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`)
const model = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
  if (req.url?.endsWith("/release")) {
    return void res.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ error: "cell_too_large", retained: sourceRetained }))
  }
  if (req.url === "/cell-move/v1/forward") return void res.writeHead(200).end(JSON.stringify({ served: "source" }))
  if (req.url !== "/chat/completions") return void res.writeHead(404).end()
  modelCalls++
  const messages = z.array(z.object({ role: z.string(), content: z.unknown().optional() })).parse(body.messages)
  const last = messages.findLastIndex((m) => m.role === "user")
  const prompt = String(messages[last]?.content ?? "")
  const toolResults = messages.slice(last + 1).filter((m) => m.role === "tool").length
  if (prompt.includes("[memory]") && toolResults === 0) {
    return reply(res, { tool_calls: [{ index: 0, id: "call_0", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "memory/note.md", content: "shared note" }) } }] }, "tool_calls")
  }
  if (prompt.includes("[hold]")) return void held.push(res)
  reply(res, { content: `Done: ${prompt.slice(0, 40)}` }, "stop")
})
await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve))
const modelAddress = model.address()
assert.ok(modelAddress && typeof modelAddress === "object")
const modelUrl = `http://127.0.0.1:${modelAddress.port}`

const apiToken = secret()
const sourceToken = secret()
const destToken = secret()
const [sourcePort, destPort] = [await freePort(), await freePort()]
const sourceUrl = `http://127.0.0.1:${sourcePort}`
const destUrl = `http://127.0.0.1:${destPort}`
const baseVars = {
  HEADLESS_API_TOKEN: apiToken, HEADLESS_FILES: "off", HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: modelUrl,
  HEADLESS_MODEL: "local-test", HEADLESS_MODEL_API_KEY: "test-model-key", HEADLESS_DEN_API_URL: modelUrl,
  HEADLESS_DEN_CALLBACK_TOKEN: secret(), HEADLESS_GRANT_KEY: secret(),
}

async function bundle(name: string, vars: Record<string, string>) {
  const dir = join(root, name)
  const varsPath = join(root, `${name}.json`)
  await writeFile(varsPath, JSON.stringify({ ...baseVars, ...vars }), { mode: 0o600 })
  await exec(bin("tsx"), ["scripts/celld-bundle.ts", dir, varsPath], { cwd: app })
  return dir
}

async function host(kind: "celld" | "workerd", dir: string, port: number) {
  const program = kind === "celld" ? process.env.CELLD_BIN : bin("cell-host")
  assert.ok(program)
  const args = kind === "celld"
    ? ["dev", dir, "--host", "127.0.0.1", "--port", String(port), "--no-watch"]
    : ["dev", dir, "--host", "127.0.0.1", "--port", String(port), "--data-dir", join(root, `state-${port}`)]
  const child = spawn(program, args, { cwd: root, env: { ...process.env, HOME: root, CELLD_CLOUD: "0", CELLD_ESBUILD: bin("esbuild") }, stdio: ["ignore", "pipe", "pipe"] })
  let log = ""
  child.stdout?.on("data", (b: Buffer) => { log = (log + b).slice(-8000) })
  child.stderr?.on("data", (b: Buffer) => { log = (log + b).slice(-8000) })
  children.push(child)
  await until(`${kind} on ${port}`, async () => {
    assert.equal(child.exitCode, null, `${kind} exited: ${log}`)
    return fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)
  })
}

const headers = (owner?: string) => ({ authorization: `Bearer ${apiToken}`, "content-type": "application/json", ...(owner ? { "x-openwork-headless-owner": owner } : {}) })
async function call(base: string, path: string, init: { owner?: string; method?: string; body?: unknown } = {}) {
  const response = await fetch(base + path, {
    method: init.method ?? "GET", headers: headers(init.owner), signal: AbortSignal.timeout(30_000),
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
async function ok(base: string, path: string, init: { owner?: string; method?: string; body?: unknown } = {}, status = 200) {
  const result = await call(base, path, init)
  assert.equal(result.status, status, `${init.method ?? "GET"} ${base}${path}: ${JSON.stringify(result.body)}`)
  return result.body
}
type Chat = { id: string; owner?: string }
const chatPath = (chat: Chat) => `/v1/sessions/${chat.id}`
async function turn(base: string, chat: Chat, messageId: string, prompt = messageId, wait = true) {
  await ok(base, `${chatPath(chat)}/turns`, { owner: chat.owner, method: "POST", body: { messageId, prompt, credentials: { modelApiKey: "test-model-key" } } }, 202)
  if (!wait) return
  await until(`${chat.id} ${messageId}`, async () => {
    const view = await ok(base, `${chatPath(chat)}?messageId=${messageId}`, { owner: chat.owner })
    const found = z.array(z.object({ messageId: z.string(), status: z.string() }).loose()).parse(view.turns).find((t) => t.messageId === messageId)
    assert.ok(found && !["failed", "aborted", "interrupted"].includes(found.status), `${messageId}: ${found?.status}`)
    return found.status === "completed"
  })
}
const view = (base: string, chat: Chat) => ok(base, `${chatPath(chat)}/export`, { owner: chat.owner })
const listed = async (base: string, owner: string) => z.object({ sessions: z.array(z.object({ id: z.string() }).loose()) }).parse(await ok(base, `/v1/sessions?owner=${encodeURIComponent(owner)}`, { owner })).sessions.map((s) => s.id).sort()
const memory = (base: string, chat: Chat) => fetch(`${base}${chatPath(chat)}/files/content?path=memory/note.md`, { headers: headers(chat.owner) }).then((r) => r.text())

async function idsOf(names: string[]): Promise<Record<string, string>> {
  const { stdout } = await exec(bin("cell-host"), ["ids", "--script", "openwork-headless-runner", "--class", "HeadlessCell", ...names], { cwd: app })
  return Object.fromEntries(stdout.trim().split("\n").map((line) => line.split("\t").reverse()))
}
async function control(base: string, token: string, id: string, action: string, method = "POST") {
  const response = await fetch(`${base}/cell-move/v1/cells/${id}/${action}`, { method, headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
  return { status: response.status, headers: response.headers, body: response.headers.get("content-type")?.startsWith("application/json") ? await response.json() : await response.arrayBuffer() }
}
const marker = async (base: string, token: string, id: string) => (await control(base, token, id, "status", "GET")).body.marker

try {
  const sourceDir = await bundle("source", { CELL_TRANSFER_TOKEN: sourceToken, CELL_MOVE_PEER_URL: destUrl, CELL_MOVE_PEER_TOKEN: destToken })
  const destDir = await bundle("dest", { CELL_TRANSFER_TOKEN: destToken, CELL_MOVE_PEER_URL: sourceUrl, CELL_MOVE_PEER_TOKEN: sourceToken, CELL_MOVE_PULL: "1" })
  const offDir = await bundle("off", {})
  await host(sourceKind, sourceDir, sourcePort)
  await host("workerd", destDir, destPort)
  const offPort = await freePort()
  await host("workerd", offDir, offPort)
  const offUrl = `http://127.0.0.1:${offPort}`
  assert.equal((await fetch(`${offUrl}/cell-move/v1/cells/${"0".repeat(64)}/status`)).status, 404)
  assert.equal((await fetch(`${offUrl}/cell-transfer/v1/health`)).status, 404)
  pass("without a transfer token the move and transfer endpoints don't exist")

  const durable = { id: "hs_durable_idle" }
  const durableName = `session:${durable.id}`
  const durableId = (await idsOf([durableName]))[durableName]
  await ok(sourceUrl, chatPath(durable), {
    method: "PUT", body: { profile: "agent_chat", owner: "test-org/durable", engine: "pi-durable", title: "Idle" },
  }, 201)
  const beforeMove = await ok(sourceUrl, chatPath(durable))
  assert.equal((await control(destUrl, destToken, durableId, "pull")).status, 200)
  assert.deepEqual(await ok(destUrl, chatPath(durable)), beforeMove)
  assert.equal((await marker(sourceUrl, sourceToken, durableId)).digest, (await marker(destUrl, destToken, durableId)).digest)
  pass("a cold durable session with no recovery work can move with its engine selection intact")

  const owner = "test-org/member-a"
  const main: Chat = { id: "hs_move_main", owner }
  const side: Chat = { id: `hs_c_${"1".repeat(32)}`, owner }
  await ok(sourceUrl, chatPath(main), { owner, method: "PUT", body: { title: "main" } }, 201)
  await ok(sourceUrl, chatPath(side), { owner, method: "PUT", body: { title: "side", memoryScope: "owner" } }, 201)
  await turn(sourceUrl, main, "main_1")
  await turn(sourceUrl, side, "side_1", "remember [memory]")
  const thread = await ok(sourceUrl, "/v1/sessions", { method: "POST", body: { title: "slack thread" } }, 201)
  const slack: Chat = { id: z.object({ id: z.string() }).parse(thread).id }
  await turn(sourceUrl, slack, "slack_1")
  const before = { main: await view(sourceUrl, main), side: await view(sourceUrl, side), slack: await view(sourceUrl, slack), list: await listed(sourceUrl, owner), memory: await memory(sourceUrl, side) }
  assert.equal(before.memory, "shared note")
  const ids = await idsOf([`owner:${owner}`, `session:${side.id}`, `session:${slack.id}`])
  const ownerId = ids[`owner:${owner}`], sideId = ids[`session:${side.id}`], slackId = ids[`session:${slack.id}`]
  pass(`${sourceKind} source: owner with a main chat and a side chat sharing memory, plus a Slack-style thread`)

  const stream = await fetch(`${sourceUrl}${chatPath(main)}/events`, { headers: { ...headers(owner), accept: "text/event-stream" } })
  assert.equal(stream.status, 200)
  assert.ok(stream.body)
  const drained = (async () => { for await (const chunk of stream.body ?? []) void chunk })()
  const pulled = await exec(bin("tsx"), ["scripts/cell-move-cli.ts", "pull", "--to", destUrl, "--to-token-env", "DEST_TOKEN", "--json", ownerId, sideId], { cwd: app, env: { ...process.env, DEST_TOKEN: destToken } })
  const verified = await exec(bin("tsx"), ["scripts/cell-move-cli.ts", "verify", "--at", sourceUrl, "--token-env", "SOURCE_TOKEN", "--to", destUrl, "--to-token-env", "DEST_TOKEN", "--json", ownerId, sideId], { cwd: app, env: { ...process.env, SOURCE_TOKEN: sourceToken, DEST_TOKEN: destToken } })
  assert.equal(JSON.parse(verified.stdout).verified, 2)
  const report = z.object({ moved: z.number(), busy: z.number(), failed: z.number(), cells: z.array(z.object({ id: z.string(), state: z.string() }).loose()) }).parse(JSON.parse(pulled.stdout))
  assert.deepEqual([report.moved, report.busy, report.failed], [2, 0, 0], pulled.stdout)
  await Promise.race([drained, sleep(10_000).then(() => assert.fail("the event stream stayed open after its cell moved"))])
  assert.equal((await marker(sourceUrl, sourceToken, ownerId)).state, "moved")
  assert.equal((await marker(destUrl, destToken, ownerId)).state, "active")
  assert.deepEqual(await view(sourceUrl, main), before.main)
  assert.deepEqual(await view(sourceUrl, side), before.side)
  assert.deepEqual(await listed(sourceUrl, owner), before.list)
  assert.equal(await memory(sourceUrl, side), "shared note")
  await turn(sourceUrl, side, "side_2", "after the move")
  assert.ok(JSON.stringify(await view(destUrl, side)).includes("side_2"))
  pass("canary: an owner and its side chat pulled by id; the open event stream ended, and requests still sent to the old host are served by the new one, memory included")

  const transfer = `/cell-transfer/v1/cells/${slackId}`
  const auth = { authorization: `Bearer ${sourceToken}` }
  const exported = await fetch(`${sourceUrl}${transfer}/export`, { headers: auth })
  assert.equal(exported.status, 200)
  const lines = (await exported.text()).trimEnd().split("\n")
  const alarmLine = lines.at(-2)
  assert.ok(alarmLine)
  assert.equal(JSON.parse(alarmLine).type, "alarm")
  const wake = Date.now() + 600_000
  const data = [...lines.slice(0, -2), JSON.stringify({ type: "alarm", at: wake })].join("\n") + "\n"
  const digest = createHash("sha256").update(data).digest("hex")
  const seeded = await fetch(`${sourceUrl}${transfer}/import?replace=1`, {
    method: "PUT", headers: auth, body: data + JSON.stringify({ type: "end", digest }) + "\n",
  })
  assert.equal(seeded.status, 200, await seeded.text())
  const alarm = async (url: string, token: string) => {
    const manifest = await fetch(`${url}${transfer}/manifest`, { headers: { authorization: `Bearer ${token}` } })
    return z.object({ alarm: z.number().nullable() }).parse(await manifest.json()).alarm
  }
  const lost = await control(sourceUrl, sourceToken, slackId, "release")
  assert.equal(lost.status, 200)
  const retried = await control(sourceUrl, sourceToken, slackId, "release")
  assert.equal(retried.status, 200)
  assert.deepEqual(Buffer.from(retried.body), Buffer.from(lost.body))
  assert.equal(retried.headers.get("x-openwork-cell-move-digest"), lost.headers.get("x-openwork-cell-move-digest"))
  const repeat = await control(sourceUrl, sourceToken, ownerId, "release")
  assert.equal(repeat.status, 200)
  assert.equal(repeat.headers.get("x-openwork-cell-move-repeat"), "1")
  assert.equal(repeat.headers.get("x-openwork-cell-move-generation"), "1")
  pass("a repeated release hands out the same generation again and changes nothing")

  assert.equal((await marker(destUrl, destToken, slackId)), null)
  assert.equal(await alarm(sourceUrl, sourceToken), null)
  assert.deepEqual(await view(destUrl, slack), before.slack)
  assert.equal(await alarm(destUrl, destToken), wake)
  assert.equal(await alarm(sourceUrl, sourceToken), null)
  pass("lost release response: identical retry, only the destination holds the original alarm")
  assert.equal((await marker(destUrl, destToken, slackId)).state, "active")
  await turn(destUrl, slack, "slack_2")
  assert.ok(JSON.stringify(await view(sourceUrl, slack)).includes("slack_2"))
  pass("lazy pull: the first request to the new host takes the thread over; the old host forwards afterwards")

  const busy = await ok(sourceUrl, "/v1/sessions", { method: "POST", body: { title: "long answer" } }, 201)
  const long: Chat = { id: z.object({ id: z.string() }).parse(busy).id }
  const longId = (await idsOf([`session:${long.id}`]))[`session:${long.id}`]
  await turn(sourceUrl, long, "long_1", "[hold]", false)
  await until("held model call", () => held.length > 0)
  const relayed = await ok(destUrl, chatPath(long))
  assert.equal(relayed.status, "busy")
  assert.equal(await marker(destUrl, destToken, longId), null)
  assert.equal((await control(destUrl, destToken, longId, "pull")).status, 409)
  held.splice(0).forEach((res) => reply(res, { content: "Finished." }, "stop"))
  await until("long turn finished on the old host", async () => (await ok(sourceUrl, chatPath(long))).status === "idle")
  assert.equal((await ok(destUrl, chatPath(long))).finalAssistantText, "Finished.")
  assert.equal((await marker(destUrl, destToken, longId)).state, "active")
  pass("busy cell: while a reply is running the new host relays to the old one, then takes the cell over once it's idle")

  const fresh = await ok(destUrl, "/v1/sessions", { method: "POST", body: { title: "new thread" } }, 201)
  const created: Chat = { id: z.object({ id: z.string() }).parse(fresh).id }
  const createdId = (await idsOf([`session:${created.id}`]))[`session:${created.id}`]
  const sourceMarker = await marker(sourceUrl, sourceToken, createdId)
  assert.deepEqual([sourceMarker.state, sourceMarker.digest], ["moved", null])
  await turn(sourceUrl, created, "new_1")
  assert.ok(JSON.stringify(await view(destUrl, created)).includes("new_1"))
  pass("a brand-new conversation starts on the new host; the old host records it as moved and forwards to it")

  const back = await control(sourceUrl, sourceToken, ownerId, "pull")
  assert.equal(back.status, 200, JSON.stringify(back.body))
  assert.equal(back.body.gen, 2)
  assert.equal((await marker(destUrl, destToken, ownerId)).state, "moved")
  assert.deepEqual(await listed(destUrl, owner), before.list)
  assert.equal(await memory(destUrl, side), "shared note")
  await turn(destUrl, side, "side_3", "owner moved back")
  assert.equal((await marker(destUrl, destToken, ownerId)).state, "moved")
  assert.equal((await marker(sourceUrl, sourceToken, ownerId)).gen, 2)
  pass("move back: cross-host reads and writes leave the owner on the old host at generation 2")

  const canaryPort = await freePort()
  const oldPort = await freePort()
  const canary = `http://127.0.0.1:${canaryPort}`
  const old = `http://127.0.0.1:${oldPort}`
  const org = "org_" + "a".repeat(26)
  const pilot = "wb:" + "a".repeat(40)
  const other = "wb:" + "b".repeat(40)
  await host(sourceKind, await bundle("old", { CELL_MOVE_CANARY_OWNER: pilot, CELL_MOVE_CANARY_ORG: org, CELL_TRANSFER_TOKEN: sourceToken, CELL_MOVE_PEER_URL: canary, CELL_MOVE_PEER_TOKEN: destToken }), oldPort)
  await host("workerd", await bundle("canary", { CELL_TRANSFER_TOKEN: destToken, CELL_MOVE_PEER_URL: old, CELL_MOVE_PEER_TOKEN: sourceToken, CELL_MOVE_PULL: "canary" }), canaryPort)
  await ok(old, chatPath(main), { owner, method: "PUT", body: { title: "main" } }, 201)
  await ok(old, chatPath(side), { owner, method: "PUT", body: { title: "side", memoryScope: "owner" } }, 201)
  await turn(old, side, "canary_1", "remember [memory]")
  const original = await view(old, side)
  assert.equal((await control(canary, destToken, ownerId, "pull")).status, 200)
  assert.deepEqual(await view(canary, side), original)
  assert.equal(await memory(canary, side), "shared note")
  await turn(canary, side, "canary_2")
  assert.ok(JSON.stringify(await view(old, side)).includes("canary_2"))
  assert.equal(await marker(canary, destToken, sideId), null)
  assert.equal(await marker(old, sourceToken, sideId), null)
  pass("manual canary: the owner moved; side chat history and new turns stay on the original host")

  const pilotChat = { owner: pilot, id: "hs_c_" + "a".repeat(32) }
  const controlChat = { owner: other, id: "hs_c_" + "b".repeat(32) }
  const names = await idsOf([`owner:${pilot}`, `session:${pilotChat.id}`, `session:${controlChat.id}`])
  const pilotChatId = names[`session:${pilotChat.id}`]
  const otherId = names[`session:${controlChat.id}`]
  const put = (chat: Chat) => call(old, chatPath(chat), { owner: chat.owner, method: "PUT", body: { memoryScope: "owner" } })
  await ok(old, "/v1/sessions/hs_pilot_main", { owner: pilot, method: "PUT", body: {} }, 201)
  assert.equal((await control(canary, destToken, names[`owner:${pilot}`], "pull")).status, 200)
  assert.equal((await call(old, chatPath(pilotChat), { owner: pilot })).status, 404)
  assert.equal(await marker(canary, destToken, pilotChatId), null)
  assert.equal((await put(controlChat)).status, 201)
  assert.equal((await put({ ...controlChat, owner: pilot })).status, 404)
  assert.equal(await marker(old, sourceToken, otherId), null)
  assert.equal(await marker(canary, destToken, otherId), null)
  assert.equal((await put(pilotChat)).status, 201)
  assert.equal((await marker(canary, destToken, pilotChatId))?.state, "active")
  assert.equal((await marker(old, sourceToken, pilotChatId)).state, "moved")
  assert.equal((await put(pilotChat)).status, 200)
  await turn(old, pilotChat, "new_chat")
  assert.deepEqual(await view(canary, pilotChat), await view(old, pilotChat))
  assert.ok((await listed(old, pilot)).includes(pilotChat.id))
  assert.equal((await control(old, sourceToken, pilotChatId, "pull")).status, 200)
  assert.equal((await put(pilotChat)).status, 200)
  assert.equal((await marker(old, sourceToken, pilotChatId)).state, "active")
  assert.equal((await marker(canary, destToken, pilotChatId)).state, "moved")
  pass("only the selected owner's new chat starts on workerd and a manual move back sticks")

  const open = async (key: string, organization: string | undefined) => {
    const member = "wb:" + key.repeat(40)
    const session = "hs_c_" + key.repeat(32)
    const auth = { ...headers(member), ...(organization ? { "x-openwork-workbot-org": organization } : {}) }
    assert.equal((await fetch(old + "/v1/sessions?owner=" + encodeURIComponent(member), { headers: auth })).status, 200)
    const put = await fetch(old + "/v1/sessions/" + session, { method: "PUT", headers: auth, body: JSON.stringify({ memoryScope: "owner" }) })
    assert.equal(put.status, 201)
    const ids = await idsOf(["owner:" + member, "session:" + session])
    for (const id of Object.values(ids)) {
      assert.equal((await marker(canary, destToken, id))?.state, organization === org ? "active" : undefined)
      assert.equal((await marker(old, sourceToken, id))?.state, organization === org ? "moved" : undefined)
    }
  }
  await open("c", org)
  await open("d", org)
  await open("e", "org_" + "b".repeat(26))
  await open("f", undefined)
  pass("new owners and chats follow the selected Workbot organization only")

  const cloudPort = await freePort()
  const cloudTargetPort = await freePort()
  const cloud = `http://127.0.0.1:${cloudPort}`
  const target = `http://127.0.0.1:${cloudTargetPort}`
  await host(sourceKind, await bundle("cloud", { CELL_MOVE_WORKBOT: "1", CELL_TRANSFER_TOKEN: sourceToken, CELL_MOVE_PEER_URL: target, CELL_MOVE_PEER_TOKEN: destToken }), cloudPort)
  await host("workerd", await bundle("target", { CELL_TRANSFER_TOKEN: destToken, CELL_MOVE_PEER_URL: cloud, CELL_MOVE_PEER_TOKEN: sourceToken, CELL_MOVE_PULL: "canary" }), cloudTargetPort)
  const category = async (host: string, token: string, id: string) => (await control(host, token, id, "status", "GET")).body.workbot
  assert.equal(await category(old, sourceToken, otherId), "chat")
  assert.equal(await category(old, sourceToken, sideId), null)
  assert.equal(await category(old, sourceToken, names[`owner:${pilot}`]), "owner")
  assert.equal((await control(canary, destToken, otherId, "pull")).status, 200)
  assert.equal(await category(canary, destToken, otherId), "chat")
  for (const key of ["1", "2", "3"]) {
    const member = key === "3" ? "other:example" : "wb:" + key.repeat(40)
    const session = "hs_c_" + key.repeat(32)
    const auth = { ...headers(member), "x-openwork-workbot-org": "org_" + key.repeat(26) }
    const list = await fetch(cloud + "/v1/sessions?owner=" + encodeURIComponent(member), { headers: auth })
    assert.equal(list.status, 200)
    const put = await fetch(cloud + "/v1/sessions/" + session, { method: "PUT", headers: auth, body: JSON.stringify({ memoryScope: "owner" }) })
    assert.equal(put.status, 201)
    const ids = await idsOf(["owner:" + member, "session:" + session])
    for (const [name, id] of Object.entries(ids)) {
      assert.equal((await marker(target, destToken, id))?.state, key === "3" ? undefined : "active")
      assert.equal(await category(key === "3" ? cloud : target, key === "3" ? sourceToken : destToken, id), key === "3" ? null : name.startsWith("owner:") ? "owner" : "chat")
    }
  }
  await ok(cloud, chatPath(slack), { method: "PUT", body: {} }, 201)
  assert.equal(await category(cloud, sourceToken, slackId), null)
  assert.equal(await marker(target, destToken, slackId), null)
  pass("cloud placement selects Workbot across organizations and excludes unrelated owners and Slack")

  const refusalPort = await freePort()
  const refusal = `http://127.0.0.1:${refusalPort}`
  await host("workerd", await bundle("refusal", { CELL_TRANSFER_TOKEN: destToken, CELL_MOVE_PEER_URL: modelUrl, CELL_MOVE_PEER_TOKEN: sourceToken, CELL_MOVE_PULL: "1" }), refusalPort)
  assert.equal((await call(refusal, chatPath(slack))).status, 503)
  sourceRetained = true
  assert.deepEqual(await ok(refusal, chatPath(slack)), { served: "source" })
  assert.equal(await marker(refusal, destToken, slackId), null)
  pass("rejected export: only relay when the source confirms it kept ownership")

  const forged = await fetch(`${sourceUrl}/v1/sessions/${slack.id}`, { headers: { ...headers(), "x-openwork-cell-move-forwarded": "1" } })
  assert.equal(forged.status, 200)
  const wrong = await fetch(`${destUrl}/cell-move/v1/forward`, { headers: { "x-openwork-cell-move-auth": `Bearer ${sourceToken}`, "x-openwork-cell-move-cell": `session:${slack.id}`, "x-openwork-cell-move-path": chatPath(slack) } })
  assert.equal(wrong.status, 401)
  pass("a caller can't fake the forwarded mark, and the forward route needs this host's own token")
  pass(`cell move rehearsal (${sourceKind} → workerd, ${modelCalls} model calls)`)
} finally {
  held.splice(0).forEach((res) => res.destroy())
  for (const child of children) child.kill("SIGTERM")
  model.closeAllConnections()
  model.close()
  await sleep(300)
  await rm(root, { recursive: true, force: true })
}
