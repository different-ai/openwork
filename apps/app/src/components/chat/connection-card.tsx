"use client"

import { createContext, useContext, useState, type ReactNode } from "react"
import type { DynamicToolUIPart } from "ai"
import { Braces, Check, Loader2, Lock } from "lucide-react"
import type { ConnectionActionPayload } from "@openwork/types/connection-action-app"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ServiceMark } from "@/components/ui/service-mark"
import { connectionFromChatToolPart } from "@/components/tools/error-attribution"
import { useChatToolReconnect, type ChatToolReconnectCallbacks } from "@/components/tools/use-chat-tool-reconnect"
import type { ConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity"
import { useOptionalMessageList } from "./message-list-provider"
import { t } from "@/i18n"

type ConnectionActionType = NonNullable<ConnectionActionPayload["action"]>["type"]

export type ResolveConnectionCard = (connection: ConnectionActionPayload) => {
  hidden?: boolean
  allowMemberAction?: boolean
  iconUrl?: string
  renderBlocked?: (props: { fallback: ReactNode; dismiss: () => void }) => ReactNode
} | undefined

const ConnectionCardResolverContext = createContext<ResolveConnectionCard | undefined>(undefined)
export const ConnectionCardResolverProvider = ConnectionCardResolverContext.Provider

const ACTION_OWNER = {
  get organization_admin() { return t("chat.your_organization_admin"); },
  get provider_admin() { return t("chat.the_provider_admin"); },
  get network_admin() { return t("chat.your_network_admin"); },
  get openwork() { return t("chat.openwork_support"); },
}

const BLOCKED_VERB: Partial<Record<ConnectionActionType, string>> = {
  get update_credentials() { return t("chat.update_credentials_for"); },
  get fix_network() { return t("chat.restore_network_access_for"); },
  get fix_provider() { return t("chat.restore_provider_access_for"); },
}

function blockedTitle(connection: ConnectionActionPayload): string {
  const verb = (connection.action ? BLOCKED_VERB[connection.action.type] : undefined) ?? t("chat.blocked_verb_configure")
  const name = connection.connectionName
  if (connection.actor === "member") return t("chat.you_must_do", { verb, name })
  const owner = connection.actor ? ACTION_OWNER[connection.actor] : t("chat.the_connection_owner")
  return t("chat.owner_must_do", { owner, verb, name })
}


export function ConnectionCard({ part, callbacks, reconnectCallbacks, reconnectScope, connectorIdentities, allowDiscovery = false, subject }: {
  callbacks?: ChatToolReconnectCallbacks
  part: DynamicToolUIPart
  reconnectCallbacks?: ChatToolReconnectCallbacks
  reconnectScope?: string
  connectorIdentities?: ConnectorToolIdentity[]
  allowDiscovery?: boolean
  subject?: string
}) {
  const messageList = useOptionalMessageList()
  const resolveCard = useContext(ConnectionCardResolverContext)
  const found = connectionFromChatToolPart(part, { allowDiscovery })
  const connection = found?.connection ?? null
  const presentation = connection ? resolveCard?.(connection) : undefined
  const action = connection && presentation?.allowMemberAction !== false && connection.actor === "member" && (connection.action?.type === "connect" || connection.action?.type === "reconnect" || connection.action?.type === "update_credentials")
    ? found?.action ?? null
    : null
  const {
    reconnectState, reconnectError, reconnectBlocked, decisionAvailable,
    responseSubmitted, handleReconnect, handleSkip, handleContinue, handleDismiss,
  } = useChatToolReconnect(part, reconnectCallbacks ?? {
    ...callbacks,
    onReconnect: callbacks?.onReconnect ?? messageList?.onMcpReconnect,
    onReopenAuthorization: callbacks?.onReopenAuthorization ?? messageList?.onMcpReopenAuthorization,
  }, action, reconnectScope, connection?.connectionId)
  const [detailsOpen, setDetailsOpen] = useState(false)
  if (!connection || presentation?.hidden) return null

  const name = connection.connectionName
  const identity = (connectorIdentities ?? messageList?.connectorIdentities ?? []).find(entry => entry.connectionId === connection.connectionId)
  const iconUrl = presentation?.iconUrl ?? identity?.iconUrl
  const readOnly = messageList?.readOnly ?? false
  const skipped = reconnectState === "skipped"
  const connected = reconnectState === "connected" || (reconnectState === "ready" && !decisionAvailable && (
    connection.state === "connected" || (connection.state !== "reauth_required" && identity?.connectedForMe === true)
  ))
  const settled = connected || skipped
  const opening = !settled && reconnectState === "opening"
  const waiting = !settled && reconnectState === "authorization_opened"
  const failed = !settled && reconnectState === "failed"
  const blocked = !settled && !action
  const verb = action?.label ?? t("composer.plus_connect")
  const again = connection.state === "reauth_required"
  const idleTitle = subject && action ? (again ? t("chat.sign_in_to_again_to_use", { name, subject }) : t("chat.sign_in_to_to_use", { name, subject }))
    : decisionAvailable ? t("chat.to_continue", { verb, name }) : `${verb} ${name}`
  const title = skipped ? t("chat.skipped", { name })
    : connected ? action?.credentialKind === "personal_key" ? t("chat.key_saved", { name }) : t("common.connected", { name })
    : blocked ? blockedTitle(connection)
    : opening ? action?.credentialKind === "personal_key" ? (again ? t("chat.replacing_your_key_for", { name }) : t("chat.adding_your_key_for", { name })) : t("chat.signing_in_to", { name })
    : waiting ? t("chat.finish_signing_in_to_in_your_browser", { name })
    : failed ? t("chat.sign_in_didnt_finish", { name })
    : action?.credentialKind === "personal_key" ? (decisionAvailable ? t("chat.for_to_continue", { verb, name }) : t("chat.for", { verb, name }))
    : idleTitle
  const signIn = subject && action?.credentialKind !== "personal_key"
  const decisionLabel = verb === "Reconnect" ? t("automation_card.fix_reconnect", { name }) : t("common.authenticate")
  const primaryLabel = waiting ? t("chat.open_sign_in_again") : failed ? t("common.try_again") : decisionAvailable ? decisionLabel
    : signIn ? again ? t("common.sign_in_again") : t("den.signin_button") : verb
  const actionable = !readOnly && (!settled || decisionAvailable)
  const showDetails = actionable && Boolean(reconnectError)

  const card = (
    <section data-testid="desktop-connection-card" aria-label={t("chat.connection", { name })} aria-live="polite" className="w-full max-w-full self-start text-sm text-foreground">
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-3 px-3 py-1">
        <ServiceMark name={name} iconUrl={iconUrl} />
        <p role={failed ? "alert" : "status"} className="flex min-w-0 flex-1 basis-48 items-center gap-2 font-medium wrap-anywhere">
          {connected ? <Check aria-hidden="true" className="size-4 shrink-0 text-foreground" strokeWidth={1.5} /> : null}
          {blocked ? <Lock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} /> : null}
          <span className="min-w-0">{title}</span>
          {waiting ? <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin text-muted-foreground" strokeWidth={1.5} /> : null}
        </p>
        {actionable ? (
          <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
            {showDetails ? (
              <Tooltip>
                <TooltipTrigger render={(
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    aria-label={t("chat.technical_details_for", { name })}
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen(open => !open)}
                  >
                    <Braces aria-hidden="true" className="size-4" strokeWidth={1.5} />
                  </Button>
                )} />
                <TooltipContent>{t("mcp.technical_details")}</TooltipContent>
              </Tooltip>
            ) : null}
            {settled ? (
              <Button size="sm" disabled={responseSubmitted} onClick={() => void handleContinue()}>{t("extensions.add_picker_continue")}</Button>
            ) : action ? (
              <>
                {decisionAvailable ? <Button variant="ghost" size="sm" disabled={responseSubmitted} onClick={() => void handleSkip()}>{t("question_modal.skip")}</Button> : null}
                <Button variant={waiting ? "ghost" : "default"} size="sm" disabled={reconnectBlocked || opening} onClick={() => void handleReconnect()}>
                  {opening ? <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" strokeWidth={1.5} /> : null}
                  {primaryLabel}
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="sm" disabled={reconnectBlocked} onClick={() => decisionAvailable ? void handleSkip() : handleDismiss()}>{t("question_modal.dismiss")}</Button>
            )}
          </div>
        ) : null}
      </div>
      {showDetails ? (
        <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
          <CollapsibleContent className="px-3 pb-2">
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-break-word font-mono text-xs text-muted-foreground">{reconnectError}</pre>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </section>
  )
  return actionable && blocked && presentation?.renderBlocked
    ? presentation.renderBlocked({ fallback: card, dismiss: handleDismiss })
    : card
}
