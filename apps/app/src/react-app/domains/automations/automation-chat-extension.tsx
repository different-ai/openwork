import type { AutomationChatCards } from "@/components/chat/message-list-provider"
import { AutomationReviewDialog } from "@/react-app/design-system/automation-review-dialog"
import { AutomationScheduleCard } from "@/react-app/design-system/automation-schedule-card"

import { createdAutomationFromToolPart } from "./created-automation"
import { CreatedAutomationCard } from "./created-automation-card"
import { readProposalCreated, writeProposalCreated } from "./proposal-created-store"
import { SessionAutomationPrompt } from "./session-automation-prompt"

export const AUTOMATION_CHAT_CARDS: AutomationChatCards = {
  ScheduleCard: AutomationScheduleCard,
  ReviewDialog: AutomationReviewDialog,
  CreatedCard: CreatedAutomationCard,
  RunPrompt: SessionAutomationPrompt,
  createdId: (part) => createdAutomationFromToolPart(part)?.automation.id ?? null,
  readCreated: readProposalCreated,
  writeCreated: writeProposalCreated,
}
