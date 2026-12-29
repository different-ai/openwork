import { createHash, timingSafeEqual } from "node:crypto"
import { exchangeChat, hostChatExchange, RelayError } from "./terminal-chat.js"
import type { ChatJob, ChatRequest, HostChat, StoredChat } from "./terminal-schema.js"

export { RelayError } from "./terminal-chat.js"

export const TERMINAL_LEASE_MS = 15_000
const ATTACHMENT_MS = 5_000
const COMMAND_LIMIT = 64
const OUTPUT_CHUNK_LIMIT = 64
const OUTPUT_UNIT_LIMIT = 128 * 1024
const REPLAY_CHUNK_LIMIT = 16

type OutputChunk = { seq: number; data: string }

export type Command = {
  seq: number
  type: "open" | "input" | "resize" | "close"
  data?: string
  cols?: number
  rows?: number
}

export type HostRequest = {
  code: string
  ack: number
  output?: OutputChunk
  stop?: boolean
  renew?: boolean
  chat?: HostChat
}

export type ClientRequest = {
  computerId: string
  code: string
  after: number
  action?: Command["type"] | "detach"
  data?: string
  cols?: number
  rows?: number
}

export type RelayState = {
  codeHash: string
  expiresAt: number
  attachedUntil: number | null
  commandSeq: number
  deliveredThrough: number
  commands: Command[]
  outputSeq: number
  output: OutputChunk[]
  chat?: StoredChat
}

type HostResponse = {
  commands: Command[]
  attached: boolean
  chatJob?: ChatJob | null
  chatJobs?: ChatJob[]
}

export function isLive(state: RelayState | null, now: number): state is RelayState {
  return state !== null && state.expiresAt > now
}

function hashCode(code: string) {
  return createHash("sha256").update(code).digest()
}

function requireCode(state: RelayState, code: string) {
  const expected = Buffer.from(state.codeHash, "hex")
  const actual = hashCode(code)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new RelayError(403, "The terminal access code is incorrect.")
  }
}

function appendOutput(output: OutputChunk[], { seq, data }: OutputChunk) {
  const chunks = [...output, { seq, data }]
  let units = chunks.reduce((total, chunk) => total + chunk.data.length, 0)
  let first = 0
  while (chunks.length - first > OUTPUT_CHUNK_LIMIT || units > OUTPUT_UNIT_LIMIT) {
    units -= chunks[first].data.length
    first += 1
  }
  return chunks.slice(first)
}

export function hostExchange(state: RelayState | null, request: HostRequest, now: number): {
  state: RelayState | null
  response: HostResponse
} {
  const live = isLive(state, now) ? state : null
  if (live) requireCode(live, request.code)
  const idle = { commands: [], attached: false }
  if (request.stop) return { state: null, response: request.chat ? { ...idle, chatJob: null } : idle }

  const expiresAt = now + TERMINAL_LEASE_MS
  if (!live) {
    if (request.renew || request.ack !== 0 || request.output) throw new RelayError(410, "The terminal share has expired.")
    const { chat, chatJob } = hostChatExchange(undefined, request.chat, now)
    return {
      state: {
        codeHash: hashCode(request.code).toString("hex"),
        expiresAt,
        attachedUntil: null,
        commandSeq: 0,
        deliveredThrough: 0,
        commands: [],
        outputSeq: 0,
        output: [],
        ...(chat && { chat }),
      },
      response: request.chat ? { ...idle, chatJob } : idle,
    }
  }

  if (request.ack > live.deliveredThrough) throw new RelayError(409, "Terminal command acknowledgement is out of sequence.")
  const commands = live.commands.filter(({ seq }) => seq > request.ack)

  let { outputSeq, output } = live
  if (request.output && request.output.seq > outputSeq) {
    if (request.output.seq !== outputSeq + 1) throw new RelayError(409, "Terminal output is out of sequence.")
    outputSeq = request.output.seq
    output = appendOutput(output, request.output)
  }

  const { chat, chatJob, chatJobs } = hostChatExchange(live.chat, request.chat, now)
  const attached = live.attachedUntil !== null && live.attachedUntil > now
  return {
    state: { ...live, expiresAt, commands, deliveredThrough: live.commandSeq, outputSeq, output, ...(chat && { chat }) },
    response: request.chat ? { commands, attached, chatJob, ...(chatJobs && { chatJobs }) } : { commands, attached },
  }
}

export function chatExchange(state: RelayState | null, sourceId: string, request: ChatRequest, now: number) {
  if (!isLive(state, now)) throw new RelayError(410, "This computer is no longer sharing a terminal.")
  const { chat, ...result } = exchangeChat(state.chat, sourceId, request, now)
  return { state: { ...state, chat }, ...result }
}

function queueCommand(state: RelayState, request: ClientRequest): Command[] {
  const { action, data, cols, rows } = request
  if (!action || action === "detach") return state.commands
  if (action === "close" && state.commands.at(-1)?.type === "close") return state.commands

  const limit = action === "close" ? COMMAND_LIMIT : COMMAND_LIMIT - 1
  if (state.commands.length >= limit) throw new RelayError(429, "The terminal command queue is full.")

  const command: Command = { seq: state.commandSeq + 1, type: action }
  if (action === "input" && data !== undefined) command.data = data
  if (action === "open" || action === "resize") {
    if (cols !== undefined) command.cols = cols
    if (rows !== undefined) command.rows = rows
  }
  return [...state.commands, command]
}

export function clientExchange(state: RelayState | null, request: ClientRequest, now: number): {
  state: RelayState
  response: { output: OutputChunk[]; attached: boolean }
} {
  if (!state || !isLive(state, now)) throw new RelayError(410, "This computer is no longer sharing a terminal.")
  requireCode(state, request.code)
  if (request.after > state.outputSeq) throw new RelayError(409, "Terminal output cursor is out of sequence.")

  const attached = request.action !== "detach" && request.action !== "close"
  const commands = queueCommand(state, request)
  return {
    state: {
      ...state,
      attachedUntil: attached ? now + ATTACHMENT_MS : null,
      commandSeq: commands.at(-1)?.seq ?? state.commandSeq,
      commands,
    },
    response: {
      output: state.output.filter(({ seq }) => seq > request.after).slice(0, REPLAY_CHUNK_LIMIT),
      attached,
    },
  }
}
