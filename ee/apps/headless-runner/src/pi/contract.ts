import type { Extension, Storage } from "@earendil-works/pi-durable"
import type { Models } from "@earendil-works/pi-ai/models"
import type { HeadlessModelAccess } from "@openwork-ee/headless-protocol"
import { z } from "zod"
import type { SessionEvents } from "../events.js"
import type { McpConnector, ToolSession } from "../mcp.js"
import type { ModelClient } from "../model.js"
import type { SendInput, SendResult } from "../runner.js"
import type { SavedFiles } from "../saved-files.js"
import type { SelfResume } from "../self-resume.js"
import type { Session, Store } from "../store.js"
import type { SessionComputer, ToolSpec } from "../types.js"

export const PI_ENGINE = "pi-durable"
export const engineSchema = z.enum([PI_ENGINE])
export type EngineName = z.infer<typeof engineSchema>

export const PI_PROVIDER = "openwork"

export type PiCredentials = {
  agentChatToken: string
  modelApiKey?: string
  modelAccess?: HeadlessModelAccess
  resumeGrant?: string
}

export type PiWake = { active: boolean; at?: number }

export type PiStorageHost = {
  open(sessionId: string): Promise<Storage>
  destroy(sessionId: string): Promise<void>
  externalWake?: (sessionId: string, wake: PiWake) => void | Promise<void>
  storageFailed?: (sessionId: string, error: unknown) => void
}

export type PiModelCall = { client: ModelClient; apiKey: string; model: string }

export type PiModelFailure = { code: string; detail?: string; retryable: boolean }

export type PiModelsInput = {
  resolve(): PiModelCall | null
  contextWindow: number
  maxOutputTokens: number
  onFailure?(failure: PiModelFailure): void
  onAnswered?(model: string): void
  onText?(delta: string): void
  onReset?(): void
}

export type PiModels = { models: Models; model: { provider: typeof PI_PROVIDER; modelId: string } }

export type PiToolsInput = {
  session: Session
  store: Store
  mcpTools: ToolSpec[]
  mcp(): ToolSession | null
  files?: SavedFiles
  computer?: SessionComputer
}

export type PiTools = { extension: Extension; specs: ToolSpec[] }

export type PiEngineOptions = {
  store: Store
  host: PiStorageHost
  model: ModelClient
  modelForAccess?: (access: HeadlessModelAccess) => ModelClient
  defaultModel: string
  defaultModelApiKey?: string
  agentChatMcp?: McpConnector
  files?: SavedFiles
  computer?: SessionComputer
  events?: SessionEvents
  resume?: SelfResume
  limits: { maxSteps: number; contextCharBudget: number; maxOutputTokens?: number }
  idleGraceMs?: number
  now?: () => number
}

export type PiSignalInput = { sessionId: string; callId: string; allow: boolean }
export type PiSignalResult = "delivered" | "duplicate" | "closed" | "not_found" | "invalid"

export type Engine = {
  owns(sessionId: string): boolean
  send(input: SendInput): Promise<SendResult>
  abort(sessionId: string, messageId?: string): Promise<boolean>
  deleteSession(sessionId: string): Promise<void>
  recover(): Promise<void>
  nextWakeAt(): number | null
  wake(): Promise<void>
  idle(): Promise<void>
  shutdown(): Promise<void>
  signal?(input: PiSignalInput): Promise<PiSignalResult>
}
