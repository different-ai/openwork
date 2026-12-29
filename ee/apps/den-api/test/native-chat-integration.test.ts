import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { getRequestListener } from "@hono/node-server"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono } from "hono"
import { createNativeChatDen } from "../../../../apps/server/src/computers/native-chat-den.js"
import { externalFetch } from "../../../../apps/server/src/server-fetch.js"
import { runTerminalHost, type TerminalHostReady } from "../../../../packages/cli/src/terminal/host.mjs"
import type { ChatRequest } from "../src/computers/terminal-schema.js"

Object.assign(process.env, {
  OPENWORK_DEV_MODE: "1",
  DB_MODE: "mysql",
  DATABASE_URL: "mysql://test:test@127.0.0.1:1/native_chat_integration_test",
  DATABASE_POOL_CONNECTION_LIMIT: "1",
  DATABASE_POOL_MAX_IDLE: "1",
  DATABASE_REDIS_URL: "",
  BETTER_AUTH_URL: "http://unit.test",
  BETTER_AUTH_SECRET: "synthetic-native-chat-integration-test",
  DEN_DB_ENCRYPTION_KEY: "synthetic-native-chat-integration-key",
})

const { computerTerminalResponses, registerComputerTerminalRoutes } = await import("../src/routes/computer-terminals.js")
const { createTerminalStore } = await import("../src/computers/terminal-store.js")

const terminalPath = "/v1/computer-terminals"

function computer(label: string) {
  return { id: createDenTypeId("remoteDevice"), label, platform: "linux" as const }
}

async function startDen(t: TestContext) {
  const owner = {
    organizationId: createDenTypeId("organization"),
    memberId: createDenTypeId("member"),
    userId: createDenTypeId("user"),
  }
  const target = computer("CLI target")
  const source = computer("Granted chat source")
  const otherSource = computer("Other desktop")
  const targetToken = "test-target-runner"
  const sourceToken = "test-source-runner"
  const otherToken = "test-other-runner"
  const devices = new Map([
    [targetToken, target],
    [sourceToken, source],
    [otherToken, otherSource],
  ])

  const app = new Hono()
  app.use("*", computerTerminalResponses)
  registerComputerTerminalRoutes(app, {
    async authorizeRunner(c, next) {
      const runnerId = c.req.header("Authorization")?.match(/^Bearer (\S+)$/)?.[1]
      if (!runnerId || !devices.has(runnerId)) return c.json({ error: "unauthorized" }, 401)
      c.set("computerRunner", { ...owner, runnerId })
      await next()
    },
    async runnerDevice({ runnerId }) {
      return devices.get(runnerId) ?? null
    },
    async ownedDevices(actor, ids) {
      if (actor.organizationId !== owner.organizationId || actor.memberId !== owner.memberId) return []
      return [...devices.values()].filter(({ id }) => ids === undefined || ids.includes(id))
    },
    async flags() { return { computers: true, computerTerminals: true } },
    async policy() { return true },
    async chatPolicy() { return true },
    async activity() {},
    store: createTerminalStore(),
  })

  const server = createServer(getRequestListener(app.fetch))
  const listening = once(server, "listening", { signal: t.signal })
  server.listen(0, "127.0.0.1")
  t.after(() => server[Symbol.asyncDispose]())
  await listening
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const baseUrl = `http://127.0.0.1:${address.port}`

  const chat = (token: string) => createNativeChatDen(() => ({ baseUrl, token }), externalFetch)
  function post(route: "host" | "chat", token: string, body: unknown, signal = t.signal) {
    return fetch(`${baseUrl}${terminalPath}/${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-OpenWork-Native-Jobs": "2" },
      body: JSON.stringify(body),
      signal,
    })
  }

  return { target, source, targetToken, sourceToken, otherToken, chat, post }
}

function shellCommand(sentinel: string, outputFile: string) {
  // Guard the relative write so a wrong working directory cannot create a file elsewhere.
  if (process.platform === "win32") {
    return [
      `if not exist ${sentinel} exit /b 88`,
      `(echo ignored&echo native stdout)|findstr /x /c:"native stdout">${outputFile}`,
      `type ${outputFile}`,
      "1>&2 echo native stderr",
      "exit /b 7",
    ].join("&")
  }
  return [
    `test -f ${sentinel} || exit 88`,
    `printf 'ignored\\nnative stdout\\n' | grep -x 'native stdout' >${outputFile}`,
    `cat ${outputFile}`,
    "printf 'native stderr\\n' >&2",
    "exit 7",
  ].join("\n")
}

test("the granted chat source runs a native shell command until the CLI stops sharing", { timeout: 20_000 }, async (t) => {
  using root = mkdtempDisposableSync(join(tmpdir(), "native-chat-integration-"))
  const workdir = "target project"
  const project = join(root.path, workdir)
  const sentinel = `chat-workdir-${randomUUID()}`
  const outputFile = "command-output.txt"
  const forbiddenFile = "forbidden-output.txt"
  mkdirSync(project)
  writeFileSync(join(project, sentinel), "")

  const den = await startDen(t)
  const chat = den.chat(den.sourceToken)
  const otherChat = den.chat(den.otherToken)
  assert.deepEqual(await chat.nativeTargets(), [])

  const stop = new AbortController()
  const ready = Promise.withResolvers<TerminalHostReady>()
  const host = runTerminalHost({
    chatSourceId: den.source.id,
    cwd: root.path,
    signal: AbortSignal.any([stop.signal, t.signal]),
    onReady: ready.resolve,
    spawn() { assert.fail("A chat command opened an interactive terminal") },
    async request(body, signal) {
      const response = await den.post("host", den.targetToken, body, signal)
      const result: unknown = await response.json()
      if (!response.ok) throw Object.assign(new Error("Den rejected the host exchange"), { status: response.status })
      return result
    },
  })
  let deniedRun: Extract<ChatRequest, { action: "run" }>
  try {
    const sharing = await Promise.race([
      ready.promise,
      host.then(() => assert.fail("The CLI stopped before sharing was ready")),
    ])
    assert.equal(sharing.computerId, den.target.id)

    const targets = await chat.nativeTargets()
    const grant = targets[0]
    assert.ok(grant, "the source should discover the CLI target")
    assert.deepEqual(targets, [{ ...den.target, grantId: grant.grantId, extended: true }])
    assert.deepEqual(await otherChat.nativeTargets(), [])

    const input = { workdir, command: shellCommand(sentinel, outputFile), timeoutMs: 8_000 }
    deniedRun = {
      ...input,
      command: shellCommand(sentinel, forbiddenFile),
      computerId: grant.id,
      grantId: grant.grantId,
      id: randomUUID(),
      action: "run",
    }
    const wrongSource = await den.post("chat", den.otherToken, deniedRun)
    assert.equal(wrongSource.status, 403, await wrongSource.text())

    const { output, exitCode, truncated } = await chat.runNative(grant.id, grant.grantId, input, t.signal)
    assert.equal(exitCode, 7)
    assert.equal(truncated, false)
    assert.deepEqual(output.trim().split(/\r?\n/).sort(), ["native stderr", "native stdout"])
    assert.equal(readFileSync(join(project, outputFile), "utf8").trim(), "native stdout")

    const path = join(project, outputFile)
    const edit = await chat.runNative(grant.id, grant.grantId, {
      fileTask: "edit", command: JSON.stringify({ path, oldString: "native stdout", newString: "edited marker" }), timeoutMs: 8_000,
    }, t.signal)
    assert.equal(edit.exitCode, 0)
    assert.equal(readFileSync(path, "utf8").trim(), "edited marker")
    const matches = await chat.runNative(grant.id, grant.grantId, {
      fileTask: "search", command: JSON.stringify({ path, text: "edited" }), timeoutMs: 8_000,
    }, t.signal)
    assert.equal(matches.output, "1: edited marker")
    const key = "a".repeat(64)
    const shell = (action: "start" | "resume" | "close", command: string) =>
      chat.runNative(grant.id, grant.grantId, { session: { key, action }, command, timeoutMs: 600_000 }, t.signal)
    assert.equal((await shell("start", `cd "${workdir}"`)).exitCode, 0)
    assert.match((await shell("resume", process.platform === "win32" ? `type ${outputFile}` : `cat ${outputFile}`)).output, /edited marker/)
    assert.equal((await shell("close", "exit")).exitCode, 0)
    const large = join(project, "large.txt")
    const prefix = "x".repeat(64 * 1024 * 17 - 2)
    writeFileSync(large, `${prefix}match\n`)
    const changed = await chat.runNative(grant.id, grant.grantId, {
      fileTask: "edit", command: JSON.stringify({ path: large, oldString: "match", newString: "done" }), timeoutMs: 8_000,
    }, t.signal)
    assert.equal(changed.exitCode, 0)
    assert.equal(readFileSync(large, "utf8"), `${prefix}done\n`)
    const [first, second] = await Promise.all([
      chat.runNative(grant.id, grant.grantId, { command: process.platform === "win32" ? `type "${large}"` : `cat "${large}"`, timeoutMs: 2_147_483_647 }, t.signal),
      chat.runNative(grant.id, grant.grantId, { command: "echo independent", timeoutMs: 3_600_000 }, t.signal),
    ])
    assert.equal(second.output.trim(), "independent")
    assert.ok(first.truncated && first.logId)
    const last = await chat.runNative(grant.id, grant.grantId, {
      fileTask: "output", command: JSON.stringify({ id: first.logId, offset: prefix.length }), timeoutMs: 8_000,
    }, t.signal)
    assert.equal(last.output.trim(), "done")
  } finally {
    stop.abort()
    await host
  }

  assert.deepEqual(await chat.nativeTargets(), [])
  const revoked = await den.post("chat", den.sourceToken, { ...deniedRun, id: randomUUID() })
  assert.equal(revoked.status, 410, await revoked.text())
  assert.equal(existsSync(join(project, forbiddenFile)), false)
})
