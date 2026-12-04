import { afterEach, expect, test } from "bun:test"
import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter"

const owner = "ses_parent"
const unrelated = "ses_other"
const common = { sessionID: owner, status: "running", time: { started: 1000 } }
const jobs = [
  { ...common, id: "cm_script", kind: "codemode", title: "Code Mode script" },
  { ...common, id: "sh_render", kind: "shell", command: "render", shellID: "sh_render" },
  { ...common, id: "job_img", kind: "image", path: "diagram.png" },
  { ...common, id: "job_video", kind: "video", path: "demo.mp4" },
  { ...common, id: "ses_helper", kind: "subagent", childSessionID: "ses_helper", agent: "general", description: "Review notes" },
]
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function engine() {
  const requests: Request[] = []
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (request: Request) => {
    requests.push(request)
    return request.method === "GET" ? Response.json({ data: [
      ...jobs, { ...jobs[0], sessionID: unrelated, id: "cm_other" }, { ...jobs[0], id: "cm_done", status: "completed" },
    ] }) : new Response(null, { status: 204 })
  } })
  return { client: createClientV2("http://localhost/w/ws/opencode2", "/workspace", {}), requests }
}

test("the composer can recover every running job kind belonging to the open chat", async () => {
  const { client, requests } = engine()
  expect((await client.listRunningJobs(owner)).data?.map(job => job.id)).toEqual(jobs.map(job => job.id))
  expect(new URL(requests[0]!.url).searchParams.get("sessionID")).toBe(owner)
  expect(new URL(requests[0]!.url).searchParams.get("status")).toBe("running")
})

test("job start and completion events refresh their owning session", () => {
  for (const status of ["running", "completed"]) {
    expect(translateV2Event({ type: "experimental.job.updated", data: { info: { ...jobs[0], status } } }, createV2EventTranslationState()))
      .toEqual([{ type: "experimental.job.updated", properties: { sessionID: owner } }])
  }
})

test("stopping a script verifies its owner and cancels only that job", async () => {
  const { client, requests } = engine()
  await expect(client.cancelRunningJob(owner, "cm_other")).rejects.toThrow()
  expect(requests.map(request => request.method)).toEqual(["GET"])
  expect((await client.cancelRunningJob(owner, "cm_script")).response.status).toBe(204)
  expect(requests.map(request => request.method)).toEqual(["GET", "GET", "POST"])
  expect(new URL(requests[2]!.url).pathname).toEndWith("/api/experimental/job/cm_script/cancel")
})
