import { isReasoningUIPart, isToolUIPart } from "ai"
import { isTaskToolPart } from "@/lib/build-in-tools"
import type { AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { commandGroup, currentActionLabel, thoughtHeading, turnRecap } from "./folded-activity"
import { commandIntent } from "./command-intent"
import { type UIMessageWithIndex } from "@/components/chat/utils"
import { t } from "@/i18n"

const describeCommand = (command: string) => commandIntent({ command }, false)

export const compactActivityLayout = { compactLiveSteps, turnSegments, latestThought, commandGroup, describeCommand }

export function turnSegments(items: UIMessageWithIndex[]) {
  const segments: UIMessageWithIndex[][] = [[]]
  let worked = false
  for (const item of items) {
    if (worked && item.message.parts.some(part => part.type === "text" && part.text.trim().length > 0)) {
      segments.push([])
      worked = false
    }
    segments.at(-1)?.push(item)
    worked ||= item.message.parts.some(isToolUIPart)
  }
  return segments
}

export function latestThought(items: UIMessageWithIndex[]) {
  let thought: string | undefined
  for (const { message } of items) {
    for (const part of message.parts) {
      if (isReasoningUIPart(part)) thought = thoughtHeading(part.text) ?? thought
      else if (isToolUIPart(part) || (part.type === "text" && part.text.trim())) thought = undefined
    }
  }
  return thought
}

export function compactLiveSteps(items: UIMessageWithIndex[], tracked: ReadonlySet<string>, canFold: (part: AnyToolPart) => boolean, describe: (part: AnyToolPart) => string, failed: (part: AnyToolPart) => boolean = () => false) {
  const latest = new Map<string, AnyToolPart>()
  for (const { message } of items) {
    for (const part of message.parts) if (isToolUIPart(part)) latest.set(part.toolCallId, part)
  }
  const calls: AnyToolPart[] = []
  const visible: UIMessageWithIndex[] = []
  for (const item of items) {
    const { message } = item
    const parts = message.parts.filter(part => {
      if (!isToolUIPart(part)) return true
      if (latest.get(part.toolCallId) !== part) return false
      latest.delete(part.toolCallId)
      if (part.state !== "output-available" && part.state !== "output-error" && !isToolPartInFlight(part)) return true
      if (isTaskToolPart(part) && !tracked.has(part.toolCallId) && isToolPartInFlight(part)) return true
      if (!canFold(part)) return true
      calls.push(part)
      return false
    })
    if (parts.length === message.parts.length) visible.push(item)
    else if (parts.length) visible.push({ ...item, message: { ...message, parts } })
  }
  const done = calls.filter(part => !failed(part))
  const label = turnRecap(done, describe) ?? (calls.length ? t("session.steps_failed", { count: calls.length }) : undefined)
  return { steps: calls, visible, count: calls.length, label, current: currentActionLabel(calls, describe) }
}
