import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())

const faviconUrl = "https://api.openworklabs.com/favicon.ico"
const landingFaviconSha256 = "0f522a689752ea4b2b8228b878d02dd277d2b4f682e6552e1ed26b1588bc6925"

test("serves the landing favicon to signed-out callers with public caching", async () => {
  const response = await den.app.request(faviconUrl, { redirect: "manual" })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/x-icon")
  assert.equal(response.headers.get("cache-control"), "public, max-age=86400")
  assert.equal(response.headers.get("x-content-type-options"), "nosniff")
  const icon = Buffer.from(await response.arrayBuffer())
  assert.equal(icon.byteLength, 810)
  assert.equal(createHash("sha256").update(icon).digest("hex"), landingFaviconSha256)
})

test("serves favicon headers without a body on HEAD", async () => {
  const response = await den.app.request(faviconUrl, { method: "HEAD" })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/x-icon")
  assert.equal((await response.arrayBuffer()).byteLength, 0)
})

test("does not serve the favicon on POST", async () => {
  const response = await den.app.request(faviconUrl, { method: "POST" })
  assert.equal(response.status, 404)
})
