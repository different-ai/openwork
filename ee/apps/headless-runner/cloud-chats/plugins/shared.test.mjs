import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { build } from "esbuild"
import { renderConfig } from "../../../../packages/cell-host/src/workerd-config.mjs"
import { writeConfig } from "../../../../packages/cell-host/src/workerd-process.mjs"

const modelId = "gwm_reasoning_fixture"
const worker = `
  import { OpenCodeWorkerd } from "@opencode/sdk/workerd"
  import { modelOptions } from "../model.mjs"
  import { sharedPlugin, sharedPlugins } from "./shared.mjs"

  export class Fixture {
    constructor(ctx, env) { this.ctx = ctx; this.env = env }

    async fetch() {
      const missing = []
      const probe = sharedPlugin({ id: "fixture-context", setup(ctx) {
        for (const [name, method] of Object.entries({
          "session.get": ctx.session?.get,
          "session.hook": ctx.session?.hook,
          "model.list": ctx.model?.list,
        })) if (typeof method !== "function") missing.push(name)
      } })
      const modelId = ${JSON.stringify(modelId)}
      const options = modelOptions(this.env, "org_fixture:usr_fixture", { modelId, models: [{
        id: modelId, name: "Reasoning fixture", protocol: "anthropic", capabilities: { reasoning: true },
        variants: [{ id: "high", effort: "high" }],
      }] })
      let host
      try {
        host = await OpenCodeWorkerd.create({ ...options, storage: this.ctx.storage, plugins: [probe, ...sharedPlugins()] })
        if (missing.length) return Response.json({ missing })
        async function turn(sessionID, text, showReasoning) {
          const metadata = showReasoning === undefined ? undefined : { openwork: { showReasoning } }
          await host.sessions.prompt({ sessionID, text, metadata })
          await host.experimental.session.wait({ sessionID })
          const assistant = (await host.sessions.context({ sessionID })).findLast(message => message.type === "assistant")
          if (assistant?.error || !assistant?.finish) throw new Error(JSON.stringify(assistant ?? "No assistant reply"))
        }
        const session = await host.sessions.create({ title: "Visible reasoning fixture" })
        await turn(session.id, "Answer without a reasoning summary.", false)
        await turn(session.id, "Show your reasoning.", true)
        const child = await host.sessions.create({ title: "Follow-up task", parentID: session.id })
        await turn(child.id, "Continue the task.")
        return Response.json({ missing })
      } catch (error) {
        return Response.json({ missing, error: String(error) }, { status: 500 })
      } finally {
        await host?.close()
      }
    }
  }

  export default { fetch(request, env) { return env.FIXTURE.getByName("reasoning").fetch(request) } }
`

function modelReply() {
  const frames = [
    { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: modelId,
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Fixture reply" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]
  return frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("")
}

test("the shared Desktop plugin changes an outgoing Anthropic request in workerd only when requested", {
  skip: !process.env.WORKERD_BIN || !process.env.NODE_PATH, timeout: 30_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "ow-shared-plugins-"))
  t.after(() => rm(root, { force: true, recursive: true }))
  const requests = []
  const den = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/internal/cloud-chats/messages") {
      response.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    response.writeHead(200, { "content-type": "text/event-stream" }).end(modelReply())
  }).listen(0, "127.0.0.1")
  t.after(() => {
    den.closeAllConnections()
    return new Promise(resolve => den.close(resolve))
  })
  await once(den, "listening")
  await build({
    stdin: { contents: worker, resolveDir: import.meta.dirname }, outfile: join(root, "index.js"), bundle: true,
    nodePaths: process.env.NODE_PATH.split(delimiter).filter(Boolean), conditions: ["workerd", "browser"],
    mainFields: ["module", "main"], platform: "node", format: "esm", external: ["cloudflare:*"],
  })
  const disk = join(root, "disk")
  await mkdir(disk)
  const config = join(root, "chat.capnp")
  await writeConfig(config, renderConfig({ kind: "standalone", outbound: "127.0.0.1/32", bundle: {
    name: "shared-plugin-test", main: "index.js", compatibility_date: "2026-09-24",
    vars: { OPENWORK_CHAT_DEN_URL: `http://127.0.0.1:${den.address().port}/`, OPENWORK_CHAT_DEN_TOKEN: "fixture-den-token" },
    durable_objects: { bindings: [{ name: "FIXTURE", class_name: "Fixture" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["Fixture"] }],
  } }))
  const child = spawn(process.env.WORKERD_BIN, ["serve", config, "--socket-addr=http=127.0.0.1:0",
    `--directory-path=do-storage=${disk}`, "--control-fd=3"], { cwd: root, stdio: ["ignore", "ignore", "inherit", "pipe"] })
  const exited = once(child, "close")
  t.after(async () => { child.kill("SIGKILL"); await exited })
  const lines = createInterface({ input: child.stdio[3], signal: AbortSignal.timeout(15_000) })
  let port
  for await (const line of lines) {
    const listener = JSON.parse(line)
    if (listener.event === "listen" && listener.socket === "http") { port = listener.port; break }
  }
  assert.ok(port, "No workerd listener")
  const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.any([t.signal, AbortSignal.timeout(12_000)]) })
  const result = await response.json()
  assert.deepEqual(result.missing, [], "Required workerd plugin context methods")
  assert.ok(response.ok, result.error)
  assert.equal(requests.length, 3)
  const [ordinary, requested, inherited] = requests
  assert.notEqual(ordinary.thinking?.display, "summarized")
  assert.deepEqual(requested.thinking, { type: "adaptive", display: "summarized" })
  assert.deepEqual(inherited.thinking, requested.thinking)
})
