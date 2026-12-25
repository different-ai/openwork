import { isAutomationCloudDefaultModel } from "@openwork/types/automations"
import type { DynamicToolUIPart } from "ai"
import { useNavigate } from "react-router"

import { t } from "@/i18n"
import { AutomationScheduleCard } from "@/react-app/design-system/automation-schedule-card"
import { automationsRoute } from "@/react-app/shell/workspace-routes"

import { createdAutomationFromToolPart } from "./created-automation"

export function CreatedAutomationCard({ part }: { part: DynamicToolUIPart }) {
  const navigate = useNavigate()
  const created = createdAutomationFromToolPart(part)
  if (!created) return null
  const { automation, revision } = created
  const mode = revision.action?.kind === "agent" && !isAutomationCloudDefaultModel(revision.action.model)
    ? t("automation_card.runs_on_cloud_computer")
    : t("automation_card.runs_in_cloud")

  return (
    <AutomationScheduleCard
      name={automation.name}
      schedule={revision.schedule}
      mode={mode}
      state="scheduled"
      onOpen={() => navigate(`${automationsRoute()}?${new URLSearchParams({ automation: automation.id })}`)}
    />
  )
}
