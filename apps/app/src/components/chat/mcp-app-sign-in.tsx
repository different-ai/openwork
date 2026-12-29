import { useCallback, useEffect, useState } from "react"
import { connectionActionPayloadSchema, type ConnectionActionPayload } from "@openwork/types/connection-action-app"
import { createDenClient, readDenSettings, type DenExternalMcpConnection } from "@/app/lib/den"
import { cn } from "@/lib/utils"
import { DashboardConnectionCard } from "@/react-app/domains/dashboard/dashboard-connection-card"
import { useOptionalMessageList } from "./message-list-provider"
import { t } from "@/i18n"

const CONNECTION_TOOL_NAME = "openwork-cloud_connection_action"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function launchedApp(result: { structuredContent?: Record<string, unknown> } | null | undefined) {
  const app = result?.structuredContent?.app
  if (!isRecord(app) || !Array.isArray(app.tools)) return null
  return {
    title: typeof app.title === "string" ? app.title : null,
    capabilities: app.tools.flatMap(tool => isRecord(tool) && typeof tool.capability === "string" ? [tool.capability] : []),
  }
}

export function connectionIdsUsedByApp(result: { structuredContent?: Record<string, unknown> } | null | undefined): string[] {
  const ids = (launchedApp(result)?.capabilities ?? []).flatMap((capability) => {
    const match = /^mcp:([^:]+):./.exec(capability)
    return match?.[1] ? [match[1]] : []
  })
  return [...new Set(ids)]
}

export function signInPromptsForConnections(connectionIds: readonly string[], connections: readonly DenExternalMcpConnection[]): ConnectionActionPayload[] {
  return connectionIds.flatMap((connectionId): ConnectionActionPayload[] => {
    const connection = connections.find(item => item.id === connectionId)
    if (!connection) return []
    const base = { schemaVersion: "1" as const, connectionId, connectionName: connection.name }
    if (connection.issuerReviewRequired) {
      return [{ ...base, state: "reauth_required" as const, actor: "organization_admin" as const, action: null,
        message: t("chat.is_blocked_until_an_admin_reviews", { name: connection.name }) }]
    }
    if (connection.credentialMode === "shared") {
      return connection.connected ? [] : [{ ...base, state: "needs_connection" as const, actor: "organization_admin" as const, action: null,
        message: t("chat.is_not_connected_yet", { name: connection.name }) }]
    }
    if (connection.authType !== "oauth") return []
    if (connection.connectedForMe && !(connection.needsReconnect && connection.reconnectActionOwner !== "organization_admin")) return []
    const reconnect = connection.connectedForMe
    return [{
      ...base,
      state: reconnect ? "reauth_required" as const : "needs_connection" as const,
      actor: "member" as const,
      message: reconnect ? t("chat.your_sign_in_expired", { name: connection.name }) : t("chat.you_havent_connected_your_account_yet", { name: connection.name }),
      action: { type: reconnect ? "reconnect" as const : "connect" as const, label: reconnect ? t("common.sign_in_again") : t("den.signin_button"), surface: "openwork_your_connections" as const },
    }]
  })
}

export function signInPromptFromToolResult(result: { isError?: boolean; structuredContent?: unknown } | null | undefined): ConnectionActionPayload | null {
  if (result?.isError !== true) return null
  const parsed = connectionActionPayloadSchema.safeParse(result.structuredContent)
  if (!parsed.success || (parsed.data.state !== "needs_connection" && parsed.data.state !== "reauth_required")) return null
  return parsed.data
}

function withPrompt(prompts: ConnectionActionPayload[], next: ConnectionActionPayload) {
  return prompts.some(prompt => prompt.connectionId === next.connectionId) ? prompts : [...prompts, next]
}

export function useMcpAppSignIn(result: { structuredContent?: Record<string, unknown> } | null | undefined) {
  const [prompts, setPrompts] = useState<ConnectionActionPayload[]>([])
  const connectionIds = connectionIdsUsedByApp(result).join("\n")
  const appTitle = launchedApp(result)?.title ?? null

  useEffect(() => {
    if (!connectionIds) return
    const settings = readDenSettings()
    const token = settings.authToken?.trim() ?? ""
    const organizationId = settings.activeOrgId?.trim() ?? ""
    if (!token || !organizationId) return
    let cancelled = false
    void createDenClient({ baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, token })
      .listMcpConnections(organizationId, "usable")
      .then((connections) => {
        if (cancelled) return
        const found = signInPromptsForConnections(connectionIds.split("\n"), connections)
        if (found.length > 0) setPrompts(current => found.reduce(withPrompt, current))
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [connectionIds])

  const reportToolResult = useCallback((toolResult: { isError?: boolean; structuredContent?: unknown }) => {
    const prompt = signInPromptFromToolResult(toolResult)
    if (prompt) setPrompts(current => withPrompt(current, prompt))
  }, [])
  const signedIn = useCallback((connectionId: string) => {
    setPrompts(current => current.filter(prompt => prompt.connectionId !== connectionId))
  }, [])
  return { prompts, appTitle, reportToolResult, signedIn }
}

export function McpAppSignInPrompts({ prompts, appTitle, scope, className, onSignedIn }: {
  prompts: ConnectionActionPayload[]
  className?: string
  appTitle: string | null
  scope: string
  onSignedIn: (connectionId: string) => void
}) {
  const cachedIdentities = useOptionalMessageList()?.connectorIdentities
  if (prompts.length === 0) return null
  const connectorIdentities = (cachedIdentities ?? []).map(identity => prompts.some(prompt => prompt.connectionId === identity.connectionId)
    ? { ...identity, connectedForMe: false }
    : identity)
  return (
    <div data-testid="mcp-app-sign-in" className={cn("flex flex-col", className)}>
      {prompts.map(prompt => (
        <DashboardConnectionCard key={prompt.connectionId} toolName={CONNECTION_TOOL_NAME}
          toolCallId={`mcp-app-sign-in:${scope}:${prompt.connectionId}`} output={prompt} subject={appTitle ?? t("chat.this_app")} connectorIdentities={connectorIdentities}
          onConnected={() => onSignedIn(prompt.connectionId)} />
      ))}
    </div>
  )
}
