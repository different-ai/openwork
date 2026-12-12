import assert from "node:assert/strict"
import { after, test } from "node:test"
import { SLACK_UPLOAD_FEATURE, SLACK_UPLOAD_ROUTE } from "../../src/slack-uploads/contract.js"
import { bootDen, field, list, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())
const { owner, orgId } = await den.createOrg(await den.signUp("Slack owner"), "Slack workspace")
const token = await den.mintMcpToken(owner, orgId)

async function setFeature(key: string, enabled: boolean) {
  const response = await den.setFeature(orgId, key, enabled)
  assert.equal(response.status, 200, summary(response))
}

const postUpload = () => den.request(token, "POST", SLACK_UPLOAD_ROUTE)

test("self-hosted Slack uploads are off by default and still honor opt-in and opt-out", async () => {
  const disabled = async () => {
    const reply = await postUpload()
    assert.equal(reply.status, 404, summary(reply))
    assert.equal(field(reply.body, "error"), "feature_disabled")
  }
  await disabled()
  await setFeature(SLACK_UPLOAD_FEATURE, true)
  const reply = await postUpload()
  assert.equal(reply.status, 400, summary(reply))
  assert.equal(field(reply.body, "error"), "invalid_request", "the enabled route validates multipart requests")
  await setFeature(SLACK_UPLOAD_FEATURE, false)
  await disabled()
})

test("self-hosted Slack bot sends accept only text by default and keep the components opt-in", async () => {
  const schema = async () => {
    const found = await den.callMcpTool(token, "search_capabilities", { query: "slack_send_as_bot", limit: 5 })
    const match = list(field(found.body, "matches")).find((entry) => entry.name === "slack_send_as_bot")
    assert.ok(match, found.raw)
    return field(match, "argumentsSchema", "properties")
  }
  const components = async () => den.callMcpTool(token, "execute_capability", {
    name: "slack_send_as_bot",
    body: { target: "me", text: "Status update", components: [{ type: "header", text: "Status" }] },
  })
  const disabled = async () => {
    assert.equal(field(await schema(), "components"), undefined)
    const refused = await components()
    assert.equal(field(refused.body, "error"), "invalid_capability_arguments", refused.raw)
  }
  await disabled()
  const plain = await den.callMcpTool(token, "execute_capability", {
    name: "slack_send_as_bot", body: { target: "me", text: "Plain note" },
  })
  assert.equal(field(plain.body, "error"), "slack_app_not_installed", plain.raw)

  await setFeature("slackRichMessages", true)
  assert.ok(field(await schema(), "components"))
  const accepted = await components()
  assert.equal(field(accepted.body, "error"), "slack_app_not_installed", accepted.raw)
  await setFeature("slackRichMessages", false)
  await disabled()
})
