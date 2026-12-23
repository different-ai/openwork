import * as React from "react"
import type { UIMessage } from "ai"
import { ArrowUpRight } from "lucide-react"

import {
  backgroundShellNoticeLabel,
  readBackgroundShellNotice,
  runningBackgroundTasksLabel,
  type BackgroundShellNotice,
} from "@/app/lib/background-shell-tasks"
import { readSubagentNotice, subagentNoticeLabel, type SubagentNotice } from "@/app/lib/subagent-notices"
import { useMessageList } from "@/components/chat/message-list-provider"
import { formatElapsedSeconds } from "@/lib/tool-call-duration"
import { Message } from "@/components/ui/message"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { BackgroundShell } from "@/react-app/domains/session/status/background-shell-store"
import { t } from "@/i18n"

const COMMAND_PREVIEW_LENGTH = 80

export function commandPreview(command: string): string {
  const oneLine = command.replace(/\s+/g, " ").trim()
  return oneLine.length > COMMAND_PREVIEW_LENGTH ? `${oneLine.slice(0, COMMAND_PREVIEW_LENGTH - 1)}…` : oneLine
}

export function backgroundShellNoticeFromMessage(message: UIMessage): BackgroundShellNotice | null {
  if (message.role !== "system") return null
  for (const part of message.parts) {
    if (part.type !== "text") continue
    const notice = readBackgroundShellNotice(part.providerMetadata?.opencode?.backgroundShell)
    if (notice) return notice
  }
  return null
}

export function BackgroundTaskNoticeLine({ notice, describe }: { notice: BackgroundShellNotice; describe?: (command: string) => string | null }) {
  const command = describe ? describe(notice.command) : commandPreview(notice.command)
  return (
    <div
      data-background-task-notice={notice.outcome}
      className="flex w-full min-w-0 items-center gap-2 py-1 text-sm text-muted-foreground"
    >
      <span className="shrink-0">{backgroundShellNoticeLabel(notice)}</span>
      {command ? <span className="min-w-0 truncate text-sm text-muted-foreground" title={notice.command}>{command}</span> : null}
    </div>
  )
}

export const BackgroundTaskNotice = React.memo(function BackgroundTaskNotice({ message, notice, describe }: {
  message: UIMessage; notice: BackgroundShellNotice; describe?: (command: string) => string | null
}) {
  return (
    <Message
      className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10"
      data-message-id={message.id}
      data-message-role={message.role}
    >
      <BackgroundTaskNoticeLine notice={notice} describe={describe} />
    </Message>
  )
})

export function subagentNoticeFromMessage(message: UIMessage): SubagentNotice | null {
  if (message.role !== "system") return null
  for (const part of message.parts) {
    if (part.type !== "text") continue
    const notice = readSubagentNotice(part.providerMetadata?.opencode?.subagentNotice)
    if (notice) return notice
  }
  return null
}

export function SubagentNoticeLine({ notice }: { notice: SubagentNotice }) {
  const { onOpenSubagentSession } = useMessageList()
  const label = subagentNoticeLabel(notice)
  const content = (
    <>
      <span className="shrink-0">{label}</span>
      {notice.description ? <span className="min-w-0 truncate text-slate-9" title={notice.description}>{notice.description}</span> : null}
    </>
  )
  const rowClassName = "flex w-full min-w-0 items-center gap-2 py-1 text-start text-sm text-muted-foreground"
  return onOpenSubagentSession ? (
    <button
      type="button"
      data-subagent-notice={notice.outcome}
      className={cn(rowClassName, "group cursor-pointer transition-colors hover:text-foreground")}
      aria-label={(notice.description ? (notice.linkedSession ? t("chat.open_session", { label, description: notice.description }) : t("chat.open_sub_agent_chat", { label, description: notice.description })) : (notice.linkedSession ? t("chat.open_session_2", { label }) : t("chat.open_sub_agent_chat_2", { label })))}
      onClick={() => onOpenSubagentSession(notice.childSessionId)}
    >
      {content}
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  ) : (
    <div data-subagent-notice={notice.outcome} className={rowClassName}>{content}</div>
  )
}

export const SubagentNoticeRow = React.memo(function SubagentNoticeRow({ message, notice }: { message: UIMessage; notice: SubagentNotice }) {
  return (
    <Message
      className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10"
      data-message-id={message.id}
      data-message-role={message.role}
    >
      <SubagentNoticeLine notice={notice} />
    </Message>
  )
})

type BackgroundTasksProps = {
  shells: BackgroundShell[]
  stale?: boolean
}

type BackgroundTasksLabelProps = BackgroundTasksProps & {
  shimmer?: boolean
}

export const BackgroundTasksLabel = React.memo(function BackgroundTasksLabel({ shells, stale = false, shimmer = true }: BackgroundTasksLabelProps) {
  const [open, setOpen] = React.useState(false)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const interval = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [open])
  return (
    <span data-background-tasks={shells.length}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          render={<span tabIndex={0} />}
          className={cn("cursor-default rounded-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/50", shimmer && !stale && "ow-text-shimmer")}
        >
          {runningBackgroundTasksLabel(shells.length)}
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="flex-col items-stretch gap-1">
          {shells.map((shell) => (
            <span key={shell.id} className="flex min-w-0 items-center gap-3">
              <code className="min-w-0 flex-1 truncate font-mono">{commandPreview(shell.command) || t("extensions.badge_command")}</code>
              {shell.startedAt > 0 ? (
                <span className="shrink-0 tabular-nums opacity-70">
                  {formatElapsedSeconds(Math.max(0, Math.floor((now - shell.startedAt) / 1_000)))}
                </span>
              ) : null}
            </span>
          ))}
        </TooltipContent>
      </Tooltip>
    </span>
  )
})

export const BackgroundTasksMessage = React.memo(function BackgroundTasksMessage(props: BackgroundTasksProps) {
  return (
    <Message className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10">
      <div role="status" data-background-tasks-line="" className="py-1 text-sm text-muted-foreground">
        <BackgroundTasksLabel {...props} />
      </div>
    </Message>
  )
})
