import assert from "node:assert/strict"
import { test } from "node:test"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createWorkbot, type WorkbotActor } from "../src/service.js"

const actor: WorkbotActor = {
  organizationId: "org_example", organizationName: "Example", organizationMetadata: null,
  memberId: "member_example", userId: "user_example", firstName: "Alex",
}
const sideChat = "sidechat00000001"

test("Workbot applies the document delivery guidance in main and side chats only while visual review is on", async () => {
  const settings = new Map<string, { instructions: string; officeVisualReview?: boolean }>()
  const client = createHeadlessRunnerClient({
    config: { url: "http://runner.test", token: "x".repeat(32) },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (init?.method === "PUT" && typeof init.body === "string") {
        const body = JSON.parse(init.body)
        settings.set(body.ref, body)
        return Response.json({ id: url.pathname.split("/").at(-1) }, { status: 201 })
      }
      if (url.pathname === "/v1/sessions") return Response.json({ sessions: [] })
      return Response.json({ error: "unknown_session" }, { status: 404 })
    },
  })

  const original = new Map<string, string>()
  for (const flag of [undefined, true, false]) {
    settings.clear()
    await createWorkbot({ client, canSchedule: async () => false, officeVisualReview: flag }).ensureComputer(actor, sideChat)
    assert.deepEqual([...settings.keys()], ["main", sideChat])
    for (const [ref, { instructions, officeVisualReview }] of settings) {
      assert.equal(officeVisualReview, flag)
      if (flag === undefined) {
        original.set(ref, instructions)
        assert.match(instructions, /Build an artifact .* wants something reusable, shareable, or connected/)
        assert.doesNotMatch(instructions, /saved Markdown document by default/)
      } else if (flag === false) {
        assert.equal(instructions, original.get(ref), "turning off the flag restores the original instructions")
      } else {
        assert.match(instructions, /saved Markdown document by default/)
        assert.match(instructions, /specific format or destination takes precedence/)
        assert.match(instructions, /Keep short answers.*inline/)
        assert.match(instructions, /write_file.*H1.*save_file.*friendly display name/)
        assert.match(instructions, /background task must complete the save/)
        assert.match(instructions, /use the actual app.*work from the real file or resource/)
        assert.match(instructions, /editable \.pptx files with native text/)
        assert.match(instructions, /After a successful save.*human-readable title.*point to the card/)
        assert.match(instructions, /Do not expose file paths or invent links.*real link confirmed by the app/)
      }
    }
  }
})
