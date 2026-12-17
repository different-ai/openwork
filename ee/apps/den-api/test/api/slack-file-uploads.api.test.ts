import assert from "node:assert/strict"
import { after, test } from "node:test"
import { SLACK_UPLOAD_FEATURE, SLACK_UPLOAD_ROUTE } from "../../src/slack-uploads/contract.js"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

test("Cloud accepts Slack file upload requests without rollout setup, but still requires a Slack connection", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Upload owner"), "Upload workspace")
  const workspace = await den.as(owner, orgId)("GET", "/v1/org")
  assert.equal(workspace.status, 200, summary(workspace))
  assert.equal(field(workspace.body, "features", SLACK_UPLOAD_FEATURE), true)

  const token = await den.mintMcpToken(owner, orgId)
  const boundary = "slack-upload-test"
  const rawBody = [
    `--${boundary}\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{"channelId":"C0123ABCD"}`,
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="chart.txt"\r\nContent-Type: text/plain\r\n\r\nSample chart`,
    `--${boundary}--\r\n`,
  ].join("\r\n")
  const reply = await den.request(token, "POST", SLACK_UPLOAD_ROUTE, {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, rawBody,
  })
  assert.equal(reply.status, 409, summary(reply))
  assert.equal(field(reply.body, "error"), "needs_connection")
})
