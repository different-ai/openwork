import assert from "node:assert/strict"
import test from "node:test"
import { harness, type Route } from "./harness.ts"

const SENT = {
  result: "delivered",
  notification: {
    id: "ntf_1", title: "Build is red", message: "Build is red", link: null, level: "interrupt", source: "api", createdAt: "2026-12-02T10:00:00.000Z",
    deliveries: [{ destination: "slack", status: "skipped", reason: "slack_app_not_installed" }, { destination: "desktop", status: "queued", reason: null }],
  },
}

function setUp(routes: Route = () => undefined, interactive = true) {
  const cli = harness({ interactive, env: { OPENWORK_API_KEY: "den_key" }, routes })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("notify me sends the message to the caller with the level and destinations asked for", async () => {
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/notifications" ? { body: SENT } : undefined)
  assert.equal(await cli.run("notify", "me", "Build", "is", "red", "--urgent", "--via", "slack,desktop", "--key", "build:main"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/notifications")[0]?.body, { message: "Build is red", key: "build:main", level: "interrupt", via: ["slack", "desktop"] })
  assert.equal(cli.out.at(-1), [
    "Sent. It is in your OpenWork notifications.",
    "slack: not sent (slack_app_not_installed)",
    "desktop: shows on your desktop",
  ].join("\n"))
})

test("notify me defaults to the inbox and lets OpenWork choose where", async () => {
  const cli = setUp((call) => call.method === "POST" ? { body: { ...SENT, notification: { ...SENT.notification, level: "inbox", deliveries: [] } } } : undefined, false)
  assert.equal(await cli.run("notify", "me", "Export finished", "--link", "https://acme.test/report"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/notifications")[0]?.body, { message: "Export finished", link: "https://acme.test/report", level: "inbox", via: "auto" })
  assert.equal(cli.lastJson().result, "delivered")
})

test("notify me refuses an empty message and an unknown destination before calling OpenWork", async () => {
  const cli = setUp(undefined, false)
  assert.equal(await cli.run("notify", "me"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("notify", "me", "Hi", "--via", "pager"), 1)
  assert.match(cli.lastError().message, /"pager" is not a destination/)
  assert.equal(cli.sent("POST", "/v1/notifications").length, 0)
})

test("notify me says when the same message already went out today", async () => {
  const cli = setUp(() => ({ body: { ...SENT, result: "duplicate" } }))
  assert.equal(await cli.run("notify", "me", "Build is red"), 0)
  assert.equal(cli.out.at(-1), "Not sent again: the same message (or --key) already went to you today.")
})
