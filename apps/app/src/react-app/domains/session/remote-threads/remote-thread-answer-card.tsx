import type { RemoteSessionAnswerInput, RemoteSessionPending } from "@openwork/types/automations"
import { computerToolCallSchema, type ComputerToolCall } from "@openwork/types/den/computers"
import { ChevronRight, Lock, ShieldCheck } from "lucide-react"
import { Fragment, useId, useRef } from "react"

import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { t } from "@/i18n"
import type { RemoteAnswerFailure } from "@/lib/remote-session-answers"
import { ComposerApprovalActions, ComposerApprovalHeader, ComposerApprovalPanel } from "@/react-app/design-system/composer-approval-panel"
import { PermissionApprovalPanel } from "../chat/permission-approval-modal"
import { revealHidden, visiblePrivateValueText } from "../computer/private-value-why"
import { QuestionPanel } from "../modals/question-modal"
import { CloudApproval } from "./cloud-approval"
import { answerRemoteThread } from "./remote-thread-actions"
import type { RemoteAnswerAttempt, RemoteThreadEntry } from "./remote-thread-store"
import type { useRemoteThreadConversation } from "./use-remote-thread-conversation"

export type RemoteAnswerSubmit = (answer: RemoteSessionAnswerInput) => Promise<RemoteAnswerFailure | null>
type Conversation = Pick<ReturnType<typeof useRemoteThreadConversation>, "view" | "page">
type Permission = Extract<RemoteSessionPending, { kind: "permission" }>
type ApprovalDescription = {
  title: string
  incomplete: boolean
  details: { label: string; value: string }[]
}

function preview(value: string) {
  const clean = visiblePrivateValueText(value)
  return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function jsonObject(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const permissionFieldLimit = 2000

function approvalDescription({ title, detail, command }: Permission): ApprovalDescription | null {
  const clipped = detail.length >= permissionFieldLimit || (command?.length ?? 0) >= permissionFieldLimit
  const [heading = "", ...rest] = detail.split("\n")
  const inputs = rest.join("\n")
  if (title === "Openwork cloud connector") {
    const searchPrefix = "Search connected accounts: "
    if (heading.startsWith(searchPrefix)) {
      const rawQuery = detail.slice(searchPrefix.length)
      let query = rawQuery
      if (rawQuery.startsWith('"')) {
        try {
          const decoded: unknown = JSON.parse(rawQuery)
          query = typeof decoded === "string" ? decoded : ""
        } catch { query = "" }
      }
      return {
        title: query ? `Search available connector actions for “${preview(query)}”?` : "Search available connector actions?",
        incomplete: clipped || !query.trim() || Boolean(command),
        details: [{ label: "Search query", value: query || rawQuery }],
      }
    }
    return connectorApprovalDescription(heading, inputs, command, clipped)
  }

  const tool = title === "Shell" || title === "Run a command" ? "shell" : title === "Read files" ? "read"
    : title === "Write files" ? "write" : title === "Edit files" ? "edit" : title === "Glob" ? "glob" : title === "Grep" ? "grep" : null
  const actionPrefix = "Computer action: "
  if (detail.startsWith(actionPrefix)) {
    const payload = detail.slice(actionPrefix.length)
    const fields = jsonObject(payload)
    const parsed = computerToolCallSchema.safeParse(fields?.call)
    if (typeof fields?.computer !== "string" || !fields.computer.trim() || !parsed.success) {
      return { title: "Computer action could not be verified", incomplete: true, details: [{ label: "Reported action", value: payload }] }
    }
    const { computer } = fields
    const call = parsed.data
    const path = call.tool === "shell" ? call.input.cwd : call.input.path
    const matched = (tool === call.tool || (tool === "edit" && call.tool === "write"))
      && (!command || (call.tool === "shell" && call.input.command.trim() === command))
    return {
      title: computerApprovalTitle(call.tool, computer, path),
      incomplete: clipped || !matched,
      details: [{ label: "Computer", value: computer }, { label: call.tool === "shell" ? "Working folder" : "Path", value: path }, ...computerArguments(call)],
    }
  }

  const legacyScope = /^([^\r\n]+?): (\/shared(?:\/[^\r\n]*)?)$/u.exec(heading)
  if (!tool || (!legacyScope && title !== "Shell")) return null
  const [, computer = "", path = ""] = legacyScope ?? []
  const hasLegacyInputs = tool === "shell" ? Boolean(command) : tool === "read" && !command
  return {
    title: computerApprovalTitle(tool, computer, path),
    incomplete: clipped || !legacyScope || path.includes(": /shared") || Boolean(inputs) || !hasLegacyInputs,
    details: [
      ...(legacyScope ? [{ label: "Computer", value: computer }, { label: tool === "shell" ? "Working folder" : "Path", value: path }]
        : detail ? [{ label: "Reported scope", value: detail }] : []),
      ...(command ? [{ label: "Command", value: command }] : []),
    ],
  }
}

function computerApprovalTitle(tool: ComputerToolCall["tool"], computer: string, path: string) {
  const file = preview(path.split("/").at(-1) || path)
  const target = computer ? ` on ${preview(computer)}` : ""
  switch (tool) {
    case "shell": return `Run a shell command${path ? ` in ${file}` : ""}${target}? It can change files.`
    case "read": return `Let the agent read ${file}${target}?`
    case "write": return `Write ${file}${target}? This can overwrite existing content.`
    case "edit": return `Replace text in ${file}${target}? This changes the file.`
    case "glob": return `Let the agent find matching file names in ${file}${target}?`
    case "grep": return `Let the agent search file contents in ${file}${target}?`
  }
}

function computerArguments(call: ComputerToolCall): ApprovalDescription["details"] {
  const field = (label: string, value: string | number | boolean | undefined) =>
    value === undefined ? [] : [{ label, value: typeof value === "boolean" ? value ? "Yes" : "No" : String(value) }]
  switch (call.tool) {
    case "shell": return [{ label: "Command", value: call.input.command }, ...field("Time limit (ms)", call.input.timeoutMs)]
    case "read": return [...field("Start line", call.input.offset), ...field("Line limit", call.input.limit)]
    case "write": return [{ label: "New file contents", value: call.input.content }]
    case "edit": return [{ label: "Find text", value: call.input.oldString }, { label: "Replace with", value: call.input.newString }, ...field("Replace all matches", call.input.replaceAll)]
    case "glob": return [{ label: "File name pattern", value: call.input.pattern }, ...field("Include hidden files", call.input.hidden), ...field("Result limit", call.input.limit)]
    case "grep": return [{ label: "Search pattern", value: call.input.pattern }, ...field("Match literal text", call.input.literal),
      ...field("Include files matching", call.input.include), ...field("Match case", call.input.caseSensitive), ...field("Result limit", call.input.limit)]
  }
}

function connectorApprovalDescription(heading: string, inputs: string, command: string | undefined, clipped: boolean): ApprovalDescription {
  const legacyPrefix = "Read connected account: "
  const readPrefix = "Read from a connected account: "
  const invokePrefix = "Run a connector action that may change your connected account: "
  const legacy = heading.startsWith(legacyPrefix)
  const read = legacy || heading.startsWith(readPrefix)
  const invoke = heading.startsWith(invokePrefix)
  const prefix = legacy ? legacyPrefix : invoke ? invokePrefix : readPrefix
  const target = read || invoke ? heading.slice(prefix.length) : ""
  const capability = /^(?:mcp|native):([\w-]{1,128}):([\w.-]{1,128})$/.exec(target)
  const operation = (legacy ? target : capability?.[2] ?? "").replace(/[_.-]+/g, " ").trim()
  const argumentsPrefix = "Arguments: "
  const args = legacy ? inputs : inputs.startsWith(argumentsPrefix) ? inputs.slice(argumentsPrefix.length) : ""
  return {
    title: operation && read ? `Read from a connected account: ${preview(operation)}? The agent receives the result.`
      : operation && invoke ? `Run “${preview(operation)}” in a connected account? It may change data and can’t be undone here.`
      : "Connector action could not be verified",
    incomplete: clipped || !operation || !jsonObject(args) || Boolean(command),
    details: [
      ...(target || heading ? [{ label: capability ? "Connector action reference" : "Requested action", value: target || heading }] : []),
      ...(inputs ? [{ label: "Request inputs", value: args || inputs }] : []),
      ...(command ? [{ label: "Command", value: command }] : []),
    ],
  }
}

function CloudRequestApproval({ pending, description, attempt, onAnswer }: {
  pending: Permission; description: ApprovalDescription; attempt?: RemoteAnswerAttempt; onAnswer: RemoteAnswerSubmit
}) {
  const titleId = useId()
  const inFlight = useRef(false)
  const { requestId } = pending
  const { title, details, incomplete } = description
  const answer = attempt?.answer.kind === "permission" && attempt.answer.requestId === requestId ? attempt.answer : null
  const phase = answer ? attempt?.phase : undefined
  const failure = answer ? attempt?.failure : null
  const retry = failure?.retryable && failure.code !== "invalid_answer" ? answer?.decision : undefined
  const blocked = phase === "sending" || phase === "sent" || Boolean(failure && !failure.retryable)

  async function decide(decision: "once" | "reject") {
    if (blocked || inFlight.current || (retry && retry !== decision) || (incomplete && decision === "once")) return
    inFlight.current = true
    try {
      await onAnswer({ kind: "permission", requestId, decision })
    } finally {
      inFlight.current = false
    }
  }

  return (
    <ComposerApprovalPanel className="@container/approval w-full min-w-0 border-b border-dls-border bg-muted/30" role="group" aria-labelledby={titleId}
      data-permission-approval="" data-remote-answer="permission" data-cloud-approval={phase ?? "pending"}>
      <ComposerApprovalHeader
        icon={incomplete ? <Lock strokeWidth={1.5} /> : <ShieldCheck strokeWidth={1.5} />}
        title={<span id={titleId} className="wrap-anywhere">{title}</span>}
        actions={phase === "sending" ? (
          <span role="status" className="text-xs text-muted-foreground">Sending decision…</span>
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
        {incomplete ? <p>The full action isn’t available. Ask for a shorter or more specific request.</p> : null}
        {details.length ? (
          <Collapsible>
            <CollapsibleTrigger type="button" className="group inline-flex min-h-11 items-center gap-1 rounded-sm text-start hover:text-dls-text focus-visible:ring-2 focus-visible:ring-ring pointer-fine:min-h-7">
              <ChevronRight className="size-3.5 shrink-0 group-data-panel-open:rotate-90" aria-hidden="true" />Request details
            </CollapsibleTrigger>
            <CollapsibleContent>
              <dl tabIndex={0} aria-label="Request details" className="my-1 max-h-[30dvh] space-y-2 overflow-y-auto border-l border-dls-border pl-3 pr-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                {details.map(({ label, value }) => (
                  <div key={label}>
                    <dt className="font-medium text-dls-text">{label}</dt>
                    <dd>{value === "" ? <span>Empty text</span> : (
                      <code dir="ltr" className="block whitespace-pre-wrap wrap-anywhere">
                        {value.split("\n").map((line, index) => <Fragment key={index}>{index > 0 ? "\n" : null}{revealHidden(line).parts}</Fragment>)}
                      </code>
                    )}</dd>
                  </div>
                ))}
              </dl>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        {failure ? <p role="alert" data-remote-answer-error="" className="wrap-anywhere text-destructive">{failure.message}</p> : null}
        {phase === "sent" && attempt?.expired ? <p role="status">Still waiting for the chat to continue.</p> : null}
      </ComposerApprovalHeader>
    </ComposerApprovalPanel>
  )
}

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
    const description = permission ? approvalDescription(permission) : null
    const key = `${entry.start.key}:${permission?.requestId ?? "loading"}`
    return (
      <div className="w-full min-w-0 shrink-0" data-remote-session-question-slot="">
        {permission && description ? <CloudRequestApproval key={key} pending={permission} description={description} attempt={attempt} onAnswer={submit} />
          : <CloudApproval key={key} pending={permission} attempt={attempt} onAnswer={submit} />}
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
