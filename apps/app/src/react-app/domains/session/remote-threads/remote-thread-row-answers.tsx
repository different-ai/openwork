import { Button } from "@/components/ui/button"
import { t } from "@/i18n"
import { singleChoiceAnswer } from "@/lib/remote-session-answers"
import { answerRemoteThread } from "./remote-thread-actions"
import { RemoteAnswerFeedback } from "./remote-thread-answer-card"
import type { RemoteThreadEntry } from "./remote-thread-store"

export function RemoteThreadRowAnswers({ entry, choices, computer, openPanel }: {
  entry: RemoteThreadEntry
  choices: { requestId: string; options: string[] }
  computer: string
  openPanel: (() => void) | null
}) {
  const attempt = entry.answerAttempt
  const blocked = Boolean(attempt && !attempt.failure?.retryable)
  return (
    <div className="flex min-w-0 flex-col gap-1" data-remote-thread-answers={choices.requestId}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {choices.options.map((option) => (
          <Button
            key={option}
            variant="outline"
            size="xs"
            className="max-w-full truncate"
            disabled={blocked}
            aria-label={t("session.remote_answer_choose", { option })}
            data-remote-thread-answer-option={option}
            onClick={() => void answerRemoteThread(entry, singleChoiceAnswer(choices.requestId, option))}
          >
            {option}
          </Button>
        ))}
        {openPanel ? (
          <Button variant="ghost" size="xs" onClick={openPanel}>
            {t("session.remote_answer_other_row")}
          </Button>
        ) : null}
      </div>
      <RemoteAnswerFeedback attempt={attempt} computer={computer} onAnswer={(answer) => answerRemoteThread(entry, answer)} />
    </div>
  )
}
