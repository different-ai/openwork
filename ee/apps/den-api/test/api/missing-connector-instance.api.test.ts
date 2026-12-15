import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())

const owner = await den.signUp("Config Objects Owner")
const { orgId } = await den.createOrg(owner, "Config Objects Test Org")

for (const [filter, kind, error, message] of [
  ["connectorInstanceId", "connectorInstance", "connector_instance_not_found", "Connector instance not found."],
  ["pluginId", "plugin", "plugin_not_found", "Plugin not found."],
] as const) {
  test(`listing config objects with a nonexistent ${filter} returns its 404`, async () => {
    const query = new URLSearchParams({ [filter]: createDenTypeId(kind) })
    const reply = await den.request(owner.token, "GET", `/v1/config-objects?${query}`, { orgId })

    assert.equal(reply.status, 404, summary(reply))
    assert.deepEqual(reply.body, { error, message })
  })
}
