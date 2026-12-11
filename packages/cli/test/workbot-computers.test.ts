import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { harness, type Route } from "./harness.ts"

const GROUP = "workbot-computers"
const PATH = "/v1/org/workbot-settings/differently"
const KEY = "fake_project_key_example"
const VERSION = "abcdef0123456789abcdef0123456789abcdef01"
const SETTINGS = { url: "https://differently.example", projectId: "prj_example", template: "workbot-desktop" }
const SETTINGS_ARGS = ["--url", SETTINGS.url, "--project", SETTINGS.projectId, "--template", SETTINGS.template]
const CONNECTION = { ...SETTINGS, portMode: "gateway", contractCommit: VERSION, hasApiKey: true, updatedAt: "2026-12-01T12:00:00.000Z" }
const PASSED = {
  ok: true, problem: null, reachable: true, keyAccepted: true, projectKey: true, projectMatches: true,
  hasScopes: true, templateFound: true, poolReady: true,
}
const WRITE: Route = (call) => call.method === "PUT" && call.path === PATH
  ? { body: { connection: { ...CONNECTION, apiKey: KEY } } }
  : undefined

function setup(options: Parameters<typeof harness>[0] = {}) {
  return harness({ env: { OPENWORK_API_TOKEN: "fake_openwork_session" }, ...options })
}

function assertKeyHidden(cli: ReturnType<typeof setup>) {
  const output = [...cli.out, ...cli.err].join("\n")
  assert.equal(output.includes(KEY), false)
  assert.equal(output.includes(Buffer.from(KEY).toString("base64")), false)
}

test("workbot-computers show lets a person see the saved settings and strips extra fields in JSON", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "GET" && call.path === PATH
    ? { body: { connection: { ...CONNECTION, apiKey: KEY }, secret: KEY } }
    : undefined })
  assert.equal(await cli.run(GROUP, "show"), 0)
  assert.deepEqual(cli.out, [[
    `Address: ${SETTINGS.url}`, `Project: ${SETTINGS.projectId}`, `Template: ${SETTINGS.template}`,
    "Browser link mode: gateway", `Server version: ${VERSION}`, "Project key saved: yes",
  ].join("\n")])
  assert.equal(await cli.run(GROUP, "show", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), { connection: CONNECTION })
  assert.equal(cli.sent("GET", PATH)[0]?.headers.get("authorization"), "Bearer fake_openwork_session")
  assertKeyHidden(cli)
})

test("workbot-computers show explains when nothing is saved", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "GET" && call.path === PATH
    ? { body: { connection: null } }
    : undefined })
  assert.equal(await cli.run(GROUP, "show"), 0)
  assert.deepEqual(cli.out, ["No Workbot computers connection is saved."])
  assert.equal(await cli.run(GROUP, "show", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), { connection: null })
})

test("workbot-computers set accepts a key from the hidden prompt, a file or stdin", async () => {
  const typed = setup({ interactive: true, hidden: KEY, routes: WRITE })
  assert.equal(await typed.run(GROUP, "set", ...SETTINGS_ARGS, "--port-mode", "gateway", "--server-version", VERSION.toUpperCase(), "--prompt-key"), 0)
  assert.deepEqual(typed.sent("PUT", PATH).map((call) => call.body), [{ ...SETTINGS, portMode: "gateway", contractCommit: VERSION, apiKey: KEY }])
  assert.deepEqual(typed.err, ["Project key (hidden): "])
  assert.deepEqual(typed.out, ["Saved the Workbot computers connection."])
  assertKeyHidden(typed)

  const fromFile = setup({ routes: WRITE })
  const path = join(fromFile.configDir, "workbot.key")
  writeFileSync(path, `${KEY}\n`, { mode: 0o600 })
  const piped = setup({ routes: WRITE, piped: `${KEY}\r\n` })
  for (const { cli, flags } of [{ cli: fromFile, flags: ["--file", path] }, { cli: piped, flags: [] }]) {
    assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, ...flags), 0)
    assert.deepEqual(cli.sent("PUT", PATH).map((call) => call.body), [{ ...SETTINGS, apiKey: KEY }])
    assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), { connection: CONNECTION })
    assertKeyHidden(cli)
  }
})

test("workbot-computers set leaves the key out unless one was supplied and never reads a key for dry runs", async () => {
  const cli = setup({ interactive: true, hidden: KEY, routes: WRITE })
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS), 0)
  assert.deepEqual(cli.sent("PUT", PATH).map((call) => call.body), [SETTINGS])
  assert.deepEqual(cli.err, [])
  cli.io.piped = async () => assert.fail("A dry run must not read stdin")
  cli.io.hidden = async () => assert.fail("A dry run must not ask for a key")
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, "--prompt-key", "--dry-run", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), {
    dryRun: true, request: { method: "PUT", path: PATH, body: { ...SETTINGS, apiKey: "[redacted]" } },
  })
  assert.equal(cli.sent("PUT", PATH).length, 1)
  assertKeyHidden(cli)
})

test("workbot-computers set refuses a key on the command line and validates connection flags", async () => {
  const cli = setup({ interactive: true, routes: WRITE })
  for (const options of [
    [`--api-key=${KEY}`], [KEY], ["--port-mode", "example"], ["--server-version", "bad"], ["--file", "file.key", "--prompt-key"],
  ]) {
    assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, ...options), 1)
  }
  assert.equal(cli.sent("PUT", PATH).length, 0)
  assertKeyHidden(cli)
})

test("workbot-computers set explains when a key is required or the address is not allowed", async () => {
  const responses = [
    { code: "api_key_required", input: undefined, message: "A project key is required for this address. Supply the project key with --prompt-key, read it from a file with --file <path>, or pipe it in." },
    { code: "address_not_allowed", input: KEY, message: "That address is not allowed. Use an approved HTTPS address without a username, password, or anything after ? or #." },
  ]
  for (const { code, input, message } of responses) {
    const cli = setup({ piped: input, routes: (call) => call.method === "PUT" && call.path === PATH
      ? { status: 400, body: { error: code, message: KEY, details: { apiKey: KEY } } }
      : undefined })
    assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS), 1)
    assert.deepEqual(JSON.parse(cli.err.at(-1) ?? "null"), { error: code, message })
    assert.deepEqual(cli.sent("PUT", PATH)[0]?.body, input === undefined ? SETTINGS : { ...SETTINGS, apiKey: KEY })
    assertKeyHidden(cli)
  }
})

test("workbot-computers set scrubs key spellings if echoed in a response or network error", async () => {
  const encoded = Buffer.from(KEY).toString("base64")
  const echo = setup({ piped: KEY, routes: (call) => call.method === "PUT" && call.path === PATH
    ? { body: { connection: { ...CONNECTION, template: encoded } } }
    : undefined })
  assert.equal(await echo.run(GROUP, "set", ...SETTINGS_ARGS), 0)
  assert.deepEqual(JSON.parse(echo.out.at(-1) ?? "null"), { connection: { ...CONNECTION, template: "[secret]" } })
  assertKeyHidden(echo)

  const failed = setup({ piped: KEY })
  failed.io.fetch = async () => { throw new Error(`${KEY} ${encoded}`) }
  assert.equal(await failed.run(GROUP, "set", ...SETTINGS_ARGS), 1)
  assert.match(failed.err.at(-1) ?? "", /\[secret\] \[secret\]/)
  assertKeyHidden(failed)
})

test("workbot-computers test uses the saved values without a key by default and supports overrides", async () => {
  const cli = setup({ interactive: true, routes: (call) => {
    if (call.method === "GET" && call.path === PATH) return { body: { connection: { ...CONNECTION, apiKey: KEY } } }
    if (call.method === "POST" && call.path === `${PATH}/test`) return { body: { ...PASSED, apiKey: KEY } }
    return undefined
  } })
  assert.equal(await cli.run(GROUP, "test"), 0)
  const message = "The Workbot computers connection works."
  assert.deepEqual(cli.out, [message])
  assert.deepEqual(cli.sent("POST", `${PATH}/test`)[0]?.body, { ...SETTINGS, portMode: "gateway", contractCommit: VERSION })
  assert.equal(await cli.run(GROUP, "test", "--template", "other-template", "--port-mode", "native", "--json"), 0)
  assert.deepEqual(cli.sent("POST", `${PATH}/test`)[1]?.body, { ...SETTINGS, template: "other-template", portMode: "native", contractCommit: VERSION })
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), { ...PASSED, message })
  assert.equal(cli.sent("PUT", PATH).length, 0)
  assertKeyHidden(cli)
})

for (const [problem, message] of [
  ["address_not_allowed", "That address is not allowed. Use an approved HTTPS address without a username, password, or anything after ? or #."],
  ["unreachable", "Workbot could not reach the server. Check the address and make sure OpenWork can reach it."],
  ["key_rejected", "The server rejected the key. Check that it is still active or supply a new project key."],
  ["operator_key", "That key is for a server operator. Use a key created for the project instead."],
  ["wrong_project", "The key belongs to a different project. Check the project you entered or supply a key for it."],
  ["missing_scopes", "The key is missing permissions. Use a project key that can read, change, and run commands on computers."],
  ["template_not_found", "The server could not find that template. Check the template name and make sure it is available in the project."],
  ["no_ready_pool", "No computers are ready for that template. Ask the server admin to make a compatible group of computers available."],
]) {
  test(`workbot-computers test explains ${problem} and fails`, async () => {
    const cli = setup({ interactive: true, piped: KEY, routes: (call) => call.method === "POST" && call.path === `${PATH}/test`
      ? { body: { ...PASSED, ok: false, poolReady: false, problem } }
      : undefined })
    assert.equal(await cli.run(GROUP, "test", ...SETTINGS_ARGS), 1)
    assert.deepEqual(cli.out, [message])
    assert.deepEqual(cli.calls.map(({ method, path, body }) => ({ method, path, body })), [
      { method: "POST", path: `${PATH}/test`, body: { ...SETTINGS, apiKey: KEY } },
    ])
    assertKeyHidden(cli)
  })
}

test("workbot-computers test explains why it cannot start when no settings are saved", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "GET" && call.path === PATH
    ? { body: { connection: null } }
    : undefined })
  assert.equal(await cli.run(GROUP, "test"), 1)
  assert.deepEqual(cli.err, ["Error: No Workbot computers connection is saved. Pass --url, --project, and --template to test without saving."])
  assert.equal(cli.sent("POST", `${PATH}/test`).length, 0)
})

test("workbot-computers test reports the test limit with the retry wait", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "POST" && call.path === `${PATH}/test`
    ? { status: 429, body: { error: "rate_limited", retryAfterSeconds: 42 } }
    : undefined })
  assert.equal(await cli.run(GROUP, "test", ...SETTINGS_ARGS), 1)
  assert.deepEqual(cli.err, ["Error: Your organization has run too many connection tests. Wait 42 seconds, then try again."])
})

test("workbot-computers remove sends nothing until confirmed and accepts --force", async () => {
  const routes: Route = (call) => call.method === "DELETE" && call.path === PATH
    ? { body: { connection: null } }
    : undefined
  const cli = setup({ interactive: true, routes })
  const prompts: string[] = []
  cli.io.confirm = async (prompt) => {
    assert.equal(cli.sent("DELETE", PATH).length, 0)
    prompts.push(prompt)
    return prompts.length > 1
  }
  assert.equal(await cli.run(GROUP, "remove"), 1)
  assert.deepEqual(cli.err, ["Error: Aborted."])
  assert.equal(cli.sent("DELETE", PATH).length, 0)
  assert.equal(await cli.run(GROUP, "remove"), 0)
  assert.deepEqual(prompts, Array(2).fill("Remove the Workbot computers connection and its saved key?"))
  assert.deepEqual(cli.out, ["Removed the Workbot computers connection."])
  assert.equal(cli.sent("DELETE", PATH).length, 1)

  const script = setup({ routes })
  script.io.confirm = async () => assert.fail("--force must not ask for confirmation")
  assert.equal(await script.run(GROUP, "remove"), 1)
  assert.equal(script.sent("DELETE", PATH).length, 0)
  assert.equal(await script.run(GROUP, "remove", "--force"), 0)
  assert.deepEqual(JSON.parse(script.out.at(-1) ?? "null"), { connection: null })
  assert.equal(script.sent("DELETE", PATH).length, 1)
})

test("workbot-computers gives plain messages for feature, permission, and sign-in failures", async () => {
  const denied = setup({ interactive: true, routes: (call) => {
    if (call.path !== PATH) return undefined
    return call.method === "GET"
      ? { status: 404, body: { error: "feature_disabled", feature: "workbotDifferently" } }
      : { status: 403, body: { error: "forbidden", permission: "inference.manage" } }
  } })
  assert.equal(await denied.run(GROUP, "show"), 1)
  assert.deepEqual(denied.err, ["Error: Workbot computers are not turned on for this organization."])
  assert.equal(await denied.run(GROUP, "set", ...SETTINGS_ARGS), 1)
  assert.equal(denied.err.at(-1), "Error: You do not have permission to manage the Workbot computers connection. Ask an admin for Manage OpenWork Models.")

  const apiKey = setup({ interactive: true, env: { OPENWORK_API_KEY: "fake_openwork_api_key" } })
  apiKey.io.hidden = async () => assert.fail("Do not prompt for a key when using an OpenWork API key")
  assert.equal(await apiKey.run(GROUP, "set", ...SETTINGS_ARGS, "--prompt-key"), 1)
  assert.deepEqual(apiKey.err, ["Error: Workbot computers require your own sign-in. Unset OPENWORK_API_KEY and run `openwork auth login`."])
  assert.deepEqual(apiKey.calls, [])
})

test("workbot-computers retries a change with a recent sign-in without asking for the project key again", async () => {
  let attempts = 0
  const cli = harness({ interactive: true, hidden: KEY, routes: (call) => {
    if (call.method !== "PUT" || call.path !== PATH) return undefined
    if (++attempts === 1) return { status: 403, body: { error: "forbidden", reason: "fresh_auth_required" } }
    return WRITE(call)
  } })
  assert.equal(await cli.run("auth", "login"), 0)
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, "--prompt-key"), 0)
  assert.deepEqual(cli.sent("PUT", PATH).map((call) => [call.headers.get("authorization"), call.body]), [
    ["Bearer session-1", { ...SETTINGS, apiKey: KEY }],
    ["Bearer session-2", { ...SETTINGS, apiKey: KEY }],
  ])
  assert.equal(cli.err.filter((line) => line === "Project key (hidden): ").length, 1)
  assertKeyHidden(cli)
})
