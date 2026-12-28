import assert from "node:assert/strict"
import test from "node:test"
import { harness } from "./harness.ts"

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
