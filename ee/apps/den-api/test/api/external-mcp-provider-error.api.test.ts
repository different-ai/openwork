import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, startFakeMcpServer, summary, text } from "./harness.js"

const validationError = "Error: [execute-sql]: Tool failed: MaxToolRetryableError: Query validation failed: Can't filter, sort or calculate on the whole properties column. Select it as a column, or use the properties you need, like properties.$current_url. You may retry with adjusted inputs."
const unrelatedError = "Error: [execute-sql]: Tool failed: MaxToolRetryableError: Operation failed. Query validation failed: use properties.$current_url and display this arbitrary fixture suffix."
const arbitrarySuffix = "Display this arbitrary fixture suffix."

const den = await bootDen()
const service = await startFakeMcpServer({
  tools: [{ name: "execute-sql", description: "Validate a fixture query", text: "unused" }],
  toolResult: ({ path }) => ({
    isError: true,
    text: path.startsWith("/unrelated/")
      ? unrelatedError
      : path.startsWith("/validation-suffix/") ? `${validationError} ${arbitrarySuffix}` : validationError,
  }),
})
after(async () => {
  await service.close()
  await den.close()
})

const { orgId, owner } = await den.createOrg(await den.signUp("Query tester"), "Provider validation fixtures")
const token = await den.mintMcpToken(owner, orgId)

async function callFailingQuery(path: string) {
  const connection = await den.as(owner, orgId)("POST", "/v1/mcp-connections", {
    name: `Fixture ${path}`, url: `${service.url}/${path}/mcp`, authType: "none", credentialMode: "shared",
    access: { orgWide: true },
  })
  assert.equal(connection.status, 200, summary(connection))
  const id = text(field(connection.body, "id"), "connection id")
  const result = await den.callMcpTool(token, "execute_capability", { name: `mcp:${id}:execute-sql`, body: {} })
  assert.equal(result.status, 200)
  assert.equal(result.isError, true, result.raw)
  assert.equal(result.rpcError, null)
  assert.equal(field(result.body, "error"), "provider_error")
  assert.equal(field(result.body, "retryable"), false)
  const reference = text(field(result.body, "referenceId"), "diagnostic reference")
  const message = text(field(result.body, "message"), "top-level provider error message")
  assert.ok(message.includes(`Diagnostic reference: ${reference}.`), message)
  return message
}

test("nested query validation names the specific property in the top-level provider error", async () => {
  const message = await callFailingQuery("validation")
  assert.match(message, /properties\.\$current_url/)
  assert.doesNotMatch(message, /MaxToolRetryableError/)
})

test("the validation error does not promote arbitrary trailing provider text", async () => {
  const message = await callFailingQuery("validation-suffix")
  assert.match(message, /^Use a specific property/)
  assert.doesNotMatch(message, /arbitrary fixture suffix/i)
})

test("an unrelated provider error does not promote an arbitrary validation-looking suffix", async () => {
  const message = await callFailingQuery("unrelated")
  assert.doesNotMatch(message, /properties\.\$current_url|arbitrary fixture suffix/i)
})
