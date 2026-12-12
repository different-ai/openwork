import { isToolUIPart } from "ai"
import type { PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { isSkillToolPart, isTaskToolPart, isWebFetchToolPart, isWebSearchToolPart } from "@/lib/build-in-tools"
import { isAggregatableToolPart } from "@/lib/tool-aggregate"
import { getMessageCreated, isMessageGroup, type UIMessageWithIndex, type groupMessages } from "@/components/chat/utils"
import { PrivateValueReceiptList } from "../computer/private-value-receipts"

export const compactActivityLayout = { receiptsByTurn, compactLiveSteps, ReceiptList: PrivateValueReceiptList }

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

export function compactLiveSteps(items: UIMessageWithIndex[], tracked: ReadonlySet<string>, protectedIds: ReadonlySet<string>, receiptCount: number) {
  const steps: UIMessageWithIndex[] = []
  const visible: UIMessageWithIndex[] = []
  let count = 0
  for (const item of items) {
    const { message } = item
    const routine = message.parts.filter(part => {
      if (!isToolUIPart(part) || protectedIds.has(part.toolCallId)) return false
      if (part.state !== "output-available" && part.state !== "input-available") return false
      if (isTaskToolPart(part)) return tracked.has(part.toolCallId) || part.state === "output-available"
      return isAggregatableToolPart(part) || isSkillToolPart(part) || isWebSearchToolPart(part) || isWebFetchToolPart(part)
        || (part.type === "dynamic-tool" && part.toolName === "use_private_values")
    })
    if (!routine.length) {
      visible.push(item)
      continue
    }
    count += routine.length
    const selected = new Set<typeof message.parts[number]>(routine)
    const rest = message.parts.filter(part => !selected.has(part))
    steps.push({ ...item, message: { ...message, id: `${message.id}:steps`, parts: routine } })
    if (rest.length) visible.push({ ...item, message: { ...message, parts: rest } })
  }
  const hasReceipt = (part: UIMessageWithIndex["message"]["parts"][number]) =>
    part.type === "dynamic-tool" && part.toolName === "use_private_values" && part.state === "output-available"
  if (!receiptCount || steps.reduce((total, item) => total + item.message.parts.filter(hasReceipt).length, 0) !== receiptCount) {
    return { steps, visible, count }
  }
  const distinct = steps.flatMap(item => {
    const parts = item.message.parts.filter(part => !hasReceipt(part))
    return parts.length ? [{ ...item, message: { ...item.message, parts } }] : []
  })
  return { steps: distinct, visible, count }
}
