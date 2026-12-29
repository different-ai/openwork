// The fixture owns only loopback listeners, unique test credentials and temporary files.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { mkdtemp, cp, writeFile, rm, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve, join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { remoteBackend } from "../../transports.mjs"

async function listen(server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return server.address().port
}
export async function runFixture(live, run) {
  await using cleanup = new AsyncDisposableStack()
  const token = randomUUID(),
    modelToken = randomUUID()
  const box = await mkdtemp(join(tmpdir(), "meetings-wasm-"))
  cleanup.defer(() => rm(box, { force: true, recursive: true }))
  const modelPortOverride = Number(process.env.OLLAMA_PORT ?? 11434)
  if (live && (!Number.isInteger(modelPortOverride) || modelPortOverride < 1 || modelPortOverride > 65535))
    throw Error("Invalid OLLAMA_PORT")
  const prompts = []
  const proxy = createServer(async (req, res) => {
    if (req.url !== "/generate" || req.method !== "POST" || req.headers.authorization !== "Bearer " + modelToken)
      return res.writeHead(403).end()
    try {
      let data = ""
      for await (const part of req) data += part
      const { prompt } = JSON.parse(data)
      prompts.push(prompt)
      let text = "Synthetic completion"
      if (live) {
        const asking = prompt.includes("Answer in one concise sentence.")
        const fields = asking
          ? { answer: { type: "string" } }
          : {
              highlights: { type: "array", items: { type: "string" } },
              tasks: { type: "array", items: { type: "string" } },
            }
        const format = {
          type: "object",
          properties: fields,
          required: Object.keys(fields),
          additionalProperties: false,
        }
        const r = await fetch("http://127.0.0.1:" + modelPortOverride + "/api/chat", {
          method: "POST",
          redirect: "error",
          headers: { "content-type": "application/json" },
          signal: AbortSignal.timeout(55000),
          body: JSON.stringify({
            model: "qwen3:4b",
            think: false,
            stream: false,
            format,
            options: { temperature: 0, num_predict: 400 },
            messages: [
              {
                role: "system",
                content:
                  "Return only the requested result as JSON, no explanation. Use explicit facts in the meeting only. /no_think",
              },
              { role: "user", content: prompt + "\n/no_think" },
            ],
          }),
        })
        if (!r.ok) throw Error("model unavailable")
        const value = JSON.parse((await r.json()).message.content)
        text = asking
          ? value.answer.trim()
          : ["## Highlights", ...value.highlights, "## Next steps", ...value.tasks.map((t) => "[] " + t)].join(
              "\n",
            )
        if (!text) throw Error("empty")
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text }))
    } catch {
      res.writeHead(502).end()
    }
  })
  const modelPort = await listen(proxy)
  cleanup.defer(() => {
    proxy.close()
    proxy.closeAllConnections()
  })
  const staged = join(box, "bundle")
  await cp("dist/bundle", staged, { recursive: true })
  await writeFile(
    join(staged, ".dev.vars"),
    "TOKEN=" + token + "\nMODEL_TOKEN=" + modelToken + "\nMODEL_PORT=" + modelPort + "\n",
    { mode: 0o600 },
  )
  const hold = createServer()
  const port = await listen(hold)
  await new Promise((resolve) => hold.close(resolve))
  const origin = "http://127.0.0.1:" + port
  const remote = remoteBackend({ origin, token, timeoutMs: 75000 })
  const repo = resolve("../../../../..")
  const data = join(box, "state")
  await mkdir(data)
  let child
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const finished = once(child, "exit")
    child.kill("SIGTERM")
    await finished
  }
  cleanup.defer(stop)
  async function restart() {
    await stop()
    child = spawn(
      process.execPath,
      [
        join(repo, "ee/packages/cell-host/bin/cell-host.mjs"),
        "dev",
        staged,
        "--port",
        String(port),
        "--outbound",
        "127.0.0.1/32",
        "--data-dir",
        data,
      ],
      {
        env: {
          PATH: process.env.PATH,
          HOME: box,
          WORKERD_BIN: process.env.WORKERD_BIN || join(repo, "ee/apps/headless-runner/node_modules/.bin/workerd"),
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    )
    for (let i = 0; i < 120; ++i) {
      if (child.exitCode !== null || child.signalCode !== null) throw Error("workerd stopped")
      try {
        await remote.describe()
        return
      } catch {
        await wait(75)
      }
    }
    throw Error("workerd readiness failed")
  }
  await restart()
  await run({ remote, origin, token, restart, prompts })
}
