import { isToolUIPart } from "ai"
import type { PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { isTaskToolPart } from "@/lib/build-in-tools"
import type { AnyToolPart } from "@/lib/tool-aggregate"
import { foldedActivity, commandGroup } from "./folded-activity"
import { getMessageCreated, isMessageGroup, type UIMessageWithIndex, type groupMessages } from "@/components/chat/utils"
import { PrivateValueReceiptList } from "../computer/private-value-receipts"

export const compactActivityLayout = { receiptsByTurn, compactLiveSteps, commandGroup, ReceiptList: PrivateValueReceiptList }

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
    if (!id || receipt.state === "blocked" || receipt.state === "declined" || receipt.done || receipt.offer === "request_access") {
      unassigned.push(receipt)
      continue
    }
    const group = turns.get(id) ?? []
    group.push(receipt)
    turns.set(id, group)
  }
  return { turns, unassigned }
}

export function compactLiveSteps(items: UIMessageWithIndex[], tracked: ReadonlySet<string>, canFold: (part: AnyToolPart) => boolean, receiptCount: number, describe: (part: AnyToolPart) => string) {
  const steps: UIMessageWithIndex[] = []
  const visible: UIMessageWithIndex[] = []
  const calls = new Map<string, AnyToolPart>()
  for (const item of items) {
    const { message } = item
    const routine = message.parts.filter((part): part is AnyToolPart => {
      if (!isToolUIPart(part) || (part.state !== "output-available" && part.state !== "input-available")) return false
      if (isTaskToolPart(part) && !tracked.has(part.toolCallId) && part.state !== "output-available") return false
      if (!canFold(part)) return false
      calls.set(part.toolCallId, part)
      return true
    })
    if (!routine.length) {
      visible.push(item)
      continue
    }
    const selected = new Set<typeof message.parts[number]>(routine)
    const rest = message.parts.filter(part => !selected.has(part))
    steps.push({ ...item, message: { ...message, id: `${message.id}:steps`, parts: routine } })
    if (rest.length) visible.push({ ...item, message: { ...message, parts: rest } })
  }
  const label = foldedActivity([...calls.values()], describe)
  const count = calls.size
  const hasReceipt = (part: UIMessageWithIndex["message"]["parts"][number]) =>
    part.type === "dynamic-tool" && part.toolName === "use_private_values" && part.state === "output-available"
  if (!receiptCount || steps.reduce((total, item) => total + item.message.parts.filter(hasReceipt).length, 0) !== receiptCount) {
    return { steps, visible, count, label }
  }
  const distinct = steps.flatMap(item => {
    const parts = item.message.parts.filter(part => !hasReceipt(part))
    return parts.length ? [{ ...item, message: { ...item.message, parts } }] : []
  })
  return { steps: distinct, visible, count, label }
}
