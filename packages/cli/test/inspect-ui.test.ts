import assert from "node:assert/strict"
import test from "node:test"
import { harness } from "./harness.ts"

const env = { OPENWORK_SERVER_URL: "http://127.0.0.1:8808", OPENWORK_SERVER_TOKEN: "local-window" }
const target = { surfaceId: "91c6ef0f-a419-4197-a91a-ff40d837b36b", epoch: "247c7dfa-89f9-45b2-84ef-547c4c266ead" }
const selected = ["--surface", target.surfaceId, "--epoch", target.epoch]
const request = "/experimental/ui-control/request"
const preview = ["preview", "ui", "--revision", "inspected-revision", "--edit"]

test("inspect ui reads the public composition only from a connected local window", async () => {
  const tree = { id: "app", children: [] }
  const token = "local-window-fixture"
  const cli = harness({
    env: { OPENWORK_SERVER_URL: "http://127.0.0.1:8808", OPENWORK_SERVER_TOKEN: token },
    routes: call => {
      assert.equal(call.headers.get("authorization"), "Bearer " + token)
      assert.equal(call.path, "/experimental/ui-control/request")
      assert.deepEqual(call.body, { kind: "query", input: { id: "modules.ui.inspect" } })
      return { body: { ok: true, result: { revision: "one", tree } } }
    },
  })
  assert.equal(await cli.run("inspect", "ui", "--json"), 0)
  const [output] = cli.out
  assert.ok(output)
  assert.deepEqual(JSON.parse(output), { revision: "one", tree })
  assert.equal(cli.calls.length, 1)
  assert.doesNotMatch(output, /local-window-fixture/)
  for (const url of ["https://other.example", "http://127.0.0.1:8808/other", "https://person@127.0.0.1"]) {
    const remote = harness({ env: { OPENWORK_SERVER_URL: url, OPENWORK_SERVER_TOKEN: token } })
    assert.equal(await remote.run("inspect", "ui"), 1)
    assert.equal(remote.calls.length, 0)
  }
})

test("inspect surfaces lists only the public selector and workspace, with the local bearer", async () => {
  const first = { ...target, workspaceId: "office" }
  const second = { surfaceId: target.epoch, epoch: target.surfaceId, workspaceId: "office" }
  const cli = harness({ env, routes: () => ({ body: { surfaces: [{ ...first, lease: "private" }, second] } }) })
  assert.equal(await cli.run("inspect", "surfaces", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out[0] ?? ""), { surfaces: [first, second] })
  assert.equal(cli.calls.length, 1)
  const [call] = cli.sent("GET", "/experimental/ui-control/surfaces")
  assert.equal(call?.headers.get("authorization"), "Bearer local-window")
  assert.equal(call?.body, undefined)
  for (const surfaces of [[first, first], [{ ...first, epoch: "" }], [{ ...first, workspaceId: "a\nb" }], null]) {
    const invalid = harness({ env, routes: () => ({ body: { surfaces } }) })
    assert.equal(await invalid.run("inspect", "surfaces"), 1)
    assert.deepEqual(invalid.out, [])
  }
})

test("inspect ui asks the selected window for the specified branch, including slash-delimited item IDs", async () => {
  for (const path of ["settings.providers.row.usage", "settings.providers.row.usage/team/quota/after/remaining"]) {
    const result = { revision: "inspected-revision", tree: { id: "app", children: [{ id: path }] }, items: [], choices: [] }
    const cli = harness({ env, routes: () => ({ body: { ok: true, id: "modules.ui.inspect", result } }) })
    assert.equal(await cli.run("inspect", "ui", "--path", path, ...selected, "--json"), 0)
    assert.deepEqual(cli.sent("POST", request).map(call => call.body), [
      { kind: "query", input: { id: "modules.ui.inspect", args: { path } }, target },
    ])
    assert.deepEqual(JSON.parse(cli.out[0] ?? ""), result)
  }
})

test("malformed, incomplete, repeated or misplaced selectors and paths fail before any request", async () => {
  const cli = harness({ env })
  for (const args of [
    ["--surface", target.surfaceId], ["--epoch", target.epoch], ["--surface", "office", "--epoch", target.epoch],
    ["--surface", target.surfaceId, "--epoch", ""], [...selected, "--surface", target.surfaceId],
    ["--path", " "], ["--path", "x".repeat(257)], ["--path", "one", "--path", "two"],
  ]) assert.equal(await cli.run("inspect", "ui", ...args), 1)
  assert.equal(await cli.run("inspect", "surfaces", ...selected), 1)
  assert.equal(await cli.run("modules", "list", ...selected), 1)
  assert.equal(await cli.run(...preview, '{"restore":true}', "--surface", target.surfaceId), 1)
  assert.deepEqual(cli.calls, [])
})

test("preview ui sends exactly one edit against the inspected revision and returns a pending review", async () => {
  for (const edit of [
    { item: "sidebar.top/daybook/main/start", enabled: false },
    { feature: "controls/waveform", enabled: true },
    { target: "composer.button.voice.icon", owner: "openwork" },
    { target: "composer.button.voice.icon", owner: null },
    { restore: true },
  ]) {
    const result = { status: "awaiting_review", changes: [], choices: [] }
    const cli = harness({ env, routes: () => ({ body: { ok: true, id: "modules.ui.preview", result } }) })
    assert.equal(await cli.run(...preview, JSON.stringify(edit), ...selected, "--json"), 0)
    assert.equal(cli.calls.length, 1)
    assert.deepEqual(cli.sent("POST", request)[0]?.body, {
      kind: "command", input: { id: "modules.ui.preview", args: { revision: "inspected-revision", edit } }, target,
    })
    assert.deepEqual(JSON.parse(cli.out[0] ?? ""), result)
  }
})

test("preview ui requires one strict edit and revision, with only an offline dry run", async () => {
  const cli = harness()
  const change = '{"restore":true}'
  for (const edit of [
    "invalid", "[]", "null", "{}", '{"restore":false}', '{"feature":"a","enabled":"true"}',
    '{"item":"b","enabled":true,"feature":"c"}', '{"target":"x"}', '{"target":"","owner":null}',
    '{"restore":true,"apply":true}', '{"provider":"voice"}', '{"manifest":{}}',
  ]) assert.equal(await cli.run(...preview, edit, "--dry-run"), 1, edit)
  assert.equal(await cli.run("preview", "ui", "--edit", change), 1)
  assert.equal(await cli.run(...preview, change, "--revision", "newer"), 1)
  assert.equal(await cli.run(...preview, change, "--force"), 1)
  assert.equal(await cli.run(...preview, change, "--dry-run"), 0)
  assert.deepEqual(JSON.parse(cli.out[0] ?? "").request.body, {
    kind: "command", input: { id: "modules.ui.preview", args: { revision: "inspected-revision", edit: { restore: true } } },
  })
  assert.deepEqual(cli.calls, [])
})

test("an ambiguous or expired surface, stale edit or lost reply never retries or switches windows", async () => {
  for (const code of ["ui_surface_ambiguous", "ui_surface_unavailable"]) {
    for (const command of [["inspect", "ui"], [...preview, '{"restore":true}']]) {
      const cli = harness({ env, routes: () => ({ body: { ok: false, code, error: "private" } }) })
      assert.equal(await cli.run(...command, ...(code === "ui_surface_ambiguous" ? [] : selected)), 1)
      assert.equal(JSON.parse(cli.err[0] ?? "").error, code)
      assert.doesNotMatch(cli.err[0] ?? "", /private/)
      assert.deepEqual(cli.out, [])
      assert.equal(cli.calls.length, 1)
    }
  }
  for (const body of [
    { ok: false, code: "failed", error: "stale revision" }, null,
    { ok: true, result: { status: "applied" } },
    { ok: true, id: "modules.preview", result: { status: "awaiting_review" } },
  ]) {
    const cli = harness({ env, routes: () => ({ body }) })
    assert.equal(await cli.run(...preview, '{"restore":true}', ...selected), 1)
    assert.equal(JSON.parse(cli.err[0] ?? "").error, "preview_unconfirmed")
    assert.deepEqual(cli.out, [])
    assert.equal(cli.calls.length, 1)
  }
})

test("surface discovery and UI previews stay on loopback and never use a Cloud session", async () => {
  const cli = harness({ env: { ...env, OPENWORK_SERVER_URL: "https://remote.example", OPENWORK_API_TOKEN: "cloud" } })
  assert.equal(await cli.run("inspect", "surfaces"), 1)
  assert.equal(await cli.run(...preview, '{"restore":true}', ...selected), 1)
  assert.deepEqual(cli.calls, [])
})
