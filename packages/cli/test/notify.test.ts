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

const MEMBERS_PATH = "/v1/notifications/members"
const MEMBERS_SENT = {
  recipients: 4, delivered: 2, duplicate: 1, rateLimited: 1, failed: 0,
  results: [
    { memberId: "member_1", name: "Alex", email: "alex@example.test", result: "delivered", deliveries: SENT.notification.deliveries },
    { memberId: "member_2", name: null, email: "inbox@example.test", result: "delivered", deliveries: [] },
    { memberId: "member_3", name: "Morgan", email: "morgan@example.test", result: "duplicate", deliveries: [] },
    { memberId: "member_4", name: "Robin", email: "robin@example.test", result: "rate_limited", deliveries: [] },
  ],
}

const sendToMembers: Route = (call) => call.method === "POST" && call.path === MEMBERS_PATH ? { body: MEMBERS_SENT } : undefined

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

test("notify everyone confirms, sends to everyone and shows the delivery breakdown", async () => {
  const cli = setUp(sendToMembers)
  const prompts: string[] = []
  cli.io.confirm = async (prompt) => {
    prompts.push(prompt)
    assert.equal(cli.calls.length, 0)
    return true
  }
  assert.equal(await cli.run("notify", "everyone", "Build", "is red", "--title", "Build alert", "--link", "https://example.test/build", "--key", "build:main", "--urgent", "--via", "slack,desktop"), 0)
  assert.deepEqual(prompts, ["Send this notification to everyone in the organization?"])
  assert.deepEqual(cli.sent("POST", MEMBERS_PATH).map((call) => call.body), [{
    message: "Build is red", title: "Build alert", link: "https://example.test/build", key: "build:main", level: "interrupt", via: ["slack", "desktop"], to: "everyone",
  }])
  assert.equal(cli.out.at(-1), [
    "Sent to 2 of 4 people.",
    "1 already had this message today.",
    "1 not sent: they have had too many notifications.",
    "Alex: slack: not sent (slack_app_not_installed); desktop: queued for their desktop",
    "inbox@example.test: inbox only",
    "Morgan: already had this message today",
    "Robin: not sent (too many notifications)",
  ].join("\n"))
})

test("notify member sends trimmed recipients and prints the API response as JSON", async () => {
  const cli = setUp(sendToMembers, false)
  assert.equal(await cli.run("notify", "member", " alex@example.test , member_2 ", "Export finished"), 0)
  assert.deepEqual(cli.sent("POST", MEMBERS_PATH).map((call) => call.body), [{
    message: "Export finished", level: "inbox", via: "auto", to: ["alex@example.test", "member_2"],
  }])
  assert.deepEqual(cli.lastJson(), MEMBERS_SENT)
})

test("notify everyone caps readable recipient lines at 20", async () => {
  const results = Array.from({ length: 22 }, (_, index) => ({
    memberId: `member_${index + 1}`, name: `Person ${index + 1}`, email: null, result: "delivered", deliveries: [],
  }))
  const cli = setUp(() => ({ body: { recipients: 22, delivered: 22, duplicate: 0, rateLimited: 0, failed: 0, results } }))
  assert.equal(await cli.run("notify", "everyone", "Hello", "--force"), 0)
  assert.deepEqual(cli.out.at(-1)?.split("\n"), [
    "Sent to 22 of 22 people.",
    ...results.slice(0, 20).map((entry) => `${entry.name}: inbox only`),
    "…and 2 more.",
  ])
})

test("notify members requires a recipient and a message before making any call", async () => {
  const cli = setUp(undefined, false)
  for (const args of [["everyone"], ["member"], ["member", " , ", "Hello"], ["member", "member_2"], ["member", "member_2", " "]]) {
    assert.equal(await cli.run("notify", ...args, "--org", "acme"), 1)
    assert.equal(cli.lastError().error, "usage")
  }
  assert.deepEqual(cli.calls, [])
})

test("notify everyone and member print the request and make no calls with --dry-run", async () => {
  const cli = setUp(undefined, false)
  for (const [args, to] of [[[], "everyone"], [["member_2"], ["member_2"]]] as const) {
    assert.equal(await cli.run("notify", args.length ? "member" : "everyone", ...args, "Hello", "--dry-run", "--org", "acme"), 0)
    assert.deepEqual(cli.lastJson(), {
      dryRun: true,
      request: { method: "POST", path: MEMBERS_PATH, body: { message: "Hello", level: "inbox", via: "auto", to } },
    })
  }
  assert.deepEqual(cli.calls, [])
})

test("notify everyone does not send if confirmation is declined", async () => {
  const cli = setUp(sendToMembers)
  assert.equal(await cli.run("notify", "everyone", "Hello", "--json"), 1)
  assert.equal(cli.lastError().error, "aborted")
  assert.deepEqual(cli.calls, [])
})

test("notify everyone requires --force when there is no terminal", async () => {
  const cli = setUp(sendToMembers, false)
  assert.equal(await cli.run("notify", "everyone", "Hello"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.match(cli.lastError().message, /--force/)
  assert.deepEqual(cli.calls, [])
  assert.equal(await cli.run("notify", "everyone", "Hello", "--force"), 0)
  assert.equal(cli.sent("POST", MEMBERS_PATH).length, 1)
  assert.deepEqual(cli.lastJson(), MEMBERS_SENT)
})

test("notify everyone explains who can notify other members after a 403", async () => {
  const cli = setUp(() => ({ status: 403, body: { error: "forbidden", message: "You need permission.", requiredPermission: "notifications.send_to_members" } }))
  assert.equal(await cli.run("notify", "everyone", "Hello", "--force"), 1)
  assert.match(cli.err.at(-1) ?? "", /You need the "Notify members" permission\. Owners and super admins have it by default/)
})

test("notify member lists the unknown recipients after a member_not_found response", async () => {
  const cli = setUp(() => ({ status: 404, body: { error: "member_not_found", message: "Some members could not be found.", unknown: ["missing@example.test", "member_99"] } }), false)
  assert.equal(await cli.run("notify", "member", "missing@example.test,member_99,member_2", "Hello"), 1)
  assert.equal(cli.lastError().error, "member_not_found")
  assert.equal(cli.lastError().message, "No notification sent. Members not found: missing@example.test, member_99.")
})

test("notify help lists everyone and member with their options", async () => {
  const cli = setUp()
  assert.equal(await cli.run("help", "notify"), 0)
  assert.match(cli.out.at(-1) ?? "", /notify everyone <message> .*\[--force\]/)
  assert.match(cli.out.at(-1) ?? "", /notify member <email-or-id>\[,<email-or-id>\.\.\.\] <message> .*\[--key <name>\]/)
})
