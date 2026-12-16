import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { startLocalCloud } from "./local.mjs"
import { chats, managedChats, newId, requireStatus } from "./managed-chat.mjs"

const remote = "/v1/remote-sessions"
const approvalRoute = (sessionId) => `${chats}/engine/opencode2/api/session/${sessionId}/permission`

async function eventually(t, label, read) {
  const deadline = performance.now() + 45_000
  do {
    const value = await read()
    if (value) return value
    await delay(100, undefined, { signal: t.signal })
  } while (performance.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}

test("managed Cloud scripts share direct approvals and isolate member files across a restart", { timeout: 420_000 }, async t => {
  assert.ok(!process.env.OPENWORK_CHAT_MODEL_URL && !process.env.OPENWORK_CHAT_MODEL_ID)
  const root = await mkdtemp(join(process.env.OPENWORK_TEST_TMPDIR || tmpdir(), "ow-cloud-script-"))
  let stack
  t.after(async () => {
    try { await stack?.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  stack = await startLocalCloud({ root, web: false, managedSandbox: true })
  const { den, orgId, owner, host } = stack
  const request = den.as(owner, orgId)
  const make = managedChats(t)
  const chat = make(request, "Cloud script proof")
  await chat.create()
  const { revision } = await chat.select(null)
  await chat.turn("write /shared/one.txt with first-value", revision)
  await chat.turn("write /shared/two.txt with second-value", revision)
  const action = `const one = await tools.read({path:"/shared/one.txt"});
const two = await tools.read({path:"/shared/two.txt"});
await tools.write({path:"/shared/combined.txt", content:one + "\\n" + two});
return "combined";`
  const auto = await chat.turn(`script: ${action}`, revision)
  assert.deepEqual(auto.calls.map(part => part.name), ["run_script"])
  assert.match(auto.calls[0].output ?? "", /combined/, JSON.stringify(auto.calls[0]))
  const file = async path => requireStatus(await chat.file(path, revision), 200, `open ${path}`).content
  assert.match(await file("combined.txt"), /first-value[\s\S]+second-value/)

  const selection = async approval => requireStatus(await request("PUT", chat.bindingPath, { computerId: "managed", revision, approval }), 200, "set approval mode")
  const ref = { cloudChat: true, sessionId: chat.sessionId }
  const send = async (code, messageId = newId("msg")) => {
    const input = { ...ref, messageId, prompt: `script: ${code}`, expectedBindingRevision: revision }
    return { input, result: requireStatus(await request("POST", `${remote}/send`, input), 200, "send script") }
  }
  const settled = async messageId => eventually(t, "script to settle", async () => {
    const snapshot = await chat.load()
    const index = snapshot.messages.findIndex(message => message.id === messageId && message.role === "user")
    return index >= 0 && snapshot.status === "idle" && snapshot.messages.length > index + 1 ? snapshot.messages.slice(index + 1) : null
  })
  const pending = async seen => eventually(t, "approval", async () => {
    const { data } = requireStatus(await request("GET", approvalRoute(chat.sessionId)), 200, "list approvals")
    assert.ok(data.length <= 1)
    return data.find(item => !seen.has(item.id))
  })
  const answer = async (item, decision) => requireStatus(await request("POST", `${approvalRoute(chat.sessionId)}/${item.id}/reply`, { decision }), 204, "answer approval")

  await selection("ask")
  const asked = await send(action)
  const seen = new Set()
  const script = await pending(seen)
  assert.equal(script.action, "Run a script")
  assert.deepEqual(script.resources, [action])
  assert.equal(script.metadata.description, action)
  seen.add(script.id)
  await answer(script, "once")
  for (const [permission, path] of [["read", "/shared/one.txt"], ["read", "/shared/two.txt"], ["edit", "/shared/combined.txt"]]) {
    const item = await pending(seen)
    seen.add(item.id)
    assert.equal(item.action, permission)
    assert.deepEqual(item.resources, [path])
    assert.match(item.metadata.description, /^Computer action:/)
    await answer(item, "once")
  }
  assert.match(JSON.stringify(await settled(asked.input.messageId)), /combined/)

  await selection("auto")
  const risky = `try { await tools.shell({cwd:"/shared",command:"chmod -R u+w ."}); } catch { return "declined-inside-script"; }`
  const declined = await send(risky)
  const caution = await pending(new Set())
  assert.equal(caution.action, "shell")
  assert.equal(caution.metadata.caution, "change permissions or ownership broadly")
  assert.equal(caution.metadata.command, "chmod -R u+w .")
  await answer(caution, "reject")
  assert.ok(chat.tools({ messages: await settled(declined.input.messageId) }).some(part => part.output?.includes("declined-inside-script")))

  const escape = await chat.turn('script: return [typeof fetch, typeof process, typeof globalThis.env, typeof globalThis.CHATS];', revision)
  assert.equal(escape.calls[0].output, '["undefined","undefined","undefined","undefined"]')
  const member = await den.newMember(owner, orgId, "Other Local Cloud Member")
  requireStatus(await request("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }), 200, "grant other member Web access")
  const otherRequest = den.as(member, orgId)
  requireStatus(await otherRequest("GET", approvalRoute(chat.sessionId)), 404, "deny other member access to this script")
  const other = make(otherRequest, "Separate script workspace")
  await other.create()
  const otherSelection = await other.select(null)
  const isolation = await other.turn('script: return await tools.read({path:"/shared/one.txt"}).catch(() => "not-visible");', otherSelection.revision)
  assert.doesNotMatch(isolation.calls[0].output, /first-value/)

  const interrupted = await send(`await tools.shell({cwd:"/shared",command:"printf once >> count.txt"});\n${risky}`)
  await pending(new Set())
  assert.equal(await file("count.txt"), "once")
  await host.restart()
  await settled(interrupted.input.messageId)
  const retried = requireStatus(await request("POST", `${remote}/send`, interrupted.input), 200, "retry interrupted send id")
  assert.equal(retried.alreadyPresent, true)
  assert.equal(await file("count.txt"), "once")
  const stopped = await chat.turn('script: return await tools.read({path:"/shared/count.txt"});', revision)
  assert.match(stopped.calls[0].output, /1: once/)
  assert.equal(await file("count.txt"), "once")

  requireStatus(await den.setFeature(orgId, "cloudChats", false), 200, "disable Cloud chats")
  const off = await request("POST", `${remote}/send`, { ...interrupted.input, messageId: newId("msg") })
  assert.ok([403, 404].includes(off.status))
})
