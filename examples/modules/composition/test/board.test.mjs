import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { createHost } from "../../../../packages/module-host/index.mjs"
import { demoBoard, installBoard } from "../adapters/board.mjs"
import { linearBoard } from "../adapters/linear.mjs"

const list = "board.list@1", move = "board.move@1"
function setup(t, adapter) {
  const host = createHost()
  t.after(() => host.close())
  const org = "work", actor = "person", app = "workspace"
  const allowed = installBoard(host, org, actor, adapter)
  host.configure(org, { permitted: allowed })
  host.install(org, app, { allowed })
  const account = (actor, active = true) => host.account(org, actor, { kind: "person", member: actor, active, allowed })
  const signIn = actor => {
    account(actor)
    return host.issue({ org, actor, app, actions: allowed })
  }
  const token = signIn(actor)
  return {
    actions: host.discover(token).operations,
    call: (name, input = {}, request) => host.invoke(token, name, input, request, true),
    stranger: () => host.invoke(signIn("other"), list, {}, "new", true),
    revoke: () => account(actor, false),
  }
}

test("the same board connects read-only or writable and the service enforces both", async t => {
  const read = setup(t, demoBoard())
  const edit = setup(t, demoBoard({ writable: true }))
  assert.deepEqual(read.actions.map(row => row.action), [list])
  assert.equal(edit.actions.find(row => row.action === move).requiresRequest, true)
  const { cards: [first] } = await read.call(list)
  const change = { id: first.id, column: "done", revision: first.revision }
  await assert.rejects(read.call(move, change))
  await assert.rejects(edit.stranger(), { code: "wrong_member" })
  await assert.rejects(edit.call(move, { ...change, id: "other" }), { code: "unavailable" })
  await assert.rejects(edit.call(move, { ...change, column: "other" }), { code: "unavailable" })
  await assert.rejects(edit.call(move, { ...change, team: "other" }), { code: "invalid" })
  const refresh = () => edit.call(list, {}, "read")
  assert.equal((await refresh()).cards[0].revision, first.revision)
  const result = await edit.call(move, change, "move")
  assert.equal(result.column, "done")
  assert.deepEqual(await edit.call(move, change, "move"), result)
  assert.deepEqual((await refresh()).cards[0], result)
  await assert.rejects(edit.call(move, change), { code: "stale_card" })
  await assert.rejects(edit.call(move, { ...change, column: "doing" }, "move"), { code: "request_conflict" })
  edit.revoke()
  await assert.rejects(edit.call(move, change, "move"))
  await assert.rejects(refresh())
})

test("a lost reply does not allow any request to blindly repeat that revision", async t => {
  const adapter = demoBoard({ writable: true })
  let sent = 0
  const { call } = setup(t, { ...adapter, move: () => { sent++; throw new Error("Reply lost") } })
  const change = { id: "task-0", column: "done", revision: "1" }
  await assert.rejects(call(move, change, "one"))
  for (const request of ["one", "two"]) await assert.rejects(call(move, change, request), { code: "reconciliation_required" })
  assert.equal(sent, 1)
})

test("competing destinations reserve the same revision once", async t => {
  const adapter = demoBoard({ writable: true })
  let sent = 0
  const { call } = setup(t, { ...adapter, move: async (...args) => {
    sent++
    await new Promise(resolve => setImmediate(resolve))
    return adapter.move(...args)
  } })
  const attempts = await Promise.allSettled(["done", "doing"].map(column => call(move, { id: "task-0", column, revision: "1" })))
  assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1)
  assert.equal(sent, 1)
  assert.equal((await call(list)).cards[0].revision, "2")
})

function fixture() {
  const teamId = randomUUID(), apiKey = randomUUID()
  const columns = ["Draft", "Working", "Done"].map(name => ({ name, id: randomUUID() }))
  const row = { id: randomUUID(), title: "Draw a map", state: { id: columns[0].id }, team: { id: teamId },
    description: "private", updatedAt: "2026-01-01T12:00:00.000Z" }
  const requests = []
  const send = async (url, options) => {
    const { query, variables } = JSON.parse(options.body)
    requests.push({ url, options, query, variables })
    if (query.startsWith("mutation")) {
      row.state.id = variables.change.stateId
      row.updatedAt = "2026-01-01T12:01:00.000Z"
      return Response.json({ data: { issueUpdate: { success: true, issue: row } } })
    }
    return Response.json({ data: { team: { id: teamId, issues: { nodes: [row] } } } })
  }
  return { config: { teamId, columns, apiKey }, send, row, requests }
}

test("Linear HTTP contract with injected transport limits the view and update to one configured team", async t => {
  const { config, send, row, requests } = fixture()
  assert.equal(linearBoard(config, send).move, undefined)
  const api = linearBoard({ ...config, writable: true }, send)
  const { call } = setup(t, api)
  const result = await call(list)
  assert.equal(result.cards.length, 1)
  assert.equal(result.cards[0].title, row.title)
  assert.ok(!JSON.stringify(result).includes("private"))
  assert.ok(!JSON.stringify(result).includes(config.apiKey))
  const input = { id: row.id, revision: result.cards[0].revision, column: config.columns[1].id }
  const moved = await call(move, input, "move")
  assert.equal(moved.column, input.column)
  assert.notEqual(moved.revision, input.revision)
  await assert.rejects(call(move, { ...input, column: config.columns[2].id }), { code: "stale_card" })
  await assert.rejects(api.move({ ...input, id: randomUUID() }, new AbortController().signal), { code: "out_of_scope" })
  for (const { url, options, query } of requests) {
    assert.equal(url, "https://api.linear.app/graphql")
    assert.equal(options.headers.Authorization, config.apiKey)
    assert.equal(options.method, "POST")
    assert.equal(options.redirect, "error")
    assert.ok(!query.includes("description") && !query.includes(row.title))
  }
  assert.deepEqual(requests[0].variables, { team: config.teamId })
  assert.deepEqual(requests.filter(row => row.query.startsWith("mutation")).map(row => row.variables),
    [{ issue: input.id, change: { stateId: input.column } }])
  row.team.id = randomUUID()
  await assert.rejects(call(list), { code: "out_of_scope" })
})

test("malformed, oversized, partial and redirected GraphQL responses fail without leaking provider details", async () => {
  const { config } = fixture()
  for (const send of [
    () => Response.redirect("https://example.test"),
    () => Response.json({ data: {}, errors: [{ message: "private provider error" }] }),
    () => Response.json({ data: {}, padding: "x".repeat(270_000) }),
    () => new Response("private", { status: 502 }),
    () => { throw new Error(config.apiKey) },
  ]) {
    await assert.rejects(linearBoard(config, send).list(new AbortController().signal), {
      code: "tracker_unavailable", message: "Refresh the board to check its current state.",
    })
  }
})
