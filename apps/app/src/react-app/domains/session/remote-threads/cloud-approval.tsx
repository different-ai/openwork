import type { RemoteSessionPending } from "@openwork/types/automations"
import { ShieldCheck } from "lucide-react"
import { useId, useRef } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { t } from "@/i18n"
import { ComposerApprovalActions, ComposerApprovalHeader, ComposerApprovalPanel } from "@/react-app/design-system/composer-approval-panel"
import type { RemoteAnswerSubmit } from "./remote-thread-answer-card"
import type { RemoteAnswerAttempt } from "./remote-thread-store"

type Permission = Extract<RemoteSessionPending, { kind: "permission" }>
type Decision = "once" | "reject"

const shellClass = "@container/approval max-h-[45dvh] w-full min-w-0 overflow-auto rounded-t-[17px] border-b border-dls-border bg-muted/30"

export function CloudApproval({ pending, attempt, onAnswer }: {
  pending?: Permission
  attempt?: RemoteAnswerAttempt
  onAnswer: RemoteAnswerSubmit
}) {
  const titleId = useId()
  const inFlight = useRef(false)
  const answer = attempt?.answer.kind === "permission" && attempt.answer.requestId === pending?.requestId ? attempt.answer : null
  const phase = answer ? attempt?.phase : undefined
  const failure = answer ? attempt?.failure : null
  const retry = failure?.retryable && failure.code !== "invalid_answer" ? answer?.decision : undefined

  if (!pending) {
    return <ComposerApprovalPanel className={`${shellClass} px-4 py-3`} role="status" data-cloud-approval="loading">
      <span className="sr-only">{t("session.loading_approval_details")}</span>
      <Skeleton className="h-4 w-32" />
      <Skeleton className="mt-2 h-3 w-48 max-w-full" />
    </ComposerApprovalPanel>
  }

  const { detail, command, requestId } = pending
  const file = /^(?<computer>[^\n\r]{1,160}): (?<path>\/shared(?:\/[^\n\r]*)?)$/u.exec(detail)?.groups
  const fileAction = pending.title === "Read files" ? t("session.read") : pending.title === "Edit files" ? t("common.edit") : pending.title === "Write files" ? t("session.write") : null
  const fileRequest = fileAction && file && !command ? file : null
  const title = fileRequest ? t("session.this_file_on", { file_action: String(fileAction), computer: fileRequest.computer })
    : pending.title === "Openwork cloud connector" ? t("session.allow_this_connector_request")
    : pending.title === "Shell" ? t("session.permission_title_bash") : pending.title
  const incomplete = detail.length >= 2000 || (command?.length ?? 0) >= 2000
  const blocked = phase === "sending" || phase === "sent" || Boolean(failure && !failure.retryable)
  const decide = async (decision: Decision) => {
    if (blocked || inFlight.current || (retry && retry !== decision) || (incomplete && decision === "once")) return
    inFlight.current = true
    try {
      await onAnswer({ kind: "permission", requestId, decision })
    } finally {
      inFlight.current = false
    }
  }

  return (
    <ComposerApprovalPanel className={shellClass} role="group" aria-labelledby={titleId}
      data-permission-approval="" data-remote-answer="permission" data-cloud-approval={phase ?? "pending"}>
      <ComposerApprovalHeader
        icon={<ShieldCheck strokeWidth={1.5} />}
        title={<span id={titleId} className="wrap-anywhere">{title}</span>}
        actions={phase === "sending" ? (
          <span role="status" className="text-xs text-muted-foreground">{t("session.sending_decision")}</span>
        ) : phase === "sent" && answer ? (
          <span role="status" className="text-xs text-muted-foreground" data-remote-answer-receipt={requestId}>
            {t(answer.decision === "once" ? "session.remote_answer_allowed" : "session.remote_answer_denied")}
          </span>
        ) : retry || incomplete ? (
          <Button type="button" size="sm" variant={retry === "once" ? "default" : "outline"}
            disabled={blocked || (incomplete && retry === "once")} onClick={() => void decide(retry ?? "reject")}>
            {t(retry === "once" ? "session.allow_once" : "session.deny")}
          </Button>
        ) : (
          <ComposerApprovalActions disabled={blocked} onDeny={() => void decide("reject")} onAllowOnce={() => void decide("once")} />
        )}
      >
        {detail && detail !== command ? <p className="whitespace-pre-wrap wrap-anywhere font-mono">{fileRequest?.path ?? detail}</p> : null}
        {command ? <code className="block whitespace-pre-wrap wrap-anywhere">{command}</code> : null}
        {incomplete ? <p className="mt-1">{t("session.the_full_action_may_not_be_visible")}</p> : null}
        {failure ? <p role="alert" data-remote-answer-error="" className="mt-1 wrap-anywhere text-destructive">{failure.message}</p> : null}
        {phase === "sent" && attempt?.expired ? <p role="status" className="mt-1">{t("session.still_waiting_for_the_chat_to_continue")}</p> : null}
      </ComposerApprovalHeader>
    </ComposerApprovalPanel>
  )
}
