import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())

test("a self-hosted deployment cannot send public download link emails", async () => {
  const refused = await den.request(null, "POST", "/v1/download-link", { body: { email: `reader+${den.stamp}@example.test` } })
  assert.equal(refused.status, 404, summary(refused))
  assert.deepEqual(refused.body, { error: "not_found" })

  const listed = await den.request(null, "GET", "/v1/dev/emails?template=downloadLink")
  assert.equal(listed.status, 200, summary(listed))
  assert.deepEqual(field(listed.body, "emails"), [])
})
