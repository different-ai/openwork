import type { RemoteSessionAnswerInput, RemoteSessionPending } from "@openwork/types/automations"

import { Button } from "@/components/ui/button"
import { t } from "@/i18n"
import type { RemoteAnswerFailure } from "@/lib/remote-session-answers"
import { PermissionApprovalPanel } from "../chat/permission-approval-modal"
import { QuestionPanel } from "../modals/question-modal"
import { CloudApproval } from "./cloud-approval"
import { answerRemoteThread } from "./remote-thread-actions"
import type { RemoteAnswerAttempt, RemoteThreadEntry } from "./remote-thread-store"
import type { useRemoteThreadConversation } from "./use-remote-thread-conversation"

export type RemoteAnswerSubmit = (answer: RemoteSessionAnswerInput) => Promise<RemoteAnswerFailure | null>
type Conversation = Pick<ReturnType<typeof useRemoteThreadConversation>, "view" | "page">

export function RemoteAnswerFeedback({ attempt, computer, onAnswer }: {
  attempt?: RemoteAnswerAttempt; computer: string; onAnswer: RemoteAnswerSubmit
}) {
  if (attempt?.phase === "sent") return <p className="text-xs text-muted-foreground" role="status">{t("session.remote_answer_unconfirmed", { computer })}</p>
  if (!attempt?.failure) return null
  const { failure, answer } = attempt
  return (
    <div className="flex items-center gap-2 text-xs text-destructive" role="alert" data-remote-answer-error="">
      <span className="min-w-0 flex-1">{failure.message}</span>
      {failure.retryable && failure.code !== "invalid_answer" ? (
        <Button variant="ghost" size="xs" onClick={() => void onAnswer(answer)}>{t("session.remote_task_retry")}</Button>
      ) : null}
    </div>
  )
}

export function RemoteThreadAnswerSlot({ entry, conversation: { view, page } }: { entry: RemoteThreadEntry; conversation: Conversation }) {
  const attempt = entry.answerAttempt
  const receipt = view.state === "running" && entry.status?.state === "waiting" ? attempt?.answer : null
  const summary = entry.status?.pending
  const detail = entry.status?.pendingDetail
  const pending = detail && detail.requestId === summary?.requestId && detail.kind === summary.kind ? detail : page?.pending
  const submit: RemoteAnswerSubmit = (answer) => answerRemoteThread(entry, answer)
  if (entry.start.cloudChat && (view.waitingFor === "permission" || receipt?.kind === "permission")) {
    const permission = pending?.kind === "permission" && (!summary || (summary.kind === "permission" && summary.requestId === pending.requestId))
      ? pending : undefined
    return (
      <div className="w-full min-w-0 shrink-0" data-remote-session-question-slot="">
        <CloudApproval key={`${entry.start.key}:${permission?.requestId ?? "loading"}`} pending={permission} attempt={attempt} onAnswer={submit} />
      </div>
    )
  }
  if (!receipt && !view.waitingFor) return null
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0" data-remote-session-question-slot="">
      {receipt ? (
        <p className="truncate px-4 py-2 text-xs text-muted-foreground" role="status" data-remote-answer-receipt={receipt.requestId}>
          {receipt.kind === "question" ? t("session.remote_answer_given", { answer: receipt.answers.flat().join(", ") })
            : receipt.kind === "permission" ? t(receipt.decision === "once" ? "session.remote_answer_allowed" : "session.remote_answer_denied") : null}
        </p>
      ) : pending?.kind === view.waitingFor && (!summary || (pending.kind === summary.kind && pending.requestId === summary.requestId)) ? (
        <RemoteThreadAnswerCard
          key={`${entry.start.key}:${pending.kind}:${pending.requestId}`}
          pending={pending}
          computer={view.computer}
          blocked={Boolean(attempt && !attempt.failure?.retryable)}
          collapsible
          onAnswer={submit}
        />
      ) : (
        <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground" data-remote-thread-waiting={view.waitingFor}>
          {t("session.remote_task_answer_there", { computer: view.computer })}
        </div>
      )}
      {!receipt && attempt ? <div className="px-4 py-2"><RemoteAnswerFeedback attempt={attempt} computer={view.computer} onAnswer={submit} /></div> : null}
    </div>
  )
}

export function RemoteThreadAnswerCard({ pending, computer, onAnswer, blocked = false, collapsible = false }: {
  pending: RemoteSessionPending
  computer: string
  onAnswer: RemoteAnswerSubmit
  blocked?: boolean
  collapsible?: boolean
}) {
  const decide = (decision: "once" | "reject") => {
    if (!blocked) void onAnswer({ kind: "permission", requestId: pending.requestId, decision })
  }
  return (
    <div
      data-remote-answer={pending.kind}
      role="group"
      aria-label={t(pending.kind === "permission" ? "session.remote_answer_permission_on" : "session.remote_answer_question_on", { computer })}
      onKeyDown={(event) => {
        if (pending.kind !== "permission" || event.repeat || event.nativeEvent.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
        event.preventDefault()
        decide("once")
      }}
    >
      {pending.kind === "permission" ? (
        <PermissionApprovalPanel remotePermission={pending} computer={computer} busy={blocked} onDecision={decide} />
      ) : (
        <fieldset disabled={blocked} className="min-w-0">
          <p className="px-4 pt-2 text-xs text-muted-foreground">{t("session.remote_answer_question_on", { computer })}</p>
          <QuestionPanel
            key={pending.requestId}
            requestId={`remote:${pending.requestId}`}
            questions={pending.questions}
            busy={false}
            collapsible={collapsible}
            variant={collapsible ? "composer" : "thread"}
            onReply={(answers) => onAnswer({ kind: "question", requestId: pending.requestId, answers })}
          />
        </fieldset>
      )}
    </div>
  )
}
