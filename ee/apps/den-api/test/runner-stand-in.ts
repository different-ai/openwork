import { agentChatProfileSchema, HEADLESS_MAX_PROMPT_CHARS, type RunnerMessage, type RunnerSnapshot, type RunnerTurn } from "@openwork-ee/headless-protocol"
import { z } from "zod"
import { executionSchema, SESSION_ID, turnCredentialsSchema } from "../../headless-runner/src/types.js"
import { field, list, startFakeHttpServer } from "./api/harness.js"

const runnerSessionAdmission = z.object({
  profile: agentChatProfileSchema.optional(),
  owner: z.string().min(1).max(200).optional(),
  engine: z.literal("pi-durable").optional(),
  files: z.boolean().optional(),
  differentlyOrganizationId: z.string().optional(),
  differentlyUserId: z.string().optional(),
  reactions: z.boolean().optional(),
  tasks: z.boolean().optional(),
  documentNavigation: z.boolean().optional(),
  teachingNavigation: z.boolean().optional(),
  sandboxGateway: z.boolean().optional(),
  browserRecovery: z.boolean().optional(),
  autoTitle: z.boolean().optional(),
  memoryOf: z.string().optional(),
  memoryScope: z.literal("owner").optional(),
}).refine(({ profile, owner, engine, files: _files, ...features }) =>
  profile === "agent_chat" ? Boolean(owner) && !Object.values(features).some(Boolean) : !engine,
)

const messageIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
const turnBody = z.object({
  messageId: messageIdSchema,
  prompt: z.string().max(HEADLESS_MAX_PROMPT_CHARS),
  model: z.string().min(1).max(256).optional(),
  credentials: turnCredentialsSchema.default({}),
  attachments: z.array(z.string().regex(/^fl_[a-f0-9]{32}$/)).optional(),
  interrupt: z.boolean().optional(),
  execution: executionSchema.optional(),
}).strict().refine((body) => Boolean(body.prompt.trim() || body.attachments?.length))

type Endpoint = "/mcp/agent" | "/mcp/agent-chat"
type RpcCall = {
  endpoint: Endpoint
  method: "initialize" | "tools/list"
  status: number
  error: string | number | null
  tools: string[]
}
export type McpHandshake = [initialize: RpcCall, toolsList: RpcCall]

type SessionSettings = z.infer<typeof runnerSessionAdmission>
type SessionSettingsObservation = Pick<SessionSettings, "profile" | "owner" | "reactions" | "tasks">
type WireResult = { status: number; error: string | null }
type SessionWrite = WireResult & { method: "POST" | "PUT"; sessionId: string; profile: SessionSettings["profile"] }
type TurnRequest = WireResult & { sessionId: string; messageId: string; resumeGrantPresent: boolean }

type TurnObservation = {
  credentialField: "agentChatToken" | "mcpToken"
  mcpTokenPresent: boolean
  session: SessionSettingsObservation & { id: string }
  connection: McpHandshake
  probes: Record<Endpoint, McpHandshake>
  outcome: Pick<RunnerTurn, "status" | "error">
  reprobeChat: () => Promise<McpHandshake>
}

async function statelessMcpHandshake(origin: string, endpoint: Endpoint, token: string | undefined): Promise<McpHandshake> {
  async function call(method: RpcCall["method"], id: number, params: object): Promise<RpcCall> {
    const response = await fetch(new URL(endpoint, origin), {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    })
    const raw = await response.text()
    const data = raw.split("\n").find((line) => line.startsWith("data:"))
    const body: unknown = JSON.parse(data ? data.slice(5) : raw)
    const error = field(body, "error")
    const code = typeof error === "string" ? error : field(error, "code")
    return {
      endpoint, method, status: response.status,
      error: typeof code === "string" || typeof code === "number" ? code : null,
      tools: list(field(body, "result", "tools")).flatMap(({ name }) => typeof name === "string" ? [name] : []),
    }
  }
  const initialize = await call("initialize", 1, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "runner-stand-in", version: "0.0.1" } })
  return [initialize, await call("tools/list", 2, {})]
}

export function mcpAccepted(calls: McpHandshake): boolean {
  return calls.every(({ status, error }) => status === 200 && error === null) && calls[1].tools.length > 0
}

export async function startRunnerStandIn(options: { runnerToken: string; answer: string; denOrigin: () => string }) {
  type Session = SessionSettings & { turns: Map<string, RunnerTurn> }
  const sessions = new Map<string, Session>()
  const observations: TurnObservation[] = []
  const sessionWrites: SessionWrite[] = []
  const turnRequests: TurnRequest[] = []
  let nextId = 0
  let forcedError: string | undefined
  let rejectAgentChatResumeGrants = false
  const server = await startFakeHttpServer(async (request, raw, response) => {
    const url = new URL(request.url ?? "/", "http://runner.test")
    const [, id, action] = /^\/v1\/sessions(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(url.pathname) ?? []
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    }
    if (request.headers.authorization !== `Bearer ${options.runnerToken}`) return reply(401, { error: "unauthorized" })
    const body: unknown = raw ? JSON.parse(raw) : {}
    const session = id ? sessions.get(id) : undefined
    const method = request.method
    if ((method === "POST" && url.pathname === "/v1/sessions") || (method === "PUT" && id && !action)) {
      const sessionId = id ?? `hs_stand_in_${++nextId}`
      if (!SESSION_ID.test(sessionId)) return reply(400, { error: "invalid_session_id" })
      const parsed = runnerSessionAdmission.safeParse(body)
      if (!parsed.success) return reply(400, { error: "invalid_request" })
      const settings = parsed.data
      const write = { method, sessionId, profile: settings.profile } satisfies Omit<SessionWrite, keyof WireResult>
      if (session && (session.profile !== settings.profile || (session.profile === "agent_chat" && session.owner !== settings.owner))) {
        const error = "session_profile_mismatch"
        sessionWrites.push({ ...write, status: 409, error })
        return reply(409, { error })
      }
      sessions.set(sessionId, { ...session, ...settings, turns: session?.turns ?? new Map() })
      const status = session ? 200 : 201
      sessionWrites.push({ ...write, status, error: null })
      return reply(status, { id: sessionId, profile: settings.profile, engine: settings.engine })
    }
    if (!id || !session) return reply(404, { error: "unknown_session" })
    if (request.method === "GET" && !action) {
      const owner = url.searchParams.get("expectedOwner")
      if (owner !== null && session.owner !== owner) return reply(404, { error: "unknown_session" })
      const messageId = url.searchParams.get("messageId")
      const turns = [...session.turns.values()].filter((turn) => messageId === null || turn.messageId === messageId)
      const messages = turns.flatMap((turn): RunnerMessage[] => turn.status === "completed"
        ? [{ role: "assistant", messageId: turn.messageId, text: options.answer, toolCalls: [] }] : [])
      return reply(200, {
        turns, messages, finalAssistantText: messages.length ? options.answer : "", status: "idle",
      } satisfies RunnerSnapshot)
    }
    if (method === "POST" && action === "abort") return reply(200, { accepted: false })
    if (method !== "POST" || action !== "turns") return reply(404, { error: "not_found" })
    const parsed = turnBody.safeParse(body)
    if (!parsed.success) return reply(400, { error: "invalid_request" })
    const { messageId, model, execution, credentials, attachments } = parsed.data
    const { agentChatToken, modelAccess, resumeGrant, ...otherCredentials } = credentials
    const resumeGrantPresent = resumeGrant !== undefined
    const turnReply = (status: number, body: { error: string } | { state: string; turn: RunnerTurn }) => {
      turnRequests.push({ sessionId: id, messageId, resumeGrantPresent, status, error: "error" in body ? body.error : null })
      return reply(status, body)
    }
    const { profile, owner, reactions, tasks } = session
    const agentChat = profile === "agent_chat"
    if (agentChat ? !agentChatToken || Object.values(otherCredentials).some((value) => value !== undefined)
      || execution || (attachments?.length && !session.files) || (rejectAgentChatResumeGrants && resumeGrantPresent) : Boolean(agentChatToken)) {
      return turnReply(400, { error: "invalid_agent_chat_turn" })
    }
    const existing = session.turns.get(messageId)
    if (existing) return turnReply(202, { state: "already_present", turn: existing })
    if (modelAccess && !model) return turnReply(400, { error: "model_required" })
    const endpoint = agentChat ? "/mcp/agent-chat" : "/mcp/agent"
    const credentialField = agentChat ? "agentChatToken" : "mcpToken"
    const token = credentials[credentialField]
    const origin = options.denOrigin()
    const connection = await statelessMcpHandshake(origin, endpoint, token)
    const [agent, chat] = await Promise.all([statelessMcpHandshake(origin, "/mcp/agent", token), statelessMcpHandshake(origin, "/mcp/agent-chat", token)])
    const probesBeforeSettlement = { "/mcp/agent": agent, "/mcp/agent-chat": chat }
    const error = forcedError ?? (mcpAccepted(connection) ? null : "mcp_unavailable")
    forcedError = undefined
    const outcome = { status: error ? "failed" : "completed", error }
    const turn = { messageId, model, profile, modelAccessRequired: Boolean(modelAccess), ...outcome } satisfies RunnerTurn
    session.turns.set(messageId, turn)
    observations.push({ credentialField, mcpTokenPresent: credentials.mcpToken !== undefined,
      session: { id, profile, owner, reactions, tasks }, connection, probes: probesBeforeSettlement, outcome,
      reprobeChat: () => statelessMcpHandshake(origin, "/mcp/agent-chat", token),
    })
    return turnReply(202, { state: "accepted", turn })
  })
  return {
    ...server, observations, sessionWrites, turnRequests,
    failNext: (code: string) => { forcedError = code },
    refuseAgentChatResumeGrants: (refuse: boolean) => { rejectAgentChatResumeGrants = refuse },
  }
}
