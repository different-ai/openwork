import { isReasoningUIPart, isToolUIPart } from "ai"
import type { PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { isTaskToolPart } from "@/lib/build-in-tools"
import type { AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { commandGroup, currentActionLabel, thoughtHeading, turnRecap } from "./folded-activity"
import { commandIntent } from "./command-intent"
import { getMessageCreated, isMessageGroup, type UIMessageWithIndex, type groupMessages } from "@/components/chat/utils"
import { PrivateValueReceiptList } from "../computer/private-value-receipts"

const describeCommand = (command: string) => commandIntent({ command }, false)

export const compactActivityLayout = { receiptsByTurn, compactLiveSteps, turnSegments, latestThought, commandGroup, describeCommand, ReceiptList: PrivateValueReceiptList }

export function needsAttention(receipt: PrivateValueReceipt) {
  return receipt.state === "blocked" || receipt.state === "declined" || Boolean(receipt.done) || receipt.offer === "request_access"
}

export function staysInThread(receipt: PrivateValueReceipt) {
  return needsAttention(receipt) || receipt.offer === "ask_next_time"
}

export function receiptsByTurn(items: ReturnType<typeof groupMessages>, receipts: readonly PrivateValueReceipt[]) {
  const turns = new Map<string, PrivateValueReceipt[]>()
  const unassigned: PrivateValueReceipt[] = []
  for (const receipt of receipts) {
    const owner = items.findLast(item => {
      const first = isMessageGroup(item) ? item.messages[0] : item
      const at = first && getMessageCreated(first.message)
      return at != null && at <= receipt.at
    })
    const id = owner && isMessageGroup(owner) ? owner.messages[0]?.message.id : null
    if (!id || needsAttention(receipt)) {
      if (staysInThread(receipt)) unassigned.push(receipt)
      continue
    }
    const group = turns.get(id) ?? []
    group.push(receipt)
    turns.set(id, group)
  }
  return { turns, unassigned }
}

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

export function compactLiveSteps(items: UIMessageWithIndex[], tracked: ReadonlySet<string>, canFold: (part: AnyToolPart) => boolean, receiptCount: number, describe: (part: AnyToolPart) => string, failed: (part: AnyToolPart) => boolean = () => false) {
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
  const hasReceipt = (part: AnyToolPart) => part.type === "dynamic-tool" && part.toolName === "use_private_values" && part.state === "output-available"
  const steps = receiptCount && calls.filter(hasReceipt).length === receiptCount ? calls.filter(part => !hasReceipt(part)) : calls
  const done = calls.filter(part => !failed(part))
  const label = turnRecap(done, describe) ?? (calls.length ? `${calls.length} ${calls.length === 1 ? "step" : "steps"} failed` : undefined)
  return { steps, visible, count: calls.length, label, current: currentActionLabel(calls, describe) }
}
