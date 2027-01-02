import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { test } from "node:test"
import { sign, validate, opaque, ticket, control } from "../src/modules/workspace-ticket.js"

const key = randomBytes(32).toString("hex")
const scope = opaque(key, ["org", "install"])
const grant = {
  op: "join", room: scope, topic: opaque(key, ["scope"]), subject: opaque(key, ["session"]),
  viewer: opaque(key, ["member"]), audience: "member", presence: { idle: false },
} as const

test("a room grant expires, cannot be modified and cannot publish or fetch the roster", () => {
  const proof = sign(key, grant)
  assert.deepEqual(validate(key, proof, ticket), grant)
  assert.equal(validate(key, proof, control), null)
  assert.equal(validate(key + "x", proof, ticket), null)
  assert.equal(validate(key, proof, ticket, Date.now() + 31_000), null)
  assert.equal(validate(key, sign(key, grant, Date.now() + 31_000), ticket), null)
  const fake = Buffer.from(JSON.stringify({ ...grant, topic: "index" })).toString("base64url")
  for (const invalid of [fake + "." + proof.split(".")[1], "", ".", proof + ".again", "a".repeat(8192), "undefined"]) {
    assert.equal(validate(key, invalid, ticket), null)
  }
})

test("an acknowledgement is specific to a challenge and contains only bounded opaque scope", () => {
  const ack = { ...grant, challenge: randomUUID(), presence: { idle: false, editing: opaque(key, ["note"]) } }
  const proof = sign(key, ack)
  assert.ok(proof.length < 1280)
  assert.deepEqual(validate(key, proof, ticket), ack)
  assert.equal(validate(key, sign(key, { ...ack, sessionToken: "never" }), ticket), null)
  assert.equal(validate(key, sign(key, { ...ack, audience: "guest" }), ticket), null)
  assert.notEqual(opaque(key, ["a", "b:c"]), opaque(key, ["a:b", "c"]))
})
