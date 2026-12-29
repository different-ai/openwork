import type { AutomationRunReceipt } from "@openwork/types/automations"
import type { UIMessage } from "ai"

export function isAutomationPrompt(message: UIMessage, receipt: Pick<AutomationRunReceipt, "revision">): boolean {
  const instructions = receipt.revision.instructions.trim()
  const [part, ...rest] = message.parts
  return message.role === "user" && instructions !== "" && rest.length === 0
    && part?.type === "text" && part.text === instructions
}
