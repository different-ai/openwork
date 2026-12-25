"use client"

import { MessageCircleQuestion } from "lucide-react"

import { Tool } from "@/components/ui/tool"
import type { QuestionToolPart } from "@/lib/build-in-tools"
import { toolDisplayTitle, truncateText } from "@/components/tools/path"
import { t } from "@/i18n"

interface QuestionToolProps {
  part: QuestionToolPart
  inlineFlow?: boolean
  abandoned?: boolean
}

function getFirstQuestionLabel(part: QuestionToolPart) {
  const first = part.input?.questions?.[0]
  if (!first) {
    return undefined
  }

  const header = first.header?.trim() ?? ""
  const question = first.question?.trim() ?? ""
  const label = header || question
  return label ? truncateText(label, 56) : undefined
}

function getQuestionToolTitle(part: QuestionToolPart): string | null {
  const label = getFirstQuestionLabel(part)
  const count = part.input?.questions?.length ?? 0

  if (part.state !== "output-available") {
    return null
  }

  if (label) {
    return label
  }

  return count > 1 ? t("chat.asked_questions", { total: count }) : t("common.asked_a_question")
}

function getQuestionToolDetail(part: QuestionToolPart): string | undefined {
  const count = part.input?.questions?.length ?? 0

  if (part.state === "output-available") {
    return t("chat.answered")
  }

  if (count > 1) {
    return t("chat.questions", { total: count })
  }

  return undefined
}

const ANSWERED_OUTPUT = /^User has answered your questions?: "[\s\S]*"="([\s\S]*)"\. You can now continue/

export function questionToolAnswers(part: QuestionToolPart): string[][] | null {
  if (part.state !== "output-available") return null
  const fromMetadata = part.callProviderMetadata?.openwork?.questionAnswers
  if (Array.isArray(fromMetadata) && fromMetadata.every((answer) => Array.isArray(answer) && answer.every((value) => typeof value === "string"))) {
    return fromMetadata as string[][]
  }
  if ((part.input?.questions?.length ?? 0) !== 1 || typeof part.output !== "string") return null
  const answer = ANSWERED_OUTPUT.exec(part.output)?.[1]?.trim()
  return answer && answer !== "Unanswered" ? [[answer]] : null
}

export function questionAnswerSummary(answers: string[][] | null): string | null {
  const parts = (answers ?? []).map((answer) => answer.map((value) => value.trim()).filter(Boolean).join(", ")).filter(Boolean)
  return parts.length > 0 ? parts.join(" · ") : null
}

export function settledQuestionAnswers(part: QuestionToolPart): string[][] | null {
  if (part.state === "output-error") return []
  const answers = questionToolAnswers(part)
  if (answers) return answers
  const skipped = part.state === "output-available" && typeof part.output === "string"
    && part.input?.questions?.length === 1 && ANSWERED_OUTPUT.exec(part.output)?.[1]?.trim() === "Unanswered"
  return skipped ? [[]] : null
}

function QuestionSummary({ part, answers }: { part: QuestionToolPart; answers: string[][] }) {
  const missing = part.state === "output-available" ? "Skipped" : "Not answered"
  return (
    <dl data-testid="question-summary" className="my-2 flex w-full min-w-0 flex-col gap-2.5 rounded-2xl border border-foreground/10 px-4 py-3 text-sm">
      {(part.input?.questions ?? []).map((question, index) => {
        const answer = answers[index]?.map((value) => value.trim()).filter(Boolean).join(", ")
        return (
          <div key={`${index}:${question.question}`} className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground whitespace-pre-wrap wrap-anywhere">{question.question || question.header}</dt>
            <dd className={answer ? "text-foreground whitespace-pre-wrap wrap-anywhere" : "text-muted-foreground"}>{answer || missing}</dd>
          </div>
        )
      })}
    </dl>
  )
}

export function QuestionTool({ part, inlineFlow, abandoned }: QuestionToolProps) {
  const settled = inlineFlow && part.input?.questions?.length ? abandoned ? [] : settledQuestionAnswers(part) : null
  if (settled) return <QuestionSummary part={part} answers={settled} />

  const answers = questionToolAnswers(part)
  const summary = questionAnswerSummary(answers)
  const questions = part.input?.questions ?? []

  if (part.state === "output-error") {
    const asked = questions[0]?.question?.trim() || questions[0]?.header?.trim()
    return (
      <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-sm" data-unanswered-question="">
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <MessageCircleQuestion className="size-3.5" />
        </span>
        <span className="min-w-0 truncate" title={asked}>{asked ? t("chat.not_answered", { asked }) : t("chat.not_answered_2")}</span>
      </div>
    )
  }

  if (!summary || !answers) {
    return (
      <Tool
        toolPart={part}
        title={toolDisplayTitle(
          getQuestionToolTitle(part),
          getQuestionToolDetail(part)
        )}
      />
    )
  }

  return (
    <Tool toolPart={part} title={t("chat.you_answered")} detail={summary}>
      <dl className="flex flex-col gap-2" data-testid="question-tool-answers">
        {questions.map((question, index) => (
          <div key={`${index}:${question.question}`} className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground whitespace-pre-wrap wrap-break-word">{question.question || question.header}</dt>
            <dd className="text-foreground whitespace-pre-wrap wrap-break-word">
              {answers[index]?.filter((value) => value.trim()).join(", ") || t("chat.no_answer")}
            </dd>
          </div>
        ))}
      </dl>
    </Tool>
  )
}
