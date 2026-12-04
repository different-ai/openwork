import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { z } from "zod"
import { until, type RunnerFleet } from "./runner-fleet-fixture.js"

export const bigFile = Array.from({ length: 64 }, (_, i) => `line ${i}: sample figures by quarter and region`).join("\n")
export const note = "shared note from the file tool"
export type Chat = { id: string; owner?: string }
export const path = (c: Chat) => `/v1/sessions/${c.id}`
const turnSchema = z.object({ messageId: z.string(), status: z.string() }).loose()
const pageSchema = z.object({ turns: z.array(turnSchema), hasEarlier: z.boolean().optional() }).loose()
const textKey = () => randomBytes(32).toString("hex")

async function conversationFixture() {
  const token = textKey(), grant = `hrg_${randomBytes(32).toString("base64url")}`, callback = textKey()
  const exchanges: string[] = [], steps: number[] = [], pending: number[] = []
  const pendingCompletions = new Map<string, number>()
  let durable = 0
  const stub = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString())
      if (req.url === "/v1/headless/resume-token") {
        assert.equal(req.headers.authorization, `Bearer ${callback}`)
        assert.equal(body.grant, grant)
        exchanges.push(body.messageId)
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ mcpToken: "fresh-test-token", expiresAt: new Date(Date.now() + 3600_000).toISOString(), readOnly: false }))
        return
      }
      assert.equal(req.url, "/chat/completions")
      const messages = z.array(z.object({ role: z.string(), content: z.unknown().optional() })).parse(body.messages)
      const last = messages.findLastIndex(m => m.role === "user")
      const prompt = String(messages[last].content)
      const results = messages.slice(last + 1).filter(m => m.role === "tool")
      const n = results.length
      const tool = (name: string, args: object) => ({ index: 0, id: `call_${n}`, type: "function", function: { name, arguments: JSON.stringify(args) } })
      let call, answer = "Done."
      if (prompt.includes("[durable]") && ++durable === 1) return
      if (prompt.includes("[steps]")) {
        steps.push(n)
        if (n === 1 && steps.filter(s => s === 1).length === 1) return
        if (n < 3) call = tool("write_file", { path: `steps/${n}.txt`, content: `step ${n}` })
      } else if (prompt.includes("[pending]")) {
        pending.push(n)
        if (n < 4) call = tool("write_file", { path: "step.txt", content: "poll" })
        else {
          const key = req.headers.authorization ?? ""
          pendingCompletions.set(key, (pendingCompletions.get(key) ?? 0) + 1)
        }
      } else if (prompt.includes("[large]")) {
        if (!n) call = tool("write_file", { path: "large.txt", content: bigFile })
        else if (n === 1) call = tool("read_file", { path: "large.txt" })
        else assert.equal(results.at(-1)?.content, bigFile)
      } else if (prompt.includes("[memory]") && !n) call = tool("write_file", { path: "memory/note.md", content: note })
      else if (prompt.includes("[seal]")) answer = "Report by reporting period. ".repeat(20)
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ delta: call ? { tool_calls: [call] } : { content: answer }, finish_reason: call ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`)
    } catch (e) { res.writeHead(500).end(e instanceof Error ? e.name : "invalid_request") }
  })
  await new Promise<void>((resolve, reject) => { stub.once("error", reject); stub.listen(0, "127.0.0.1", resolve) })
  const address = stub.address()
  assert.ok(address && typeof address === "object")
  const url = `http://127.0.0.1:${address.port}`
  const vars = { HEADLESS_API_TOKEN: token, HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: url, HEADLESS_MODEL: "local-test", HEADLESS_MODEL_API_KEY: "test-model-key", HEADLESS_DEN_API_URL: url, HEADLESS_DEN_CALLBACK_TOKEN: callback, HEADLESS_GRANT_KEY: textKey() }
  const headers = (owner?: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json", ...(owner ? { "x-openwork-headless-owner": owner } : {}) })
  const request = (base: string, route: string, owner?: string, method = "GET", body?: unknown) => fetch(base + route, { headers: headers(owner), method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
  async function checked(r: Response, status: number) {
    if (r.status !== status) assert.fail(`${r.url} expected ${status}, got ${r.status}: ${(await r.text()).slice(0, 150)}`)
    return r
  }
  const json = async (base: string, route: string, owner?: string) => (await checked(await request(base, route, owner), 200)).json()
  const create = async (base: string, c: Chat, extra = {}) => { await (await checked(await request(base, path(c), c.owner, "PUT", { title: c.id, ...extra }), 201)).body?.cancel() }
  const submit = (base: string, c: Chat, messageId: string, prompt: string) => request(base, path(c) + "/turns", c.owner, "POST", { messageId, prompt,
    ...(prompt.includes("[steps]") || prompt.includes("[pending]") ? { execution: "steps" } : {}), credentials: { ...(prompt.includes("[durable]") ? { resumeGrant: grant } : {}), modelApiKey: "test-model-key" } })
  const send = async (base: string, c: Chat, messageId: string, prompt: string) => { await (await checked(await submit(base, c, messageId, prompt), 202)).body?.cancel() }
  async function complete(base: string, c: Chat, messageId: string) {
    await until(`${c.id} ${messageId} completion`, async () => {
      const page = pageSchema.parse(await json(base, path(c) + `?messageId=${messageId}`, c.owner))
      const t = page.turns.find(t => t.messageId === messageId)
      assert.ok(t && !["failed", "aborted", "interrupted"].includes(t.status), `${messageId}: ${t?.status} ${t?.error}`)
      return t.status === "completed"
    })
  }
  async function turn(base: string, c: Chat, messageId: string, prompt = messageId) { await send(base, c, messageId, prompt); await complete(base, c, messageId) }
  async function history(base: string, c: Chat) {
    const turns: Array<z.infer<typeof turnSchema>> = []
    let before = ""
    for (let i = 0; i < 1000; i++) {
      const page = pageSchema.parse(await json(base, `${path(c)}?turns=7${before ? `&before=${before}` : ""}`, c.owner))
      turns.unshift(...page.turns)
      if (!page.hasEarlier) return turns
      assert.ok(page.turns.length && page.turns[0].messageId !== before, "history cursor advances")
      before = page.turns[0].messageId
    }
    throw new Error("too many conversation pages")
  }
  const memory = async (base: string, c: Chat) => (await checked(await request(base, path(c) + "/files/content?path=memory/note.md", c.owner), 200)).text()
  const list = async (base: string, owner: string) => z.object({ sessions: z.array(z.object({ id: z.string() }).loose()) }).parse(await json(base, `/v1/sessions?owner=${encodeURIComponent(owner)}`, owner)).sessions
  return { token, vars, steps, pending, pendingCompletions, durable: () => durable, exchanges, headers, request, checked, json, create, submit, send, complete, turn, history, memory, list,
    async sealed(f: RunnerFleet, base: string, c: Chat) {
      await create(base, c)
      const ids = Array.from({ length: 34 }, (_, i) => `report_${i}`)
      const prefix = `sessions/${c.id}/`
      await turn(base, c, ids[0], "[large]")
      assert.ok((await f.keys(prefix + "bodies/")).length > 0)
      for (const id of ids.slice(1)) await turn(base, c, id, `[seal] ${id}`)
      await until("first sealed history segment", async () => (await f.keys(prefix + "segments/")).length > 0)
      const conversation = await json(base, path(c) + "/export", c.owner)
      const verify = async (base: string) => {
        assert.deepEqual((await history(base, c)).map(t => [t.messageId, t.status]), ids.map(id => [id, "completed"]))
        assert.deepEqual(await json(base, path(c) + "/export", c.owner), conversation)
        const view = await json(base, path(c) + "?messageId=report_0", c.owner)
        assert.ok(z.array(z.object({ role: z.string(), output: z.string().optional() })).parse(view.messages).some(m => m.role === "tool" && m.output === bigFile))
      }
      await verify(base)
      return { ids, verify }
    },
    async close() { stub.closeAllConnections(); await new Promise<void>(resolve => stub.close(() => resolve())) },
  }
}
export type RunnerApi = Awaited<ReturnType<typeof conversationFixture>>
export async function withConversations(run: (a: RunnerApi) => Promise<void>) {
  const a = await conversationFixture()
  try { await run(a) } finally { await a.close() }
}
