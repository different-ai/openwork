import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { handleMessage } from "../../../../../examples/modules/remote-worker/server.mjs"
import { field, startFakeHttpServer, summary, text, type bootDen } from "./harness.js"

type Caller = ReturnType<Awaited<ReturnType<typeof bootDen>>["as"]>

export async function moduleWorker(t: TestContext, admin: Caller, model: string) {
  let steps = 0
  const service = await startFakeHttpServer((request, raw, response) => {
    if (request.method !== "POST") { response.writeHead(405).end(); return }
    const message = JSON.parse(raw)
    if (message.method === "tools/call") {
      assert.ok(!raw.includes("ow_gw_") && !raw.includes("fixture-openai-private-key"))
      steps++
    }
    const result = handleMessage(message, model)
    if (!result) { response.writeHead(202).end(); return }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result))
  })
  t.after(service.close)
  const connection = await admin("POST", "/v1/mcp-connections", {
    name: "Test module worker", url: `${service.url}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true },
  })
  assert.equal(connection.status, 200, summary(connection))
  return { connectionId: text(field(connection.body, "id"), "connection"), steps: () => steps }
}
