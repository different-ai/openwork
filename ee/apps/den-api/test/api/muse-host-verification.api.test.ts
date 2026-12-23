/**
 * The file the Muse Connector Platform fetches from this host, signed out, to
 * check that whoever submitted the connector runs the server it names: the
 * challenge it issued is served as plain text at the exact URL it gave, and
 * any other token is not found, so nobody else can have this host vouch for
 * their submission.
 */
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen } from "./harness.js"

const den = await bootDen()
after(() => den.close())

const ISSUED = "a99555eb649b4bce33842f0f4c73cca35b2ec7a144a1c6d055939ad4dd181c67"
const PATH = "/.well-known/muse-challenge"

test("the issued challenge is served signed out as plain text holding only its contents", async () => {
  const file = await den.request(null, "GET", `${PATH}/${ISSUED}`)
  assert.equal(file.status, 200)
  assert.match(file.headers.get("content-type") ?? "", /^text\/plain\b/)
  assert.equal(file.headers.get("location"), null)
  assert.equal(file.text.trim(), `muse-challenge=${ISSUED}`)
})

test("a token this host was not issued is not found, whatever its shape", async () => {
  const sameShape = ISSUED.replace(/^a/, "b")
  for (const token of [sameShape, ISSUED.slice(0, 63), `${ISSUED}0`, ISSUED.toUpperCase(), "anything"]) {
    const reply = await den.request(null, "GET", `${PATH}/${token}`)
    assert.equal(reply.status, 404, token)
    assert.doesNotMatch(reply.text, /muse-challenge=/, token)
  }
})

test("the folder itself and other methods give nothing away", async () => {
  assert.equal((await den.request(null, "GET", PATH)).status, 404)
  assert.equal((await den.request(null, "GET", `${PATH}/`)).status, 404)
  assert.notEqual((await den.request(null, "POST", `${PATH}/${ISSUED}`)).status, 200)
})
