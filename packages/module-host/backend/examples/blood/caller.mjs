import { workerdBackend } from "../../transports.mjs"
import { describeBackend, validated } from "../../contract.mjs"

export default {
  async test(controller, env) {
    const backend = workerdBackend({ service: env.BACKEND, token: env.TOKEN })
    const { descriptor, digest } = await describeBackend(backend)
    if (digest !== env.DIGEST) throw Error("Incorrect digest")
    const { protocol, id, revision, functions } = descriptor
    const user = {
      organizationId: "test",
      memberId: "member",
      actorId: "member",
      installationId: "instance",
      kind: "person",
    }
    const agent = { ...user, actorId: "chat", kind: "agent" }
    async function invoke(name, input, actor) {
      const fn = functions.find((f) => f.name === name)
      const call = {
        protocol,
        id,
        revision,
        name,
        actor,
        requestId: crypto.randomUUID(),
        permissions: fn.permissions,
        input: validated(fn.input, input),
      }
      return validated(fn.output, await backend.invoke(call), true)
    }
    const meeting = {
      id: "draft",
      title: "Draft review",
      date: "Demo",
      folder: "Test",
      duration: "",
      notes: "First",
      summary: "",
      star: false,
      lines: [],
      done: [],
      people: [],
    }
    await invoke("saveMeeting", { meeting, revision: 0 }, user)
    const hit = (await invoke("searchMeetings", { query: "Draft" }, agent)).matches[0]
    if (hit.id !== meeting.id) throw Error("Search failed")
    await invoke("saveMeeting", { meeting: { ...meeting, notes: "Updated after discovery" }, revision: 1 }, user)
    const latest = await invoke("getMeeting", { id: hit.id }, agent)
    if (latest.revision !== 2 || !latest.text.includes("Updated after discovery")) throw Error("Stale data")
    let denied = false
    try {
      await invoke("saveMeeting", { meeting, revision: 2 }, agent)
    } catch (e) {
      denied = e.code === "backend_failed"
    }
    if (!denied) throw Error("Expected agent write denial")
    console.log("PASS workerd service binding to Blood, SQLite edits, latest read and agent denial")
  },
}
