import assert from "node:assert/strict"
import test from "node:test"
import { Hono } from "hono"
import { createTelemetryErrorSanitizerMiddleware, isUnsupportedCharacterError, registerAppErrorHandler } from "../src/observability/hono.js"

function incorrectStringValue() {
  const cause = Object.assign(new Error("Incorrect string value: '\\xF0\\x9F\\x9A\\x80' for column 'search_text' at row 1"), { errno: 1366, code: "ER_TRUNCATED_WRONG_VALUE_FOR_FIELD", sqlState: "HY000" })
  return new Error("Failed query: insert into `config_object`", { cause })
}

test("a database that rejects emoji answers with a clear error instead of a bare 500", async () => {
  const app = new Hono()
  app.use(createTelemetryErrorSanitizerMiddleware())
  app.post("/skills", () => {
    throw incorrectStringValue()
  })
  registerAppErrorHandler(app)

  const response = await app.request("/skills", { method: "POST" })
  assert.equal(response.status, 500)
  const body: unknown = await response.json()
  assert.ok(typeof body === "object" && body !== null && "error" in body)
  assert.equal(body.error, "unsupported_characters")
})

test("only MySQL incorrect-string errors count as unsupported characters", () => {
  assert.equal(isUnsupportedCharacterError(incorrectStringValue()), true)
  assert.equal(isUnsupportedCharacterError(Object.assign(new Error("duplicate"), { errno: 1062 })), false)
  assert.equal(isUnsupportedCharacterError("1366"), false)
})
