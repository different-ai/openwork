import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer as createHttpsServer } from "node:https"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test, type TestContext } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { createSecureContext, TLSSocket } from "node:tls"

// Run after the production build. Use the shipped start script, with no tsx or
// development conditions in the child. All database traffic stays on loopback.
const serviceDir = new URL("../", import.meta.url)
const buildCommand = "pnpm --filter @openwork-ee/den-api build"
const sourceDir = new URL("src/", serviceDir)
const distDir = new URL("dist/", serviceDir)

// The production build embeds the source in each map. Compare content rather
// than timestamps, which can change on checkout or when restoring a build.
for (const source of globSync(["**/*.ts", "**/*.tsx"], { cwd: sourceDir }).filter((path) => !path.endsWith(".d.ts"))) {
  const artifact = source.replace(/\.tsx?$/, ".js")
  const javascript = new URL(artifact, distDir)
  const map = new URL(`${artifact}.map`, distDir)
  assert.ok(existsSync(javascript) && existsSync(map), `Packaged Den API build is missing dist/${artifact} or its source map. Run ${buildCommand} before this test.`)
  const { sourcesContent } = JSON.parse(readFileSync(map, "utf8"))
  assert.ok(sourcesContent?.[0] === readFileSync(new URL(source, sourceDir), "utf8"),
    `Packaged Den API build is stale for src/${source}. Run ${buildCommand} before this test.`)
}

const privateDetail = "mysql://fixture-user:fixture-password@localhost/private-schema"
const checkpoints = (output: string) => output.split("\n").filter((line) => line.startsWith("checkpoint:")).map((line) => line.slice(11))

function logs(output: string) {
  return output.split("\n").slice(0, -1).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line))
}

function preload(mode: "normal" | "worker_throw" | "worker_stop_hangs" | "worker_stop_signal") {
  // Observe module loading. Wrap the first worker and, in failure cases,
  // fault the second worker so the real stop ledger must clean up the first.
  return `import { registerHooks } from 'node:module';
    const mode = ${JSON.stringify(mode)};
    registerHooks({ load(url, context, next) {
      const name = /\\/dist\\/(auth|app|guarded-startup)\\.js$/.exec(url)?.[1];
      if (name) process.stdout.write('checkpoint:' + name + '-import\\n');
      if (url.endsWith('/dist/slack-assistant/worker.js')) {
        const original = JSON.stringify(url + '?startup-witness');
        return { format: 'module', shortCircuit: true, source: \x60
          export * from \${original};
          import { startSlackAssistantWorker as start } from \${original};
          export function startSlackAssistantWorker() {
            process.stdout.write('checkpoint:worker-start\\\\n');
            const stop = start();
            return () => {
              process.stdout.write('checkpoint:worker-stop\\\\n');
              const result = stop();
              const mode = \${JSON.stringify(mode)};
              // Send a real signal on the next turn, once shutdown has stored its promise.
              if (mode === 'worker_stop_signal') setImmediate(() => process.kill(process.pid, 'SIGTERM'));
              return mode === 'worker_stop_hangs' || mode === 'worker_stop_signal' ? new Promise(() => {}) : result;
            };
          }
        \x60 };
      }
      if (mode !== 'normal' && url.endsWith('/dist/teams-assistant/index.js')) {
        const original = JSON.stringify(url + '?startup-witness');
        return { format: 'module', shortCircuit: true, source: \x60
          export * from \${original};
          export function startTeamsBot() { throw new Error(\${JSON.stringify(${JSON.stringify(privateDetail)})}); }
        \x60 };
      }
      return next(url, context);
    } });`
}

function startApi(t: TestContext, dbEnv: Record<string, string>, mode: Parameters<typeof preload>[0] = "normal") {
  const hook = `data:text/javascript;base64,${Buffer.from(preload(mode)).toString("base64")}`
  const child = spawn("sh", ["scripts/start.sh"], {
    cwd: serviceDir,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      NODE_OPTIONS: `--max-old-space-size=768 --unhandled-rejections=strict --import=${hook}`,
      PORT: "0",
      DEN_BIND_HOST: "127.0.0.1",
      DEN_BASE_URL: "https://den.example.test",
      DEN_DB_ENCRYPTION_KEY: "fixture-only-db-encryption-key-longer-than-32-characters",
      BETTER_AUTH_SECRET: "fixture-only-better-auth-key-longer-than-32-characters",
      ...dbEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const exited = once(child, "close").then(([code, signal]) => ({ code, signal }))
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk })
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk })
  t.after(async () => { child.kill("SIGKILL"); await exited })
  return {
    child, exited,
    stdout: () => stdout,
    output: () => `${stdout}\n${stderr}`,
    async status(path: string) {
      const port = logs(stdout).find(({ message }) => message === "server listening")?.port
      if (!port) return undefined
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3_000) })
      await response.arrayBuffer()
      return response.status
    },
  }
}

type Api = ReturnType<typeof startApi>

async function eventually(api: Api, condition: () => unknown, timeoutMs = 10_000) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline && api.child.exitCode === null) {
    try {
      if (await condition()) return
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error
    }
    await sleep(20)
  }
  assert.fail(`Startup condition not reached:\n${api.output()}`)
}

async function assertExit(api: Api, code: number, reason: string, completedDrain = true) {
  assert.deepEqual(await api.exited, { code, signal: null }, api.output())
  const output = api.output()
  assert.doesNotMatch(output, /fixture-user|fixture-password|private-schema|mysql:\/\/|BEGIN CERTIFICATE|unhandled rejection|\n\s+at \S/i)
  assert.equal(logs(output).filter((line) => line.message === "shutdown: draining" && line.reason === reason).length, 1, output)
  assert.equal(logs(output).filter((line) => line.message === "shutdown: stopped").length, completedDrain ? 1 : 0, output)
}

async function terminal(api: Api, phase: string, reason: string, hint: RegExp) {
  await assertExit(api, 1, "startup_failure")
  const failures = logs(api.stdout()).filter((line) => line.phase === phase && line.reason === reason)
  assert.equal(failures.length, 1, api.output())
  assert.match(failures[0].hint, hint)
  assert.equal(logs(api.stdout()).filter((line) => /cannot start/.test(line.message)).length, 1, api.output())
  return failures[0]
}

async function bind(t: TestContext, server: Server, port = 0) {
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return address.port
}

const field = (value: string) => Buffer.concat([Buffer.from([Buffer.byteLength(value)]), Buffer.from(value)])
const ok = Buffer.from([0, 0, 0, 2, 0, 0, 0])
const eof = Buffer.from([0xfe, 0, 0, 2, 0])

function packet(payload: Buffer, sequence: number) {
  const header = Buffer.alloc(4)
  header.writeUIntLE(payload.length, 0, 3)
  header[3] = sequence
  return Buffer.concat([header, payload])
}

function queryRows(columns: string[], rows: (string | null)[][]) {
  // A protocol-4.1 text result set with VAR_STRING columns.
  const definition = Buffer.from([12, 45, 0, 255, 0, 0, 0, 253, 0, 0, 0, 0, 0])
  return [Buffer.from([columns.length]), ...columns.map((name) => Buffer.concat([
    field("def"), field(""), field(""), field(""), field(name), field(""), definition,
  ])), eof, ...rows.map((row) => Buffer.concat(row.map((value) => value === null ? Buffer.from([0xfb]) : field(value)))), eof]
}

function authRow(sql: string) {
  const columns = [...sql.slice(0, sql.indexOf(" from ")).matchAll(/`([^`]+)`/g)]
    .map((match) => match[1]).filter((column) => column !== "oauthResource")
  return { columns, row: columns.map((name) => name === "id" ? "fixture-resource" : name === "identifier" ? "https://api.den.example.test/mcp/agent" : null) }
}

// Minimal MySQL wire witness: actual mysql2 pool, TLS, Drizzle adapter and
// Better Auth queries in the child. No access to a shared database or schema.
function mysql(t: TestContext, scenario = "normal", secureContext?: ReturnType<typeof createSecureContext>) {
  let connections = 0
  const queries: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    connections++
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
    socket.on("error", () => {})
    const flags = 0x0008820d | (secureContext ? 0x0800 : 0)
    const settings = Buffer.alloc(26)
    settings.writeUInt16LE(flags & 0xffff, 13)
    settings[15] = 45
    settings.writeUInt16LE(2, 16)
    settings.writeUInt16LE(flags >>> 16, 18)
    settings[20] = 21
    // Thread ID, challenge prefix, filler, capability flags, then challenge suffix.
    const hello = Buffer.concat([Buffer.from("\x0a8.4.0\0"), settings, Buffer.alloc(5), Buffer.from("abcdefghijkl\0mysql_native_password\0")])
    socket.write(packet(hello, 0))
    let stream = socket
    let received = Buffer.alloc(0)
    let authenticated = false
    function read(chunk: Buffer) {
      received = Buffer.concat([received, chunk])
      while (received.length >= 4 && received.length >= received.readUIntLE(0, 3) + 4) {
        const end = received.readUIntLE(0, 3) + 4
        const sequence = received[3]
        const payload = received.subarray(4, end)
        received = received.subarray(end)
        const send = (parts: Buffer[]) => stream.write(Buffer.concat(parts.map((part, i) => packet(part, sequence + i + 1))))
        const deny = (code: number) => send([Buffer.concat([Buffer.from([0xff, code & 255, code >>> 8]), Buffer.from(`#HY000${privateDetail}`)])])
        if (!authenticated) {
          authenticated = true
          send([ok])
        } else if (payload[0] === 1) {
          stream.end()
        } else if (payload[0] === 3) {
          const sql = payload.subarray(1).toString()
          queries.push(sql)
          if (sql.includes("FROM den_instance")) {
            if (scenario === "pending_probe") continue
            if (scenario === "access_denied") { deny(1142); continue }
            if (scenario === "unknown_error") { deny(1105); continue }
            send(queryRows(["state"], scenario === "missing_row" ? [] : [["clear"]]))
          } else if (sql.includes("FROM information_schema.COLUMNS")) {
            const names = [...sql.slice(sql.indexOf("column_name IN")).matchAll(/'([^']+)'/g)].map((match) => match[1])
            send(queryRows(["name", "type", "nullable", "charset"], names.map((name) => [name, "varchar(255)", "YES", "utf8mb4"])))
          } else if (sql.includes("`oauthResource`")) {
            if (scenario === "auth_timeout") continue
            if (scenario === "auth_reject") { deny(1105); continue }
            const { columns, row } = authRow(sql)
            send(queryRows(columns, [row]))
          } else if (/^select 1$/i.test(sql)) {
            send(queryRows(["1"], [["1"]]))
          } else if (/^select /i.test(sql)) {
            send(queryRows(["fixture"], [])) // Idle workers have no records to process.
          } else {
            send([ok])
          }
        } else {
          send([ok])
        }
      }
    }
    if (secureContext) {
      // Read only the 32-byte SSLRequest and its packet header. Leave any
      // coalesced ClientHello in the socket buffer for TLSSocket to consume.
      const upgrade = () => {
        const request = socket.read(36)
        if (!request) return
        socket.off("readable", upgrade)
        assert.equal(request.readUIntLE(0, 3), 32)
        assert.equal(request[3], 1)
        stream = new TLSSocket(socket, { isServer: true, secureContext })
        stream.on("error", () => {})
        stream.on("data", read)
      }
      socket.on("readable", upgrade)
    } else {
      socket.on("data", read)
    }
  })
  t.after(() => { for (const socket of sockets) socket.destroy() })
  return { server, queries, connections: () => connections }
}

let certificateDir: string | undefined
function certificates() {
  if (!certificateDir) {
    certificateDir = mkdtempSync(join(tmpdir(), "den-startup-tls-"))
    for (const [name, host] of [["matching", "localhost"], ["wrong", "wrong.example.test"]]) {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-keyout", join(certificateDir, `${name}.key`), "-out", join(certificateDir, `${name}.pem`),
        "-subj", `/CN=${host}`, "-addext", `subjectAltName=DNS:${host}`], { stdio: "ignore" })
    }
  }
  const dir = certificateDir
  return (name: string) => ({ key: readFileSync(join(dir, `${name}.key`)), cert: readFileSync(join(dir, `${name}.pem`)), ca: join(dir, `${name}.pem`) })
}
after(() => { if (certificateDir) rmSync(certificateDir, { recursive: true, force: true }) })

const mysqlEnv = (port: number, ssl = "", ca?: string) => ({
  DATABASE_URL: `mysql://fixture-user:fixture-password@localhost:${port}/private-schema${ssl ? `?sslmode=${ssl}` : ""}`,
  ...(ca ? { NODE_EXTRA_CA_CERTS: ca } : {}),
})

for (const variant of ["untrusted CA", "wrong SAN", "no TLS"] as const) {
  test(`packaged API fails closed on MySQL TLS: ${variant}`, { timeout: 15_000 }, async (t) => {
    const material = variant === "no TLS" ? undefined : certificates()(variant === "wrong SAN" ? "wrong" : "matching")
    const fixture = mysql(t, "normal", material && createSecureContext(material))
    const port = await bind(t, fixture.server)
    const api = startApi(t, mysqlEnv(port, "verify-full", variant === "wrong SAN" ? material?.ca : undefined))
    const failure = await terminal(api, "storage", "tls_verification_failed", variant === "no TLS" ? /supports TLS/ : /certificate chain.*SAN/)
    assert.equal(failure.errorCode, variant === "no TLS" ? "HANDSHAKE_NO_SSL_SUPPORT" : "HANDSHAKE_SSL_ERROR")
    if (variant !== "no TLS") assert.match(failure.hint, /endpoint or proxy completes TLS connections/)
    assert.doesNotMatch(api.output(), /\blocalhost\b|wrong\.example\.test|\bDATABASE_URL\b|subjectaltname|fingerprint256|issuerCertificate|"(?:subject|issuer|valid_from|valid_to|fingerprint)"\s*:/i)
    assert.equal(fixture.connections(), 1)
    assert.deepEqual(fixture.queries, [])
    assert.deepEqual(checkpoints(api.stdout()), [])
  })
}

for (const [scenario, reason, hint] of [
  ["missing_row", "repair_state_unknown", /packaged database migration job/],
  ["access_denied", "access_denied", /SELECT from den_instance/],
  ["unknown_error", "query_failed", /migration job completed/],
] as const) {
  test(`packaged API exits on ${scenario} without starting auth or retrying`, { timeout: 15_000 }, async (t) => {
    const fixture = mysql(t, scenario)
    const api = startApi(t, mysqlEnv(await bind(t, fixture.server)))
    const failure = await terminal(api, "storage", reason, hint)
    if (scenario === "access_denied") assert.equal(failure.errno, 1142)
    if (scenario === "unknown_error") {
      assert.equal(failure.errorCode, "ER_UNKNOWN_ERROR")
      assert.equal(failure.errno, 1105)
    }
    assert.equal(fixture.queries.length, 1)
    assert.match(fixture.queries[0], /FROM den_instance/)
    assert.deepEqual(checkpoints(api.stdout()), [])
  })
}

function assertStorageBeforeAuth(queries: string[]) {
  const control = queries.findIndex((sql) => sql.includes("FROM den_instance"))
  const metadata = queries.findLastIndex((sql) => sql.includes("FROM information_schema.COLUMNS"))
  const firstAuth = queries.findIndex((sql) => sql.includes("`oauthResource`"))
  assert.ok(control !== -1 && control < metadata && metadata < firstAuth, "Expected the storage check to finish before the first OAuth query")
}

for (const scenario of ["auth_reject", "auth_timeout"] as const) {
  test(`packaged API owns ${scenario} after the real storage probe`, { timeout: 30_000 }, async (t) => {
    const fixture = mysql(t, scenario)
    const api = startApi(t, mysqlEnv(await bind(t, fixture.server)))
    if (scenario === "auth_timeout") {
      await eventually(api, () => fixture.queries.some((sql) => sql.includes("`oauthResource`")))
      assert.equal(await api.status("/health"), 200)
      assert.equal(await api.status("/ready"), 503)
      assert.equal(await api.status("/v1/config-objects"), 503)
    }
    await terminal(api, "auth", scenario === "auth_timeout" ? "timeout" : "initialization_failed", /authentication tables/)
    assert.equal(fixture.queries.filter((sql) => sql.includes("FROM den_instance")).length, 1)
    assertStorageBeforeAuth(fixture.queries)
    assert.deepEqual(checkpoints(api.stdout()), ["auth-import"])
  })
}

for (const scenario of ["worker_throw", "worker_stop_hangs"] as const) {
  test(`packaged API handles ${scenario} with one bounded shutdown`, { timeout: 60_000 }, async (t) => {
    const fixture = mysql(t)
    const api = startApi(t, mysqlEnv(await bind(t, fixture.server)), scenario)
    await terminal(api, "workers", "initialization_failed", /service configuration/)
    if (scenario === "worker_stop_hangs") {
      assert.ok(logs(api.stdout()).some(({ message }) => message === "shutdown: background work did not stop before the drain deadline"))
    }
    assert.deepEqual(checkpoints(api.stdout()).filter((line) => line.startsWith("worker-")), ["worker-start", "worker-stop"])
    assert.equal(fixture.queries.filter((sql) => sql.includes("FROM den_instance")).length, 1)
    assert.ok(!logs(api.stdout()).some(({ message }) => message === "database startup check passed"))
  })
}

test("SIGTERM during terminal startup shutdown preserves exit 1 without draining twice", { timeout: 60_000 }, async (t) => {
  const fixture = mysql(t)
  const api = startApi(t, mysqlEnv(await bind(t, fixture.server)), "worker_stop_signal")
  await assertExit(api, 1, "startup_failure", false)
  assert.deepEqual(checkpoints(api.stdout()).filter((line) => line.startsWith("worker-")), ["worker-start", "worker-stop"])
  assert.equal(logs(api.stdout()).filter(({ message, signal }) => message === "shutdown: second signal, exiting now" && signal === "SIGTERM").length, 1)
  assert.equal(logs(api.stdout()).filter(({ phase, reason }) => phase === "workers" && reason === "initialization_failed").length, 1)
})

for (const [mode, cert] of [["verify-full", "matching"], ["verify-ca", "wrong"]] as const) {
  test(`packaged API accepts ${mode} with a trusted ${cert} certificate`, { timeout: 60_000 }, async (t) => {
    const material = certificates()(cert)
    const fixture = mysql(t, "normal", createSecureContext(material))
    const api = startApi(t, mysqlEnv(await bind(t, fixture.server), mode, material.ca))
    await eventually(api, async () => await api.status("/ready") === 200)
    assertStorageBeforeAuth(fixture.queries)
    assert.equal(checkpoints(api.stdout()).filter((line) => line === "worker-start").length, 1)
    api.child.kill("SIGTERM")
    await assertExit(api, 0, "SIGTERM")
  })
}

test("plain MySQL recovers from a transient outage on the same packaged PID", { timeout: 60_000 }, async (t) => {
  const reservation = createServer()
  const port = await bind(t, reservation)
  await new Promise<void>((resolve) => reservation.close(() => resolve()))
  const api = startApi(t, mysqlEnv(port))
  const pid = api.child.pid
  await eventually(api, () => logs(api.stdout()).some(({ reason }) => reason === "transient_db_error"))
  assert.equal(await api.status("/health"), 200)
  assert.equal(await api.status("/ready"), 503)
  assert.equal(await api.status("/v1/config-objects"), 503)
  assert.deepEqual(checkpoints(api.stdout()), [])
  const fixture = mysql(t)
  await bind(t, fixture.server, port)
  await eventually(api, async () => await api.status("/ready") === 200)
  assert.equal(api.child.pid, pid)
  assertStorageBeforeAuth(fixture.queries)
  assert.equal(checkpoints(api.stdout()).filter((line) => line === "worker-start").length, 1)
  api.child.kill("SIGTERM")
  await assertExit(api, 0, "SIGTERM")
})

for (const scenario of ["pending_probe", "auth_timeout"] as const) {
  test(`SIGTERM during ${scenario} drains the packaged API without opening routes`, { timeout: 20_000 }, async (t) => {
    const fixture = mysql(t, scenario)
    const api = startApi(t, mysqlEnv(await bind(t, fixture.server)))
    await eventually(api, () => scenario === "pending_probe" ? fixture.queries.length === 1 : fixture.queries.some((sql) => sql.includes("`oauthResource`")))
    assert.equal(await api.status("/health"), 200)
    assert.equal(await api.status("/ready"), 503)
    api.child.kill("SIGTERM")
    await assertExit(api, 0, "SIGTERM")
    assert.deepEqual(checkpoints(api.stdout()), scenario === "pending_probe" ? [] : ["auth-import"])
    assert.equal(fixture.queries.filter((sql) => sql.includes("FROM den_instance")).length, 1)
    assert.ok(!logs(api.stdout()).some(({ message }) => /cannot start/.test(message)))
  })
}

test("PlanetScale HTTP runs auth without a TCP storage control read", { timeout: 60_000 }, async (t) => {
  const material = certificates()("matching")
  const queries: string[] = []
  const server = createHttpsServer(material, async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { query } = JSON.parse(Buffer.concat(chunks).toString())
    if (typeof query === "string") queries.push(query)
    const auth = typeof query === "string" && query.includes("`oauthResource`") ? authRow(query) : undefined
    const result = auth && {
      fields: auth.columns.map((name) => ({ name, type: "VARCHAR" })),
      rows: [{ lengths: auth.row.map((value) => value?.length ?? -1), values: Buffer.from(auth.row.join("")).toString("base64") }],
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result: result ?? {} }))
  })
  const port = await bind(t, server)
  const api = startApi(t, { DB_MODE: "planetscale", DATABASE_HOST: `localhost:${port}`, DATABASE_USERNAME: "fixture-user", DATABASE_PASSWORD: "fixture-password", NODE_EXTRA_CA_CERTS: material.ca })
  await eventually(api, async () => await api.status("/ready") === 200)
  assert.ok(queries[0]?.includes("`oauthResource`"))
  assert.ok(queries.includes("select 1"))
  assert.ok(!queries.some((sql) => /den_instance|information_schema\.COLUMNS/i.test(sql)))
  assert.equal(checkpoints(api.stdout()).filter((line) => line === "worker-start").length, 1)
  api.child.kill("SIGTERM")
  await assertExit(api, 0, "SIGTERM")
})
