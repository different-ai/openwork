import { skipToken, useQuery } from "@tanstack/react-query"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"

import { SessionHeaderComputerContent } from "../surface/composer/session-computer-header"
import { statusKey } from "../sync/session-sync"
import { CloudChatApprovalMenu } from "./cloud-chat-approval-menu"
import { CloudChatComputerPicker, useCloudChatComputerSelection } from "./cloud-chat-computer-picker"

export function CloudWorkspaceRunControls({ workspaceId, sessionId, organizationId }: {
  workspaceId: string
  sessionId: string
  organizationId: string
}) {
  const selection = useCloudChatComputerSelection(sessionId, organizationId)
  const { data: status } = useQuery<SessionStatus>({ queryKey: statusKey(workspaceId, sessionId), queryFn: skipToken })
  return (
    <>
      <SessionHeaderComputerContent>
        <CloudChatComputerPicker selection={selection} busy={status !== undefined && status.type !== "idle"} unreachable={false} />
      </SessionHeaderComputerContent>
      <CloudChatApprovalMenu selection={selection} />
    </>
  )
}
