import assert from "node:assert/strict"
import { test } from "node:test"
import { cloudAgentHost } from "./agent-host.mjs"

const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:1234", OPENWORK_CHAT_DEN_TOKEN: "fixture-token" }
const signal = new AbortController().signal
const skill = { name: "fixture", capability: "skill:fixture", description: "A fixture skill" }
const file = { path: "references/guide.md", size: 5 }

test("Cloud host exposes only Library methods and sends only the expected callback inputs", async () => {
  const requests = []
  const host = cloudAgentHost(env, "org_fixture:usr_fixture", { fetcher: async (url, init) => {
    assert.equal(url, `${env.OPENWORK_CHAT_DEN_URL}/v1/internal/cloud-chats/skills`)
    assert.equal(init.headers["x-openwork-chat-owner"], "org_fixture:usr_fixture")
    const input = JSON.parse(init.body)
    requests.push(input)
    if (input.action === "list") return Response.json({ skills: [skill] })
    if (input.name === "missing") return new Response(null, { status: 404 })
    return Response.json({ name: skill.name, content: "guide", files: [file] })
  } })
  assert.deepEqual(Object.keys(host).sort(), ["listSkills", "readSkill"])
  assert.deepEqual(await host.listSkills({ query: "fixture", action: "unused" }, signal), [skill])
  assert.deepEqual(await host.readSkill({ name: skill.capability, file: file.path }, signal), { name: "fixture", content: "guide", files: [file] })
  assert.equal(await host.readSkill({ name: "missing" }, signal), null)
  assert.deepEqual(requests, [
    { action: "list", query: "fixture" },
    { action: "get", name: skill.capability, file: file.path },
    { action: "get", name: "missing" },
  ])
})
