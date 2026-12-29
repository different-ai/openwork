import { create } from "zustand"

import type { ChatToolReconnectAction } from "./error-attribution"
import type { ChatConnectionDecisionBinding, ChatConnectionDecisionResponse } from "@/react-app/domains/session/surface/mcp-chat-reconnect"
import { t } from "@/i18n"

export type ChatMcpReconnectPhase =
  | "ready"
  | "opening"
  | "authorization_opened"
  | "connected"
  | "failed"
  | "skipped"

export type ChatMcpReconnectRecord = {
  phase: ChatMcpReconnectPhase
  error: string | null
  authorizeUrl: string | null
  responseSubmitted?: boolean
}

export type ChatMcpReconnectAttempt = {
  id: number
  phase: "opening" | "authorization_opened"
  authorizeUrl: string | null
}

type ChatMcpReconnectStore = {
  records: Record<string, ChatMcpReconnectRecord>
  attempts: Record<string, ChatMcpReconnectAttempt>
  setRecord: (key: string, record: ChatMcpReconnectRecord) => void
  setAttempt: (connectionKey: string, attempt: ChatMcpReconnectAttempt | null) => void
  settleAttempt: (connectionKey: string, keys: readonly string[], record: ChatMcpReconnectRecord) => void
  reset: () => void
}

const READY_RECORD: ChatMcpReconnectRecord = { phase: "ready", error: null, authorizeUrl: null }

export function chatMcpReconnectKey(toolCallId: string, connectionId: string, scope = ""): string {
  return JSON.stringify([scope, toolCallId, connectionId])
}

export function chatMcpConnectionKey(connectionId: string, scope = ""): string {
  return JSON.stringify([scope, connectionId])
}

function withoutAttempt(attempts: Record<string, ChatMcpReconnectAttempt>, connectionKey: string) {
  return Object.fromEntries(Object.entries(attempts).filter(([key]) => key !== connectionKey))
}

export const useChatMcpReconnectStore = create<ChatMcpReconnectStore>((set) => ({
  records: {},
  attempts: {},
  setRecord: (key, record) => set((state) => ({
    records: { ...state.records, [key]: { ...state.records[key], ...record } },
  })),
  setAttempt: (connectionKey, attempt) => set((state) => ({
    attempts: attempt ? { ...state.attempts, [connectionKey]: attempt } : withoutAttempt(state.attempts, connectionKey),
  })),
  settleAttempt: (connectionKey, keys, record) => set((state) => ({
    attempts: withoutAttempt(state.attempts, connectionKey),
    records: {
      ...state.records,
      ...Object.fromEntries(keys.flatMap((key) => {
        const phase = state.records[key]?.phase
        return phase === "skipped" || phase === "connected" ? [] : [[key, { ...state.records[key], ...record }]]
      })),
    },
  })),
  reset: () => set({ records: {}, attempts: {} }),
}))

export function effectiveChatMcpReconnectRecord(
  state: Pick<ChatMcpReconnectStore, "records" | "attempts">,
  key: string,
  connectionKey: string,
): ChatMcpReconnectRecord {
  const own = state.records[key]
  if (own?.phase === "connected" || own?.phase === "skipped") return own
  const attempt = state.attempts[connectionKey]
  if (attempt) return { ...own, phase: attempt.phase, error: null, authorizeUrl: attempt.authorizeUrl }
  return own ?? READY_RECORD
}

export function chatMcpReconnectRecord(key: string, connectionKey?: string): ChatMcpReconnectRecord {
  const state = useChatMcpReconnectStore.getState()
  return connectionKey ? effectiveChatMcpReconnectRecord(state, key, connectionKey) : state.records[key] ?? READY_RECORD
}

export async function respondChatConnectionDecision(
  key: string,
  binding: ChatConnectionDecisionBinding,
  response: ChatConnectionDecisionResponse,
): Promise<boolean> {
  const request = binding.request
  if (key !== chatMcpReconnectKey(request.toolCallId, request.connectionId, request.owner)) return false
  const record = chatMcpReconnectRecord(key)
  if (record.responseSubmitted || !binding.isPending()) return false
  useChatMcpReconnectStore.getState().setRecord(key, { ...record, responseSubmitted: true })
  try {
    await binding.respond(response)
    return true
  } catch (error) {
    useChatMcpReconnectStore.getState().setRecord(key, { ...chatMcpReconnectRecord(key), responseSubmitted: false })
    throw error
  }
}

export type ChatMcpReconnectPresentation = {
  badgeLabel: string
  buttonLabel: string
  disabled: boolean
}

export function chatMcpReconnectPresentation(
  action: ChatToolReconnectAction,
  phase: ChatMcpReconnectPhase,
): ChatMcpReconnectPresentation {
  switch (phase) {
    case "opening":
      return { badgeLabel: t("chat.opening_sign_in"), buttonLabel: t("common.opening"), disabled: true }
    case "authorization_opened":
      return { badgeLabel: t("chat.finish_sign_in_in_your_browser"), buttonLabel: t("chat.open_sign_in_again"), disabled: false }
    case "connected":
      return { badgeLabel: t("chat.connected", { connection_name: action.connectionName }), buttonLabel: t("composer.computer_picker_tooltip_connected"), disabled: true }
    case "skipped":
      return { badgeLabel: t("chat.skipped_2", { connection_name: action.connectionName }), buttonLabel: t("connect.diagnostics_probe_status_skipped"), disabled: true }
    case "failed":
      return { badgeLabel: t("chat.sign_in_could_not_finish", { connection_name: action.connectionName }), buttonLabel: t("common.authenticate"), disabled: false }
    default:
      return { badgeLabel: t("chat.authenticate_to_continue", { connection_name: action.connectionName }), buttonLabel: t("common.authenticate"), disabled: false }
  }
}
