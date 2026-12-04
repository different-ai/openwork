import {
  remoteSessionPendingSchema,
  type RemoteSessionAnswerInput,
  type RemoteSessionPending,
  type RemoteSessionPendingSummary,
} from "@openwork/types/automations"

import { t } from "@/i18n"

export type RemoteAnswerFailure = { code: string; message: string; retryable: boolean }

export function remoteAnswerFailure(failure: RemoteAnswerFailure, computer: string): RemoteAnswerFailure {
  const { code, retryable } = failure
  switch (code) {
    case "stale_request": return { code, message: t("session.remote_answer_stale"), retryable: false }
    case "answer_unsupported": return { code, message: t("session.remote_answer_unsupported", { computer }), retryable: false }
    case "desktop_offline":
    case "computer_offline": return { code, message: t("session.remote_answer_offline", { computer }), retryable: true }
    case "desktop_request_pending":
    case "ambiguous_answer": return { code, message: t("session.remote_answer_unconfirmed", { computer }), retryable: false }
    case "desktop_request_expired": return { code, message: t("session.remote_answer_expired", { computer }), retryable: true }
    case "invalid_answer": return { code, message: t("session.remote_answer_invalid"), retryable: true }
    case "request_failed": return { code, message: t("session.remote_answer_network"), retryable: true }
    default: return retryable ? { code, message: t("session.remote_answer_retry"), retryable } : failure
  }
}

export function parseRemotePending(value: unknown): RemoteSessionPending | null {
  const parsed = remoteSessionPendingSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export const ROW_OPTIONS_MAX = 4

export function rowQuestionOptions(pending: RemoteSessionPendingSummary | null | undefined): { requestId: string; options: string[] } | null {
  if (pending?.kind !== "question" || pending.multiple || pending.questionCount !== 1 || pending.options.length === 0) return null
  return { requestId: pending.requestId, options: pending.options.slice(0, ROW_OPTIONS_MAX) }
}

export function singleChoiceAnswer(requestId: string, label: string): RemoteSessionAnswerInput {
  return { kind: "question", requestId, answers: [[label]] }
}

export function questionAnswerReady(question: Extract<RemoteSessionPending, { kind: "question" }>["questions"][number], answer: readonly string[]): boolean {
  if (answer.length === 0) return false
  if (!question.multiple && answer.length > 1) return false
  const labels = new Set(question.options.map((option) => option.label))
  return question.custom || answer.every((label) => labels.has(label))
}

export function questionAnswer(selected: readonly string[], custom: string, allowCustom: boolean): string[] {
  const own = allowCustom ? custom.trim() : ""
  return own ? [...selected, own] : [...selected]
}
