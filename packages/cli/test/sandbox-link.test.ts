import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { harness, type Route } from "./harness.ts"

const GROUP = "sandbox-link"
const PATH = "/v1/org/sandbox-link"
const KEY = "fake_project_key_example"
const VERSION = "abcdef0123456789abcdef0123456789abcdef01"
const SETTINGS = { url: "https://sandbox.example", projectId: "prj_example", template: "sandbox-desktop" }
const SETTINGS_ARGS = ["--url", SETTINGS.url, "--project", SETTINGS.projectId, "--template", SETTINGS.template]
const LINK = { ...SETTINGS, portMode: "gateway", contractCommit: VERSION, hasApiKey: true, updatedAt: "2026-12-01T12:00:00.000Z" }
const DEFAULT_LINK = { ...LINK, portMode: "native", contractCommit: null, hasApiKey: false, updatedAt: null }
const UNSUPPORTED = [
  { use: "cloud_computer", backend: "builtin", reason: "not_supported", missing: ["volumes"] },
  { use: "registered_tool", backend: "builtin", reason: "not_supported", missing: ["cloud_computer"] },
]
const USES = [
  { use: "workbot_computer", backend: "differently", reason: null, missing: [] },
  { use: "agent_computer", backend: "builtin", reason: "feature_off", missing: [] },
  ...UNSUPPORTED,
]
const OWN = { link: LINK, source: "organization", managedBy: "admin", editable: true, uses: USES }
const CONFIG = { ...OWN, managedBy: "config", editable: false }
const DEFAULT = { link: DEFAULT_LINK, source: "deployment", managedBy: null, editable: true, uses: USES }
const PRIVATE_DEFAULT = { ...DEFAULT, link: null }
const NONE = { link: null, source: "none", managedBy: null, editable: true, uses: [
  { use: "workbot_computer", backend: "builtin", reason: "not_configured", missing: [] },
  { use: "agent_computer", backend: "builtin", reason: "not_configured", missing: [] },
  ...UNSUPPORTED,
] }
const PASSED = {
  ok: true, problem: null, reachable: true, keyAccepted: true, projectKey: true, projectMatches: true,
  hasScopes: true, templateFound: true, poolReady: true,
}
const WRITE: Route = (call) => call.method === "PUT" && call.path === PATH
  ? { body: { ...OWN, link: { ...LINK, apiKey: KEY } } }
  : undefined

function setup(options: Parameters<typeof harness>[0] = {}) {
  return harness({ env: { OPENWORK_API_TOKEN: "fake_openwork_session" }, ...options })
}

function assertKeyHidden(cli: ReturnType<typeof setup>) {
  const output = [...cli.out, ...cli.err].join("\n")
  assert.equal(output.includes(KEY), false)
  assert.equal(output.includes(Buffer.from(KEY).toString("base64")), false)
}

const DETAILS = [`Address: ${SETTINGS.url}`, `Project: ${SETTINGS.projectId}`, `Template: ${SETTINGS.template}`]
const OWN_DETAILS = [...DETAILS, "Browser link mode: gateway", `Server version: ${VERSION}`, "Project key saved: yes"]
const OWN_SOURCE = "This is your organization's own sandbox link."
const DEFAULT_SOURCE = "This organization inherits the sandbox link the deployment sets by default for every organization."
const BUILTIN = "on OpenWork's servers"
const DEFAULT_SERVER = "on the deployment's server"
const UNSUPPORTED_LINES = [
  `Cloud computers and OpenWork Web: ${BUILTIN} because it is not available on your own server yet.`,
  `Tools on registered cloud computers: ${BUILTIN} because it is not available on your own server yet.`,
]

for (const { name, view, lines, destinations } of [
  { name: "an admin-managed link", view: OWN, lines: [OWN_SOURCE, "Managed by an admin.", ...OWN_DETAILS], destinations: ["on your server", `${BUILTIN} because it is turned off for this organization`] },
  { name: "a configuration-managed link", view: CONFIG, lines: [OWN_SOURCE, "Managed by your organization's configuration files.", ...OWN_DETAILS], destinations: ["on your server", `${BUILTIN} because it is turned off for this organization`] },
  { name: "a deployment default with details", view: DEFAULT, lines: [DEFAULT_SOURCE, ...DETAILS, "Browser link mode: native", "Server version: not set", "Project key saved: no"], destinations: [DEFAULT_SERVER, `${BUILTIN} because it is turned off for this organization`] },
  { name: "a deployment default without details", view: PRIVATE_DEFAULT, lines: [DEFAULT_SOURCE], destinations: [DEFAULT_SERVER, `${BUILTIN} because it is turned off for this organization`] },
  { name: "no link", view: NONE, lines: ["No sandbox link is set."], destinations: [BUILTIN, BUILTIN] },
]) {
  test(`sandbox-link show explains ${name} and keeps the key out of JSON`, async () => {
    const cli = setup({ interactive: true, routes: (call) => call.method === "GET" && call.path === PATH
      ? { body: { ...view, link: view.link && { ...view.link, apiKey: KEY }, secret: KEY, uses: view.uses.map((use) => ({ ...use, apiKey: KEY })) } }
      : undefined })
    assert.equal(await cli.run(GROUP, "show"), 0)
    assert.deepEqual(cli.out, [[
      ...lines,
      `Workbot computers: ${destinations[0]}.`,
      `Agent, Slack assistant and Automation computers: ${destinations[1]}.`,
      ...UNSUPPORTED_LINES,
    ].join("\n")])
    assert.equal(await cli.run(GROUP, "show", "--json"), 0)
    assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), view)
    assert.equal(cli.sent("GET", PATH)[0]?.headers.get("authorization"), "Bearer fake_openwork_session")
    assertKeyHidden(cli)
  })
}

test("sandbox-link help lists all four verbs and their options", async () => {
  const cli = setup({ interactive: true })
  assert.equal(await cli.run("help", GROUP), 0)
  for (const verb of ["show", "set", "test", "remove"]) assert.match(cli.out[0] ?? "", new RegExp(`openwork sandbox-link ${verb}\\b`))
  for (const flag of ["url", "project", "template", "port-mode", "server-version", "prompt-key", "file", "force", "dry-run", "json"]) {
    assert.match(cli.out[0] ?? "", new RegExp(`--${flag}\\b`))
  }
})

test("sandbox-link set accepts a key from the hidden prompt, a file or stdin", async () => {
  const typed = setup({ interactive: true, hidden: KEY, routes: WRITE })
  assert.equal(await typed.run(GROUP, "set", ...SETTINGS_ARGS, "--port-mode", "gateway", "--server-version", VERSION.toUpperCase(), "--prompt-key"), 0)
  assert.deepEqual(typed.sent("PUT", PATH).map((call) => call.body), [{ ...SETTINGS, portMode: "gateway", contractCommit: VERSION, apiKey: KEY }])
  assert.deepEqual(typed.err, ["Project key (hidden): "])
  assert.deepEqual(typed.out, ["Saved the sandbox link."])
  assertKeyHidden(typed)

  const fromFile = setup({ routes: WRITE })
  const path = join(fromFile.configDir, "sandbox-link.key")
  writeFileSync(path, `${KEY}\n`, { mode: 0o600 })
  const piped = setup({ routes: WRITE, piped: `${KEY}\r\n` })
  for (const { cli, flags } of [{ cli: fromFile, flags: ["--file", path] }, { cli: piped, flags: [] }]) {
    assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, ...flags), 0)
    assert.deepEqual(cli.sent("PUT", PATH).map((call) => call.body), [{ ...SETTINGS, apiKey: KEY }])
    assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), OWN)
    assertKeyHidden(cli)
  }
})

test("sandbox-link set leaves the key out unless one was supplied", async () => {
  const cli = setup({ interactive: true, hidden: KEY, routes: WRITE })
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS), 0)
  assert.deepEqual(cli.sent("PUT", PATH).map((call) => call.body), [SETTINGS])
  assert.deepEqual(cli.err, [])
  assertKeyHidden(cli)
})

test("sandbox-link never reads or prints a key in text or JSON dry runs", async () => {
  const cli = setup({ interactive: true, hidden: KEY, piped: KEY })
  const path = join(cli.configDir, "sandbox-link.key")
  writeFileSync(path, `${KEY}\n`, { mode: 0o600 })
  cli.io.piped = async () => assert.fail("A dry run must not read stdin")
  cli.io.hidden = async () => assert.fail("A dry run must not ask for a key")
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, "--prompt-key", "--dry-run", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), {
    dryRun: true, request: { method: "PUT", path: PATH, body: { ...SETTINGS, apiKey: "[redacted]" } },
  })
  assert.equal(await cli.run(GROUP, "test", ...SETTINGS_ARGS, "--file", path, "--dry-run"), 0)
  assert.equal(cli.out.at(-1), `Would send POST ${PATH}/test ${JSON.stringify({ ...SETTINGS, apiKey: "[redacted]" })}`)
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, "--dry-run"), 0)
  assert.equal(cli.out.at(-1), `Would send PUT ${PATH} ${JSON.stringify(SETTINGS)}`)
  assert.equal(await cli.run(GROUP, "remove", "--dry-run"), 0)
  assert.equal(cli.out.at(-1), `Would send DELETE ${PATH}`)
  assert.deepEqual(cli.calls, [])
  assertKeyHidden(cli)
})

test("sandbox-link set refuses a key on the command line and validates link flags", async () => {
  const cli = setup({ interactive: true, routes: WRITE })
  for (const options of [
    [`--api-key=${KEY}`], [KEY], ["--port-mode", "example"], ["--server-version", "bad"], ["--file", "file.key", "--prompt-key"],
  ]) {
    assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, ...options), 1)
  }
  assert.equal(cli.sent("PUT", PATH).length, 0)
  assertKeyHidden(cli)
})

test("sandbox-link set explains when a key is required or the address is not allowed", async () => {
  const responses = [
    { code: "api_key_required", input: undefined, message: "A project key is required for this address. Supply the project key with --prompt-key, read it from a file with --file <path>, or pipe it in." },
    { code: "address_not_allowed", input: KEY, message: "That address is not allowed. Use an approved HTTPS address without a username, password, or anything after ? or #." },
    { code: "invalid_request", input: KEY, message: "Check the sandbox link settings and try again." },
    { code: "secure_entry_required", input: KEY, message: "Enter the project key in the sandbox link settings in OpenWork, then try again without supplying it here." },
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

test("sandbox-link set scrubs key spellings if echoed in a response or network error", async () => {
  const encoded = Buffer.from(KEY).toString("base64")
  const echo = setup({ piped: KEY, routes: (call) => call.method === "PUT" && call.path === PATH
    ? { body: { ...OWN, link: { ...LINK, template: encoded } } }
    : undefined })
  assert.equal(await echo.run(GROUP, "set", ...SETTINGS_ARGS), 0)
  assert.deepEqual(JSON.parse(echo.out.at(-1) ?? "null"), { ...OWN, link: { ...LINK, template: "[secret]" } })
  assertKeyHidden(echo)

  const failed = setup({ piped: KEY })
  failed.io.fetch = async () => { throw new Error(`${KEY} ${encoded}`) }
  assert.equal(await failed.run(GROUP, "set", ...SETTINGS_ARGS), 1)
  assert.match(failed.err.at(-1) ?? "", /\[secret\] \[secret\]/)
  assertKeyHidden(failed)
})

test("sandbox-link test uses the organization's saved values without a key by default and supports overrides", async () => {
  const cli = setup({ interactive: true, routes: (call) => {
    if (call.method === "GET" && call.path === PATH) return { body: { ...OWN, link: { ...LINK, apiKey: KEY } } }
    if (call.method === "POST" && call.path === `${PATH}/test`) return { body: { ...PASSED, apiKey: KEY } }
    return undefined
  } })
  assert.equal(await cli.run(GROUP, "test"), 0)
  const message = "The sandbox link works."
  assert.deepEqual(cli.out, [message])
  assert.deepEqual(cli.sent("POST", `${PATH}/test`)[0]?.body, { ...SETTINGS, portMode: "gateway", contractCommit: VERSION })
  assert.equal(await cli.run(GROUP, "test", "--template", "other-template", "--port-mode", "native", "--json"), 0)
  assert.deepEqual(cli.sent("POST", `${PATH}/test`)[1]?.body, { ...SETTINGS, template: "other-template", portMode: "native", contractCommit: VERSION })
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), { ...PASSED, message })
  assert.equal(cli.sent("PUT", PATH).length, 0)
  assertKeyHidden(cli)
})

test("sandbox-link test can test a link managed by configuration files", async () => {
  const cli = setup({ routes: (call) => {
    if (call.method === "GET" && call.path === PATH) return { body: { ...CONFIG, link: { ...LINK, contractCommit: null } } }
    if (call.method === "POST" && call.path === `${PATH}/test`) return { body: PASSED }
    return undefined
  } })
  assert.equal(await cli.run(GROUP, "test"), 0)
  assert.deepEqual(cli.sent("POST", `${PATH}/test`)[0]?.body, { ...SETTINGS, portMode: "gateway", contractCommit: null })
  assertKeyHidden(cli)
})

for (const [problem, message] of [
  ["address_not_allowed", "That address is not allowed. Use an approved HTTPS address without a username, password, or anything after ? or #."],
  ["unreachable", "OpenWork could not reach your server. Check the address and try again."],
  ["key_rejected", "The server rejected the key. Check that it is still active or supply a new project key."],
  ["operator_key", "That key is for a server operator. Use a key created for the project instead."],
  ["wrong_project", "The key belongs to a different project. Check the project you entered or supply a key for it."],
  ["missing_scopes", "The key is missing permissions. Use a project key that can read, change, and run commands on computers."],
  ["template_not_found", "The server could not find that template. Check the template name and make sure it is available in the project."],
  ["no_ready_pool", "No computers are ready for that template. Ask the server admin to make a compatible group of computers available."],
]) {
  test(`sandbox-link test explains ${problem} and fails`, async () => {
    const cli = setup({ interactive: true, piped: KEY, routes: (call) => call.method === "POST" && call.path === `${PATH}/test`
      ? { body: { ...PASSED, ok: false, poolReady: false, problem, apiKey: KEY } }
      : undefined })
    assert.equal(await cli.run(GROUP, "test", ...SETTINGS_ARGS), 1)
    assert.deepEqual(cli.out, [message])
    assert.deepEqual(cli.calls.map(({ method, path, body }) => ({ method, path, body })), [
      { method: "POST", path: `${PATH}/test`, body: { ...SETTINGS, apiKey: KEY } },
    ])
    assertKeyHidden(cli)
  })
}

for (const view of [NONE, DEFAULT, PRIVATE_DEFAULT]) {
  test(`sandbox-link test explains when there is no own link (${view.source}, details: ${view.link !== null})`, async () => {
    const cli = setup({ interactive: true, routes: (call) => call.method === "GET" && call.path === PATH ? { body: view } : undefined })
    assert.equal(await cli.run(GROUP, "test"), 1)
    assert.deepEqual(cli.err, ["Error: This organization does not have its own sandbox link. Pass --url, --project, and --template to test a new link without saving it."])
    assert.equal(cli.sent("POST", `${PATH}/test`).length, 0)
  })
}

test("sandbox-link test reports the test limit with the retry wait", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "POST" && call.path === `${PATH}/test`
    ? { status: 429, body: { error: "rate_limited", retryAfterSeconds: 42 } }
    : undefined })
  assert.equal(await cli.run(GROUP, "test", ...SETTINGS_ARGS), 1)
  assert.deepEqual(cli.err, ["Error: Your organization has run too many sandbox link tests. Wait 42 seconds, then try again."])
})

test("sandbox-link remove sends nothing until confirmed and accepts --force", async () => {
  const routes: Route = (call) => call.method === "DELETE" && call.path === PATH
    ? { body: { ...NONE, apiKey: KEY } }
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
  assert.deepEqual(prompts, Array(2).fill("Remove this organization's sandbox link and its saved key?"))
  assert.deepEqual(cli.out, ["Removed the sandbox link. New sandboxes now run on OpenWork's servers."])
  assert.equal(cli.sent("DELETE", PATH).length, 1)
  assertKeyHidden(cli)

  const script = setup({ routes })
  script.io.confirm = async () => assert.fail("--force must not ask for confirmation")
  assert.equal(await script.run(GROUP, "remove"), 1)
  assert.equal(script.sent("DELETE", PATH).length, 0)
  assert.equal(await script.run(GROUP, "remove", "--force"), 0)
  assert.deepEqual(JSON.parse(script.out.at(-1) ?? "null"), NONE)
  assert.equal(script.sent("DELETE", PATH).length, 1)
  assertKeyHidden(script)
})

test("sandbox-link remove reports the deployment fallback even when details are withheld", async () => {
  const cli = setup({ interactive: true, routes: (call) => call.method === "DELETE" && call.path === PATH
    ? { body: PRIVATE_DEFAULT }
    : undefined })
  assert.equal(await cli.run(GROUP, "remove", "--force"), 0)
  assert.deepEqual(cli.out, ["Removed the sandbox link. New sandboxes now run on the deployment's server where supported and turned on."])
  assert.equal(await cli.run(GROUP, "remove", "--force", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null"), PRIVATE_DEFAULT)
  assertKeyHidden(cli)
})

test("sandbox-link set and remove explain when configuration files manage the link", async () => {
  const cli = setup({ interactive: true, piped: KEY, routes: (call) => call.path === PATH && (call.method === "PUT" || call.method === "DELETE")
    ? { status: 409, body: { error: "managed_by_config", message: KEY } }
    : undefined })
  const message = "Your organization's configuration files manage the sandbox link. Change it there with `openwork config`."
  assert.equal(await cli.run(GROUP, "set", ...SETTINGS_ARGS, "--json"), 1)
  assert.deepEqual(JSON.parse(cli.err.at(-1) ?? "null"), { error: "managed_by_config", message })
  assert.equal(await cli.run(GROUP, "remove", "--force"), 1)
  assert.equal(cli.err.at(-1), `Error: ${message}`)
  assertKeyHidden(cli)
})

test("sandbox-link gives plain messages for feature, permission, and sign-in failures", async () => {
  const disabled = setup({ interactive: true, routes: (call) => call.path === PATH
    ? { status: 404, body: { error: "feature_disabled", feature: "sandboxLink" } }
    : undefined })
  assert.equal(await disabled.run(GROUP, "show"), 1)
  assert.deepEqual(disabled.err, ["Error: The sandbox link is not turned on for this organization."])

  const denied = setup({ interactive: true, routes: (call) => call.path === PATH || call.path === `${PATH}/test`
    ? { status: 403, body: { error: "forbidden", permission: call.method === "GET" ? "computers.view" : "organization.update" } }
    : undefined })
  assert.equal(await denied.run(GROUP, "show"), 1)
  assert.equal(denied.err.at(-1), "Error: You do not have permission to view the sandbox link. Ask an admin for View team computers.")
  for (const [verb, args] of [["set", SETTINGS_ARGS], ["test", SETTINGS_ARGS], ["remove", ["--force"]]] as const) {
    assert.equal(await denied.run(GROUP, verb, ...args), 1)
    assert.equal(denied.err.at(-1), "Error: You do not have permission to manage the sandbox link. Ask an admin for Edit organization settings.")
  }

  const apiKey = setup({ interactive: true, env: { OPENWORK_API_KEY: "fake_openwork_api_key" } })
  apiKey.io.hidden = async () => assert.fail("Do not prompt for a key when using an OpenWork API key")
  assert.equal(await apiKey.run(GROUP, "set", ...SETTINGS_ARGS, "--prompt-key", "--org", "example"), 1)
  assert.deepEqual(apiKey.err, ["Error: The sandbox link requires your own sign-in. Unset OPENWORK_API_KEY and run `openwork auth login`."])
  assert.deepEqual(apiKey.calls, [])
})

test("sandbox-link retries a change with a recent sign-in without asking for the project key again", async () => {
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
