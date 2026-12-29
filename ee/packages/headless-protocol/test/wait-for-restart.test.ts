import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, type Server } from "node:http"
import { test } from "node:test"
import { waitForRestart } from "../src/wait-for-restart.ts"

async function listen(server: Server, port = 0) {
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address === "object")
  return address.port
}

async function closedPort() {
  const server = createServer()
  const port = await listen(server)
  server.close()
  await once(server, "close")
  return port
}

test("a write sent while the fleet restarts arrives once, when it is back", async (t) => {
  const port = await closedPort()
  const received: string[] = []
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    received.push(`${request.method} ${body}`)
    response.end("saved")
  })
  t.after(() => server.closeAllConnections())
  t.after(() => server.close())
  const init = { method: "POST", body: "turn", signal: AbortSignal.timeout(10_000) }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`, init), TypeError)
  const answer = waitForRestart(fetch)(`http://127.0.0.1:${port}/`, init)
  setTimeout(() => server.listen(port, "127.0.0.1"), 900)
  assert.equal(await (await answer).text(), "saved")
  assert.deepEqual(received, ["POST turn"])
})

test("a connection lost after the request was sent is not repeated", async (t) => {
  let requests = 0
  const server = createServer((request) => {
    requests += 1
    request.socket.destroy()
  })
  t.after(() => server.close())
  const port = await listen(server)
  await assert.rejects(waitForRestart(fetch)(`http://127.0.0.1:${port}/`, { method: "POST", body: "turn" }), TypeError)
  assert.equal(requests, 1)
})

test("a fleet that stays down fails with the refused connection", async () => {
  const url = `http://127.0.0.1:${await closedPort()}/`
  await assert.rejects(waitForRestart(fetch, { waitMs: 600 })(url), (error) => error instanceof TypeError && error.cause instanceof Error && "code" in error.cause && error.cause.code === "ECONNREFUSED")
})

test("the request's own timeout ends the wait", async () => {
  const url = `http://127.0.0.1:${await closedPort()}/`
  await assert.rejects(waitForRestart(fetch)(url, { signal: AbortSignal.timeout(300) }), { name: "TimeoutError" })
})

test("a streamed body is sent once", async () => {
  let sends = 0
  const refused: typeof fetch = async () => {
    sends += 1
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) })
  }
  await assert.rejects(waitForRestart(refused)("http://runner.test/", { method: "POST", body: new Blob(["file"]).stream() }), TypeError)
  assert.equal(sends, 1)
})
