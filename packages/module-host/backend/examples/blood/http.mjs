import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { describeBackend, reviewDescriptor, validated } from "../../contract.mjs"
import { generateClient } from "../../generate.mjs"
import { runFixture } from "./fixture.mjs"
import descriptor from "./dist/descriptor.json" with { type: "json" }
const live = process.argv.includes("--ollama")
await runFixture(live, async ({ remote, origin, token, restart, prompts }) => {
  const manifest = await describeBackend(remote)
  assert.equal(manifest.digest, reviewDescriptor(descriptor).digest)
  assert.equal(manifest.actions.length, 9)
  assert.deepEqual([...manifest.tools].sort(), ["getMeeting", "searchMeetings"])
  assert.match(generateClient(manifest.descriptor), /getMeeting/)
  assert.equal((await fetch(origin + "/v1/describe")).status, 401)
  const owner = {
    organizationId: "team",
    memberId: "member",
    actorId: "member",
    installationId: "app",
    kind: "person",
  }
  const agent = { ...owner, kind: "agent", actorId: "assistant" }
  const fn = (name) => manifest.descriptor.functions.find((f) => f.name === name)
  const { id, protocol, revision } = manifest.descriptor
  const envelope = (name, input, actor = owner, requestId = randomUUID()) => ({
    id,
    protocol,
    revision,
    name,
    input,
    actor,
    requestId,
    permissions: fn(name).permissions,
  })
  const call = async (...args) => {
    const req = envelope(...args)
    const value = await remote.invoke(req)
    return validated(fn(req.name).output, value, true)
  }
  const code = async (req) =>
    (
      await fetch(origin + "/v1/invoke", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(req),
      })
    ).status
  const meeting = {
    id: "draft",
    title: "Draft review",
    date: "Today",
    duration: "",
    folder: "Demo",
    notes: "The prototype is seafoam green.",
    summary: "[] Call the owner",
    star: false,
    lines: [{ at: "1:00", who: "Guest", text: "Test transcript only." }],
    done: [],
    people: [],
  }
  const save = { meeting, revision: 0 }
  assert.equal(await code({ ...envelope("saveMeeting", save), requestId: "bad id" }), 400)
  const duplicate = JSON.stringify(envelope("saveMeeting", save)).replace("{", '{"name":"other",')
  assert.equal(
    (
      await fetch(origin + "/v1/invoke", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: duplicate,
      })
    ).status,
    400,
  )
  assert.deepEqual(await call("notebookOwner", {}), { organization: "team", member: "member", app: "app" })
  assert.equal(await code({ ...envelope("saveMeeting", save), permissions: [] }), 403)
  assert.equal(await code({ ...envelope("saveMeeting", save), revision: "other" }), 403)
  assert.equal(await code(envelope("getMeeting", { id: "draft", memberId: "other" }, agent)), 400)
  assert.equal(await code(envelope("saveMeeting", save, agent)), 403)
  assert.equal(await code(envelope("exportMeeting", { id: "draft" }, agent)), 403)
  assert.equal(await code(envelope("getMeeting", { id: "../x" }, agent)), 400)
  console.log("PASS reviewed contract, identity, agent restrictions, revision & input rejection")
  const key = randomUUID()
  const write = () => call("saveMeeting", save, owner, key)
  assert.deepEqual(await write(), { id: "draft", revision: 1 })
  assert.equal((await write()).revision, 1)
  assert.equal(
    await code(envelope("saveMeeting", { meeting: { ...meeting, notes: "changed" }, revision: 0 }, owner, key)),
    409,
  )
  assert.equal(await code(envelope("saveMeeting", save)), 409)
  assert.deepEqual(await call("listMeetings", { after: "" }), [{ meeting, revision: 1 }])
  const search = (actor) => call("searchMeetings", { query: " DRAFT " }, actor)
  assert.deepEqual((await search(agent)).matches, [
    { id: "draft", title: meeting.title, date: "Today", revision: 1 },
  ])
  for (const actor of [
    { ...agent, organizationId: "other" },
    { ...agent, installationId: "other" },
    { ...agent, memberId: "other" },
  ]) {
    assert.deepEqual((await search(actor)).matches, [])
    assert.equal(await code(envelope("getMeeting", { id: "draft" }, actor)), 404)
  }
  const read = () => call("getMeeting", { id: "draft" }, agent)
  assert.doesNotMatch((await read()).text, /Test transcript/)
  const replacement = { ...meeting, notes: meeting.notes + "\nAttendee: Alex. ☀️" }
  assert.deepEqual(await call("saveMeeting", { meeting: replacement, revision: 1 }), { id: "draft", revision: 2 })
  assert.equal(await code(envelope("getMeeting", { id: "draft", expectedRevision: 1 }, agent)), 409)
  assert.match((await read()).text, /Alex/)
  console.log(
    "PASS atomic saves, duplicate retry, conflicts, tenant, installation & member isolation, latest agent read",
  )
  await restart()
  assert.equal((await write()).revision, 1)
  assert.equal((await read()).revision, 2)
  const markdown = await call("exportMeeting", { id: "draft" })
  assert.equal(markdown.revision, 2)
  assert.match(markdown.text, /Alex\. ☀️/)
  assert.match(markdown.text, /1:00 Guest: Test transcript only\./)
  assert.deepEqual(await call("extractTasks", { text: "[] Call the owner\nDone" }), ["Call the owner"])
  console.log("PASS SQLite Durable Object and receipts survived workerd restart, Markdown export, task extraction")
  const long = {
    ...meeting,
    id: "unicode",
    title: "Résumé 🔎",
    notes: "a".repeat(11999 - "## My notes\n".length) + "🌊 résumé",
  }
  await call("saveMeeting", { meeting: long, revision: 0 })
  const first = await call("getMeeting", { id: long.id }, agent)
  assert.equal(first.nextOffset, 11999)
  const second = await call(
    "getMeeting",
    { id: long.id, offset: first.nextOffset, expectedRevision: first.revision },
    agent,
  )
  assert.equal(second.nextOffset, 0)
  assert.equal(first.text + second.text, "## My notes\n" + long.notes + "\n\n## Summary\n" + long.summary)
  assert.equal((await call("searchMeetings", { query: "RÉSUMÉ" }, agent)).matches[0].id, long.id)
  console.log("PASS Unicode title lookup and split-page emoji")
  const summary = await call("summarize", { meeting: replacement })
  const answer = await call("askMeeting", { meeting: replacement, question: "Who attended? Only the name." })
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /## Highlights/)
  assert.match(prompts[1], /Who attended/)
  if (live) {
    assert.match(summary, /green/i)
    assert.match(answer, /^Alex[.!]?$/i)
    console.log("PASS real local Qwen through Blood and workerd, green in summary, answer:", answer.slice(0, 80))
  } else console.log("PASS model prompts and deterministic fixture round trip")
  console.log("PASS all nine operations on workerd")
})
