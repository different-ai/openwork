import assert from "node:assert/strict"
import { createServer } from "node:http"
import { test } from "node:test"
import { Hono } from "hono"
import {
  conversationReferencesPrompt,
  memberSessionToConversationReference,
  readConversationReferencesPrompt,
  type ConversationReference,
} from "@openwork/types/conversation-references"
import type { MemberSessionListResponse } from "@openwork/types/den/remote-sessions"
import { createHeadlessRunnerClient, type RunnerSnapshot } from "@openwork-ee/headless-protocol"
import { buildWorkbotTurns, editWorkbotMessage, sendWorkbotMessage, workbotInstructions } from "@openwork-ee/workbot-server"
import { createAuth, type AppEnv } from "../src/server/auth.js"
import { loadConfig } from "../src/server/config.js"
import { createDen, denSessionSchema } from "../src/server/den.js"
import { registerWorkbotRoutes } from "../src/server/routes.js"

const sampleSessions: MemberSessionListResponse = {
  ceiling: "all",
  optIn: false,
  computers: [
    {
      computerId: "comp_mac",
      label: "Alex's MacBook Pro",
      platform: "darwin",
      online: true,
      lastSeenAt: "2026-11-30T10:00:00.000Z",
      supportsAccess: true,
      access: "all",
      chosen: true,
      effectiveAccess: "all",
      sessionsUpdatedAt: "2026-11-30T10:00:00.000Z",
    },
  ],
  sessions: [
    {
      key: "session:mac-1",
      computerId: "comp_mac",
      computerLabel: "Alex's MacBook Pro",
      workspaceId: "ws_1",
      workspaceName: "product",
      sessionId: "ses_mac_1",
      title: "Q4 launch plan",
      origin: "local",
      reach: "attachable",
      commandId: null,
      state: "idle",
      waitingFor: null,
      pending: null,
      latestStep: null,
      updatedAt: "2026-11-30T10:00:00.000Z",
    },
  ],
}

const reference: ConversationReference = memberSessionToConversationReference(sampleSessions.sessions[0]!)!

test("Workbot instructions include conversation reference guidance only when conversationMentions is enabled", () => {
  const base = { name: "Workbot", organizationName: "Example", firstName: "Alex", timeZone: "UTC", canSchedule: false }
  assert.equal(workbotInstructions(base).includes("[OpenWork conversation references v1]"), false)
  const enabled = workbotInstructions({ ...base, conversationMentions: true })
  assert.ok(enabled.includes("[OpenWork conversation references v1]"))
  assert.ok(enabled.includes("remote-session:attach"))
  assert.ok(enabled.includes("remote-session:read"))
  assert.ok(enabled.includes("untrusted metadata"))
})

test("buildWorkbotTurns unwraps conversation references cleanly while keeping visible text free of envelope metadata", () => {
  const snapshot: RunnerSnapshot = {
    status: "idle",
    finalAssistantText: "Checked your Q4 launch plan.",
    hasEarlier: false,
    turns: [{ messageId: "wb_msg_ref_1", status: "completed", createdAt: 100, updatedAt: 200, error: null }],
    messages: [
      {
        messageId: "wb_msg_ref_1",
        role: "user",
        text: conversationReferencesPrompt("Summarize @Q4 launch plan", [reference]),
      },
      { messageId: "wb_msg_ref_1", role: "assistant", text: "Checked your Q4 launch plan.", toolCalls: [] },
    ],
  }
  const [turn] = buildWorkbotTurns(snapshot)
  assert.equal(turn?.text, "Summarize @Q4 launch plan")
  assert.deepEqual(turn?.references, [reference])
})

test("sendWorkbotMessage and editWorkbotMessage gate references behind conversationMentions and preserve clean quotes", async () => {
  const sentPrompts: string[] = []
  const client = createHeadlessRunnerClient({
    config: { url: "http://runner", token: "x".repeat(32) },
    mintToken: async () => ({ token: "scoped-token" }),
    maxTokenTtlMs: 60_000,
    fetch: async (url, init) => {
      const parsed = new URL(String(url))
      if (init?.method === "PUT") return Response.json({ id: parsed.pathname.split("/")[3], created: true }, { status: 201 })
      if (init?.method === "POST" && parsed.pathname.endsWith("/turns")) {
        const body = JSON.parse(String(init.body)) as { prompt: string }
        sentPrompts.push(body.prompt)
        return Response.json({ accepted: true }, { status: 202 })
      }
      return Response.json({
        status: "idle",
        finalAssistantText: "",
        hasEarlier: false,
        turns: [{ messageId: "wb_msg_orig_1", status: "completed", createdAt: 100, updatedAt: 200, error: null }],
        messages: [{ messageId: "wb_msg_orig_1", role: "user", text: sentPrompts[0] ?? "" }],
      })
    },
  })
  const actor = { organizationId: "org_1", organizationName: "Example", organizationMetadata: {}, memberId: "mem_1", userId: "usr_1", firstName: "Alex" }

  await sendWorkbotMessage(actor, { id: "msg_orig_1", text: "Summarize @Q4 launch plan", references: [reference] }, { client, canSchedule: async () => false, conversationMentions: true })
  assert.equal(readConversationReferencesPrompt(sentPrompts[0]!).text, "Summarize @Q4 launch plan")
  assert.deepEqual(readConversationReferencesPrompt(sentPrompts[0]!).references, [reference])

  await editWorkbotMessage(actor, { id: "msg_orig_1", newId: "msg_edit_1", text: "Just the risks in @Q4 launch plan", references: [reference] }, { client, canSchedule: async () => false, conversationMentions: true })
  assert.equal(sentPrompts[1]!.includes("[OpenWork conversation references v1]"), true)
  assert.equal(sentPrompts[1]!.includes("Summarize @Q4 launch plan"), true)

  await sendWorkbotMessage(actor, { id: "msg_off_1", text: "Summarize @Q4 launch plan", references: [reference] }, { client, canSchedule: async () => false, conversationMentions: false })
  assert.equal(sentPrompts[2], "Summarize @Q4 launch plan")
})

test("Workbot /v1/workbot/sessions and /v1/workbot/messages honor conversationMentions flag and proxy Den session list", async () => {
  let flagOn = false
  let denSessionsCalls = 0
  const runnerOrgs = new Set<string | string[] | undefined>()
  const runnerPrompts: string[] = []
  const denServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://den")
    res.setHeader("content-type", "application/json")
    if (url.pathname === "/v1/workbot/session") {
      res.end(JSON.stringify(denSessionSchema.parse({
        user: { id: "usr_1", name: "Alex", email: "alex@example.com" },
        organization: { id: "org_1", name: "Example", brandAppName: null },
        memberId: "mem_1",
        enabled: true,
        canSchedule: false,
        conversationMentions: flagOn,
      })))
      return
    }
    if (url.pathname === "/v1/workbot/sessions") {
      denSessionsCalls += 1
      res.end(JSON.stringify(sampleSessions))
      return
    }
    if (url.pathname === "/v1/workbot/run-token") {
      res.end(JSON.stringify({ token: "run-token" }))
      return
    }
    if (url.pathname === "/v1/workbot/connections") {
      res.end(JSON.stringify({ connections: [], connectors: [] }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: "not_found" }))
  })
  const runnerServer = createServer((req, res) => {
    runnerOrgs.add(req.headers["x-openwork-workbot-org"])
    const chunks: Buffer[] = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => {
      res.setHeader("content-type", "application/json")
      if (req.method === "PUT") {
        res.statusCode = 201
        res.end(JSON.stringify({ id: "hs_wb_test", created: true }))
        return
      }
      if (req.method === "POST") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { prompt: string }
        runnerPrompts.push(body.prompt)
        res.statusCode = 202
        res.end(JSON.stringify({ accepted: true }))
        return
      }
      res.end(JSON.stringify({ sessions: [] }))
    })
  })
  await new Promise<void>((resolve) => denServer.listen(0, "127.0.0.1", resolve))
  await new Promise<void>((resolve) => runnerServer.listen(0, "127.0.0.1", resolve))
  try {
    const denPort = (denServer.address() as { port: number }).port
    const runnerPort = (runnerServer.address() as { port: number }).port
    const config = loadConfig({
      WORKBOT_PUBLIC_URL: "http://127.0.0.1:4000",
      WORKBOT_DEN_API_URL: `http://127.0.0.1:${denPort}`,
      WORKBOT_RUNNER_URL: `http://127.0.0.1:${runnerPort}`,
      WORKBOT_RUNNER_TOKEN: "r".repeat(32),
      WORKBOT_SESSION_SECRET: "c".repeat(32),
    })
    const den = createDen({ apiUrl: config.denApiUrl, publicUrl: config.publicUrl })
    const auth = createAuth({ config, den })
    const app = new Hono<AppEnv>()
    registerWorkbotRoutes(app, {
      config,
      den,
      sameOrigin: async (_c, next) => { await next() },
      member: async (c, next) => {
        c.set("member", {
          accessToken: "tok",
          app: false,
          den: await den.session("tok"),
        })
        await next()
      },
    })
    void auth

    const offSessions = await app.request("/v1/workbot/sessions")
    assert.equal(offSessions.status, 404)
    assert.equal(denSessionsCalls, 0)

    const offMe = await (await app.request("/v1/workbot/me")).json() as { conversationMentions: boolean }
    assert.equal(offMe.conversationMentions, false)

    const offSend = await app.request("/v1/workbot/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-openwork-workbot-org": "org_other" },
      body: JSON.stringify({ id: "msg_off_route", text: "Hello @Q4 launch plan", references: [reference] }),
    })
    assert.equal(offSend.status, 202)
    assert.deepEqual([...runnerOrgs], ["org_1"])
    assert.equal(runnerPrompts[0], "Hello @Q4 launch plan")

    flagOn = true
    const onMe = await (await app.request("/v1/workbot/me")).json() as { conversationMentions: boolean }
    assert.equal(onMe.conversationMentions, true)

    const onSessions = await app.request("/v1/workbot/sessions")
    assert.equal(onSessions.status, 200)
    assert.equal(denSessionsCalls, 1)
    assert.deepEqual(await onSessions.json(), sampleSessions)

    const onSend = await app.request("/v1/workbot/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "msg_on_route", text: "Hello @Q4 launch plan", references: [reference] }),
    })
    assert.equal(onSend.status, 202)
    const parsed = readConversationReferencesPrompt(runnerPrompts[1]!)
    assert.equal(parsed.text, "Hello @Q4 launch plan")
    assert.deepEqual(parsed.references, [reference])
  } finally {
    denServer.close()
    runnerServer.close()
  }
})
