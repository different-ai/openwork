import type { ReactNode } from "react"
import { automationRunCardModel, type AutomationRunCardRun } from "@openwork/types/automation-run-card"
import type { AutomationRunReceipt } from "@openwork/types/automations"

import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { AutomationRunCard } from "@/react-app/design-system/automation-run-card"
import { Button } from "@/components/ui/button"

import type { automationRunConnectionFix } from "./automation-format"

type Receipt = Pick<AutomationRunReceipt, "events"> & {
  automation: Pick<AutomationRunReceipt["automation"], "name">
  revision: Pick<AutomationRunReceipt["revision"], "instructions">
  run: AutomationRunCardRun
}

export function AutomationReceiptCard({ receipt, connectionFix, openLink, children }: {
  receipt: Receipt
  connectionFix: ReturnType<typeof automationRunConnectionFix>
  openLink: (url: string) => void
  children?: ReactNode
}) {
  const { automation, run, events, revision } = receipt
  const model = automationRunCardModel({ name: automation.name, run, events })
  const warning = connectionFix ? events.findLast(({ type, payload }) => type === "warning" && payload.code === "connection_action_required") : undefined
  const fixIssue = model.issues.slice(0, 3).find((issue) => issue.kind === "connection" && issue.connectionId === warning?.payload.connectionId)
  const action = connectionFix && { label: connectionFix.label, run: () => openLink(connectionFix.url) }

  return (
    <div
      className="space-y-2"
      data-automation-run-notice={run.error ? run.id : undefined}
      data-automation-connection-fix={action && fixIssue ? run.id : undefined}
    >
      <AutomationRunCard
        model={model}
        instructions={revision.instructions}
        issueAction={(issue) => issue === fixIssue ? action : null}
      >
        {children}
      </AutomationRunCard>
      {action && !fixIssue ? (
        <PublicPart path="automations.detail.history.receipt.reconnect" value={{}}>
          <Button type="button" size="sm" variant="outline" data-automation-connection-fix={run.id} onClick={action.run}>
            {action.label}
          </Button>
        </PublicPart>
      ) : null}
    </div>
  )
}
