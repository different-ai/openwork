import type { AutomationRunPromptProps } from "@/components/chat/message-list-provider"

import { isAutomationPrompt } from "./automation-prompt"
import { SessionAutomationRunCard } from "./session-automation-run-card"
import { useSessionAutomationRun } from "./use-session-automation-run"

export function SessionAutomationPrompt({ workspaceId, sessionId, sessionTitle, message, children }: AutomationRunPromptProps) {
  const receipt = useSessionAutomationRun({ workspaceId, sessionId, sessionTitle })
  if (!receipt || !isAutomationPrompt(message, receipt)) return children
  return (
    <div data-message-id={message.id} className="mx-auto w-full max-w-3xl px-2 md:px-10">
      <SessionAutomationRunCard receipt={receipt} />
    </div>
  )
}
